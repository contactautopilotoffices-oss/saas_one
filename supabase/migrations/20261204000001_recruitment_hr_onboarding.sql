begin;

alter table public.recruitment_onboarding_cases
  alter column offer_id drop not null,
  alter column handover_id drop not null,
  alter column joining_date drop not null,
  add column manual_hire jsonb,
  add column started_at timestamptz,
  add column finalized_at timestamptz,
  add column activated_at timestamptz,
  add column employee_profile_id uuid references public.employee_profiles(id) on delete set null,
  add column checklist jsonb not null default '[]' check (jsonb_typeof(checklist) = 'array'),
  add column revision integer not null default 0,
  add column reminder_attempted_at timestamptz,
  add constraint recruitment_onboarding_source check (
    (offer_id is not null and handover_id is not null and manual_hire is null)
    or (offer_id is null and handover_id is null and manual_hire is not null)
  );

create index recruitment_onboarding_cases_org on public.recruitment_onboarding_cases (organization_id, created_at desc);
create unique index recruitment_onboarding_manual_email on public.recruitment_onboarding_cases
  (organization_id, ((manual_hire->>'email')))
  where offer_id is null and activated_at is null and status <> 'cancelled';

create view public.recruitment_onboarding_queue with (security_invoker = true) as
select o.organization_id, coalesce(c.id, o.id) as id, c.id as case_id, o.id as offer_id,
  o.candidate_id, o.position_id, o.status as offer_status, o.joining_date,
  jsonb_build_object('name', p.full_name, 'email', p.email, 'phone', p.phone, 'role', pos.title,
    'department', pos.department, 'location', pos.location) as person,
  coalesce(c.checklist, '[]'::jsonb) as checklist, coalesce(c.revision, 0) as revision,
  c.started_at, c.finalized_at, c.activated_at, c.employee_profile_id,
  (o.status not in ('accepted', 'joined') or coalesce(c.status = 'cancelled', false)) as cancelled,
  p.blacklisted_at is not null as contact_blocked, coalesce(c.created_at, o.created_at) as created_at
from public.recruitment_offers o
join public.candidates p on p.id = o.candidate_id and p.organization_id = o.organization_id and p.removed_at is null
left join public.candidate_positions pos on pos.id = o.position_id and pos.organization_id = o.organization_id
left join public.recruitment_onboarding_cases c on c.offer_id = o.id and c.organization_id = o.organization_id
where o.status in ('accepted', 'joined') or c.started_at is not null
union all
select c.organization_id, c.id, c.id, null, null, null, null, c.joining_date,
  c.manual_hire, c.checklist, c.revision, c.started_at, c.finalized_at, c.activated_at, c.employee_profile_id,
  c.status = 'cancelled', false, c.created_at
from public.recruitment_onboarding_cases c where c.offer_id is null;

revoke all on public.recruitment_onboarding_queue from public, anon, authenticated;
grant select on public.recruitment_onboarding_queue to service_role;

