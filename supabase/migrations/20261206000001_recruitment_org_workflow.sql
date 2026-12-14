begin;

alter table public.organization_settings add column if not exists requisition_notification_rules jsonb;
alter table public.organization_settings add column if not exists recruitment_org_revision bigint not null default 0;

-- Older settings forms write the entire JSON document. Reject a stale grant or department-head overwrite.
create or replace function public.guard_recruitment_org_config()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.recruitment_org_revision > 0 and new.recruitment_org_revision = old.recruitment_org_revision and
     (new.recruitment_config->'raisers' is distinct from old.recruitment_config->'raisers' or
      new.recruitment_config->'hrReviewerIds' is distinct from old.recruitment_config->'hrReviewerIds' or
      new.recruitment_config->'departmentHeads' is distinct from old.recruitment_config->'departmentHeads') then
    raise exception 'The organisation changed. Reload HR Configs before saving.' using errcode='40001';
  end if;
  return new;
end
$$;
drop trigger if exists guard_recruitment_org_config on public.organization_settings;
create trigger guard_recruitment_org_config before update of recruitment_config on public.organization_settings
  for each row execute function public.guard_recruitment_org_config();

alter table public.recruitment_requisition_notices drop constraint if exists recruitment_requisition_notices_channel_check;
alter table public.recruitment_requisition_notices add constraint recruitment_requisition_notices_channel_check check(channel in ('email','whatsapp','app'));
alter table public.recruitment_requisitions add column if not exists approval_route jsonb;
alter table public.recruitment_requisitions drop constraint if exists recruitment_requisitions_current_level_check;
alter table public.recruitment_requisitions add constraint recruitment_requisitions_current_level_check
  check (current_level in ('manager','hod','hr_head','director'));
alter table public.recruitment_requisition_approvals drop constraint if exists recruitment_requisition_approvals_level_check;
alter table public.recruitment_requisition_approvals add constraint recruitment_requisition_approvals_level_check
  check (level in ('manager','hod','hr_head','director'));

create or replace function public.recruitment_internal_roles(p_org uuid, p_user uuid)
returns table (organization_id uuid, user_id uuid, role text) language sql stable set search_path = public as $$
  select distinct m.org, m.person, lower(m.role) from (
    select o.organization_id as org, o.user_id as person, o.role::text as role
    from organization_memberships o where o.is_active and (p_org is null or o.organization_id=p_org)
      and (p_user is null or o.user_id=p_user)
    union all
    select coalesce(p.organization_id,m.organization_id),m.user_id,m.role::text
    from property_memberships m left join properties p on p.id=m.property_id
    where m.is_active and (p_org is null or coalesce(p.organization_id,m.organization_id)=p_org)
      and (p_user is null or m.user_id=p_user)
  ) m join users u on u.id=m.person
  where u.deleted_at is null and m.role !~* 'tenant|vendor|^(resident|client)$'
