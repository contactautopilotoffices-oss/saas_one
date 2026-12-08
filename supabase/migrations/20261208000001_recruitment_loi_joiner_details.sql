-- When accepting the letter of intent, the candidate fills in the FRD section 2.3 handoff fields only they can give
-- (date of birth, gender, mobile, current and permanent address, notice period) that Recruitment does not hold.
-- Without them the MH2 handoff is held until HR types them in. The function below is 20261206000005's
-- recruitment_open_onboarding with only the phone, dob, gender, address, permanentAddress and noticeServed sources changed.
begin;

alter table public.recruitment_offers add column if not exists joiner_details jsonb;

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
 select (array_agg(u.id))[1] into manager_ref from users u where exists(select from recruitment_internal_roles(p_org,null) r where r.user_id=u.id) and
 (u.id::text=coalesce(req->>'reporting_manager_id',req->>'reporting_manager') or lower(trim(u.full_name))=lower(trim(req->>'reporting_manager'))) having count(*)=1;
 -- The letter-of-intent page asks only for what Recruitment lacks, so Recruitment's value comes first and the
 -- candidate's answer fills the gap.
 profile:=jsonb_strip_nulls(jsonb_build_object('name',p.full_name,'email',p.email,
  'phone',coalesce(case when length(mh2_mobile(p.phone)) between 7 and 15 then p.phone end,nullif(o.joiner_details->>'phone',''),p.phone),
  'dob',coalesce(p.date_of_birth::text,application->>'date_of_birth',nullif(o.joiner_details->>'dateOfBirth','')),
  'gender',coalesce(to_jsonb(p)->>'gender',nullif(o.joiner_details->>'gender','')),
  'address',coalesce(to_jsonb(p)->>'current_address',nullif(o.joiner_details->>'currentAddress','')),
  'permanentAddress',nullif(o.joiner_details->>'permanentAddress',''),
  'role',pos.title,'department',pos.department,'location',pos.location,
  'site',pos.location,'employmentType',employment,'grade',to_jsonb(pos)->>'grade','manager',manager_ref,
  'ctc',o.proposed_ctc,'salaryBreakup',o.breakup,'salaryTemplate',case when coalesce(o.breakup,'{}')<>'{}'::jsonb then 'Approved offer '||o.id end,
  'offerDate',(o.released_at at time zone 'Asia/Kolkata')::date,'offerRef',o.id,'approvalRef',case when o.released_at is not null then o.id||'/'||o.approval_revision end,
  'joiningDate',o.joining_date,'noticeServed',coalesce(application->>'notice_period_days',to_jsonb(p)->>'notice_period_days',nullif(o.joiner_details->>'noticePeriodDays','')),
  'requisition',req->>'id','requisitionType',req->>'request_type','replaces',req->>'replacing_name','source',coalesce(application->>'candidate_source',to_jsonb(p)->>'candidate_source'),'candidateId',p.id,'applicationId',o.application_id));
 insert into mh2_intakes(organization_id,offer_id,profile,created_by) values(p_org,p_offer,profile,o.created_by) returning * into intake;
 return mh2_admit(p_org,intake.id,null);
end $$;

revoke all on function recruitment_open_onboarding(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function recruitment_open_onboarding(uuid,uuid,timestamptz) to service_role;

commit;
