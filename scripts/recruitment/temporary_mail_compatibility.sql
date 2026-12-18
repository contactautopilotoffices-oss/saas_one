-- Temporary bridge only if the old application is serving traffic after live mail cleanup.
-- Keeps the new ingestion logic. Run cleanup again only AFTER all old workers retire.
-- Dropped flags cannot be reconstructed. Incoming content is fetched again on demand.
begin;
set local lock_timeout='5s';
alter table public.recruitment_mail_messages
  add column if not exists body_loaded boolean not null default false,
  add column if not exists folder_kind text check (folder_kind in ('inbox','sent','drafts','spam','trash','archive','other')),
  add column if not exists has_attachments boolean not null default false,
  add column if not exists zoho_read boolean,
  add column if not exists zoho_flagged boolean;
alter table public.candidate_resume_mail_items add column if not exists mailbox text;
-- Avoid fetching a removed candidate's message through the legacy reader.
update public.recruitment_mail_messages set body_loaded=true
where sender='' and subject='' and not body_loaded;
drop view if exists public.recruitment_mail_inbox;
create or replace view public.recruitment_mail_inbox with(security_invoker=true) as
select m.*,t.id as task_id,t.owner_id,t.state as work_state,t.snoozed_until,t.starred,t.unread,
  coalesce(t.priority_override,t.ai_priority,'normal') as priority,t.ai_category,t.ai_waiting,
  case when t.id is null then null else to_jsonb(t)||jsonb_build_object('owner_name',u.full_name,'priority',coalesce(t.priority_override,t.ai_priority)) end as work
from public.recruitment_mail_messages m left join public.recruitment_mail_tasks t
  on t.organization_id=m.organization_id and t.connection_id=m.connection_id and t.thread_key=coalesce(m.thread_id,m.message_id,m.id::text)
left join public.users u on u.id=t.owner_id;
revoke all on public.recruitment_mail_inbox from public,anon,authenticated;
grant select on public.recruitment_mail_inbox to service_role;


notify pgrst,'reload schema';
commit;
