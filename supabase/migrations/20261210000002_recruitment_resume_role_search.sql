begin;

-- Derive the tags from the current file links so retagging or unlinking takes effect immediately.
do $$
declare definition text;
begin
  if not exists (select 1 from pg_attribute where attrelid = 'public.candidate_filter_records'::regclass
                 and attname = 'search_sourced_roles' and not attisdropped) then
    definition := rtrim(pg_get_viewdef('public.candidate_filter_records'::regclass, true), E'; \n');
    execute format($view$
      create or replace view public.candidate_filter_records with (security_invoker=true) as
      select tagged.*, nullif(array_to_string(tagged.sourced_roles, E'\n'), '') as search_sourced_roles
      from (
        select rec.*, array_remove(array_prepend(rec.role, array(
          select distinct f.sourced_role from public.candidate_resume_files f
          where f.organization_id = rec.organization_id and f.candidate_id = rec.candidate_id
            and f.status = 'ready' and f.sourced_role is not null
        )), null) as sourced_roles
        from (%s) rec
      ) tagged
    $view$, definition);
  end if;
end;
$$;

-- Keep the existing RPC filter format (including saved searches and queued match jobs).
do $$
declare
  definition text := pg_get_functiondef('public.recruitment_filter_sql(jsonb)'::regprocedure);
  marker text := '  case op';
begin
  if strpos(definition, 'search_sourced_roles') = 0 then
    if strpos(definition, marker) = 0 then raise exception 'Unrecognized recruitment filter definition'; end if;
    execute replace(definition, marker,
      '  if col = ''role'' and op in (''ilike'', ''is'') then col := ''search_sourced_roles''; end if;' || chr(10) || marker);
  end if;
end;
$$;

create or replace function public.recruitment_sourced_role_options(p_org uuid, p_text text, p_limit integer)
returns table(text text, count bigint)
language sql stable security invoker set search_path = public as $$
  select min(label), count(distinct r.candidate_id)
  from public.candidate_filter_records r cross join lateral unnest(r.sourced_roles) as labels(label)
  where r.organization_id = p_org and r.sheet_live and r.deleted_at is null and not r.blacklisted
    and btrim(label) <> '' and strpos(lower(label), lower(p_text)) > 0
  group by lower(label)
  order by starts_with(lower(label), lower(p_text)) desc, count(distinct r.candidate_id) desc, lower(label)
  limit greatest(1, least(p_limit, 200));
$$;

revoke all on function public.recruitment_sourced_role_options(uuid,text,integer) from public, anon, authenticated;
grant execute on function public.recruitment_sourced_role_options(uuid,text,integer) to service_role;
notify pgrst, 'reload schema';
commit;
