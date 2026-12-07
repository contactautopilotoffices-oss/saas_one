begin;
alter table public.hr_forms
  add column if not exists welcome_message text not null default '' check (char_length(welcome_message) <= 3000),
  add column if not exists thank_you_message text not null default '' check (char_length(thank_you_message) <= 3000);
notify pgrst, 'reload schema';
commit;
