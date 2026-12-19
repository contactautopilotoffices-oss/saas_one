-- Read only. Save results before deployment and compare after testing.
-- Counts can rise as new mail arrives. No message contents or credentials are returned.
select to_regprocedure('public.recruitment_mail_task(uuid,uuid)') is not null as live_mail_ready,
  to_regprocedure('public.candidate_cv_claim(uuid)') is not null
    and to_regprocedure('public.candidate_cv_decide(uuid,uuid,uuid,uuid[],text,text,text)') is not null
    and to_regprocedure('public.candidate_cv_checkpoint(uuid,uuid,jsonb)') is not null
    and to_regprocedure('public.candidate_cv_review(uuid,uuid,uuid,text,int,boolean)') is not null as cv_review_ready,
  count(distinct table_name) as mail_tables, count(*) as mail_columns,
  count(*) filter (where (table_name='recruitment_mail_messages'
      and column_name in ('zoho_read','zoho_flagged','folder_kind','has_attachments','body_loaded'))
    or (table_name='candidate_resume_mail_items' and column_name='mailbox')) as columns_pending_cleanup,
  (select count(*) from public.recruitment_mail_messages where status='sent' and folder_id is null) as sent_without_folder,
  (select count(*) from public.recruitment_mail_messages where status in ('draft','scheduled','sending','unknown','failed')) as unsent_or_unconfirmed,
  (select count(*) from public.recruitment_mail_messages where candidate_id is not null) as candidate_links,
  (select count(*) from public.recruitment_mail_profiles) as extracted_profiles,
  (select count(*) from public.candidate_resume_mail_items where file_id is not null) as cv_links,
  (select count(*) from public.recruitment_mail_tasks) as mail_tasks,
  (select count(*) from public.recruitment_requisitions where source_mail_id is not null) as linked_requests
from information_schema.columns
where table_schema='public' and table_name in (
  'candidate_cv_jobs','candidate_resume_mail_connections','candidate_resume_mail_items','candidate_resume_mail_oauth',
  'recruitment_mail_files','recruitment_mail_messages','recruitment_mail_profiles','recruitment_mail_tasks'
);
