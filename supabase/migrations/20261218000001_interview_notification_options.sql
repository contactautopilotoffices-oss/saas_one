alter table public.recruitment_interviews add column if not exists leadership_options jsonb;
alter table public.organization_settings add column if not exists interview_leadership_email jsonb;
alter table public.organization_settings add column if not exists interview_leadership_whatsapp text;
