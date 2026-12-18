begin;

-- 20261214000003 rewrote recruitment_filter_sql to allow resume_sourced_roles, and dropped the line 20261210000002 had
-- added: the role filter also matches the designations tagged on a candidate's uploaded resumes. Put that line back.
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

notify pgrst, 'reload schema';
commit;
