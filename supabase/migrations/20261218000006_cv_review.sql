-- Apply after 20261218000004_live_recruitment_mail.sql. Compatible with either mailbox cleanup state.
begin;
set local lock_timeout='5s';
create table if not exists public.candidate_cv_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations on delete cascade,
  connection_id uuid not null references public.candidate_resume_mail_connections on delete cascade,
  requested_by uuid references auth.users on delete set null,
  kind text not null check (kind in ('find','import')),
  request_key text,
  params jsonb not null default '{}',
  item_ids uuid[] not null default '{}',
  checked integer not null default 0,
  ignored integer not null default 0,
  failures jsonb not null default '[]',
  attempts integer not null default 0,
  state text not null default 'queued' check (state in ('queued','done','failed')),
  lease uuid,
  available_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.candidate_cv_jobs enable row level security;
revoke all on public.candidate_cv_jobs from public,anon,authenticated;
grant all on public.candidate_cv_jobs to service_role;
create unique index if not exists candidate_cv_job_once on public.candidate_cv_jobs(connection_id,request_key) where state='queued';
create index if not exists candidate_cv_job_due on public.candidate_cv_jobs(available_at) where state='queued';
create index if not exists candidate_cv_job_history on public.candidate_cv_jobs(connection_id,created_at desc);

alter table public.candidate_resume_mail_items
  drop constraint if exists candidate_resume_mail_items_status_check,
  add constraint candidate_resume_mail_items_status_check check(status in ('pending','queued','failed','imported','duplicate','skipped')),
  add column if not exists import_job uuid references public.candidate_cv_jobs on delete set null,
  add column if not exists attempts integer not null default 0,
  add column if not exists retry_at timestamptz;
create index if not exists candidate_cv_import_due on public.candidate_resume_mail_items(import_job,status,retry_at nulls first,id) where import_job is not null;

-- Approval is a snapshot of explicit item IDs. A later scan cannot add files to it.
create or replace function public.candidate_cv_decide(p_org uuid,p_box uuid,p_actor uuid,p_ids uuid[],p_action text,p_status text,p_role text)
returns int language plpgsql set search_path=public,pg_temp as $$
declare j uuid; n int;
begin
  if not exists(select 1 from candidate_resume_mail_connections where organization_id=p_org and id=p_box and active and refresh_token_enc is not null)
    then raise exception 'Mailbox unavailable'; end if;
  if p_status in ('pending','failed') and p_action='import' then
    insert into candidate_cv_jobs(organization_id,connection_id,requested_by,kind,params)
      values(p_org,p_box,p_actor,'import',jsonb_build_object('role',p_role)) returning id into j;
  elsif not ((p_status in ('pending','failed') and p_action='reject') or (p_status='skipped' and p_action='restore')) then
    raise exception 'Invalid CV decision';
  end if;
  update candidate_resume_mail_items set status=case p_action when 'import' then 'queued' when 'restore' then 'pending' else 'skipped' end,
    import_job=j,attempts=0,retry_at=null,last_error=null
    where organization_id=p_org and connection_id=p_box and status=p_status and id=any(p_ids) and file_name<>'';
  get diagnostics n=row_count;
  if j is not null and n=0 then delete from candidate_cv_jobs where id=j; end if;
  return n;
end $$;

-- Serialize the short claim transaction only. Workers never hold a database lock during network calls.
create or replace function public.candidate_cv_claim(p_org uuid)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare job candidate_cv_jobs;
begin
  perform pg_advisory_xact_lock(hashtext('candidate_cv_claim'));
  select j.* into job from candidate_cv_jobs j join candidate_resume_mail_connections c
    on c.id=j.connection_id and c.organization_id=j.organization_id
    where (p_org is null or j.organization_id=p_org) and c.active and c.refresh_token_enc is not null
    and j.state='queued' and j.available_at<=now()
    and not exists(select from candidate_cv_jobs running where running.organization_id=j.organization_id
      and running.state='queued' and running.lease is not null and running.available_at>now())
    order by j.available_at,j.created_at limit 1 for update of j skip locked;
  if not found then return null; end if;
  update candidate_cv_jobs set lease=gen_random_uuid(),available_at=now()+interval '5 minutes'
    where id=job.id returning * into job;
  return to_jsonb(job)-'item_ids';
end $$;

