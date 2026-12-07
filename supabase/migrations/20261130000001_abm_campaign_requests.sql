-- ===========================================================================
-- ABM campaign requests: what the CRM's "Launch ABM campaign" form writes.
--
-- A request is an INTENT to run an outbound campaign, not the campaign itself.
-- Submitting the form records what was asked for (campaign, property, how many
-- people, by whom) and leaves it 'queued'. Lead sourcing from Oppora and the
-- abm_intake() call are separate steps; see docs/abm/RUNBOOK.md.
--
-- Deliberately a new table rather than reusing crm_campaigns: that one models
-- WhatsApp broadcast/drip sends with their own recipients and message bodies,
-- which is a different shape from an ABM sourcing request.
--
-- Self-contained: depends only on organizations, properties and auth.users, so
-- it can be applied before or after 20261126000001_abm_outbound_system.sql.
--
-- Hardening follows that migration: RLS on with no policies (deny anon and
-- authenticated outright), explicit service_role grants, and nothing
-- schema-wide. Idempotent.
-- ===========================================================================

create extension if not exists "pgcrypto";

create table if not exists abm_campaign_requests (
  id                   uuid primary key default gen_random_uuid(),

  organization_id      uuid not null references organizations(id) on delete cascade,
  created_by           uuid references auth.users(id) on delete set null,

  -- The one-line brief typed in the form, kept verbatim for context.
  intent               text,

  -- Where the leads come from.
  --   'oppora' = discover them with Oppora, which spends credits
  --   'csv'    = the user uploaded a file, so no scraping and no credits
  lead_source          text not null default 'oppora'
                         check (lead_source in ('oppora','csv')),
  csv_filename         text,
  csv_row_count        int,
  csv_leads            jsonb,        -- the parsed rows, held until intake runs

  -- What to run, and where.
  campaign_name        text not null,
  target_property_id   uuid references properties(id) on delete set null,
  target_property_name text,          -- snapshot: survives a property rename or delete
  target_area          text,          -- Andheri East, MIDC, Marol, SEEPZ ...

  -- How many people to reach. Band is what the user picked; min/max are the
  -- numbers it resolved to, stored so a later band rename cannot rewrite history.
  -- 'csv'    = the size came from the uploaded file, not a chosen range
  -- 'custom' = the user typed an exact figure
  -- In both of those, min and max are the same number.
  outreach_band        text not null
                         check (outreach_band in ('1-35','35-50','50-100','csv','custom')),
  outreach_min         int  not null check (outreach_min >= 1),
  outreach_max         int  not null check (outreach_max >= outreach_min),

  -- What the form warned would be consumed, as shown at submit time.
  estimated_credits    int,
  estimate_basis       jsonb,         -- the constants used, so a stale estimate is auditable

  status               text not null default 'queued'
                         check (status in ('queued','sourcing','running','completed','failed','cancelled')),
  status_detail        text,

  requested_at         timestamptz not null default now(),
  started_at           timestamptz,
  completed_at         timestamptz,
  result               jsonb,         -- e.g. the abm_intake() return value

  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

-- Added separately so re-running against an earlier install picks them up.
alter table abm_campaign_requests
  add column if not exists lead_source  text not null default 'oppora';
alter table abm_campaign_requests
  add column if not exists csv_filename text;
alter table abm_campaign_requests
  add column if not exists csv_row_count int;
alter table abm_campaign_requests
  add column if not exists csv_leads    jsonb;

do $$ begin
  alter table abm_campaign_requests
    add constraint abm_campaign_requests_lead_source_check
    check (lead_source in ('oppora','csv'));
exception when duplicate_object then null; end $$;

create index if not exists idx_abm_campaign_requests_org
  on abm_campaign_requests (organization_id, requested_at desc);
create index if not exists idx_abm_campaign_requests_status
  on abm_campaign_requests (status) where status in ('queued','sourcing','running');

-- Own trigger function, so this migration has no ordering dependency on the
-- ABM schema migration.
create or replace function abm_cr_touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists abm_campaign_requests_updated_at on abm_campaign_requests;
create trigger abm_campaign_requests_updated_at before update on abm_campaign_requests
  for each row execute function abm_cr_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Hardening, this table only.
-- ---------------------------------------------------------------------------

alter table abm_campaign_requests enable row level security;

revoke execute on function abm_cr_touch_updated_at() from public, anon, authenticated;
alter function abm_cr_touch_updated_at() set search_path = public, pg_temp;

grant select, insert, update, delete on abm_campaign_requests to service_role;
grant execute on function abm_cr_touch_updated_at() to service_role;
