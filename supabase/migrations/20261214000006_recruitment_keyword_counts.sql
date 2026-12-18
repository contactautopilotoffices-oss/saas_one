-- Candidate Search: count every suggested keyword in ONE read of the records.
-- The app used to run one full search per suggested keyword (up to 20 at the same moment). Together they used up the
-- database, and the search HR was waiting for hit the 8 second limit ("The search took too long").
-- Adds one read-only function. Safe to re-run. The app works without it, only slower.
-- Rollback: drop function public.recruitment_keyword_counts(uuid, jsonb, text[]);
begin;

-- p_filters: the filters every record must pass, in the format of recruitment_filter_sql.
-- Returns one number per keyword, in order: the people whose own text contains it, or whose resume has it as a phrase.
-- Must match what recruitment_candidate_page finds for that keyword (lookup_text ilike, resume_fts phfts).
create or replace function public.recruitment_keyword_counts(p_org uuid, p_filters jsonb, p_keywords text[])
returns jsonb language plpgsql stable set search_path = public as $$
declare
  counts text;
  result jsonb;
begin
  if cardinality(p_keywords) > 50 then
    raise exception 'Too many keywords to count' using errcode = '22023';
  end if;
  select string_agg(format(
      'count(distinct candidate_id) filter (where strpos(words, lower(%1$L)) > 0 or resume @@ phraseto_tsquery(''english'', %1$L))',
      keyword), ', ' order by position)
    into counts from unnest(p_keywords) with ordinality as k(keyword, position);
  if counts is null then return '[]'::jsonb; end if;
  -- "offset 0" keeps the subquery separate, so each record's text is built and lowercased once, not once per keyword;
  -- "|| ''" unpacks the stored resume index once for the same reason.
  execute format(
    'select jsonb_build_array(%s) from (
       select candidate_id, lower(lookup_text) as words, resume_fts || ''''::tsvector as resume
       from public.candidate_filter_records where organization_id = $1 and %s offset 0) records',
    counts, public.recruitment_filter_sql(jsonb_build_object('op', 'and', 'terms', p_filters)))
    into result using p_org;
  return result;
end;
$$;

revoke execute on function public.recruitment_keyword_counts(uuid, jsonb, text[]) from public, anon, authenticated;
grant execute on function public.recruitment_keyword_counts(uuid, jsonb, text[]) to service_role;

notify pgrst, 'reload schema';
commit;
