-- Repairs only missing parts of 20261129000007. Run check_workflow_completion.sql first.
-- Existing indexes are preserved. Duplicate contacts block only their own index.
begin;
set local lock_timeout = '3s';

alter table public.recruitment_audit_log add column if not exists ip inet;
alter table public.candidate_resume_files add column if not exists extraction_confirmed_at timestamptz;

do $$
declare
  view_name text;
  definition text;
  target record;
begin
  foreach view_name in array array['candidate_records', 'candidate_filter_records'] loop
    if exists (select 1 from pg_attribute where attrelid = to_regclass('public.' || view_name)
               and attname = 'updated_by_name' and not attisdropped) then
      continue;
    end if;
    definition := rtrim(pg_get_viewdef(('public.' || view_name)::regclass, true), E'; \n');
    execute format($view$
      create or replace view public.%I with (security_invoker = true) as
      select f.*, coalesce(u.full_name, 'System')::text as updated_by_name
      from (%s) f
      join public.candidates c on c.id = f.candidate_id and c.organization_id = f.organization_id
      join public.candidate_applications a on a.id = f.id and a.organization_id = f.organization_id
      left join public.users u on u.id = case when c.updated_at > a.updated_at
        then coalesce(c.updated_by, c.created_by)
        else coalesce(a.updated_by, a.created_by, c.updated_by, c.created_by) end
    $view$, view_name, definition);
  end loop;

  for target in select * from (values ('candidates_unique_email', 'email_key'),
                                       ('candidates_unique_phone', 'phone_key')) as indexes(name, contact) loop
    if to_regclass('public.' || target.name) is not null then continue; end if;
    begin
      execute format('create unique index if not exists %I on public.candidates(organization_id, %I) where %I is not null',
        target.name, target.contact, target.contact);
    exception when unique_violation then
      raise warning '% remains pending because there are duplicate contact groups.', target.name;
    end;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
