-- Page 1: keep normal recruitment records and save change history in the same transaction.
-- Privacy removal remains available through recruitment_remove_candidate.
begin;

create or replace function public.recruitment_record_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  previous jsonb := to_jsonb(old);
  current_row jsonb := to_jsonb(new);
  fields jsonb;
  actor uuid;
begin
  select jsonb_agg(key order by key) into fields from jsonb_each(current_row)
    where value is distinct from previous -> key
      and key not in ('updated_at', 'updated_by', 'search_text', 'embedding', 'embedding_model', 'inferred_fields',
        'last_contacted_at', 'last_contact_at', 'notices');
  if fields is null then return new; end if;
  -- Keep field names and workflow states, not another copy of candidate personal data.
  actor := nullif(case
    when current_row -> 'deleted_at' is distinct from previous -> 'deleted_at' then current_row ->> 'deleted_by'
    when current_row -> 'stage' is distinct from previous -> 'stage' then current_row ->> 'stage_changed_by'
    else current_row ->> 'updated_by'
  end, '')::uuid;
  insert into recruitment_audit_log
    (organization_id, user_id, user_name, entity_type, entity_id, action, before_value, after_value)
    values ((current_row ->> 'organization_id')::uuid, actor,
      coalesce((select full_name from users where id = actor), 'System'),
      tg_table_name, current_row ->> 'id', 'record_change',
      jsonb_strip_nulls(jsonb_build_object('status', previous -> 'status', 'stage', previous -> 'stage')),
      jsonb_strip_nulls(jsonb_build_object('status', current_row -> 'status', 'stage', current_row -> 'stage', 'fields', fields)));
  return new;
end;
$$;

do $$
declare name text;
begin
  foreach name in array array['candidates', 'candidate_applications', 'candidate_sheets', 'candidate_positions',
    'candidate_position_members', 'recruitment_requisitions', 'recruitment_offers', 'recruitment_interviews',
    'recruitment_scorecards', 'recruitment_documents', 'recruitment_handovers'] loop
    execute format('alter table public.%I add column if not exists updated_by uuid references auth.users(id) on delete set null', name);
    execute format('drop trigger if exists recruitment_record_change on public.%I', name);
    execute format('create trigger recruitment_record_change after update on public.%I for each row execute function public.recruitment_record_change()', name);
  end loop;
end;
$$;

create or replace function public.recruitment_reset_database_search() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.title, new.designation, new.location, new.filters, new.jd_text)
    is distinct from (old.title, old.designation, old.location, old.filters, old.jd_text) then
    new.database_searched_at := null;
    new.database_searched_by := null;
    new.database_match_count := null;
    new.sourcing_completed_at := null;
    new.sourcing_completed_by := null;
  end if;
  return new;
end;
$$;
drop trigger if exists recruitment_reset_database_search on public.candidate_positions;
create trigger recruitment_reset_database_search before update on public.candidate_positions
  for each row execute function public.recruitment_reset_database_search();

create or replace function public.candidate_purge_records(p_organization_id uuid, p_ids uuid[])
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  raise exception 'Recruitment records must be retained. Archive records or use the candidate privacy-removal workflow.';
end;
$$;
create or replace function public.candidate_purge_sheet(p_organization_id uuid, p_sheet_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  raise exception 'Recruitment sheets must be retained. Archive the sheet instead.';
end;
$$;
create or replace function public.candidate_purge_org(p_organization_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  raise exception 'Recruitment records must be retained. Bulk permanent deletion is disabled.';
end;
$$;
revoke execute on function public.candidate_purge_records(uuid, uuid[]), public.candidate_purge_sheet(uuid, uuid), public.candidate_purge_org(uuid) from public, anon, authenticated;
notify pgrst, 'reload schema';
commit;
