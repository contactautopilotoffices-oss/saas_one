-- Moving candidate_profile_values already refreshes both search rows via the statement trigger.
do $$
declare
  definition text := pg_get_functiondef('public.candidate_merge_identity(uuid,uuid,uuid,uuid)'::regprocedure);
  marker constant text := 'and c.relname not in (''candidates'',''candidate_contact_keys''';
begin
  if strpos(definition, '''candidate_profile_text''') > 0 then return; end if;
  if strpos(definition, marker) = 0 then
    raise exception 'Unexpected candidate merge function definition';
  end if;
  execute replace(definition, marker, marker || ',''candidate_profile_text''');
end $$;
