alter table public.recruitment_requisitions add column good_to_have_skills text[] not null default '{}';
notify pgrst, 'reload schema';
