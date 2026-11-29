-- Combined repair: recruitment migrations 20261129000003, 07, 08, 09 and 10.
-- Run the WHOLE file in Supabase SQL Editor. Re-running is supported.
-- Preserves profiles, saved tokens/settings and the already removed consent-review gate.
-- Existing duplicate contacts are not merged/deleted: their unique indexes stay pending.
-- Other errors roll back this transaction; missing required values are never invented.
begin;
set local search_path = public, pg_catalog;
set local lock_timeout = '10s';

do $$ declare missing text; begin
  select string_agg(name, ', ') into missing from unnest(array[
    'public.candidates', 'public.candidate_applications', 'public.candidate_positions',
    'public.candidate_position_members', 'public.candidate_actions', 'public.candidate_resume_files',
    'public.candidate_records', 'public.candidate_filter_records', 'public.recruitment_requisitions',
    'public.recruitment_offers', 'public.recruitment_audit_log', 'public.recruitment_message_log',
    'public.organization_settings', 'public.organizations', 'public.users',
    'public.candidate_resume_mail_connections', 'auth.users'
  ]) as required(name) where to_regclass(name) is null;
  if missing is not null then raise exception 'Missing recruitment prerequisites: %', missing; end if;
end $$;

-- Recover an interrupted index build, without touching profile rows or valid indexes.
do $$ declare item record; index_state record; begin
  for item in select * from (values
    ('candidate_positions_requisition_once'), ('candidates_unique_email'), ('candidates_unique_phone')
  ) as names(name) loop
    select i.indexrelid, i.indisunique, i.indisvalid, i.indisready into index_state
      from pg_index i where i.indexrelid = to_regclass('public.' || item.name);
    if found then
      if not index_state.indisunique then raise exception 'Index % exists but is not unique; inspect it before rerunning.', item.name; end if;
      if not index_state.indisvalid or not index_state.indisready then
        if exists (select 1 from pg_constraint where conindid = index_state.indexrelid) then
          raise exception 'Invalid constraint-backed index % requires inspection.', item.name;
        end if;
        execute format('drop index public.%I', item.name);
      end if;
    end if;
  end loop;
end $$;

-- 20261129000003_recruitment_approval_gates.sql
-- No existing position or headcount classification is rewritten.
alter table public.candidate_positions add column if not exists requisition_id uuid
  references public.recruitment_requisitions(id) on delete restrict;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.candidate_positions'::regclass and conname = 'candidate_positions_requisition_id_fkey') then
    alter table public.candidate_positions add constraint candidate_positions_requisition_id_fkey foreign key (requisition_id) references public.recruitment_requisitions(id) on delete restrict;
  end if;
end $$;
create unique index if not exists candidate_positions_requisition_once
  on public.candidate_positions(organization_id, requisition_id) where requisition_id is not null;

