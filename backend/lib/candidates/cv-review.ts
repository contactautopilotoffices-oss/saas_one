import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { ZohoMailService, type ZohoMailAttachment, type ZohoMailMessage } from '@/backend/services/zohoMailService';
import { candidateRoleFacts, resolveCandidateAccess } from './access';
import { MAX_RESUME_BYTES, RESUME_BUCKET } from './config';
import { mailFailure, mailSearch } from './live-mail';
import { CandidateActionError } from './records';
import { connection, grant, importApprovedFiles, type ApprovedFile, mailDb, mailId, MAIL_ITEMS, reviewFiles, type Connection, type MailStorage } from './resume-mail';
import { cleanDevice } from './resumes';

const JOBS = 'candidate_cv_jobs';
const Search = z.object({
  q:z.string().trim().max(200).default(''), sender:z.string().trim().max(200).default(''),
  from:z.string().default(''), to:z.string().default(''), subject:z.boolean().default(false), attachments:z.boolean().default(false),
});
const Decision = z.object({
  decision:z.enum(['import','reject','restore']), status:z.enum(['pending','failed','skipped']),
  ids:z.array(z.string().uuid()).min(1).max(10000), sourcedRole:z.string().trim().max(200).optional(),
});
type Ref = { folder:string; id:string };
type Job = {
  id:string; organization_id:string; connection_id:string; requested_by:string; lease:string; kind:'find'|'import';
  params:{refs?:Ref[];searchKey?:string;before?:number;role?:string|null}; checked:number; attempts:number; failures:Ref[];
};
function active(c:Connection) {
  if (!c.active || !c.refresh_token_enc) throw new CandidateActionError(409,'Resume or reconnect this mailbox first.');
}

export async function findCvs(db:SupabaseClient,org:string,actor:string,body:Record<string,unknown>) {
  const c=await connection(db,org,body.connectionId);
  active(c);
  let params:Job['params'];
  if (body.search) {
    const parsed=Search.safeParse(body.search);
    if (!parsed.success || body.ids) throw new CandidateActionError(400,'Choose a valid inbox search.');
    const {q,sender,from,to,subject,attachments}=parsed.data;
    if (!q && !sender && !attachments && !from && !to) throw new CandidateActionError(400,'Search or filter your inbox first.');
    params={searchKey:mailSearch(q,from,to,'inbox','Inbox',subject,sender,attachments)};
  } else {
    const parsed=z.array(z.string().max(120)).min(1).max(100).safeParse(body.ids);
    if (!parsed.success) throw new CandidateActionError(400,'Select up to 100 incoming emails.');
    const refs:Ref[]=[], local:string[]=[];
    for (const value of new Set(parsed.data)) {
      const parts=/^zoho:([a-f0-9-]{36}):(\d{1,30}):(\d{1,30})$/i.exec(value);
      if (!parts) local.push(mailId(value));
      else if (parts[1]===c.id) refs.push({folder:parts[2],id:parts[3]});
      else throw new CandidateActionError(400,'Select emails from this mailbox.');
    }
    if (local.length) {
      const rows=await db.from('recruitment_mail_messages').select('folder_id,message_id,sender').eq('organization_id',org)
        .eq('connection_id',c.id).eq('direction','incoming').in('id',local);
      mailDb(rows.error);
      if (rows.data?.length!==local.length || rows.data.some(m=>!m.sender||!m.folder_id||!m.message_id))
        throw new CandidateActionError(400,'Select available incoming emails.');
      for (const m of rows.data) refs.push({folder:m.folder_id,id:m.message_id});
    }
    params={refs:refs.sort((a,b)=>a.id.localeCompare(b.id))};
  }
  const request_key=createHash('sha256').update(JSON.stringify(params)).digest('hex');
  const result=await db.from(JOBS).insert({organization_id:org,connection_id:c.id,requested_by:actor,kind:'find',
    request_key,params:{...params,before:Date.now()}}).select('id').single();
  if (result.error?.code==='23505') {
    const existing=await db.from(JOBS).select('id').eq('organization_id',org).eq('connection_id',c.id)
      .eq('request_key',request_key).eq('state','queued').single();
    mailDb(existing.error);
    return existing.data!;
  }
  mailDb(result.error);
  return result.data!;
}

