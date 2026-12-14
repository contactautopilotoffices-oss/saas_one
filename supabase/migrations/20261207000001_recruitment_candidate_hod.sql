begin;

-- This version of candidate_step delegates LOI creation to the profile offer workflow.
do $$
begin
  if to_regclass('public.recruitment_candidate_approvals') is null then
    raise exception 'Apply 20261201000002_recruitment_candidate_approval.sql and subsequent recruitment migrations in order.';
  end if;
  if to_regprocedure('public.recruitment_prepare_profile_offer(uuid,uuid,uuid,uuid,text,uuid,numeric,text,date,uuid)') is null then
    raise exception 'Apply the pending recruitment migrations through 20261206000017_recruitment_profile_offer_approval.sql first.';
  end if;
end;
$$;

create or replace function public.recruitment_candidate_hods(p_org uuid, p_positions uuid[])
returns table(position_id uuid, requisition_id uuid, department text, reviewer_id uuid, reviewer_name text)
language sql stable set search_path=public as $$
  select p.id, r.id, d.department, u.id, coalesce(nullif(u.full_name,''),u.email)
  from candidate_positions p
  left join lateral (
    select req.id, req.department from recruitment_requisitions req
    where req.organization_id=p.organization_id and req.status='approved' and req.deleted_at is null
      and (req.id=p.requisition_id or (p.requisition_id is null and req.position_id=p.id))
    order by req.created_at desc,req.id desc limit 1
  ) r on true
  cross join lateral (select case when r.id is null and p.requisition_id is null then p.department else r.department end as department) d
  left join organization_settings s on s.organization_id=p.organization_id
  left join lateral (
    select h->>'userId' as user_id from jsonb_array_elements(case when jsonb_typeof(s.recruitment_config->'departmentHeads')='array'
      then s.recruitment_config->'departmentHeads' else '[]'::jsonb end) h
    where lower(btrim(regexp_replace(h->>'department','[[:space:]]+',' ','g')))=
          nullif(lower(btrim(regexp_replace(d.department,'[[:space:]]+',' ','g'))),'') limit 1
  ) head on true
  left join users u on u.id::text=head.user_id and exists(select from recruitment_internal_roles(p_org,u.id))
  where p.organization_id=p_org and p.id=any(p_positions) and p.deleted_at is null
$$;

revoke all on function public.recruitment_candidate_hods(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.recruitment_candidate_hods(uuid,uuid[]) to service_role;

create or replace function public.recruitment_candidate_step(p_org uuid, p_member uuid, p_latest uuid, p_action text, p_by uuid, p_name text, p_values jsonb)
returns uuid language plpgsql set search_path=public as $$
declare
  member candidate_position_members%rowtype;
  packet recruitment_candidate_approvals%rowtype;
  hod record;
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
  if packet.id is distinct from p_latest then
    raise exception using errcode='P4201', message='This request changed. Refresh the candidate profile.';
  end if;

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

  if p_action='request' and member.stage='pending_approval' then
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

revoke all on function public.recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
