begin;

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
    'sheet_live', 'sheet_id', 'deleted_at', 'blacklisted', 'incomplete', 'phone', 'email', 'role', 'status',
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

create or replace function public.recruitment_candidate_matches(
  p_org uuid, p_filters jsonb, p_sort text, p_ascending boolean
) returns table(id uuid, candidate_id uuid, ordinal bigint)
language plpgsql stable set search_path = public as $$
declare
  predicate text;
  direction text := case when p_ascending then 'asc' else 'desc' end;
begin
  predicate := public.recruitment_filter_sql(jsonb_build_object('op', 'and', 'terms', p_filters));
  if p_sort is null then
    return query execute format(
      'select null::uuid, candidate_id, 0::bigint from public.candidate_filter_records
       where organization_id = $1 and %s group by candidate_id', predicate) using p_org;
    return;
  end if;
  if p_sort not in ('sourcing_date', 'created_at', 'updated_at', 'full_name', 'total_exp_months',
    'relevant_exp_months', 'notice_period_days', 'current_ctc', 'expected_ctc', 'expected_inhand') then
    raise exception 'Invalid candidate search sort' using errcode = '22023';
  end if;
  return query execute format(
    'select m.id, m.candidate_id, row_number() over (order by m.sort_value %2$s nulls last, m.id)
       from (select distinct on (candidate_id) id, candidate_id, %1$I as sort_value
               from public.candidate_filter_records where organization_id = $1 and %3$s
               order by candidate_id, %1$I %2$s nulls last, id) m',
    p_sort, direction, predicate) using p_org;
end;
$$;

create or replace function public.recruitment_candidate_page(
  p_org uuid, p_filters jsonb, p_sort text, p_ascending boolean, p_offset int, p_limit int
) returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('total', count(*), 'ids', coalesce(
    jsonb_agg(id order by ordinal) filter (where ordinal > p_offset and ordinal <= p_offset::bigint + p_limit), '[]'::jsonb))
  from public.recruitment_candidate_matches(p_org, p_filters, case when p_limit > 0 then p_sort end, p_ascending);
$$;

create or replace function public.recruitment_queue_filtered_outreach(
  p_org uuid, p_filters jsonb, p_sort text, p_ascending boolean, p_campaign jsonb, p_expected int
) returns uuid language plpgsql set search_path = public as $$
declare
  new_campaign_id uuid;
  request_id uuid := coalesce((p_campaign->>'id')::uuid, gen_random_uuid());
  channel_count int;
  queued_count int;
  requested_channels text[] := array(select jsonb_array_elements_text(p_campaign->'channels'));
begin
  channel_count := cardinality(requested_channels);
  insert into public.recruitment_outreach_campaigns
    (id, organization_id, source, channels, position_id, whatsapp_template, email_template, mail_connection_id, total, created_by, created_by_name)
    values (request_id, p_org, 'manual', requested_channels, (p_campaign->>'position_id')::uuid, nullif(p_campaign->'whatsapp_template', 'null'),
      nullif(p_campaign->'email_template', 'null'), (p_campaign->>'mail_connection_id')::uuid,
      p_expected, (p_campaign->>'created_by')::uuid, p_campaign->>'created_by_name')
    on conflict (id) do nothing returning id into new_campaign_id;
  if not found then
    if exists (select 1 from public.recruitment_outreach_campaigns c where c.id = request_id and c.organization_id = p_org
      and c.created_by = (p_campaign->>'created_by')::uuid and c.source = 'manual'
      and c.total = p_expected and c.channels = requested_channels
      and c.whatsapp_template is not distinct from nullif(p_campaign->'whatsapp_template', 'null')
      and c.email_template is not distinct from nullif(p_campaign->'email_template', 'null')
      and c.position_id is not distinct from (p_campaign->>'position_id')::uuid
      and c.mail_connection_id is not distinct from (p_campaign->>'mail_connection_id')::uuid) then
      return request_id;
    end if;
    raise exception 'This send identifier was already used. Reopen the send dialog.' using errcode = 'PT409';
  end if;
  insert into public.recruitment_outreach_sends (organization_id, campaign_id, candidate_id, application_id, channel)
    select p_org, new_campaign_id, matched.candidate_id, matched.id, c.channel
      from public.recruitment_candidate_matches(p_org, p_filters, p_sort, p_ascending) matched
      cross join unnest(requested_channels) c(channel);
  get diagnostics queued_count = row_count;
  if channel_count * p_expected is distinct from queued_count or queued_count = 0 then
    raise exception 'The match count changed. Refresh the search before sending.' using errcode = 'PT409';
  end if;
  return new_campaign_id;
end;
$$;

create or replace function public.recruitment_outreach_counts(p_org uuid, p_campaigns uuid[])
returns table(campaign_id uuid, status text, total bigint) language sql stable set search_path = public as $$
  select s.campaign_id, s.status, count(*) from public.recruitment_outreach_sends s
    where s.organization_id = p_org and s.campaign_id = any(p_campaigns) group by s.campaign_id, s.status;
$$;

create or replace function public.recruitment_position_activity(p_org uuid, p_positions uuid[])
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(activity), '[]'::jsonb) from (
    select m.position_id, m.stage, count(*) as total from public.candidate_position_members m
      where m.organization_id = p_org and m.position_id = any(p_positions) and m.deleted_at is null
      group by m.position_id, m.stage
    union all
    select i.position_id, null, count(*) from public.recruitment_interviews i
      where i.organization_id = p_org and i.position_id = any(p_positions) and i.status = 'done'
      group by i.position_id
  ) activity;
$$;

create or replace function public.recruitment_filter_field_counts(p_org uuid)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'industry', count(industry), 'preferredLocations', count(*) filter (where preferred_text <> ''),
    'ug', count(ug_qualification), 'pg', count(pg_qualification), 'ppg', count(ppg_qualification),
    'institute', count(institute), 'educationType', count(education_type), 'degreeYear', count(degree_year),
    'careerBreak', count(career_break), 'defence', count(defence_background), 'servingNotice', count(serving_notice),
    'hasResume', count(*) filter (where has_resume)
  ) from public.candidate_filter_records where organization_id = p_org
    and sheet_live and deleted_at is null and not blacklisted;
$$;

revoke execute on function public.recruitment_filter_sql(jsonb),
  public.recruitment_candidate_matches(uuid, jsonb, text, boolean),
  public.recruitment_candidate_page(uuid, jsonb, text, boolean, int, int),
  public.recruitment_queue_filtered_outreach(uuid, jsonb, text, boolean, jsonb, int),
  public.recruitment_outreach_counts(uuid, uuid[]),
  public.recruitment_position_activity(uuid, uuid[]),
  public.recruitment_filter_field_counts(uuid) from public, anon, authenticated;
grant execute on function public.recruitment_filter_sql(jsonb),
  public.recruitment_candidate_matches(uuid, jsonb, text, boolean),
  public.recruitment_candidate_page(uuid, jsonb, text, boolean, int, int),
  public.recruitment_queue_filtered_outreach(uuid, jsonb, text, boolean, jsonb, int),
  public.recruitment_outreach_counts(uuid, uuid[]),
  public.recruitment_position_activity(uuid, uuid[]),
  public.recruitment_filter_field_counts(uuid) to service_role;

notify pgrst, 'reload schema';
commit;
