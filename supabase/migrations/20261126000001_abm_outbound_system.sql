-- ===========================================================================
-- ABM outbound system, ported into the saas_one database.
--
-- Source: bdautopilotoffices-oss/abm-autopilot-offices @ 25812c5, vendored at
-- docs/abm/. That build targets a SEPARATE, single-purpose Supabase project.
-- This migration adapts it to run alongside the rest of our schema.
--
-- WHAT DIFFERS FROM UPSTREAM, and why:
--
-- 1. docs/abm/db/04_security.sql is NOT reproduced. It runs
--      revoke execute on all functions in schema public from public, anon, authenticated;
--      revoke all on all tables in schema public from anon, authenticated;
--      alter default privileges in schema public ...
--    Correct in a project that holds nothing else. Here those statements would
--    strip privileges from every function and table in CRM, procurement,
--    tickets, petty cash and the rest. The hardening below is the same intent
--    applied object by object instead.
--
-- 2. organization_id added to abm_leads. Upstream is single-tenant and has no
--    such column; every tenant-scoped table here carries one. Without it any
--    CRM admin of any org would read every org's ABM leads.
--
-- 3. abm_intake() takes an extra trailing p_organization_id, defaulted to null
--    so existing Make calls (campaign, target_office, leads) keep working.
--
-- Everything else — the cadence views, dedup rules, reply classification,
-- phone normalisation — is upstream logic, unchanged, so the 25 assertions in
-- docs/abm/db/99_test.sql still describe it.
--
-- Idempotent: safe to re-run.
-- ===========================================================================

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

do $$ begin
  create type abm_score   as enum ('HOT','WARM','COLD');
exception when duplicate_object then null; end $$;

do $$ begin
  create type abm_persona as enum ('founder','admin','hr','finance','other');
exception when duplicate_object then null; end $$;

do $$ begin
  create type abm_stage   as enum (
    'new','contacted','replied','called','visit_booked',
    'proposal','closed_won','closed_lost','dnc'
  );
exception when duplicate_object then null; end $$;

do $$ begin
  create type abm_intent  as enum ('interested','not_interested','later','question','unknown');
exception when duplicate_object then null; end $$;

do $$ begin
  create type abm_channel as enum ('whatsapp','linkedin','call','email');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------------
-- Do Not Contact. Checked before every send and at intake.
-- ---------------------------------------------------------------------------

create table if not exists abm_dnc (
  id           uuid primary key default gen_random_uuid(),
  phone        text,
  linkedin_url text,
  email        text,
  domain       text,
  reason       text not null default 'said not interested',
  added_at     timestamptz not null default now()
);

create index if not exists abm_dnc_phone_idx    on abm_dnc (phone)        where phone is not null;
create index if not exists abm_dnc_linkedin_idx on abm_dnc (linkedin_url) where linkedin_url is not null;
create index if not exists abm_dnc_domain_idx   on abm_dnc (domain)       where domain is not null;

-- ---------------------------------------------------------------------------
-- Leads
-- ---------------------------------------------------------------------------

