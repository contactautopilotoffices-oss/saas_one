begin;
alter table public.candidate_positions add column recruiter_ids uuid[] not null default '{}';
update public.candidate_positions set recruiter_ids=array[recruiter_id] where recruiter_id is not null;
create index candidate_positions_recruiters on public.candidate_positions using gin(recruiter_ids) where deleted_at is null;
create function public.sync_position_recruiters() returns trigger language plpgsql set search_path=public as $$
begin
  if (tg_op='INSERT' and cardinality(new.recruiter_ids)>0) or (tg_op='UPDATE' and new.recruiter_ids is distinct from old.recruiter_ids) then
    new.recruiter_id := new.recruiter_ids[1];
  elsif tg_op='INSERT' or new.recruiter_id is distinct from old.recruiter_id then
    new.recruiter_ids := array_remove(array[new.recruiter_id],null);
  end if;
  return new;
end $$;
create trigger sync_position_recruiters before insert or update of recruiter_id,recruiter_ids on public.candidate_positions for each row execute function public.sync_position_recruiters();

create function public.position_recruiters(p_org uuid) returns table(id uuid,name text) language sql stable set search_path=public as $$
  select distinct m.user_id,coalesce(nullif(u.full_name,''),u.email,'Unnamed') from recruitment_internal_roles(p_org,null) m
  join users u on u.id=m.user_id
  left join requisition_form_people(p_org) p on p.user_id=m.user_id
  where m.role in ('hr','hr_head','hr_manager','hr_ops','recruiter') or lower(trim(p.department)) in ('hr','human resources','human resource')
  order by 2,1
$$;

alter table public.recruitment_outreach_campaigns add column stage_update boolean not null default false;
alter table public.organization_settings add column hrms_disabled_notifications jsonb not null default '{}',
  add column hrms_notification_version integer not null default 0;
create function public.guard_hrms_notification_settings() returns trigger language plpgsql set search_path=public as $$
begin
  if current_user in ('anon','authenticated') and
    (case when tg_op='INSERT' then new.hrms_disabled_notifications <> '{}' or new.hrms_notification_version <> 0
     else new.hrms_disabled_notifications is distinct from old.hrms_disabled_notifications or new.hrms_notification_version <> old.hrms_notification_version end) then
    raise exception 'Update HRMS channels through HR Configs.' using errcode='42501';
  end if;
  return new;
end $$;
create trigger guard_hrms_notification_settings before insert or update of hrms_disabled_notifications,hrms_notification_version on public.organization_settings
  for each row execute function public.guard_hrms_notification_settings();
create function public.save_hrms_notifications(p_org uuid,p_version integer,p_settings jsonb) returns integer language plpgsql set search_path=public as $$
declare v integer;
begin
  insert into organization_settings(organization_id) values(p_org) on conflict(organization_id) do nothing;
  update organization_settings set hrms_disabled_notifications=p_settings,hrms_notification_version=hrms_notification_version+1
    where organization_id=p_org and hrms_notification_version=p_version returning hrms_notification_version into v;
  if not found then raise exception 'Notification settings changed. Reload before saving.' using errcode='40001'; end if;
  return v;
end $$;
revoke all on function public.position_recruiters(uuid),public.save_hrms_notifications(uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.position_recruiters(uuid),public.save_hrms_notifications(uuid,integer,jsonb) to service_role;

alter table public.recruitment_requisition_approvals drop constraint recruitment_requisition_approvals_action_check;
alter table public.recruitment_requisition_approvals add constraint recruitment_requisition_approvals_action_check check(action in
  ('submitted','approved','rejected','sent_back','on_hold','resumed','withdrawn','position_opened','endorsed','still_needed','escalated','edited'));
create function public.audit_department_requisition_edit() returns trigger language plpgsql set search_path=public as $$
declare changes text;
begin
  select string_agg(replace(n.key,'_',' ') || case when n.key in ('jd_text','form_details','jd_pdf_base64') then ' updated'
    else ': ' || coalesce(o.value,'—') || ' → ' || coalesce(n.value,'—') end, E'\n' order by n.key) into changes
  from jsonb_each_text(to_jsonb(new)) n join jsonb_each_text(to_jsonb(old)) o using(key)
  where n.value is distinct from o.value and n.key in ('role_title','department','location','positions','request_type','replacing_name',
    'budget_min_ctc','budget_max_ctc','required_skills','good_to_have_skills','min_experience_years','max_experience_years','jd_file_name',
    'jd_text','jd_pdf_base64','requested_in_plan','qualification','target_joining_date','justification','reporting_manager','internal_mobility','structure_note','role_is_new','form_details');
  if changes is not null then
    insert into recruitment_requisition_approvals(organization_id,requisition_id,level,action,reason,by_user,by_name)
    values(new.organization_id,new.id,old.current_level,'edited',changes,new.updated_by,(select full_name from users where id=new.updated_by));
  end if;
  return new;
end $$;
create trigger audit_department_requisition_edit after update on public.recruitment_requisitions for each row
when (old.current_level in ('manager','hod') and old.status in ('submitted','sent_back') and new.status=old.status and new.current_level=old.current_level and new.updated_by=old.current_approver_id)
execute function public.audit_department_requisition_edit();
create or replace function public.hr_exit_notify(p_id uuid, p_org uuid, p_user uuid, p_exit uuid, p_tab text, p_title text, p_message text)
returns void language plpgsql set search_path=public,pg_temp as $$
begin
  if exists(select 1 from organization_settings where organization_id=p_org and hrms_disabled_notifications->('hr_exit_' || p_tab) ? 'app') then return; end if;
  insert into notifications(id,organization_id,property_id,user_id,notification_type,title,message,deep_link)
  values(p_id,p_org,(select id from properties where organization_id=p_org order by id limit 1),p_user,'HR_EXIT',p_title,p_message,
    '/' || p_org || '/exit-management?tab=' || p_tab || '&case=' || p_exit)
  on conflict(id) do nothing;
end $$;
revoke all on function public.hr_exit_notify(uuid,uuid,uuid,uuid,text,text,text) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
