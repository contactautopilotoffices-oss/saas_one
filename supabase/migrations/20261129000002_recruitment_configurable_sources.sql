-- Category IDs stay stable; HR's configured lists are validated by the server.
begin;
alter table public.candidate_sheets drop constraint if exists candidate_sheets_source_kind_check;
alter table public.candidate_sheets add constraint candidate_sheets_source_kind_check
  check (source_kind is null or source_kind ~ '^[a-z][a-z0-9_]{0,39}$');
alter table public.candidate_resume_files drop constraint if exists candidate_resume_files_source_kind_check;
alter table public.candidate_resume_files add constraint candidate_resume_files_source_kind_check
  check (source_kind is null or source_kind ~ '^[a-z][a-z0-9_]{0,39}$');
alter table public.recruitment_job_postings drop constraint if exists recruitment_job_postings_channel_check;
alter table public.recruitment_job_postings add constraint recruitment_job_postings_channel_check
  check (channel ~ '^[a-z][a-z0-9_]{0,39}$');
alter table public.recruitment_job_postings add column if not exists channel_label text;
notify pgrst, 'reload schema';
commit;
