begin;

alter type public.app_role add value if not exists 'hr_ops';

create or replace function public.recruitment_open_onboarding(p_org uuid, p_offer uuid, p_now timestamptz)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  offer recruitment_offers%rowtype;
  handover recruitment_handovers%rowtype;
  opened uuid;
  next_status text;
begin
  select * into offer from recruitment_offers where organization_id=p_org and id=p_offer for update;
  if not found or offer.onboarding_removed_at is not null or offer.status not in ('accepted','joined')
    or offer.joining_date is null then return null; end if;
  if not exists (select 1 from candidates where id=offer.candidate_id and organization_id=p_org and removed_at is null)
    then return null; end if;
  select * into strict handover from recruitment_handovers where organization_id=p_org and offer_id=p_offer;
  next_status := case when handover.taken_at is not null then 'taken'
    when offer.status='accepted' and offer.joining_date>(p_now at time zone 'Asia/Kolkata')::date then 'scheduled'
    else 'open' end;
  insert into recruitment_onboarding_cases(organization_id,offer_id,handover_id,joining_date,status,created_at,started_at)
    values(p_org,p_offer,handover.id,offer.joining_date,next_status,p_now,p_now)
    on conflict(offer_id) do nothing returning id into opened;
  if found then return jsonb_build_object('id',opened,'created',true); end if;
  select id into opened from recruitment_onboarding_cases where organization_id=p_org and offer_id=p_offer
    and status<>'cancelled' and onboarding_removed_at is null;
  if not found then return null; end if;
  update recruitment_onboarding_cases set status=next_status, started_at=coalesce(started_at,p_now)
    where id=opened and (status is distinct from next_status or started_at is null);
  return jsonb_build_object('id',opened,'created',false);
end;
$$;

-- Payroll evidence survives archiving or erasing the source recruiting case.
create table public.hr_payroll_joiners (
  onboarding_case_id uuid primary key,
  organization_id uuid not null references public.organizations(id),
  employee_profile_id uuid not null,
  employee_code text not null,
  effective_date date not null,
  confirmed_by uuid not null,
  confirmed_at timestamptz not null default now(),
  unique(organization_id,employee_profile_id)
);
create index hr_payroll_joiners_period on public.hr_payroll_joiners(organization_id,effective_date);
alter table public.hr_payroll_joiners enable row level security;
revoke all on public.hr_payroll_joiners from public,anon,authenticated,service_role;
grant select on public.hr_payroll_joiners to service_role;

create view public.hr_onboarding_workspace with (security_invoker=true) as
select q.*, j.effective_date as actual_joining_date from public.recruitment_onboarding_queue q
left join public.hr_payroll_joiners j on j.organization_id=q.organization_id and j.onboarding_case_id=q.case_id
where q.offer_id is not null or q.candidate_id is null;
revoke all on public.hr_onboarding_workspace from public,anon,authenticated;
grant select on public.hr_onboarding_workspace to service_role;
revoke execute on function public.recruitment_add_salary_onboarding(uuid,uuid) from service_role;

-- Extend the installed writer in place, retaining the archive gates installed after its initial migration.
do $$
declare
  writer text := pg_get_functiondef('public.recruitment_write_onboarding(uuid,uuid,text,jsonb)'::regprocedure);
  replay text := 'if action = ''activate'' and hire.activated_at is not null then return hire.id; end if;';
  date_gate text := 'if hire.joining_date is null or hire.joining_date > today then';
  confirm text := 'update recruitment_onboarding_cases set activated_at = now()';
  case_gate text := 'if hire.status = ''cancelled'' then';
begin
  if strpos(writer,replay)=0 or strpos(writer,date_gate)=0 or strpos(writer,confirm)=0 or strpos(writer,case_gate)=0 then
    raise exception 'Onboarding writer changed. Reconcile before migrating.'; end if;
  writer := replace(writer,case_gate,$gate$
    if hire.salary_member_id is not null and hire.offer_id is null then
      raise exception using errcode='P4090',message='Wait for LOI acceptance before starting onboarding.';
    end if;
    if hire.status = 'cancelled' then$gate$);
  writer := replace(writer,replay,$gate$
    if action='activate' then
      if not exists (select 1 from organization_memberships m where m.organization_id=p_org
        and m.user_id=p_actor and m.is_active and m.role::text='hr_ops') then
        raise exception using errcode='42501',message='Only HR Operations can confirm the actual joining date.';
      end if;
      start_date := (p_input->>'actualJoiningDate')::date;
      if start_date is null or not isfinite(start_date) or start_date>today then
        raise exception using errcode='P4000',message='Enter the actual joining date, today or earlier.';
      end if;
      if hire.activated_at is not null then
        if exists (select 1 from hr_payroll_joiners j where j.onboarding_case_id=hire.id
          and j.effective_date=start_date) then return hire.id; end if;
        raise exception using errcode='P4090',message='Joining was already confirmed. Review the existing record.';
      end if;
    end if;
  $gate$);
  writer := replace(writer,date_gate,'if hire.joining_date is null then');
  writer := replace(writer,confirm,$post$
    insert into hr_payroll_joiners(onboarding_case_id,organization_id,employee_profile_id,employee_code,effective_date,confirmed_by)
      select hire.id,p_org,ep.id,ep.employee_code,start_date,p_actor from employee_profiles ep where ep.id=employee_id;
    update recruitment_onboarding_cases set activated_at = now()$post$);
  execute writer;
end;
$$;
notify pgrst,'reload schema';
commit;