-- Save provenance and advance the cursor together, including when the entire batch was seen before.
create or replace function public.candidate_cv_checkpoint(p_job uuid,p_lease uuid,p_batch jsonb)
returns boolean language plpgsql set search_path=public,pg_temp as $$
declare j candidate_cv_jobs; ids uuid[];
begin
  select * into j from candidate_cv_jobs where id=p_job and lease=p_lease and state='queued' and kind='find' for update;
  if not found then return false; end if;
  with saved as (
    insert into candidate_resume_mail_items as old(organization_id,connection_id,message_id,attachment_id,folder_id,sender,subject,received_at,file_name,file_size)
    select distinct on (x.message_id,x.attachment_id) j.organization_id,j.connection_id,x.message_id,x.attachment_id,x.folder_id,x.sender,x.subject,x.received_at,x.file_name,x.file_size
      from jsonb_to_recordset(p_batch->'files') as x(message_id text,attachment_id text,folder_id text,sender text,subject text,received_at timestamptz,file_name text,file_size bigint)
    on conflict(connection_id,message_id,attachment_id) do update set folder_id=excluded.folder_id
      where old.organization_id=j.organization_id and old.file_name<>''
    returning id
  ) select array_agg(id) into ids from saved;
  update candidate_cv_jobs set item_ids=item_ids || coalesce(ids,'{}'::uuid[]),
    checked=checked+(p_batch->>'checked')::int,ignored=ignored+(p_batch->>'ignored')::int,
    failures=p_batch->'failures',attempts=0,
    params=case when p_batch->>'complete'='true' then '{}'::jsonb else params end,
    state=case when p_batch->>'complete'='true' then 'done' else 'queued' end,
    available_at=case when p_batch->>'release'='true' then now() else now()+interval '5 minutes' end,
    lease=case when p_batch->>'release'='true' then null else lease end
    where id=j.id;
  return true;
end $$;

create or replace function public.candidate_cv_review(p_org uuid,p_box uuid,p_scan uuid,p_status text,p_page int,p_ids boolean)
returns jsonb language sql stable set search_path=public,pg_temp as $$
  with matches as (
    select item_ids,created_at from candidate_cv_jobs where organization_id=p_org and connection_id=p_box and id=p_scan and kind='find'
  ), visible as materialized (
    select id,status,received_at,created_at from candidate_resume_mail_items
      where organization_id=p_org and connection_id=p_box and file_name<>''
      and (p_scan is null or id in (select unnest(item_ids) from matches))
  ), page as (
    select id from visible where status=p_status order by received_at desc,id limit 50 offset (p_page-1)*50
  )
  select case when p_ids then jsonb_build_object('ids',coalesce((select jsonb_agg(id) from
    (select id from visible where status=p_status order by received_at desc,id limit 10000) selection),'[]'))
  else jsonb_build_object(
    'previouslyPending',(select count(*) from visible where status='pending' and created_at<(select created_at from matches)),
    'counts',(select coalesce(jsonb_object_agg(status,n),'{}') from (select status,count(*) n from visible group by status) s),
    'items',coalesce((select jsonb_agg(jsonb_build_object('id',i.id,'file_name',i.file_name,'file_size',i.file_size,
      'sender',i.sender,'subject',i.subject,'received_at',i.received_at,'last_error',i.last_error,
      'processing',case when i.status='imported' then case
        when f.id is null then 'File removed'
        when f.status in ('other','rejected') then 'Classified as another document'
        when f.text_status in ('failed','unreadable') or f.extract_status in ('failed','skipped') then 'Could not read details. Check this file in Resumes.'
        when f.extract_status='done' then 'Details read'
        else 'Reading résumé' end end) order by i.received_at desc,i.id)
      from page join candidate_resume_mail_items i using(id)
      left join candidate_resume_files f on f.id=i.file_id and f.organization_id=p_org),'[]'),
    'jobs',coalesce((select jsonb_agg(info order by info.created_at desc) from (
      select id,kind,state,checked,ignored,created_at,jsonb_array_length(failures) as failed,attempts
      from candidate_cv_jobs where organization_id=p_org and connection_id=p_box
      order by (id=p_scan) desc,(state='queued') desc,(kind='find') desc,created_at desc limit 12) info),'[]')
  ) end;
$$;

revoke all on function public.candidate_cv_decide(uuid,uuid,uuid,uuid[],text,text,text),
 public.candidate_cv_claim(uuid),public.candidate_cv_checkpoint(uuid,uuid,jsonb),
 public.candidate_cv_review(uuid,uuid,uuid,text,int,boolean) from public,anon,authenticated;
grant execute on function public.candidate_cv_decide(uuid,uuid,uuid,uuid[],text,text,text),
 public.candidate_cv_claim(uuid),public.candidate_cv_checkpoint(uuid,uuid,jsonb),
 public.candidate_cv_review(uuid,uuid,uuid,text,int,boolean) to service_role;
notify pgrst,'reload schema';
commit;
