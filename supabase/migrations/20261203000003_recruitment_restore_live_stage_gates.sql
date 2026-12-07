begin;

-- Restore workflow gates while letting an assigned HR or Tech approval advance the candidate.

create or replace function public.recruitment_candidate_step(p_org uuid, p_member uuid, p_latest uuid, p_action text, p_by uuid, p_name text, p_values jsonb)
returns uuid language plpgsql set search_path=public as $$
declare
  member candidate_position_members%rowtype;
  packet recruitment_candidate_approvals%rowtype;
  offer recruitment_offers%rowtype;
  test_review recruitment_approval_test_reviews%rowtype;
  message text;
  target text;
  reason text := nullif(btrim(p_values->>'reason'), '');
  reviewer uuid := (p_values->>'reviewer')::uuid;
  requisition_key uuid := (p_values->>'requisition')::uuid;
begin
  select * into member from candidate_position_members where organization_id=p_org and id=p_member and deleted_at is null for update;
  if not found or not exists (select 1 from candidate_positions where id=member.position_id and organization_id=p_org and deleted_at is null and status='open')
    or not exists (select 1 from candidates where id=member.candidate_id and organization_id=p_org and removed_at is null and do_not_contact_at is null) then
    raise exception using errcode='P4201', message='The candidate or position is unavailable.';
  end if;
  select * into packet from recruitment_candidate_approvals where organization_id=p_org and member_id=p_member
    order by created_at desc,id desc limit 1 for update;
  if p_action <> 'review_test' and packet.id is distinct from p_latest then
    raise exception using errcode='P4201', message='This request changed. Refresh the candidate profile.';
  end if;

  if p_action='review_test' then
    if p_values->>'decision' is null or p_values->>'decision' not in ('approved','rejected','changes')
      or (p_values->>'decision'<>'approved' and reason is null) then
      raise exception using errcode='P4201', message='Enter a reason to reject or send back for changes.';
    end if;
    update recruitment_approval_test_reviews set state=p_values->>'decision',review_reason=reason,reviewed_at=now()
      where id=p_latest and organization_id=p_org and member_id=p_member and reviewer_id=p_by
        and review_hash=p_values->>'hash' and state='pending' and review_expires_at>now()
        and exists (select 1 from organization_memberships where organization_id=p_org and user_id=p_by and is_active)
      returning * into test_review;
    if not found then
      raise exception using errcode='P4201', message='This test review has already been answered or expired.';
    end if;
    if test_review.state<>'approved' or member.stage<>'pending_approval' then
      return null;
    end if;
    if packet.state is distinct from 'approved' then
      insert into recruitment_candidate_approvals (organization_id,member_id,requisition_id,reviewer_id,reviewer_name,
        state,details,review_hash,reviewed_at,review_reason)
        values (p_org,p_member,(select id from recruitment_requisitions where organization_id=p_org and position_id=member.position_id
          and status='approved' and deleted_at is null order by created_at desc,id desc limit 1),
          p_by,test_review.reviewer_name,'approved',test_review.details,test_review.review_hash,test_review.reviewed_at,reason)
        returning * into packet;
    end if;
    message := 'Candidate approval granted';
    target := 'approval_granted';
  elsif p_action='request' and member.stage='pending_approval' then
    if not exists (select 1 from organization_memberships where organization_id=p_org and user_id=reviewer and is_active) then
      raise exception using errcode='P4201', message='Choose an active reviewer in this organization.';
    end if;
    if requisition_key is not null and not exists (select 1 from recruitment_requisitions where id=requisition_key and position_id=member.position_id
      and organization_id=p_org and deleted_at is null and status='approved') then
      raise exception using errcode='P4201', message='This requisition changed. Refresh the candidate profile.';
    end if;
    if exists (select 1 from recruitment_offers where organization_id=p_org and position_id=member.position_id
      and candidate_id=member.candidate_id and (status in ('released','accepted','joined') or letter_release_started_at>now()-interval '10 minutes')) then
      raise exception using errcode='P4201', message='A letter has already been sent for this candidate and position.';
    end if;
    insert into recruitment_candidate_approvals (organization_id,member_id,requisition_id,reviewer_id,reviewer_name,submitted_by,details,review_hash)
      values (p_org,p_member,requisition_key,reviewer,p_values->>'reviewerName',p_by,p_values->'details',p_values->>'hash') returning * into packet;
    message := 'Candidate approval requested';
  elsif p_action='review' and member.stage='pending_approval' and packet.state='pending' and packet.reviewer_id=p_by
    and packet.review_hash=p_values->>'hash' and packet.review_expires_at>now()
    and exists (select 1 from organization_memberships where organization_id=p_org and user_id=p_by and is_active) then
    if p_values->>'decision' not in ('approved','rejected','changes') or (p_values->>'decision'<>'approved' and reason is null) then
      raise exception using errcode='P4201', message='Enter a reason to reject or send back for changes.';
    end if;
    update recruitment_candidate_approvals set state=p_values->>'decision',review_reason=reason,reviewed_at=now() where id=packet.id returning * into packet;
    message := case packet.state when 'approved' then 'Candidate approval granted' when 'rejected' then 'Candidate approval rejected' else 'Candidate approval returned for changes' end;
    if packet.state='approved' then target := 'approval_granted'; end if;
  elsif p_action='share' and member.stage='approval_granted' and packet.state='approved' then
    if exists (select 1 from candidates where id=member.candidate_id and blacklisted_at is not null) then
      raise exception using errcode='P4201', message='Candidate contact is blocked.';
    end if;
    update recruitment_candidate_approvals set meeting_url=p_values->>'meetingUrl',breakup=p_values->'breakup',salary_hash=p_values->>'hash',
      salary_expires_at=now()+interval '14 days',salary_response=null,salary_reason=null,salary_responded_at=null where id=packet.id;
    message := 'Salary discussion link prepared';
  elsif p_action='respond' and member.stage='approval_granted' and packet.state='approved' and packet.salary_response is null
    and packet.salary_hash=p_values->>'hash' and packet.salary_expires_at>now() then
    if p_values->>'decision' not in ('agreed','changes') or (p_values->>'decision'='changes' and reason is null) then
      raise exception using errcode='P4201', message='Enter a note describing the changes you want to discuss.';
    end if;
    update recruitment_candidate_approvals set salary_response=p_values->>'decision',salary_reason=reason,salary_responded_at=now() where id=packet.id returning * into packet;
    message := case packet.salary_response when 'agreed' then 'Candidate agreed to the proposed salary' else 'Candidate requested salary changes' end;
    if packet.salary_response='agreed' then target := 'salary_pending'; end if;
  elsif p_action='loi' and member.stage='salary_completed' and packet.state='approved' and packet.salary_response='agreed' then
    select * into offer from recruitment_offers where organization_id=p_org and position_id=member.position_id
      and candidate_id=member.candidate_id and (status in ('pending','approved','released','accepted') or candidate_approval_id=packet.id)
      order by (candidate_approval_id is not null) desc limit 1 for update;
    if offer.id is null then
      insert into recruitment_offers (organization_id,candidate_id,application_id,position_id,requisition_id,candidate_approval_id,
        proposed_ctc,band_min,band_max,breakup,joining_date,status,letter,created_by,created_by_name)
      values (p_org,member.candidate_id,member.application_id,member.position_id,packet.requisition_id,packet.id,
        (packet.details->>'proposedCtc')::numeric,nullif(packet.details->>'budgetMin','')::numeric,nullif(packet.details->>'budgetMax','')::numeric,
        packet.breakup,(p_values->>'joiningDate')::date,'approved',p_values->>'letter',p_by,p_name) returning id into offer.id;
    elsif offer.status in ('pending','approved') and (offer.letter_release_started_at is null or offer.letter_release_started_at < now()-interval '10 minutes') then
      update recruitment_offers set candidate_approval_id=packet.id, status='approved', current_level=null, current_approver_id=null,
        approval_revision=approval_revision+1, proposed_ctc=(packet.details->>'proposedCtc')::numeric, breakup=packet.breakup,
        band_min=nullif(packet.details->>'budgetMin','')::numeric,band_max=nullif(packet.details->>'budgetMax','')::numeric,
        letter=p_values->>'letter',joining_date=(p_values->>'joiningDate')::date,letter_file_name=null,letter_pdf_base64=null,updated_at=now()
        where id=offer.id;
    else raise exception using errcode='P4201', message='A letter has already been sent or is being sent.';
    end if;
    return offer.id;
  else raise exception using errcode='P4201', message='This action is unavailable in the current stage or has already been recorded.';
  end if;

  if target is not null then
    update candidate_position_members set stage=target,stage_changed_by=p_by,stage_changed_at=now(),updated_at=now(),updated_by=p_by where id=member.id;
    insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,from_value,to_value,meta,created_by,created_by_name)
    values (p_org,member.candidate_id,member.application_id,member.position_id,'stage_change',
      case member.stage when 'pending_approval' then 'Pending Approval' else 'Approval Granted' end,
      case target when 'approval_granted' then 'Approval Granted' else 'Salary Discussion Pending' end,
      jsonb_build_object('stage',target,'stageKind','progress'),p_by,p_name);
  end if;
  insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,to_value,remark,meta,created_by,created_by_name)
  values (p_org,member.candidate_id,member.application_id,member.position_id,'remark',message,reason,
    jsonb_build_object('kind','candidate_approval','approvalId',packet.id),p_by,p_name);
  return packet.id;
