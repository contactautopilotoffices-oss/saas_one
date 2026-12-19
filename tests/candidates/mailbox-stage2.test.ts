import { livePage, mailSignal, mailSearch } from '../../backend/lib/candidates/live-mail';
import { connection } from '../../backend/lib/candidates/resume-mail';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { encryptToken } from '../../backend/lib/mail/token-crypto';
import { cleanEmailHtml, listEmails, saveEmailDraft, scheduleEmail, sendEmail, sendScheduledEmails, unscheduleEmail } from '../../backend/lib/candidates/email';
import { discardDraft, manageEmail } from '../../backend/lib/candidates/mailbox';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

/*
 * Mailbox stage 2 (owner 2026-12-17): the database file, Zoho folders and Sent in the inbox, Cc / Bcc and the
 * composer's formatted body on send, and schedule send. Runs against an in-memory Postgres only.
 */
const ORG = '00000000-0000-4000-8000-000000000101';
const USER = '00000000-0000-4000-8000-000000000103';
const OTHER_USER = '00000000-0000-4000-8000-000000000104';
const CONN = '00000000-0000-4000-8000-000000000105';
const BLOCKED = '00000000-0000-4000-8000-000000000106';
const ASHA = '00000000-0000-4000-8000-000000000107';
const STAGE2 = readFileSync('supabase/migrations/20261217000001_recruitment_mailbox_stage2.sql', 'utf8');
const sends: Array<{ to: string; cc?: string; bcc?: string; body: string; subject: string }> = [];
const mail = {
  listFolders: async () => [], listPage: async () => ({ items: [], fetched: 0 }),
  getMessageContentWithGrant: async () => ({ subject: '', content: '', fromAddress: '', rfcMessageId: null }),
  sendMessageWithGrant: async (_g: unknown, input: typeof sends[number]) => { sends.push(input); return { messageId: `sent-${sends.length}`, threadId: null }; },
};

