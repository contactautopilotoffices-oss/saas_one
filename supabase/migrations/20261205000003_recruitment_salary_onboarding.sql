begin;

alter table public.recruitment_onboarding_cases
  add column salary_member_id uuid unique references public.candidate_position_members(id) on delete cascade,
  drop constraint recruitment_onboarding_source,
  add constraint recruitment_onboarding_source check (
    (manual_hire is not null and salary_member_id is null and offer_id is null and handover_id is null)
    or (manual_hire is null and (salary_member_id is not null or (offer_id is not null and handover_id is not null)))
  );

create or replace view public.recruitment_onboarding_queue with (security_invoker = true) as
select o.organization_id, coalesce(c.id, o.id) as id, c.id as case_id, o.id as offer_id,
  o.candidate_id, o.position_id, o.status as offer_status, o.joining_date,
  jsonb_build_object('name', p.full_name, 'email', p.email, 'phone', p.phone, 'role', pos.title,
    'department', pos.department, 'location', pos.location) as person,
  coalesce(c.checklist, '[]'::jsonb) as checklist, coalesce(c.revision, 0) as revision,
  c.started_at, c.finalized_at, c.activated_at, c.employee_profile_id,
  (o.status not in ('accepted', 'joined') or coalesce(c.status = 'cancelled', false)) as cancelled,
  p.blacklisted_at is not null as contact_blocked, coalesce(c.created_at, o.created_at) as created_at,
  null::uuid as ready_member_id, null::timestamptz as salary_completed_at
from public.recruitment_offers o
join public.candidates p on p.id = o.candidate_id and p.organization_id = o.organization_id and p.removed_at is null
left join public.candidate_positions pos on pos.id = o.position_id and pos.organization_id = o.organization_id
left join public.recruitment_onboarding_cases c on c.offer_id = o.id and c.organization_id = o.organization_id
where o.onboarding_removed_at is null and c.onboarding_removed_at is null and (o.status in ('accepted', 'joined') or c.started_at is not null)
union all
select c.organization_id, c.id, c.id, null, null, null, null, c.joining_date,
  c.manual_hire, c.checklist, c.revision, c.started_at, c.finalized_at, c.activated_at, c.employee_profile_id,
  c.status = 'cancelled', false, c.created_at, null, null
from public.recruitment_onboarding_cases c where c.manual_hire is not null and c.onboarding_removed_at is null
union all
select m.organization_id, coalesce(c.id, m.id), c.id, null, m.candidate_id, m.position_id, offer.status, c.joining_date,
  jsonb_build_object('name', p.full_name, 'email', p.email, 'phone', p.phone, 'role', pos.title,
    'department', pos.department, 'location', pos.location),
  coalesce(c.checklist, '[]'::jsonb), coalesce(c.revision, 0), c.started_at, c.finalized_at, c.activated_at, c.employee_profile_id,
  false, p.blacklisted_at is not null, coalesce(c.created_at, m.stage_changed_at),
  case when c.id is null then m.id end, m.stage_changed_at
from public.candidate_position_members m
join public.candidates p on p.id=m.candidate_id and p.organization_id=m.organization_id and p.removed_at is null
join public.candidate_positions pos on pos.id=m.position_id and pos.organization_id=m.organization_id and pos.deleted_at is null
left join public.recruitment_onboarding_cases c on c.salary_member_id=m.id and c.organization_id=m.organization_id
left join lateral (
  select o.status from public.recruitment_offers o where o.organization_id=m.organization_id and o.position_id=m.position_id
    and o.candidate_id=m.candidate_id order by o.created_at desc,o.id desc limit 1
) offer on true
where m.stage='salary_completed' and m.deleted_at is null and c.offer_id is null and c.onboarding_removed_at is null
  and not exists (select 1 from public.recruitment_offers o where o.organization_id=m.organization_id
    and o.position_id=m.position_id and o.candidate_id=m.candidate_id and o.status in ('accepted','joined'));

create function public.recruitment_add_salary_onboarding(p_org uuid, p_member uuid)
returns uuid language plpgsql set search_path = public, pg_temp as $$
declare entry uuid;
begin
  perform 1 from candidate_position_members where organization_id=p_org and id=p_member for update;
  select case_id into entry from recruitment_onboarding_queue
    where organization_id=p_org and case_id in (select id from recruitment_onboarding_cases where salary_member_id=p_member);
  if found then return entry; end if;
  if not exists (select 1 from recruitment_onboarding_queue where organization_id=p_org and ready_member_id=p_member) then
    raise exception using errcode='P4090', message='This candidate is no longer ready for offer. Refresh Onboarding.';
  end if;
  insert into recruitment_onboarding_cases(organization_id,salary_member_id) values(p_org,p_member) returning id into entry;
  return entry;
end;
$$;

-- Adopt the existing case when an offer is accepted, preserving the checklist and any HR removal.
create function public.recruitment_link_salary_onboarding() returns trigger language plpgsql set search_path = public, pg_temp as $$
declare member uuid; removed timestamptz;
begin
  select id into member from candidate_position_members where organization_id=new.organization_id
    and candidate_id=new.candidate_id and position_id=new.position_id and deleted_at is null for update;
  update recruitment_onboarding_cases set offer_id=new.id, joining_date=new.joining_date, revision=revision+1
    where organization_id=new.organization_id and salary_member_id=member and offer_id is null
    returning onboarding_removed_at into removed;
  if removed is not null then update recruitment_offers set onboarding_removed_at=removed where id=new.id; end if;
  return new;
end;
$$;
create trigger recruitment_link_salary_onboarding after insert or update of status on public.recruitment_offers
  for each row when (new.status in ('accepted','joined')) execute function public.recruitment_link_salary_onboarding();

create function public.recruitment_link_salary_handover() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  update recruitment_onboarding_cases set handover_id=new.id where organization_id=new.organization_id
    and offer_id=new.offer_id and salary_member_id is not null and handover_id is null;
  return new;
end;
$$;
create trigger recruitment_link_salary_handover after insert on public.recruitment_handovers
  for each row execute function public.recruitment_link_salary_handover();

create function public.recruitment_require_salary_offer() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if exists (select 1 from candidate_position_members m join recruitment_offers o on o.organization_id=m.organization_id
    and o.candidate_id=m.candidate_id and o.position_id=m.position_id
    where m.id=new.salary_member_id and m.organization_id=new.organization_id) then
    raise exception using errcode='P4090', message='Record the joining outcome in Offers before activation.';
  end if;
  return new;
end;
$$;
create trigger recruitment_require_salary_offer before update of activated_at on public.recruitment_onboarding_cases
  for each row when (new.activated_at is not null and new.salary_member_id is not null and new.offer_id is null)
  execute function public.recruitment_require_salary_offer();

revoke all on function public.recruitment_add_salary_onboarding(uuid,uuid), public.recruitment_link_salary_onboarding(),
  public.recruitment_link_salary_handover(), public.recruitment_require_salary_offer() from public, anon, authenticated;
grant execute on function public.recruitment_add_salary_onboarding(uuid,uuid) to service_role;

notify pgrst, 'reload schema';
commit;
