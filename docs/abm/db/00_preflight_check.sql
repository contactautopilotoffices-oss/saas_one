-- READ ONLY. Run this on saas_one BEFORE the migration.
-- Any row returned = a name the migration would touch that already exists.
select 'TABLE'    as kind, c.relname as name
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind='r' and c.relname in ('abm_leads','abm_dnc','abm_events')
union all
select 'VIEW', c.relname
  from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind='v' and c.relname like 'v\_abm\_%'
union all
select 'FUNCTION', p.proname
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname like 'abm\_%'
union all
select 'ENUM TYPE', t.typname
  from pg_type t join pg_namespace n on n.oid=t.typnamespace
 where n.nspname='public' and t.typtype='e'
   and t.typname in ('abm_score','abm_persona','abm_stage','abm_intent','abm_channel')
union all
select 'MISSING DEP', 'organizations table not found'
 where not exists (select 1 from information_schema.tables
                   where table_schema='public' and table_name='organizations')
order by 1,2;
