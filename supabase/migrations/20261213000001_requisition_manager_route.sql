begin;

alter table public.recruitment_requisitions add column if not exists approval_route jsonb;
alter table public.recruitment_requisitions drop constraint if exists recruitment_requisitions_current_level_check;
alter table public.recruitment_requisitions add constraint recruitment_requisitions_current_level_check
  check (current_level in ('manager','hod','hr_head','director'));
alter table public.recruitment_requisition_approvals drop constraint if exists recruitment_requisition_approvals_level_check;
alter table public.recruitment_requisition_approvals add constraint recruitment_requisition_approvals_level_check
  check (level in ('manager','hod','hr_head','director'));

notify pgrst, 'reload schema';
commit;
