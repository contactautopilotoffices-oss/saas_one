-- Read-only check for 20261129000007. Counts conflicting groups without returning contact details.
with duplicate_groups as (
  select 'email_key' as contact, count(*) as groups
  from (select 1 from public.candidates where email_key is not null
        group by organization_id, email_key having count(*) > 1) duplicates
  union all
  select 'phone_key', count(*)
  from (select 1 from public.candidates where phone_key is not null
        group by organization_id, phone_key having count(*) > 1) duplicates
),
index_checks as (
  select expected.name as component,
    coalesce(i.indisunique and i.indisvalid and i.indisready and i.indislive
      and i.indrelid = 'public.candidates'::regclass and i.indnkeyatts = 2
      and pg_get_indexdef(i.indexrelid, 1, true) = 'organization_id'
      and pg_get_indexdef(i.indexrelid, 2, true) = expected.contact
      and regexp_replace(lower(pg_get_expr(i.indpred, i.indrelid)), '[[:space:]()]', '', 'g')
        = expected.contact || 'isnotnull', false) as completed,
    named.object_id is not null as name_in_use,
    duplicates.groups as duplicate_groups
  from (values ('candidates_unique_email', 'email_key'), ('candidates_unique_phone', 'phone_key')) expected(name, contact)
  cross join lateral (select to_regclass('public.' || expected.name) as object_id) named
  left join pg_index i on i.indexrelid = named.object_id
  join duplicate_groups duplicates on duplicates.contact = expected.contact
),
column_checks as (
  select expected.relation || '.' || expected.column_name as component,
    coalesce(format_type(a.atttypid, a.atttypmod) = expected.column_type, false) as completed,
    a.attname is not null or to_regclass('public.' || expected.relation) is null as conflict,
    null::bigint as duplicate_groups
  from (values ('recruitment_audit_log', 'ip', 'inet'),
               ('candidate_resume_files', 'extraction_confirmed_at', 'timestamp with time zone'),
               ('candidate_records', 'updated_by_name', 'text'),
               ('candidate_filter_records', 'updated_by_name', 'text')) expected(relation, column_name, column_type)
  left join pg_attribute a on a.attrelid = to_regclass('public.' || expected.relation)
    and a.attname = expected.column_name and not a.attisdropped
),
checks as (
  select component, completed, name_in_use as conflict, duplicate_groups from index_checks
  union all
  select component, completed, conflict, duplicate_groups from column_checks
)
select component, completed, duplicate_groups,
  case
    when completed then 'Already installed'
    when conflict then 'Review schema conflict before retrying'
    when duplicate_groups > 0 then 'Review duplicate contacts before creating the index'
    else 'Safe repair can add this'
  end as next_step
from checks
order by completed, component;
