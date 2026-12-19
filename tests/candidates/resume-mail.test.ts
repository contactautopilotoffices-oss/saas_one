import { cvReview, decideCvs, findCvs, runCvJobs, retryScan } from '../../backend/lib/candidates/cv-review';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PGlite } from '@electric-sql/pglite';
import { encryptToken } from '../../backend/lib/mail/token-crypto';
import { configureInbox, connection, disconnectResumeMail, dueResumeMail, grant, listResumeMail, listResumeMailItems, pauseResumeMail, previewResumeMail, saveResumeMailSettings, syncResumeMail, type MailStorage } from '../../backend/lib/candidates/resume-mail';
import { finishResumeMailOAuth, recruitmentAccountsServer, resumeMailOAuthState, startResumeMailOAuth } from '../../backend/lib/candidates/resume-mail-oauth';
import { ZohoMailService, type ZohoMailListItem } from '../../backend/services/zohoMailService';
import {processResumeExtraction} from '../../backend/lib/candidates/resume-extract';
import {linkUnmatched} from '../../backend/lib/candidates/resume-text';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

const ORG = '00000000-0000-0000-0000-00000000000a';
const OTHER = '00000000-0000-0000-0000-00000000000b';
const USER = { id: '00000000-0000-0000-0000-000000000001', email: 'hr@example.test' };
const CONN = '00000000-0000-4000-8000-000000000091';
const migration = readFileSync('supabase/migrations/20261122000002_recruitment_mail.sql', 'utf8');
const savedEnv = { ...process.env };
const bytes = new Map<string, Buffer>();
let failStorage = false;
const storage = {
  createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `https://storage.test/${path}`, token: 'test', path }, error: null }),
  upload: async (path: string, data: Buffer) => { if (failStorage) return { error: { message: 'test storage outage' } }; bytes.set(path, data); return { error: null }; },
  list: async (org: string) => ({ data: [...bytes].filter(([p]) => p.startsWith(`${org}/`)).map(([path, data]) => ({ name: path.slice(org.length + 1), metadata: { size: data.length } })), error: null }),
} as unknown as MailStorage;
const message = (id: string, extra = {}): ZohoMailListItem => ({ messageId: id, threadId: id, folderId: '123', subject: 'Application',
  summary: '', fromAddress: 'candidate@example.test', fromName: null, toAddress: ['hr@example.test'], ccAddress: [],
  sentAt: '2026-11-22T06:00:00Z', hasAttachment: true, rfcMessageId: null, sentHeaderMs: null, sizeBytes: 100, ...extra });
let messages = [message('101')];
let failDownload = false;
let downloads = 0;
let lastStart = 0;
const mail = {
  listFolders: async () => [{ folderId: '123', folderName: 'Recruitment' }, { folderId: '456', folderName: 'Other' }],
  listPage: async (_source: unknown, opts: { start: number; folderId?: string; address?: string }) => {
    assert.equal(opts.folderId, '123'); assert.equal(opts.address, 'hr@example.test'); lastStart = opts.start;
    return { items: messages, fetched: messages.length };
  },
  listAttachmentsWithGrant: async (id: string, _g: unknown, _address?: string, folderId?: string) => {
    assert.equal(folderId, '123');
    return [{ attachmentId: `${id}1`, attachmentName: 'Asha_LinkedIn.pdf', attachmentSize: 100, mimeType: 'application/pdf' },
      { attachmentId: `${id}2`, attachmentName: 'logo.png', attachmentSize: 10, mimeType: 'image/png' },
      { attachmentId: `${id}3`, attachmentName: 'Huge.pdf', attachmentSize: 20 * 1024 * 1024, mimeType: 'application/pdf' }];
  },
  downloadAttachmentWithGrant: async (_id: string, _att: string, _g: unknown, _address?: string, options?: { folderId: string; maxBytes: number }) => {
    assert.equal(options?.folderId, '123'); assert.equal(options?.maxBytes, 15 * 1024 * 1024);
    downloads++; if (failDownload) throw new Error('provider failed'); return Buffer.from('%PDF-1.7 resume fixture');
  },
};

