-- Owner 2026-12-16 (slow Candidates page, "server took too long"): measured on live data, half of every keyword
-- search went into rebuilding each candidate's extra profile details for every row on every search. The views
-- candidate_records and candidate_filter_records build lookup_text with
--   (select string_agg(v.value::text, ' ') from candidate_profile_values v where <same candidate>)
-- which reads ~26 rows per candidate (105k rows, 62 MB) each time: ~210 ms of a ~420 ms search on a quiet database,
-- and far more when it is busy (recruitment_candidate_page averaged 1.27 s, up to the 8 s timeout).
--
-- That text now lives in candidate_profile_text, one row per candidate, kept current by triggers on
-- candidate_profile_values, and the views read the one row. Search results are unchanged (same text; only the
-- order of the joined values may differ, which an "contains" search does not depend on).
-- Access is the same as candidate_profile_values: service_role only.
-- No existing data changes. Rollback: re-run the view block of 20261129000016_candidate_enrichment.sql with the
-- original sub-select (or replace "pt.body ... candidate_profile_text pt" back), then drop the triggers and table.
begin;

create table if not exists public.candidate_profile_text(
  organization_id uuid not null,
  candidate_id uuid not null references public.candidates(id) on delete cascade,
  body text not null,
  primary key (organization_id, candidate_id)
);
alter table public.candidate_profile_text enable row level security;
revoke all on public.candidate_profile_text from public, anon, authenticated;
grant select, insert, update, delete on public.candidate_profile_text to service_role;

-- Recompute the text for the given candidates. Each candidate is locked first (in a fixed order, so two writers
-- cannot deadlock), so the read below sees every committed change and two writers cannot overwrite each other.
create or replace function public.candidate_profile_text_refresh(p_keys jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare lk record;
begin
  for lk in select distinct (e->>'o')::uuid o, (e->>'c')::uuid c from jsonb_array_elements(p_keys) e order by 1, 2 loop
    perform pg_advisory_xact_lock(hashtextextended('candidate_profile_text:' || lk.o || ':' || lk.c, 0));
  end loop;
  with keys as (
    select distinct (e->>'o')::uuid organization_id, (e->>'c')::uuid candidate_id from jsonb_array_elements(p_keys) e
  ), fresh as (
    select k.organization_id, k.candidate_id,
      (select string_agg(v.value::text, ' ' order by v.id) from candidate_profile_values v
        where v.organization_id = k.organization_id and v.candidate_id = k.candidate_id) body
    from keys k
  ), gone as (
    delete from candidate_profile_text t using fresh f
    where t.organization_id = f.organization_id and t.candidate_id = f.candidate_id and f.body is null
  )
  insert into candidate_profile_text(organization_id, candidate_id, body)
  select f.organization_id, f.candidate_id, f.body from fresh f
  where f.body is not null and exists(select 1 from candidates c where c.id = f.candidate_id)
  on conflict (organization_id, candidate_id) do update set body = excluded.body;
end $$;
revoke all on function public.candidate_profile_text_refresh(jsonb) from public, anon, authenticated;

create or replace function public.candidate_profile_text_sync() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform candidate_profile_text_refresh(coalesce((
    select jsonb_agg(distinct jsonb_build_object('o', organization_id, 'c', candidate_id)) from changed), '[]'::jsonb));
  return null;
end $$;

create or replace function public.candidate_profile_text_sync_update() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform candidate_profile_text_refresh(coalesce((
    select jsonb_agg(distinct jsonb_build_object('o', organization_id, 'c', candidate_id))
    from (select organization_id, candidate_id from changed union select organization_id, candidate_id from changed_old) k), '[]'::jsonb));
  return null;
end $$;
revoke all on function public.candidate_profile_text_sync(), public.candidate_profile_text_sync_update() from public, anon, authenticated;

drop trigger if exists candidate_profile_text_insert on public.candidate_profile_values;
create trigger candidate_profile_text_insert after insert on public.candidate_profile_values
  referencing new table as changed for each statement execute function public.candidate_profile_text_sync();
drop trigger if exists candidate_profile_text_delete on public.candidate_profile_values;
create trigger candidate_profile_text_delete after delete on public.candidate_profile_values
  referencing old table as changed for each statement execute function public.candidate_profile_text_sync();
drop trigger if exists candidate_profile_text_update on public.candidate_profile_values;
create trigger candidate_profile_text_update after update on public.candidate_profile_values
  referencing old table as changed_old new table as changed for each statement execute function public.candidate_profile_text_sync_update();

-- Fill it once. Writes are held for the moment this takes (about a second) so nothing is missed.
lock table public.candidate_profile_values in share row exclusive mode;
insert into public.candidate_profile_text(organization_id, candidate_id, body)
select v.organization_id, v.candidate_id, string_agg(v.value::text, ' ' order by v.id)
from public.candidate_profile_values v join public.candidates c on c.id = v.candidate_id
group by v.organization_id, v.candidate_id
on conflict (organization_id, candidate_id) do update set body = excluded.body;

-- Point both views at the stored text. Every other part of each view is kept exactly as it is now.
do $$
declare
  name text;
  definition text;
  pattern constant text := $re$\(\s*SELECT\s+string_agg\(v\.value::text,\s*' '::text\)\s+AS\s+string_agg\s+FROM\s+(public\.)?candidate_profile_values\s+v\s+WHERE\s+v\.organization_id\s*=\s*f\.organization_id\s+AND\s+v\.candidate_id\s*=\s*f\.candidate_id\s*\)$re$;
begin
  foreach name in array array['candidate_records', 'candidate_filter_records'] loop
    definition := rtrim(pg_get_viewdef(('public.' || name)::regclass, true), E'; \n');
    if strpos(definition, 'candidate_profile_text') > 0 then continue; end if;
    if regexp_count(definition, pattern, 1, 'i') <> 1 then
      raise exception 'View % does not have the expected profile-values sub-select; nothing was changed', name;
    end if;
    definition := regexp_replace(definition, pattern,
      '(SELECT pt.body FROM public.candidate_profile_text pt WHERE pt.organization_id = f.organization_id AND pt.candidate_id = f.candidate_id)', 'i');
    execute 'create or replace view public.' || quote_ident(name) || ' with (security_invoker=true) as ' || definition;
  end loop;
end $$;

notify pgrst, 'reload schema';
commit;
