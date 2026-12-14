alter table public.candidate_position_members
  add column if not exists screening_checklist jsonb,
  add column if not exists screening_version integer not null default 0,
  add column if not exists screening_completed_at timestamptz;
