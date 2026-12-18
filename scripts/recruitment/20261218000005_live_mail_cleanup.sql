-- OPTIONAL. After the new application has replaced all old workers and a backup is verified.
-- No messages, drafts, CVs, tasks or historical bodies are deleted.
begin;
set local lock_timeout='5s';
do $$
declare fn regprocedure:=to_regprocedure('public.recruitment_remove_candidate(uuid,uuid,uuid,text,jsonb)'); src text;
begin
  if to_regprocedure('public.recruitment_mail_task(uuid,uuid)') is null then raise exception 'Apply 20261218000004 first'; end if;
  if exists(select from information_schema.columns where table_schema='public' and table_name='candidate_resume_mail_items' and column_name='mailbox') then
    if exists(select from candidate_resume_mail_items i join candidate_resume_mail_connections c on i.connection_id=c.id where i.mailbox is not null and i.mailbox is distinct from c.address) then raise exception 'Resolve mailbox differences before cleanup'; end if;
  end if;
  if fn is not null then
    src:=pg_get_functiondef(fn);
    if position('body_loaded' in src)>0 then
      src:=replace(src,'body_loaded = true','body_html = null, to_list = array[]::text[], cc_list = array[]::text[], bcc_list = array[]::text[]');
      if position('body_loaded' in src)>0 then raise exception 'Review candidate removal before cleanup'; end if;
      execute src;
    end if;
  end if;
end $$;
drop view if exists public.recruitment_mail_inbox;
drop index if exists public.recruitment_mail_messages_folder;
alter table public.recruitment_mail_messages
  drop column if exists zoho_read, drop column if exists zoho_flagged,
  drop column if exists folder_kind, drop column if exists has_attachments, drop column if exists body_loaded;
alter table public.candidate_resume_mail_items drop column if exists mailbox;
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
