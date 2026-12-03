import {createHash} from 'node:crypto';
import type {SupabaseClient} from '@supabase/supabase-js';
import {CandidateActionError} from './records';
import {providerGrant} from './provider-connections';
import {MAX_RESUME_BYTES,RESUME_BUCKET} from './config';
import {confirmResumeUploads,prepareResumeUploads} from './resumes';
import type {MailStorage} from './resume-mail';
import {queueIdentityReview} from './identity';
import {canManageRecruitmentIntegration} from './access';

export function driveFileId(input:string) {
  let url:URL;try{url=new URL(input);}catch{return null;}
  if(url.protocol!=='https:'||!['drive.google.com','docs.google.com'].includes(url.hostname))return null;
  const id=url.pathname.match(/\/(?:file|document|spreadsheets)\/d\/([\w-]+)/)?.[1]??url.searchParams.get('id');
  return id&&/^[\w-]{10,200}$/.test(id)?id:null;
}
async function drive(db:SupabaseClient,orgId:string) {
  const r=await db.from('recruitment_provider_connections').select('provider').eq('organization_id',orgId).eq('provider','google_drive').maybeSingle();
  if(r.error&&['42P01','PGRST205'].includes(r.error.code))return null;
  if(r.error)throw r.error;
  return r.data?providerGrant(db,orgId,'google_drive'):null;
}
/** Authenticated export is limited to the original Google sheet ID; tokens never follow redirects. */
export async function trackerFetch(db:SupabaseClient,orgId:string):Promise<typeof fetch> {
  const g=await drive(db,orgId);if(!g)return fetch;
  return async(input,init)=>{
    const url=new URL(String(input)),id=url.pathname.match(/^\/spreadsheets\/d\/([\w-]+)\/export$/)?.[1];
    if(url.hostname==='docs.google.com'&&id)return fetch(`${g.base}/files/${encodeURIComponent(id)}/export?mimeType=application%2Fvnd.openxmlformats-officedocument.spreadsheetml.sheet`,{...init,headers:g.headers,redirect:'error',signal:AbortSignal.timeout(20000)});
    return fetch(input,init);
  };
}
export async function boundedResume(response:Response):Promise<Buffer> {
  if(!response.ok)throw new CandidateActionError(502,'Resume is inaccessible. Connect an authorised Google Drive account or check the file permission.');
  if(/text\/html/i.test(response.headers.get('content-type')??''))throw new CandidateActionError(409,'Drive returned a sign-in page. Connect the Google Drive account that can read this resume.');
  if(Number(response.headers.get('content-length'))>MAX_RESUME_BYTES)throw new CandidateActionError(400,'Resume exceeds 15 MB.');
  if(!response.body)throw new CandidateActionError(502,'Empty resume response.');
  const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;
  try{while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>MAX_RESUME_BYTES)throw new CandidateActionError(400,'Resume exceeds 15 MB.');parts.push(r.value);}}finally{await reader.cancel().catch(()=>{});}
  if(!size)throw new CandidateActionError(400,'Resume is empty.');
  const bytes=Buffer.concat(parts);if(/^\s*<!doctype html|^\s*<html/i.test(bytes.subarray(0,200).toString()))throw new CandidateActionError(409,'Resume link returned a web page. Check Drive access.');
  return bytes;
}
export async function fetchDriveResume(db:SupabaseClient,orgId:string,url:string) {
  const id=driveFileId(url);if(!id)throw new CandidateActionError(400,'Only Google Drive resume links can be imported automatically. Attach other files through the resume library.');
  const g=await drive(db,orgId);
  if(g){
    const meta=await g.request(`/files/${encodeURIComponent(id)}?fields=name,mimeType,size&supportsAllDrives=true`);
    if(Number(meta.size)>MAX_RESUME_BYTES)throw new CandidateActionError(400,'Resume exceeds 15 MB.');
    const document=meta.mimeType==='application/vnd.google-apps.document';
    const path=document?`/files/${encodeURIComponent(id)}/export?mimeType=application%2Fpdf`:`/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
    return {name:document?String(meta.name).replace(/\.pdf$/i,'')+'.pdf':String(meta.name),bytes:await boundedResume(await fetch(g.base+path,{headers:g.headers,redirect:'error',signal:AbortSignal.timeout(20000)}))};
  }
  let current=`https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;
  for(let i=0;i<5;i++){
    const response=await fetch(current,{redirect:'manual',signal:AbortSignal.timeout(20000)});
    if([301,302,303,307,308].includes(response.status)){
      const next=new URL(response.headers.get('location')??'',current);if(next.protocol!=='https:'||!(next.hostname==='drive.google.com'||next.hostname==='drive.usercontent.google.com'||next.hostname.endsWith('.googleusercontent.com')))throw new CandidateActionError(400,'Resume redirect is not an allowed Drive download.');current=next.href;continue;
    }
    const bytes=await boundedResume(response),disposition=response.headers.get('content-disposition')??'';
    const suffix=bytes.subarray(0,4).toString()==='%PDF'?'.pdf':bytes[0]===0x50&&bytes[1]===0x4b?'.docx':'.doc';
    return {name:disposition.match(/filename="([^"\r\n]+)"/)?.[1]??`resume-${id}${suffix}`,bytes};
  }
  throw new CandidateActionError(502,'Too many Drive redirects.');
}
export async function processSourceResumes(db:SupabaseClient,orgId:string,limit=3,options:{download?:typeof fetchDriveResume;storage?:MailStorage}={}) {
  const stale=await db.from('candidate_source_resumes').update({state:'pending'}).eq('organization_id',orgId).eq('state','working').lt('updated_at',new Date(Date.now()-180000).toISOString());if(stale.error)throw stale.error;
  const r=await db.from('candidate_source_resumes').select('*').eq('organization_id',orgId).eq('state','pending').order('updated_at').limit(limit);if(r.error)throw r.error;
  const started=Date.now();
  for(const job of r.data??[]){
    if(Date.now()-started>45000)break;
    const claim=await db.from('candidate_source_resumes').update({state:'working',updated_at:new Date().toISOString()}).eq('organization_id',orgId).eq('id',job.id).eq('state','pending').select('id');if(claim.error)throw claim.error;if(!claim.data?.length)continue;
    try{
      if(!job.created_by||!await canManageRecruitmentIntegration(job.created_by,orgId,db))throw new CandidateActionError(403,'An authorised recruiter must retry this resume import.');
      const live=await db.from('candidates').select('id').eq('organization_id',orgId).eq('id',job.candidate_id).is('removed_at',null).maybeSingle();if(live.error||!live.data)throw new CandidateActionError(404,'Candidate no longer available.');
      const {name,bytes}=await (options.download??fetchDriveResume)(db,orgId,job.url),storage=options.storage??db.storage.from(RESUME_BUCKET);
      const prepared=await prepareResumeUploads(db,storage,orgId,{id:job.created_by,email:null},{device:'Linked application resume',files:[{index:0,name,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),modifiedAt:new Date().toISOString(),source:{kind:'own',name:job.source}}]},{keepAsResume:true});
      const slot=prepared.files[0];if(!slot?.id||slot.outcome==='rejected')throw new CandidateActionError(400,slot?.reason??'Unsupported resume file.');
      const file=await db.from('candidate_resume_files').select('storage_path,candidate_id,source_candidate_id,duplicate_state,extract_status').eq('organization_id',orgId).eq('id',slot.id).single();if(file.error)throw file.error;
      if(file.data.duplicate_state==='pending')throw new CandidateActionError(409,'Resolve the existing resume duplicate review before attaching this file.');
      if(file.data.source_candidate_id&&file.data.source_candidate_id!==job.candidate_id){await queueIdentityReview(db,orgId,'linked_resume',job.id,{_fileId:slot.id},[file.data.source_candidate_id,job.candidate_id],'The same resume was linked by different candidate applications');throw new CandidateActionError(409,'This resume is being verified for another profile. Resolve the HR duplicate review.');}
      if(file.data.candidate_id&&file.data.candidate_id!==job.candidate_id){await queueIdentityReview(db,orgId,'linked_resume',job.id,{_fileId:slot.id},[file.data.candidate_id,job.candidate_id],'Linked resume already belongs to another candidate');throw new CandidateActionError(409,'Resume belongs to another profile; retained for HR duplicate review.');}
      if(!file.data.candidate_id){const held=await db.from('candidate_resume_files').update({source_candidate_id:job.candidate_id}).eq('organization_id',orgId).eq('id',slot.id).neq('extract_status','working').or(`source_candidate_id.is.null,source_candidate_id.eq.${job.candidate_id}`).select('id');if(held.error)throw held.error;if(!held.data?.length)throw new CandidateActionError(409,'This resume is already being verified. Retry after it finishes.');}
      if(slot.outcome==='upload'){
        const uploaded=await storage.upload(file.data.storage_path,bytes,{contentType:slot.contentType!,upsert:true});if(uploaded.error)throw uploaded.error;
        const confirmed=await confirmResumeUploads(db,storage,orgId,[slot.id]);if(!confirmed.ready.includes(slot.id))throw new Error('Resume did not finish storing.');
      }
      if(!file.data.candidate_id){const held=await db.from('candidate_resume_files').update({extract_status:'pending'}).eq('organization_id',orgId).eq('id',slot.id).eq('source_candidate_id',job.candidate_id);if(held.error)throw held.error;}
      const saved=await db.from('candidate_source_resumes').update({state:'done',file_id:slot.id,error:null,updated_at:new Date().toISOString()}).eq('organization_id',orgId).eq('id',job.id);if(saved.error)throw saved.error;
    }catch(error){const failed=await db.from('candidate_source_resumes').update({state:'failed',attempts:job.attempts+1,error:error instanceof CandidateActionError?error.message:'Could not import this resume. Check access and retry.',updated_at:new Date().toISOString()}).eq('organization_id',orgId).eq('id',job.id);if(failed.error)throw failed.error;}
  }
}