end;
$$;
revoke all on function public.recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;
create or replace function public.recruitment_guard_candidate_stage() returns trigger language plpgsql set search_path=public as $$
declare packet recruitment_candidate_approvals%rowtype;
begin
  select * into packet from recruitment_candidate_approvals where organization_id=new.organization_id and member_id=new.id
    order by created_at desc,id desc limit 1;
  if (new.stage='approval_granted' and (old.stage<>'pending_approval' or packet.state is distinct from 'approved'))
    or (new.stage='salary_pending' and (old.stage<>'approval_granted' or packet.salary_response is distinct from 'agreed')) then
    raise exception using errcode='P4201', message='The reviewer or candidate response moves the candidate to this stage automatically.';
  end if;
  if new.stage='salary_completed' and (old.stage<>'salary_pending' or packet.salary_response is distinct from 'agreed') then
    raise exception using errcode='P4201', message='The candidate must agree to the salary before HR can complete the discussion.';
  end if;
  if new.stage='offer' and (packet.id is not null or old.stage in ('pending_approval','approval_granted','salary_pending','salary_completed'))
    and not exists (select 1 from recruitment_offers where candidate_approval_id=packet.id and status in ('accepted','joined')) then
    raise exception using errcode='P4201', message='The candidate must accept the LOI before moving to Offer Letter.';
  end if;
  if old.stage='salary_completed' and exists (select 1 from recruitment_offers where candidate_approval_id=packet.id
    and letter_release_started_at>now()-interval '10 minutes') then
    raise exception using errcode='P4201', message='The LOI is being sent. Wait before moving the candidate.';
  end if;
  return new;
