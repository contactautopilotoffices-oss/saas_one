begin;

drop function if exists public.recruitment_reset_candidate(uuid, uuid, uuid, text);

create or replace function public.recruitment_reset_candidate(p_org uuid, p_candidate uuid, p_actor uuid, p_actor_name text, p_expected_positions uuid[])
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  person candidates%rowtype;
  ids uuid[];
  position_ids uuid[];
  positions jsonb;
  cleared integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('candidate-identity:' || p_org::text, 0));
  select * into person from candidates
  where organization_id = p_org and id = candidate_canonical_id(p_org, p_candidate) for update nowait;
  if not found then raise exception using errcode = 'P4040', message = 'Candidate not found.'; end if;
  if person.removed_at is not null or person.blacklisted_at is not null or person.do_not_contact_at is not null then
    raise exception using errcode = 'P4090', message = 'This candidate has a removal or contact restriction and cannot be reset.';
  end if;

  with recursive identities(id) as (
    select person.id
    union
    select c.id from candidates c join identities i on i.id = c.merged_into where c.organization_id = p_org
  )
  select array_agg(id) into ids from identities;

  if p_expected_positions is not null then
    perform 1 from candidates where organization_id = p_org and id = any(ids) for update nowait;
    perform 1 from candidate_position_members where organization_id = p_org and candidate_id = any(ids) for update nowait;
    perform 1 from recruitment_offers where organization_id = p_org and candidate_id = any(ids) for update nowait;
  end if;
  if exists (
    select 1 from recruitment_offers o
    left join recruitment_onboarding_cases c on c.offer_id = o.id and c.organization_id = o.organization_id
    where o.organization_id = p_org and o.candidate_id = any(ids)
      and (o.status = 'joined' or c.employee_profile_id is not null or c.activated_at is not null)
  ) or exists (
    select 1 from candidate_applications where organization_id = p_org and candidate_id = any(ids)
      and status = 'joined' and deleted_at is null
  ) then
    raise exception using errcode = 'P4090', message = 'This candidate has joined or been activated as an employee and cannot be reset.';
  end if;

  select coalesce(array_agg(p.id order by p.id), '{}'::uuid[]),
    coalesce(jsonb_agg(to_jsonb(p) order by p.title, p.location, p.id), '[]'::jsonb)
  into position_ids, positions
  from (
    select distinct p.id, p.title, p.location from candidate_position_members m
    join candidate_positions p on p.organization_id = m.organization_id and p.id = m.position_id
    where m.organization_id = p_org and m.candidate_id = any(ids) and m.deleted_at is null
  ) p;

  if p_expected_positions is null then return jsonb_build_object('positions', positions); end if;
  if position_ids is distinct from array(select distinct id from unnest(p_expected_positions) as expected(id) order by id) then
    raise exception using errcode = 'P4090', message = 'The candidate’s positions changed. Review the updated list before confirming.';
  end if;

  update meeting_notes set status = 'discarded' where purpose = 'interview' and status in ('scheduled', 'live') and id in (
    select case when a.meta->>'meetingId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then (a.meta->>'meetingId')::uuid end
    from candidate_actions a where a.organization_id = p_org and a.candidate_id = any(ids)
      and a.meta->>'kind' in ('interview', 'interview_recording')
    union
    select a.salary_meeting_id from recruitment_candidate_approvals a
    join candidate_position_members m on m.id = a.member_id and m.organization_id = a.organization_id
    where a.organization_id = p_org and m.candidate_id = any(ids)
  );

  update email_action_tokens set consumed_at = coalesce(consumed_at, now()), payload = '{}', consumed_ip = null
  where organization_id = p_org and (
    (entity_type = 'recruitment_offer' and entity_id in (
      select id from recruitment_offers where organization_id = p_org and candidate_id = any(ids)
    )) or (entity_type = 'recruitment_scorecard' and entity_id in (
      select s.id from recruitment_scorecards s join recruitment_interviews i on i.id = s.interview_id
      where s.organization_id = p_org and i.organization_id = p_org and i.candidate_id = any(ids)
    ))
  );

  update call_analyses set deleted_at = now(), updated_at = now()
  where organization_id = p_org and candidate_id = any(ids) and deleted_at is null;
  delete from recruitment_applications where organization_id = p_org and candidate_id = any(ids);
  delete from recruitment_screenings where organization_id = p_org and candidate_id = any(ids);
  delete from candidate_assessment_invites where organization_id = p_org and candidate_id = any(ids);
  delete from interview_analysis_consents where organization_id = p_org and candidate_id = any(ids);
  delete from recruitment_assignments where organization_id = p_org and candidate_id = any(ids);
  delete from recruitment_application_links where organization_id = p_org and candidate_id = any(ids);
  delete from recruitment_offers where organization_id = p_org and candidate_id = any(ids);
  delete from recruitment_interviews where organization_id = p_org and candidate_id = any(ids);
  delete from candidate_position_members where organization_id = p_org and candidate_id = any(ids);

  update recruitment_mail_messages set candidate_id = null where organization_id = p_org and candidate_id = any(ids);
  delete from recruitment_message_log where organization_id = p_org and candidate_id = any(ids);
  delete from recruitment_outreach_sends where organization_id = p_org and candidate_id = any(ids);
  delete from candidate_outreach where organization_id = p_org and candidate_id = any(ids);
  update candidates set last_contacted_at = null where organization_id = p_org and id = any(ids);
  update candidate_applications set status = 'new', remark = null, legacy_notes = null, updated_by = p_actor, updated_at = now()
  where organization_id = p_org and candidate_id = any(ids) and deleted_at is null
    and (status <> 'new' or remark is not null or legacy_notes is not null);

  perform set_config('candidates.purge', 'on', true);
  delete from candidate_actions where organization_id = p_org and candidate_id = any(ids);
  get diagnostics cleared = row_count;
  perform set_config('candidates.purge', 'off', true);

  insert into recruitment_audit_log (organization_id, user_id, user_name, entity_type, entity_id, action, after_value)
  values (p_org, p_actor, p_actor_name, 'candidate', person.id::text, 'activity_reset', jsonb_build_object('entriesCleared', cleared));
  return jsonb_build_object('cleared', cleared);
exception when lock_not_available then
  raise exception using errcode = 'P4090', message = 'This candidate is being updated. Review their current positions before retrying.';
end;
$$;

revoke all on function public.recruitment_reset_candidate(uuid,uuid,uuid,text,uuid[]) from public, anon, authenticated;
grant execute on function public.recruitment_reset_candidate(uuid,uuid,uuid,text,uuid[]) to service_role;

notify pgrst, 'reload schema';
commit;