create or replace function public.recruitment_check_headcount(p_org uuid, p_request uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  plan jsonb;
  entry jsonb;
  request recruitment_requisitions%rowtype;
  used bigint;
  openings integer := 0;
begin
  select recruitment_config #> '{outreach,headcountPlan}' into plan
    from organization_settings where organization_id = p_org;
  if not coalesce((plan ->> 'enabled')::boolean, false) then return null; end if;
  select * into request from recruitment_requisitions where organization_id = p_org and id = p_request and deleted_at is null;
  if not found then raise exception 'Hiring request not found'; end if;
  select value into entry from jsonb_array_elements(plan -> 'entries')
    where lower(trim(value ->> 'role')) = lower(trim(request.role_title))
      and lower(trim(value ->> 'department')) = lower(trim(coalesce(request.department, '')))
      and lower(trim(value ->> 'location')) = lower(trim(coalesce(request.location, ''))) limit 1;
  if entry is not null then openings := (entry ->> 'openings')::integer; end if;
  select coalesce(sum(positions), 0) into used from recruitment_requisitions
    where organization_id = p_org and id <> p_request and status = 'approved' and deleted_at is null
      and decided_at >= (plan ->> 'activatedAt')::timestamptz
      and lower(trim(role_title)) = lower(trim(request.role_title))
      and lower(trim(coalesce(department, ''))) = lower(trim(coalesce(request.department, '')))
      and lower(trim(coalesce(location, ''))) = lower(trim(coalesce(request.location, '')));
  return jsonb_build_object('inPlan', entry is not null and used + request.positions <= openings,
    'openings', openings, 'used', used, 'requested', request.positions);
end;
$$;
revoke execute on function public.recruitment_check_headcount(uuid, uuid) from public, anon, authenticated;
grant execute on function public.recruitment_check_headcount(uuid, uuid) to service_role;

create or replace function public.recruitment_guard_headcount_approval() returns trigger
language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  if new.status = 'approved' and old.status is distinct from 'approved' then
    -- Serialize capacity checks; a waiting approval rechecks after the preceding approval commits.
    perform 1 from organization_settings where organization_id = new.organization_id for update;
    result := recruitment_check_headcount(new.organization_id, new.id);
    if result is not null then
      if not (result ->> 'inPlan')::boolean and old.current_level is distinct from 'director' then
        raise exception using errcode = 'P4090', message = 'The configured plan has no remaining openings for this request. Refresh and send it for Director approval.';
      end if;
      new.in_plan := (result ->> 'inPlan')::boolean;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists recruitment_guard_headcount_approval on public.recruitment_requisitions;
create trigger recruitment_guard_headcount_approval before update on public.recruitment_requisitions
  for each row execute function public.recruitment_guard_headcount_approval();

create or replace function public.recruitment_require_approved_position() returns trigger
language plpgsql security definer set search_path = public as $$
declare request recruitment_requisitions%rowtype;
begin
  -- Existing roles remain usable; new/reopened roles and changes to approved scope require approval.
  if tg_op = 'UPDATE' then
    if (new.status, new.requisition_id, new.title, new.department, new.location, new.openings)
      is not distinct from (old.status, old.requisition_id, old.title, old.department, old.location, old.openings) then return new; end if;
    if new.status <> 'open' then return new; end if;
  end if;
  select * into request from recruitment_requisitions
    where id = new.requisition_id and organization_id = new.organization_id and status = 'approved' and deleted_at is null;
  if not found then raise exception using errcode = 'P4090', message = 'An approved hiring request is required before opening a position.'; end if;
  if lower(trim(new.title)) <> lower(trim(request.role_title))
    or lower(trim(coalesce(new.department, ''))) <> lower(trim(coalesce(request.department, '')))
    or lower(trim(coalesce(new.location, ''))) <> lower(trim(coalesce(request.location, '')))
    or new.openings > request.positions then
    raise exception using errcode = 'P4090', message = 'The position must stay within the role, department, location and openings approved in its hiring request.';
  end if;
  return new;
end;
$$;
drop trigger if exists recruitment_require_approved_position on public.candidate_positions;
create trigger recruitment_require_approved_position before insert or update on public.candidate_positions
  for each row execute function public.recruitment_require_approved_position();


-- 20261129000007_recruitment_workflow_completion.sql
-- Preserve duplicate profiles and report their indexes as pending instead of aborting the other repairs.
do $$ declare item record; duplicate_groups bigint; begin
  for item in select * from (values
    ('email_key', 'candidates_unique_email'), ('phone_key', 'candidates_unique_phone')
  ) as contacts(column_name, index_name) loop
    if to_regclass('public.' || item.index_name) is not null then continue; end if;
    execute format('select count(*) from (select 1 from public.candidates where %1$I is not null group by organization_id, %1$I having count(*) > 1) duplicates', item.column_name)
      into duplicate_groups;
    if duplicate_groups > 0 then
      raise warning '% remains pending: % duplicate contact groups. No profiles were changed.', item.index_name, duplicate_groups;
      continue;
    end if;
    begin
      execute format('create unique index %I on public.candidates(organization_id, %I) where %I is not null', item.index_name, item.column_name, item.column_name);
    exception when unique_violation then
      raise warning '% remains pending: a duplicate contact was added during the check. No profiles were changed.', item.index_name;
    end;
  end loop;
end $$;
-- Fail safely on legacy conflicts; do not merge or delete people's data implicitly.
alter table public.recruitment_audit_log add column if not exists ip inet;
alter table public.candidate_resume_files add column if not exists extraction_confirmed_at timestamptz;
do $$ declare view_name text; definition text; begin
 foreach view_name in array array['candidate_records','candidate_filter_records'] loop
 if not exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||view_name) and attname='updated_by_name' and not attisdropped) then
 definition:=rtrim(pg_get_viewdef(to_regclass('public.'||view_name),true),E'; \n');
 execute 'create or replace view public.'||quote_ident(view_name)||' with (security_invoker=true) as select f.*, coalesce(u.full_name,''System'') as updated_by_name from ('||definition||') f join candidates c on c.id=f.candidate_id and c.organization_id=f.organization_id join candidate_applications a on a.id=f.id and a.organization_id=f.organization_id left join users u on u.id=case when c.updated_at>a.updated_at then coalesce(c.updated_by,c.created_by) else coalesce(a.updated_by,a.created_by,c.updated_by,c.created_by) end';
 end if; end loop; end $$;


