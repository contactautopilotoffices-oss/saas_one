-- 1. HR covers all sites. The HR and HR Head roles are organisation-wide in this app: making someone HR in the
--    user directory switches off their property memberships. MH2 asked for a property membership as well, so no
--    HR Executive could be saved as a location's HR owner, nor see that site's cases. An HR, HR Executive or
--    HR Head role now counts as access to every property of the organisation; everyone else still needs an
--    active property membership, exactly as before.
-- 2. The handoff reads the requisition's own choices: its city (location), the property picked on the request
--    form (site) and the reporting manager picked there. The position's free-text location stays the fallback.
--    The function below is 20261208000001's recruitment_open_onboarding with only location, site and
--    manager_ref changed.
begin;

create or replace function public.mh2_site_access(p_org uuid,p_actor uuid,p_site uuid) returns boolean
language sql stable set search_path=public,pg_temp as $$
 select exists(select from properties p where p.id=p_site and p.organization_id=p_org and (
   mh2_role(p_org,p_actor,'hr','hr_executive','hr_head') or
   exists(select from property_memberships m where m.user_id=p_actor and m.property_id=p.id and m.is_active
     and (m.organization_id is null or m.organization_id=p_org))))
$$;

create or replace function public.recruitment_open_onboarding(p_org uuid,p_offer uuid,p_now timestamptz)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare o recruitment_offers%rowtype; h recruitment_handovers%rowtype; p candidates%rowtype; pos candidate_positions%rowtype;
  req jsonb; application jsonb; profile jsonb; intake mh2_intakes%rowtype; existing_case uuid; employment text; manager_ref uuid;
begin
 select * into o from recruitment_offers where organization_id=p_org and id=p_offer for update;
 if not found or o.status not in ('accepted','joined') or o.onboarding_removed_at is not null then return null; end if;
 select * into h from recruitment_handovers where organization_id=p_org and offer_id=p_offer;
 if not found then return null; end if;
 select * into intake from mh2_intakes where organization_id=p_org and offer_id=p_offer;
 if found then
   if intake.admitted_at is not null then
     if not exists(select from mh2_history where intake_id=intake.id and event='offer_replayed') then perform mh2_audit(p_org,intake.case_id,intake.id,null,'offer_replayed'); end if;
     return jsonb_build_object('id',intake.case_id,'created',false); end if;
   if intake.profile ? 'matchedId' then return null; end if;
   if not exists(select from mh2_history where intake_id=intake.id and event='offer_replayed') then perform mh2_audit(p_org,intake.case_id,intake.id,null,'offer_replayed'); end if;
   if intake.profile->>'joiningDate' is distinct from o.joining_date::text then update mh2_intakes set profile=mh2_intakes.profile||jsonb_build_object('joiningDate',o.joining_date),revision=revision+1 where id=intake.id; end if;
   return mh2_admit(p_org,intake.id,null);
 end if;
 select id into existing_case from recruitment_onboarding_cases where organization_id=p_org and offer_id=p_offer and finalized_at is not null;
 if existing_case is not null then return jsonb_build_object('id',existing_case,'created',false); end if;
 if o.status='joined' then return null; end if;
 select * into p from candidates where organization_id=p_org and id=o.candidate_id and removed_at is null;
 if not found then return null; end if;
 select * into pos from candidate_positions where organization_id=p_org and id=o.position_id;
 select to_jsonb(r) into req from recruitment_requisitions r where organization_id=p_org and id=coalesce(o.requisition_id,pos.requisition_id);
 employment:=case pos.employment_type when 'full_time' then 'onroll' when 'internship' then 'intern' when 'contract' then 'contract' end;
 select to_jsonb(a) into application from candidate_applications a where a.organization_id=p_org and a.id=o.application_id and a.candidate_id=p.id;
 -- The manager picked on the request form first; otherwise the older id or unique-name match.
 select u.id into manager_ref from users u where u.id::text=req->'form_details'->'manager'->>'id'
   and exists(select from recruitment_internal_roles(p_org,null) r where r.user_id=u.id);
 if manager_ref is null then
   select (array_agg(u.id))[1] into manager_ref from users u where exists(select from recruitment_internal_roles(p_org,null) r where r.user_id=u.id) and
   (u.id::text=coalesce(req->>'reporting_manager_id',req->>'reporting_manager') or lower(trim(u.full_name))=lower(trim(req->>'reporting_manager'))) having count(*)=1;
 end if;
 -- The letter-of-intent page asks only for what Recruitment lacks, so Recruitment's value comes first and the
 -- candidate's answer fills the gap.
 profile:=jsonb_strip_nulls(jsonb_build_object('name',p.full_name,'email',p.email,
  'phone',coalesce(case when length(mh2_mobile(p.phone)) between 7 and 15 then p.phone end,nullif(o.joiner_details->>'phone',''),p.phone),
  'dob',coalesce(p.date_of_birth::text,application->>'date_of_birth',nullif(o.joiner_details->>'dateOfBirth','')),
  'gender',coalesce(to_jsonb(p)->>'gender',nullif(o.joiner_details->>'gender','')),
  'address',coalesce(to_jsonb(p)->>'current_address',nullif(o.joiner_details->>'currentAddress','')),
  'permanentAddress',nullif(o.joiner_details->>'permanentAddress',''),
  'role',pos.title,'department',pos.department,'location',coalesce(nullif(trim(req->>'location'),''),pos.location),
  'site',coalesce(req->'form_details'->'property'->>'id',pos.location),'employmentType',employment,'grade',to_jsonb(pos)->>'grade','manager',manager_ref,
  'ctc',o.proposed_ctc,'salaryBreakup',o.breakup,'salaryTemplate',case when coalesce(o.breakup,'{}')<>'{}'::jsonb then 'Approved offer '||o.id end,
  'offerDate',(o.released_at at time zone 'Asia/Kolkata')::date,'offerRef',o.id,'approvalRef',case when o.released_at is not null then o.id||'/'||o.approval_revision end,
  'joiningDate',o.joining_date,'noticeServed',coalesce(application->>'notice_period_days',to_jsonb(p)->>'notice_period_days',nullif(o.joiner_details->>'noticePeriodDays','')),
  'requisition',req->>'id','requisitionType',req->>'request_type','replaces',req->>'replacing_name','source',coalesce(application->>'candidate_source',to_jsonb(p)->>'candidate_source'),'candidateId',p.id,'applicationId',o.application_id));
 insert into mh2_intakes(organization_id,offer_id,profile,created_by) values(p_org,p_offer,profile,o.created_by) returning * into intake;
 return mh2_admit(p_org,intake.id,null);
