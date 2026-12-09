-- Candidates approved before receiving an LOI keep their HOD decision when they accept.
begin;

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
  if (m.stage is distinct from 'salary_completed' and (m.stage is distinct from 'approval_granted' or a.state is distinct from 'approved'))
    or a.id is null or a.id is distinct from p_latest
    or a.state not in ('approved','draft')
    or (a.details#>>'{_salaryDraft,id}')::uuid is distinct from p_draft
    or p_amount is null or p_amount <= 0
    or (a.state='approved' and p_amount is distinct from (a.details->>'proposedCtc')::numeric) then
    raise exception using errcode='P4201',message='The salary changed. Reopen the candidate profile.';
  end if;
  if m.stage='approval_granted' then perform recruitment_check_approved_pay(p_org,p_member); end if;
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

create or replace function public.recruitment_guard_loi_release() returns trigger language plpgsql set search_path=public as $$
declare
  member candidate_position_members%rowtype;
  packet recruitment_candidate_approvals%rowtype;
begin
  select * into member from candidate_position_members where organization_id=new.organization_id and candidate_id=new.candidate_id
    and position_id=new.position_id and deleted_at is null for update;
  select * into packet from recruitment_candidate_approvals where organization_id=new.organization_id and member_id=member.id
    order by created_at desc,id desc limit 1;
  if (member.stage is distinct from 'salary_completed' and (member.stage is distinct from 'approval_granted' or packet.state is distinct from 'approved'))
    or packet.id is null or packet.state not in ('approved','draft')
    or new.candidate_approval_id is distinct from packet.id then
    raise exception using errcode='P4201', message='Send the LOI from Salary Discussion Completed or from a candidate with granted HOD approval.';
  end if;
  if packet.details ? '_salaryDraft' and new.breakup is distinct from packet.details->'_salaryDraft'->'lines' then
    raise exception using errcode='P4201', message='The salary draft changed. Review the updated annexure before sending.';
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

create or replace function public.recruitment_guard_candidate_stage() returns trigger language plpgsql set search_path=public as $$
declare packet recruitment_candidate_approvals%rowtype;
begin
  select * into packet from recruitment_candidate_approvals where organization_id=new.organization_id and member_id=new.id
    order by created_at desc,id desc limit 1;
  if new.stage='approval_granted' and (old.stage<>'pending_approval' or packet.state is distinct from 'approved') then
    raise exception using errcode='P4201', message='The reviewer’s response moves the candidate to this stage automatically.';
  end if;
  if new.stage='salary_completed' and old.stage<>'salary_pending' then
    raise exception using errcode='P4201', message='Move the candidate to Salary Discussion Pending first.';
  end if;
  if new.stage='pending_approval' and not recruitment_loi_accepted(packet.id) then
    raise exception using errcode='P4201', message='The candidate moves to Pending Approval automatically after accepting the LOI.';
  end if;
  if new.stage='offer' and (packet.id is not null or old.stage in ('pending_approval','approval_granted','salary_pending','salary_completed'))
    and not recruitment_loi_accepted(packet.id) then
    raise exception using errcode='P4201', message='The candidate must accept the LOI before moving to Offer Letter.';
  end if;
  if new.stage='offer' and packet.id is not null and packet.state is distinct from 'approved' then
    raise exception using errcode='P4201', message='The department HOD must approve the candidate before Offer Letter.';
  end if;
  if old.stage in ('salary_completed','approval_granted') and exists (select 1 from recruitment_offers where candidate_approval_id=packet.id
    and letter_release_started_at>now()-interval '10 minutes') then
    raise exception using errcode='P4201', message='The LOI is being sent. Wait before moving the candidate.';
  end if;
  return new;
end;
$$;

notify pgrst,'reload schema';
commit;
