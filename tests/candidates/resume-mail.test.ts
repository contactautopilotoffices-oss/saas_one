import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { PGlite } from '@electric-sql/pglite';
import { encryptToken } from '../../backend/lib/mail/token-crypto';
import { configureInbox, connection, disconnectResumeMail, dueResumeMail, grant, importResumeMail, listResumeMail, listResumeMailItems, pauseResumeMail, previewResumeMail, saveResumeMailSettings, syncResumeMail, type MailStorage } from '../../backend/lib/candidates/resume-mail';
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
  before(async () => {
    process.env.MAIL_TOKEN_KEY = 'test-mail-key';
    process.env.ZOHO_MAIL_APP_CLIENT_ID = 'test-client'; process.env.ZOHO_MAIL_APP_CLIENT_SECRET = 'test-secret'; process.env.ZOHO_MAIL_APP_DC = 'in';
    db = await freshDb(); client = pgliteSupabase(db); await db.exec(migration); await db.exec(readFileSync('supabase/migrations/20261122000003_recruitment_email.sql','utf8')); await db.exec('create role service_role'); await db.exec(readFileSync('supabase/migrations/20261129000014_recruitment_inbox.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261217000001_recruitment_mailbox_stage2.sql','utf8'));
    await db.exec(readFileSync('supabase/migrations/20261218000004_live_recruitment_mail.sql','utf8'));
    await db.exec(readFileSync("supabase/migrations/20261126000003_shared_zoho_mail.sql","utf8"));
    await db.query('insert into public.organizations(id) values ($1),($2)', [ORG, OTHER]);
    await db.query('insert into auth.users(id) values ($1)', [USER.id]);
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
    await assert.rejects(importResumeMail(client, OTHER, CONN, USER, { ids: [CONN] }, mail, storage), /no longer here/);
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
  it('retries failed imports, detects source, applies designation, saves origin and never reimports an attachment', async () => {
    const item = (await listResumeMailItems(client, ORG, CONN, 'pending', 1)).items[0];
    const prior=await db.query<{received_at:Date}>('select received_at from candidate_resume_mail_items where id=$1',[item.id]);
    await db.query("update candidate_resume_mail_items set received_at='2020-01-01' where id=$1",[item.id]);
    assert.equal((await importResumeMail(client,ORG,CONN,USER,{ids:[item.id]},mail,storage)).imported,0);
    failDownload=true;
    assert.equal((await importResumeMail(client,ORG,CONN,USER,{ids:[item.id]},mail,storage,item.message_id)).failed,1);
    await db.query('update candidate_resume_mail_items set received_at=$2 where id=$1',[item.id,prior.rows[0].received_at]);
    failDownload = true;
    assert.equal((await importResumeMail(client, ORG, CONN, USER, { ids: [item.id] }, mail, storage)).failed, 1);
    assert.ok((await listResumeMailItems(client, ORG, CONN, 'pending', 1)).items[0].last_error);
    failDownload = false;
    failStorage = true;
    assert.equal((await importResumeMail(client, ORG, CONN, USER, { ids: [item.id] }, mail, storage)).failed, 1);
    assert.equal((await db.query<{ status: string }>('select status from candidate_resume_files')).rows[0].status, 'uploading');
    failStorage = false;
    assert.equal((await importResumeMail(client, ORG, CONN, USER, { ids: [item.id], sourcedRole: 'Engineer' }, mail, storage)).imported, 1);
    const stored = await db.query<{ source_name: string; sourced_role: string; status: string }>('select * from candidate_resume_files');
    assert.equal(stored.rows.length, 1); assert.equal(stored.rows[0].source_name, 'Zoho Mail');
    assert.equal(stored.rows[0].sourced_role, 'Engineer'); assert.equal(stored.rows[0].status, 'ready');
    const before = downloads;
    await importResumeMail(client, ORG, CONN, USER, { ids: [item.id], sourcedRole: 'Wrong' }, mail, storage);
    assert.equal(downloads, before);
    assert.ok((await listResumeMailItems(client, ORG, CONN, 'imported', 1)).items[0].file_id);
  });
  it('deduplicates identical bytes from another email, preserves first labels and respects pause/locks', async () => {
    messages = [message('104')]; await previewResumeMail(client, ORG, CONN, mail);
    const item = (await listResumeMailItems(client, ORG, CONN, 'pending', 1)).items[0];
    assert.equal(item.possibleDuplicate, true);
    await pauseResumeMail(client, ORG, CONN, true);
    await assert.rejects(importResumeMail(client, ORG, CONN, USER, { ids: [item.id] }, mail, storage), /paused/);
    await pauseResumeMail(client, ORG, CONN, false);
    await db.query("update candidate_resume_mail_connections set lock_until=now()+interval '10 minutes' where id=$1", [CONN]);
    await assert.rejects(previewResumeMail(client, ORG, CONN, mail), /busy/);
    await db.query('update candidate_resume_mail_connections set lock_until=null where id=$1', [CONN]);
    assert.equal((await importResumeMail(client, ORG, CONN, USER, { ids: [item.id], sourcedRole: 'Wrong' }, mail, storage)).duplicates, 1);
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
    assert.ok(drafts.length>=1);assert.equal(drafts[0].state,'review');assert.equal(drafts[0].fields.email,'review@example.test');
  });
  it('continues pagination, supports explicit skips and runs automatic imports only after opt-in', async () => {
    messages = Array.from({ length: 10 }, (_, i) => message(String(200 + i), { hasAttachment: false }));
    assert.equal((await previewResumeMail(client, ORG, CONN, mail)).complete, false);
    messages = [message('301')];
    assert.equal((await previewResumeMail(client, ORG, CONN, mail)).complete, true); assert.equal(lastStart, 11);
    const item = (await listResumeMailItems(client, ORG, CONN, 'pending', 1)).items[0];
    await importResumeMail(client, ORG, CONN, USER, { ids: [item.id], skip: true }, mail, storage);
    await saveResumeMailSettings(client, ORG, CONN, settings({ syncEvery: 'hourly' }), mail);
    await db.query('update candidate_resume_mail_connections set last_synced_at=null where id=$1', [CONN]);
    assert.equal((await dueResumeMail(client)).length, 1);
    messages = [message('302')];
    const synced = await syncResumeMail(client, ORG, CONN, mail, storage);
    assert.equal('duplicates' in synced ? synced.duplicates : 0, 1);
    assert.equal((await listResumeMailItems(client, ORG, CONN, 'skipped', 1)).total, 1);
  });
  it('disconnect clears the token and schedule while keeping resumes and origins', async () => {
    await disconnectResumeMail(client, ORG, CONN);
    assert.equal((await listResumeMail(client, ORG)).connections[0].connected, false);
    assert.equal((await dueResumeMail(client)).length, 0);
    assert.equal((await db.query('select * from candidate_resume_files')).rows.length, 1);
    assert.equal((await listResumeMailItems(client, ORG, CONN, 'imported', 1)).total, 1);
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
    const tables = ['candidate_resume_mail_oauth', 'candidate_resume_mail_connections', 'candidate_resume_mail_items'];
    const security = await db.query<{ relrowsecurity: boolean }>('select relrowsecurity from pg_class where relname=any($1)', [tables]);
    assert.equal(security.rows.length, 3); assert.ok(security.rows.every(r => r.relrowsecurity));
    for (const role of ['authenticated', 'anon']) {
      await db.exec(`set role ${role}`);
      try { for (const table of tables) await assert.rejects(db.query(`select * from ${table}`), /permission denied/); }
      finally { await db.exec('reset role'); }
    }
  });
});