$$;
revoke all on function public.recruitment_internal_roles(uuid,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_internal_roles(uuid,uuid) to service_role;

-- Resolve older imports by employee code or unique full name only within this company.
create or replace function public.recruitment_org_people(p_org uuid)
returns table (id uuid, user_id uuid, name text, department text, designation text, code text,
  manager_id uuid, manager_hint text, director boolean, login_active boolean, hr_eligible boolean)
language sql stable set search_path = public as $$
  with members as (
    select m.user_id, count(distinct m.organization_id) as orgs,
      bool_or(m.organization_id=p_org) as belongs
    from recruitment_internal_roles(null,null) m group by m.user_id
  ), staff as materialized (
    select e.*, trim(concat_ws(' ', e.first_name,e.last_name)) as display_name, coalesce(m.belongs,false) as login
    from employee_profiles e left join members m on m.user_id=e.user_id left join users u on u.id=e.user_id
    where e.is_active is not false and u.deleted_at is null
      and (e.organization_id=p_org or (e.organization_id is null and (
        (m.belongs and m.orgs=1) or (e.user_id is null and exists(select 1 from organizations where id=p_org)
          and not exists(select 1 from organizations where id<>p_org)))))
      and not exists(select 1 from organization_memberships x where x.user_id=e.user_id and x.organization_id=p_org and x.is_active and x.role::text ~* 'tenant|vendor|^(resident|client)$')
      and not exists(select 1 from property_memberships x left join properties p on p.id=x.property_id
        where x.user_id=e.user_id and coalesce(p.organization_id,x.organization_id)=p_org and x.is_active and x.role::text ~* 'tenant|vendor|^(resident|client)$')
  )
  select e.id,e.user_id,e.display_name,e.department,e.designation,e.employee_code,
    coalesce(link.id,legacy.id), e.reporting_manager_code,coalesce(e.is_director_authority,false),e.login,
    exists(select 1 from organization_memberships o where o.organization_id=p_org and o.user_id=e.user_id and o.is_active and lower(o.role::text) in ('hr','hr_head','hr_manager','hr_ops','recruiter','tech'))
  from staff e
  left join lateral (select s.id from staff s where s.user_id=e.reporting_manager_id order by s.id limit 1) link on true
  left join lateral (
    select (array_agg(s.id))[1] as id from staff s where e.reporting_manager_id is null and
      lower(trim(e.reporting_manager_code)) in (lower(s.employee_code),lower(s.display_name))
    having count(*)=1
  ) legacy on link.id is null
  order by e.display_name,e.id
$$;

create or replace function public.recruitment_reporting_line(p_org uuid,p_user uuid)
returns table(manager uuid, unresolved boolean) language sql stable set search_path = public as $$
  with staff as materialized (select * from recruitment_org_people(p_org))
  select case when m.login_active then m.user_id end,
    (e.manager_id is not null or nullif(trim(e.manager_hint),'') is not null) and (m.user_id is null or not m.login_active)
  from staff e left join staff m on m.id=e.manager_id where e.user_id=p_user
$$;
revoke all on function public.recruitment_reporting_line(uuid,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_reporting_line(uuid,uuid) to service_role;

create or replace function public.recruitment_org_snapshot(p_org uuid)
returns jsonb language sql stable set search_path = public as $$
  with config as (
    select recruitment_config as cfg,requisition_notification_rules as rules,recruitment_org_revision as revision from organization_settings where organization_id=p_org
  ), directory as (
    select coalesce(jsonb_agg(to_jsonb(p) order by p.name,p.id),'[]'::jsonb) as people from recruitment_org_people(p_org) p
  ), state as (
    select jsonb_build_object('people',d.people,'grants',coalesce(c.cfg#>'{raisers,userIds}','[]'),
        'hrReviewerIds',coalesce(c.cfg->'hrReviewerIds',to_jsonb(array_remove(array[(coalesce(c.cfg->'requisitionApprovers',c.cfg))#>>'{hrHead,userId}',(coalesce(c.cfg->'requisitionApprovers',c.cfg))#>>'{hrHead,backupUserId}'],null))),
        'heads',coalesce(c.cfg->'departmentHeads','[]'),'rules',c.rules) as value,coalesce(c.revision,0) as version from directory d left join config c on true
  )
  select value || jsonb_build_object('revision',md5(value::text || version::text)) from state
$$;

create or replace function public.save_recruitment_org(p_org uuid,p_actor uuid,p_revision text,p_changes jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  old_state jsonb; new_state jsonb; change jsonb; employee record; manager record; grants jsonb; heads jsonb;
  touched uuid[] := '{}'; bad boolean;
begin
  insert into organization_settings(organization_id) values(p_org) on conflict(organization_id) do nothing;
  perform 1 from organization_settings where organization_id=p_org for update;
  -- Also serialize with the HR employee editor before comparing its reporting lines.
  perform 1 from employee_profiles where id in (select id from recruitment_org_people(p_org)) order by id for update;
  old_state := recruitment_org_snapshot(p_org);
  if old_state->>'revision' is distinct from p_revision then
    raise exception 'The organisation changed. Reload and review your edits.' using errcode='40001';
  end if;
  grants := old_state->'grants';
  heads := old_state->'heads';
  for change in select value from jsonb_array_elements(coalesce(p_changes->'people','[]')) loop
    select * into strict employee from jsonb_to_recordset(old_state->'people')
      as p(id uuid,user_id uuid,department text,login_active boolean) where id=(change->>'id')::uuid;
    if change ? 'managerId' then
      select * into manager from jsonb_to_recordset(old_state->'people')
        as p(id uuid,user_id uuid,code text) where id=(change->>'managerId')::uuid;
      if change->>'managerId' is not null and manager.id is null then raise exception 'Unknown reporting manager'; end if;
      update employee_profiles set reporting_manager_id=manager.user_id, reporting_manager_code=manager.code,updated_at=now() where id=employee.id;
      touched := array_append(touched,employee.id);
    end if;
    if change ? 'canRaise' then
      if employee.user_id is null or ((change->>'canRaise')::boolean and not employee.login_active) then raise exception 'An active employee login is required'; end if;
      grants := grants - employee.user_id::text;
      if (change->>'canRaise')::boolean then grants := grants || to_jsonb(employee.user_id::text); end if;
    end if;
  end loop;
  if cardinality(touched)>0 then
    with recursive staff as materialized (select id,manager_id from recruitment_org_people(p_org)),
    chain(id,trail,cycle) as (
      select s.id,array[s.id],false from staff s where s.id=any(touched)
      union all select s.manager_id, c.trail || s.manager_id, s.manager_id=any(c.trail)
        from chain c join staff s on s.id=c.id where not c.cycle and s.manager_id is not null
    ) select exists(select 1 from chain where cycle) into bad;
    if bad then raise exception 'This change creates a reporting loop.' using errcode='23514'; end if;
  end if;
  if p_changes ? 'hrReviewerIds' and exists (
    select 1 from jsonb_array_elements_text(p_changes->'hrReviewerIds') as r(id)
    where not (old_state->'hrReviewerIds' ? r.id) and not exists (
      select 1 from jsonb_array_elements(old_state->'people') p
      where p->>'user_id'=r.id and (p->>'hr_eligible')::boolean and (p->>'login_active')::boolean)
  ) then raise exception 'Choose an active HR reviewer in this company.'; end if;
  if p_changes ? 'heads' then
    heads := p_changes->'heads';
    if exists(select 1 from jsonb_array_elements(heads) h where not (old_state->'heads' @> jsonb_build_array(h))
      and not exists(select 1 from jsonb_array_elements(old_state->'people') p
        where p->>'user_id'=h->>'userId' and (p->>'login_active')::boolean and lower(p->>'department')=lower(h->>'department'))) then
      raise exception 'Select an active department head in this company.';
    end if;
  end if;
  update organization_settings set recruitment_org_revision=recruitment_org_revision+1,
    recruitment_config=coalesce(recruitment_config,'{}') || jsonb_build_object('raisers',jsonb_build_object('roles','[]'::jsonb,'userIds',grants),'departmentHeads',heads) || case when p_changes ? 'hrReviewerIds' then jsonb_build_object('hrReviewerIds',p_changes->'hrReviewerIds') else '{}'::jsonb end,
    requisition_notification_rules=coalesce(p_changes->'rules',requisition_notification_rules),updated_at=now()
    where organization_id=p_org;
  new_state := recruitment_org_snapshot(p_org);
  insert into recruitment_stage_changes(organization_id,changed_by,summary,before,after)
    values(p_org,p_actor,'Updated HR organisation and notification settings',jsonb_build_object('revision',p_revision),
      jsonb_build_object('revision',new_state->>'revision','changes',p_changes));
  return new_state;
end
$$;
revoke all on function public.recruitment_org_people(uuid), public.recruitment_org_snapshot(uuid), public.save_recruitment_org(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_org_people(uuid), public.recruitment_org_snapshot(uuid), public.save_recruitment_org(uuid,uuid,text,jsonb) to service_role;

commit;
