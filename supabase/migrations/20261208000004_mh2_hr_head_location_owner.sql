-- HR Heads can be a location's HR owner. Until now only the HR Executive role (hr / hr_executive) could own a
-- location, take a delegation or act as a case's owner, so HR Heads were missing from the owner picker. Each
-- "is this an HR Executive" check that decides ownership now also accepts hr_head:
--   mh2_workspace  hrPeople, the owner and delegation picker list (20261208000002's version)
--   mh2_configure  saving a location owner and a delegation (20261206000005's version)
--   mh2_admit      keeping the configured owner when a handoff is admitted (20261208000003's version)
--   mh2_command    the owner's case actions: verification, induction and other owner tasks (20261206000005's version)
--   mh2_detail     the owner's view of their case (20261208000003's version)
--   mh2_delegator  a delegation to or from an HR Head takes effect (20261206000005's version)
-- Nothing else in these functions changes. The "only HR user at the site" fallback still picks HR Executives only.
begin;

create or replace function public.mh2_delegator(p_org uuid,p_actor uuid,p_owner uuid) returns uuid language sql stable set search_path=public,pg_temp as $$
 select d.owner_id from mh2_delegations d where d.organization_id=p_org and d.delegate_id=p_actor and d.owner_id=p_owner
   and (now() at time zone 'Asia/Kolkata')::date between starts and ends
   and mh2_role(p_org,p_actor,'hr','hr_executive','hr_head') and mh2_role(p_org,p_owner,'hr','hr_executive','hr_head') limit 1
$$;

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
 'hrPeople',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.full_name) order by u.full_name),'[]') from users u where exists(select from recruitment_internal_roles(p_org,null) r where r.user_id=u.id and r.role in ('hr','hr_executive','hr_head'))) else '[]'::jsonb end,
 'settings',case when mh2_role(p_org,p_actor,'hr_head') then mh2_setting(p_org) end,
 'settingsRevision',coalesce((select revision from mh2_settings where organization_id=p_org),0)) into result;
 return result||mh2_insights(p_org,p_actor);
end $$;

create or replace function public.mh2_configure(p_org uuid,p_actor uuid,p_input jsonb) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare site uuid; owner_id_value uuid; delegate uuid; start_on date; end_on date; cfg jsonb;
begin
 perform 1 from organizations where id=p_org for no key update;
 if p_input->>'kind'='cutoff' then
   if not mh2_role(p_org,p_actor,'hr_head','hr_ops') then raise insufficient_privilege; end if;
   start_on:=(p_input->>'date')::date;
   insert into mh2_payroll_calendar values(p_org,date_trunc('month',start_on)::date,start_on) on conflict(organization_id,payroll_month) do update set cutoff=excluded.cutoff;
 else
   if not mh2_role(p_org,p_actor,'hr_head') then raise insufficient_privilege; end if;
   case p_input->>'kind'
   when 'settings' then
     if coalesce((select revision from mh2_settings where organization_id=p_org),0) is distinct from (p_input->>'revision')::int then raise exception using errcode='P4090',message='Configuration changed. Refresh before saving.'; end if;
     cfg:=p_input->'config';
     insert into mh2_settings(organization_id,config,updated_by) values(p_org,cfg,p_actor) on conflict(organization_id) do update set config=mh2_settings.config||excluded.config,updated_by=p_actor,revision=mh2_settings.revision+1;
   when 'owner' then
     site:=(p_input->>'site')::uuid; owner_id_value:=(p_input->>'owner')::uuid;
     if not (mh2_role(p_org,owner_id_value,'hr','hr_executive','hr_head') and mh2_site_access(p_org,owner_id_value,site)) then raise exception using errcode='P4000',message='Choose an active HR Executive or HR Head.'; end if;
     insert into mh2_locations values(p_org,site,owner_id_value) on conflict(property_id) do update set owner_id=excluded.owner_id;
   when 'delegate' then
     owner_id_value:=(p_input->>'owner')::uuid; delegate:=(p_input->>'delegate')::uuid;
     start_on:=(p_input->>'starts')::date; end_on:=(p_input->>'ends')::date;
     if not (mh2_role(p_org,owner_id_value,'hr','hr_executive','hr_head') and mh2_role(p_org,delegate,'hr','hr_executive','hr_head')) or end_on<start_on then raise exception using errcode='P4000',message='Choose active HR users and a valid delegation window.'; end if;
     insert into mh2_delegations values(p_org,owner_id_value,delegate,start_on,end_on) on conflict(organization_id,owner_id,delegate_id,starts) do update set ends=excluded.ends;
   else raise exception using errcode='P4000',message='Unknown setting.';
   end case;
 end if;
 perform mh2_audit(p_org,null,null,p_actor,'configuration_'||(p_input->>'kind'),p_input-'config'||jsonb_build_object('keys',array(select jsonb_object_keys(cfg))));
end $$;

