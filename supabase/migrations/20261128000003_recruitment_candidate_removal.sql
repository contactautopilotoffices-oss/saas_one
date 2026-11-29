begin;

alter table public.candidates add column if not exists removal_completed_at timestamptz;
alter table public.candidates drop constraint if exists candidate_removal_blocks_contact;
alter table public.candidates add constraint candidate_removal_blocks_contact
  check (removed_at is null or blacklisted_at is not null) not valid;

-- Return the file manifest before removal. Finalize only after Storage confirms
-- deletion and the manifest still matches. The first call closes public access.
create or replace function public.recruitment_remove_candidate(
  p_org uuid, p_candidate uuid, p_actor uuid, p_actor_name text, p_deleted_files jsonb default null
) returns jsonb
language plpgsql
set search_path = public
as $$
declare
  person public.candidates%rowtype;
  files jsonb;
  records integer;
begin
  select * into person from public.candidates where organization_id = p_org and id = p_candidate for update;
  if not found then return null; end if;
  if person.removal_completed_at is not null then return jsonb_build_object('complete', true); end if;

  select coalesce(jsonb_agg(to_jsonb(f) order by f.bucket, f.path), '[]'::jsonb) into files
  from (
    select 'candidate-resumes' as bucket, storage_path as path from candidate_resume_files where organization_id = p_org and candidate_id = p_candidate
    union select 'candidate-resumes', resume_path from recruitment_applications where organization_id = p_org and candidate_id = p_candidate
    union select 'candidate-resumes', file_path from recruitment_assignments where organization_id = p_org and candidate_id = p_candidate
    union select 'candidate-resumes', file_path from recruitment_documents where organization_id = p_org and candidate_id = p_candidate
    union select 'candidate-calls', storage_path from call_analyses where organization_id = p_org and candidate_id = p_candidate
  ) f where f.path is not null;

  if p_deleted_files is null then
    update candidates set removed_at = coalesce(removed_at, now()), blacklisted_at = coalesce(blacklisted_at, now()),
      blacklisted_by = p_actor, blacklist_reason = 'asked_not_to_contact', blacklist_remark = null
    where id = p_candidate and organization_id = p_org;
    update recruitment_application_links set disabled_at = now()
      where organization_id = p_org and candidate_id = p_candidate and disabled_at is null;
    update recruitment_interviews set public_token = null, join_path = null,
      status = case when status = 'scheduled' then 'cancelled' else status end
      where organization_id = p_org and candidate_id = p_candidate;
    update recruitment_offers set public_token = null, current_level = null, current_approver_id = null,
      status = case when status in ('pending', 'approved', 'released') then 'withdrawn' else status end
      where organization_id = p_org and candidate_id = p_candidate;
    update email_action_tokens set consumed_at = coalesce(consumed_at, now()), payload = '{}', consumed_ip = null
      where organization_id = p_org and (
        (entity_type = 'recruitment_offer' and entity_id in (select id from recruitment_offers where organization_id = p_org and candidate_id = p_candidate))
        or (entity_type = 'recruitment_scorecard' and entity_id in (
          select c.id from recruitment_scorecards c join recruitment_interviews i on i.id = c.interview_id
          where c.organization_id = p_org and i.organization_id = p_org and i.candidate_id = p_candidate)));
    return jsonb_build_object('files', files);
  end if;

  if person.removed_at is null or files <> p_deleted_files then
    raise exception using errcode = 'P4210', message = 'Candidate files changed during removal. Retry to finish.';
  end if;

  update candidate_sheet_rows set raw = '{}', issues = '{}'
    where application_id in (select id from candidate_applications where organization_id = p_org and candidate_id = p_candidate);
  delete from candidate_tracker_rows r using candidate_tracker_connections c
    where r.connection_id = c.id and c.organization_id = p_org
      and split_part(r.row_key, '|', 1) in (person.email_key, person.phone_key);
  update candidate_resume_mail_items set sender = '', subject = '', file_name = '', status = 'skipped', last_error = null
    where organization_id = p_org and file_id in (select id from candidate_resume_files where organization_id = p_org and candidate_id = p_candidate);
  delete from candidate_resume_files where organization_id = p_org and candidate_id = p_candidate;
  delete from call_analyses where organization_id = p_org and candidate_id = p_candidate;
  delete from recruitment_applications where organization_id = p_org and candidate_id = p_candidate;
  delete from recruitment_screenings where organization_id = p_org and candidate_id = p_candidate;
  delete from candidate_assessment_invites where organization_id = p_org and candidate_id = p_candidate;
  delete from interview_analysis_consents where organization_id = p_org and candidate_id = p_candidate;
  delete from recruitment_assignments where organization_id = p_org and candidate_id = p_candidate;
  delete from recruitment_documents where organization_id = p_org and candidate_id = p_candidate;
  delete from recruitment_offers where organization_id = p_org and candidate_id = p_candidate;
  delete from recruitment_interviews where organization_id = p_org and candidate_id = p_candidate;
  update recruitment_mail_messages set candidate_id = null, sender = '', recipient = '', subject = '', body = '', body_loaded = true, last_error = null
    where organization_id = p_org and candidate_id = p_candidate;
  delete from recruitment_message_log where organization_id = p_org and candidate_id = p_candidate;
  update recruitment_outreach_sends set recipient = null, skip_reason = null, error = null, provider_ref = null,
    status = case when status in ('queued', 'sending') then 'skipped' else status end
    where organization_id = p_org and candidate_id = p_candidate;
  delete from candidate_outreach where organization_id = p_org and candidate_id = p_candidate;
  delete from candidate_position_members where organization_id = p_org and candidate_id = p_candidate;
  perform set_config('candidates.purge', 'on', true);
  delete from candidate_actions where organization_id = p_org and candidate_id = p_candidate;
  perform set_config('candidates.purge', '', true);
  update candidate_applications set role = null, candidate_source = null, relevant_exp_months = null, notice_period_days = null,
    current_inhand = null, expected_inhand = null, serving_notice = null, remark = null, search_text = '', embedding = null, embedding_model = null,
    deleted_at = coalesce(deleted_at, now()), updated_at = now()
    where organization_id = p_org and candidate_id = p_candidate;
  get diagnostics records = row_count;
  update candidates set full_name = 'Removed on request', email = null, email_key = null, phone = null, phone_key = null,
    current_organization = null, current_designation = null, location = null, total_exp_months = null, industry = null,
    preferred_locations = '{}', ug_qualification = null, pg_qualification = null, ppg_qualification = null, institute = null,
    education_type = null, degree_year = null, career_break = null, defence_background = null, skills = '{}', past_companies = '[]',
    inferred_fields = '{}', resume_summary = null, resume_text = null, consent_at = null, consent_basis = null,
    last_contacted_at = null, removal_completed_at = now(), updated_at = now()
    where organization_id = p_org and id = p_candidate;
  insert into recruitment_audit_log (organization_id, user_id, user_name, entity_type, entity_id, action, after_value)
    values (p_org, p_actor, p_actor_name, 'candidate', p_candidate::text, 'removal', jsonb_build_object('records', records));
  return jsonb_build_object('complete', true, 'records', records);
end;
$$;

revoke execute on function public.recruitment_remove_candidate(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.recruitment_remove_candidate(uuid, uuid, uuid, text, jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