end;
$$;

create or replace function public.recruitment_advance_after_loi() returns trigger language plpgsql set search_path=public as $$
declare member candidate_position_members%rowtype;
begin
  select m.* into member from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
  where a.id=new.candidate_approval_id and a.organization_id=new.organization_id and m.organization_id=new.organization_id
    and m.candidate_id=new.candidate_id and m.position_id=new.position_id and m.deleted_at is null for update of m;
  if not found or member.stage not in ('salary_completed','offer') then
    raise exception using errcode='P4201', message='This LOI is no longer active. Contact HR for the current status.';
  end if;
  if member.stage='salary_completed' then
    update candidate_position_members set stage='offer',stage_changed_at=now(),stage_changed_by=new.updated_by,
      updated_at=now(),updated_by=new.updated_by where id=member.id;
    insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,from_value,to_value,meta,created_by,created_by_name)
    values (new.organization_id,new.candidate_id,member.application_id,new.position_id,'stage_change','Salary Discussion Completed','Offer Letter',
      jsonb_build_object('stage','offer','stageKind','progress','offerId',new.id),new.updated_by,
      case when new.updated_by is null then 'Candidate' else (select full_name from users where id=new.updated_by) end);
  end if;
  return new;
end;
$$;
create or replace function public.recruitment_salary_draft_step(
  p_org uuid, p_member uuid, p_latest uuid, p_action text, p_by uuid, p_name text, p_values jsonb
) returns uuid language plpgsql set search_path=public as $$
declare
  member candidate_position_members%rowtype;
  packet recruitment_candidate_approvals%rowtype;
  draft jsonb;
  offer_id uuid;
begin
  select * into member from candidate_position_members where organization_id=p_org and id=p_member and deleted_at is null for update;
  if not found then
    raise exception using errcode='P4201', message='The candidate position is unavailable.';
  end if;
  select * into packet from recruitment_candidate_approvals where organization_id=p_org and member_id=p_member
    order by created_at desc,id desc limit 1 for update;
  draft := packet.details->'_salaryDraft';
  if packet.id is null or packet.id is distinct from p_latest or packet.state<>'approved'
     or draft->>'id' is distinct from p_values->>'draftId' then
    raise exception using errcode='P4201', message='The salary draft changed. Reopen it to use the latest version.';
  end if;

  if p_action='save' and member.stage in ('approval_granted','salary_pending','salary_completed') then
    if exists (select 1 from recruitment_offers where candidate_approval_id=packet.id
      and (status in ('released','accepted','joined') or letter_release_started_at>now()-interval '10 minutes')) then
      raise exception using errcode='P4201', message='The LOI is being sent or has already been delivered.';
    end if;
    update recruitment_candidate_approvals set details=jsonb_set(details,'{_salaryDraft}',p_values->'draft') where id=packet.id;
    return packet.id;
  elsif p_action='share' and draft is not null then
    return recruitment_share_salary_meeting(p_org,p_member,p_latest,p_by,p_name,p_values || jsonb_build_object('breakup',draft->'lines'));
  elsif p_action='loi' then
    offer_id := recruitment_candidate_step(p_org,p_member,p_latest,'loi',p_by,p_name,p_values);
    if draft is not null then
      update recruitment_offers set breakup=draft->'lines', proposed_ctc=(p_values->>'annualCtc')::numeric where id=offer_id;
    end if;
    return offer_id;
  end if;
  raise exception using errcode='P4201', message='This action is unavailable in the current stage.';
