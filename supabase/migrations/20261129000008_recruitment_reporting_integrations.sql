begin;
alter table recruitment_message_log add column if not exists source_ref text, add column if not exists template_id text, add column if not exists content text, add column if not exists sent_by uuid;
alter table recruitment_message_log drop constraint if exists recruitment_message_log_status_check;
alter table recruitment_message_log add constraint recruitment_message_log_status_check check(status in ('pending','sent','failed','unknown'));
create table recruitment_audit_values(
 audit_id uuid primary key references recruitment_audit_log(id),organization_id uuid not null references organizations(id),candidate_id uuid not null references candidates(id),before_value jsonb,after_value jsonb
);
alter table recruitment_audit_values enable row level security;
revoke all on recruitment_audit_values from public,anon,authenticated;
grant select,insert on recruitment_audit_values to service_role;
create function recruitment_protect_audit_values() returns trigger language plpgsql set search_path=public as $$ begin
 if tg_op='DELETE' and exists(select 1 from candidates where id=old.candidate_id and removed_at is not null) then return old; end if;
 raise exception 'Audit values are immutable except for candidate privacy removal'; end $$;
create trigger protect_audit_values before update or delete on recruitment_audit_values for each row execute function recruitment_protect_audit_values();
create function recruitment_erase_audit_values() returns trigger language plpgsql security definer set search_path=public as $$ begin
 if new.removed_at is not null then delete from recruitment_audit_values where candidate_id=new.id and organization_id=new.organization_id; end if; return new; end $$;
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
create table recruitment_employee_master(organization_id uuid not null references organizations(id),email text not null,full_name text not null,department text,designation text,location text,manager_email text,imported_at timestamptz not null default now(),primary key(organization_id,email));
create table recruitment_integration_health(organization_id uuid not null references organizations(id),system text not null,checked_on date not null,status text not null check(status in ('ready','fallback','failed')),detail text not null,alerted_at timestamptz,primary key(organization_id,system,checked_on));
create table recruitment_integration_config(organization_id uuid primary key references organizations(id),joining_columns jsonb not null default '[]');
alter table recruitment_employee_master enable row level security;
alter table recruitment_integration_health enable row level security;
alter table recruitment_integration_config enable row level security;
revoke all on recruitment_employee_master,recruitment_integration_health from public,anon,authenticated;
grant select,insert,update on recruitment_employee_master,recruitment_integration_health to service_role;
revoke all on recruitment_integration_config from public,anon,authenticated;
grant select,insert,update on recruitment_integration_config to service_role;
notify pgrst,'reload schema';
commit;
