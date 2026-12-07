begin;
alter table public.candidate_resume_mail_connections add column if not exists email_auto_sync boolean not null default true;
alter table public.candidate_resume_mail_connections add column if not exists email_last_synced_at timestamptz;
alter table public.candidate_resume_mail_connections add column if not exists email_last_error text;
alter table public.candidate_resume_files add column if not exists mail_review_required boolean not null default false;

create table if not exists public.recruitment_mail_tasks(
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
  connection_id uuid not null references public.candidate_resume_mail_connections(id), thread_key text not null,
  latest_message_id uuid not null references public.recruitment_mail_messages(id), last_message_at timestamptz not null,
  owner_id uuid references auth.users(id) on delete set null, owner_locked boolean not null default false,
  state text not null default 'open' check(state in ('open','waiting','done','snoozed')), snoozed_until timestamptz,
  starred boolean not null default false, unread boolean not null default true,
  priority_override text check(priority_override in ('urgent','important','normal','low')),
  ai_priority text not null default 'normal' check(ai_priority in ('urgent','important','normal','low')),
  ai_category text not null default 'other', ai_summary text not null default '', ai_reason text not null default '',
  ai_evidence text not null default '', ai_waiting text not null default 'unknown' check(ai_waiting in ('hr','candidate','none','unknown')),
  ai_due_at timestamptz, ai_request jsonb not null default '{}', ai_model text,
  ai_status text not null default 'pending' check(ai_status in ('pending','working','done','failed')),
  ai_started_at timestamptz, ai_error text, version integer not null default 1,
  updated_at timestamptz not null default now(), unique(organization_id,connection_id,thread_key)
);
create index if not exists recruitment_mail_tasks_work on public.recruitment_mail_tasks(organization_id,owner_id,state,last_message_at desc);
create table if not exists public.recruitment_mail_profiles(
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
  message_id uuid not null references public.recruitment_mail_messages(id),
  file_id uuid references public.candidate_resume_files(id) on delete set null, source_key text not null,
  fields jsonb not null, evidence text not null default '', model text, source_hash text not null,
  state text not null default 'review' check(state in ('review','published','dismissed')), version integer not null default 1,
  candidate_id uuid references public.candidates(id), application_id uuid references public.candidate_applications(id),
  reviewed_fields jsonb, reviewed_by uuid references auth.users(id), reviewed_at timestamptz,
  created_at timestamptz not null default now(), unique(organization_id,message_id,source_key)
);
create index if not exists recruitment_mail_profiles_pending on public.recruitment_mail_profiles(organization_id,state,message_id);
alter table public.recruitment_mail_tasks enable row level security;
alter table public.recruitment_mail_profiles enable row level security;
revoke all on public.recruitment_mail_tasks,public.recruitment_mail_profiles from public,anon,authenticated;
grant select,insert,update,delete on public.recruitment_mail_tasks,public.recruitment_mail_profiles to service_role;

create or replace function public.recruitment_track_mail() returns trigger language plpgsql set search_path=public as $$
declare key text; old_key text; begin
  if new.status not in ('received','sent') then return new; end if;
  key:=coalesce(new.thread_id,new.message_id,new.id::text);
  if tg_op='UPDATE' then
    old_key:=coalesce(old.thread_id,old.message_id,old.id::text);
    if old_key<>key then
      if not exists(select 1 from recruitment_mail_tasks where organization_id=new.organization_id and connection_id=new.connection_id and thread_key=key) then
        update recruitment_mail_tasks set thread_key=key where organization_id=new.organization_id and connection_id=new.connection_id and thread_key=old_key;
      else
        update recruitment_mail_tasks set state='done',ai_summary='',ai_reason='',ai_evidence='' where organization_id=new.organization_id and connection_id=new.connection_id and thread_key=old_key;
      end if;
    end if;
  end if;
  insert into recruitment_mail_tasks(organization_id,connection_id,thread_key,latest_message_id,last_message_at,state,unread)
    values(new.organization_id,new.connection_id,key,new.id,new.received_at,case when new.direction='incoming' then 'open' else 'waiting' end,new.direction='incoming')
  on conflict(organization_id,connection_id,thread_key) do update set
    latest_message_id=excluded.latest_message_id,last_message_at=excluded.last_message_at,
    ai_summary=case when recruitment_mail_tasks.latest_message_id<>excluded.latest_message_id then '' else recruitment_mail_tasks.ai_summary end,
    ai_reason=case when recruitment_mail_tasks.latest_message_id<>excluded.latest_message_id then '' else recruitment_mail_tasks.ai_reason end,
    ai_evidence=case when recruitment_mail_tasks.latest_message_id<>excluded.latest_message_id then '' else recruitment_mail_tasks.ai_evidence end,
    ai_priority=case when recruitment_mail_tasks.latest_message_id<>excluded.latest_message_id then 'normal' else recruitment_mail_tasks.ai_priority end,
    ai_waiting=case when recruitment_mail_tasks.latest_message_id<>excluded.latest_message_id then 'unknown' else recruitment_mail_tasks.ai_waiting end,
    ai_due_at=case when recruitment_mail_tasks.latest_message_id<>excluded.latest_message_id then null else recruitment_mail_tasks.ai_due_at end,
    state=case when recruitment_mail_tasks.latest_message_id<>excluded.latest_message_id then excluded.state else recruitment_mail_tasks.state end,
    snoozed_until=case when recruitment_mail_tasks.latest_message_id<>excluded.latest_message_id then null else recruitment_mail_tasks.snoozed_until end,
    unread=case when recruitment_mail_tasks.latest_message_id<>excluded.latest_message_id then excluded.unread else recruitment_mail_tasks.unread end,
    ai_status='pending',ai_error=null,version=recruitment_mail_tasks.version+1,updated_at=now()
  where excluded.last_message_at>=recruitment_mail_tasks.last_message_at;
  return new;
