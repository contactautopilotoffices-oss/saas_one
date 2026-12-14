import { readdirSync, readFileSync } from 'node:fs';
import { freshDb } from './db-stub';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
const sql = (name: string) => readFileSync('supabase/migrations/' + name, 'utf8');
export const fixtureConnection = () => new PGlite({ extensions: { pgcrypto } });
export async function database(connection = fixtureConnection()) {
  const db = await freshDb({ hrmsReview: false }, connection);
  // The production key is protected by Supabase Vault. Local databases use a synthetic test secret.
  await db.exec(
    "create schema vault; create view vault.decrypted_secrets as select 'mh2_salary_v1'::text name,'synthetic-test-key-only'::text decrypted_secret;",
  );
  await db.exec(
    "create role service_role; create schema if not exists storage; create table if not exists storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);create table if not exists notifications(id uuid primary key,organization_id uuid,property_id uuid,user_id uuid,notification_type text,title text,message text,deep_link text); create or replace function auth.uid() returns uuid language sql as 'select null::uuid';",
  );
  await db.exec(
    "alter table properties add column if not exists name text, add column if not exists code text; do $$ begin if to_regtype('public.app_role') is null then create type public.app_role as enum ('hr'); end if; end $$",
  );
  for (
    const file of [
      '20261129000005_recruitment_joining.sql',
      '20261204000001_recruitment_hr_onboarding.sql',
      '20261204000002_hr_exit_management.sql',
      '20261204000005_recruitment_onboarding_removal.sql',
      '20261205000003_recruitment_salary_onboarding.sql',
      '20261206000002_onboarding_activation_requires_offer.sql',
      ...readdirSync('supabase/migrations').filter((n) => /^20261206\d+_mh2_/.test(n)).sort(),
      '20261206000012_hrms_review_workflow.sql',
      '20261208000001_recruitment_loi_joiner_details.sql',
      '20261208000002_mh2_hr_all_sites_requisition_handoff.sql',
      '20261208000003_mh2_hr_head_identity_decision.sql',
      '20261208000004_mh2_hr_head_location_owner.sql',
      '20261208000006_mh2_all_hr_case_work.sql',
      '20261208000007_mh2_onboarding_board.sql',
    ]
  ) await db.exec(sql(file));
  return db;
}