-- 20261129000008_recruitment_reporting_integrations.sql
alter table recruitment_message_log add column if not exists source_ref text, add column if not exists template_id text, add column if not exists content text, add column if not exists sent_by uuid;
alter table recruitment_message_log drop constraint if exists recruitment_message_log_status_check;
alter table recruitment_message_log add constraint recruitment_message_log_status_check check(status in ('pending','sent','failed','unknown'));
create table if not exists public.recruitment_audit_values (
 audit_id uuid primary key references recruitment_audit_log(id),organization_id uuid not null references organizations(id),candidate_id uuid not null references candidates(id),before_value jsonb,after_value jsonb
);
alter table public.recruitment_audit_values add column if not exists audit_id uuid references recruitment_audit_log(id);
alter table public.recruitment_audit_values alter column audit_id set not null;
alter table public.recruitment_audit_values add column if not exists organization_id uuid not null references organizations(id);
alter table public.recruitment_audit_values alter column organization_id set not null;
alter table public.recruitment_audit_values add column if not exists candidate_id uuid not null references candidates(id);
alter table public.recruitment_audit_values alter column candidate_id set not null;
alter table public.recruitment_audit_values add column if not exists before_value jsonb;
alter table public.recruitment_audit_values add column if not exists after_value jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_audit_values'::regclass and conname = 'recruitment_audit_values_audit_id_fkey') then
    alter table public.recruitment_audit_values add constraint recruitment_audit_values_audit_id_fkey foreign key (audit_id) references recruitment_audit_log(id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_audit_values'::regclass and contype = 'p') then
    alter table public.recruitment_audit_values add constraint recruitment_audit_values_pkey primary key (audit_id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_audit_values'::regclass and conname = 'recruitment_audit_values_organization_id_fkey') then
    alter table public.recruitment_audit_values add constraint recruitment_audit_values_organization_id_fkey foreign key (organization_id) references organizations(id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_audit_values'::regclass and conname = 'recruitment_audit_values_candidate_id_fkey') then
    alter table public.recruitment_audit_values add constraint recruitment_audit_values_candidate_id_fkey foreign key (candidate_id) references candidates(id);
  end if;
end $$;

alter table recruitment_audit_values enable row level security;
revoke all on recruitment_audit_values from public,anon,authenticated;
grant select,insert on recruitment_audit_values to service_role;
create or replace function recruitment_protect_audit_values() returns trigger language plpgsql set search_path=public as $$ begin
 if tg_op='DELETE' and exists(select 1 from candidates where id=old.candidate_id and removed_at is not null) then return old; end if;
 raise exception 'Audit values are immutable except for candidate privacy removal'; end $$;
drop trigger if exists protect_audit_values on public.recruitment_audit_values;
create trigger protect_audit_values before update or delete on recruitment_audit_values for each row execute function recruitment_protect_audit_values();
create or replace function recruitment_erase_audit_values() returns trigger language plpgsql security definer set search_path=public as $$ begin
 if new.removed_at is not null then delete from recruitment_audit_values where candidate_id=new.id and organization_id=new.organization_id; end if; return new; end $$;
drop trigger if exists erase_audit_values on public.candidates;
create trigger erase_audit_values after update on candidates for each row execute function recruitment_erase_audit_values();
create or replace function recruitment_record_change() returns trigger language plpgsql security definer set search_path=public as $$
declare previous jsonb:=to_jsonb(old); current_row jsonb:=to_jsonb(new); fields jsonb; actor uuid; event_id uuid; person uuid; removed boolean;
begin
 select jsonb_agg(key order by key) into fields from jsonb_each(current_row) where value is distinct from previous->key and key not in ('updated_at','updated_by','search_text','embedding','embedding_model','inferred_fields','last_contacted_at','last_contact_at','notices');
 if fields is null then return new; end if;
 actor:=nullif(case when current_row->'deleted_at' is distinct from previous->'deleted_at' then current_row->>'deleted_by' when current_row->'stage' is distinct from previous->'stage' then current_row->>'stage_changed_by' else current_row->>'updated_by' end,'')::uuid;
 insert into recruitment_audit_log(organization_id,user_id,user_name,entity_type,entity_id,action,before_value,after_value)
 values((current_row->>'organization_id')::uuid,actor,coalesce((select full_name from users where id=actor),'System'),tg_table_name,current_row->>'id','record_change',jsonb_strip_nulls(jsonb_build_object('status',previous->'status','stage',previous->'stage')),jsonb_strip_nulls(jsonb_build_object('status',current_row->'status','stage',current_row->'stage','fields',fields))) returning id into event_id;
 if tg_table_name in ('candidates','candidate_applications') then
 person:=case when tg_table_name='candidates' then new.id else (current_row->>'candidate_id')::uuid end;
 select removed_at is not null into removed from candidates where id=person;
 if not removed then insert into recruitment_audit_values(audit_id,organization_id,candidate_id,before_value,after_value)
 select event_id,(current_row->>'organization_id')::uuid,person,jsonb_object_agg(k,previous->k),jsonb_object_agg(k,current_row->k) from jsonb_array_elements_text(fields) k; end if;
 end if; return new;
end $$;
create table if not exists public.recruitment_employee_master (organization_id uuid not null references organizations(id),email text not null,full_name text not null,department text,designation text,location text,manager_email text,imported_at timestamptz not null default now(),primary key(organization_id,email));
alter table public.recruitment_employee_master add column if not exists organization_id uuid not null references organizations(id);
alter table public.recruitment_employee_master alter column organization_id set not null;
alter table public.recruitment_employee_master add column if not exists email text not null;
alter table public.recruitment_employee_master alter column email set not null;
alter table public.recruitment_employee_master add column if not exists full_name text not null;
alter table public.recruitment_employee_master alter column full_name set not null;
alter table public.recruitment_employee_master add column if not exists department text;
alter table public.recruitment_employee_master add column if not exists designation text;
alter table public.recruitment_employee_master add column if not exists location text;
alter table public.recruitment_employee_master add column if not exists manager_email text;
alter table public.recruitment_employee_master add column if not exists imported_at timestamptz not null default now();
alter table public.recruitment_employee_master alter column imported_at set not null;
alter table public.recruitment_employee_master alter column imported_at set default now();
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_employee_master'::regclass and conname = 'recruitment_employee_master_organization_id_fkey') then
    alter table public.recruitment_employee_master add constraint recruitment_employee_master_organization_id_fkey foreign key (organization_id) references organizations(id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_employee_master'::regclass and contype = 'p') then
    alter table public.recruitment_employee_master add constraint recruitment_employee_master_pkey primary key(organization_id,email);
  end if;
end $$;

create table if not exists public.recruitment_integration_health (organization_id uuid not null references organizations(id),system text not null,checked_on date not null,status text not null check(status in ('ready','fallback','failed')),detail text not null,alerted_at timestamptz,primary key(organization_id,system,checked_on));
alter table public.recruitment_integration_health add column if not exists organization_id uuid not null references organizations(id);
alter table public.recruitment_integration_health alter column organization_id set not null;
alter table public.recruitment_integration_health add column if not exists system text not null;
alter table public.recruitment_integration_health alter column system set not null;
alter table public.recruitment_integration_health add column if not exists checked_on date not null;
alter table public.recruitment_integration_health alter column checked_on set not null;
alter table public.recruitment_integration_health add column if not exists status text not null check(status in ('ready','fallback','failed'));
alter table public.recruitment_integration_health alter column status set not null;
alter table public.recruitment_integration_health add column if not exists detail text not null;
alter table public.recruitment_integration_health alter column detail set not null;
alter table public.recruitment_integration_health add column if not exists alerted_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_integration_health'::regclass and conname = 'recruitment_integration_health_organization_id_fkey') then
    alter table public.recruitment_integration_health add constraint recruitment_integration_health_organization_id_fkey foreign key (organization_id) references organizations(id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_integration_health'::regclass and conname = 'recruitment_integration_health_status_check') then
    alter table public.recruitment_integration_health add constraint recruitment_integration_health_status_check check (status in ('ready','fallback','failed'));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_integration_health'::regclass and contype = 'p') then
    alter table public.recruitment_integration_health add constraint recruitment_integration_health_pkey primary key(organization_id,system,checked_on);
  end if;
end $$;

create table if not exists public.recruitment_integration_config (organization_id uuid primary key references organizations(id),joining_columns jsonb not null default '[]');
alter table public.recruitment_integration_config add column if not exists organization_id uuid references organizations(id);
alter table public.recruitment_integration_config alter column organization_id set not null;
alter table public.recruitment_integration_config add column if not exists joining_columns jsonb not null default '[]';
alter table public.recruitment_integration_config alter column joining_columns set not null;
alter table public.recruitment_integration_config alter column joining_columns set default '[]';
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_integration_config'::regclass and conname = 'recruitment_integration_config_organization_id_fkey') then
    alter table public.recruitment_integration_config add constraint recruitment_integration_config_organization_id_fkey foreign key (organization_id) references organizations(id);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_integration_config'::regclass and contype = 'p') then
    alter table public.recruitment_integration_config add constraint recruitment_integration_config_pkey primary key (organization_id);
  end if;
end $$;

alter table recruitment_employee_master enable row level security;
alter table recruitment_integration_health enable row level security;
alter table recruitment_integration_config enable row level security;
revoke all on recruitment_employee_master,recruitment_integration_health from public,anon,authenticated;
grant select,insert,update on recruitment_employee_master,recruitment_integration_health to service_role;
revoke all on recruitment_integration_config from public,anon,authenticated;
grant select,insert,update on recruitment_integration_config to service_role;


-- 20261129000009_recruitment_final_phase_one.sql
create or replace function recruitment_offer_declined() returns trigger language plpgsql security definer set search_path=public as $$
declare member record; actor_name text; note text;
begin
 if new.status<>'declined' or old.status='declined' then return new; end if;
 if nullif(trim(new.response_reason),'') is null then raise exception 'Record the reason the offer was declined'; end if;
 note:='Offer declined: '||new.response_reason;
 select full_name into actor_name from users where id=new.updated_by;
 update candidate_applications set status='others',remark=note,updated_by=new.updated_by,updated_at=now()
 where organization_id=new.organization_id and id=new.application_id and candidate_id=new.candidate_id and deleted_at is null;
 for member in select id,stage from candidate_position_members where organization_id=new.organization_id and candidate_id=new.candidate_id and position_id=new.position_id and deleted_at is null for update loop
  update candidate_position_members set stage='backout',remark=note,stage_changed_at=now(),stage_changed_by=new.updated_by,updated_by=new.updated_by,updated_at=now() where id=member.id;
  insert into candidate_actions(organization_id,candidate_id,application_id,position_id,action,from_value,to_value,remark,meta,created_by,created_by_name)
  values(new.organization_id,new.candidate_id,new.application_id,new.position_id,'stage_change',member.stage,'Backout',note,jsonb_build_object('kind','offer_declined','offerId',new.id,'stage','backout','stageKind','out'),new.updated_by,coalesce(actor_name,'Candidate response'));
 end loop;
 return new;
end $$;
drop trigger if exists recruitment_offer_declined on recruitment_offers;
create trigger recruitment_offer_declined after update of status on recruitment_offers for each row execute function recruitment_offer_declined();


-- 20261129000010_recruitment_provider_connections.sql
alter table public.organization_settings add column if not exists recruitment_sender_mailbox_id uuid references public.candidate_resume_mail_connections(id);
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.organization_settings'::regclass and conname = 'organization_settings_recruitment_sender_mailbox_id_fkey') then
    alter table public.organization_settings add constraint organization_settings_recruitment_sender_mailbox_id_fkey foreign key (recruitment_sender_mailbox_id) references public.candidate_resume_mail_connections(id);
  end if;
end $$;
create table if not exists public.recruitment_provider_connections (
 organization_id uuid not null references organizations(id) on delete cascade, provider text not null check(provider in ('google_calendar','zoho_calendar','zoho_sign')),
 refresh_token_enc text not null, client_id text not null, dc text not null default 'com', calendar_id text,
 connected_by uuid references auth.users(id) on delete set null, updated_at timestamptz not null default now(), primary key(organization_id,provider)
);
alter table public.recruitment_provider_connections add column if not exists organization_id uuid not null references organizations(id) on delete cascade;
alter table public.recruitment_provider_connections alter column organization_id set not null;
alter table public.recruitment_provider_connections add column if not exists provider text not null check(provider in ('google_calendar','zoho_calendar','zoho_sign'));
alter table public.recruitment_provider_connections alter column provider set not null;
alter table public.recruitment_provider_connections add column if not exists refresh_token_enc text not null;
alter table public.recruitment_provider_connections alter column refresh_token_enc set not null;
alter table public.recruitment_provider_connections add column if not exists client_id text not null;
alter table public.recruitment_provider_connections alter column client_id set not null;
alter table public.recruitment_provider_connections add column if not exists dc text not null default 'com';
alter table public.recruitment_provider_connections alter column dc set not null;
alter table public.recruitment_provider_connections alter column dc set default 'com';
alter table public.recruitment_provider_connections add column if not exists calendar_id text;
alter table public.recruitment_provider_connections add column if not exists connected_by uuid references auth.users(id) on delete set null;
alter table public.recruitment_provider_connections add column if not exists updated_at timestamptz not null default now();
alter table public.recruitment_provider_connections alter column updated_at set not null;
alter table public.recruitment_provider_connections alter column updated_at set default now();
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_provider_connections'::regclass and conname = 'recruitment_provider_connections_organization_id_fkey') then
    alter table public.recruitment_provider_connections add constraint recruitment_provider_connections_organization_id_fkey foreign key (organization_id) references organizations(id) on delete cascade;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_provider_connections'::regclass and conname = 'recruitment_provider_connections_provider_check') then
    alter table public.recruitment_provider_connections add constraint recruitment_provider_connections_provider_check check (provider in ('google_calendar','zoho_calendar','zoho_sign'));
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_provider_connections'::regclass and conname = 'recruitment_provider_connections_connected_by_fkey') then
    alter table public.recruitment_provider_connections add constraint recruitment_provider_connections_connected_by_fkey foreign key (connected_by) references auth.users(id) on delete set null;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_provider_connections'::regclass and contype = 'p') then
    alter table public.recruitment_provider_connections add constraint recruitment_provider_connections_pkey primary key(organization_id,provider);
  end if;
end $$;

create table if not exists public.recruitment_provider_oauth (
 state text primary key, organization_id uuid not null references organizations(id) on delete cascade, provider text not null,
 created_by uuid not null references auth.users(id) on delete cascade, redirect_uri text not null, client_id text not null, dc text not null,
 expires_at timestamptz not null, consumed_at timestamptz
);
alter table public.recruitment_provider_oauth add column if not exists state text;
alter table public.recruitment_provider_oauth alter column state set not null;
alter table public.recruitment_provider_oauth add column if not exists organization_id uuid not null references organizations(id) on delete cascade;
alter table public.recruitment_provider_oauth alter column organization_id set not null;
alter table public.recruitment_provider_oauth add column if not exists provider text not null;
alter table public.recruitment_provider_oauth alter column provider set not null;
alter table public.recruitment_provider_oauth add column if not exists created_by uuid not null references auth.users(id) on delete cascade;
alter table public.recruitment_provider_oauth alter column created_by set not null;
alter table public.recruitment_provider_oauth add column if not exists redirect_uri text not null;
alter table public.recruitment_provider_oauth alter column redirect_uri set not null;
alter table public.recruitment_provider_oauth add column if not exists client_id text not null;
alter table public.recruitment_provider_oauth alter column client_id set not null;
alter table public.recruitment_provider_oauth add column if not exists dc text not null;
alter table public.recruitment_provider_oauth alter column dc set not null;
alter table public.recruitment_provider_oauth add column if not exists expires_at timestamptz not null;
alter table public.recruitment_provider_oauth alter column expires_at set not null;
alter table public.recruitment_provider_oauth add column if not exists consumed_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_provider_oauth'::regclass and contype = 'p') then
    alter table public.recruitment_provider_oauth add constraint recruitment_provider_oauth_pkey primary key (state);
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_provider_oauth'::regclass and conname = 'recruitment_provider_oauth_organization_id_fkey') then
    alter table public.recruitment_provider_oauth add constraint recruitment_provider_oauth_organization_id_fkey foreign key (organization_id) references organizations(id) on delete cascade;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_provider_oauth'::regclass and conname = 'recruitment_provider_oauth_created_by_fkey') then
    alter table public.recruitment_provider_oauth add constraint recruitment_provider_oauth_created_by_fkey foreign key (created_by) references auth.users(id) on delete cascade;
  end if;
end $$;

create table if not exists public.recruitment_provider_links (
 organization_id uuid not null references organizations(id) on delete cascade, provider text not null, entity_id uuid not null,
 remote_id text, remote_calendar_id text, etag text, document_hash text, status text not null default 'processing', updated_at timestamptz not null default now(),
 primary key(organization_id,provider,entity_id)
);
alter table public.recruitment_provider_links add column if not exists organization_id uuid not null references organizations(id) on delete cascade;
alter table public.recruitment_provider_links alter column organization_id set not null;
alter table public.recruitment_provider_links add column if not exists provider text not null;
alter table public.recruitment_provider_links alter column provider set not null;
alter table public.recruitment_provider_links add column if not exists entity_id uuid not null;
alter table public.recruitment_provider_links alter column entity_id set not null;
alter table public.recruitment_provider_links add column if not exists remote_id text;
alter table public.recruitment_provider_links add column if not exists remote_calendar_id text;
alter table public.recruitment_provider_links add column if not exists etag text;
alter table public.recruitment_provider_links add column if not exists document_hash text;
alter table public.recruitment_provider_links add column if not exists status text not null default 'processing';
alter table public.recruitment_provider_links alter column status set not null;
alter table public.recruitment_provider_links alter column status set default 'processing';
alter table public.recruitment_provider_links add column if not exists updated_at timestamptz not null default now();
alter table public.recruitment_provider_links alter column updated_at set not null;
alter table public.recruitment_provider_links alter column updated_at set default now();
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_provider_links'::regclass and conname = 'recruitment_provider_links_organization_id_fkey') then
    alter table public.recruitment_provider_links add constraint recruitment_provider_links_organization_id_fkey foreign key (organization_id) references organizations(id) on delete cascade;
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.recruitment_provider_links'::regclass and contype = 'p') then
    alter table public.recruitment_provider_links add constraint recruitment_provider_links_pkey primary key(organization_id,provider,entity_id);
  end if;
end $$;

alter table public.recruitment_provider_connections enable row level security;
alter table public.recruitment_provider_oauth enable row level security;
alter table public.recruitment_provider_links enable row level security;
revoke all on public.recruitment_provider_connections,public.recruitment_provider_oauth,public.recruitment_provider_links from public,anon,authenticated;
grant select,insert,update,delete on public.recruitment_provider_connections,public.recruitment_provider_oauth,public.recruitment_provider_links to service_role;

notify pgrst, 'reload schema';
commit;

-- Five status rows; migration 07 remains pending while either contact index is blocked.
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
      and not (f.keys && array['recruitment_review_privacy', 'recruitment_run_retention', 'recruitment_set_retention']))
  ) as test(script, ok)
)
select script, completed, not completed as pending
from checks
where script = any(array[
  '20261129000003_recruitment_approval_gates.sql',
  '20261129000007_recruitment_workflow_completion.sql',
  '20261129000008_recruitment_reporting_integrations.sql',
  '20261129000009_recruitment_final_phase_one.sql',
  '20261129000010_recruitment_provider_connections.sql'
])
order by script;