export async function decideCvs(db:SupabaseClient,org:string,actor:string,body:Record<string,unknown>) {
  const parsed=Decision.safeParse(body);
  if (!parsed.success || (parsed.data.status==='skipped')!==(parsed.data.decision==='restore'))
    throw new CandidateActionError(400,'Choose attachments and a valid review action.');
  const c=await connection(db,org,body.connectionId);
  active(c);
  const {decision,status,ids,sourcedRole}=parsed.data;
  const {data,error}=await db.rpc('candidate_cv_decide',{p_org:org,p_box:c.id,p_actor:actor,p_ids:ids,p_action:decision,
    p_status:status,p_role:sourcedRole??c.sourced_role});
  mailDb(error);
  return {changed:Number(data)};
}

export async function cvReview(db:SupabaseClient,org:string,p:URLSearchParams) {
  const page=Number(p.get('page')||1), status=p.get('status')||'pending';
  if (!Number.isInteger(page)||page<1||page>100000||!['pending','skipped','queued','failed','imported','duplicate'].includes(status))
    throw new CandidateActionError(400,'Choose a valid review page.');
  const {data,error}=await db.rpc('candidate_cv_review',{p_org:org,p_box:mailId(p.get('connectionId')),
    p_scan:p.get('scan')?mailId(p.get('scan')):null,p_status:status,p_page:page,p_ids:p.get('ids')==='1'});
  mailDb(error);
  return data;
}

export async function cvPreview(db:SupabaseClient,org:string,id:unknown) {
  const row=await db.from(MAIL_ITEMS).select('connection_id,folder_id,message_id,attachment_id,file_name')
    .eq('organization_id',org).eq('id',mailId(id)).maybeSingle();
  mailDb(row.error);
  if (!row.data?.file_name) throw new CandidateActionError(404,'This attachment is no longer available.');
  const m=row.data,c=await connection(db,org,m.connection_id);
  active(c);
  const bytes=await ZohoMailService.downloadAttachmentWithGrant(m.message_id,m.attachment_id,grant(c,db),c.address,{folderId:m.folder_id,maxBytes:MAX_RESUME_BYTES});
  return {name:m.file_name as string,bytes};
}

export async function retryScan(db:SupabaseClient,org:string,actor:string,body:Record<string,unknown>) {
  const box=mailId(body.connectionId),id=mailId(body.id);
  const query=()=>db.from(JOBS).select('state,failures').eq('organization_id',org).eq('connection_id',box).eq('id',id).eq('kind','find');
  const row=await query().maybeSingle();
  mailDb(row.error);
  const previous=row.data;
  if (!previous || previous.state==='queued' || (previous.state==='done' && !previous.failures.length))
    throw new CandidateActionError(409,'Refresh to see the current search status.');
  const r=await db.from(JOBS).update({state:'queued',requested_by:actor,attempts:0,available_at:new Date().toISOString(),
    ...(previous.state==='done'?{params:{refs:previous.failures},checked:0,failures:[],request_key:null}:{})})
    .eq('id',id).eq('organization_id',org).eq('connection_id',box).eq('state',previous.state).select('id').single();
  mailDb(r.error);
  return r.data!;
}