end;
$$;
revoke all on function public.recruitment_salary_draft_step(uuid,uuid,uuid,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_salary_draft_step(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;

create or replace function public.recruitment_guard_loi_release() returns trigger language plpgsql set search_path=public as $$
declare
  member candidate_position_members%rowtype;
  packet recruitment_candidate_approvals%rowtype;
begin
  select * into member from candidate_position_members where organization_id=new.organization_id and candidate_id=new.candidate_id
    and position_id=new.position_id and deleted_at is null for update;
  select * into packet from recruitment_candidate_approvals where organization_id=new.organization_id and member_id=member.id
    order by created_at desc,id desc limit 1;
  if member.stage is distinct from 'salary_completed' or packet.id is null or packet.salary_response is distinct from 'agreed'
    or new.candidate_approval_id is distinct from packet.id then
    raise exception using errcode='P4201', message='Send the LOI from the candidate profile at Salary Discussion Completed.';
  end if;
  if packet.details ? '_salaryDraft' and new.breakup is distinct from packet.details->'_salaryDraft'->'lines' then
    raise exception using errcode='P4201', message='The salary draft changed. Review the updated annexure before sending.';
  end if;
  return new;
end;
$$;
create or replace function public.recruitment_guard_final_offer_pdf() returns trigger language plpgsql set search_path=public as $$
begin
  if new.status<>'accepted' or not exists (
    select 1 from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
    where a.id=new.candidate_approval_id and a.organization_id=new.organization_id and m.organization_id=new.organization_id
      and m.position_id=new.position_id and m.candidate_id=new.candidate_id and m.stage='offer' and m.deleted_at is null
    for update of m
  ) then raise exception using errcode='P4201', message='Upload the offer letter in the Offer Letter stage after the LOI is accepted.';
  end if;
  if new.final_offer_pdf_base64 is distinct from old.final_offer_pdf_base64 then
    if old.final_offer_email_state='pending' then
      raise exception using errcode='P4201', message='Wait for the offer letter email to finish before replacing its PDF.';
    end if;
    new.final_offer_email_state := null;
    new.final_offer_emailed_at := null;
  end if;
  return new;
end;
$$;

create or replace function public.recruitment_claim_final_offer_email(p_org uuid,p_offer uuid,p_email text)
returns jsonb language plpgsql set search_path=public as $$
declare offer recruitment_offers%rowtype;
begin
  select * into offer from recruitment_offers where organization_id=p_org and id=p_offer for update;
  if not found or offer.status<>'accepted' or not exists (
    select 1 from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
    where a.id=offer.candidate_approval_id and a.organization_id=p_org and m.organization_id=p_org
      and m.position_id=offer.position_id and m.candidate_id=offer.candidate_id and m.stage='offer' and m.deleted_at is null
    for update of m
  ) then raise exception using errcode='P4201', message='Send the PDF from the Offer Letter stage after the candidate accepts the LOI.';
  end if;
  if offer.final_offer_file_name is null or offer.final_offer_pdf_base64 is null then
    raise exception using errcode='P4201', message='Upload the offer letter PDF before sending the email.';
  end if;
  if not exists (select 1 from candidates where organization_id=p_org and id=offer.candidate_id and removed_at is null
    and do_not_contact_at is null and blacklisted_at is null and lower(btrim(email))=lower(p_email) for share) then
    raise exception using errcode='P4201', message='The candidate’s email or contact permissions have changed. Refresh the profile.';
  end if;
  if offer.final_offer_email_state='sent' then raise exception using errcode='P4201', message='This offer letter PDF has already been emailed.'; end if;
  if offer.final_offer_email_state is not null then
    raise exception using errcode='P4201', message='Email delivery is pending or unconfirmed. Check the sent mailbox before trying another copy.';
  end if;
  update recruitment_offers set final_offer_email_state='pending' where id=p_offer;
  return jsonb_build_object('candidateId',offer.candidate_id,'applicationId',offer.application_id,
    'positionId',offer.position_id,'fileName',offer.final_offer_file_name,'pdf',offer.final_offer_pdf_base64);
end;
$$;
revoke all on function public.recruitment_claim_final_offer_email(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.recruitment_claim_final_offer_email(uuid,uuid,text) to service_role;

notify pgrst,'reload schema';
commit;
