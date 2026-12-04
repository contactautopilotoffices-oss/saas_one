begin;

do $$
declare
  definition text := pg_get_functiondef('public.recruitment_remove_candidate(uuid,uuid,uuid,text,jsonb)'::regprocedure);
  document_query constant text := 'union select ''candidate-resumes'', file_path from recruitment_documents where organization_id = p_org and candidate_id = p_candidate';
  storage_query constant text := document_query || ' and file_path <> ''pending''';
begin
  if strpos(definition, storage_query) > 0 then return; end if;
  if strpos(definition, document_query) = 0 then
    raise exception 'Cannot find the document storage query in recruitment_remove_candidate';
  end if;
  -- Pending document rows have no stored file and are still deleted when removal finishes.
  execute replace(definition, document_query, storage_query);
end;
$$;

commit;
