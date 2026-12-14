begin;
alter table public.organization_settings add column if not exists requisition_form_settings jsonb,
  add column if not exists requisition_form_version integer not null default 0;
alter table public.recruitment_requisitions add column if not exists form_details jsonb;

create or replace function public.save_requisition_form_settings(p_org uuid,p_version integer,p_settings jsonb)
returns integer language plpgsql set search_path=public as $$
declare version integer;
begin
  insert into organization_settings(organization_id) values(p_org) on conflict(organization_id) do nothing;
  update organization_settings set requisition_form_settings=p_settings,requisition_form_version=requisition_form_version+1
    where organization_id=p_org and requisition_form_version=p_version returning requisition_form_version into version;
  if not found then raise exception 'The form settings changed. Reload before saving.' using errcode='40001'; end if;
  return version;
end $$;
create or replace function public.requisition_form_people(p_org uuid)
returns table(id uuid, user_id uuid, name text, department text, manager_id uuid)
language sql stable set search_path=public as $$
  select p.id, p.user_id, p.name, coalesce(nullif(trim(p.department),''), d.name), p.manager_id
  from recruitment_org_people(p_org) p
  join employee_profiles e on e.id=p.id
  left join departments d on d.id=e.department_id
$$;

create or replace function public.requisition_management_reviewers(p_org uuid,p_user uuid default null)
returns table(id uuid,name text,department text) language plpgsql stable set search_path=public as $$
begin
  if p_user is not null and not exists (
    select 1 from employee_profiles e left join departments d on d.id=e.department_id
    where e.user_id=p_user and (e.organization_id=p_org or e.organization_id is null)
      and lower(trim(coalesce(nullif(trim(e.department),''), d.name)))='management'
  ) then return; end if;
  return query select distinct on (p.user_id) p.user_id,p.name,coalesce(nullif(trim(e.department),''),d.name)
  from recruitment_org_people(p_org) p join employee_profiles e on e.id=p.id
  left join departments d on d.id=e.department_id
  where p.login_active and (p_user is null or p.user_id=p_user)
    and lower(trim(coalesce(nullif(trim(e.department),''),d.name)))='management'
  order by p.user_id,p.id;
end $$;
revoke all on function public.requisition_form_people(uuid),public.save_requisition_form_settings(uuid,integer,jsonb),public.requisition_management_reviewers(uuid,uuid) from public,anon,authenticated;
grant execute on function public.requisition_form_people(uuid),public.save_requisition_form_settings(uuid,integer,jsonb),public.requisition_management_reviewers(uuid,uuid) to service_role;
notify pgrst,'reload schema';
commit;
