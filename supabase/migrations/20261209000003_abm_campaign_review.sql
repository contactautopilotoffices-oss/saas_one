-- ABM campaigns: a written ICP and a mandatory senior review before any run.
--
-- A campaign request now starts life as a draft. Its author writes the ICP
-- (company size, seniority, industries, location, exclusions, why now),
-- sends it for review, and a different CRM admin approves it or sends it
-- back with a note. Only an approved request can be run, because running is
-- what spends Oppora credits and contacts real people.
--
-- review_status defaults to 'approved' so every request that existed before
-- this migration keeps working exactly as it did. New requests are inserted
-- as 'draft' explicitly by the API.
--
-- Self-contained and safe to re-run.

alter table abm_campaign_requests
  add column if not exists icp           jsonb;
alter table abm_campaign_requests
  add column if not exists review_status text not null default 'approved';
alter table abm_campaign_requests
  add column if not exists submitted_by  uuid references auth.users(id) on delete set null;
alter table abm_campaign_requests
  add column if not exists submitted_at  timestamptz;
alter table abm_campaign_requests
  add column if not exists reviewed_by   uuid references auth.users(id) on delete set null;
alter table abm_campaign_requests
  add column if not exists reviewed_at   timestamptz;
alter table abm_campaign_requests
  add column if not exists review_note   text;

do $$ begin
  alter table abm_campaign_requests
    add constraint abm_campaign_requests_review_status_check
    check (review_status in ('draft','in_review','changes_requested','approved'));
exception when duplicate_object then null; end $$;

create index if not exists idx_abm_campaign_requests_review
  on abm_campaign_requests (organization_id, review_status)
  where review_status in ('in_review','changes_requested');
