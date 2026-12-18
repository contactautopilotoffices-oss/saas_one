-- Recruitment mailbox, stage 2 (owner 2026-12-17): the Email screen becomes HR's full mailbox.
--   * emails keep their To / Cc / Bcc lists, the Zoho folder kind, read / flag state, attachments flag,
--     the formatted body that was sent, and a send-at time for scheduled sending;
--   * a mailbox records whether its Zoho consent allows archive / delete / move (can_manage);
--   * files attached while writing get their own small table and a private storage bucket;
--   * the unused recruitment_mail_tasks.ai_request column is dropped (nothing reads or writes it).
-- Only adds columns, one table and one bucket, and drops that one unused column. No existing data is changed.
-- Run after 20261129000014_recruitment_inbox.sql.

begin;

-- The inbox view selects m.* and to_jsonb(t): it is rebuilt below so it carries the new columns
-- and no longer depends on the dropped one.
drop view if exists public.recruitment_mail_inbox;

alter table public.recruitment_mail_messages
  add column if not exists to_list text[] not null default '{}',
  add column if not exists cc_list text[] not null default '{}',
  add column if not exists bcc_list text[] not null default '{}',
  add column if not exists folder_kind text check (folder_kind in ('inbox','sent','drafts','spam','trash','archive','other')),
  add column if not exists has_attachments boolean not null default false,
  add column if not exists zoho_read boolean,
  add column if not exists zoho_flagged boolean,
  add column if not exists body_html text,
  add column if not exists send_at timestamptz;

alter table public.recruitment_mail_messages drop constraint if exists recruitment_mail_messages_status_check;
alter table public.recruitment_mail_messages add constraint recruitment_mail_messages_status_check
  check (status in ('received','draft','scheduled','sending','sent','failed','unknown'));
alter table public.recruitment_mail_messages drop constraint if exists recruitment_mail_messages_send_at_check;
alter table public.recruitment_mail_messages add constraint recruitment_mail_messages_send_at_check
  check (status <> 'scheduled' or send_at is not null);

create index if not exists recruitment_mail_messages_scheduled on public.recruitment_mail_messages(send_at) where status = 'scheduled';
create index if not exists recruitment_mail_messages_folder on public.recruitment_mail_messages(organization_id, connection_id, folder_kind, received_at desc);

alter table public.candidate_resume_mail_connections add column if not exists can_manage boolean not null default false;

alter table public.recruitment_mail_tasks drop column if exists ai_request;

create or replace view public.recruitment_mail_inbox with(security_invoker=true) as
select m.*,t.id as task_id,t.owner_id,t.state as work_state,t.snoozed_until,t.starred,t.unread,
  coalesce(t.priority_override,t.ai_priority,'normal') as priority,t.ai_category,t.ai_waiting,
  case when t.id is null then null else to_jsonb(t)||jsonb_build_object('owner_name',u.full_name,'priority',coalesce(t.priority_override,t.ai_priority)) end as work
from public.recruitment_mail_messages m left join public.recruitment_mail_tasks t
  on t.organization_id=m.organization_id and t.connection_id=m.connection_id and t.thread_key=coalesce(m.thread_id,m.message_id,m.id::text)
left join public.users u on u.id=t.owner_id;
revoke all on public.recruitment_mail_inbox from public,anon,authenticated;
grant select on public.recruitment_mail_inbox to service_role;

-- Same as before, without the dropped column.
create or replace function public.recruitment_scrub_mail_work() returns trigger language plpgsql set search_path=public as $$ begin
  if new.removed_at is not null then
    update recruitment_mail_tasks set state='done',ai_summary='',ai_reason='',ai_evidence='',ai_status='done',version=version+1
      where organization_id=new.organization_id and latest_message_id in(select id from recruitment_mail_messages where organization_id=new.organization_id and candidate_id=new.id);
    update recruitment_mail_profiles set fields='{}',reviewed_fields='{}',evidence='',state='dismissed'
      where organization_id=new.organization_id and (candidate_id=new.id or message_id in(select id from recruitment_mail_messages where organization_id=new.organization_id and candidate_id=new.id));
  end if;return new;
end $$;

