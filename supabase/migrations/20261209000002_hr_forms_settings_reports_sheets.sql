begin;

-- Per-form settings (presentation, quiz, email collection). Older forms read as defaults.
alter table public.hr_forms add column if not exists settings jsonb not null default '{}'::jsonb
    check (jsonb_typeof(settings) = 'object');

-- Saved AI reports on a form's responses. Edits change sections in place; only a regenerate rewrites all of them.
create table public.hr_form_reports (
    id uuid primary key,
    form_id uuid not null references public.hr_forms(id) on delete cascade,
    organization_id uuid not null references public.organizations(id),
    created_by uuid not null references auth.users(id),
    title text not null,
    prompt text not null default '',
    sections jsonb not null check (jsonb_typeof(sections) = 'array'),
    chat jsonb not null default '[]'::jsonb check (jsonb_typeof(chat) = 'array'),
    through integer not null,
    version integer not null default 1,
    updated_at timestamptz not null default now()
);
create index hr_form_reports_form_updated on public.hr_form_reports (form_id, updated_at desc);
alter table public.hr_form_reports enable row level security;
revoke all on public.hr_form_reports from public, anon, authenticated;
grant select, insert, update, delete on public.hr_form_reports to service_role;

-- Google Sheets export uses its own Google connection with the narrow drive.file scope.
do $$ begin
  if to_regclass('public.recruitment_provider_connections') is not null then
    alter table public.recruitment_provider_connections drop constraint if exists recruitment_provider_connections_provider_check;
    alter table public.recruitment_provider_connections add constraint recruitment_provider_connections_provider_check
      check (provider in ('google_calendar','zoho_calendar','zoho_sign','google_drive','google_sheets'));
  end if;
end $$;

-- Preserve the full 20261207000003 job list and add the HR form report writer.
alter table public.task_manager_ai_models drop constraint if exists task_manager_ai_models_job_check;
alter table public.task_manager_ai_models add constraint task_manager_ai_models_job_check check (job in (
    'wa_understand', 'wa_reply', 'wa_tidy', 'voice_transcribe', 'voice_cleanup', 'import_image', 'import_text',
    'superuser_chat', 'learning_loop', 'duplicate_check',
    'candidate_parse', 'candidate_rank', 'candidate_fix', 'candidate_suggest', 'candidate_extract', 'brain_turn',
    'assistant_interpret', 'hr_plan', 'hr_answer', 'wiki_answer', 'document_ocr', 'invoice_text', 'ocr_vision',
    'bill_ocr', 'meter_ocr', 'electricity_explain', 'sop_photo', 'sop_layout',
    'ticket_classify', 'admin_chatbot', 'coaching_feedback', 'mailbox_digest', 'satej_fast', 'satej_smart',
    'council_default', 'call_transcribe', 'call_analyse', 'ticket_rules_draft', 'ticket_photo', 'ticket_category_suggest',
    'candidate_assignment_score', 'candidate_screening_questions', 'candidate_dashboard_brief', 'candidate_mail_triage',
    'candidate_mail_profile', 'candidate_assistant_route', 'candidate_assistant_answer', 'abm_assist', 'hr_form_overview',
    'hr_form_report'
));
notify pgrst, 'reload schema';
commit;
