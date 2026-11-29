-- No existing position or headcount classification is rewritten.
begin;
alter table public.candidate_positions add column if not exists requisition_id uuid
  references public.recruitment_requisitions(id) on delete restrict;
create unique index if not exists candidate_positions_requisition_once
  on public.candidate_positions(organization_id, requisition_id) where requisition_id is not null;

create or replace function public.recruitment_check_headcount(p_org uuid, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  plan jsonb;
  entry jsonb;
  request recruitment_requisitions%rowtype;
  used bigint;
  openings integer := 0;
begin
  select recruitment_config #> '{outreach,headcountPlan}' into plan
    from organization_settings where organization_id = p_org;
  if not coalesce((plan ->> 'enabled')::boolean, false) then return null; end if;
  select * into request from recruitment_requisitions where organization_id = p_org and id = p_request and deleted_at is null;
  if not found then raise exception 'Hiring request not found'; end if;
  select value into entry from jsonb_array_elements(plan -> 'entries')
    where lower(trim(value ->> 'role')) = lower(trim(request.role_title))
      and lower(trim(value ->> 'department')) = lower(trim(coalesce(request.department, '')))
      and lower(trim(value ->> 'location')) = lower(trim(coalesce(request.location, ''))) limit 1;
  if entry is not null then openings := (entry ->> 'openings')::integer; end if;
  select coalesce(sum(positions), 0) into used from recruitment_requisitions
    where organization_id = p_org and id <> p_request and status = 'approved' and deleted_at is null
      and decided_at >= (plan ->> 'activatedAt')::timestamptz
      and lower(trim(role_title)) = lower(trim(request.role_title))
      and lower(trim(coalesce(department, ''))) = lower(trim(coalesce(request.department, '')))
      and lower(trim(coalesce(location, ''))) = lower(trim(coalesce(request.location, '')));
  return jsonb_build_object('inPlan', entry is not null and used + request.positions <= openings,
    'openings', openings, 'used', used, 'requested', request.positions);
end;
$$;
revoke execute on function public.recruitment_check_headcount(uuid, uuid) from public, anon, authenticated;
grant execute on function public.recruitment_check_headcount(uuid, uuid) to service_role;

create or replace function public.recruitment_guard_headcount_approval() returns trigger
language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    -- Serialize capacity checks; a waiting approval rechecks after the preceding approval commits.
    perform 1 from organization_settings where organization_id = new.organization_id for update;
    result := recruitment_check_headcount(new.organization_id, new.id);
    if result is not null then
      if not (result ->> 'inPlan')::boolean and old.current_level is distinct from 'director' then
        raise exception using errcode = 'P4090', message = 'The configured plan has no remaining openings for this request. Refresh and send it for Director approval.';
      end if;
      new.in_plan := (result ->> 'inPlan')::boolean;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists recruitment_guard_headcount_approval on public.recruitment_requisitions;
create trigger recruitment_guard_headcount_approval before update on public.recruitment_requisitions
  for each row execute function public.recruitment_guard_headcount_approval();

create or replace function public.recruitment_require_approved_position() returns trigger
language plpgsql security definer set search_path = public as $$
declare request recruitment_requisitions%rowtype;
begin
  -- Existing roles remain usable; new/reopened roles and changes to approved scope require approval.
  if tg_op = 'UPDATE' then
    if (new.status, new.requisition_id, new.title, new.department, new.location, new.openings)
      is not distinct from (old.status, old.requisition_id, old.title, old.department, old.location, old.openings) then return new; end if;
    if new.status <> 'open' then return new; end if;
  end if;
  select * into request from recruitment_requisitions
    where id = new.requisition_id and organization_id = new.organization_id and status = 'approved' and deleted_at is null;
  if not found then raise exception using errcode = 'P4090', message = 'An approved hiring request is required before opening a position.'; end if;
  if lower(trim(new.title)) <> lower(trim(request.role_title))
    or lower(trim(coalesce(new.department, ''))) <> lower(trim(coalesce(request.department, '')))
    or lower(trim(coalesce(new.location, ''))) <> lower(trim(coalesce(request.location, '')))
    or new.openings > request.positions then
    raise exception using errcode = 'P4090', message = 'The position must stay within the role, department, location and openings approved in its hiring request.';
  end if;
  return new;
end;
$$;
drop trigger if exists recruitment_require_approved_position on public.candidate_positions;
create trigger recruitment_require_approved_position before insert or update on public.candidate_positions
  for each row execute function public.recruitment_require_approved_position();
notify pgrst, 'reload schema';
commit;
