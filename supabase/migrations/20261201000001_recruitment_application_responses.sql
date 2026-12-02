begin;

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

notify pgrst, 'reload schema';
commit;
