alter table public.candidate_resume_files
  add column referrer_id uuid references public.employee_profiles(id) on delete set null;

notify pgrst, 'reload schema';
