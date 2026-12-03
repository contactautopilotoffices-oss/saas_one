begin;

alter table public.candidate_resume_files add column if not exists extraction_confirmed_at timestamptz;

-- Keep view columns, dependents and contact/removal restrictions; consent review no longer gates recruitment.
do $$
declare view_name text; definition text;
begin
  foreach view_name in array array['candidate_filter_records', 'recruitment_followup_candidates'] loop
    definition := pg_get_viewdef(('public.' || view_name)::regclass, true);
    definition := replace(definition, 'p.consent_status = ''verified''::text', 'true');
    if definition ~ 'p[.]consent_status' then
      raise exception 'Unexpected consent filter in %', view_name;
    end if;
    execute 'create or replace view public.' || quote_ident(view_name) || ' with (security_invoker = true) as ' || definition;
  end loop;
end;
$$;

drop function if exists public.recruitment_review_privacy(uuid, uuid, uuid, text, text, text, timestamptz, text, date);
drop function if exists public.recruitment_run_retention(uuid, date);
drop function if exists public.recruitment_set_retention(uuid, uuid, text, jsonb);

notify pgrst, 'reload schema';
commit;
