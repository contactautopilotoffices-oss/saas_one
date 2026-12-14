-- Who made each ABM cold call.
--
-- The ABM database stamps called_at and the outcome, but not the person, so
-- the tracker could say a call happened and never say who made it. The team
-- needs the tick to carry a name.
--
-- It lives here rather than in the ABM database because this is where users
-- are: the name is resolved from public.users, and the ABM project has no
-- idea who anyone is. One row per logged call; the newest row for a lead is
-- the one shown.
--
-- Self-contained and safe to re-run. Until it is applied the call still logs
-- against the lead in the ABM database; only the name is missing.

create table if not exists abm_call_log (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations(id) on delete cascade,
  -- The lead in the ABM database. No foreign key: that table is in another
  -- project, so this is deliberately a loose reference.
  lead_id          uuid not null,
  called_by        uuid references auth.users(id) on delete set null,
  outcome          text not null,
  called_at        timestamptz not null default now()
);

create index if not exists idx_abm_call_log_lead
  on abm_call_log (lead_id, called_at desc);
create index if not exists idx_abm_call_log_org
  on abm_call_log (organization_id, called_at desc);

-- Deny by default: only the service role, through the API, which already
-- checks the caller is a CRM user of this organization.
alter table abm_call_log enable row level security;

grant select, insert on abm_call_log to service_role;