end $$;
drop trigger if exists recruitment_track_mail on public.recruitment_mail_messages;
create trigger recruitment_track_mail after insert or update of status,body_loaded,thread_id on public.recruitment_mail_messages for each row execute function public.recruitment_track_mail();

insert into public.recruitment_mail_tasks(organization_id,connection_id,thread_key,latest_message_id,last_message_at,state,unread)
select distinct on (organization_id,connection_id,coalesce(thread_id,message_id,id::text)) organization_id,connection_id,coalesce(thread_id,message_id,id::text),id,received_at,
  case when direction='incoming' then 'open' else 'waiting' end,direction='incoming'
from public.recruitment_mail_messages where status in ('received','sent')
order by organization_id,connection_id,coalesce(thread_id,message_id,id::text),received_at desc,id
on conflict do nothing;

create or replace view public.recruitment_mail_inbox with(security_invoker=true) as
select m.*,t.id as task_id,t.owner_id,t.state as work_state,t.snoozed_until,t.starred,t.unread,
  coalesce(t.priority_override,t.ai_priority,'normal') as priority,t.ai_category,t.ai_waiting,
  case when t.id is null then null else to_jsonb(t)||jsonb_build_object('owner_name',u.full_name,'priority',coalesce(t.priority_override,t.ai_priority)) end as work
from public.recruitment_mail_messages m left join public.recruitment_mail_tasks t
  on t.organization_id=m.organization_id and t.connection_id=m.connection_id and t.thread_key=coalesce(m.thread_id,m.message_id,m.id::text)
left join public.users u on u.id=t.owner_id;
revoke all on public.recruitment_mail_inbox from public,anon,authenticated;
grant select on public.recruitment_mail_inbox to service_role;

create or replace function public.recruitment_ingest_mail(p_org uuid,p_connection uuid,p_items jsonb) returns integer
language plpgsql set search_path=public as $$ declare item jsonb; matches uuid[]; inserted integer; total integer:=0; begin
  if not exists(select 1 from candidate_resume_mail_connections where organization_id=p_org and id=p_connection and active) then raise exception 'Mailbox is unavailable'; end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)>100 then raise exception 'Invalid mail batch'; end if;
  for item in select * from jsonb_array_elements(p_items) loop
    select array_agg(id) into matches from candidate_identity_matches(p_org,jsonb_build_object('email',item->>'sender')) id;
    insert into recruitment_mail_messages(organization_id,connection_id,candidate_id,message_id,thread_id,folder_id,direction,status,sender,recipient,subject,body,received_at)
      values(p_org,p_connection,case when cardinality(matches)=1 then matches[1] end,item->>'message_id',nullif(item->>'thread_id',''),item->>'folder_id','incoming','received',item->>'sender',item->>'recipient',item->>'subject',item->>'body',(item->>'received_at')::timestamptz)
      on conflict(connection_id,message_id) do nothing;
    get diagnostics inserted=row_count;total:=total+inserted;
    if inserted=0 then
      update recruitment_mail_messages set folder_id=item->>'folder_id',thread_id=coalesce(thread_id,nullif(item->>'thread_id',''))
        where organization_id=p_org and connection_id=p_connection and message_id=item->>'message_id'
          and (folder_id is distinct from item->>'folder_id' or (thread_id is null and nullif(item->>'thread_id','') is not null));
    end if;
  end loop;
  return total;
