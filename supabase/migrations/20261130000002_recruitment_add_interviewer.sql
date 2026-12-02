begin;

create or replace function public.recruitment_add_interviewer(
  p_org uuid, p_interview uuid, p_at timestamptz, p_interviewer uuid, p_name text, p_actor uuid, p_actor_name text
) returns uuid language plpgsql set search_path = public as $$
declare
  interview recruitment_interviews%rowtype;
  meeting_id uuid;
  card_id uuid;
begin
  select * into interview from recruitment_interviews
    where organization_id = p_org and id = p_interview for update;
  if not found or interview.status <> 'scheduled' or interview.at is distinct from p_at then
    raise exception using errcode = 'PT409', message = 'The interview changed. Refresh and try again.';
  end if;
  if p_interviewer = any(interview.interviewer_ids) then
    raise exception using errcode = 'PT409', message = 'This interviewer is already assigned.';
  end if;
  if cardinality(interview.interviewer_ids) >= 10 then
    raise exception using errcode = 'PT409', message = 'An interview can have up to 10 interviewers.';
  end if;
  if not exists (select 1 from organization_memberships
      where organization_id = p_org and user_id = p_interviewer and is_active) then
    raise exception using errcode = 'PT409', message = 'Choose an active interviewer in this organization.';
  end if;

  if interview.mode = 'online' then
    select (a.meta->>'meetingId')::uuid into meeting_id from candidate_actions a
      where a.organization_id = p_org and a.candidate_id = interview.candidate_id
        and a.meta @> jsonb_build_object('kind', 'interview', 'interviewId', p_interview)
        and a.meta->>'joinPath' = interview.join_path
      order by a.created_at desc limit 1;
    -- The meeting service may be updating the attendees under its lease.
    update meeting_notes set
      attendee_ids = case when p_interviewer = any(attendee_ids) then attendee_ids else array_append(attendee_ids, p_interviewer) end,
      updated_at = now()
      where id = meeting_id and workspace = 'hr' and kind = 'online' and purpose = 'interview'
        and status in ('scheduled', 'live') and (lease_until is null or lease_until < now());
    if not found then
      raise exception using errcode = 'PT409', message = 'The video call is unavailable or busy. Refresh and try again.';
    end if;
  end if;

  update recruitment_interviews set interviewer_ids = array_append(interview.interviewer_ids, p_interviewer),
    updated_by = p_actor, updated_at = now() where id = interview.id;

  insert into recruitment_scorecards (organization_id, interview_id, panel_user_id, panel_name)
    values (p_org, p_interview, p_interviewer, p_name) returning id into card_id;

  insert into candidate_actions (organization_id, candidate_id, application_id, position_id, action, to_value, meta, created_by, created_by_name)
    values (p_org, interview.candidate_id, interview.application_id, interview.position_id, 'remark', 'Interviewer added: ' || p_name,
      jsonb_build_object('kind', 'interview_interviewer_added', 'interviewId', p_interview, 'interviewerId', p_interviewer), p_actor, p_actor_name);
  return card_id;
end;
$$;
revoke execute on function public.recruitment_add_interviewer(uuid, uuid, timestamptz, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.recruitment_add_interviewer(uuid, uuid, timestamptz, uuid, text, uuid, text) to service_role;

notify pgrst, 'reload schema';
commit;
