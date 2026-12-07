-- Read-only. Run the whole script in the Supabase SQL Editor.
-- completed=true: checked database changes are present; pending=true: at least one check failed.
-- Checks current schema, not migration history, backfilled data, API credentials or deployments.
-- The old privacy migration stays completed after consent review is removed: its retained columns/history still exist.
-- The temporary 20261203000002 testing rules are superseded by the live stage gate check below.
with
columns_present as (
  select coalesce(array_agg(table_name || '.' || column_name), '{}'::text[]) as keys
  from information_schema.columns where table_schema = 'public'
),
objects_present as (
  select coalesce(array_agg(c.relname::text), '{}'::text[]) as keys
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
),
functions_present as (
  select p.proname::text as name, p.prosrc as body
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f'
),
function_names as (
  select coalesce(array_agg(name), '{}'::text[]) as keys from functions_present
),
triggers_present as (
  select coalesce(array_agg(c.relname || '.' || t.tgname), '{}'::text[]) as keys
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and not t.tgisinternal and t.tgenabled in ('O', 'A')
),
unique_indexes_present as (
  select coalesce(array_agg(c.relname::text), '{}'::text[]) as keys
  from pg_index i join pg_class c on c.oid = i.indexrelid
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and i.indisunique and i.indisvalid and i.indisready
),
checks as (
  select test.script, coalesce(test.ok, false) as completed
  from columns_present c cross join objects_present o cross join function_names f
  cross join triggers_present t cross join unique_indexes_present u
  cross join lateral (values
    ('20261128000001_hiring_request_details.sql',
      c.keys @> array['recruitment_requisitions.requested_in_plan', 'recruitment_requisitions.max_experience_years',
        'recruitment_requisitions.jd_file_name', 'recruitment_requisitions.jd_text', 'recruitment_requisitions.jd_pdf_base64']),
    ('20261128000002_recruitment_documents_and_offer_letter.sql',
      c.keys @> array['recruitment_offers.letter_file_name', 'recruitment_offers.letter_pdf_base64',
        'recruitment_offers.letter_release_started_at', 'recruitment_offers.approval_submitted_by']
      and exists (select 1 from pg_constraint where conrelid = to_regclass('public.recruitment_offers') and conname = 'recruitment_offers_letter_pdf_check')),
    ('20261128000003_recruitment_candidate_removal.sql',
      c.keys @> array['candidates.removal_completed_at'] and f.keys @> array['recruitment_remove_candidate']
      and exists (select 1 from pg_constraint where conrelid = to_regclass('public.candidates') and conname = 'candidate_removal_blocks_contact')),
    ('20261128000004_recruitment_followups.sql',
      o.keys @> array['recruitment_followup_notices', 'recruitment_followup_candidates']),
    ('20261128000005_recruitment_sourcing_reports.sql',
      o.keys @> array['recruitment_job_postings', 'recruitment_monthly_reports', 'recruitment_report_entries']
      and c.keys @> array['candidate_positions.database_searched_at', 'candidate_positions.database_searched_by',
        'candidate_positions.database_match_count', 'candidate_positions.sourcing_completed_at', 'candidate_positions.sourcing_completed_by',
        'recruitment_application_links.posting_source', 'candidate_position_members.entry_source', 'candidate_position_members.from_existing_database']
      and t.keys @> array['candidate_position_members.recruitment_capture_pipeline_source']),
    ('20261128000006_recruitment_privacy.sql',
      c.keys @> array['candidates.consent_status', 'candidates.consent_evidence', 'candidates.do_not_contact_at']
      and o.keys @> array['recruitment_retention_policies', 'recruitment_retention_runs', 'recruitment_retention_reviews']
      and t.keys @> array['candidates.recruitment_candidate_privacy']),
    ('20261129000001_recruitment_page_one_guards.sql',
      (select count(*) = 11 from unnest(array['candidates', 'candidate_applications', 'candidate_sheets', 'candidate_positions',
        'candidate_position_members', 'recruitment_requisitions', 'recruitment_offers', 'recruitment_interviews',
        'recruitment_scorecards', 'recruitment_documents', 'recruitment_handovers']) as target(name)
        where name || '.updated_by' = any(c.keys) and name || '.recruitment_record_change' = any(t.keys))
      and t.keys @> array['candidate_positions.recruitment_reset_database_search']
      and (select count(distinct name) = 3 from functions_present where name in ('candidate_purge_records', 'candidate_purge_sheet', 'candidate_purge_org')
        and body like '%must be retained%')),
    ('20261129000002_recruitment_configurable_sources.sql',
      c.keys @> array['recruitment_job_postings.channel_label']
      and (select count(*) = 3 from pg_constraint where (conrelid, conname::text) in (
        (to_regclass('public.candidate_sheets'), 'candidate_sheets_source_kind_check'),
        (to_regclass('public.candidate_resume_files'), 'candidate_resume_files_source_kind_check'),
        (to_regclass('public.recruitment_job_postings'), 'recruitment_job_postings_channel_check'))
        and pg_get_constraintdef(oid) like '%{0,39}%')),
    ('20261129000003_recruitment_approval_gates.sql',
      c.keys @> array['candidate_positions.requisition_id'] and u.keys @> array['candidate_positions_requisition_once']
      and f.keys @> array['recruitment_check_headcount', 'recruitment_guard_headcount_approval', 'recruitment_require_approved_position']
      and t.keys @> array['recruitment_requisitions.recruitment_guard_headcount_approval', 'candidate_positions.recruitment_require_approved_position']),
    ('20261129000004_recruitment_interview_selection.sql',
      c.keys @> array['candidate_positions.interview_rounds'] and f.keys @> array['recruitment_require_interviews']
      and exists (select 1 from functions_present where name = 'require_offer_interviews' and body like '%hiring_manager_review%' and body like '%proposedCtc%')),
    ('20261129000005_recruitment_joining.sql',
      c.keys @> array['recruitment_offers.approval_started_at', 'recruitment_offers.last_response_at', 'recruitment_offers.unanswered_since', 'recruitment_requisitions.fulfilment_status']
      and o.keys @> array['recruitment_onboarding_cases']
      and f.keys @> array['recruitment_open_onboarding', 'recruitment_sync_joining']
      and t.keys @> array['recruitment_offers.recruitment_sync_joining']),
    ('20261129000006_recruitment_candidate_search.sql',
      c.keys @> array['candidates.alternate_phone', 'candidates.state', 'candidates.willing_to_relocate', 'candidates.certifications',
        'candidates.date_of_birth', 'candidates.last_working_day', 'candidates.current_ctc', 'candidates.expected_ctc', 'candidate_applications.legacy_notes',
        'candidate_records.alternate_phone', 'candidate_records.incomplete', 'candidate_filter_records.alternate_phone', 'candidate_filter_records.incomplete']
      and o.keys @> array['candidate_import_reviews'] and t.keys @> array['candidates.recruitment_scrub_extended_profile']),
    ('20261129000007_recruitment_workflow_completion.sql',
      u.keys @> array['candidates_unique_email', 'candidates_unique_phone']
      and c.keys @> array['recruitment_audit_log.ip', 'candidate_resume_files.extraction_confirmed_at',
        'candidate_records.updated_by_name', 'candidate_filter_records.updated_by_name']),
    ('20261129000008_recruitment_reporting_integrations.sql',
      c.keys @> array['recruitment_message_log.source_ref', 'recruitment_message_log.template_id', 'recruitment_message_log.content', 'recruitment_message_log.sent_by']
      and o.keys @> array['recruitment_audit_values', 'recruitment_employee_master', 'recruitment_integration_health', 'recruitment_integration_config']
      and t.keys @> array['recruitment_audit_values.protect_audit_values', 'candidates.erase_audit_values']
      and exists (select 1 from functions_present where name = 'recruitment_record_change' and body like '%recruitment_audit_values%')),
    ('20261129000009_recruitment_final_phase_one.sql',
      f.keys @> array['recruitment_offer_declined'] and t.keys @> array['recruitment_offers.recruitment_offer_declined']
      and exists (select 1 from functions_present where name = 'recruitment_offer_declined' and body like '%candidate_applications%' and body like '%backout%')),
    ('20261129000010_recruitment_provider_connections.sql',
      c.keys @> array['organization_settings.recruitment_sender_mailbox_id']
      and o.keys @> array['recruitment_provider_connections', 'recruitment_provider_oauth', 'recruitment_provider_links']
      and (select count(*) = 3 from pg_class r join pg_namespace n on n.oid = r.relnamespace where n.nspname = 'public'
        and r.relname in ('recruitment_provider_connections', 'recruitment_provider_oauth', 'recruitment_provider_links') and r.relrowsecurity)),
    ('20261129000011_remove_candidate_consent_review.sql',
      c.keys @> array['candidate_resume_files.extraction_confirmed_at', 'candidates.do_not_contact_at']
      and (select count(*) = 2 and bool_and(definition !~* '\mconsent_status\M' and definition ~* '\mdo_not_contact_at\M')
        from pg_views where schemaname = 'public' and viewname in ('candidate_filter_records', 'recruitment_followup_candidates'))
      and exists (select 1 from pg_views where schemaname = 'public' and viewname = 'candidate_filter_records' and definition ~* '\mremoved_at\M')
      and not (f.keys && array['recruitment_review_privacy', 'recruitment_run_retention', 'recruitment_set_retention'])),
    ('20261129000012_candidate_identity.sql',
      c.keys @> array['candidates.merged_into', 'candidates.identity_locked_fields', 'candidate_applications.identity_review_id']
      and o.keys @> array['candidate_contact_keys', 'candidate_identity_sources', 'candidate_identity_reviews']
      and f.keys @> array['candidate_resolve_identity', 'candidate_resolve_profiles', 'candidate_merge_identity', 'candidate_apply_identity_review', 'candidate_finalize_identity_indexes']
      and t.keys @> array['candidates.candidate_guard_identity']
      and (select count(*) = 3 and bool_and(r.relrowsecurity) from pg_class r join pg_namespace n on n.oid=r.relnamespace
        where n.nspname='public' and r.relname in ('candidate_contact_keys','candidate_identity_sources','candidate_identity_reviews'))
      and exists(select 1 from pg_views where schemaname='public' and viewname='candidate_records' and definition like '%identity_candidate%')),
    ('20261129000013_recruitment_dashboard_brief.sql',
      exists(select 1 from pg_constraint where conrelid=to_regclass('public.task_manager_ai_models') and conname='task_manager_ai_models_job_check' and pg_get_constraintdef(oid) like '%candidate_dashboard_brief%')),
    ('20261129000014_recruitment_inbox.sql',
      c.keys @> array['candidate_resume_mail_connections.email_auto_sync','candidate_resume_files.mail_review_required']
      and o.keys @> array['recruitment_mail_tasks','recruitment_mail_profiles','recruitment_mail_inbox']
      and f.keys @> array['recruitment_ingest_mail','recruitment_publish_mail_profile']
      and t.keys @> array['recruitment_mail_messages.recruitment_track_mail']),
    ('20261129000015_recruitment_inbox_models.sql',
      exists(select 1 from pg_constraint where conrelid=to_regclass('public.task_manager_ai_models') and conname='task_manager_ai_models_job_check' and pg_get_constraintdef(oid) like '%candidate_mail_triage%' and pg_get_constraintdef(oid) like '%candidate_mail_profile%')),
    ('20261129000016_candidate_enrichment.sql',
      c.keys @> array['candidates.profile_data','candidates.current_inhand','candidate_resume_files.source_candidate_id']
      and o.keys @> array['candidate_profile_values','candidate_source_resumes','candidate_ingestion_cleanups']
      and f.keys @> array['candidate_enrich','candidate_enrich_rows','candidate_review_profile_value']
      and t.keys @> array['candidate_applications.candidate_enrich_application']
      and (select count(*)=3 and bool_and(r.relrowsecurity) from pg_class r join pg_namespace n on n.oid=r.relnamespace where n.nspname='public' and r.relname in ('candidate_profile_values','candidate_source_resumes','candidate_ingestion_cleanups'))
      and exists(select 1 from pg_constraint where conrelid=to_regclass('public.recruitment_provider_connections') and conname='recruitment_provider_connections_provider_check' and pg_get_constraintdef(oid) like '%google_drive%')
      and exists(select 1 from pg_views where schemaname='public' and viewname='candidate_filter_records' and definition like '%enrichment_candidate%')),
    ('20261201000001_recruitment_application_responses.sql',
      c.keys @> array['recruitment_applications.response_key', 'recruitment_applications.question_labels']
      and f.keys @> array['recruitment_save_application']),
    ('20261201000002_recruitment_candidate_approval.sql',
      o.keys @> array['recruitment_candidate_approvals'] and c.keys @> array['recruitment_offers.candidate_approval_id']
      and f.keys @> array['recruitment_candidate_step']
      and t.keys @> array['candidate_position_members.recruitment_guard_candidate_stage', 'recruitment_offers.recruitment_guard_loi_release']),
    ('20261201000003_recruitment_offer_letter_stage.sql',
      c.keys @> array['recruitment_offers.final_offer_file_name', 'recruitment_offers.final_offer_pdf_base64']
      and t.keys @> array['recruitment_offers.recruitment_advance_after_loi', 'recruitment_offers.recruitment_guard_final_offer_pdf']),
    ('20261201000004_recruitment_requisition_jd_skills.sql',
      c.keys @> array['recruitment_requisitions.good_to_have_skills']),
    ('20261201000005_recruitment_offer_letter_email.sql',
      c.keys @> array['recruitment_offers.final_offer_email_state', 'recruitment_offers.final_offer_emailed_at']
      and f.keys @> array['recruitment_claim_final_offer_email']),
    ('20261201000006_recruitment_application_resumes.sql',
      f.keys @> array['recruitment_save_application_with_resume']),
    ('20261201000007_recruitment_salary_meetings.sql',
      c.keys @> array['recruitment_candidate_approvals.salary_meeting_id', 'recruitment_candidate_approvals.salary_meeting_at']
      and f.keys @> array['recruitment_share_salary_meeting']),
    ('20261202000001_recruitment_approval_test_reviews.sql',
      o.keys @> array['recruitment_approval_test_reviews']
      and exists (select 1 from functions_present where name = 'recruitment_candidate_step' and body like '%review_test%')),
    ('20261203000001_recruitment_salary_drafts.sql',
      f.keys @> array['recruitment_salary_draft_step']
      and exists (select 1 from functions_present where name = 'recruitment_guard_loi_release' and body like '%_salaryDraft%')),
    ('20261203000003_recruitment_restore_live_stage_gates.sql',
      exists (select 1 from functions_present where name = 'recruitment_candidate_step' and body like '%review_test%'
        and regexp_replace(lower(body), '[[:space:]]+', '', 'g') like '%packet.salary_response=''agreed''thentarget:=''salary_pending''%')
      and exists (select 1 from functions_present where name = 'recruitment_guard_candidate_stage' and body like '%must accept the LOI%')
      and exists (select 1 from functions_present where name = 'recruitment_guard_loi_release'
        and regexp_replace(lower(body), '[[:space:]]+', '', 'g') like '%packet.salary_responseisdistinctfrom''agreed''%')),
    ('20261204000001_recruitment_hr_onboarding.sql',
      c.keys @> array['recruitment_onboarding_cases.manual_hire', 'recruitment_onboarding_cases.checklist', 'recruitment_onboarding_cases.employee_profile_id']
      and o.keys @> array['recruitment_onboarding_queue'] and f.keys @> array['recruitment_write_onboarding']),
    ('20261204000002_hr_exit_management.sql',
      o.keys @> array['hr_exit_settings', 'hr_exit_cases', 'hr_exit_tasks'] and f.keys @> array['hr_exit_write', 'hr_exit_run_due']),
    ('20261204000003_recruitment_removal_enrichment.sql',
      t.keys @> array['candidates.candidate_scrub_enrichment']
      and exists (select 1 from functions_present where name = 'candidate_scrub_enrichment'
        and regexp_replace(lower(body), '[[:space:]]+', '', 'g') like '%setlegacy_notes=null%')),
    ('20261204000004_recruitment_removal_pending_documents.sql',
      exists (select 1 from functions_present where name = 'recruitment_remove_candidate'
        and regexp_replace(lower(body), '[[:space:]]+', '', 'g') ~ 'file_path(<>|!=)''pending''')),
    ('20261204000005_recruitment_onboarding_removal.sql',
      c.keys @> array['recruitment_offers.onboarding_removed_at', 'recruitment_onboarding_cases.onboarding_removed_at']
      and f.keys @> array['recruitment_remove_onboarding']),
    ('20261204000006_recruitment_candidate_reset.sql',
      to_regprocedure('public.recruitment_reset_candidate(uuid,uuid,uuid,text,uuid[])') is not null),
    ('20261204000007_recruitment_archive_erasure.sql',
      to_regprocedure('public.recruitment_begin_archived_erasure(uuid,uuid,uuid,text)') is not null
      and t.keys @> array['candidates.recruitment_release_manual_identity', 'candidate_applications.recruitment_guard_candidate_restore']
      and (select count(*) = 2 from pg_views where schemaname = 'public'
        and viewname in ('candidate_records', 'candidate_filter_records') and definition like '%removal_completed_at%'))
  ) as test(script, ok)
)
select script, completed, not completed as pending
from checks
order by script;
