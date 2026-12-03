begin;

-- Keep the draft separate from the annexure already shared with the candidate.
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

notify pgrst,'reload schema';
commit;
