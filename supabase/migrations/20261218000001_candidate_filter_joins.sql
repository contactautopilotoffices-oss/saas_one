-- Match pages and counts without rejoining the same person seven times per application.
begin;
set local lock_timeout = '2s';

do $$
declare
  projection text;
begin
  -- Some installations added resume_sourced_roles before the two role-search columns.
  select string_agg(quote_ident(attname), ', ' order by attnum) into projection
  from pg_attribute where attrelid = 'public.candidate_filter_records'::regclass
    and attnum > 0 and not attisdropped;
  if not exists (select from pg_attribute where attrelid = 'public.candidate_filter_records'::regclass
                 and attname = 'sourced_roles' and not attisdropped) then
    projection := projection || ', sourced_roles, search_sourced_roles';
  end if;

  execute format($view$
    create or replace view public.candidate_filter_records with (security_invoker = true) as
    select %s from (
      select r.*, nullif(array_to_string(r.sourced_roles, chr(10)), '') as search_sourced_roles
      from (
        select a.id, a.organization_id, a.candidate_id, a.sheet_id, s.name as sheet_name, a.source_row,
          c.full_name, c.email, c.phone, c.current_organization, c.current_designation, c.location,
          c.total_exp_months, a.role, a.candidate_source, a.sourcing_date,
          case when 'relevant_exp_months' = any(c.identity_locked_fields) then c.relevant_exp_months
            else coalesce(c.relevant_exp_months, a.relevant_exp_months) end as relevant_exp_months,
          case when 'notice_period_days' = any(c.identity_locked_fields) then c.notice_period_days
            else coalesce(c.notice_period_days, a.notice_period_days) end as notice_period_days,
          case when 'current_inhand' = any(c.identity_locked_fields) then c.current_inhand
            else coalesce(c.current_inhand, a.current_inhand) end as current_inhand,
          case when 'expected_inhand' = any(c.identity_locked_fields) then c.expected_inhand
            else coalesce(c.expected_inhand, a.expected_inhand) end as expected_inhand,
          a.remark, a.status, a.embedding is not null as indexed, a.created_at, a.updated_at, a.deleted_at,
          (a.sheet_id is null or (s.deleted_at is null and s.status = 'ready')) as sheet_live,
          concat_ws(' ', lower(concat_ws(' ', c.full_name, c.email, c.phone, c.current_organization,
            c.current_designation, c.location, a.role, a.candidate_source, a.remark, c.industry,
            c.ug_qualification, c.pg_qualification, c.ppg_qualification, c.institute,
            array_to_string(c.skills, ' '), c.resume_summary)),
            (select string_agg(k.value, ' ') from public.candidate_contact_keys k
              where k.organization_id = a.organization_id and k.candidate_id = c.id),
            c.profile_data::text, (select pt.body from public.candidate_profile_text pt
              where pt.organization_id = a.organization_id and pt.candidate_id = c.id)) as lookup_text,
          c.industry, c.preferred_locations, lower(array_to_string(c.preferred_locations, ' | ')) as preferred_text,
          c.ug_qualification, c.pg_qualification, c.ppg_qualification, c.institute, c.education_type,
          c.degree_year, c.career_break, c.defence_background, a.serving_notice,
          exists (select from public.candidate_resume_files f where f.candidate_id = c.id
            and f.organization_id = a.organization_id and f.status = 'ready') as has_resume,
          c.skills, c.past_companies, c.resume_summary, c.resume_fts, c.blacklisted_at is not null as blacklisted,
          c.alternate_phone, c.state, c.willing_to_relocate, c.certifications, c.date_of_birth, c.last_working_day,
          c.current_ctc, c.expected_ctc, c.last_contacted_at, a.legacy_notes,
          (c.phone_key is null and c.email_key is null) as incomplete,
          array(select m.position_id from public.candidate_position_members m
            where m.organization_id = a.organization_id and m.candidate_id = c.id) as applied_position_ids,
          coalesce(u.full_name, 'System') as updated_by_name,
          exists (select from public.recruitment_applications j
            where j.organization_id = a.organization_id and j.candidate_id = c.id) as has_job_application,
          (select string_agg(btrim(f.sourced_role), chr(10)) from public.candidate_resume_files f
            where f.organization_id = a.organization_id and f.candidate_id = c.id
            and f.status = 'ready' and f.sourced_role is not null) as resume_sourced_roles,
          array_remove(array_prepend(a.role, array(select distinct f.sourced_role from public.candidate_resume_files f
            where f.organization_id = a.organization_id and f.candidate_id = c.id
            and f.status = 'ready' and f.sourced_role is not null)), null) as sourced_roles
        from public.candidate_applications a
        join public.candidates c on c.id = a.candidate_id and c.organization_id = a.organization_id
        left join public.candidate_sheets s on s.id = a.sheet_id
        left join public.users u on u.id = case when c.updated_at > a.updated_at then coalesce(c.updated_by, c.created_by)
          else coalesce(a.updated_by, a.created_by, c.updated_by, c.created_by) end
        where c.removed_at is null and c.removal_completed_at is null
          and c.do_not_contact_at is null and c.merged_into is null
      ) r
    ) records
  $view$, projection);
end $$;

notify pgrst, 'reload schema';
commit;