create table if not exists abm_leads (
  id                uuid primary key default gen_random_uuid(),

  -- Tenancy. Nullable so an intake that predates org wiring still lands;
  -- the CRM API filters on it, so null rows are invisible until backfilled.
  organization_id   uuid references organizations(id) on delete cascade,

  -- identity
  first_name        text not null,
  last_name         text,
  linkedin_url      text,
  phone             text,          -- normalised to 91XXXXXXXXXX, digits only
  email             text,
  email_status      text,

  -- company
  company           text not null,
  company_domain    text,
  company_location  text,
  target_area       text,          -- Andheri East, MIDC, Marol, SEEPZ ...
  employees         int,
  industry          text,
  designation       text,
  persona           abm_persona not null default 'other',

  -- scoring, written at intake
  score             abm_score not null default 'COLD',
  why_now           text,
  call_opener       text,
  notes             text,

  -- campaign
  campaign          text not null,
  target_office     text not null default 'Andheri East',

  -- pipeline
  stage             abm_stage not null default 'new',

  -- cadence clock. Day N = (current_date - sequence_start) + 1
  sequence_start    date,
  stopped_at        timestamptz,
  stopped_reason    text,
  retry_after       date,          -- +60 days when a sequence ends with no reply

  -- touch log, one timestamp per planned touch
  li_connect_sent_at   timestamptz,
  li_connected_at      timestamptz,
  li_message_sent_at   timestamptz,
  li_followup_sent_at  timestamptz,
  li_final_sent_at     timestamptz,
  wa_intro_sent_at     timestamptz,
  wa_followup_sent_at  timestamptz,
  wa_final_sent_at     timestamptz,
  called_at            timestamptz,
  call_outcome         text,

  -- reply handling
  replied_at        timestamptz,
  reply_channel     abm_channel,
  reply_intent      abm_intent not null default 'unknown',

  -- the three qualifying questions
  q_seats           int,
  q_move_date       text,
  q_preferred_area  text,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Added separately so re-running against an earlier install picks it up.
alter table abm_leads add column if not exists organization_id uuid references organizations(id) on delete cascade;

-- Dedup. Same person = same LinkedIn URL or same phone.
create unique index if not exists abm_leads_linkedin_uniq
  on abm_leads (lower(linkedin_url)) where linkedin_url is not null;
create unique index if not exists abm_leads_phone_uniq
  on abm_leads (phone) where phone is not null;

create index if not exists abm_leads_stage_idx    on abm_leads (stage);
create index if not exists abm_leads_campaign_idx on abm_leads (campaign);
create index if not exists abm_leads_seq_idx      on abm_leads (sequence_start) where stopped_at is null;
create index if not exists idx_abm_leads_org      on abm_leads (organization_id);

-- ---------------------------------------------------------------------------
-- Event log. Every touch and every reply, append only.
-- ---------------------------------------------------------------------------

create table if not exists abm_events (
  id          bigserial primary key,
  lead_id     uuid not null references abm_leads(id) on delete cascade,
  channel     abm_channel not null,
  event       text not null,        -- sent_intro, invite_accepted, reply_in ...
  detail      text,
  payload     jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists abm_events_lead_idx on abm_events (lead_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function abm_day(seq_start date)
returns int language sql immutable as $$
  select case when seq_start is null then null
              else (current_date - seq_start) + 1 end;
$$;

-- Only Indian mobiles are WhatsApp-sendable: 91, then 6-9, then 9 digits.
create or replace function abm_is_sendable_phone(p text)
returns boolean language sql immutable as $$
  select p is not null and p ~ '^91[6-9][0-9]{9}$';
$$;

create or replace function abm_is_dnc(l abm_leads)
returns boolean language sql stable as $$
  select exists (
    select 1 from abm_dnc d
    where (d.phone        is not null and d.phone = l.phone)
       or (d.linkedin_url is not null and lower(d.linkedin_url) = lower(l.linkedin_url))
       or (d.email        is not null and lower(d.email) = lower(l.email))
       or (d.domain       is not null and lower(d.domain) = lower(l.company_domain))
  );
$$;

create or replace function abm_touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists abm_leads_updated_at on abm_leads;
create trigger abm_leads_updated_at before update on abm_leads
  for each row execute function abm_touch_updated_at();

-- Live = sequence running, nobody replied, not on DNC. Every send queue filters on this.
create or replace function abm_is_live(l abm_leads)
returns boolean language sql stable as $$
  select l.sequence_start is not null
     and l.stopped_at is null
     and l.replied_at is null
     and l.stage not in ('dnc','closed_won','closed_lost')
     and not abm_is_dnc(l);
$$;

create or replace function abm_normalise_phone(raw text)
returns text language plpgsql immutable as $$
declare d text;
begin
  if raw is null then return null; end if;
  d := regexp_replace(raw, '[^0-9]', '', 'g');
  if length(d) = 10 and substring(d,1,1) between '6' and '9' then
    return '91' || d;
  elsif length(d) = 12 and left(d,2) = '91' and substring(d,3,1) between '6' and '9' then
    return d;
  elsif length(d) = 11 and left(d,1) = '0' then
    return '91' || right(d,10);
  end if;
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- Cadence queues. One view per touch. Make reads a view, sends, marks sent.
-- >= rather than = so a day missed while a scenario was off is picked up next run.
-- ---------------------------------------------------------------------------

create or replace view v_abm_due_li_connect as
select l.*, abm_day(l.sequence_start) as day_n
from abm_leads l
where abm_is_live(l)
  and l.linkedin_url is not null
  and l.li_connect_sent_at is null
  and abm_day(l.sequence_start) >= 1;

create or replace view v_abm_due_wa_intro as
select l.*, abm_day(l.sequence_start) as day_n
from abm_leads l
where abm_is_live(l)
  and l.score in ('HOT','WARM')
  and abm_is_sendable_phone(l.phone)
  and l.wa_intro_sent_at is null
  and abm_day(l.sequence_start) >= 2;

create or replace view v_abm_due_li_message as
select l.*, abm_day(l.sequence_start) as day_n
from abm_leads l
where abm_is_live(l)
  and l.li_connected_at is not null
  and l.li_message_sent_at is null
  and abm_day(l.sequence_start) >= 3;

-- Deliberately NOT abm_is_live: a reply is a reason to call, not to stop.
-- DNC is still respected.
create or replace view v_abm_call_list as
select
  l.id, l.organization_id, l.first_name, l.last_name, l.phone, l.company, l.designation,
  l.persona, l.score, l.why_now, l.call_opener, l.target_area,
  l.reply_intent, l.replied_at, l.q_seats, l.q_move_date, l.q_preferred_area,
  abm_day(l.sequence_start) as day_n,
  case when l.replied_at is not null then 1 else 2 end as priority
from abm_leads l
where not abm_is_dnc(l)
  and l.called_at is null
  and l.stage not in ('dnc','closed_won','closed_lost')
  and abm_is_sendable_phone(l.phone)
  and (
        l.replied_at is not null
     or (l.score = 'HOT' and abm_day(l.sequence_start) between 4 and 5)
  )
order by priority, l.score, l.company;

create or replace view v_abm_due_wa_followup as
select l.*, abm_day(l.sequence_start) as day_n
from abm_leads l
where abm_is_live(l)
  and l.score in ('HOT','WARM')
  and abm_is_sendable_phone(l.phone)
  and l.wa_intro_sent_at is not null
  and l.wa_followup_sent_at is null
  and abm_day(l.sequence_start) >= 6;

create or replace view v_abm_due_li_followup as
select l.*, abm_day(l.sequence_start) as day_n
from abm_leads l
where abm_is_live(l)
  and l.li_connected_at is not null
  and l.li_message_sent_at is not null
  and l.li_followup_sent_at is null
  and abm_day(l.sequence_start) >= 6;

create or replace view v_abm_due_wa_final as
select l.*, abm_day(l.sequence_start) as day_n
from abm_leads l
where abm_is_live(l)
  and l.score in ('HOT','WARM')
  and abm_is_sendable_phone(l.phone)
  and l.wa_followup_sent_at is not null
  and l.wa_final_sent_at is null
  and abm_day(l.sequence_start) >= 8;

create or replace view v_abm_due_li_final as
select l.*, abm_day(l.sequence_start) as day_n
from abm_leads l
where abm_is_live(l)
  and l.li_connected_at is not null
  and l.li_followup_sent_at is not null
  and l.li_final_sent_at is null
  and abm_day(l.sequence_start) >= 8;

create or replace view v_abm_to_expire as
select l.*, abm_day(l.sequence_start) as day_n
from abm_leads l
where abm_is_live(l)
  and abm_day(l.sequence_start) > 8;

create or replace view v_abm_retry_ready as
select l.*
from abm_leads l
where l.retry_after is not null
  and l.retry_after <= current_date
  and not abm_is_dnc(l)
  and l.stage not in ('dnc','closed_won','closed_lost');

create or replace view v_abm_new_replies as
select
  l.id, l.organization_id, l.first_name, l.last_name, l.phone, l.company, l.designation,
  l.score, l.reply_channel, l.reply_intent, l.replied_at,
  l.q_seats, l.q_move_date, l.q_preferred_area, l.call_opener
from abm_leads l
where l.replied_at is not null
  and l.stage = 'replied'
  and not abm_is_dnc(l)
order by
  case l.reply_intent when 'interested' then 1 when 'question' then 2
                      when 'later' then 3 else 4 end,
  l.replied_at desc;

create or replace view v_abm_pipeline as
select
  organization_id,
  campaign,
  stage,
  count(*) as leads,
  count(*) filter (where score = 'HOT')  as hot,
  count(*) filter (where score = 'WARM') as warm,
  count(*) filter (where score = 'COLD') as cold
from abm_leads
group by organization_id, campaign, stage;

create or replace view v_abm_funnel as
select
  organization_id,
  campaign,
  count(*)                                               as total,
  count(*) filter (where li_connect_sent_at is not null)  as li_invited,
  count(*) filter (where li_connected_at   is not null)   as li_accepted,
  count(*) filter (where wa_intro_sent_at   is not null)   as wa_sent,
  count(*) filter (where replied_at         is not null)   as replied,
  count(*) filter (where reply_intent = 'interested')     as interested,
  count(*) filter (where called_at         is not null)    as called,
  count(*) filter (where stage = 'visit_booked')          as visits_booked,
  count(*) filter (where stage = 'proposal')              as proposals,
  count(*) filter (where stage = 'closed_won')            as won
from abm_leads
group by organization_id, campaign;

-- ---------------------------------------------------------------------------
-- RPC layer. Make calls these; it never writes the tables directly.
-- ---------------------------------------------------------------------------

create or replace function abm_intake(
  p_campaign        text,
  p_target_office   text,
  p_leads           jsonb,
  p_organization_id uuid default null
) returns jsonb language plpgsql as $$
declare
  r       jsonb;
  v_phone text;
  v_li    text;
  n_in    int := 0;
  n_dup   int := 0;
  n_dnc   int := 0;
begin
  for r in select * from jsonb_array_elements(p_leads) loop
    v_phone := abm_normalise_phone(r->>'phone');
    v_li    := nullif(trim(r->>'linkedin_url'), '');

    -- DNC check first, before anything is written.
    if exists (
      select 1 from abm_dnc d
      where (d.phone is not null and d.phone = v_phone)
         or (d.linkedin_url is not null and lower(d.linkedin_url) = lower(v_li))
         or (d.email is not null and lower(d.email) = lower(r->>'email'))
         or (d.domain is not null and lower(d.domain) = lower(r->>'company_domain'))
    ) then
      n_dnc := n_dnc + 1;
      continue;
    end if;

    -- Dedup on LinkedIn URL or phone.
    if exists (
      select 1 from abm_leads l
      where (v_li is not null and lower(l.linkedin_url) = lower(v_li))
         or (v_phone is not null and l.phone = v_phone)
    ) then
      n_dup := n_dup + 1;
      continue;
    end if;

    insert into abm_leads (
      organization_id,
      first_name, last_name, linkedin_url, phone, email, email_status,
      company, company_domain, company_location, target_area, employees,
      industry, designation, persona, score, why_now, call_opener, notes,
      campaign, target_office, sequence_start, stage
    ) values (
      p_organization_id,
      coalesce(nullif(trim(r->>'first_name'),''), 'there'),
      nullif(trim(r->>'last_name'),''),
      v_li,
      v_phone,
      nullif(trim(r->>'email'),''),
      nullif(trim(r->>'email_status'),''),
      coalesce(nullif(trim(r->>'company'),''), 'your company'),
      nullif(trim(r->>'company_domain'),''),
      nullif(trim(r->>'company_location'),''),
      nullif(trim(r->>'target_area'),''),
      nullif(r->>'employees','')::int,
      nullif(trim(r->>'industry'),''),
      nullif(trim(r->>'designation'),''),
      coalesce(nullif(trim(r->>'persona'),'')::abm_persona, 'other'),
      coalesce(nullif(trim(r->>'score'),'')::abm_score, 'COLD'),
      nullif(trim(r->>'why_now'),''),
      nullif(trim(r->>'call_opener'),''),
      nullif(trim(r->>'notes'),''),
      p_campaign,
      p_target_office,
      current_date,
      'new'
    );
    n_in := n_in + 1;
  end loop;

  return jsonb_build_object(
    'inserted', n_in, 'duplicates', n_dup, 'dnc_blocked', n_dnc,
    'campaign', p_campaign
  );
end $$;

create or replace function abm_mark_sent(p_lead uuid, p_touch text)
returns abm_leads language plpgsql as $$
declare out_row abm_leads;
begin
  update abm_leads set
    li_connect_sent_at  = case when p_touch='li_connect'  then now() else li_connect_sent_at  end,
    li_connected_at     = case when p_touch='li_accepted' then now() else li_connected_at     end,
    li_message_sent_at  = case when p_touch='li_message'  then now() else li_message_sent_at  end,
    li_followup_sent_at = case when p_touch='li_followup' then now() else li_followup_sent_at end,
    li_final_sent_at    = case when p_touch='li_final'    then now() else li_final_sent_at    end,
    wa_intro_sent_at    = case when p_touch='wa_intro'    then now() else wa_intro_sent_at    end,
    wa_followup_sent_at = case when p_touch='wa_followup' then now() else wa_followup_sent_at end,
    wa_final_sent_at    = case when p_touch='wa_final'    then now() else wa_final_sent_at    end,
    stage = case when stage = 'new' then 'contacted' else stage end
  where id = p_lead
  returning * into out_row;

  insert into abm_events (lead_id, channel, event)
  values (
    p_lead,
    case when p_touch like 'wa_%' then 'whatsapp'::abm_channel else 'linkedin'::abm_channel end,
    p_touch
  );

  return out_row;
end $$;

create or replace function abm_record_reply(
  p_phone        text,
  p_linkedin_url text,
  p_channel      text,
  p_body         text
) returns jsonb language plpgsql as $$
declare
  v_lead   abm_leads;
  v_phone  text := abm_normalise_phone(p_phone);
  v_intent abm_intent;
  v_body   text := lower(coalesce(p_body,''));
begin
  select * into v_lead from abm_leads
  where (v_phone is not null and phone = v_phone)
     or (p_linkedin_url is not null and lower(linkedin_url) = lower(p_linkedin_url))
  order by created_at desc limit 1;

  if v_lead.id is null then
    return jsonb_build_object('matched', false, 'reason', 'no lead for that phone or profile');
  end if;

  -- Order matters: refusal before interest, because "not interested"
  -- contains "interested".
  if v_body ~ '(not interested|no thanks|no thank you|stop|unsubscribe|remove me|don''t contact|do not contact)' then
    v_intent := 'not_interested';
  elsif v_body ~ '(not right now|not now|later|next year|next quarter|few months|maybe later|busy)' then
    v_intent := 'later';
  elsif v_body ~ '(yes|sure|share|send|interested|options|pricing|price|details|tell me|how much|visit)' then
    v_intent := 'interested';
  elsif v_body ~ '\?' then
    v_intent := 'question';
  else
    v_intent := 'unknown';
  end if;

  update abm_leads set
    replied_at    = coalesce(replied_at, now()),
    reply_channel = p_channel::abm_channel,
    reply_intent  = v_intent,
    stage         = case when v_intent = 'not_interested' then 'dnc'::abm_stage
                         else 'replied'::abm_stage end,
    stopped_at    = now(),
    stopped_reason= 'replied: ' || v_intent
  where id = v_lead.id;

  insert into abm_events (lead_id, channel, event, detail, payload)
  values (v_lead.id, p_channel::abm_channel, 'reply_in', v_intent,
          jsonb_build_object('body', p_body));

  -- A refusal is permanent. Never contact again, on any channel.
  if v_intent = 'not_interested' then
    insert into abm_dnc (phone, linkedin_url, email, reason)
    values (v_lead.phone, v_lead.linkedin_url, v_lead.email, 'said not interested');
  end if;

  return jsonb_build_object(
    'matched', true,
    'lead_id', v_lead.id,
    'name', v_lead.first_name,
    'company', v_lead.company,
    'intent', v_intent,
    'alert', v_intent in ('interested','question')
  );
end $$;

create or replace function abm_record_answers(
  p_lead uuid, p_seats int, p_move_date text, p_area text
) returns abm_leads language sql as $$
  update abm_leads set
    q_seats = coalesce(p_seats, q_seats),
    q_move_date = coalesce(p_move_date, q_move_date),
    q_preferred_area = coalesce(p_area, q_preferred_area)
  where id = p_lead returning *;
$$;

create or replace function abm_mark_called(p_lead uuid, p_outcome text)
returns abm_leads language sql as $$
  update abm_leads set called_at = now(), call_outcome = p_outcome,
    stage = case when stage in ('new','contacted','replied') then 'called'::abm_stage else stage end
  where id = p_lead returning *;
$$;

create or replace function abm_set_stage(p_lead uuid, p_stage text)
returns abm_leads language sql as $$
  update abm_leads set stage = p_stage::abm_stage where id = p_lead returning *;
$$;

create or replace function abm_add_dnc(
  p_phone text, p_linkedin_url text, p_email text, p_domain text, p_reason text
) returns abm_dnc language sql as $$
  insert into abm_dnc (phone, linkedin_url, email, domain, reason)
  values (abm_normalise_phone(p_phone), p_linkedin_url, p_email, p_domain,
          coalesce(p_reason,'manual'))
  returning *;
$$;

create or replace function abm_expire_sequences()
returns jsonb language plpgsql as $$
declare n int;
begin
  with done as (
    update abm_leads l set
      stopped_at = now(),
      stopped_reason = 'no reply through day 8',
      retry_after = current_date + 60,
      stage = case when stage = 'contacted' then 'contacted'::abm_stage else stage end
    where l.id in (select id from v_abm_to_expire)
    returning 1
  )
  select count(*) into n from done;
  return jsonb_build_object('expired', n, 'retry_after_days', 60);
end $$;

-- ===========================================================================
-- Hardening, scoped to ABM objects only.
--
-- Upstream's intent: these tables hold personal contact data and must not be
-- readable with the anon key, which ships in client code. RLS on with no
-- policies denies anon and authenticated outright; service_role bypasses RLS
-- and is what Make and our API route use.
--
-- Applied per object here. Nothing below touches a non-ABM table, function or
-- default privilege.
-- ===========================================================================

alter table abm_leads  enable row level security;
alter table abm_dnc    enable row level security;
alter table abm_events enable row level security;

-- Views run with the owner's privileges by default, which would route around
-- the RLS above. security_invoker makes them run as the caller.
alter view v_abm_due_li_connect   set (security_invoker = on);
alter view v_abm_due_wa_intro     set (security_invoker = on);
alter view v_abm_due_li_message   set (security_invoker = on);
alter view v_abm_call_list        set (security_invoker = on);
alter view v_abm_due_wa_followup  set (security_invoker = on);
alter view v_abm_due_li_followup  set (security_invoker = on);
alter view v_abm_due_wa_final     set (security_invoker = on);
alter view v_abm_due_li_final     set (security_invoker = on);
alter view v_abm_to_expire        set (security_invoker = on);
alter view v_abm_retry_ready      set (security_invoker = on);
alter view v_abm_new_replies      set (security_invoker = on);
alter view v_abm_pipeline         set (security_invoker = on);
alter view v_abm_funnel           set (security_invoker = on);

-- Postgres grants EXECUTE on a new function to PUBLIC, and anon and
-- authenticated inherit it. Revoking from those two alone leaves the PUBLIC
-- grant intact and the function still callable, so revoke from public too.
-- Named one by one rather than "all functions in schema public".
revoke execute on function abm_day(date)                          from public, anon, authenticated;
revoke execute on function abm_is_sendable_phone(text)            from public, anon, authenticated;
revoke execute on function abm_is_dnc(abm_leads)                  from public, anon, authenticated;
revoke execute on function abm_touch_updated_at()                 from public, anon, authenticated;
revoke execute on function abm_is_live(abm_leads)                 from public, anon, authenticated;
revoke execute on function abm_normalise_phone(text)              from public, anon, authenticated;
revoke execute on function abm_intake(text,text,jsonb,uuid)       from public, anon, authenticated;
revoke execute on function abm_mark_sent(uuid,text)               from public, anon, authenticated;
revoke execute on function abm_record_reply(text,text,text,text)  from public, anon, authenticated;
revoke execute on function abm_record_answers(uuid,int,text,text) from public, anon, authenticated;
revoke execute on function abm_mark_called(uuid,text)             from public, anon, authenticated;
revoke execute on function abm_set_stage(uuid,text)               from public, anon, authenticated;
revoke execute on function abm_add_dnc(text,text,text,text,text)  from public, anon, authenticated;
revoke execute on function abm_expire_sequences()                 from public, anon, authenticated;

-- Pin search_path per function. Without this a caller can prepend a schema of
-- their own and shadow the tables these functions touch.
alter function abm_day(date)                          set search_path = public, pg_temp;
alter function abm_is_sendable_phone(text)            set search_path = public, pg_temp;
alter function abm_is_dnc(abm_leads)                  set search_path = public, pg_temp;
alter function abm_touch_updated_at()                 set search_path = public, pg_temp;
alter function abm_is_live(abm_leads)                 set search_path = public, pg_temp;
alter function abm_normalise_phone(text)              set search_path = public, pg_temp;
alter function abm_intake(text,text,jsonb,uuid)       set search_path = public, pg_temp;
alter function abm_mark_sent(uuid,text)               set search_path = public, pg_temp;
alter function abm_record_reply(text,text,text,text)  set search_path = public, pg_temp;
alter function abm_record_answers(uuid,int,text,text) set search_path = public, pg_temp;
alter function abm_mark_called(uuid,text)             set search_path = public, pg_temp;
alter function abm_set_stage(uuid,text)               set search_path = public, pg_temp;
alter function abm_add_dnc(text,text,text,text,text)  set search_path = public, pg_temp;
alter function abm_expire_sequences()                 set search_path = public, pg_temp;

-- service_role explicitly, on ABM objects only.
grant select, insert, update, delete on abm_leads  to service_role;
grant select, insert, update, delete on abm_dnc    to service_role;
grant select, insert, update, delete on abm_events to service_role;
grant usage, select on sequence abm_events_id_seq  to service_role;

grant execute on function abm_day(date)                          to service_role;
grant execute on function abm_is_sendable_phone(text)            to service_role;
grant execute on function abm_is_dnc(abm_leads)                  to service_role;
grant execute on function abm_is_live(abm_leads)                 to service_role;
grant execute on function abm_normalise_phone(text)              to service_role;
grant execute on function abm_intake(text,text,jsonb,uuid)       to service_role;
grant execute on function abm_mark_sent(uuid,text)               to service_role;
grant execute on function abm_record_reply(text,text,text,text)  to service_role;
grant execute on function abm_record_answers(uuid,int,text,text) to service_role;
grant execute on function abm_mark_called(uuid,text)             to service_role;
grant execute on function abm_set_stage(uuid,text)               to service_role;
grant execute on function abm_add_dnc(text,text,text,text,text)  to service_role;
grant execute on function abm_expire_sequences()                 to service_role;

-- Supabase's linter reports "RLS Enabled No Policy" at INFO for the three
-- tables. That is this design working as intended, not a defect.
