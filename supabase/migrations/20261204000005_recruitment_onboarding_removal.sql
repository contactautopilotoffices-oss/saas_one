begin;

alter table public.recruitment_offers add column onboarding_removed_at timestamptz;
alter table public.recruitment_onboarding_cases add column onboarding_removed_at timestamptz;

create or replace view public.recruitment_onboarding_queue with (security_invoker = true) as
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
where o.onboarding_removed_at is null and (o.status in ('accepted', 'joined') or c.started_at is not null)
union all
select c.organization_id, c.id, c.id, null, null, null, null, c.joining_date,
  c.manual_hire, c.checklist, c.revision, c.started_at, c.finalized_at, c.activated_at, c.employee_profile_id,
  c.status = 'cancelled', false, c.created_at
from public.recruitment_onboarding_cases c where c.offer_id is null and c.onboarding_removed_at is null;

create function public.recruitment_remove_onboarding(p_org uuid, p_entry uuid default null)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  offers uuid[];
  manual_cases uuid[];
  removed integer;
  removed_manual integer;
begin
  select array_agg(offer_id) filter (where offer_id is not null),
    array_agg(case_id) filter (where offer_id is null)
  into offers, manual_cases
  from recruitment_onboarding_queue
  where organization_id = p_org and (p_entry is null or id = p_entry);

  -- Joining and setup lock the offer before its case.
  with updated as (
    update recruitment_offers set onboarding_removed_at = now()
    where organization_id = p_org and id = any(offers) and onboarding_removed_at is null
    returning id
  )
  select array_agg(id), count(*) into offers, removed from updated;
  update recruitment_onboarding_cases set onboarding_removed_at = now(), status = 'cancelled', revision = revision + 1
  where organization_id = p_org and id = any(manual_cases) and onboarding_removed_at is null;
  get diagnostics removed_manual = row_count;
  removed := removed + removed_manual;
  if removed = 0 and p_entry is not null then
    raise exception using errcode = 'P4040', message = 'Onboarding entry not found. Refresh the list.';
  end if;
  update recruitment_onboarding_cases set onboarding_removed_at = now(), status = 'cancelled', revision = revision + 1
  where organization_id = p_org and offer_id = any(offers) and onboarding_removed_at is null;
  return removed;
end;
$$;

revoke execute on function public.recruitment_remove_onboarding(uuid,uuid) from public, anon, authenticated;
grant execute on function public.recruitment_remove_onboarding(uuid,uuid) to service_role;

do $$
declare
  opener text := pg_get_functiondef('public.recruitment_open_onboarding(uuid,uuid,timestamptz)'::regprocedure);
  writer text := pg_get_functiondef('public.recruitment_write_onboarding(uuid,uuid,text,jsonb)'::regprocedure);
  opener_gate constant text := 'if not found or offer.status not in';
  writer_gate constant text := 'if offer.status not in';
begin
  if strpos(opener, opener_gate) = 0 or strpos(writer, writer_gate) = 0 then
    raise exception 'Cannot locate the onboarding offer checks';
  end if;
  execute replace(opener, opener_gate, 'if not found or offer.onboarding_removed_at is not null or offer.status not in');
  execute replace(writer, writer_gate, 'if offer.onboarding_removed_at is not null then raise exception using errcode = ''P4090'', message = ''This offer was removed from onboarding.''; end if; ' || writer_gate);
end;
$$;

notify pgrst, 'reload schema';
commit;
