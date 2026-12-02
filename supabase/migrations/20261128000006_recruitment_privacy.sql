begin;

alter table public.candidates
  add column consent_status text not null default 'pending' check (consent_status in ('pending', 'verified', 'archived')),
  add column consent_evidence text check (length(consent_evidence) <= 500),
  add column do_not_contact_at timestamptz;

update public.candidates set consent_status = 'verified'
where removed_at is null and consent_at is not null and consent_basis in ('Job application form', 'Screening questions');
update public.candidates set consent_status = 'archived' where removed_at is not null;
update public.candidates set do_not_contact_at = blacklisted_at
where blacklisted_at is not null and blacklist_reason = 'asked_not_to_contact';

alter table public.candidates add constraint candidate_verified_consent
  check (consent_status <> 'verified' or (consent_at is not null and nullif(trim(consent_basis), '') is not null));

create function public.recruitment_protect_candidate_privacy() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.do_not_contact_at is not null then
    new.do_not_contact_at := old.do_not_contact_at;
  end if;
  if new.blacklist_reason = 'asked_not_to_contact' and new.blacklisted_at is not null then
    new.do_not_contact_at := coalesce(new.do_not_contact_at, new.blacklisted_at);
  end if;
  if new.removed_at is not null then
    new.consent_status := 'archived';
    new.consent_evidence := null;
  elsif new.do_not_contact_at is not null then
    new.blacklisted_at := coalesce(new.blacklisted_at, new.do_not_contact_at);
    new.blacklist_reason := 'asked_not_to_contact';
  end if;
  return new;
end;
$$;
create trigger recruitment_candidate_privacy before insert or update on public.candidates
for each row execute function public.recruitment_protect_candidate_privacy();

-- Preserve the search view's columns and existing dependents.
do $$
declare definition text;
begin
  definition := rtrim(pg_get_viewdef('public.candidate_filter_records'::regclass, true), E'; \n');
  execute 'create or replace view public.candidate_filter_records with (security_invoker = true) as
    select f.* from (' || definition || ') f join public.candidates p
      on p.organization_id = f.organization_id and p.id = f.candidate_id
    where p.consent_status = ''verified'' and p.removed_at is null and p.do_not_contact_at is null';
  definition := rtrim(pg_get_viewdef('public.recruitment_followup_candidates'::regclass, true), E'; \n');
  execute 'create or replace view public.recruitment_followup_candidates with (security_invoker = true) as
    select f.* from (' || definition || ') f
    join public.candidate_position_members m on m.id = f.id and m.organization_id = f.organization_id
    join public.candidates p on p.organization_id = m.organization_id and p.id = m.candidate_id
    where p.consent_status = ''verified'' and p.do_not_contact_at is null';
end;
$$;

create table public.recruitment_retention_policies (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  days_by_status jsonb not null default '{}',
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(days_by_status) = 'object')
);
create table public.recruitment_retention_runs (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  month date not null,
  primary key (organization_id, month)
);
create table public.recruitment_retention_reviews (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  month date not null,
  candidate_id uuid not null references public.candidates(id) on delete cascade,
  status text not null,
  last_activity_at timestamptz not null,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  decision text check (decision in ('keep', 'archive')),
  primary key (organization_id, month, candidate_id)
);

alter table public.recruitment_retention_policies enable row level security;
alter table public.recruitment_retention_runs enable row level security;
alter table public.recruitment_retention_reviews enable row level security;
revoke all on public.recruitment_retention_policies, public.recruitment_retention_runs, public.recruitment_retention_reviews from anon, authenticated;
grant select, insert, update on public.recruitment_retention_policies, public.recruitment_retention_runs, public.recruitment_retention_reviews to service_role;

