-- Restore approval before salary while retaining offer revision and budget checks.
begin;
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
    -- Keep the accepted LOI linked when completing an existing salary-first case.
    if exists (select 1 from recruitment_offers where organization_id=p_org and candidate_approval_id=packet.id and status='accepted') then
      update recruitment_candidate_approvals set requisition_id=requisition_key,reviewer_id=reviewer,reviewer_name=p_values->>'reviewerName',
        submitted_by=p_by,state='pending',reviewed_at=null,review_reason=null,review_hash=p_values->>'hash',review_expires_at=now()+interval '7 days',
        details=(p_values->'details') || case when details ? '_salaryDraft' then jsonb_build_object('_salaryDraft',details->'_salaryDraft') else '{}'::jsonb end
        where id=packet.id returning * into packet;
    else
      if exists (select 1 from recruitment_offers where organization_id=p_org and position_id=member.position_id
        and candidate_id=member.candidate_id and (status in ('released','accepted','joined') or letter_release_started_at>now()-interval '10 minutes')) then
        raise exception using errcode='P4201', message='A letter has already been sent for this candidate and position.';
      end if;
      insert into recruitment_candidate_approvals (organization_id,member_id,requisition_id,reviewer_id,reviewer_name,submitted_by,details,review_hash)
        values (p_org,p_member,requisition_key,reviewer,p_values->>'reviewerName',p_by,p_values->'details',p_values->>'hash') returning * into packet;
    end if;
    message := 'Candidate approval requested';
  elsif p_action='review' and member.stage='pending_approval' and packet.state='pending' and packet.reviewer_id=p_by
    and packet.review_hash=p_values->>'hash' and packet.review_expires_at>now()
    and exists (select 1 from organization_memberships where organization_id=p_org and user_id=p_by and is_active) then
    if p_values->>'decision' not in ('approved','rejected','changes') or (p_values->>'decision'<>'approved' and reason is null) then
      raise exception using errcode='P4201', message='Enter a reason to reject or send back for changes.';
    end if;
    update recruitment_candidate_approvals set state=p_values->>'decision',review_reason=reason,reviewed_at=now() where id=packet.id returning * into packet;
    message := case packet.state when 'approved' then 'Candidate approval granted' when 'rejected' then 'Candidate approval rejected' else 'Candidate approval returned for changes' end;
    if packet.state='approved' then
      target := case when exists (select 1 from recruitment_offers where organization_id=p_org and candidate_approval_id=packet.id and status='accepted')
        then 'offer' else 'approval_granted' end;
    end if;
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
    and (packet.state is distinct from 'approved' or not exists (select 1 from recruitment_offers where candidate_approval_id=packet.id and status in ('accepted','joined'))) then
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
declare
  member candidate_position_members%rowtype;
  approved boolean;
  target text;
