-- The FRD gives the duplicate decision ("same person, rehire, or different person") to HR Operations, but the
-- user directory cannot assign the HR Ops role, so held handoffs showed "Identity review required" with no one
-- able to see the matches or decide. HR Head may now see the possible matches and record the identity decision
-- too, and is notified alongside HR Ops. The two functions are 20261206000005's mh2_admit and mh2_detail with only
-- the decision check, the notice roles and the matches visibility changed.
begin;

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
    mh2_role(p_org,l.owner_id,'hr','hr_executive') and mh2_site_access(p_org,l.owner_id,site);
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
 exec_role:=coalesce(i.owner_id=p_actor and mh2_role(p_org,p_actor,'hr','hr_executive') and mh2_site_access(p_org,p_actor,i.property_id),false) or mh2_delegator(p_org,p_actor,i.owner_id) is not null;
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