const cache=new Map<string,{at:number;files:ZohoMailAttachment[]}>();
const BATCH=12;
async function discover(db:SupabaseClient,c:Connection,job:Job,deadline:number) {
  const g=grant(c,db);
  const folders=await ZohoMailService.listFoldersWithGrant(g,c.address);
  const outgoing=new Set(folders.filter(f=>['sent','drafts','outbox'].includes(f.folderType.toLowerCase())||/^(sent( mail)?|drafts|outbox)$/i.test(f.folderName)).map(f=>f.folderId));
  const {refs,searchKey,before}=job.params;
  // Fetch one provider page, but checkpoint smaller groups so an interruption loses at most 12 lookups.
  const page=refs?null:await ZohoMailService.listPage({grant:g},{address:c.address,searchKey,receivedBefore:before,
    start:job.checked+1,limit:BATCH*10+1,live:true});
  for(let round=0;round<10;round++) {
    const rows: {ref:Ref;message?:ZohoMailMessage}[]=[];
    let checked=0,complete=false,ignored=0;
    if (refs) {
      for (const ref of refs.slice(job.checked,job.checked+4)) rows.push({ref});
      checked=rows.length;
      complete=job.checked+checked>=refs.length;
    } else if (page) {
      const offset=round*BATCH;
      checked=Math.min(BATCH,page.fetched-offset);
      complete=page.fetched<=offset+BATCH;
      for (const m of page.items.slice(offset,offset+BATCH)) {
        if (m.hasAttachment && m.folderId && m.messageId) rows.push({ref:{folder:m.folderId,id:m.messageId},message:m});
      }
    }
    // Respect a removed candidate's redacted mail even when Zoho still returns it.
    const removed=new Set<string>();
    if (rows.length) {
      const saved=await db.from('recruitment_mail_messages').select('message_id,sender,subject,direction').eq('organization_id',c.organization_id)
        .eq('connection_id',c.id).in('message_id',rows.map(r=>r.ref.id));
      mailDb(saved.error);
      for (const m of saved.data??[]) if ((!m.sender&&!m.subject)||m.direction==='outgoing') removed.add(m.message_id);
    }
    const files:ReturnType<typeof reviewFiles>=[];
    const failures:Ref[]=[];
    for(let i=0;i<rows.length;i+=4) {
      const group=rows.slice(i,i+4);
      const results=await Promise.allSettled(group.map(async ({ref,message})=>{
        if (removed.has(ref.id)||outgoing.has(ref.folder)) return;
        const m=message??await ZohoMailService.messageDetails(g,c.address,ref.folder,ref.id);
        if (!m.fromAddress || !m.hasAttachment || m.messageId!==ref.id || m.folderId!==ref.folder) return;
        const key=[c.organization_id,c.id,ref.folder,ref.id].join(':');
        const cached=cache.get(key);
        const hit=cached && Date.now()-cached.at<60000;
        const list=hit?cached.files:await ZohoMailService.listAttachmentsWithGrant(ref.id,g,c.address,ref.folder);
        if (!hit) {
          if (cache.size>=500) cache.delete(cache.keys().next().value!);
          cache.set(key,{at:Date.now(),files:list});
        }
        const supported=reviewFiles(c,{folder_id:ref.folder,message_id:ref.id,sender:m.fromAddress,subject:m.subject,received_at:m.sentAt},list);
        files.push(...supported);
        ignored+=list.length-supported.length;
      }));
      for (const [index,result] of results.entries()) if (result.status==='rejected') {
        if (job.attempts<3) throw result.reason;
        failures.push(group[index].ref);
      }
    }
    if (failures.length) mailFailure('cv-attachment-list');
    job.failures.push(...failures);
    const release=complete||round===9||Date.now()>=deadline||!!failures.length;
    const saved=await db.rpc('candidate_cv_checkpoint',{p_job:job.id,p_lease:job.lease,
      p_batch:{files,checked,ignored,failures:job.failures,complete,release}});
    mailDb(saved.error);
    if (!saved.data || release) return;
    job.checked+=checked;
    job.attempts=0;
  }
}

const inSeconds=(n:number)=>new Date(Date.now()+n*1000).toISOString();
const backoff=(attempts:number)=>inSeconds(Math.min(900,15*2**attempts));
async function releaseJob(db:SupabaseClient,job:Job,patch:Record<string,unknown>) {
  const r=await db.from(JOBS).update({lease:null,available_at:inSeconds(0),attempts:0,...patch})
    .eq('id',job.id).eq('organization_id',job.organization_id).eq('lease',job.lease);
  mailDb(r.error);
}

