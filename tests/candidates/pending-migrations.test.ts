import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createRecord } from '../../backend/lib/candidates/records';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

const sql = readFileSync('scripts/recruitment/apply_pending_migrations.sql', 'utf8');
const checker = readFileSync('scripts/recruitment/check_migrations.sql', 'utf8');
const org = '10000000-0000-4000-8000-000000000000';
const user = '20000000-0000-4000-8000-000000000000';
const target = new Set(['03', '07', '08', '09', '10'].map(n => `202611290000${n}`));

async function fixture() {
  const db = await freshDb({identity:false});
  await db.exec('create role service_role');
  for (const migration of ['20261122000002_recruitment_mail', '20261128000004_recruitment_followups',
    '20261128000005_recruitment_sourcing_reports', '20261128000006_recruitment_privacy',
    '20261129000001_recruitment_page_one_guards', '20261129000011_remove_candidate_consent_review']) {
    await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, 'utf8'));
  }
  await db.query('insert into organizations(id) values ($1)', [org]);
  await db.query('insert into auth.users(id) values ($1)', [user]);
  await db.query("insert into organization_settings(organization_id,recruitment_config) values ($1,'{\"outreach\":{\"headcountPlan\":{\"enabled\":false}}}')", [org]);
  await db.exec('drop index candidates_unique_email; drop index candidates_unique_phone');
  await db.exec(readFileSync('supabase/migrations/20261129000012_candidate_identity.sql','utf8'));
  return db;
}

it('applies missing migrations and supports rerunning without restoring consent review', async () => {
  const db = await fixture();
  try {
    await db.exec('drop table recruitment_audit_values, recruitment_employee_master, recruitment_integration_health, recruitment_integration_config');
    const before = await createRecord(pgliteSupabase(db), org, user, { fullName: 'Existing Candidate', email: 'existing@example.test' });
    for (let run = 0; run < 2; run++) {
      await db.exec(sql);
      const { rows } = await db.query<{ script: string; completed: boolean }>(checker);
      assert.ok(rows.filter(r => target.has(r.script.slice(0, 14))).every(r => r.completed));
      assert.equal(rows.find(r => r.script.startsWith('20261129000011'))?.completed, true);
      assert.equal((await db.query('select id from candidate_filter_records where candidate_id=$1', [before.record.candidateId])).rows.length, 1);
    }
    assert.equal((await db.query<{ result: unknown }>('select recruitment_check_headcount($1,$2) as result', [org, user])).rows[0].result, null);
    assert.equal((await db.query<{ allowed: boolean }>("select has_table_privilege('authenticated','recruitment_provider_connections','select') as allowed")).rows[0].allowed, false);
    assert.equal((await db.query<{ allowed: boolean }>("select has_table_privilege('service_role','recruitment_provider_connections','select') as allowed")).rows[0].allowed, true);
  } finally { await db.close(); }
});

it('repairs partial schemas, preserves tokens and duplicate profiles, and reports blocked indexes honestly', async () => {
  const db = await fixture();
  try {
    await db.exec(readFileSync('supabase/migrations/20261129000010_recruitment_provider_connections.sql', 'utf8'));
    await db.query("insert into recruitment_provider_connections(organization_id,provider,refresh_token_enc,client_id) values ($1,'zoho_sign','preserved-test-token','test-client')", [org]);
    await db.query("insert into recruitment_integration_config(organization_id,joining_columns) values ($1,'[{\"key\":\"first_name\"}]')", [org]);
    await db.exec(`alter table recruitment_provider_connections drop column calendar_id;
      alter table recruitment_provider_connections alter column dc drop default;
      alter table recruitment_provider_oauth drop column consumed_at;
      alter table recruitment_provider_links drop column etag;
      alter table recruitment_audit_values drop column before_value;
      alter table recruitment_employee_master drop column manager_email;
      alter table recruitment_integration_health drop column alerted_at;
      drop trigger protect_audit_values on recruitment_audit_values;
      drop trigger erase_audit_values on candidates;`);
    await db.query("insert into candidates(organization_id,full_name,email_key,phone_key) values ($1,'First Candidate','same@example.test','9876543210'),($1,'Second Candidate','same@example.test','9876543210')", [org]);
    for (let run = 0; run < 2; run++) {
      await db.exec(sql);
      const { rows } = await db.query<{ script: string; completed: boolean }>(checker);
      const selected = rows.filter(r => target.has(r.script.slice(0, 14)));
      assert.equal(selected.length, 5);
      assert.deepEqual(selected.filter(r => !r.completed).map(r => r.script.slice(0, 14)), ['20261129000007']);
      assert.equal(rows.find(r => r.script.startsWith('20261129000011'))?.completed, true);
      assert.equal((await db.query<{ count: number }>('select count(*)::int as count from candidates')).rows[0].count, 2);
      assert.equal((await db.query<{ refresh_token_enc: string }>('select refresh_token_enc from recruitment_provider_connections')).rows[0].refresh_token_enc, 'preserved-test-token');
      assert.deepEqual((await db.query<{ joining_columns: unknown }>('select joining_columns from recruitment_integration_config')).rows[0].joining_columns, [{ key: 'first_name' }]);
      assert.equal((await db.query<{ column_default: string }>("select column_default from information_schema.columns where table_schema='public' and table_name='recruitment_provider_connections' and column_name='dc'")).rows[0].column_default, "'com'::text");
    }
    await db.exec("update candidates set email_key='distinct@example.test',phone_key='9876543211' where full_name='Second Candidate'");
    await db.exec(sql);
    const { rows } = await db.query<{ script: string; completed: boolean }>(checker);
    assert.ok(rows.filter(r => target.has(r.script.slice(0, 14))).every(r => r.completed));
  } finally { await db.close(); }
});
