begin;

alter table public.candidate_positions
  add column database_searched_at timestamptz,
  add column database_searched_by uuid references auth.users(id) on delete set null,
  add column database_match_count integer check (database_match_count >= 0),
  add column sourcing_completed_at timestamptz,
  add column sourcing_completed_by uuid references auth.users(id) on delete set null,
  add constraint candidate_positions_sourcing_requires_search
    check (sourcing_completed_at is null or database_searched_at is not null);

create table public.recruitment_job_postings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  position_id uuid not null references public.candidate_positions(id) on delete cascade,
  channel text not null check (channel in ('careers', 'job_portal', 'referral', 'consultant', 'other')),
  channel_detail text check (length(channel_detail) <= 150),
  posted_at timestamptz not null,
  post_url text check (length(post_url) <= 2000),
  post_text text not null check (length(trim(post_text)) between 1 and 20000),
  jd_id uuid references public.candidate_jds(id) on delete set null,
  jd_version integer check (jd_version >= 1),
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_at timestamptz not null default now()
);
create index recruitment_job_postings_position on public.recruitment_job_postings (organization_id, position_id, posted_at);
create unique index recruitment_job_postings_once on public.recruitment_job_postings
  (position_id, channel, coalesce(channel_detail, ''), posted_at, md5(coalesce(post_url, '')));
alter table public.recruitment_job_postings enable row level security;
revoke all on public.recruitment_job_postings from anon, authenticated;
grant select, insert on public.recruitment_job_postings to service_role;

alter table public.recruitment_application_links
  add column posting_source text check (posting_source is null or
    (kind = 'open' and position_id is not null and length(posting_source) between 1 and 180));
drop index public.recruitment_application_links_open;
create unique index recruitment_application_links_open on public.recruitment_application_links
  (organization_id, coalesce(position_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(posting_source, ''))
  where kind = 'open' and disabled_at is null;

create table public.recruitment_monthly_reports (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  report jsonb not null,
  generated_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  primary key (organization_id, month)
);
alter table public.recruitment_monthly_reports enable row level security;
revoke all on public.recruitment_monthly_reports from anon, authenticated;
grant select, insert, update on public.recruitment_monthly_reports to service_role;

-- Attribute a pipeline entry to the profile and source available when it entered.
alter table public.candidate_position_members add column entry_source text;
alter table public.candidate_position_members add column from_existing_database boolean;

create function public.recruitment_capture_pipeline_source() returns trigger
language plpgsql set search_path = public as $$
begin
  select nullif(trim(a.candidate_source), ''),
    coalesce(new.from_existing_database, c.created_at < p.created_at and not exists (
      select 1 from public.recruitment_applications applied
      join public.recruitment_application_links link on link.id = applied.link_id and link.organization_id = applied.organization_id
      where applied.organization_id = new.organization_id and applied.application_id = a.id and link.kind = 'open'
    ))
    into new.entry_source, new.from_existing_database
  from public.candidate_positions p
  join public.candidates c on c.id = new.candidate_id and c.organization_id = p.organization_id
  left join public.candidate_applications a on a.id = new.application_id and a.organization_id = p.organization_id
  where p.id = new.position_id and p.organization_id = new.organization_id;
  return new;
end;
$$;

create trigger recruitment_capture_pipeline_source before insert on public.candidate_position_members
for each row execute function public.recruitment_capture_pipeline_source();

create view public.recruitment_report_entries with (security_invoker = true) as
select m.id, m.organization_id, m.position_id, m.candidate_id, m.added_at, m.deleted_at, m.stage, m.stage_changed_at, m.remark,
  coalesce(m.entry_source, case when m.from_existing_database is null then nullif(trim(a.candidate_source), '') end, 'Not recorded') as source,
  coalesce(m.from_existing_database, c.created_at < p.created_at, false) as reused
from public.candidate_position_members m
join public.candidate_positions p on p.id = m.position_id and p.organization_id = m.organization_id
join public.candidates c on c.id = m.candidate_id and c.organization_id = m.organization_id
left join public.candidate_applications a on a.id = m.application_id and a.organization_id = m.organization_id
where c.removed_at is null and p.deleted_at is null;

revoke all on public.recruitment_report_entries from anon, authenticated;
grant select on public.recruitment_report_entries to service_role;

commit;
