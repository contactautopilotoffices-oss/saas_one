-- The trigger runs only when a salary-stage case is activated without a linked offer.
create or replace function public.recruitment_require_salary_offer() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception using errcode = 'P4090', message = 'Record the joining outcome in Offers before activation.';
end;
$$;
