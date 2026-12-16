-- Owner 2026-12-16: the same 5 s limit as 20261216000006, for the Candidates list and filters that read the
-- candidate views directly through the API (GET /candidate_filter_records, GET /candidate_records).
-- A view has no settings of its own, so this uses PostgREST's per-request hook (db_pre_request): a small function
-- the API runs before each request. It only lowers the limit for read requests on those two views; every other
-- request is untouched. The project had no hook before this (checked 2026-12-16).
--
-- Note: once the hook is set, every API request calls this function. It only reads two request values and sets one.
-- Do not drop the function without first removing the hook (rollback below), or API requests will fail.
-- No data changes.
-- Rollback (run both):
--   alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
--   drop function if exists public.pgrst_request_limits();
begin;

-- No SET clause on purpose: it would undo the set_config below when the function returns.
create or replace function public.pgrst_request_limits() returns void
language plpgsql as $$
begin
  if pg_catalog.current_setting('request.method', true) in ('GET', 'HEAD')
     and pg_catalog.current_setting('request.path', true) in ('/candidate_filter_records', '/candidate_records') then
    perform pg_catalog.set_config('statement_timeout', '5s', true);
  end if;
end $$;

revoke all on function public.pgrst_request_limits() from public;
grant execute on function public.pgrst_request_limits() to anon, authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.pgrst_request_limits';
notify pgrst, 'reload config';
commit;
