begin;

create table public.recruitment_candidate_approvals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  member_id uuid not null references public.candidate_position_members(id) on delete cascade,
  requisition_id uuid references public.recruitment_requisitions(id) on delete set null,
  reviewer_id uuid references auth.users(id) on delete set null,
  reviewer_name text,
  submitted_by uuid references auth.users(id) on delete set null,
  state text not null default 'pending' check (state in ('pending','approved','rejected','changes')),
  details jsonb not null,
  review_hash text not null unique,
  review_expires_at timestamptz not null default now() + interval '7 days',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  review_reason text,
  salary_hash text unique,
  salary_expires_at timestamptz,
  meeting_url text,
  breakup jsonb,
  salary_response text check (salary_response in ('agreed','changes')),
  salary_reason text,
  salary_responded_at timestamptz
);
create index recruitment_candidate_approvals_member on public.recruitment_candidate_approvals (organization_id, member_id, created_at desc, id desc);
alter table public.recruitment_candidate_approvals enable row level security;
revoke all on public.recruitment_candidate_approvals from anon, authenticated;

alter table public.recruitment_offers add column candidate_approval_id uuid unique
  references public.recruitment_candidate_approvals(id) on delete set null;
drop trigger recruitment_offer_requires_interviews on public.recruitment_offers;
create trigger recruitment_offer_requires_interviews before insert on public.recruitment_offers
  for each row when (new.candidate_approval_id is null) execute function public.require_offer_interviews();

-- Place the new stages around the salary stage in existing saved stage lists.
update public.recruitment_stages set sort_order = sort_order * 10, updated_at = now();
with saved as (
  select organization_id, coalesce(min(sort_order) filter (where key = 'salary_pending' and deleted_at is null),
    min(sort_order) filter (where key = 'offer' and deleted_at is null) - 4, max(sort_order) + 10) as anchor
  from public.recruitment_stages where deleted_at is null group by organization_id
)
insert into public.recruitment_stages (organization_id,key,name,column_name,kind,tone,sort_order)
select saved.organization_id, stage.key, stage.name, stage.column_name, 'progress', stage.tone, saved.anchor + stage.offset_no
from saved cross join (values
  ('pending_approval','Pending Approval','Approval','amber',-2),
  ('approval_granted','Approval Granted','Approval','green',-1),
  ('salary_pending','Salary Discussion Pending','Salary discussion','teal',0),
  ('salary_completed','Salary Discussion Completed','Salary discussion','green',1)
) stage(key,name,column_name,tone,offset_no)
on conflict (organization_id,key) do update set name=excluded.name, column_name=excluded.column_name,
  kind=excluded.kind, sort_order=excluded.sort_order, hidden=false, deleted_at=null, updated_at=now();

create function public.recruitment_candidate_step(p_org uuid, p_member uuid, p_latest uuid, p_action text, p_by uuid, p_name text, p_values jsonb)
returns uuid language plpgsql set search_path=public as $$
declare
  member candidate_position_members%rowtype;
  packet recruitment_candidate_approvals%rowtype;
  offer recruitment_offers%rowtype;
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

  if p_action='request' and member.stage='pending_approval' then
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

create function public.recruitment_guard_candidate_stage() returns trigger language plpgsql set search_path=public as $$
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
    and not exists (select 1 from recruitment_offers where candidate_approval_id=packet.id and status in ('released','accepted','joined')) then
    raise exception using errcode='P4201', message='Send the LOI before moving this candidate to Offer.';
  end if;
  if old.stage='salary_completed' and exists (select 1 from recruitment_offers where candidate_approval_id=packet.id
    and letter_release_started_at>now()-interval '10 minutes') then
    raise exception using errcode='P4201', message='The LOI is being sent. Wait before moving the candidate.';
  end if;
  return new;
end;
$$;
create trigger recruitment_guard_candidate_stage before update of stage on public.candidate_position_members
  for each row when (old.stage is distinct from new.stage) execute function public.recruitment_guard_candidate_stage();

create function public.recruitment_guard_loi_release() returns trigger language plpgsql set search_path=public as $$
declare member candidate_position_members%rowtype;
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
  return new;
end;
$$;
create trigger recruitment_guard_loi_release before update on public.recruitment_offers for each row when (
  (new.letter_release_started_at is not null and old.letter_release_started_at is distinct from new.letter_release_started_at)
  or (new.status='released' and old.status is distinct from new.status)
) execute function public.recruitment_guard_loi_release();

create function public.recruitment_scrub_candidate_approval() returns trigger language plpgsql set search_path=public as $$
begin
  delete from recruitment_candidate_approvals where organization_id=new.organization_id and member_id in (
    select id from candidate_position_members where organization_id=new.organization_id and candidate_id=new.id
  );
  return new;
end;
$$;
create trigger recruitment_scrub_candidate_approval after update of removed_at on public.candidates
  for each row when (old.removed_at is null and new.removed_at is not null) execute function public.recruitment_scrub_candidate_approval();
notify pgrst,'reload schema';
commit;
