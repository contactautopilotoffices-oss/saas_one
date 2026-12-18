-- Owner 2026-12-17 (interview clashes): every interview was counted as 60 minutes when checking for clashes, so a
-- 30-minute call blocked a whole hour and a 2-hour one could be double-booked in its second hour. The scheduler now
-- asks for the planned length (start, end and length are linked in the form), stored here, and the clash check uses
-- the real start to end. The length is only the plan: nothing closes the call when it runs over.
-- Existing interviews keep null, read as 60 minutes, exactly as before. Rollback: drop the column.
begin;

alter table public.recruitment_interviews
  add column if not exists duration_minutes integer
    check (duration_minutes is null or duration_minutes between 5 and 480);

notify pgrst, 'reload schema';
commit;