create view public.recruitment_retention_candidates with (security_invoker = true) as
select c.organization_id, c.id, c.full_name,
  case when latest_offer.status = 'joined' or pipeline.last_stage = 'joined' then 'joined'
    when pipeline.last_kind = 'rejected' or pipeline.last_stage ~ '(^|_)reject(ed)?$' then 'rejected'
    when pipeline.last_stage = 'not_responding' then 'not_responding'
    when pipeline.last_stage = 'on_hold' then 'on_hold' else coalesce(a.status, 'new') end as status,
  greatest(c.created_at, c.last_contacted_at, a.sourcing_date::timestamp at time zone 'Asia/Kolkata', pipeline.last_stage_at, latest_offer.outcome_at) as last_activity_at,
  (coalesce(pipeline.active, false) or exists (
    select 1 from public.recruitment_offers o where o.organization_id = c.organization_id and o.candidate_id = c.id
      and o.status in ('pending', 'approved', 'released', 'accepted')
  ) or exists (
    select 1 from public.recruitment_interviews i where i.organization_id = c.organization_id and i.candidate_id = c.id
      and i.status = 'scheduled'
  ) or exists (
    select 1 from public.recruitment_applications a join public.candidate_positions p
      on p.id = a.position_id and p.organization_id = a.organization_id
    where a.organization_id = c.organization_id and a.candidate_id = c.id and p.status = 'open' and p.deleted_at is null
      and not exists (select 1 from public.candidate_position_members m where m.organization_id = a.organization_id
        and m.position_id = a.position_id and m.candidate_id = a.candidate_id)
  )) as active
from public.candidates c
left join lateral (
  select a.status, a.sourcing_date from public.candidate_applications a
  where a.organization_id = c.organization_id and a.candidate_id = c.id and a.deleted_at is null
  order by a.updated_at desc, a.id limit 1
) a on true
left join lateral (
  select max(m.stage_changed_at) as last_stage_at,
    (array_agg(m.stage order by m.stage_changed_at desc, m.id))[1] as last_stage,
    (array_agg(s.kind order by m.stage_changed_at desc, m.id))[1] as last_kind,
    bool_or(m.deleted_at is null and p.status = 'open' and p.deleted_at is null
      and m.stage not in ('joined', 'backout', 'not_responding', 'already_sourced', 'others')
      and m.stage !~ '(^|_)reject(ed)?$' and coalesce(s.kind, 'progress') <> 'rejected') as active
  from public.candidate_position_members m
  join public.candidate_positions p on p.id = m.position_id and p.organization_id = m.organization_id
  left join public.recruitment_stages s on s.organization_id = m.organization_id and s.key = m.stage and s.deleted_at is null
  where m.organization_id = c.organization_id and m.candidate_id = c.id
) pipeline on true
left join lateral (
  select o.status, greatest(o.joined_at, o.response_at, case when o.status = 'dropped' then o.updated_at end) as outcome_at
  from public.recruitment_offers o
  where o.organization_id = c.organization_id and o.candidate_id = c.id and o.status in ('joined', 'dropped', 'declined')
  order by outcome_at desc nulls last, o.id limit 1
) latest_offer on true
where c.removed_at is null;
revoke all on public.recruitment_retention_candidates from anon, authenticated;
grant select on public.recruitment_retention_candidates to service_role;

create view public.recruitment_retention_queue with (security_invoker = true) as
select r.organization_id, r.candidate_id, r.month, r.status, r.last_activity_at, c.full_name
from public.recruitment_retention_reviews r join public.recruitment_retention_candidates c
  on c.organization_id = r.organization_id and c.id = r.candidate_id
where r.reviewed_at is null and not c.active and c.last_activity_at = r.last_activity_at;
revoke all on public.recruitment_retention_queue from anon, authenticated;
grant select on public.recruitment_retention_queue to service_role;

create function public.recruitment_set_retention(p_org uuid, p_actor uuid, p_name text, p_days jsonb) returns void
language plpgsql set search_path = public as $$
declare old_policy jsonb;
begin
  select days_by_status into old_policy from recruitment_retention_policies where organization_id = p_org for update;
  insert into recruitment_retention_policies (organization_id, days_by_status, updated_by)
    values (p_org, p_days, p_actor)
  on conflict (organization_id) do update set days_by_status = excluded.days_by_status, updated_by = p_actor, updated_at = now();
  insert into recruitment_audit_log (organization_id, user_id, user_name, entity_type, action, before_value, after_value)
    values (p_org, p_actor, p_name, 'retention_policy', 'privacy_review', old_policy, p_days);
end;
$$;

