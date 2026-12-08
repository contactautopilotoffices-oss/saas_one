-- Owner 2026-12-08: the salary discussion and LOI now come before the HOD approval.
--   Final round select → Salary Discussion Pending (HR moves the candidate; the discussion is an interview round)
--   → Salary Discussion Completed (the CTC calculator is open across both salary stages, no approval needed)
--   → Send LOI with the salary breakup as its annexure → the candidate accepts → Pending Approval (automatic)
--   → HR sends the pre-filled approval form to the department HOD → approved: Offer Letter (automatic)
--                                                               → rejected: the org's Approval rejected stage.
-- The separate "I agree to the salary" link is no longer part of the flow: the LOI carries the breakup.
-- Candidates already past a step keep their records: an approved packet (old order) still moves to Offer Letter when its
-- LOI is accepted.
-- Scorecards: an interview round needs scorecards only when an interview was scheduled for it. The checks that every
-- planned round was held are removed; a scheduled interview still has to be marked Done, and a Done interview still
-- needs every panel scorecard (L1, L2, L3, Director, Final and Salary discussion alike).
begin;

do $$
begin
  if to_regprocedure('public.recruitment_prepare_profile_offer(uuid,uuid,uuid,uuid,text,uuid,numeric,text,date,uuid,boolean)') is null
    or to_regprocedure('public.recruitment_free_stage_moves(uuid,uuid)') is null then
    raise exception 'Apply the pending recruitment migrations through 20261208000005_recruitment_free_stage_moves.sql first.';
  end if;
end;
$$;

-- A salary draft saved before any approval request lives in a 'draft' packet.
alter table public.recruitment_candidate_approvals drop constraint if exists recruitment_candidate_approvals_state_check;
alter table public.recruitment_candidate_approvals add constraint recruitment_candidate_approvals_state_check
  check (state in ('draft','pending','approved','rejected','changes'));

create or replace function public.recruitment_loi_accepted(p_packet uuid) returns boolean
language sql stable set search_path=public as $$
  select p_packet is not null and exists (select 1 from recruitment_offers where candidate_approval_id=p_packet and status in ('accepted','joined'))
$$;
revoke all on function public.recruitment_loi_accepted(uuid) from public,anon,authenticated;
grant execute on function public.recruitment_loi_accepted(uuid) to service_role;

-- The org's own "Approval rejected" stage: a rejected stage on the Approval board column.
create or replace function public.recruitment_approval_reject_stage(p_org uuid) returns text
language sql stable set search_path=public as $$
  select key from recruitment_stages where organization_id=p_org and deleted_at is null and kind='rejected'
    and lower(btrim(column_name))='approval' order by sort_order,key limit 1
$$;
revoke all on function public.recruitment_approval_reject_stage(uuid) from public,anon,authenticated;
grant execute on function public.recruitment_approval_reject_stage(uuid) to service_role;

-- From 20261203000003. New: at the salary stages the first save starts a draft packet; a draft packet can be saved again.
create or replace function public.recruitment_salary_draft_step(
  p_org uuid, p_member uuid, p_latest uuid, p_action text, p_by uuid, p_name text, p_values jsonb
) returns uuid language plpgsql set search_path=public as $$
declare
  member candidate_position_members%rowtype;
  packet recruitment_candidate_approvals%rowtype;
  hod record;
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
  if packet.id is distinct from p_latest then
    raise exception using errcode='P4201', message='The salary draft changed. Reopen it to use the latest version.';
  end if;

  if p_action='save' and member.stage in ('salary_pending','salary_completed')
    and (packet.id is null or packet.state not in ('approved','draft')) then
    if p_values->>'draftId' is not null then
      raise exception using errcode='P4201', message='The salary draft changed. Reopen it to use the latest version.';
    end if;
    if exists (select 1 from recruitment_offers where organization_id=p_org and position_id=member.position_id
      and candidate_id=member.candidate_id and (status in ('released','accepted','joined') or letter_release_started_at>now()-interval '10 minutes')) then
      raise exception using errcode='P4201', message='A letter has already been sent for this candidate and position.';
    end if;
    select * into hod from recruitment_candidate_hods(p_org,array[member.position_id]);
    insert into recruitment_candidate_approvals (organization_id,member_id,requisition_id,submitted_by,state,details,review_hash,review_expires_at)
      values (p_org,p_member,hod.requisition_id,p_by,'draft',
        coalesce(p_values->'details','{}'::jsonb) || jsonb_build_object('_salaryDraft',p_values->'draft'),
        'draft:' || gen_random_uuid(),now())
      returning * into packet;
    insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,to_value,meta,created_by,created_by_name)
    values (p_org,member.candidate_id,member.application_id,member.position_id,'remark','Salary calculation saved',
      jsonb_build_object('kind','candidate_approval','approvalId',packet.id),p_by,p_name);
    return packet.id;
  end if;

  if packet.id is null or packet.state not in ('approved','draft') or draft->>'id' is distinct from p_values->>'draftId' then
    raise exception using errcode='P4201', message='The salary draft changed. Reopen it to use the latest version.';
  end if;

  if p_action='save' and member.stage in ('approval_granted','salary_pending','salary_completed')
    and (packet.state='approved' or member.stage<>'approval_granted') then
    if exists (select 1 from recruitment_offers where candidate_approval_id=packet.id
      and (status in ('released','accepted','joined') or letter_release_started_at>now()-interval '10 minutes')) then
      raise exception using errcode='P4201', message='The LOI is being sent or has already been delivered.';
    end if;
    update recruitment_candidate_approvals set details=jsonb_set(details,'{_salaryDraft}',p_values->'draft') where id=packet.id;
    return packet.id;
  elsif p_action='share' and draft is not null and packet.state='approved' then
    return recruitment_share_salary_meeting(p_org,p_member,p_latest,p_by,p_name,p_values || jsonb_build_object('breakup',draft->'lines'));
  end if;
  raise exception using errcode='P4201', message='This action is unavailable in the current stage.';
