-- ABM message settings: one row per organization.
--
-- Holds what CRM admins change in the Messages section of the ABM tracker:
-- their edits to the four LinkedIn messages, and the icebreaker that fills
-- "{company} is ..." on both LinkedIn and WhatsApp.
--
-- Only the wording that differs from the defaults is stored. The defaults
-- live in code (frontend/lib/crm/abmMessages.ts), so an organization that has
-- never edited anything has no row, and a wording fix in code reaches everyone
-- who has not overridden that message.
--
-- WhatsApp wording is NOT stored here. It is a template approved by Meta in
-- AiSensy and cannot be changed from this app.
--
-- Self-contained: depends only on organizations. Safe to re-run.
-- Until it is applied the Messages section still shows every message and its
-- preview with the default wording; only saving is unavailable.

create table if not exists abm_message_settings (
  organization_id  uuid primary key references organizations(id) on delete cascade,

  -- { "li_connect": "...", "li_message": "...", "li_followup": "...", "li_final": "..." }
  -- A missing key means "use the default wording".
  linkedin         jsonb not null default '{}'::jsonb,

  -- The clause after "{company} is". Null means "use the safe default".
  icebreaker       text check (icebreaker is null or char_length(icebreaker) <= 90),

  updated_by       uuid references auth.users(id) on delete set null,
  updated_at       timestamptz not null default now(),
  created_at       timestamptz not null default now()
);

-- Deny by default: no policies, so only the service role (the API, which
-- checks the caller is a CRM admin of this organization) can read or write.
alter table abm_message_settings enable row level security;

grant select, insert, update, delete on abm_message_settings to service_role;
