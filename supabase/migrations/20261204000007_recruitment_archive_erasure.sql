begin;

-- Allow deliberate manual re-adds after erasure while keeping references that block stale imports.
create or replace function public.recruitment_release_manual_identity() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  delete from candidate_identity_sources
  where organization_id = new.organization_id and candidate_id = new.id and source = 'manual';
  return new;
end;
$$;

drop trigger if exists recruitment_release_manual_identity on public.candidates;
create trigger recruitment_release_manual_identity after update of removal_completed_at on public.candidates
for each row when (old.removal_completed_at is null and new.removal_completed_at is not null)
execute function public.recruitment_release_manual_identity();

delete from public.candidate_identity_sources source using public.candidates person
where source.organization_id = person.organization_id and source.candidate_id = person.id
  and source.source = 'manual' and person.removal_completed_at is not null;

create or replace function public.recruitment_begin_archived_erasure(p_org uuid, p_record uuid, p_actor uuid, p_actor_name text)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare
  person candidates%rowtype;
  candidate uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('candidate-identity:' || p_org::text, 0));
  select candidate_id into candidate from candidate_applications
    where organization_id = p_org and id = p_record;
  -- Direct erasure can hold this row while it waits on the identity lock.
  select * into person from candidates
    where organization_id = p_org and id = candidate_canonical_id(p_org, candidate) for update nowait;
  if not found then
    raise exception using errcode = 'P4040', message = 'The candidate record was not found.';
  end if;
  if person.removed_at is null and (
    exists (select 1 from candidate_applications where organization_id = p_org and id = p_record and deleted_at is null)
    or exists (select 1 from candidate_records where organization_id = p_org and candidate_id = person.id and sheet_live and deleted_at is null)
  ) then
    raise exception using errcode = 'P4090', message = 'This candidate still has an active record. Archive their active records before erasing.';
  end if;
  return jsonb_build_object('candidateId', person.id, 'start',
    recruitment_remove_candidate(p_org, person.id, p_actor, p_actor_name));
exception when lock_not_available then
  raise exception using errcode = 'P4090', message = 'This candidate is being updated. Wait a moment before retrying erasure.';
end;
$$;

revoke execute on function public.recruitment_begin_archived_erasure(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.recruitment_begin_archived_erasure(uuid, uuid, uuid, text) to service_role;

-- Serialize restore with erasure so an archived record cannot be restored mid-removal.
create or replace function public.recruitment_guard_candidate_restore() returns trigger
language plpgsql set search_path = public, pg_temp as $$
declare
  removed timestamptz;
begin
  select removed_at into removed from candidates where organization_id = new.organization_id and id = new.candidate_id for share nowait;
  if removed is not null then
    raise exception using errcode = 'P4090', message = 'Erasure has started for this candidate. Use Finish removal.';
  end if;
  return new;
exception when lock_not_available then
  raise exception using errcode = 'P4090', message = 'This candidate is being updated. Wait a moment before retrying Restore.';
end;
$$;

drop trigger if exists recruitment_guard_candidate_restore on public.candidate_applications;
create trigger recruitment_guard_candidate_restore before update of deleted_at on public.candidate_applications
for each row when (old.deleted_at is not null and new.deleted_at is null)
execute function public.recruitment_guard_candidate_restore();

-- Keep audit references while removing erased profiles from the candidate lists.
do $$
declare
  view_name text;
  definition text;
begin
  foreach view_name in array array['candidate_records', 'candidate_filter_records'] loop
    definition := rtrim(pg_get_viewdef(('public.' || view_name)::regclass, true), E'; \n');
    if strpos(definition, 'erased.removal_completed_at') > 0 then continue; end if;
    execute format('create or replace view public.%I with (security_invoker = true) as
      select record.* from (%s) record where not exists (
        select 1 from public.candidates erased where erased.id = record.candidate_id
        and erased.organization_id = record.organization_id and erased.removal_completed_at is not null
      )', view_name, definition);
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
