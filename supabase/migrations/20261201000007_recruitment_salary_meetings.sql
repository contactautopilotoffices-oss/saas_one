begin;

alter table public.recruitment_candidate_approvals
  add column if not exists salary_meeting_id uuid references public.meeting_notes(id) on delete set null,
  add column if not exists salary_meeting_at timestamptz;

create or replace function public.recruitment_share_salary_meeting(p_org uuid, p_member uuid, p_latest uuid, p_by uuid, p_name text, p_values jsonb)
returns uuid language plpgsql set search_path=public as $$
declare
  packet recruitment_candidate_approvals%rowtype;
  meeting meeting_notes%rowtype;
begin
  perform 1 from candidate_position_members where organization_id=p_org and id=p_member for update;
  select * into packet from recruitment_candidate_approvals where organization_id=p_org and member_id=p_member and id=p_latest for update;
  if not found or packet.salary_hash is distinct from (p_values->>'previousSalaryHash') then
    raise exception using errcode='P4201', message='The salary discussion was updated. Refresh the candidate profile.';
  end if;

  select * into meeting from meeting_notes where id=(p_values->>'meetingId')::uuid
    and workspace='hr' and kind='online' and status in ('scheduled','live')
    and scheduled_for>now() and (created_by=p_by or id=packet.salary_meeting_id);
  if not found or (meeting.id is distinct from packet.salary_meeting_id and packet.salary_meeting_at>now()
    and exists (select 1 from meeting_notes where id=packet.salary_meeting_id and status in ('scheduled','live'))) then
    raise exception using errcode='P4201', message='A meeting is unavailable or already scheduled. Refresh the candidate profile.';
  end if;

  perform recruitment_candidate_step(p_org,p_member,p_latest,'share',p_by,p_name,p_values);
  update recruitment_candidate_approvals set salary_meeting_id=meeting.id, salary_meeting_at=meeting.scheduled_for,
    salary_expires_at=greatest(salary_expires_at,meeting.scheduled_for + interval '14 days') where id=packet.id;
  return packet.id;
end;
$$;

revoke all on function public.recruitment_share_salary_meeting(uuid,uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_share_salary_meeting(uuid,uuid,uuid,uuid,text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