create or replace function public.mh2_admit(p_org uuid,p_id uuid,p_actor uuid,p_decision jsonb default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; p jsonb; missing text[]:='{}'; k text; site uuid; manager uuid; hod uuid; owner_id_value uuid;
  cfg jsonb:=mh2_setting(p_org); identity_matches jsonb; previous_id uuid; chosen jsonb; hide_notice boolean; c uuid; built jsonb; person jsonb;
  card jsonb; legacy_list jsonb; available boolean; role_type text;
begin
  -- Use offer -> organization -> intake -> case lock order on admission and replay.
  perform 1 from recruitment_offers where organization_id=p_org and id=(select offer_id from mh2_intakes where id=p_id and organization_id=p_org) for update;
  perform 1 from organizations where id=p_org for no key update;
  select * into strict i from mh2_intakes where id=p_id and organization_id=p_org for update;
  if i.admitted_at is not null then return jsonb_build_object('id',i.case_id,'created',false); end if;
  p:=i.profile||coalesce(mh2_open_pay(i.id,i.pay_cipher),'{}'); role_type:=p->>'employmentType';
  if nullif(p->>'probationMonths','') is null then
    p:=p||jsonb_strip_nulls(jsonb_build_object('probationMonths',coalesce(cfg->'gradeRules'->(p->>'grade')->>role_type,cfg->'probationMonths'->>role_type)));
    update mh2_intakes set profile=p where id=i.id;
  end if;
  foreach k in array array['name','dob','gender','phone','email','address','role','department','location','site','manager','employmentType','grade',
    'ctc','salaryTemplate','offerDate','offerRef','approvalRef','joiningDate','noticeServed','probationMonths','requisition','requisitionType','source'] loop
    if nullif(trim(p->>k),'') is null then missing:=array_append(missing,k); end if;
  end loop;
  foreach k in array array['dob','offerDate','joiningDate'] loop
    if nullif(p->>k,'') is not null then
      begin
        if (p->>k) !~ '^\d{4}-\d{2}-\d{2}$' or not isfinite((p->>k)::date) or (k='dob' and (p->>k)::date>=current_date) then missing:=array_append(missing,'valid '||k); end if;
      exception when datetime_field_overflow or invalid_datetime_format then missing:=array_append(missing,'valid '||k);
      end;
    end if;
  end loop;
  if (p->>'noticeServed') is not null and (p->>'noticeServed') !~ '^[0-9]{1,4}$' then missing:=array_append(missing,'notice served in days'); end if;
  if p->>'requisitionType'='replacement' and nullif(trim(p->>'replaces'),'') is null then missing:=array_append(missing,'replaces'); end if;
  if p->>'email' is not null and p->>'email' !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then missing:=array_append(missing,'valid email'); end if;
  if p->>'phone' is not null and coalesce(length(mh2_mobile(p->>'phone')),0) not between 7 and 15 then missing:=array_append(missing,'valid mobile'); end if;
  if role_type is not null and role_type not in ('onroll','intern','contract') then missing:=array_append(missing,'employment type'); end if;
  if nullif(p->>'ctc','') is not null and ((p->>'ctc') !~ '^\d{1,12}(\.\d{1,2})?$') then missing:=array_append(missing,'valid CTC'); end if;
  if nullif(p->>'probationMonths','') is not null and (p->>'probationMonths') !~ '^([0-9]|[12][0-9]|3[0-6])$' then missing:=array_append(missing,'valid probation period'); end if;
  if p->>'requisitionType' is not null and p->>'requisitionType' not in ('new','replacement') then missing:=array_append(missing,'requisition type'); end if;
  select (array_agg(id))[1] into site from properties where organization_id=p_org and
    (id::text=p->>'site' or lower(trim(p->>'site')) in (lower(trim(name)),lower(trim(code)))) having count(*)=1;
  if site is null then missing:=array_append(missing,'registered site'); end if;
  select user_id into manager from recruitment_internal_roles(p_org,null) where user_id::text=p->>'manager' limit 1;
  if manager is null then missing:=array_append(missing,'active reporting manager'); end if;
  select (h->>'userId')::uuid into hod from organization_settings s,jsonb_array_elements(coalesce(s.recruitment_config->'departmentHeads','[]')) h
   where s.organization_id=p_org and lower(trim(h->>'department'))=lower(trim(p->>'department'))
   and exists(select from recruitment_internal_roles(p_org,null) where user_id::text=h->>'userId') limit 1;
  if hod is null then missing:=array_append(missing,'department head assignment'); end if;
  select l.owner_id into owner_id_value from mh2_locations l where l.organization_id=p_org and l.property_id=site and
    mh2_role(p_org,l.owner_id,'hr','hr_executive','hr_head') and mh2_site_access(p_org,l.owner_id,site);
  if owner_id_value is null then select (array_agg(distinct r.user_id))[1] into owner_id_value from recruitment_internal_roles(p_org,null) r
   where r.role in ('hr','hr_executive') and mh2_site_access(p_org,r.user_id,site) having count(distinct r.user_id)=1; end if;
  if owner_id_value is null then missing:=array_append(missing,'location HR owner'); end if;
  update mh2_intakes set property_id=site,owner_id=owner_id_value,manager_id=manager,hod_id=hod where id=i.id;
  if cardinality(missing)>0 then
    if i.issues is distinct from missing then
      perform mh2_audit(p_org,null,i.id,p_actor,'handoff_incomplete',jsonb_build_object('fields',missing));
      perform mh2_notice(p_org,null,i.id||':missing:'||md5(missing::text),i.created_by::text,'Complete the onboarding handoff',array_to_string(missing,', '));
    end if;
    update mh2_intakes set issues=missing,matches='[]' where id=i.id;
    return jsonb_build_object('created',false,'intakeId',i.id,'issues',missing);
  end if;
  -- Resolve the reference before creating any employee or checklist.
  select case_id into c from mh2_intakes where organization_id=p_org and admitted_at is not null and lower(trim(profile->>'offerRef'))=lower(trim(p->>'offerRef'));
  if c is not null then
    perform mh2_audit(p_org,c,i.id,p_actor,'duplicate_offer_ignored');
    update mh2_intakes set issues=array['Offer reference already admitted'] where id=i.id;
    return jsonb_build_object('created',false,'duplicate',true);
  end if;
  identity_matches:=mh2_matches(i);
  if jsonb_array_length(identity_matches)>0 then
    if p_decision is null then
      if i.matches is distinct from identity_matches then perform mh2_notify_roles(p_org,null,i.id||':duplicate','Review a possible duplicate','An onboarding handoff needs an identity decision.','hr_ops','hr_head'); end if;
      update mh2_intakes set matches=identity_matches,issues=array['Identity review required'] where id=i.id;
      return jsonb_build_object('created',false,'duplicate',true,'intakeId',i.id);
    end if;
    if not (mh2_role(p_org,p_actor,'hr_head') or (mh2_role(p_org,p_actor,'hr_ops') and mh2_site_access(p_org,p_actor,site))) then raise insufficient_privilege; end if;
    if i.matches is distinct from identity_matches then raise exception using errcode='P4090',message='Review the current identity matches before deciding.'; end if;
    if nullif(trim(p_decision->>'reason'),'') is null or p_decision->>'kind' is null or p_decision->>'kind' not in ('different','rehire','same') then
      raise exception using errcode='P4000',message='Record the identity decision and reason.'; end if;
    if p_decision->>'kind'<>'different' then
      select value into chosen from jsonb_array_elements(identity_matches) where value->>'id'=p_decision->>'matchId';
      if chosen is null then raise exception using errcode='P4090',message='Refresh the possible matches.'; end if;
      if p_decision->>'kind'='rehire' then
        if chosen->>'kind'<>'employee' or (chosen->>'active')::boolean then raise exception using errcode='P4090',message='Choose a previous inactive employee.'; end if;
        previous_id:=(chosen->>'id')::uuid;
      else
        update mh2_intakes set matches=identity_matches,issues=array['Linked to existing person'],profile=profile||jsonb_build_object('matchedId',chosen->>'id') where id=i.id;
        perform mh2_audit(p_org,null,i.id,p_actor,'linked_existing_person',p_decision);
        return jsonb_build_object('created',false,'linked',true);
      end if;
    end if;
    perform mh2_audit(p_org,null,i.id,p_actor,'identity_resolved',p_decision);
  end if;
  if i.legacy_case_id is not null then
    select id into c from recruitment_onboarding_cases where organization_id=p_org and id=i.legacy_case_id and activated_at is null and status<>'cancelled' and onboarding_removed_at is null for update;
    if c is null then raise exception using errcode='P4090',message='The historical case changed. Review it before continuing.'; end if;
  elsif i.offer_id is not null then
    built:=mh2_open_admitted_offer(p_org,i.offer_id,now()); c:=(built->>'id')::uuid;
    if c is null then raise exception using errcode='P4090',message='The offer is no longer available for onboarding.'; end if;
  else
    person:=jsonb_build_object('name',p->>'name','email',lower(trim(p->>'email')),'phone',p->>'phone','role',p->>'role','department',p->>'department','location',p->>'location');
    insert into recruitment_onboarding_cases(organization_id,manual_hire,joining_date,started_at)
      values(p_org,person,(p->>'joiningDate')::date,now()) returning id into c;
  end if;
  update mh2_intakes set case_id=c,admitted_at=now(),issues='{}',matches=identity_matches,previous_employee_id=previous_id,revision=revision+1 where id=i.id;
  insert into mh2_lifecycle(case_id,organization_id,original_joining_date) values(c,p_org,(p->>'joiningDate')::date);
  select checklist into legacy_list from recruitment_onboarding_cases where id=c;
  if i.legacy_case_id is null and exists(select from recruitment_onboarding_cases where id=c and finalized_at is not null) then
    raise exception using errcode='P4090',message='This existing finalized case needs a reviewed checklist migration.'; end if;
  card:=mh2_checklist(p_org,role_type,coalesce((p->>'pfApplicable')::boolean,false));
  if i.legacy_case_id is not null then
    card:=mh2_merge_checklist(c,card,legacy_list);
    perform mh2_audit(p_org,c,i.id,p_actor,'historical_checklist_adopted',jsonb_build_object('items',jsonb_array_length(legacy_list)));
  end if;
  -- Carry over custom preparation tasks when the salary-stage draft is adopted.
  select card||coalesce(jsonb_agg(old),'[]') into card from jsonb_array_elements(legacy_list) old where
    not exists(select from jsonb_array_elements(card) n where n->>'id'=old->>'id' or lower(n->>'label')=lower(old->>'label'));
  update recruitment_onboarding_cases set checklist=card,joining_date=(p->>'joiningDate')::date,finalized_at=coalesce(finalized_at,now()),revision=revision+1 where id=c;
  if i.legacy_case_id is not null then insert into mh2_document_mail(case_id) values(c) on conflict do nothing; end if;
  perform mh2_audit(p_org,c,i.id,p_actor,'case_admitted');
  perform mh2_notice(p_org,c,c||':owner',owner_id_value::text,'New onboarding case','Review the new joiner checklist.');
  perform mh2_notice(p_org,c,c||':manager',manager::text,'New joiner welcome','The candidate has been invited to complete their private checklist.');
  perform mh2_notice(p_org,c,c||':manager-email',(select email from users where id=manager),'New joiner welcome','Your new joiner has been sent their onboarding checklist.','email');
  return jsonb_build_object('id',c,'created',true);
end $$;

create or replace function public.mh2_command(p_org uuid,p_actor uuid,p_case uuid,p_revision int,p_input jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; l mh2_lifecycle%rowtype; c recruitment_onboarding_cases%rowtype; t mh2_tasks%rowtype;
 op text:=p_input->>'action'; reason text:=nullif(trim(p_input->>'reason'),''); outcome text:=p_input->>'outcome';
 d date:=(p_input->>'date')::date; today date:=(now() at time zone 'Asia/Kolkata')::date;
 head boolean; ops boolean; executive boolean; employee uuid; buddy uuid; decision jsonb; opposite jsonb; cfg jsonb;
 new_end date; letter_body text; letter mh2_letters%rowtype; exit_id uuid; audit_details jsonb; stage text; q date;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not coalesce(mh2_visible(i,p_actor),false) then raise insufficient_privilege; end if;
 if i.offer_id is not null then perform 1 from recruitment_offers where id=i.offer_id and organization_id=p_org for update; end if;
 select * into strict c from recruitment_onboarding_cases where id=p_case and organization_id=p_org for update;
 select * into strict l from mh2_lifecycle where case_id=p_case for update;
 head:=mh2_role(p_org,p_actor,'hr_head'); ops:=mh2_ops(i,p_actor);
 executive:=(i.owner_id=p_actor and mh2_role(p_org,p_actor,'hr','hr_executive','hr_head') and mh2_site_access(p_org,p_actor,i.property_id))
    or mh2_delegator(p_org,p_actor,i.owner_id) is not null;
 select user_id into employee from employee_profiles where id=c.employee_profile_id and organization_id=p_org;
 cfg:=mh2_setting(p_org);
 if i.offer_id is not null then perform set_config('mh2.authorized_offer',i.offer_id::text,true); end if;
 if op='join' and ops and c.activated_at is not null and exists(select from hr_payroll_joiners where onboarding_case_id=p_case and effective_date=d)
 then return p_case; end if;
 if l.revision is distinct from p_revision then raise exception using errcode='P4090',message='Another person updated the case. Refresh before saving.'; end if;
 if l.closed_at is not null and op<>'reopen' then raise exception using errcode='P4090',message='This case is closed.'; end if;
 decision:=jsonb_strip_nulls(jsonb_build_object('actor',p_actor,'at',now(),'outcome',outcome,'reason',reason,'date',d));
 audit_details:=decision-'actor'-'at';
 case op
 when 'resend_link' then
   if not (ops or coalesce(executive,false)) then raise insufficient_privilege; end if;
   if c.activated_at is not null then raise exception using errcode='P4090',message='The pre-joining portal has closed.'; end if;
   perform mh2_notice(p_org,p_case,p_case||':portal-link:'||floor(extract(epoch from now())/300),i.profile->>'email','Your private onboarding checklist','Open your private checklist to upload files or confirm the joining date.','email');
 when 'waive' then
   if not head then raise insufficient_privilege; end if;
   if reason is null or l.phase<>'documents' then raise exception using errcode='P4090',message='A pending relieving-letter waiver needs a reason.'; end if;
   if not exists(select from jsonb_array_elements(c.checklist) e where e->>'code'='relieving' and (e->>'required')::boolean) then raise exception using errcode='P4090',message='No mandatory relieving letter to waive.'; end if;
   update recruitment_onboarding_cases set checklist=(select jsonb_agg(case when e->>'code'='relieving' then e||jsonb_build_object('required',false,'waived',true) else e end order by n)
     from jsonb_array_elements(checklist) with ordinality x(e,n)),revision=revision+1 where id=p_case;
 when 'verification' then
   if not ops then raise insufficient_privilege; end if;
   if l.phase<>'verification' or nullif(p_input->>'report','') is null or outcome is null or outcome not in ('clear','discrepancy','unable') then raise exception using errcode='P4090',message='Attach the report after all mandatory documents are verified.'; end if;
   update mh2_lifecycle set verification=outcome,verification_report=p_input->>'report',phase=case when outcome='clear' then 'ready' else 'approval' end,
     approval_head=null,approval_hod=null where case_id=p_case;
   if outcome<>'clear' then
     perform mh2_notify_roles(p_org,p_case,p_case||':bgv-head:'||l.revision,'Verification decision required','Review the non-clear result.','hr_head');
     perform mh2_notice(p_org,p_case,p_case||':bgv-hod:'||l.revision,i.hod_id::text,'Verification decision required','Review the verification outcome.');
   end if;
 when 'verification_head','verification_hod' then
   if (op='verification_head' and not head) or (op='verification_hod' and p_actor is distinct from i.hod_id) then raise insufficient_privilege; end if;
   if l.phase<>'approval' or outcome is null or outcome not in ('proceed','conditional','withdraw') or reason is null then raise exception using errcode='P4090',message='Record a decision and reason on the non-clear result.'; end if;
   opposite:=case op when 'verification_head' then l.approval_hod else l.approval_head end;
   if opposite->>'actor'=p_actor::text then raise insufficient_privilege; end if;
   update mh2_lifecycle set approval_head=case when op='verification_head' then decision else approval_head end,
     approval_hod=case when op='verification_hod' then decision else approval_hod end,
     phase=case when opposite->>'outcome'=outcome and outcome<>'withdraw' then 'ready' else 'approval' end where case_id=p_case;
 when 'withdraw' then
   if not ops then raise insufficient_privilege; end if;
   if reason is null or l.phase<>'approval' or l.approval_head->>'outcome' is distinct from 'withdraw' or l.approval_hod->>'outcome' is distinct from 'withdraw'
    then raise exception using errcode='P4090',message='Withdrawal requires both decisions and a reason.'; end if;
   perform mh2_end_offer(i,p_actor,'withdrawn',reason);
 when 'date_request' then
   if not ops then raise insufficient_privilege; end if;
   if c.activated_at is not null or d is null or d<=c.joining_date or reason is null then raise exception using errcode='P4000',message='Enter a later planned joining date and a reason.'; end if;
   update mh2_lifecycle set date_request=decision,candidate_response_at=now() where case_id=p_case;
   perform mh2_notice(p_org,p_case,p_case||':delay:'||l.revision,i.hod_id::text,'Revised joining date requested','Review the proposed joining date.');
 when 'date_decision' then
   if p_actor is distinct from i.hod_id or l.date_request->>'actor'=p_actor::text then raise insufficient_privilege; end if;
   if c.activated_at is not null or l.date_request is null or reason is null or outcome is null or outcome not in ('approve','decline') then raise exception using errcode='P4090',message='Choose an outcome for the pending date request.'; end if;
   d:=(l.date_request->>'date')::date;
   if outcome='approve' then
     if i.offer_id is not null then perform recruitment_change_joining_date(p_org,i.offer_id,c.joining_date,d,reason,p_actor,null); end if;
     update recruitment_onboarding_cases set joining_date=d,revision=revision+1 where id=p_case;
     update mh2_intakes set profile=jsonb_set(profile,'{joiningDate}',to_jsonb(d)) where id=i.id;
     update mh2_lifecycle set candidate_response_at=null where case_id=p_case;
     perform mh2_notify_roles(p_org,p_case,p_case||':date:'||l.revision,'Joining date revised','Review the revised date on the case.','it','admin');
     perform mh2_notice(p_org,p_case,p_case||':date:'||l.revision,i.manager_id::text,'Joining date revised',d::text);
   end if;
   audit_details:=audit_details||jsonb_build_object('from',c.joining_date,'to',d);
   update mh2_lifecycle set date_request=null where case_id=p_case;
 when 'no_show' then
   if not ops then raise insufficient_privilege; end if;
   if c.activated_at is not null or today<c.joining_date+(cfg->>'noShowDays')::int or reason is null or l.date_request is not null
     or l.candidate_response_at>=c.joining_date::timestamp at time zone 'Asia/Kolkata' or not coalesce((p_input->>'noResponse')::boolean,false) then
     raise exception using errcode='P4090',message='Wait for the no-show window and confirm there was no response.'; end if;
   perform mh2_end_offer(i,p_actor,'no_show',reason);
 when 'join' then
   if not ops then raise insufficient_privilege; end if;
   if l.phase<>'ready' or l.date_request is not null then raise exception using errcode='P4090',message='Complete background verification and resolve any date request before joining.'; end if;
   perform mh2_join(i,d,p_actor);
 when 'buddy' then
   if not coalesce(executive,false) then raise insufficient_privilege; end if;
   buddy:=(p_input->>'userId')::uuid;
   if c.activated_at is null or buddy is not distinct from employee or not exists(select from employee_profiles e where e.organization_id=p_org and e.user_id=buddy and e.is_active
     and (lower(e.department)=lower(i.profile->>'department') or lower(e.location)=lower(i.profile->>'location'))) then raise exception using errcode='P4000',message='Choose an active buddy from the same department or location.'; end if;
   update mh2_lifecycle set buddy_id=buddy where case_id=p_case;
   perform mh2_notice(p_org,p_case,p_case||':buddy:'||l.revision,buddy::text,'Buddy assignment','You are the new joiner’s buddy.');
   perform mh2_notice(p_org,p_case,p_case||':buddy:'||l.revision,employee::text,'Buddy assigned','Your buddy is listed on the case.');
   audit_details:=jsonb_build_object('buddy',buddy);
 when 'pf_override' then
   if not head then raise insufficient_privilege; end if;
   if c.activated_at is null or reason is null or not(p_input ? 'eligible') then raise exception using errcode='P4000',message='Record the statutory override and reason.'; end if;
   update employee_profiles set pf_eligible=(p_input->>'eligible')::boolean where id=c.employee_profile_id and organization_id=p_org;
   audit_details:=audit_details||jsonb_build_object('eligible',p_input->'eligible');
 when 'task','reschedule','ack_ticket' then
   select * into t from mh2_tasks where case_id=p_case and id=(p_input->>'taskId')::uuid for update;
   if not found or t.completed_at is not null then raise exception using errcode='P4090',message='This task is unavailable or complete.'; end if;
   if not coalesce(case t.kind when 'it' then mh2_fulfills(p_org,p_actor,'it') when 'admin' then mh2_fulfills(p_org,p_actor,'admin')
     when 'feedback' then p_actor=employee when 'training' then p_actor=employee when 'policy' then p_actor=employee
     when 'induction' then p_actor=t.assignee_id or (executive and t.code='hr-induction') else p_actor=t.assignee_id end,false) then raise insufficient_privilege; end if;
   if op='reschedule' then
     if t.kind<>'induction' or reason is null or d is null then raise exception using errcode='P4000',message='Choose an induction date and give the reason.'; end if;
     update mh2_tasks set due_on=d where id=t.id;
   elsif op='ack_ticket' then
     if t.kind not in ('it','admin') then raise exception using errcode='P4000',message='Choose an IT or Admin ticket.'; end if;
     update mh2_tasks set acknowledged_at=coalesce(acknowledged_at,now()) where id=t.id;
   else
     if t.kind in ('feedback','checkin') and (t.due_on>today or reason is null) then raise exception using errcode='P4000',message='A due check-in or feedback form requires a response.'; end if;
     update mh2_tasks set acknowledged_at=coalesce(acknowledged_at,now()),completed_at=now(),response=reason,concern=coalesce((p_input->>'concern')::boolean,false) where id=t.id;
     if coalesce((p_input->>'concern')::boolean,false) then perform mh2_notice(p_org,p_case,t.id||':concern',i.owner_id::text,'A check-in needs attention','Review the case.'); end if;
   end if;
   audit_details:=jsonb_build_object('task',t.id,'kind',t.kind,'date',d);
 when 'recommend','hod_review','head_review' then
   if (op='recommend' and p_actor is distinct from i.manager_id) or (op='hod_review' and (p_actor is distinct from i.hod_id or l.recommendation->>'actor'=p_actor::text))
      or (op='head_review' and (not head or p_actor::text in (l.hod_review->>'actor',l.recommendation->>'actor'))) then raise insufficient_privilege; end if;
   if l.phase<>'probation' or reason is null or outcome is null or outcome not in ('confirm','extend','separate','send_back') then raise exception using errcode='P4090',message='Open probation review and record an outcome with supporting comments.'; end if;
   if outcome in ('extend','separate') and (d is null or (outcome='extend' and d<=greatest(l.probation_end,today))) then raise exception using errcode='P4000',message='Enter the agreed end date.'; end if;
   if op='recommend' then
     if outcome='send_back' or l.recommendation is not null then raise exception using errcode='P4090',message='A recommendation is already awaiting review.'; end if;
     update mh2_lifecycle set recommendation=decision where case_id=p_case;
     perform mh2_notice(p_org,p_case,p_case||':recommend:'||l.revision,i.hod_id::text,'Probation recommendation ready','Review the recommendation.');
   elsif op='hod_review' then
     if l.recommendation is null or l.hod_review is not null then raise exception using errcode='P4090',message='A manager recommendation is required.'; end if;
     update mh2_lifecycle set recommendation=case when outcome='send_back' then null else recommendation end,hod_review=case when outcome<>'send_back' then decision end where case_id=p_case;
     perform mh2_notify_roles(p_org,p_case,p_case||':review:'||l.revision,'Probation review updated','Review the decision queue.','hr_head');
   else
     if l.hod_review is null then raise exception using errcode='P4090',message='Department head review is required.'; end if;
     if outcome='send_back' then update mh2_lifecycle set hod_review=null where case_id=p_case;
     else
       update mh2_lifecycle set final_review=decision,phase='letter' where case_id=p_case;
       if outcome<>'separate' then
         letter_body:=coalesce(cfg->'letterTemplates'->>outcome,'');
         letter_body:=replace(replace(replace(replace(letter_body,'{{name}}',i.profile->>'name'),'{{role}}',i.profile->>'role'),
           '{{employee_code}}',(select employee_code from employee_profiles where id=c.employee_profile_id)),
           '{{end_date}}',coalesce(d,l.probation_end)::text);
         insert into mh2_letters(case_id,round,outcome,body) values(p_case,l.review_round,outcome,letter_body);
       end if;
       perform mh2_notify_roles(p_org,p_case,p_case||':letter:'||l.revision,'Probation decision approved','Review the letter or separation handoff.','hr_ops');
     end if;
   end if;
 when 'save_letter','release_letter' then
   if not ops then raise insufficient_privilege; end if;
   select * into letter from mh2_letters where case_id=p_case and round=l.review_round for update;
   if l.phase<>'letter' or not found then raise exception using errcode='P4090',message='No approved letter for this review.'; end if;
   if letter.released_at is not null then raise exception using errcode='P4090',message='This version was already released.'; end if;
   if op='save_letter' then update mh2_letters set body=p_input->>'body' where id=letter.id;
   else
     if nullif(trim(letter.body),'') is null then raise exception using errcode='P4090',message='Add approved letter text and fill the placeholders before release.'; end if;
     if letter.body ~ '\{\{|\}\}|\[\[|\]\]' then raise exception using errcode='P4090',message='Fill the missing placeholder '||coalesce(substring(letter.body from '\{\{[^}]{1,100}\}\}|\[\[[^]]{1,100}\]\]'),'in the draft')||' before release.'; end if;
     update mh2_letters set released_at=now(),released_by=p_actor where id=letter.id;
     if letter.outcome='extend' then
       new_end:=(l.final_review->>'date')::date;
       perform mh2_audit(p_org,p_case,i.id,p_actor,'probation_extended',jsonb_build_object('from',l.probation_end,'to',new_end,'round',l.review_round));
       perform mh2_notice(p_org,p_case,letter.id||':extension',i.hod_id::text,'Probation extended','The revised end date is '||new_end);
       update mh2_lifecycle set phase='induction',probation_end=new_end,review_opens=new_end-(cfg->>'reviewLeadDays')::int,review_round=review_round+1,
         recommendation=null,hod_review=null,final_review=null,default_outcome=null where case_id=p_case;
     end if;
     perform mh2_notice(p_org,p_case,letter.id||':released',employee::text,'Probation letter released','Your letter is available in Onboarding.');
     perform mh2_notice(p_org,p_case,letter.id||':released',i.manager_id::text,'Probation letter released','HR Operations released the approved letter.');
   end if;
 when 'separate' then
   if not ops then raise insufficient_privilege; end if;
   if l.phase<>'letter' or l.final_review->>'outcome' is distinct from 'separate' then raise exception using errcode='P4090',message='An approved separation decision is required.'; end if;
   -- Link a pre-existing exit rather than overwriting another case owner’s decision.
   select id into exit_id from hr_exit_cases where organization_id=p_org and employee_profile_id=c.employee_profile_id and status in ('pending','active') for update;
   if exit_id is null then
     update mh2_lifecycle set owns_exit=true where case_id=p_case;
     insert into hr_exit_cases(organization_id,employee_profile_id,employee_user_id,employee_name,employee_code,manager_user_id,source,status,reason,last_working_day,created_by)
       select p_org,e.id,e.user_id,trim(e.first_name||' '||e.last_name),e.employee_code,i.manager_id,'administrative','active',l.final_review->>'reason',(l.final_review->>'date')::date,p_actor
       from employee_profiles e where e.id=c.employee_profile_id returning id into exit_id;
   end if;
   update mh2_lifecycle set phase='separation',closed_at=now(),exit_case_id=exit_id where case_id=p_case;
   perform mh2_notify_roles(p_org,p_case,p_case||':separation','Probation separation approved','An exit case is available.','director','it','admin','finance');
   perform mh2_notice(p_org,p_case,p_case||':separation',i.hod_id::text,'Probation separation approved','An exit case is available.');
 when 'close' then
   if not ops then raise insufficient_privilege; end if;
   perform mh2_close(i,p_actor);
 when 'reopen' then
   if not head then raise insufficient_privilege; end if;
   if l.closed_at is null or reason is null then raise exception using errcode='P4090',message='A closed case and reason are required.'; end if;
   if l.phase in ('withdrawn','no_show') then
     if i.offer_id is not null then
       if exists(select from recruitment_offers o join candidate_positions pos on pos.id=o.position_id where o.id=i.offer_id and pos.status='closed') then
         raise exception using errcode='P4090',message='Recruitment must confirm an open vacancy before the offer can be restored.'; end if;
       update recruitment_offers set status='accepted',dropped_reason=null,updated_by=p_actor,updated_at=now() where id=i.offer_id and status='dropped';
       if not found then raise exception using errcode='P4090',message='Reconcile the offer status with Recruitment.'; end if;
     end if;
     update recruitment_onboarding_cases set status='open',revision=revision+1 where id=p_case;
     update mh2_lifecycle set closed_at=null,portal_reopened_at=now(),candidate_response_at=null,date_request=null,
       phase=case when verification is null then 'documents' when verification='pending' then 'verification' when verification='clear' then 'ready' else 'approval' end,
       approval_head=null,approval_hod=null,next_scan=now() where case_id=p_case;
     perform mh2_notice(p_org,p_case,p_case||':portal-link:reopen:'||l.revision,i.profile->>'email','Your onboarding case has reopened','Use the new private checklist link to review your joining details.','email');
     if exists(select from jsonb_array_elements(c.checklist) e where e->>'kind'='document' and e->>'status' in ('pending','rejected')) then
       update mh2_document_mail set due_at=now(),claim=null,sent_count=0 where case_id=p_case and item_id is null;
     end if;
   else
     if l.phase='separation' and exists(select from hr_exit_cases where id=l.exit_case_id and status<>'declined') then
       update hr_exit_cases set status='declined',decision_note=p_input->>'reason',decided_by=p_actor,decided_at=now(),revision=revision+1
        where id=l.exit_case_id and l.owns_exit and status='active' and revision=0 and access_approved_by is null and settled_at is null and relieved_at is null
        and not exists(select from hr_exit_tasks xt where xt.exit_id=l.exit_case_id);
       if not found then raise exception using errcode='P4090',message='Exit Management must reconcile existing clearance or access changes before reopening.'; end if;
     end if;
     update mh2_lifecycle set closed_at=null,phase=case when probation_end is null then 'induction' else 'probation' end,
       review_round=review_round+1,recommendation=null,hod_review=null,final_review=null,default_outcome=null,owns_exit=false where case_id=p_case;
   end if;
   audit_details:=audit_details||jsonb_build_object('previousPhase',l.phase,'priorExit',l.exit_case_id);
   perform mh2_notice(p_org,p_case,p_case||':reopen:'||l.revision,i.hod_id::text,'Onboarding reopened','HR Head reopened the case.');
   perform mh2_notice(p_org,p_case,p_case||':reopen:'||l.revision,i.owner_id::text,'Onboarding reopened','Review the reopened case.');
 else raise exception using errcode='P4000',message='Unknown onboarding action.';
 end case;
 update mh2_lifecycle set revision=revision+1 where case_id=p_case;
 perform mh2_audit(p_org,p_case,i.id,p_actor,op,audit_details);
 return p_case;
end $$;

create or replace function public.mh2_detail(p_org uuid,p_actor uuid,p_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; l mh2_lifecycle%rowtype; c recruitment_onboarding_cases%rowtype; e employee_profiles%rowtype;
 ops boolean; head boolean; priv boolean; hr boolean; exec_role boolean; own boolean; data jsonb; f jsonb;
begin
 select * into i from mh2_intakes where organization_id=p_org and (id=p_id or case_id=p_id);
 if not found or not coalesce(mh2_visible(i,p_actor),false) then raise insufficient_privilege; end if;
 select * into l from mh2_lifecycle where case_id=i.case_id;
 select * into c from recruitment_onboarding_cases where id=i.case_id;
 select * into e from employee_profiles where id=c.employee_profile_id;
 ops:=mh2_ops(i,p_actor); head:=mh2_role(p_org,p_actor,'hr_head'); priv:=ops or head or mh2_role(p_org,p_actor,'director');
 exec_role:=coalesce(i.owner_id=p_actor and mh2_role(p_org,p_actor,'hr','hr_executive','hr_head') and mh2_site_access(p_org,p_actor,i.property_id),false) or mh2_delegator(p_org,p_actor,i.owner_id) is not null;
 hr:=priv or exec_role or (mh2_site_access(p_org,p_actor,i.property_id) and mh2_role(p_org,p_actor,'hr','hr_executive')); own:=coalesce(e.user_id=p_actor,false);
 data:=jsonb_build_object('name',i.profile->>'name','department',i.profile->>'department','location',i.profile->>'location','role',i.profile->>'role','joiningDate',i.profile->>'joiningDate');
 if hr or (i.case_id is null and i.created_by=p_actor) then data:=i.profile-array['ctc','salaryTemplate','salaryBreakup','approvalRef','matchedId']; end if;
 if priv then
   data:=i.profile||coalesce(mh2_open_pay(i.id,i.pay_cipher),'{}');
   if i.pay_cipher is not null then perform mh2_audit(p_org,i.case_id,i.id,p_actor,'salary_read'); end if;
 end if;
 f:=jsonb_build_object('phase',coalesce(l.phase,case when i.profile ? 'matchedId' then 'linked' when i.issues @> array['Offer reference already admitted'] then 'duplicate' else 'handoff' end),'revision',l.revision,'probationEnd',l.probation_end,'reviewOpens',l.review_opens,'round',l.review_round,
 'actualDate',e.actual_joining_date,'employeeCode',e.employee_code,'defaultOutcome',l.default_outcome,'buddy',(select full_name from users where id=l.buddy_id));
 if not hr and not own and p_actor is distinct from i.hod_id and p_actor is distinct from i.manager_id then
   f:=jsonb_build_object('phase',l.phase,'revision',l.revision,'actualDate',e.actual_joining_date,'employeeCode',e.employee_code);
 end if;
 if hr or i.hod_id=p_actor then f:=f||jsonb_build_object('verification',l.verification,'dateRequest',l.date_request,'candidateResponse',l.candidate_response_at,'originalDate',l.original_joining_date,
 'headDecision',l.approval_head,'departmentDecision',l.approval_hod); end if;
 if priv or p_actor in (i.hod_id,i.manager_id) then f:=f||jsonb_build_object('recommendation',l.recommendation,'hodReview',l.hod_review,'finalReview',l.final_review); end if;
 return jsonb_build_object('id',i.id,'caseId',i.case_id,'offerId',i.offer_id,'revision',i.revision,'profile',data,'flow',f,'issues',i.issues,'matches',case when ops or head then i.matches else '[]'::jsonb end,
 'permissions',jsonb_build_object('ops',ops,'head',head,'hr',hr,'executive',exec_role,'manager',p_actor=i.manager_id,'hod',p_actor=i.hod_id,'employee',own,
 'edit',i.case_id is null and (ops or head or i.offer_id is not null and i.created_by=p_actor),'pay',priv,'report',priv and l.verification_report is not null),
 'docRevision',c.revision,'candidateNote',case when hr then to_jsonb(l)->>'candidate_note' end,
 'candidateChoices',case when ops and i.offer_id is null and not (i.profile ? 'candidateId') then
 (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name)),'[]') from candidates p where p.organization_id=p_org and p.removed_at is null and
 (mh2_mobile(p.phone)=mh2_mobile(i.profile->>'phone') or lower(trim(p.email))=lower(trim(i.profile->>'email')))) else '[]'::jsonb end,
 'documents',case when hr then (select coalesce(jsonb_agg((case when priv then j.value else j.value-'note' end)||case when (ops or head) and n.last_four is not null then jsonb_build_object('masked','••••'||n.last_four) else '{}'::jsonb end order by j.ordinality),'[]')
 from jsonb_array_elements(c.checklist) with ordinality j left join mh2_identifiers n on n.file_id::text=j.value->>'submissionId' and n.case_id=i.case_id) else '[]'::jsonb end,
 'tasks',(select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'code',t.code,'kind',t.kind,'label',t.label,'due',t.due_on,'provisioning',to_jsonb(t)->'request_details','resource',t.resource,'done',t.completed_at,'ack',t.acknowledged_at,
 'response',case when t.kind='feedback' then case when ops or head or exec_role or (mh2_site_access(p_org,p_actor,i.property_id) and mh2_role(p_org,p_actor,'hr','hr_executive')) then t.response end
 else case when hr or p_actor=t.assignee_id or p_actor=i.hod_id then t.response end end,
 'canAct',coalesce(case when t.kind in ('it','admin') then mh2_fulfills(p_org,p_actor,t.kind) when t.kind in ('feedback','policy','training') then own else t.assignee_id=p_actor or (t.code='hr-induction' and exec_role) end,false)) order by t.due_on,t.label),'[]') from mh2_tasks t where t.case_id=i.case_id and
 (hr or own and t.kind in ('feedback','policy','training','induction') or t.assignee_id=p_actor or (p_actor=i.hod_id and t.kind in ('induction','checkin')) or t.kind in ('it','admin') and mh2_fulfills(p_org,p_actor,t.kind))),
 'letters',(select coalesce(jsonb_agg(to_jsonb(a) order by round desc),'[]') from mh2_letters a where a.case_id=i.case_id and (priv or ((own or i.manager_id=p_actor) and released_at is not null))),
 'notices',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'title',d.title,'recipient',coalesce(u.full_name,d.recipient),'channel',d.channel,'at',d.sent_at,
 'state',case when d.suppressed_at is not null then 'Withheld' when d.sent_at is not null then 'Sent' when d.attempts>0 then 'Retry pending' else 'Queued' end) order by coalesce(d.sent_at,d.due_at) desc),'[]')
 from mh2_deliveries d left join users u on d.channel='app' and u.id::text=d.recipient where d.case_id=i.case_id) else '[]'::jsonb end,
 'history',(select coalesce(jsonb_agg(jsonb_build_object('event',h.event,'at',h.occurred_at,'actor',u.full_name,'details',case when priv or (hr and h.event in ('date_request','date_decision','probation_extended')) then h.details else '{}'::jsonb end) order by h.id desc),'[]')
 from mh2_history h left join users u on u.id=h.actor_id where h.intake_id=i.id and hr));
end $$;

commit;