-- Synced mail from every folder. Items may now be outgoing (Sent) and carry the recipient lists and Zoho state;
-- an email that moved folder in Zoho is updated in place rather than stored twice.
create or replace function public.recruitment_ingest_mail(p_org uuid,p_connection uuid,p_items jsonb) returns integer
language plpgsql set search_path=public as $$ declare item jsonb; matches uuid[]; inserted integer; total integer:=0; dir text; who text; begin
  if not exists(select 1 from candidate_resume_mail_connections where organization_id=p_org and id=p_connection and active) then raise exception 'Mailbox is unavailable'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)>100 then raise exception 'Invalid mail batch'; end if;
  for item in select * from jsonb_array_elements(p_items) loop
    dir:=case when item->>'direction'='outgoing' then 'outgoing' else 'incoming' end;
    who:=case when dir='incoming' then item->>'sender' else split_part(item->>'recipient',',',1) end;
    select array_agg(id) into matches from candidate_identity_matches(p_org,jsonb_build_object('email',trim(who))) id;
    insert into recruitment_mail_messages(organization_id,connection_id,candidate_id,message_id,thread_id,folder_id,direction,status,sender,recipient,subject,body,received_at,
        to_list,cc_list,folder_kind,has_attachments,zoho_read,zoho_flagged)
      values(p_org,p_connection,case when cardinality(matches)=1 then matches[1] end,item->>'message_id',nullif(item->>'thread_id',''),item->>'folder_id',dir,
        case when dir='incoming' then 'received' else 'sent' end,item->>'sender',item->>'recipient',item->>'subject',item->>'body',(item->>'received_at')::timestamptz,
        coalesce(array(select jsonb_array_elements_text(item->'to_list')),'{}'),coalesce(array(select jsonb_array_elements_text(item->'cc_list')),'{}'),
        nullif(item->>'folder_kind',''),coalesce((item->>'has_attachments')::boolean,false),(item->>'zoho_read')::boolean,(item->>'zoho_flagged')::boolean)
      on conflict(connection_id,message_id) do nothing;
    get diagnostics inserted=row_count;total:=total+inserted;
    if inserted=0 then
      update recruitment_mail_messages set folder_id=item->>'folder_id',thread_id=coalesce(thread_id,nullif(item->>'thread_id','')),
          folder_kind=coalesce(nullif(item->>'folder_kind',''),folder_kind),
          zoho_read=coalesce((item->>'zoho_read')::boolean,zoho_read),zoho_flagged=coalesce((item->>'zoho_flagged')::boolean,zoho_flagged),
          has_attachments=has_attachments or coalesce((item->>'has_attachments')::boolean,false)
        where organization_id=p_org and connection_id=p_connection and message_id=item->>'message_id'
          and (folder_id is distinct from item->>'folder_id' or (thread_id is null and nullif(item->>'thread_id','') is not null)
            or folder_kind is distinct from coalesce(nullif(item->>'folder_kind',''),folder_kind)
            or zoho_read is distinct from coalesce((item->>'zoho_read')::boolean,zoho_read)
            or zoho_flagged is distinct from coalesce((item->>'zoho_flagged')::boolean,zoho_flagged));
    end if;
  end loop;
  return total;
end $$;
revoke all on function public.recruitment_ingest_mail(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_ingest_mail(uuid,uuid,jsonb) to service_role;

-- Files attached while writing. Keyed by the draft's id, which the browser makes before the draft is first saved.
create table if not exists public.recruitment_mail_files (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  connection_id uuid not null references public.candidate_resume_mail_connections(id),
  draft_id uuid not null,
  file_name text not null check (length(file_name) between 1 and 255),
  file_size integer not null check (file_size between 0 and 26214400),
  content_type text not null default 'application/octet-stream',
  storage_path text not null unique,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index if not exists recruitment_mail_files_draft on public.recruitment_mail_files(organization_id, draft_id);
alter table public.recruitment_mail_files enable row level security;
revoke all on public.recruitment_mail_files from public,anon,authenticated;
grant select,insert,delete on public.recruitment_mail_files to service_role;

-- Private: only the server (service role) reads or writes it.
insert into storage.buckets (id, name, public, file_size_limit)
values ('recruitment-mail', 'recruitment-mail', false, 26214400)
on conflict (id) do nothing;

commit;
