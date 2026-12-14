begin;

-- Keep the current visibility rules and one search row per candidate application.
do $$
declare view_name text; definition text;
begin
  foreach view_name in array array['candidate_records', 'candidate_filter_records'] loop
    if exists (select from information_schema.columns where table_schema = 'public'
      and table_name = view_name and column_name = 'resume_sourced_roles') then continue; end if;
    definition := rtrim(pg_get_viewdef(('public.' || view_name)::regclass, true), E'; \n');
    execute format($view$
      create or replace view public.%I with (security_invoker = true) as
      select r.*, (select string_agg(btrim(f.sourced_role), chr(10)) from public.candidate_resume_files f
        where f.organization_id = r.organization_id and f.candidate_id = r.candidate_id
          and f.status = 'ready' and f.sourced_role is not null) as resume_sourced_roles
      from (%s) r
    $view$, view_name, definition);
  end loop;
end $$;

create or replace function public.recruitment_resume_role_options(p_org uuid, p_query text, p_limit integer)
returns table(text text, kind text, count bigint)
language sql stable set search_path = public as $$
  select min(btrim(f.sourced_role)), 'Designation'::text, count(distinct f.candidate_id)
  from public.candidate_resume_files f
  join (select distinct r.candidate_id from public.candidate_filter_records r
    where r.organization_id = p_org and r.sheet_live and r.deleted_at is null and not r.blacklisted) visible
    on visible.candidate_id = f.candidate_id
  where f.organization_id = p_org and f.status = 'ready' and nullif(btrim(f.sourced_role), '') is not null
    and strpos(lower(f.sourced_role), lower(p_query)) > 0
  group by lower(btrim(f.sourced_role))
  order by 3 desc, 1 limit greatest(1, least(200, p_limit));
$$;

revoke all on function public.recruitment_resume_role_options(uuid,text,integer) from public, anon, authenticated;
grant execute on function public.recruitment_resume_role_options(uuid,text,integer) to service_role;

create or replace function public.recruitment_filter_sql(p_filter jsonb)
returns text language plpgsql immutable set search_path = public as $$
declare
  col text := p_filter->>'column';
  op text := p_filter->>'op';
  val text := p_filter->>'value';
  items text;
begin
  if op in ('or', 'and') then
    select string_agg(public.recruitment_filter_sql(value), ' ' || op || ' ')
      into items from jsonb_array_elements(p_filter->'terms');
    return '(' || coalesce(items, case when op = 'and' then 'true' else 'false' end) || ')';
  end if;
  if col is null or col not in (
    'resume_sourced_roles', 'sheet_live', 'sheet_id', 'deleted_at', 'blacklisted', 'incomplete', 'phone', 'email', 'role', 'status',
    'current_designation', 'current_organization', 'candidate_source', 'last_contacted_at', 'applied_position_ids',
    'lookup_text', 'resume_fts', 'location', 'state', 'preferred_text', 'willing_to_relocate', 'total_exp_months',
    'relevant_exp_months', 'notice_period_days', 'serving_notice', 'current_inhand', 'expected_inhand', 'current_ctc',
    'expected_ctc', 'industry', 'sourcing_date', 'ug_qualification', 'pg_qualification', 'ppg_qualification',
    'institute', 'education_type', 'degree_year', 'career_break', 'defence_background', 'has_resume'
  ) then raise exception 'Invalid candidate filter column' using errcode = '22023'; end if;

  case op
    when 'eq' then return format('%I = %L', col, val);
    when 'neq' then return format('%I <> %L', col, val);
    when 'gte' then return format('%I >= %L', col, val);
    when 'lte' then return format('%I <= %L', col, val);
    when 'lt' then return format('%I < %L', col, val);
    when 'ilike' then return format('%I ilike %L', col, val);
    when 'not.ilike' then return format('%I not ilike %L', col, val);
    when 'phfts' then return format('%I @@ phraseto_tsquery(''english'', %L)', col, val);
    when 'not.phfts' then return format('not (%I @@ phraseto_tsquery(''english'', %L))', col, val);
    when 'is', 'not.is' then
      val := coalesce(val, 'null');
      if val in ('null', 'true', 'false') then
        return format('%I is %s%s', col, case when op = 'not.is' then 'not ' else '' end, val);
      end if;
    when 'in', 'not.in', 'cs' then
      select string_agg(quote_literal(value), ',') into items from jsonb_array_elements_text(p_filter->'value');
      if op = 'cs' and col = 'applied_position_ids' then return format('%I @> array[%s]::uuid[]', col, items); end if;
      if op in ('in', 'not.in') and items is not null then
        return format('%I %sin (%s)', col, case when op = 'not.in' then 'not ' else '' end, items);
      end if;
    else null;
  end case;
  raise exception 'Invalid candidate filter operator' using errcode = '22023';
end;
$$;

notify pgrst, 'reload schema';
commit;