begin
  select m.* into member from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
  where a.id=new.candidate_approval_id and a.organization_id=new.organization_id and m.organization_id=new.organization_id
    and m.candidate_id=new.candidate_id and m.position_id=new.position_id and m.deleted_at is null for update of m;
  select state='approved' into approved from recruitment_candidate_approvals where id=new.candidate_approval_id;
  if member.id is null or member.stage not in ('salary_completed','approval_granted','pending_approval','offer')
    or (member.stage='approval_granted' and approved is not true) then
    raise exception using errcode='P4201', message='This LOI is no longer active. Contact HR for the current status.';
  end if;
  if member.stage in ('salary_completed','approval_granted') then
    target := case when approved then 'offer' else 'pending_approval' end;
    update candidate_position_members set stage=target,stage_changed_at=now(),stage_changed_by=new.updated_by,
      updated_at=now(),updated_by=new.updated_by where id=member.id;
    insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,from_value,to_value,meta,created_by,created_by_name)
    values (new.organization_id,new.candidate_id,member.application_id,new.position_id,'stage_change',
      case member.stage when 'approval_granted' then 'Approval Granted' else 'Salary Discussion Completed' end,
      case target when 'offer' then 'Offer Letter' else 'Pending Approval' end,
      jsonb_build_object('stage',target,'stageKind','progress','offerId',new.id),new.updated_by,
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
  if member.stage is distinct from 'salary_completed' or packet.state is distinct from 'approved' or packet.id is null or packet.salary_response is distinct from 'agreed'
    or new.candidate_approval_id is distinct from packet.id then
    raise exception using errcode='P4201', message='Send the LOI from the candidate profile at Salary Discussion Completed.';
  end if;
  if packet.details ? '_salaryDraft' and new.breakup is distinct from packet.details->'_salaryDraft'->'lines' then
    raise exception using errcode='P4201', message='The salary draft changed. Review the updated annexure before sending.';
  end if;
  return new;
end;
$$;
create or replace function public.recruitment_prepare_profile_offer(
  p_org uuid, p_member uuid, p_latest uuid, p_by uuid, p_name text,
  p_draft uuid, p_amount numeric, p_letter text, p_joining date, p_hr uuid, p_allow_direct boolean
) returns jsonb language plpgsql set search_path=public as $$
declare
  m candidate_position_members%rowtype;
  a recruitment_candidate_approvals%rowtype;
  r recruitment_requisitions%rowtype;
  o recruitment_offers%rowtype;
  lines jsonb;
  above boolean;
  direct boolean;
  revision integer;
  next_level text;
  next_status text;
begin
  select * into m from candidate_position_members
    where organization_id=p_org and id=p_member and deleted_at is null for update;
  select * into a from recruitment_candidate_approvals where organization_id=p_org and member_id=m.id
    order by created_at desc,id desc limit 1 for update;
  if m.stage is distinct from 'salary_completed' or a.id is null or a.id is distinct from p_latest
    or a.state is distinct from 'approved' or a.salary_response is distinct from 'agreed'
    or (a.details#>>'{_salaryDraft,id}')::uuid is distinct from p_draft
    or p_amount is null or p_amount <= 0 or p_amount is distinct from (a.details->>'proposedCtc')::numeric then
    raise exception using errcode='P4201',message='The approved salary changed. Reopen the candidate profile.';
  end if;
  select req.* into r from recruitment_requisitions req
    join candidate_positions pos on pos.id=m.position_id and pos.organization_id=p_org
    where req.organization_id=p_org and req.deleted_at is null and req.status='approved'
      and case when coalesce(a.requisition_id,pos.requisition_id) is not null
        then req.id=coalesce(a.requisition_id,pos.requisition_id) else req.position_id=pos.id end
    order by req.decided_at desc nulls last,req.id limit 1 for share of req;
  above := coalesce(p_amount > r.budget_max_ctc,false);
  direct := p_allow_direct is true and r.budget_max_ctc is not null and not above;
  lines := coalesce(a.details#>'{_salaryDraft,lines}',a.breakup);
  select * into o from recruitment_offers where organization_id=p_org and position_id=m.position_id
    and candidate_id=m.candidate_id and (status in ('pending','approved','released','accepted') or candidate_approval_id=a.id)
    order by (candidate_approval_id=a.id) desc nulls last,created_at desc limit 1 for update;
  if o.id is not null and (o.status not in ('pending','approved','rejected') or o.letter_release_started_at>now()-interval '10 minutes') then
    raise exception using errcode='P4201',message='The offer has already been sent or is being delivered.';
  end if;
  if o.candidate_approval_id=a.id and o.profile_approved_revision is not null and o.proposed_ctc=p_amount
    and o.breakup=lines and o.needs_director=above and o.requisition_id is not distinct from r.id
    and o.band_max is not distinct from r.budget_max_ctc then
    if o.status='rejected' and o.letter=p_letter and o.joining_date=p_joining then
      raise exception using errcode='P4201',message='Revise the offer before resubmitting for approval.';
    elsif (o.status='pending' and not direct) or (o.status='approved' and o.profile_approved_revision=o.approval_revision) then
      update recruitment_offers set letter=p_letter,joining_date=p_joining where id=o.id;
      return jsonb_build_object('id',o.id,'ready',o.status='approved');
    end if;
  end if;
  if not direct and (p_hr is null or p_hr=p_by or o.created_by=p_hr) then
    raise exception using errcode='P4201',message='Configure an independent HR Head to review this offer.';
  end if;
  revision := coalesce(o.approval_revision,0)+1;
  next_status := case when direct then 'approved' else 'pending' end;
  if not direct then next_level := 'hr_head'; end if;
  if o.id is null then
    insert into recruitment_offers(organization_id,candidate_id,application_id,position_id,requisition_id,candidate_approval_id,
      proposed_ctc,band_min,band_max,breakup,joining_date,status,letter,created_by,created_by_name,current_level,current_approver_id,
      level_entered_at,needs_director,approval_revision,profile_approved_revision)
    values(p_org,m.candidate_id,m.application_id,m.position_id,r.id,a.id,p_amount,r.budget_min_ctc,r.budget_max_ctc,lines,p_joining,
      next_status,p_letter,p_by,p_name,next_level,case when not direct then p_hr end,now(),above,revision,case when direct then revision else 0 end)
    returning id into o.id;
  else
    update recruitment_offers set candidate_approval_id=a.id,application_id=m.application_id,requisition_id=r.id,proposed_ctc=p_amount,
      band_min=r.budget_min_ctc,band_max=r.budget_max_ctc,breakup=lines,joining_date=p_joining,status=next_status,letter=p_letter,
      approval_submitted_by=p_by,current_level=next_level,current_approver_id=case when not direct then p_hr end,level_entered_at=now(),
      needs_director=above,approval_revision=revision,profile_approved_revision=case when direct then revision else 0 end,
      approval_started_at=now(),notices='{}',response_reason=null,letter_file_name=null,letter_pdf_base64=null,updated_at=now()
      where id=o.id;
  end if;
  insert into recruitment_offer_events(organization_id,offer_id,action,by_user,by_name,reason)
    values(p_org,o.id,'proposed',p_by,p_name,case when direct then 'Within approved requisition budget' end);
  return jsonb_build_object('id',o.id,'ready',direct,'notify',case when not direct then p_hr end);
end $$;
revoke all on function public.recruitment_prepare_profile_offer(uuid,uuid,uuid,uuid,text,uuid,numeric,text,date,uuid,boolean) from public,anon,authenticated;
grant execute on function public.recruitment_prepare_profile_offer(uuid,uuid,uuid,uuid,text,uuid,numeric,text,date,uuid,boolean) to service_role;


with bounds as (
  select organization_id,
    min(sort_order) filter (where key in ('salary_pending','salary_completed') or lower(btrim(column_name))='salary discussion') as salary_start,
    max(sort_order) filter (where key in ('pending_approval','approval_granted') or lower(btrim(column_name))='approval') as approval_end
  from public.recruitment_stages where deleted_at is null group by organization_id
), ranked as (
  select s.id, row_number() over (partition by s.organization_id order by
    case when s.key in ('pending_approval','approval_granted') or lower(btrim(s.column_name))='approval' then b.salary_start - 0.5 else s.sort_order end,
    s.sort_order, s.key) as position
  from public.recruitment_stages s join bounds b on b.organization_id=s.organization_id
  where s.deleted_at is null and b.salary_start is not null and b.approval_end is not null and b.approval_end > b.salary_start
)
update public.recruitment_stages s set sort_order=ranked.position * 10, updated_at=now() from ranked where ranked.id=s.id;

notify pgrst,'reload schema';
commit;