async function importQueued(db:SupabaseClient,c:Connection,job:Job,deadline:number,storage:MailStorage) {
  const profile=await db.from('users').select('full_name,email').eq('id',job.requested_by).maybeSingle();
  mailDb(profile.error);
  const user={id:job.requested_by,email:profile.data?.email??null};
  const device=cleanDevice(profile.data?.full_name)??cleanDevice(user.email?.split('@')[0]);
  for(let round=0;round<8;round++) {
    const result=await db.from(MAIL_ITEMS).select('*').eq('organization_id',c.organization_id).eq('connection_id',c.id)
      .eq('status','queued').eq('import_job',job.id).order('retry_at',{nullsFirst:true}).order('id').limit(3);
    mailDb(result.error);
    if (!result.data?.length) return releaseJob(db,job,{state:'done',params:{}});
    const items=(result.data as ApprovedFile[]).filter(i=>!i.retry_at||new Date(i.retry_at).getTime()<=Date.now());
    if (!items.length) return releaseJob(db,job,{available_at:result.data[0].retry_at});
    if (Date.now()>=deadline) return releaseJob(db,job,{});
    const outcomes=await importApprovedFiles(db,c,items,user,device,job.params.role??null,storage);
    let retryAfter=0;
    for (const [index,outcome] of outcomes.entries()) {
      if (outcome.status==='rejected') {
        const item=items[index],error=outcome.reason;
        mailFailure('cv-import-file');
        const permanent=error instanceof CandidateActionError && error.status===400;
        const failed=permanent || item.attempts>=3;
        if (!failed && /429|rate limit|throttl/i.test(String(error))) retryAfter=Math.max(retryAfter,30*2**item.attempts);
        const r=await db.from(MAIL_ITEMS).update({attempts:item.attempts+1,last_attempt_at:inSeconds(0),
          status:failed?'failed':'queued',retry_at:failed?null:backoff(item.attempts),
          last_error:permanent?error.message:failed?'Could not import. Check the original email and retry.':'Retrying automatically.'})
          .eq('organization_id',c.organization_id).eq('id',item.id).eq('import_job',job.id).eq('status','queued');
        mailDb(r.error);
      }
    }
    if (retryAfter) return releaseJob(db,job,{available_at:inSeconds(retryAfter)});
  }
  await releaseJob(db,job,{});
}

// One lease per organisation keeps simultaneous imports of the same bytes in different mailboxes sequential.
export async function runCvJobs(db:SupabaseClient,org:string|null=null,budget=150000) {
  const deadline=Date.now()+budget;
  let batches=0;
  const imported=new Set<string>();
  while (Date.now()<deadline && batches<20) {
    const claim=await db.rpc('candidate_cv_claim',{p_org:org});
    mailDb(claim.error);
    const job=claim.data as Job|null;
    if (!job) break;
    batches++;
    try {
      const c=await connection(db,job.organization_id,job.connection_id);
      active(c);
      const facts=job.requested_by && await candidateRoleFacts(job.requested_by,c.organization_id,db);
      if (job.requested_by && !facts) throw new CandidateActionError(503,'Could not check review access.');
      if (!facts || !resolveCandidateAccess(facts,'hr')) throw new CandidateActionError(403,'Review access is required.');
      if (job.kind==='find') await discover(db,c,job,deadline);
      else {
        await importQueued(db,c,job,deadline,db.storage.from(RESUME_BUCKET));
        imported.add(c.organization_id);
      }
    } catch(error) {
      mailFailure('cv-'+job.kind);
      const failed=job.attempts>=4 || (error instanceof CandidateActionError && error.status===403);
      if (failed && job.kind==='import') {
        const r=await db.from(MAIL_ITEMS).update({status:'failed',last_error:'Check mailbox access and retry.'})
          .eq('organization_id',job.organization_id).eq('import_job',job.id).eq('status','queued');
        mailDb(r.error);
      }
      await releaseJob(db,job,{state:failed?'failed':'queued',attempts:job.attempts+1,available_at:backoff(job.attempts)});
    }
  }
  return {batches,imported};
}

// Give the existing indexing queue a head start. Its own cron continues after this invocation.
export async function runCvWorker(db:SupabaseClient,org:string|null=null) {
  const started=Date.now();
  const {batches,imported}=await runCvJobs(db,org,120000);
  for (const id of imported) {
    if (Date.now()-started>160000) break;
    const {processResumeText}=await import('./resume-text');
    const {processResumeExtraction}=await import('./resume-extract');
    await processResumeText(db,db.storage.from(RESUME_BUCKET),id,{budgetMs:15000});
    if (Date.now()-started<195000) await processResumeExtraction(db,id,{budgetMs:20000});
  }
  return {batches};
}
