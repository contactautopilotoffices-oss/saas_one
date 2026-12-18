begin;

-- Agent pulse rollup (16 Dec 2026). GET /api/agents/pulse is polled every minute by every open screen that shows an
-- agent strip. It used to read the whole 7-day run window (about 13,000 rows, in 1000-row pages, outcome and error text
-- included) only to count runs per agent and pick each agent's latest run. pg_stat_statements showed that read at
-- 1.9 s per call. This function does the same counting inside the database and returns one row per (agent, module).
--
-- SECURITY INVOKER on purpose: it runs as the caller, so oem_agent_runs row security applies exactly as it does to the
-- direct select it replaces. The route falls back to the old read if this function is missing, so the code can ship
-- before this script is run.
--
-- Uses idx_oem_runs_org_started (organization_id, started_at desc) and idx_oem_runs_module
-- (organization_id, module, started_at desc), both already present.
create or replace function public.oem_agent_pulse_rollup(
    p_org uuid,
    p_since timestamptz,
    p_until timestamptz,
    p_today timestamptz,
    p_module text default null
)
returns table (
    agent_key text,
    module text,
    runs_window bigint,
    runs_today bigint,
    failures_today bigint,
    last_run_at timestamptz,
    last_status text,
    last_outcome text
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
    with w as (
        select r.id, r.agent_key, r.module, r.status, r.started_at
        from public.oem_agent_runs r
        where r.organization_id = p_org
          and r.started_at >= p_since
          and r.started_at <= p_until
          and (p_module is null or r.module = p_module)
    ),
    agg as (
        select w.agent_key, w.module,
               count(*) as runs_window,
               count(*) filter (where w.started_at >= p_today) as runs_today,
               count(*) filter (where w.started_at >= p_today and w.status in ('failed', 'timeout')) as failures_today
        from w
        group by w.agent_key, w.module
    ),
    latest as (
        -- Newest run per (agent, module); id breaks started_at ties, as the paged read did.
        select distinct on (w.agent_key, w.module) w.agent_key, w.module, w.id, w.started_at, w.status
        from w
        order by w.agent_key, w.module, w.started_at desc, w.id desc
    )
    select a.agent_key, a.module, a.runs_window, a.runs_today, a.failures_today,
           l.started_at, l.status,
           -- Same rule as the route's `outcome_summary || error || null`: an empty string counts as missing.
           -- The text columns are read only for the latest run of each group.
           coalesce(nullif(r.outcome_summary, ''), nullif(r.error, '')) as last_outcome
    from agg a
    join latest l on l.agent_key = a.agent_key and l.module is not distinct from a.module
    join public.oem_agent_runs r on r.id = l.id;
$$;

revoke all on function public.oem_agent_pulse_rollup(uuid, timestamptz, timestamptz, timestamptz, text) from public, anon;
grant execute on function public.oem_agent_pulse_rollup(uuid, timestamptz, timestamptz, timestamptz, text) to authenticated, service_role;

commit;