describe('Recruitment mailbox stage 2', () => {
  let db: PGlite; let client: SupabaseClient;
  const env = { ...process.env };
  // The test database returns timestamps as Date objects; the app receives them as ISO text.
  const at = (value: unknown) => new Date(value as string).toISOString();
  const draft = (extra = {}) => ({ id: randomUUID(), connectionId: CONN, to: ['ravi@example.test'], subject: 'Hello', body: 'Plain text', ...extra });
  const ingest = (items: unknown[]) => db.query('select recruitment_ingest_mail($1,$2,$3::jsonb)', [ORG, CONN, JSON.stringify(items)]);
  before(async () => {
    process.env.MAIL_TOKEN_KEY = 'stage2-test-key'; process.env.ZOHO_MAIL_APP_CLIENT_ID = 'test'; process.env.ZOHO_MAIL_APP_CLIENT_SECRET = 'test'; process.env.ZOHO_MAIL_APP_DC = 'in';
    db = await freshDb(); client = pgliteSupabase(db);
    for (const f of ['20261122000002_recruitment_mail.sql', '20261122000003_recruitment_email.sql', '20261126000003_shared_zoho_mail.sql']) await db.exec(readFileSync(`supabase/migrations/${f}`, 'utf8'));
    await db.exec('create role service_role');
    await db.exec(readFileSync('supabase/migrations/20261129000014_recruitment_inbox.sql', 'utf8'));
    await db.exec(STAGE2);
    await db.query('insert into organizations(id) values($1)', [ORG]);
    for (const id of [USER, OTHER_USER]) {
      await db.query('insert into auth.users(id) values($1)', [id]);
      await db.query("insert into users(id,full_name) values($1,'HR User')", [id]);
      await db.query("insert into organization_memberships(user_id,organization_id,role) values($1,$2,'hr')", [id, ORG]);
    }
    await db.query("insert into candidates(id,organization_id,full_name,email,blacklisted_at) values($1,$2,'Blocked','blocked@example.test',now())", [BLOCKED, ORG]);
    await db.query("insert into candidates(id,organization_id,full_name,email) values($1,$2,'Asha','asha.c@example.test')", [ASHA, ORG]);
    await db.query(`insert into candidate_resume_mail_connections(id,organization_id,address,addresses,refresh_token_enc,dc,connected_by,folder_id,folder_name,since_date,can_send)
      values($1,$2,'hr@example.test',array['hr@example.test'],$3,'in',$4,'123','Inbox','2026-11-01',true)`, [CONN, ORG, encryptToken('fake-grant'), USER]);
  });
  after(async () => {
    await db.close();
    for (const key of ['MAIL_TOKEN_KEY', 'ZOHO_MAIL_APP_CLIENT_ID', 'ZOHO_MAIL_APP_CLIENT_SECRET', 'ZOHO_MAIL_APP_DC']) {
      if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
    }
  });

  it('runs twice safely, drops the unused AI column and allows a scheduled email only with a send time', async () => {
    await db.exec(STAGE2);
    assert.equal((await db.query("select 1 from information_schema.columns where table_name='recruitment_mail_tasks' and column_name='ai_request'")).rows.length, 0);
    assert.equal((await db.query("select 1 from information_schema.columns where table_name='candidate_resume_mail_connections' and column_name='can_manage'")).rows.length, 1);
    await db.exec('set role authenticated');
    try { await assert.rejects(db.query('select * from recruitment_mail_files'), /permission denied/); } finally { await db.exec('reset role'); }
    await assert.rejects(db.query(`insert into recruitment_mail_messages(organization_id,connection_id,direction,status,sender,recipient,subject,body)
      values($1,$2,'outgoing','scheduled','hr@example.test','a@example.test','s','b')`, [ORG, CONN]), /send_at/);
  });

  it('stores Sent mail and Cc from Zoho, and moves an email between folders without storing it twice', async () => {
    const base = { thread_id: 't1', subject: 'Application', body: 'b' };
    await ingest([
      { ...base, message_id: 'z1', folder_id: 'f-in', sender: 'asha@example.test', recipient: 'hr@example.test', received_at: '2026-12-01T00:00:00Z', folder_kind: 'inbox', to_list: ['hr@example.test'], cc_list: ['lead@example.test'], has_attachments: true },
      { ...base, direction: 'outgoing', message_id: 'z2', folder_id: 'f-sent', sender: 'hr@example.test', recipient: 'asha@example.test', received_at: '2026-12-02T00:00:00Z', folder_kind: 'sent', to_list: ['asha@example.test'], cc_list: [] },
    ]);
    const rows = (await db.query<{ message_id: string; direction: string; status: string; folder_kind: string; cc_list: string[]; has_attachments: boolean }>(
      "select message_id,direction,status,folder_kind,cc_list,has_attachments from recruitment_mail_messages where message_id in ('z1','z2') order by message_id")).rows;
    assert.deepEqual(rows.map(r => [r.direction, r.status, r.folder_kind]), [['incoming', 'received', 'inbox'], ['outgoing', 'sent', 'sent']]);
    assert.deepEqual(rows[0].cc_list, ['lead@example.test']); assert.equal(rows[0].has_attachments, true);
    await ingest([{ ...base, message_id: 'z1', folder_id: 'f-spam', sender: 'asha@example.test', recipient: 'hr@example.test', received_at: '2026-12-01T00:00:00Z', folder_kind: 'spam' }]);
    const moved = (await db.query<{ n: number; kind: string; folder: string }>("select count(*)::int as n, max(folder_kind) as kind, max(folder_id) as folder from recruitment_mail_messages where message_id='z1'")).rows[0];
    assert.deepEqual([moved.n, moved.kind, moved.folder], [1, 'spam', 'f-spam']);
  });

  it('uses the provider folder and searches historical mail without replicating results', async t=>{
    const c=await connection(client,ORG,CONN);
    const service=(await import('../../backend/services/zohoMailService')).ZohoMailService;
    t.mock.method(service,'listFoldersWithGrant',async()=>['inbox','sent','spam','trash'].map(folderType=>({folderId:folderType+'1',folderName:folderType,folderType})));
    let options:any;
    t.mock.method(service,'listPage',async(_:unknown,o:unknown)=>{
      options=o;
      return {items:[{messageId:'222',threadId:'123',folderId:'spam1',toAddress:['hr@example.test'],fromAddress:'test@example.test',subject:'NVite',summary:'CV',hasAttachment:true,sentAt:'2026-05-01T00:00:00Z'}],fetched:51};
    });
    const page=await livePage(client,c,new URLSearchParams('live=spam&page=2'));
    assert.equal(options.folderId,'spam1');assert.equal(options.start,51);assert.equal(page.more,true);
    assert.equal(page.messages[0].has_attachments,true);
    await livePage(client,c,new URLSearchParams('live=inbox&q=NVite'));
    assert.equal(options.folderId,undefined);assert.equal(options.searchKey,'entire:"NVite"');
    assert.equal((await db.query("select id from recruitment_mail_messages where message_id='222'")).rows.length,0);
    await assert.rejects(livePage(client,c,new URLSearchParams('live=invalid')),/valid folder/);
    await livePage(client,c,new URLSearchParams('live=inbox&q=NVite+-+Naukri.com&subject=1&sender=naukri.com&attachments=1'));
    assert.equal(options.searchKey,'subject:"NVite - Naukri.com"::sender:"naukri.com"::has:attachment');
    assert.throws(()=>mailSearch('','2026-02-31','','inbox'),/valid date/);
    assert.equal(mailSignal('Your OTP','', 'test@example.test'),'skip');
    assert.equal(mailSignal('NVite','', 'test@example.test'),'application');
  });

  it('refuses Zoho changes until the mailbox is reconnected with the extra permission', async () => {
    const id = (await db.query<{ id: string }>("select id from recruitment_mail_messages where message_id='z2'")).rows[0].id;
    await assert.rejects(manageEmail(client, ORG, { id, change: 'archive' }), /Reconnect this mailbox/);
    await assert.rejects(manageEmail(client, ORG, { id, change: 'explode' }), /Choose what to do/);
  });

  it('sends Cc and Bcc, checks every copied address, and sends the composer formatting as written without unsafe parts', async () => {
    const blocked = draft({ cc: ['blocked@example.test'] });
    const saved = await saveEmailDraft(client, ORG, USER, blocked);
    await assert.rejects(sendEmail(client, ORG, USER, blocked.id, at(saved.message.updated_at), mail), /blocked@example\.test belongs to a blacklisted candidate/);
    assert.equal(sends.length, 0);

    const d = draft({ cc: ['lead@example.test'], bcc: ['audit@example.test'], html: '<p onclick="x()">Hi <b>Ravi</b></p><script>steal()</script><a href="javascript:alert(1)">link</a>' });
    const ready = await saveEmailDraft(client, ORG, USER, d);
    const sent = await sendEmail(client, ORG, USER, d.id, at(ready.message.updated_at), mail);
    assert.equal(sent.message.status, 'sent');
    const out = sends.at(-1)!;
    assert.equal(out.to, 'ravi@example.test'); assert.equal(out.cc, 'lead@example.test'); assert.equal(out.bcc, 'audit@example.test');
    assert.match(out.body, /<b>Ravi<\/b>/);
    assert.doesNotMatch(out.body, /script|onclick|javascript:/i);
    assert.doesNotMatch(out.body, /Reply to recruitment/, 'a composer email goes out as written, without the recruitment layout');
    assert.equal(cleanEmailHtml('<img src=x onerror=alert(1)><iframe src="https://x.test"></iframe>ok'), '<img src=x>ok');
  });

  it('schedules a draft, keeps it out of Sent and Drafts, and sends it when due as the person who scheduled it', async () => {
    const d = draft({ subject: 'Later' });
    await saveEmailDraft(client, ORG, USER, d);
    await assert.rejects(scheduleEmail(client, ORG, USER, d.id, new Date(Date.now() - 60_000).toISOString()), /at least a minute/);
    await assert.rejects(scheduleEmail(client, ORG, OTHER_USER, d.id, new Date(Date.now() + 3_600_000).toISOString()), /your own unsent draft/);
    assert.equal((await scheduleEmail(client, ORG, USER, d.id, new Date(Date.now() + 3_600_000).toISOString())).message.status, 'scheduled');
    const ids = async (status: string) => (await listEmails(client, ORG, CONN, { status })).messages.map(m => m.id);
    assert.ok((await ids('scheduled')).includes(d.id));
    assert.ok(!(await ids('sent')).includes(d.id)); assert.ok(!(await ids('draft')).includes(d.id));

    const before = sends.length;
    assert.deepEqual(await sendScheduledEmails(client, mail), { sent: 0, failed: 0 }, 'nothing is due yet');
    await unscheduleEmail(client, ORG, USER, d.id);
    assert.ok((await ids('draft')).includes(d.id));
    await scheduleEmail(client, ORG, USER, d.id, new Date(Date.now() + 3_600_000).toISOString());
    await db.query("update recruitment_mail_messages set send_at=now() - interval '1 minute' where id=$1", [d.id]);
    assert.deepEqual(await sendScheduledEmails(client, mail), { sent: 1, failed: 0 });
    assert.equal(sends.length, before + 1); assert.equal(sends.at(-1)!.subject, 'Later');
    assert.deepEqual(await sendScheduledEmails(client, mail), { sent: 0, failed: 0 }, 'never sent twice');
  });

  it('marks a scheduled email failed, with the reason, when a send check blocks it at send time', async () => {
    const d = draft({ to: ['later-blocked@example.test'], subject: 'Blocked later' });
    await saveEmailDraft(client, ORG, USER, d);
    await scheduleEmail(client, ORG, USER, d.id, new Date(Date.now() + 3_600_000).toISOString());
    await db.query("insert into candidates(organization_id,full_name,email,blacklisted_at) values($1,'Later','later-blocked@example.test',now())", [ORG]);
    await db.query("update recruitment_mail_messages set send_at=now() - interval '1 minute' where id=$1", [d.id]);
    assert.deepEqual(await sendScheduledEmails(client, mail), { sent: 0, failed: 1 });
    const row = (await db.query<{ status: string; last_error: string }>('select status,last_error from recruitment_mail_messages where id=$1', [d.id])).rows[0];
    assert.equal(row.status, 'failed'); assert.match(row.last_error, /blacklisted/);
  });

  it('links a new email to the candidate when its one recipient is a known candidate', async () => {
    const one = await saveEmailDraft(client, ORG, USER, draft({ to: ['asha.c@example.test'] }));
    assert.equal(one.message.candidate_id, ASHA);
    const many = await saveEmailDraft(client, ORG, USER, draft({ to: ['asha.c@example.test', 'ravi@example.test'] }));
    assert.equal(many.message.candidate_id, null);
  });

  it('discard deletes only your own unsent draft', async () => {
    const d = draft({ subject: 'Throw away' });
    await saveEmailDraft(client, ORG, USER, d);
    await assert.rejects(discardDraft(client, ORG, OTHER_USER, { draftId: d.id }), /your own unsent draft/);
    await discardDraft(client, ORG, USER, { draftId: d.id });
    assert.equal((await db.query('select 1 from recruitment_mail_messages where id=$1', [d.id])).rows.length, 0);
  });

  it('keeps a due scheduled email scheduled when the mailbox is busy, and sends it later', async () => {
    const d = draft({ subject: 'Busy mailbox' });
    await saveEmailDraft(client, ORG, USER, d);
    await scheduleEmail(client, ORG, USER, d.id, new Date(Date.now() + 3_600_000).toISOString());
    await db.query("update recruitment_mail_messages set send_at=now() - interval '1 minute' where id=$1", [d.id]);
    await db.query("update candidate_resume_mail_connections set lock_token=gen_random_uuid(), lock_until=now() + interval '5 minutes' where id=$1", [CONN]);
    assert.deepEqual(await sendScheduledEmails(client, mail), { sent: 0, failed: 0 });
    assert.equal((await db.query<{ status: string }>('select status from recruitment_mail_messages where id=$1', [d.id])).rows[0].status, 'scheduled');
    await db.query('update candidate_resume_mail_connections set lock_token=null, lock_until=null where id=$1', [CONN]);
    await db.query("update recruitment_mail_messages set send_at=now() - interval '1 minute' where id=$1", [d.id]);
    assert.deepEqual(await sendScheduledEmails(client, mail), { sent: 1, failed: 0 });
  });

  it('reruns both migrations, preserves history, skips noise and allows explicit tasks without AI',async()=>{
    const before=(await db.query('select id from recruitment_mail_messages order by id')).rows;
    for(const file of ['supabase/migrations/20261218000004_live_recruitment_mail.sql','scripts/recruitment/20261218000005_live_mail_cleanup.sql']){
      const sql=readFileSync(file,'utf8'); await db.exec(sql);await db.exec(sql);
    }
    assert.deepEqual((await db.query('select id from recruitment_mail_messages order by id')).rows,before);
    const report=(await db.query(readFileSync('scripts/recruitment/verify_live_mail.sql','utf8'))).rows[0] as Record<string,unknown>;
    assert.equal(Number(report.mail_columns),131);
    assert.equal(Number(report.mail_tables),7);
    assert.equal(Number(report.columns_pending_cleanup),0);
    assert.equal(report.live_mail_ready,true);
    assert.equal(report.cv_review_ready,false);
    const cvSql=readFileSync('supabase/migrations/20261218000006_cv_review.sql','utf8');
    await db.exec(cvSql);
    const bridge=readFileSync('scripts/recruitment/temporary_mail_compatibility.sql','utf8');
    await db.exec(bridge);
    await db.exec(bridge);
    await db.query('select body_loaded,folder_kind,has_attachments,zoho_read,zoho_flagged from recruitment_mail_inbox limit 1');
    await db.query('select mailbox from candidate_resume_mail_items limit 1');
    await db.exec(cvSql);
    await db.exec(readFileSync('scripts/recruitment/20261218000005_live_mail_cleanup.sql','utf8'));
    assert.deepEqual((await db.query('select id from recruitment_mail_messages order by id')).rows,before);
    const verified=(await db.query(readFileSync('scripts/recruitment/verify_live_mail.sql','utf8'))).rows[0] as Record<string,unknown>;
    assert.equal(verified.cv_review_ready,true);
    assert.equal(Number(verified.mail_tables),8);
    assert.equal(Number(verified.mail_columns),150);
    const base={folder_id:'123',sender:'someone@example.test',recipient:'hr@example.test',received_at:'2026-12-17T00:00:00Z',subject:'News',body:'Never store this'};
    await ingest([{...base,message_id:'skip',signal:'skip'},{...base,message_id:'ref',reference:true},{...base,message_id:'hire',signal:'review'}]);
    assert.deepEqual((await db.query("select message_id,body,task_id is not null as tracked from recruitment_mail_inbox where message_id in ('skip','ref','hire') order by message_id")).rows,
      [{message_id:'hire',body:'',tracked:true},{message_id:'ref',body:'',tracked:false}]);
    for(let i=0;i<2;i++) await db.query("select recruitment_mail_task($1,id) from recruitment_mail_messages where message_id='ref'",[ORG]);
    assert.deepEqual((await db.query("select ai_status from recruitment_mail_tasks where thread_key='ref'")).rows,[{ai_status:'done'}]);
    const d=draft();await saveEmailDraft(client,ORG,USER,d);
    assert.equal((await listEmails(client,ORG,CONN,{status:'draft'})).messages.some(m=>m.id===d.id),true);
  });
});