describe('Recruitment Zoho resume imports', () => {
  let db: PGlite; let client: SupabaseClient;
  const decide=(ids:string[],decision='import',status='pending',sourcedRole='Engineer')=>decideCvs(client,ORG,USER.id,{connectionId:CONN,ids,decision,status,sourcedRole});
  const review=(scan='',status='pending',ids=false)=>cvReview(client,ORG,new URLSearchParams({connectionId:CONN,scan,status,ids:ids?'1':'0'}));
  const run=async()=>{
    await db.exec("update candidate_cv_jobs set available_at=now()-interval '1 second' where lease is null; update candidate_resume_mail_items set retry_at=null where status='queued'");
    return runCvJobs(client,ORG);
  };
  before(async () => {
    process.env.MAIL_TOKEN_KEY = 'test-mail-key';
    process.env.ZOHO_MAIL_APP_CLIENT_ID = 'test-client'; process.env.ZOHO_MAIL_APP_CLIENT_SECRET = 'test-secret'; process.env.ZOHO_MAIL_APP_DC = 'in';
    db = await freshDb(); client = pgliteSupabase(db); await db.exec(migration); await db.exec(readFileSync('supabase/migrations/20261122000003_recruitment_email.sql','utf8')); await db.exec('create role service_role'); await db.exec(readFileSync('supabase/migrations/20261129000014_recruitment_inbox.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261217000001_recruitment_mailbox_stage2.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261218000004_live_recruitment_mail.sql','utf8'));
    await db.exec(readFileSync("supabase/migrations/20261126000003_shared_zoho_mail.sql","utf8"));
    const cvSql=readFileSync('supabase/migrations/20261218000006_cv_review.sql','utf8');
    await db.exec(cvSql);
    await db.exec(cvSql);
    Object.assign(client,{storage:{from:()=>storage}});
    await db.query('insert into public.organizations(id) values ($1),($2)', [ORG, OTHER]);
    await db.query('insert into auth.users(id) values ($1)', [USER.id]);
    await db.query("insert into organization_memberships(user_id,organization_id,role) values ($1,$2,'recruiter')",[USER.id,ORG]);
    await db.query('insert into public.users(id,full_name,email) values ($1,$2,$3)', [USER.id, 'HR User', USER.email]);
    await db.query(`insert into candidate_resume_mail_connections(id,organization_id,address,addresses,refresh_token_enc,dc,connected_by,connected_email)
      values($1,$2,'hr@example.test',array['hr@example.test'],$3,'in',$4,$5)`, [CONN, ORG, encryptToken('fake-refresh'), USER.id, USER.email]);
  });
  after(async () => {
    await db.close();
    for (const key of ['MAIL_TOKEN_KEY', 'ZOHO_MAIL_APP_CLIENT_ID', 'ZOHO_MAIL_APP_CLIENT_SECRET', 'ZOHO_MAIL_APP_DC']) {
      if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
    }
  });
  const settings = (extra = {}) => ({ folderId: '123', sinceDate: '2026-11-01', sourcedRole: 'Manager', syncEvery: 'manual', active: true, ...extra });
  it('keeps grants out of responses, defaults to manual, isolates organizations and gates automatic import', async () => {
    const list = await listResumeMail(client, ORG);
    assert.equal(list.connections[0].sync_every, 'manual');
    assert.equal(JSON.stringify(list).includes('refresh'), false);
    assert.equal((await listResumeMail(client, OTHER)).connections.length, 0);
    await assert.rejects(previewResumeMail(client, OTHER, CONN, mail), /no longer here/);
    await assert.rejects(decideCvs(client,OTHER,USER.id,{connectionId:CONN,ids:[CONN],decision:'import',status:'pending'}), /no longer here/);
    await configureInbox(client,ORG,CONN,{...mail,listFolders:async()=>[{folderId:'123',folderName:'Inbox'}]});
    const inbox=await connection(client,ORG,CONN);assert.equal(inbox.folder_id,'123');assert.equal(new Date(inbox.since_date!).toISOString().slice(0,10),'1970-01-01');assert.equal(inbox.sync_every,'manual');assert.equal((await listResumeMailItems(client,ORG,CONN,'pending',1)).total,0);
    await assert.rejects(saveResumeMailSettings(client, ORG, CONN, settings({ sinceDate: '2026-02-30' }), mail), /valid/);
    await assert.rejects(saveResumeMailSettings(client, ORG, CONN, settings({ folderId: '999' }), mail), /folder/);
    await assert.rejects(saveResumeMailSettings(client, ORG, CONN, settings({ syncEvery: 'hourly' }), mail), /first preview/);
    await saveResumeMailSettings(client, ORG, CONN, settings(), mail);
    assert.equal((await dueResumeMail(client)).length, 0);
  });
  it('previews only the selected folder/date without creating resumes or downloading bytes; repeated previews are idempotent', async () => {
    messages = [message('101'), message('102', { folderId: '456' }), message('103', { sentAt: '2026-10-01T00:00:00Z' })];
    await previewResumeMail(client, ORG, CONN, mail); await previewResumeMail(client, ORG, CONN, mail);
    assert.equal(downloads, 0);
    assert.equal((await db.query('select * from candidate_resume_files')).rows.length, 0);
    const preview = await listResumeMailItems(client, ORG, CONN, 'pending', 1);
    assert.equal(preview.total, 1); assert.equal(preview.items[0].file_name, 'Asha_LinkedIn.pdf');
    assert.equal(preview.items[0].sender, 'candidate@example.test');
  });
  it('retries failed imports, detects source, applies designation, saves origin and never reimports an attachment', async t => {
    t.mock.method(ZohoMailService,'downloadAttachmentWithGrant',mail.downloadAttachmentWithGrant);
    const item = (await listResumeMailItems(client, ORG, CONN, 'pending', 1)).items[0];
    assert.equal((await decide([item.id])).changed,1);
    assert.equal((await decide([item.id])).changed,0);
    assert.equal(downloads,0);
    failDownload=true;
    await run();
    assert.ok((await review('','queued')).items[0].last_error);
    failDownload=false;
    failStorage=true;
    await run();
    assert.equal((await db.query<{ status: string }>('select status from candidate_resume_files')).rows[0].status,'uploading');
    failStorage=false;
    await run();
    const stored = await db.query<{ source_name: string; sourced_role: string; status: string }>('select * from candidate_resume_files');
    assert.equal(stored.rows.length, 1); assert.equal(stored.rows[0].source_name, 'Zoho Mail');
    assert.equal(stored.rows[0].sourced_role, 'Engineer'); assert.equal(stored.rows[0].status, 'ready');
    const before = downloads;
    assert.equal((await decide([item.id])).changed,0);
    await run();
    assert.equal(downloads, before);
    assert.ok((await listResumeMailItems(client, ORG, CONN, 'imported', 1)).items[0].file_id);
  });
  it('deduplicates identical bytes from another email, preserves first labels and respects pause/locks', async t => {
    t.mock.method(ZohoMailService,'downloadAttachmentWithGrant',mail.downloadAttachmentWithGrant);
    messages = [message('104')]; await previewResumeMail(client, ORG, CONN, mail);
    const item = (await listResumeMailItems(client, ORG, CONN, 'pending', 1)).items[0];
    assert.equal(item.possibleDuplicate, true);
    await pauseResumeMail(client, ORG, CONN, true);
    await assert.rejects(decide([item.id]), /Resume or reconnect/);
    await pauseResumeMail(client, ORG, CONN, false);
    await db.query("update candidate_resume_mail_connections set lock_until=now()+interval '10 minutes' where id=$1", [CONN]);
    await assert.rejects(previewResumeMail(client, ORG, CONN, mail), /busy/);
    await db.query('update candidate_resume_mail_connections set lock_until=null where id=$1', [CONN]);
    await db.query("update candidate_resume_mail_items set file_name='Renamed.pdf' where id=$1",[item.id]);
    await decide([item.id],'import','pending','Wrong');
    await run();
    assert.equal((await review('','duplicate')).counts.duplicate,1);
    assert.equal((await db.query('select * from candidate_resume_files')).rows.length, 1);
    assert.equal((await db.query<{ sourced_role: string }>('select sourced_role from candidate_resume_files')).rows[0].sourced_role, 'Engineer');
  });
  it('holds email resumes for editable HR review instead of publishing parsed candidates',async()=>{
    const file=(await db.query<{id:string;mail_review_required:boolean}>('select id,mail_review_required from candidate_resume_files')).rows[0];assert.equal(file.mail_review_required,true);
    await db.query(`update candidate_resume_files set resume_text='REVIEW CANDIDATE\nreview@example.test\nExperience in facility management',text_status='ready',emails=array['review@example.test'],phones='{}' where id=$1`,[file.id]);
    assert.equal(await linkUnmatched(client,ORG),0);
    const before=(await db.query('select id from candidates')).rows.length;
    const parsed={fullName:'Review Candidate',currentCompany:'Company',currentDesignation:'Supervisor',location:'Mumbai',totalExperienceMonths:24,industry:'Facilities',skills:['Operations'],education:{ug:null,pg:null,ppg:null,institute:null,educationType:null,degreeYear:null},pastCompanies:[],preferredLocations:[],careerBreak:null,defenceBackground:null,summary:'Facility management experience.'};
    const result=await processResumeExtraction(client,ORG,{caller:async()=>({model:'test',text:JSON.stringify(parsed)})});
    assert.equal(result.done,1);assert.equal(result.created,0);
    assert.equal((await db.query('select id from candidates')).rows.length,before);
    assert.equal((await db.query<{candidate_id:string|null}>('select candidate_id from candidate_resume_files where id=$1',[file.id])).rows[0].candidate_id,null);
    const drafts=(await db.query<{state:string;fields:{email:string}}>('select state,fields from recruitment_mail_profiles where file_id=$1',[file.id])).rows;
    assert.equal(drafts.length,1);assert.equal(drafts[0].state,'review');assert.equal(drafts[0].fields.email,'review@example.test');
  });
  it('continues pagination, supports explicit skips and limits hourly sync to metadata', async () => {
    messages = Array.from({ length: 10 }, (_, i) => message(String(200 + i), { hasAttachment: false }));
    assert.equal((await previewResumeMail(client, ORG, CONN, mail)).complete, false);
    messages = [message('301')];
    assert.equal((await previewResumeMail(client, ORG, CONN, mail)).complete, true); assert.equal(lastStart, 11);
    const item = (await listResumeMailItems(client, ORG, CONN, 'pending', 1)).items[0];
    await decide([item.id],'reject');
    await saveResumeMailSettings(client, ORG, CONN, settings({ syncEvery: 'hourly' }), mail);
    await db.query('update candidate_resume_mail_connections set last_synced_at=null where id=$1', [CONN]);
    assert.equal((await dueResumeMail(client)).length, 1);
    messages = [message('302')];
    const before=downloads;
    await syncResumeMail(client,ORG,CONN,mail);
    assert.equal(downloads,before);
    assert.equal((await review()).counts.pending,1);
    assert.equal((await listResumeMailItems(client, ORG, CONN, 'skipped', 1)).total, 1);
  });
  it('scopes reviews to the search and remembers pending, rejected, imported and duplicate attachments across searches',async t=>{
    t.mock.method(ZohoMailService,'listFoldersWithGrant',async()=>[{folderId:'123',folderName:'Inbox',folderType:'inbox'}]);
    t.mock.method(ZohoMailService,'listPage',async(_g:unknown,p:{searchKey:string})=>{
      assert.match(p.searchKey,/subject:"NVite"::sender:"naukri.com"::has:attachment/);
      return {items:['101','104','301','302','303'].map(id=>message(id)),fetched:5};
    });
    t.mock.method(ZohoMailService,'listAttachmentsWithGrant',mail.listAttachmentsWithGrant);
    const before=downloads;
    const input={connectionId:CONN,search:{q:'NVite',subject:true,attachments:true,sender:'naukri.com'}};
    const job=await findCvs(client,ORG,USER.id,input);
    assert.equal((await findCvs(client,ORG,USER.id,input)).id,job.id);
    const first=await client.rpc('candidate_cv_claim',{p_org:ORG});
    assert.ok(first.data?.lease,JSON.stringify(first.error));
    assert.equal((await client.rpc('candidate_cv_claim',{p_org:ORG})).data,null);
    await db.exec("update candidate_cv_jobs set available_at=now()-interval '1 second' where lease is not null");
    await run();
    const stale=await client.rpc('candidate_cv_checkpoint',{p_job:job.id,p_lease:first.data.lease,p_batch:{files:[]}});
    assert.equal(stale.data,false);
    const result=await review(job.id);
    assert.deepEqual(result.counts,{pending:2,skipped:1,imported:1,duplicate:1});
    assert.equal(result.jobs[0].ignored,10);
    assert.equal(result.previouslyPending,1);
    assert.equal(result.jobs[0].state,'done');
    const ids=(await review(job.id,'pending',true)).ids;
    assert.equal(ids.length,2);
    assert.equal((await decide(ids,'reject')).changed,2);
    const again=await findCvs(client,ORG,USER.id,input);
    await run();
    assert.equal((await review(again.id)).counts.skipped,3);
    assert.equal((await decide(ids,'restore','skipped')).changed,2);
    assert.equal(downloads,before);
    assert.equal((await cvReview(client,OTHER,new URLSearchParams({connectionId:CONN,scan:job.id}))).items.length,0);
    await assert.rejects(findCvs(client,ORG,USER.id,{connectionId:CONN,ids:['zoho:'+OTHER+':123:100']}),/this mailbox/);
  });
  it('handles 100, 1000 and 5000 matching emails with bounded concurrency, stable paging and no unapproved downloads',async t=>{
    let size=0,active=0,peak=0,cutoff=0,pages=0;
    const before=downloads;
    t.mock.method(ZohoMailService,'listFoldersWithGrant',async()=>[{folderId:'123',folderName:'Inbox',folderType:'inbox'}]);
    t.mock.method(ZohoMailService,'listPage',async(_g:unknown,p:{start:number;limit:number;receivedBefore:number})=>{
      pages++;cutoff ||= p.receivedBefore;
      assert.equal(p.receivedBefore,cutoff);
      const items=Array.from({length:Math.min(p.limit,size-p.start+1)},(_,i)=>message(String(10000+p.start+i)));
      return {items,fetched:items.length};
    });
    t.mock.method(ZohoMailService,'listAttachmentsWithGrant',async(id:string)=>{
      peak=Math.max(++active,peak);
      await Promise.resolve();
      active--;
      return [{attachmentId:'a',attachmentName:id+'.pdf',attachmentSize:1234,mimeType:'application/pdf'}];
    });
    for (size of [100,1000,5000]) {
      pages=0;cutoff=0;
      const job=await findCvs(client,ORG,USER.id,{connectionId:CONN,search:{q:'NVite'}});
      for(let i=0;i<5;i++) {
        if (!(await run()).batches) break;
      }
      const result=await review(job.id);
      assert.equal(result.jobs[0].state,'done');
      assert.equal(result.jobs[0].checked,size);
      assert.equal(pages,Math.ceil(size/120));
      assert.equal(result.counts.pending,size);
      assert.equal(result.items.length,50);
      assert.equal((await review(job.id,'pending',true)).ids.length,size);
    }
    assert.equal(peak,4);
    assert.equal(downloads,before);
    assert.equal((await review()).counts.pending,5002);
  });
  it('retries intermittent errors, continues past an unavailable message, then rechecks just the failure',async t=>{
    t.mock.method(ZohoMailService,'listFoldersWithGrant',async()=>[{folderId:'123',folderName:'Inbox',folderType:'inbox'}]);
    t.mock.method(ZohoMailService,'messageDetails',async(_g:unknown,_addr:string,_folder:string,id:string)=>message(id));
    let tries=0;
    t.mock.method(ZohoMailService,'listAttachmentsWithGrant',async(id:string)=>{
      if (id==='881' && ++tries<=4) throw new Error('timeout');
      return mail.listAttachmentsWithGrant(id,null,'','123');
    });
    const job=await findCvs(client,ORG,USER.id,{connectionId:CONN,ids:['zoho:'+CONN+':123:881','zoho:'+CONN+':123:882']});
    for(let i=0;i<4;i++)await run();
    let result=await review(job.id);
    assert.equal(result.jobs[0].failed,1);
    assert.equal(result.counts.pending,1);
    await retryScan(client,ORG,USER.id,{connectionId:CONN,id:job.id});
    await run();
    result=await review(job.id);
    assert.equal(result.jobs[0].failed,0);
    assert.equal(result.counts.pending,2);
  });
  it('imports only the approved snapshot, coalesces equal bytes in one batch and isolates an invalid PDF',async t=>{
    const files=(await review()).items.filter((item:{file_name:string})=>/^1[0-9]{4}\.pdf$/.test(item.file_name)).slice(0,4);
    const before=bytes.size;
    const received:string[]=[];
    t.mock.method(ZohoMailService,'downloadAttachmentWithGrant',async(id:string)=>{
      received.push(id);
      return Buffer.from(files[2].file_name===id+'.pdf'?'HTML error page':'%PDF-1.7 new content');
    });
    const ids=files.slice(0,3).map((f:{id:string})=>f.id);
    assert.equal((await decide(ids)).changed,3);
    assert.equal((await decide(ids)).changed,0);
    await run();
    assert.equal(received.length,3);
    assert.ok(!received.includes(files[3].file_name.split('.')[0]));
    assert.equal(bytes.size,before+1);
    const statuses=await db.query<{status:string;file_id:string}>('select status,file_id from candidate_resume_mail_items where id=any($1) order by status',[ids]);
    assert.deepEqual(statuses.rows.map(row=>row.status),['duplicate','failed','imported']);
    assert.equal(statuses.rows[0].file_id,statuses.rows[2].file_id);
    assert.equal(statuses.rows[1].file_id,null);
    assert.equal((await decide([files[2].id],'reject','failed')).changed,1);
  });
  it('does not download a queued file after access is revoked',async t=>{
    t.mock.method(ZohoMailService,'downloadAttachmentWithGrant',mail.downloadAttachmentWithGrant);
    const before=downloads;
    const item=(await review()).items[0];
    await decide([item.id]);
    await db.exec('update organization_memberships set is_active=false');
    try { await run(); }
    finally {await db.exec('update organization_memberships set is_active=true');}
    assert.equal(downloads,before);
    assert.equal((await review('','failed')).items[0].id,item.id);
  });
  it('disconnect clears the token and schedule while keeping resumes and origins', async () => {
    await disconnectResumeMail(client, ORG, CONN);
    assert.equal((await listResumeMail(client, ORG)).connections[0].connected, false);
    assert.equal((await dueResumeMail(client)).length, 0);
    assert.equal((await db.query('select * from candidate_resume_files')).rows.length, 2);
    assert.equal((await listResumeMailItems(client, ORG, CONN, 'imported', 1)).total, 2);
  });
  it('binds OAuth to the initiating user; rejects expired/replayed states and untrusted token endpoints', async () => {
    const start = await startResumeMailOAuth(client, ORG, USER.id, 'https://app.test/api/candidates/resume-mail');
    const url = new URL(start.url); const state = url.searchParams.get('state')!;
    assert.equal(url.hostname, 'accounts.zoho.in');
    assert.equal(url.searchParams.get('redirect_uri'), 'https://app.test/api/agents/mail/callback');
    assert.equal(url.searchParams.get('scope')?.includes('WRITE'), false);
    assert.throws(() => recruitmentAccountsServer('https://accounts.zoho.in.evil.test'), /unsupported/);
    const io = { fetch: (async (url: string | URL | Request, options?: RequestInit) => {
      assert.equal(String(url), 'https://accounts.zoho.in/oauth/v2/token');
      assert.equal(String(url).includes('test-secret'), false);
      assert.equal(new URLSearchParams(String(options?.body)).get('redirect_uri'), 'https://app.test/api/agents/mail/callback');
      return Response.json({ refresh_token: 'new-test-refresh' });
    }) as typeof fetch, addresses: async () => ['hr@example.test'] };
    await assert.rejects(finishResumeMailOAuth(client, state, { ...USER, id: OTHER }, 'code', undefined, io), /account that started/);
    await assert.rejects(finishResumeMailOAuth(client, state, USER, 'code', 'https://evil.test', io), /unsupported/);
    await finishResumeMailOAuth(client, state, USER, 'code', undefined, io);
    await assert.rejects(finishResumeMailOAuth(client, state, USER, 'code', undefined, io), /expired or was already used/);
    const next = await startResumeMailOAuth(client, ORG, USER.id, 'https://app.test');
    const expired = new URL(next.url).searchParams.get('state')!;
    await db.query("update candidate_resume_mail_oauth set expires_at=now()-interval '1 minute' where state=$1", [expired]);
    await assert.rejects(resumeMailOAuthState(client, expired), /expired/);
    assert.equal((await listResumeMail(client, ORG)).connections[0].sync_every, 'manual');
  });
  it('pins grants to the issuing app, preserves sync settings and never retries an HTML response with credentials in the URL', async () => {
    const previousFetch = globalThis.fetch;
    process.env.ZOHO_CLIENT_ID = 'sso-client'; process.env.ZOHO_CLIENT_SECRET = 'sso-secret';
    try {
      await db.query("update candidate_resume_mail_connections set sync_every='hourly' where id=$1", [CONN]);
      const start = async () => new URL((await startResumeMailOAuth(client, ORG, USER.id, 'https://app.test')).url);
      process.env.RECRUITMENT_ZOHO_REDIRECT_URL = 'https://registered.test/api/auth/zoho/callback';
      await assert.rejects(start(), /Open Recruitment at https:\/\/registered.test/);
      delete process.env.RECRUITMENT_ZOHO_REDIRECT_URL;
      const url = await start();
      assert.equal(url.searchParams.get('redirect_uri'), 'https://app.test/api/auth/zoho/callback');
      let calls = 0;
      const exchange = (html: boolean) => ({
        fetch: (async (target, init) => {
          calls++;
          assert.equal(String(target), 'https://accounts.zoho.in/oauth/v2/token');
          const body = new URLSearchParams(String(init?.body));
          assert.equal(body.get('client_secret'), 'sso-secret');
          assert.equal(body.get('redirect_uri'), url.searchParams.get('redirect_uri'));
          return html ? new Response('<html>Error</html>') : Response.json({ refresh_token: 'sso-refresh' });
        }) as typeof fetch,
        addresses: async () => ['hr@example.test'],
      });
      await assert.rejects(finishResumeMailOAuth(client, url.searchParams.get('state')!, USER, 'code', undefined, exchange(true)), /did not grant/);
      assert.equal(calls, 1);
      const next = await start();
      process.env.ZOHO_TASKS_CLIENT_ID = 'incomplete-task-client';
      await finishResumeMailOAuth(client, next.searchParams.get('state')!, USER, 'code', undefined, exchange(false));
      const saved = await connection(client, ORG, CONN);
      assert.equal(saved.oauth_client_id, 'sso-client');
      assert.equal(saved.sync_every, 'hourly'); assert.equal(saved.folder_id, '123');
      assert.equal(grant(saved, client).clientId, 'sso-client');
      await db.query('update candidate_resume_mail_connections set oauth_client_id=null where id=$1', [CONN]);
      const tried: string[] = [];
      globalThis.fetch = (async (target, init) => {
        if (String(target).endsWith('/api/accounts')) return Response.json({ data: [{ primaryEmailAddress: 'hr@example.test' }] });
        assert.equal(String(target), 'https://accounts.zoho.in/oauth/v2/token');
        const form = new URLSearchParams(String(init?.body));
        assert.equal(form.get('refresh_token'), 'sso-refresh');
        tried.push(form.get('client_id')!);
        return tried.length === 1 ? Response.json({ error: 'invalid_client' }) : Response.json({ access_token: 'valid', expires_in: 3600 });
      }) as typeof fetch;
      await ZohoMailService.listAddressesWithGrant(grant(await connection(client, ORG, CONN), client));
      assert.deepEqual(tried, ['test-client', 'sso-client']);
      assert.equal((await connection(client, ORG, CONN)).oauth_client_id, 'sso-client');
    } finally {
      globalThis.fetch = previousFetch;
      for (const key of ['ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET', 'ZOHO_TASKS_CLIENT_ID', 'RECRUITMENT_ZOHO_REDIRECT_URL']) {
        if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
      }
    }
  });
  it('keeps the encrypted credentials and email metadata inaccessible to browser database clients', async () => {
    await db.exec(migration);
    const tables = ['candidate_resume_mail_oauth', 'candidate_resume_mail_connections', 'candidate_resume_mail_items','candidate_cv_jobs'];
    const security = await db.query<{ relrowsecurity: boolean }>('select relrowsecurity from pg_class where relname=any($1)', [tables]);
    assert.equal(security.rows.length, 4); assert.ok(security.rows.every(r => r.relrowsecurity));
    for (const role of ['authenticated', 'anon']) {
      await db.exec(`set role ${role}`);
      try {
        await assert.rejects(db.query('select candidate_cv_claim(null)'),/permission denied/);
        for (const table of tables) await assert.rejects(db.query(`select * from ${table}`), /permission denied/); }
      finally { await db.exec('reset role'); }
    }
  });
});
