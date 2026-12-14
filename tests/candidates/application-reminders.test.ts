import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { freshDb } from './db-stub';

test('personal invitations become due from the first successful send and disappear on submission', async () => {
    const db = await freshDb();
    try {
        await db.exec('create role service_role; create table properties(id uuid primary key, organization_id uuid); create table notifications(id uuid primary key,organization_id uuid,property_id uuid not null,user_id uuid,notification_type text,title text,message text,deep_link text)');
        await db.exec(readFileSync('supabase/migrations/20261128000004_recruitment_followups.sql', 'utf8'));
        await db.exec(readFileSync('supabase/migrations/20261214000002_application_followups.sql', 'utf8'));
        const [org, hr, candidate, link, campaign, send] = Array.from({ length: 6 }, () => randomUUID());
        await db.query('insert into organizations(id) values($1)', [org]);
        await db.query('insert into auth.users values($1)', [hr]);
        await db.query("insert into users(id,email) values($1,'hr@example.test')", [hr]);
        await db.query("insert into organization_memberships(organization_id,user_id,role,is_active) values($1,$2,'hr',true)", [org, hr]);
        await db.query("insert into candidates(id,organization_id,full_name) values($1,$2,'Example')", [candidate, org]);
        await db.query("insert into recruitment_application_links(id,organization_id,token,kind,candidate_id) values($1,$2,repeat('x',32),'personal',$3)", [link, org, candidate]);
        await db.query("insert into recruitment_outreach_campaigns(id,organization_id,source,channels,created_by) values($1,$2,'manual','{email}',$3)", [campaign, org, hr]);
        await db.query("insert into recruitment_outreach_sends(id,organization_id,candidate_id,campaign_id,channel,status,link_id) values($1,$2,$3,$4,'email','failed',$5)", [send, org, candidate, campaign, link]);
        const jobs = async () => (await db.query('select * from application_reminder_jobs')).rows;
        assert.equal((await db.query('select * from application_followups')).rows.length, 0);
        await db.query("update recruitment_outreach_sends set status='sent',sent_at=now()-interval '2 hours' where id=$1", [send]);
        assert.equal((await jobs()).length, 0);
        await db.query("insert into application_reminder_rules(organization_id,minutes,recipients,channels) values($1,60,'{team,sender,recruiter}','{app,email}')", [org]);
        assert.equal((await jobs()).length, 2);
        await db.query('update recruitment_outreach_sends set sent_at=now() where id=$1', [send]);
        assert.equal((await jobs()).length, 2);
        await db.query('update application_reminder_rules set enabled=false where organization_id=$1', [org]);
        assert.equal((await jobs()).length, 0);
        await db.query('update application_reminder_rules set enabled=true where organization_id=$1', [org]);
        await db.query('update recruitment_application_links set disabled_at=now() where id=$1', [link]);
        assert.equal((await jobs()).length, 0);
        await db.query('update recruitment_application_links set disabled_at=null where id=$1', [link]);
        const claim = () => db.query<{ claimed: string | null }>("select claim_application_reminder($1,$2,'app') as claimed", [link, hr]);
        await claim();
        assert.equal((await claim()).rows[0].claimed, null);
        assert.equal((await db.query('select * from notifications')).rows.length, 1);
        await assert.rejects(db.query("insert into notifications(id,organization_id,user_id,notification_type) values(gen_random_uuid(),$1,$2,'other')", [org, hr]), { code: '23514' });
        assert.equal((await jobs()).length, 1);
        await db.query("insert into recruitment_applications(organization_id,link_id,candidate_id,consent) values($1,$2,$3,true)", [org, link, candidate]);
        assert.equal((await jobs()).length, 0);
        assert.equal((await db.query('select * from application_followups where submitted_at is null')).rows.length, 0);
        assert.ok((await db.query<{ submitted_at: string }>('select submitted_at from application_reminder_history')).rows[0].submitted_at);
    } finally { await db.close() }
});