end $$;

create or replace function public.recruitment_publish_mail_profile(p_org uuid,p_draft uuid,p_version integer,p_actor uuid,p_profile jsonb,p_application jsonb) returns jsonb
language plpgsql set search_path=public as $$
declare draft recruitment_mail_profiles%rowtype; resolved jsonb; target uuid; app_id uuid; columns text; expressions text; values_json jsonb; file_owner uuid; begin
  select * into draft from recruitment_mail_profiles where organization_id=p_org and id=p_draft for update;
  if not found then raise exception 'Profile draft not found'; end if;
  if draft.state='published' then return jsonb_build_object('applicationId',draft.application_id,'candidateId',draft.candidate_id); end if;
  if draft.state<>'review' or draft.version<>p_version then raise exception 'This draft changed. Review it again.'; end if;
  if draft.file_id is not null then select candidate_id into file_owner from candidate_resume_files where organization_id=p_org and id=draft.file_id; end if;
  resolved:=candidate_resolve_identity(p_org,p_profile||jsonb_build_object('_fileId',draft.file_id),p_actor,'email',p_draft::text,file_owner,false,false);
  if resolved ? 'reviewId' then return resolved; end if;
  target:=(resolved->>'candidateId')::uuid;
  values_json:=p_application||jsonb_build_object('organization_id',p_org,'candidate_id',target,'created_by',p_actor,'updated_by',p_actor);
  select string_agg(format('%I',key),','),string_agg(format('(jsonb_populate_record(null::candidate_applications,$1)).%I',key),',') into columns,expressions
    from jsonb_each(values_json) where key=any(array['organization_id','candidate_id','created_by','updated_by','role','candidate_source','sourcing_date','relevant_exp_months','notice_period_days','current_inhand','expected_inhand','remark','status','legacy_notes']);
  execute format('insert into candidate_applications(%s) select %s returning id',columns,expressions) into app_id using values_json;
  update recruitment_mail_profiles set state='published',candidate_id=target,application_id=app_id,reviewed_fields=p_profile,reviewed_by=p_actor,reviewed_at=now() where id=p_draft;
  update recruitment_mail_messages set candidate_id=case when (select count(*) from recruitment_mail_profiles where message_id=draft.message_id and state<>'dismissed')=1 then target else null end where organization_id=p_org and id=draft.message_id;
  if draft.file_id is not null then
    update candidate_resume_files set candidate_id=target,mail_review_required=false,extraction_confirmed_at=now(),match_reason='manual',matched_at=now() where organization_id=p_org and id=draft.file_id;
  end if;
  insert into candidate_actions(organization_id,candidate_id,application_id,action,remark,meta,created_by)
    values(p_org,target,app_id,'remark','Candidate details reviewed from recruitment email',jsonb_build_object('mailId',draft.message_id,'profileDraft',p_draft),p_actor);
  return jsonb_build_object('applicationId',app_id,'candidateId',target,'matchedExisting',resolved->'matchedExisting');
end $$;

create or replace function public.recruitment_scrub_mail_work() returns trigger language plpgsql set search_path=public as $$ begin
  if new.removed_at is not null then
    update recruitment_mail_tasks set state='done',ai_summary='',ai_reason='',ai_evidence='',ai_request='{}',ai_status='done',version=version+1
      where organization_id=new.organization_id and latest_message_id in(select id from recruitment_mail_messages where organization_id=new.organization_id and candidate_id=new.id);
    update recruitment_mail_profiles set fields='{}',reviewed_fields='{}',evidence='',state='dismissed'
      where organization_id=new.organization_id and (candidate_id=new.id or message_id in(select id from recruitment_mail_messages where organization_id=new.organization_id and candidate_id=new.id));
  end if;return new;
end $$;
drop trigger if exists recruitment_scrub_mail_work on public.candidates;
create trigger recruitment_scrub_mail_work after update of removed_at on public.candidates for each row execute function public.recruitment_scrub_mail_work();
revoke all on function public.recruitment_ingest_mail(uuid,uuid,jsonb),public.recruitment_publish_mail_profile(uuid,uuid,integer,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_ingest_mail(uuid,uuid,jsonb),public.recruitment_publish_mail_profile(uuid,uuid,integer,uuid,jsonb,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
