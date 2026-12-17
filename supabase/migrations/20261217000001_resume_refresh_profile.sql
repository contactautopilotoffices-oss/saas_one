-- Owner 2026-12-17: "Update resume" in a candidate's Resume tab. A file HR uploads there is the person's new CV, so
-- when its details are read they refresh the profile (title, company, experience, education and the rest overwrite
-- the old values), where any other resume only fills fields that are still empty. Locked fields stay as they are.
-- No existing data changes: every stored file keeps false. Rollback: drop the column (the app reads it as false
-- when it is missing).
begin;

alter table public.candidate_resume_files
  add column if not exists refresh_profile boolean not null default false;

notify pgrst, 'reload schema';
commit;