create function public.recruitment_write_onboarding(p_org uuid, p_actor uuid, p_name text, p_input jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  action text := p_input->>'action';
  case_id uuid := (p_input->>'id')::uuid;
  offer_id_input uuid := (p_input->>'offerId')::uuid;
  today date := (now() at time zone 'Asia/Kolkata')::date;
  hire recruitment_onboarding_cases%rowtype;
  offer recruitment_offers%rowtype;
  handover uuid;
  start_date date;
  person jsonb;
  item jsonb;
  item_index integer;
  next_status text;
  employee_id uuid;
  profile_count integer;
  code_number bigint;
  full_name text;
  hire_email text;
begin
  if action = 'add' then
    insert into recruitment_onboarding_cases (organization_id, manual_hire, joining_date)
    values (p_org, p_input->'person', (p_input->>'joiningDate')::date)
    on conflict do nothing returning id into case_id;
    if case_id is null then
      raise exception using errcode = 'P4090', message = 'This email already has a manual onboarding case.';
    end if;
    return case_id;
  end if;

  if case_id is not null then
    select c.offer_id into offer_id_input from recruitment_onboarding_cases c
    where c.organization_id = p_org and c.id = case_id;
    if not found then raise exception using errcode = 'P4040', message = 'Onboarding case not found.'; end if;
  end if;

  -- The offer comes first because the joining trigger also locks the offer before its case.
  if offer_id_input is not null then
    select * into offer from recruitment_offers where organization_id = p_org and id = offer_id_input for update;
    if not found or not exists (select 1 from candidates p where p.id = offer.candidate_id
      and p.organization_id = p_org and p.removed_at is null) then
      raise exception using errcode = 'P4040', message = 'This candidate or offer is unavailable.';
    end if;
    if offer.status not in ('accepted', 'joined') then
      raise exception using errcode = 'P4090', message = 'Only an accepted or joined offer can be onboarded.';
    end if;
  end if;

  if action = 'start' and case_id is null then
    select h.id into handover from recruitment_handovers h where h.organization_id = p_org and h.offer_id = offer.id;
    if handover is null then raise exception using errcode = 'P4090', message = 'Prepare the offer handover first.'; end if;
    insert into recruitment_onboarding_cases (organization_id, offer_id, handover_id, joining_date, status, started_at)
    values (p_org, offer.id, handover, offer.joining_date,
      case when offer.joining_date is null or offer.joining_date > today then 'scheduled' else 'open' end, now())
    on conflict (offer_id) do update
      set started_at = coalesce(recruitment_onboarding_cases.started_at, excluded.started_at)
      where recruitment_onboarding_cases.organization_id = p_org and recruitment_onboarding_cases.status <> 'cancelled'
    returning id into case_id;
    if case_id is null then raise exception using errcode = 'P4090', message = 'This onboarding case was cancelled.'; end if;
    return case_id;
  end if;

  select * into hire from recruitment_onboarding_cases where organization_id = p_org and id = case_id for update;
  if not found then raise exception using errcode = 'P4040', message = 'Onboarding case not found.'; end if;
  if hire.status = 'cancelled' then raise exception using errcode = 'P4090', message = 'This onboarding case was cancelled.'; end if;
  if action = 'start' then
    update recruitment_onboarding_cases set started_at = coalesce(started_at, now()) where id = hire.id;
    return hire.id;
  end if;
  if action = 'activate' and hire.activated_at is not null then return hire.id; end if;
  if hire.started_at is null or hire.activated_at is not null
    or hire.revision is distinct from (p_input->>'revision')::integer then
    raise exception using errcode = 'P4090', message = 'This case changed. Refresh Onboarding and try again.';
  end if;

  if action = 'setup' then
    if hire.finalized_at is not null then raise exception using errcode = 'P4090', message = 'Setup is already finalized.'; end if;
    if (case when hire.offer_id is null then hire.joining_date else offer.joining_date end)
      is distinct from (p_input->>'previousJoiningDate')::date then
      raise exception using errcode = 'P4090', message = 'The joining date changed. Refresh Onboarding before saving.';
    end if;
    start_date := (p_input->>'joiningDate')::date;
    if (p_input->>'finalize')::boolean and start_date is null then
      raise exception using errcode = 'P4000', message = 'Set a joining date before finalizing setup.';
    end if;
    if hire.offer_id is not null and start_date is distinct from offer.joining_date then
      if offer.status <> 'accepted' or start_date is null or coalesce(trim(p_input->>'reason'), '') = '' then
        raise exception using errcode = 'P4000', message = 'Enter a joining date and a reason for changing the offer date.';
      end if;
      perform recruitment_change_joining_date(p_org, offer.id, offer.joining_date, start_date, p_input->>'reason', p_actor, p_name);
    end if;
    update recruitment_onboarding_cases
    set joining_date = start_date,
      checklist = (select coalesce(jsonb_agg(e.value || '{"status":"pending"}'::jsonb order by e.ordinality), '[]')
        from jsonb_array_elements(p_input->'items') with ordinality e),
      finalized_at = case when (p_input->>'finalize')::boolean then now() end,
      revision = revision + 1
    where id = hire.id;
    return hire.id;
  end if;

  if hire.finalized_at is null then raise exception using errcode = 'P4090', message = 'Finalize setup first.'; end if;
  if action = 'review' then
    select e.value, (e.ordinality - 1)::integer into item, item_index
    from jsonb_array_elements(hire.checklist) with ordinality e
    where e.value->>'id' = p_input->>'itemId';
    if item is null then raise exception using errcode = 'P4040', message = 'Checklist item not found.'; end if;
    next_status := p_input->>'status';
    if (item->>'kind' = 'equipment' and next_status not in ('pending', 'verified'))
      or (item->>'kind' <> 'equipment' and not (
        (next_status = 'received' and item->>'status' in ('pending', 'rejected'))
        or (next_status = 'verified' and item->>'status' = 'received')
        or (next_status = 'rejected' and item->>'status' in ('received', 'verified')
          and coalesce(trim(p_input->>'note'), '') <> '')
      )) then
      raise exception using errcode = 'P4090', message = 'Choose an available action for this checklist item.';
    end if;
    update recruitment_onboarding_cases
    set checklist = jsonb_set(checklist, array[item_index::text], item || jsonb_build_object(
        'status', next_status, 'note', case when next_status = 'rejected' then p_input->>'note' end)),
      revision = revision + 1
    where id = hire.id;
    return hire.id;
  end if;

  if action is distinct from 'activate' then raise exception using errcode = 'P4000', message = 'Unknown onboarding action.'; end if;
  if hire.joining_date is null or hire.joining_date > today then
    raise exception using errcode = 'P4090', message = 'The joining date has not arrived.';
  end if;
  if hire.offer_id is not null and offer.status <> 'joined' then
    raise exception using errcode = 'P4090', message = 'Record that the candidate joined in Offers first.';
  end if;
  if exists (select 1 from jsonb_array_elements(hire.checklist) e where (e->>'required')::boolean and e->>'status' <> 'verified') then
    raise exception using errcode = 'P4090', message = 'Complete every required item before activation.';
  end if;
  select q.person into person from recruitment_onboarding_queue q where q.organization_id = p_org and q.case_id = hire.id;
  hire_email := lower(trim(coalesce(person->>'email', '')));
  full_name := regexp_replace(trim(coalesce(person->>'name', '')), '\s+', ' ', 'g');
  if hire_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or full_name = '' then
    raise exception using errcode = 'P4000', message = 'Add a name and valid email to the candidate before activation.';
  end if;

  -- Serialise employee-code allocation and email matching for simultaneous onboarding activations.
  perform 1 from organizations where id = p_org for no key update;
  select count(*), (array_agg(ep.id) filter (where ep.is_active))[1] into profile_count, employee_id
  from employee_profiles ep where ep.organization_id = p_org and lower(trim(ep.email)) = hire_email;
  if profile_count > 1 or (profile_count = 1 and employee_id is null) then
    raise exception using errcode = 'P4090', message = 'Resolve the matching profile in Employee Directory before activating.';
  end if;
  if employee_id is null then
    select coalesce(max(substring(ep.employee_code from '^[Ee]([0-9]{1,14})$')::bigint), 0) + 1 into code_number
    from employee_profiles ep where ep.organization_id = p_org;
    insert into employee_profiles (organization_id, employee_code, first_name, last_name, email, phone, department, designation, location, is_active)
    values (p_org, 'E' || lpad(code_number::text, greatest(3, length(code_number::text)), '0'),
      split_part(full_name, ' ', 1), coalesce(substr(full_name, nullif(strpos(full_name, ' '), 0) + 1), ''),
      hire_email, nullif(person->>'phone', ''), nullif(person->>'department', ''), nullif(person->>'role', ''),
      nullif(person->>'location', ''), true)
    returning id into employee_id;
  end if;
  update recruitment_onboarding_cases set activated_at = now(), employee_profile_id = employee_id, revision = revision + 1 where id = hire.id;
  return hire.id;
end;
$$;

revoke execute on function public.recruitment_write_onboarding(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.recruitment_write_onboarding(uuid, uuid, text, jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
