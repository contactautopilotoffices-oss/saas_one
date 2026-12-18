-- Scope dashboard visibility to the assignee who dismissed the card, even if it is later reassigned.
alter table public.recruitment_scorecards add column if not exists dashboard_dismissed_by uuid;
