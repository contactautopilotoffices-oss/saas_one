-- Run this whole file once in the Supabase SQL Editor after the existing recruitment migrations.
-- Use this file when none of the six migrations below has already been applied.
-- The six numbered files remain available for deployments that track migrations individually.
begin;

-- 20261201000001_recruitment_application_responses.sql
alter table public.recruitment_applications
  add column if not exists response_key uuid,
  add column if not exists question_labels jsonb;

create index if not exists recruitment_applications_response_idx
  on public.recruitment_applications (link_id, response_key, created_at desc, id desc);

create or replace function public.recruitment_save_application(
  p_link uuid, p_id uuid, p_previous uuid, p_response_key uuid, p_allow_edits boolean,
  p_profile jsonb, p_facts jsonb, p_submission jsonb
) returns jsonb
language plpgsql set search_path = public as $$
declare
  link recruitment_application_links%rowtype;
  previous recruitment_applications%rowtype;
  submission recruitment_applications%rowtype;
  facts candidate_applications%rowtype;
  target uuid;
  record_id uuid;
  identity_result jsonb;
  saved_at timestamptz;
  saved_key uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('recruitment-application:' || p_link::text, 0));
  select * into link from recruitment_application_links
    where id = p_link and disabled_at is null and kind in ('personal', 'open');
  if not found or (link.kind = 'personal' and link.candidate_id is null) then
    raise exception using errcode = 'P0002', message = 'This application link is no longer open.';
  end if;
  if link.kind = 'personal' then
    target := candidate_canonical_id(link.organization_id, link.candidate_id);
    if target is null then
      raise exception using errcode = 'P0002', message = 'This application link is no longer open.';
    end if;
    select * into previous from recruitment_applications
      where link_id = p_link and organization_id = link.organization_id and candidate_id = target
      order by created_at desc, id desc limit 1;
  elsif p_response_key is not null then
    select * into previous from recruitment_applications
      where link_id = p_link and organization_id = link.organization_id and response_key = p_response_key
      order by created_at desc, id desc limit 1;
    if previous.id is not null then
      target := candidate_canonical_id(link.organization_id, previous.candidate_id);
      if target is null then
        raise exception using errcode = 'P0002', message = 'This application link is no longer open.';
      end if;
    end if;
  end if;
  if previous.id is distinct from p_previous or (previous.id is not null and not p_allow_edits) then
    raise exception using errcode = 'P4210', message = 'This response has already been submitted. Reopen the form to see the latest response.';
  end if;
  if target is not null and not exists (
    select 1 from candidates c where c.id = target and c.organization_id = link.organization_id
      and c.removed_at is null and nullif(to_jsonb(c)->>'do_not_contact_at', '') is null
  ) then
    raise exception using errcode = 'P0002', message = 'This application link is no longer open.';
  end if;

  identity_result := candidate_resolve_identity(
    link.organization_id, p_profile || p_facts, null, 'application', p_id::text, target, target is not null
  );
  if identity_result ? 'reviewId' then
    return identity_result;
  end if;
  target := (identity_result->>'candidateId')::uuid;
  if not exists (
    select 1 from candidates c where c.id = target and c.organization_id = link.organization_id
      and c.removed_at is null and nullif(to_jsonb(c)->>'do_not_contact_at', '') is null
  ) then
    raise exception using errcode = 'P0002', message = 'This application link is no longer open.';
  end if;

  select id into record_id from candidate_applications
    where organization_id = link.organization_id and candidate_id = target and deleted_at is null
      and id in (previous.application_id, link.application_id)
    order by (id = previous.application_id) desc nulls last limit 1;
  facts := jsonb_populate_record(null::candidate_applications, p_facts);
  saved_at := clock_timestamp();
  if record_id is null then
    insert into candidate_applications (
      organization_id, candidate_id, candidate_source, sourcing_date, role,
      relevant_exp_months, notice_period_days, current_inhand, expected_inhand
    ) values (
      link.organization_id, target, coalesce(to_jsonb(link)->>'posting_source', 'Job application form'), (saved_at at time zone 'UTC')::date,
      (select title from candidate_positions where organization_id = link.organization_id and id = link.position_id),
      facts.relevant_exp_months, facts.notice_period_days, facts.current_inhand, facts.expected_inhand
    ) returning id into record_id;
  else
    update candidate_applications set
      relevant_exp_months = case when p_facts ? 'relevant_exp_months' then facts.relevant_exp_months else relevant_exp_months end,
      notice_period_days = case when p_facts ? 'notice_period_days' then facts.notice_period_days else notice_period_days end,
      current_inhand = case when p_facts ? 'current_inhand' then facts.current_inhand else current_inhand end,
      expected_inhand = case when p_facts ? 'expected_inhand' then facts.expected_inhand else expected_inhand end,
      updated_at = saved_at
      where id = record_id;
  end if;

  if exists (select 1 from candidates c where c.id = target and to_jsonb(c) ? 'consent_status') then
    update candidates set consent_at = saved_at, consent_basis = 'Job application form',
      consent_status = 'verified', consent_evidence = 'Accepted the candidate form notice' where id = target;
  else
    update candidates set consent_at = saved_at, consent_basis = 'Job application form' where id = target;
  end if;

  submission := jsonb_populate_record(null::recruitment_applications, p_submission);
  saved_key := coalesce(previous.response_key, gen_random_uuid());
  insert into recruitment_applications (
    id, organization_id, link_id, position_id, candidate_id, application_id, answers, question_labels,
    resume_path, resume_name, consent, ip, user_agent, response_key, created_at
  ) values (
    p_id, link.organization_id, p_link, link.position_id, target, record_id, submission.answers, submission.question_labels,
    coalesce(submission.resume_path, previous.resume_path), coalesce(submission.resume_name, previous.resume_name),
    true, submission.ip, submission.user_agent, saved_key, saved_at
  );
  update recruitment_application_links set submitted_at = saved_at, submissions = submissions + 1 where id = p_link;

  insert into candidate_actions (organization_id, candidate_id, application_id, position_id, action, to_value, meta, created_at)
  values (link.organization_id, target, record_id, link.position_id, 'remark',
    case when previous.id is null then 'Job application submitted' else 'Job application resubmitted' end,
    jsonb_build_object('kind', case when previous.id is null then 'application_form' else 'application_form_resubmitted' end,
      'applicationFormId', p_id), saved_at);

  return jsonb_build_object('candidateId', target, 'applicationId', record_id, 'responseKey', saved_key);