create function public.recruitment_run_retention(p_org uuid, p_month date) returns integer
language plpgsql set search_path = public as $$
declare policy jsonb; count_rows integer;
begin
  if extract(day from p_month) <> 1 then raise exception 'Use the first day of the month'; end if;
  select days_by_status into policy from recruitment_retention_policies where organization_id = p_org;
  if policy is null or policy = '{}' then return 0; end if;
  insert into recruitment_retention_runs (organization_id, month) values (p_org, p_month) on conflict do nothing;
  if not found then return 0; end if;
  insert into recruitment_retention_reviews (organization_id, month, candidate_id, status, last_activity_at)
    select p_org, p_month, c.id, c.status, c.last_activity_at from recruitment_retention_candidates c
    where c.organization_id = p_org and not c.active and policy ? c.status
      and c.last_activity_at + make_interval(days => (policy ->> c.status)::integer) <= p_month::timestamp at time zone 'Asia/Kolkata'
      and not exists (select 1 from recruitment_retention_reviews r where r.organization_id = p_org and r.candidate_id = c.id
        and r.decision = 'archive' and r.reviewed_at >= c.last_activity_at
        and exists (select 1 from candidates p where p.id = c.id and p.consent_status = 'archived'));
  get diagnostics count_rows = row_count;
  return count_rows;
end;
$$;

create function public.recruitment_review_privacy(p_org uuid, p_candidate uuid, p_actor uuid, p_name text,
  p_decision text, p_basis text default null, p_date timestamptz default null, p_evidence text default null, p_month date default null)
returns boolean language plpgsql set search_path = public as $$
declare person candidates%rowtype;
begin
  select * into person from candidates where organization_id = p_org and id = p_candidate and removed_at is null for update;
  if not found then return false; end if;
  if p_decision not in ('verify', 'archive', 'keep', 'do_not_contact') or (p_decision = 'keep' and p_month is null) then
    raise exception using errcode = 'P4220', message = 'Choose a privacy decision.';
  end if;
  if p_month is not null then
    if p_decision not in ('keep', 'archive') or not exists (
      select 1 from recruitment_retention_reviews q join recruitment_retention_candidates c
        on c.id = q.candidate_id and c.organization_id = q.organization_id
      where q.organization_id = p_org and q.candidate_id = p_candidate and q.month = p_month and q.reviewed_at is null
        and not c.active and c.last_activity_at = q.last_activity_at
    ) then raise exception using errcode = 'P4220', message = 'This candidate is no longer due for that review.'; end if;
    update recruitment_retention_reviews set decision = p_decision, reviewed_at = now(), reviewed_by = p_actor
    where organization_id = p_org and candidate_id = p_candidate and month = p_month and reviewed_at is null;
  end if;
  if p_decision = 'verify' then
    if person.do_not_contact_at is not null or p_basis is null or p_date is null or p_date > now() or nullif(trim(p_evidence), '') is null then
      raise exception using errcode = 'P4220', message = 'Record a basis, date and evidence for a candidate who may be contacted.';
    end if;
    update candidates set consent_status = 'verified', consent_at = p_date, consent_basis = p_basis, consent_evidence = p_evidence where id = p_candidate;
  elsif p_decision = 'archive' then
    update candidates set consent_status = 'archived' where id = p_candidate;
  elsif p_decision = 'do_not_contact' then
    update candidates set do_not_contact_at = coalesce(do_not_contact_at, now()) where id = p_candidate;
    update recruitment_application_links set disabled_at = coalesce(disabled_at, now()) where organization_id = p_org and candidate_id = p_candidate;
  end if;
  insert into recruitment_audit_log (organization_id, user_id, user_name, entity_type, entity_id, action, before_value, after_value)
  values (p_org, p_actor, p_name, 'candidate', p_candidate, 'privacy_review',
    jsonb_build_object('status', person.consent_status, 'doNotContact', person.do_not_contact_at is not null),
    jsonb_build_object('decision', p_decision, 'basis', p_basis, 'month', p_month));
  return true;
end;
$$;
revoke all on function public.recruitment_run_retention(uuid,date) from public, anon, authenticated;
revoke all on function public.recruitment_set_retention(uuid,uuid,text,jsonb) from public, anon, authenticated;
revoke all on function public.recruitment_review_privacy(uuid,uuid,uuid,text,text,text,timestamptz,text,date) from public, anon, authenticated;
grant execute on function public.recruitment_run_retention(uuid,date) to service_role;
grant execute on function public.recruitment_set_retention(uuid,uuid,text,jsonb) to service_role;
grant execute on function public.recruitment_review_privacy(uuid,uuid,uuid,text,text,text,timestamptz,text,date) to service_role;

commit;
