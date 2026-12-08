-- Every HR user does the HR Ops work on an onboarding case.
-- The User Directory cannot give anyone the HR Ops role, so the steps that asked for it (issue or generate the
-- appointment letter, verify documents or request a correction, join, payroll input) were open to nobody.
-- mh2_ops is the one check behind all of those steps; it now accepts any HR role: HR, HR Executive, HR Head,
-- HR Manager and HR Ops. Site access is unchanged (HR roles already cover every site since 20261208000002).
begin;

create or replace function public.mh2_ops(i mh2_intakes,p_actor uuid) returns boolean
language sql stable set search_path=public,pg_temp as $$
 select mh2_role(i.organization_id,p_actor,'hr_ops','hr','hr_executive','hr_head','hr_manager')
   and mh2_site_access(i.organization_id,p_actor,i.property_id)
$$;
revoke all on function public.mh2_ops(mh2_intakes,uuid) from public,anon,authenticated,service_role;

commit;
notify pgrst,'reload schema';
