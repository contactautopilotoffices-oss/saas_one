-- Owner 2026-12-16 ("server took too long", log-outs during busy spells): when the database is busy, candidate
-- searches ran up to the 8 s limit every API call has. While they wait they hold one of the database's connections,
-- and enough of them at once leaves none for logins. The two search calls now give up after 5 s instead, so a slow
-- search frees its connection sooner. On a normal day a search takes 0.1-1.5 s, well inside the limit.
--
-- The API layer (PostgREST) applies a function's own statement_timeout to the call. Only these two read-only search
-- calls are limited: recruitment_candidate_matches is left alone, because the outreach queue
-- (recruitment_queue_filtered_outreach) also uses it.
-- A search that hits the limit shows "The search took too long. Retry or narrow the filters." (existing message).
-- No data changes. Rollback: alter function ... reset statement_timeout; for each function below.
begin;

alter function public.recruitment_candidate_page(uuid, jsonb, text, boolean, integer, integer) set statement_timeout = '5s';

do $$
begin
  if to_regprocedure('public.recruitment_keyword_counts(uuid,jsonb,text[])') is not null then
    alter function public.recruitment_keyword_counts(uuid, jsonb, text[]) set statement_timeout = '5s';
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