end;
$$;

revoke all on function public.recruitment_save_application(uuid, uuid, uuid, uuid, boolean, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.recruitment_save_application(uuid, uuid, uuid, uuid, boolean, jsonb, jsonb, jsonb) to service_role;

-- 20261201000002_recruitment_candidate_approval.sql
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

-- 20261201000003_recruitment_offer_letter_stage.sql
alter table public.recruitment_offers
  add column final_offer_file_name text,
  add column final_offer_pdf_base64 text,
  add constraint recruitment_final_offer_pdf_pair check (
    (final_offer_file_name is null and final_offer_pdf_base64 is null)
    or (final_offer_file_name is not null and final_offer_pdf_base64 is not null and length(final_offer_pdf_base64) between 8 and 5592408)
  );

update public.recruitment_stages set name='Offer Letter', column_name='Offer Letter', kind='progress', hidden=false, updated_at=now()
where key='offer' and deleted_at is null;
insert into public.recruitment_stages (organization_id,key,name,column_name,kind,tone,sort_order)
select organization_id,'offer','Offer Letter','Offer Letter','progress','violet',sort_order+1
from public.recruitment_stages where key='salary_completed' and deleted_at is null
on conflict (organization_id,key) do update set name=excluded.name,column_name=excluded.column_name,kind=excluded.kind,
  sort_order=excluded.sort_order,hidden=false,deleted_at=null,updated_at=now()
where recruitment_stages.deleted_at is not null;

-- Managed LOIs previously moved here on sending. Return those still awaiting acceptance to salary completion.
alter table public.candidate_position_members disable trigger recruitment_guard_candidate_stage;
update public.candidate_position_members m set stage='salary_completed', updated_at=now()
from public.recruitment_candidate_approvals a join public.recruitment_offers o on o.candidate_approval_id=a.id
where m.id=a.member_id and m.organization_id=a.organization_id and o.organization_id=m.organization_id
  and m.stage='offer' and m.deleted_at is null and o.status in ('released','declined');
alter table public.candidate_position_members enable trigger recruitment_guard_candidate_stage;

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

create function public.recruitment_advance_after_loi() returns trigger language plpgsql set search_path=public as $$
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
create trigger recruitment_advance_after_loi after update of status on public.recruitment_offers for each row when (
  old.status='released' and new.status='accepted' and new.candidate_approval_id is not null
) execute function public.recruitment_advance_after_loi();

create function public.recruitment_guard_final_offer_pdf() returns trigger language plpgsql set search_path=public as $$
begin
  if new.status<>'accepted' or not exists (
    select 1 from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
    where a.id=new.candidate_approval_id and a.organization_id=new.organization_id and m.organization_id=new.organization_id
      and m.position_id=new.position_id and m.candidate_id=new.candidate_id and m.stage='offer' and m.deleted_at is null
    for update of m
  ) then raise exception using errcode='P4201', message='Upload the offer letter in the Offer Letter stage after the LOI is accepted.';
  end if;
  return new;
end;
$$;
create trigger recruitment_guard_final_offer_pdf before update of final_offer_pdf_base64 on public.recruitment_offers
  for each row when (new.final_offer_pdf_base64 is not null) execute function public.recruitment_guard_final_offer_pdf();

create or replace function public.recruitment_scrub_candidate_approval() returns trigger language plpgsql set search_path=public as $$
begin
  update recruitment_offers set final_offer_file_name=null,final_offer_pdf_base64=null
    where organization_id=new.organization_id and candidate_id=new.id and final_offer_file_name is not null;
  delete from recruitment_candidate_approvals where organization_id=new.organization_id and member_id in (
    select id from candidate_position_members where organization_id=new.organization_id and candidate_id=new.id
  );
  return new;
end;
$$;

-- 20261201000004_recruitment_requisition_jd_skills.sql
alter table public.recruitment_requisitions add column good_to_have_skills text[] not null default '{}';

-- 20261201000005_recruitment_offer_letter_email.sql
alter table public.recruitment_offers
  add column final_offer_email_state text check (final_offer_email_state in ('pending','sent','unknown')),
  add column final_offer_emailed_at timestamptz;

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

create function public.recruitment_claim_final_offer_email(p_org uuid,p_offer uuid,p_email text)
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

-- 20261201000006_recruitment_application_resumes.sql
create function public.recruitment_save_application_with_resume(
  p_link uuid, p_id uuid, p_previous uuid, p_response_key uuid, p_allow_edits boolean,
  p_profile jsonb, p_facts jsonb, p_submission jsonb, p_resume_sha text, p_resume_size integer
) returns jsonb language plpgsql set search_path=public as $$
declare
  saved jsonb;
  submission recruitment_applications%rowtype;
  position_title text;
  extension text;
  name text;
  file_id uuid;
begin
  saved := recruitment_save_application(p_link,p_id,p_previous,p_response_key,p_allow_edits,p_profile,p_facts,p_submission);
  if saved ? 'reviewId' or p_resume_sha is null then return saved; end if;

  select * into strict submission from recruitment_applications where id=p_id;
  extension := substring(submission.resume_path from '\.(pdf|docx?)$');
  if extension is null or submission.resume_path is distinct from 'applications/'||submission.organization_id||'/'||p_id||'.'||extension
    or p_resume_sha !~ '^[a-f0-9]{64}$' or p_resume_size is null or p_resume_size not between 1 and 4194304 then
    raise exception 'Invalid application resume';
  end if;
  name := coalesce(nullif(btrim(submission.resume_name),''),'Resume');
  if lower(right(name,length(extension)+1)) <> '.'||extension then name := left(name,195)||'.'||extension; end if;
  select title into position_title from candidate_positions where organization_id=submission.organization_id and id=submission.position_id;

  -- The application's private object is already uploaded. Register it and the submission in one transaction.
  insert into candidate_resume_files (organization_id,sha256,file_name,file_type,file_size,storage_path,status,
    candidate_id,match_reason,matched_at,device_label,sourced_role)
  values (submission.organization_id,p_resume_sha,name,
    case extension when 'pdf' then 'application/pdf' when 'doc' then 'application/msword'
      else 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' end,p_resume_size,submission.resume_path,'ready',
    submission.candidate_id,'manual',submission.created_at,'Job application',position_title)
  on conflict (organization_id,sha256) do nothing returning id into file_id;
  if file_id is null and exists (select 1 from candidate_resume_files where organization_id=submission.organization_id
    and sha256=p_resume_sha and candidate_id is distinct from submission.candidate_id) then
    insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,to_value,meta)
    values (submission.organization_id,submission.candidate_id,submission.application_id,submission.position_id,'remark',
      'Application résumé needs review',jsonb_build_object('kind','application_resume_review','applicationFormId',p_id));
  end if;
  return saved;
end;
$$;

revoke all on function public.recruitment_save_application_with_resume(uuid,uuid,uuid,uuid,boolean,jsonb,jsonb,jsonb,text,integer) from public,anon,authenticated;
grant execute on function public.recruitment_save_application_with_resume(uuid,uuid,uuid,uuid,boolean,jsonb,jsonb,jsonb,text,integer) to service_role;

do $$ declare name text; definition text; begin
  foreach name in array array['candidate_records','candidate_filter_records'] loop
    definition := rtrim(pg_get_viewdef(('public.'||name)::regclass,true), E'; \n');
    execute format('create or replace view public.%I with (security_invoker=true) as select r.*, exists (
      select 1 from public.recruitment_applications a where a.organization_id=r.organization_id and a.candidate_id=r.candidate_id
      ) as has_job_application from (%s) r',name,definition);
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