end;
$$;
revoke all on function public.recruitment_salary_draft_step(uuid,uuid,uuid,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_salary_draft_step(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;

-- From 20261206000008. New: a draft packet has no approved amounts yet, so it only needs a positive calculated salary.
create or replace function public.recruitment_check_approved_pay(p_org uuid,p_member uuid,p_lines jsonb default null)
returns void language plpgsql set search_path=public as $$
declare state text; details jsonb; lines jsonb; cfg jsonb; earnings jsonb; deductions jsonb; benefits jsonb; gross numeric; net numeric; annual numeric;
begin
  select a.state,a.details,coalesce(p_lines,a.details->'_salaryDraft'->'lines',a.breakup) into state,details,lines from recruitment_candidate_approvals a
    where a.organization_id=p_org and a.member_id=p_member order by a.created_at desc,a.id desc limit 1;
  if lines is null then raise exception using errcode='P4201',message='Save the salary calculation in the CTC calculator first.'; end if;
  if state is distinct from 'draft' and coalesce(nullif(details->>'proposedCtc','')::numeric,0)<=0 then
    raise exception using errcode='P4201',message='Save the salary calculation and approved CTC first.';
  end if;
  if lines->>'CTC calculator snapshot'='1' then
    earnings:='["Basic pay","Variable dearness allowance","House rent allowance","Leave travel allowance","Statutory bonus","Personal allowance"]';
    deductions:='["Employee PF","Employee ESI","Professional tax (monthly average)","Employee welfare fund (monthly average)","TDS (estimated)","Other deductions","Professional tax"]';
    benefits:='["Employer PF","Employer ESI","PF administration and EDLI","Medical insurance","Employer welfare fund","Gratuity","Other benefits","Annual CTC rounding adjustment","Performance bonus","Joining bonus (one-time)"]';
  else
    select recruitment_config#>'{outreach,offer}' into cfg from organization_settings where organization_id=p_org;
    earnings:=coalesce(cfg->'earnings','["Basic","HRA","Special allowance","Conveyance","Other allowances"]');
    deductions:=coalesce(cfg->'deductions','["Employee PF","Professional tax","TDS (estimated)"]');
    benefits:=coalesce(cfg->'benefits','["Employer PF","Gratuity","Medical insurance","Performance bonus"]');
  end if;
  select coalesce(sum(value::numeric) filter(where earnings ? key),0),
    coalesce(sum(value::numeric) filter(where deductions ? key),0),coalesce(sum(value::numeric) filter(where benefits ? key),0)
    into gross,net,annual from jsonb_each_text(lines);
  net:=round(gross-net,2); annual:=round(gross*12+annual,2);
  if state='draft' then
    if gross<=0 or annual<=0 or net<0 then
      raise exception using errcode='P4201',message='Save the salary calculation in the CTC calculator first.';
    end if;
    return;
  end if;
  if annual<>round((details->>'proposedCtc')::numeric,2) or gross<>round(nullif(details->>'joiningGrossMonthly','')::numeric,2)
    or net<>round(nullif(details->>'proposedSalary','')::numeric,2) then
    raise exception using errcode='P4201',message='The calculated annual CTC, monthly gross and take-home must match their approved amounts.';
  end if;
end; $$;
revoke all on function public.recruitment_check_approved_pay(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_check_approved_pay(uuid,uuid,jsonb) to service_role;

-- From 20261207000007. New: the LOI goes out from a draft packet (no approval yet) without a salary-link agreement;
-- an approved packet (old order) still has to match its approved CTC.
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
    or a.state not in ('approved','draft')
    or (a.details#>>'{_salaryDraft,id}')::uuid is distinct from p_draft
    or p_amount is null or p_amount <= 0
    or (a.state='approved' and p_amount is distinct from (a.details->>'proposedCtc')::numeric) then
    raise exception using errcode='P4201',message='The salary changed. Reopen the candidate profile.';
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

-- From 20261203000003. New: no salary-link agreement; the packet is the saved draft (or an approved packet, old order).
create or replace function public.recruitment_guard_loi_release() returns trigger language plpgsql set search_path=public as $$
declare
  member candidate_position_members%rowtype;
  packet recruitment_candidate_approvals%rowtype;
begin
  select * into member from candidate_position_members where organization_id=new.organization_id and candidate_id=new.candidate_id
    and position_id=new.position_id and deleted_at is null for update;
  select * into packet from recruitment_candidate_approvals where organization_id=new.organization_id and member_id=member.id
    order by created_at desc,id desc limit 1;
  if member.stage is distinct from 'salary_completed' or packet.id is null or packet.state not in ('approved','draft')
    or new.candidate_approval_id is distinct from packet.id then
    raise exception using errcode='P4201', message='Send the LOI from the candidate profile at Salary Discussion Completed.';
  end if;
  if packet.details ? '_salaryDraft' and new.breakup is distinct from packet.details->'_salaryDraft'->'lines' then
    raise exception using errcode='P4201', message='The salary draft changed. Review the updated annexure before sending.';
  end if;
  return new;
end;
$$;

-- From 20261203000003. New: an accepted LOI moves the candidate to Pending Approval; an already approved packet (old
-- order) still goes to Offer Letter.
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
  if member.id is null or member.stage not in ('salary_completed','pending_approval','offer') then
    raise exception using errcode='P4201', message='This LOI is no longer active. Contact HR for the current status.';
  end if;
  if member.stage='salary_completed' then
    target := case when approved then 'offer' else 'pending_approval' end;
    update candidate_position_members set stage=target,stage_changed_at=now(),stage_changed_by=new.updated_by,
      updated_at=now(),updated_by=new.updated_by where id=member.id;
    insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,from_value,to_value,meta,created_by,created_by_name)
    values (new.organization_id,new.candidate_id,member.application_id,new.position_id,'stage_change','Salary Discussion Completed',
      case target when 'offer' then 'Offer Letter' else 'Pending Approval' end,
      jsonb_build_object('stage',target,'stageKind','progress','offerId',new.id),new.updated_by,
      case when new.updated_by is null then 'Candidate' else (select full_name from users where id=new.updated_by) end);
  end if;
  return new;
end;
$$;

-- From 20261203000003. New order: Salary Discussion Pending is open to HR; Pending Approval needs an accepted LOI;
-- Offer Letter needs an accepted LOI and the HOD's approval.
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
  if old.stage='salary_completed' and exists (select 1 from recruitment_offers where candidate_approval_id=packet.id
    and letter_release_started_at>now()-interval '10 minutes') then
    raise exception using errcode='P4201', message='The LOI is being sent. Wait before moving the candidate.';
  end if;
  return new;
end;
$$;

-- From 20261207000001. New: the approval request reuses the packet that carries the accepted LOI; the HOD's approval
-- moves an LOI-accepted candidate to Offer Letter, and a rejection to the org's Approval rejected stage.
create or replace function public.recruitment_candidate_step(p_org uuid, p_member uuid, p_latest uuid, p_action text, p_by uuid, p_name text, p_values jsonb)
returns uuid language plpgsql set search_path=public as $$
declare
  member candidate_position_members%rowtype;
  packet recruitment_candidate_approvals%rowtype;
  hod record;
  message text;
  target text;
  target_name text;
  reason text := nullif(btrim(p_values->>'reason'), '');
  reviewer uuid := (p_values->>'reviewer')::uuid;
  requisition_key uuid := (p_values->>'requisition')::uuid;
  loi_accepted boolean;
begin
  select * into member from candidate_position_members where organization_id=p_org and id=p_member and deleted_at is null for update;
  if not found or not exists (select 1 from candidate_positions where id=member.position_id and organization_id=p_org and deleted_at is null and status='open')
    or not exists (select 1 from candidates where id=member.candidate_id and organization_id=p_org and removed_at is null and do_not_contact_at is null) then
    raise exception using errcode='P4201', message='The candidate or position is unavailable.';
  end if;
  select * into packet from recruitment_candidate_approvals where organization_id=p_org and member_id=p_member
    order by created_at desc,id desc limit 1 for update;
  if packet.id is distinct from p_latest then
    raise exception using errcode='P4201', message='This request changed. Refresh the candidate profile.';
  end if;
  loi_accepted := recruitment_loi_accepted(packet.id);

  if p_action in ('request','review') then
    select * into hod from recruitment_candidate_hods(p_org,array[member.position_id]);
    if hod.reviewer_id is null then
      raise exception using errcode='P4201', message='Assign an active department HOD in HR Configs before sending candidate approval.';
    end if;
    if (p_action='request' and (hod.reviewer_id is distinct from reviewer or hod.requisition_id is distinct from requisition_key))
      or (p_action='review' and (hod.reviewer_id is distinct from p_by or hod.requisition_id is distinct from packet.requisition_id)) then
      raise exception using errcode='P4201', message='The department HOD or requisition changed. Reopen the candidate profile and resend the approval.';
    end if;
  end if;

  if p_action='request' and member.stage='pending_approval' and loi_accepted and packet.state<>'approved' then
    -- New order: the packet already carries the salary draft and the accepted LOI; keep both.
    update recruitment_candidate_approvals set requisition_id=requisition_key,reviewer_id=reviewer,reviewer_name=hod.reviewer_name,
      submitted_by=p_by,state='pending',reviewed_at=null,review_reason=null,review_hash=p_values->>'hash',review_expires_at=now()+interval '7 days',
      details=(p_values->'details') || case when details ? '_salaryDraft' then jsonb_build_object('_salaryDraft',details->'_salaryDraft') else '{}'::jsonb end
      where id=packet.id returning * into packet;
    message := 'Candidate approval requested';
  elsif p_action='request' and member.stage='pending_approval' and not loi_accepted then
    if exists (select 1 from recruitment_offers where organization_id=p_org and position_id=member.position_id
      and candidate_id=member.candidate_id and (status in ('released','accepted','joined') or letter_release_started_at>now()-interval '10 minutes')) then
      raise exception using errcode='P4201', message='A letter has already been sent for this candidate and position.';
    end if;
    insert into recruitment_candidate_approvals (organization_id,member_id,requisition_id,reviewer_id,reviewer_name,submitted_by,details,review_hash)
      values (p_org,p_member,requisition_key,reviewer,hod.reviewer_name,p_by,p_values->'details',p_values->>'hash') returning * into packet;
    message := 'Candidate approval requested';
  elsif p_action='review' and member.stage='pending_approval' and packet.state='pending' and packet.reviewer_id=p_by
    and packet.review_hash=p_values->>'hash' and packet.review_expires_at>now() then
    if p_values->>'decision' not in ('approved','rejected','changes') or (p_values->>'decision'<>'approved' and reason is null) then
      raise exception using errcode='P4201', message='Enter a reason to reject or send back for changes.';
    end if;
    update recruitment_candidate_approvals set state=p_values->>'decision',review_reason=reason,reviewed_at=now() where id=packet.id returning * into packet;
    message := case packet.state when 'approved' then 'Candidate approval granted' when 'rejected' then 'Candidate approval rejected' else 'Candidate approval returned for changes' end;
    if packet.state='approved' then target := case when loi_accepted then 'offer' else 'approval_granted' end;
    elsif packet.state='rejected' and loi_accepted then target := recruitment_approval_reject_stage(p_org);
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
  else raise exception using errcode='P4201', message='This action is unavailable in the current stage or has already been recorded.';
  end if;

  if target is not null then
    select name into target_name from recruitment_stages where organization_id=p_org and key=target and deleted_at is null;
    update candidate_position_members set stage=target,stage_changed_by=p_by,stage_changed_at=now(),updated_at=now(),updated_by=p_by where id=member.id;
    insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,from_value,to_value,remark,meta,created_by,created_by_name)
    values (p_org,member.candidate_id,member.application_id,member.position_id,'stage_change',
      coalesce((select name from recruitment_stages where organization_id=p_org and key=member.stage and deleted_at is null),
        case member.stage when 'pending_approval' then 'Pending Approval' else 'Approval Granted' end),
      coalesce(target_name,case target when 'approval_granted' then 'Approval Granted' when 'offer' then 'Offer Letter'
        when 'salary_pending' then 'Salary Discussion Pending' else 'Approval Rejected' end),
      case when packet.state='rejected' then reason end,
      jsonb_build_object('stage',target,'stageKind',case when packet.state='rejected' then 'rejected' else 'progress' end),p_by,p_name);
  end if;
  insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,to_value,remark,meta,created_by,created_by_name)
  values (p_org,member.candidate_id,member.application_id,member.position_id,'remark',message,reason,
    jsonb_build_object('kind','candidate_approval','approvalId',packet.id),p_by,p_name);
  return packet.id;
end;
$$;
revoke all on function public.recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;

-- From 20261208000005. New: only interviews that were scheduled are checked. The loop that required every planned
-- round to have been held, and the minimum number of finished rounds, are removed.
create or replace function public.recruitment_check_interview_plan(p_org uuid, p_position uuid, p_candidate uuid,
  plan text[], minimum_finished integer, final_step boolean, only_planned boolean)
returns void language plpgsql security definer set search_path=public as $$
declare
  interview record;
begin
  if exists (select 1 from candidate_position_members where organization_id=p_org and position_id=p_position
    and candidate_id=p_candidate and deleted_at is null and interview_gate_waived_at is not null) then return; end if;
  for interview in select id,status,round,interviewer_ids from recruitment_interviews
    where organization_id=p_org and position_id=p_position and candidate_id=p_candidate and status in ('scheduled','done')
      and (not only_planned or recruitment_round_key(round)=any(plan))
    order by at,id
  loop
    if interview.status='scheduled' then
      if only_planned or final_step then
        raise exception using errcode='P4201', message=format('Mark the %s interview Done and collect its scorecards before continuing.',interview.round);
      end if;
      continue;
    end if;
    if not exists (select 1 from recruitment_scorecards where organization_id=p_org and interview_id=interview.id and submitted_at is not null)
      or exists (select 1 from recruitment_scorecards where organization_id=p_org and interview_id=interview.id and submitted_at is null)
      or exists (select 1 from unnest(interview.interviewer_ids) panel(id) where not exists
        (select 1 from recruitment_scorecards c where c.organization_id=p_org and c.interview_id=interview.id and c.submitted_at is not null
          and panel.id=coalesce(c.panel_user_id,c.panel_profile_id))) then
      raise exception using errcode='P4201', message=format('Waiting for %s to submit a scorecard for %s.',
        coalesce((select string_agg(panel_name, ', ' order by panel_name) from recruitment_scorecards where organization_id=p_org and interview_id=interview.id and submitted_at is null),'the interview panel'),
        coalesce(nullif(interview.round,''),'the completed interview'));
    end if;
  end loop;
end;
$$;
revoke all on function public.recruitment_check_interview_plan(uuid,uuid,uuid,text[],integer,boolean,boolean) from public,anon,authenticated;
grant execute on function public.recruitment_check_interview_plan(uuid,uuid,uuid,text[],integer,boolean,boolean) to service_role;

-- Board order: the Approval column now comes after the Salary discussion column in saved stage lists.
with bounds as (
  select organization_id,
    max(sort_order) filter (where key in ('salary_pending','salary_completed') or lower(btrim(column_name))='salary discussion') as salary_end,
    min(sort_order) filter (where key in ('pending_approval','approval_granted') or lower(btrim(column_name))='approval') as approval_start
  from public.recruitment_stages where deleted_at is null group by organization_id
), ranked as (
  select s.id, row_number() over (partition by s.organization_id order by
    case when s.key in ('pending_approval','approval_granted') or lower(btrim(s.column_name))='approval' then b.salary_end + 0.5 else s.sort_order end,
    s.sort_order, s.key) as position
  from public.recruitment_stages s join bounds b on b.organization_id=s.organization_id
  where s.deleted_at is null and b.salary_end is not null and b.approval_start is not null and b.approval_start < b.salary_end
)
update public.recruitment_stages s set sort_order=ranked.position * 10, updated_at=now() from ranked where ranked.id=s.id;

notify pgrst,'reload schema';
commit;
