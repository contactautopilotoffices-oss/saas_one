-- Owner 2026-12-16 ("server failed to respond", log-outs): measured in pg_stat_statements since 2026-11-30, these
-- tables were read in full on almost every lookup because no index matched how they are searched.
--   recruitment_mail_tasks : 33,669 full scans of ~18k rows. Looked up by (org, latest_message_id) in email-work.ts /
--                            email-alerts.ts and by (org, connection_id, ai_status) ordered by last_message_at.
--   sop_completions        : 23,156 full scans of ~6.8k rows. The every-minute cron check-sop-reminders reads
--                            template_id = any(...) and created_at >= today.
-- Index only: no data changes. The tables are small, so building takes about a second.
-- Rollback: drop index if exists public.recruitment_mail_tasks_latest_message, public.recruitment_mail_tasks_ai_queue,
--           public.sop_completions_template_created;
begin;

create index if not exists recruitment_mail_tasks_latest_message
  on public.recruitment_mail_tasks (organization_id, latest_message_id);

create index if not exists recruitment_mail_tasks_ai_queue
  on public.recruitment_mail_tasks (organization_id, connection_id, ai_status, last_message_at desc);

create index if not exists sop_completions_template_created
  on public.sop_completions (template_id, created_at);

commit;