end $$;

-- 3. The workspace also lists hrPeople: the HR Executives, the only people mh2_configure accepts as a location's
--    HR owner or in a delegation, so the settings pickers stop offering every employee. The function is
--    20261206000005's mh2_workspace with only that key added.
create or replace function public.mh2_workspace(p_org uuid,p_actor uuid,p_search text default '',p_offset int default 0) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare hr boolean:=mh2_role(p_org,p_actor,'hr_ops','hr_head','hr','hr_executive','recruiter'); result jsonb;
begin
 if not exists(select from recruitment_internal_roles(p_org,p_actor)) then raise insufficient_privilege; end if;
 with visible as materialized (
  select i.id, i.case_id as "caseId",i.profile->>'name' as name,i.profile->>'role' as role,i.profile->>'department' as department,
   i.profile->>'location' as location,i.profile->>'joiningDate' as "joiningDate",coalesce(l.phase,case when i.profile ? 'matchedId' then 'linked' when i.issues @> array['Offer reference already admitted'] then 'duplicate' else 'handoff' end) as phase,
   l.probation_end as "probationEnd",l.default_outcome as "defaultOutcome",i.created_at
  from mh2_intakes i left join mh2_lifecycle l on l.case_id=i.case_id
  where i.organization_id=p_org and mh2_visible(i,p_actor) and lower(concat_ws(' ',i.profile->>'name',i.profile->>'role',i.profile->>'location',i.profile->>'department')) like '%'||lower(coalesce(p_search,''))||'%'
 ), page as (select * from visible order by created_at desc,id offset greatest(0,p_offset) limit 50)
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(p)-'created_at' order by created_at desc,id) from page p),'[]'),
 'total',(select count(*) from visible),'counts',(select coalesce(jsonb_object_agg(phase,n),'{}') from (select phase,count(*) n from visible group by phase) s),
 'canAdd',mh2_role(p_org,p_actor,'hr_ops','hr_head'),'canConfigure',mh2_role(p_org,p_actor,'hr_head'),'canExport',mh2_can_export(p_org,p_actor),
 'canSetCutoff',mh2_role(p_org,p_actor,'hr_ops','hr_head'),
 'sites',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name) order by p.name),'[]') from properties p where p.organization_id=p_org and (mh2_role(p_org,p_actor,'hr_head') or mh2_site_access(p_org,p_actor,p.id))) else '[]'::jsonb end,
 'people',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.full_name) order by u.full_name),'[]') from users u where exists(select from recruitment_internal_roles(p_org,null) r where r.user_id=u.id)) else '[]'::jsonb end,
 'hrPeople',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.full_name) order by u.full_name),'[]') from users u where exists(select from recruitment_internal_roles(p_org,null) r where r.user_id=u.id and r.role in ('hr','hr_executive'))) else '[]'::jsonb end,
 'settings',case when mh2_role(p_org,p_actor,'hr_head') then mh2_setting(p_org) end,
 'settingsRevision',coalesce((select revision from mh2_settings where organization_id=p_org),0)) into result;
 return result||mh2_insights(p_org,p_actor);
end $$;

revoke all on function recruitment_open_onboarding(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function recruitment_open_onboarding(uuid,uuid,timestamptz) to service_role;

commit;
