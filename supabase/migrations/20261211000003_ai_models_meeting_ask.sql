begin;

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
    'hr_form_report',
    'meeting_extract', 'meeting_ask'
));
notify pgrst, 'reload schema';
commit;
