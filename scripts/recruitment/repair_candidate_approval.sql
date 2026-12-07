-- Run this whole file in Supabase SQL Editor for an existing candidate approval installation.
-- Installs the offer revision checks and the current department-head approval workflow together.
begin;
set local search_path = public, pg_catalog;


create or replace function public.recruitment_internal_roles(p_org uuid, p_user uuid)
returns table (organization_id uuid, user_id uuid, role text) language sql stable set search_path = public as $$
  select distinct m.org, m.person, lower(m.role) from (
    select o.organization_id as org, o.user_id as person, o.role::text as role
    from organization_memberships o where o.is_active and (p_org is null or o.organization_id=p_org)
      and (p_user is null or o.user_id=p_user)
    union all
    select coalesce(p.organization_id,m.organization_id),m.user_id,m.role::text
    from property_memberships m left join properties p on p.id=m.property_id
    where m.is_active and (p_org is null or coalesce(p.organization_id,m.organization_id)=p_org)
      and (p_user is null or m.user_id=p_user)
  ) m join users u on u.id=m.person
  where u.deleted_at is null and m.role !~* 'tenant|vendor|^(resident|client)$'
$$;
revoke all on function public.recruitment_internal_roles(uuid,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_internal_roles(uuid,uuid) to service_role;

alter table recruitment_offers add column if not exists profile_approved_revision integer;
alter table recruitment_offers add column if not exists director_decision text check (director_decision in ('approve','reject','revise'));
create table if not exists recruitment_director_notices(
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id) on delete cascade,
 offer_id uuid not null references recruitment_offers(id) on delete cascade, revision integer not null,
 user_id uuid not null references users(id) on delete cascade, channel text not null check(channel in ('email','whatsapp')),
 message text not null, status text not null default 'queued' check(status in ('queued','sending','sent','failed','unknown','cancelled')), error text,
 last_attempt_at timestamptz, unique(offer_id,revision,user_id,channel)
);
alter table recruitment_director_notices enable row level security;
grant select,update,insert on recruitment_director_notices to service_role;
create or replace function recruitment_claim_director_notice(p_org uuid,p_id uuid) returns boolean
language sql set search_path=public as $$
 update recruitment_director_notices n set status=case when exists(
   select 1 from recruitment_internal_roles(p_org,n.user_id) where role in ('hr','hr_head','hr_manager','hr_ops','recruiter')
 ) then 'sending' else 'cancelled' end, last_attempt_at=now()
 where n.id=p_id and n.organization_id=p_org and n.status in ('queued','failed')
 returning n.status='sending';
$$;
revoke all on function recruitment_claim_director_notice(uuid,uuid) from public,anon,authenticated;
grant execute on function recruitment_claim_director_notice(uuid,uuid) to service_role;
create or replace function recruitment_queue_director_notices() returns trigger language plpgsql set search_path=public as $$
declare message text;
begin
 select concat('The Director ',case new.director_decision when 'approve' then 'approved' when 'revise' then 'requested changes to' else 'rejected' end,
   ' the offer for ',c.full_name,' (',p.title,').',case when new.director_decision<>'approve' then ' '||new.response_reason end)
 into message from candidates c left join candidate_positions p on p.id=new.position_id where c.id=new.candidate_id;
 insert into recruitment_director_notices(organization_id,offer_id,revision,user_id,channel,message)
 select distinct new.organization_id,new.id,new.approval_revision,m.user_id,ch,message
 from recruitment_internal_roles(new.organization_id,null) m cross join unnest(array['email','whatsapp']) ch
 where m.role in ('hr','hr_head','hr_manager','hr_ops','recruiter') on conflict do nothing;
 return new;
end $$;
create or replace trigger recruitment_director_decided after update on recruitment_offers for each row when
 (old.status='pending' and old.current_level='director' and new.status in ('approved','rejected') and new.director_decision is not null)
 execute function recruitment_queue_director_notices();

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

-- Previously opened forms submit for approval without consenting to immediate delivery.
create or replace function public.recruitment_prepare_profile_offer(p_org uuid,p_member uuid,p_latest uuid,p_by uuid,p_name text,
 p_draft uuid,p_amount numeric,p_letter text,p_joining date,p_hr uuid)
returns jsonb language sql set search_path=public as $$
  select recruitment_prepare_profile_offer(p_org,p_member,p_latest,p_by,p_name,p_draft,p_amount,p_letter,p_joining,p_hr,false)
$$;
revoke all on function public.recruitment_prepare_profile_offer(uuid,uuid,uuid,uuid,text,uuid,numeric,text,date,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_prepare_profile_offer(uuid,uuid,uuid,uuid,text,uuid,numeric,text,date,uuid) to service_role;

create or replace function recruitment_invalidate_profile_offer() returns trigger language plpgsql set search_path=public as $$
begin
 update recruitment_offers set profile_approved_revision=null,approval_revision=approval_revision+1 where candidate_approval_id=new.id
   and status in ('pending','approved','rejected');
 return new;
end $$;
create or replace trigger recruitment_salary_changed after update of details on recruitment_candidate_approvals for each row
 when ((new.details#>'{_salaryDraft,lines}') is distinct from (old.details#>'{_salaryDraft,lines}')) execute function recruitment_invalidate_profile_offer();

create or replace function public.recruitment_require_offer_revision() returns trigger language plpgsql set search_path=public as $$
begin
  if old.status<>'approved' or new.profile_approved_revision is distinct from new.approval_revision
    or (not new.needs_director and new.band_max is not null and not exists (
      select 1 from recruitment_requisitions where organization_id=new.organization_id and id=new.requisition_id
        and status='approved' and deleted_at is null and budget_max_ctc>=new.proposed_ctc))
    or (not new.needs_director and new.band_max is null and exists (
      select 1 from recruitment_requisitions where organization_id=new.organization_id and position_id=new.position_id
        and status='approved' and deleted_at is null and budget_max_ctc<new.proposed_ctc)) then
    raise exception using errcode='P4201',message='Complete offer approval for this salary before sending.';
  end if;
  return new;
end $$;
create or replace trigger recruitment_profile_offer_revision before update on recruitment_offers for each row when
 (new.candidate_approval_id is not null and ((new.letter_release_started_at is not null and old.letter_release_started_at is distinct from new.letter_release_started_at)
 or (new.status='released' and old.status is distinct from new.status))) execute function recruitment_require_offer_revision();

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
