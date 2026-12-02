begin;
alter table public.candidates
  add column if not exists alternate_phone text,
  add column if not exists state text,
  add column if not exists willing_to_relocate boolean,
  add column if not exists certifications text[] not null default '{}',
  add column if not exists date_of_birth date,
  add column if not exists last_working_day date,
  add column if not exists current_ctc numeric check(current_ctc>=0 and current_ctc<=1000000000),
  add column if not exists expected_ctc numeric check(expected_ctc>=0 and expected_ctc<=1000000000);
alter table public.candidate_applications add column if not exists legacy_notes text;
create index if not exists candidates_name_dob on public.candidates(organization_id,lower(trim(full_name)),date_of_birth) where date_of_birth is not null;
create index if not exists candidates_contacted_search on public.candidates(organization_id,last_contacted_at);
create index if not exists candidates_current_ctc on public.candidates(organization_id,current_ctc);
create index if not exists candidates_expected_ctc on public.candidates(organization_id,expected_ctc);
create index if not exists candidate_members_past_role on public.candidate_position_members(organization_id,position_id,candidate_id);

do $$
declare view_name text; definition text;
begin
  foreach view_name in array array['candidate_records','candidate_filter_records'] loop
    if to_regclass('public.'||view_name) is not null and not exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||view_name) and attname='alternate_phone' and not attisdropped) then
      definition := rtrim(pg_get_viewdef(to_regclass('public.'||view_name),true),E'; \n');
      execute 'create or replace view public.'||quote_ident(view_name)||' with (security_invoker=true) as select f.*,
        c.alternate_phone,c.state,c.willing_to_relocate,c.certifications,c.date_of_birth,c.last_working_day,c.current_ctc,c.expected_ctc,
        c.last_contacted_at,a.legacy_notes,(c.phone_key is null and c.email_key is null) as incomplete,
        array(select m.position_id from candidate_position_members m where m.organization_id=c.organization_id and m.candidate_id=c.id) as applied_position_ids
        from ('||definition||') f join public.candidates c on c.organization_id=f.organization_id and c.id=f.candidate_id
        join public.candidate_applications a on a.id=f.id and a.organization_id=f.organization_id';
    end if;
  end loop;
end;
$$;

create table if not exists public.candidate_import_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid not null references auth.users(id),
  file_hash text not null,
  file_name text not null,
  mapping jsonb not null,
  options jsonb not null,
  plan_hash text not null,
  status text not null default 'pending' check(status in ('pending','applying','applied','failed')),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '1 hour'
);
alter table public.candidate_import_reviews enable row level security;
revoke all on public.candidate_import_reviews from anon,authenticated;
grant select,insert,update,delete on public.candidate_import_reviews to service_role;

create or replace function public.recruitment_scrub_extended_profile() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if new.removed_at is not null then
    new.alternate_phone:=null; new.state:=null; new.willing_to_relocate:=null; new.certifications:='{}';
    new.date_of_birth:=null; new.last_working_day:=null; new.current_ctc:=null; new.expected_ctc:=null;
    update candidate_applications set legacy_notes=null where organization_id=new.organization_id and candidate_id=new.id;
  end if;
  return new;
end;
$$;
drop trigger if exists recruitment_scrub_extended_profile on public.candidates;
create trigger recruitment_scrub_extended_profile before update on public.candidates for each row execute function public.recruitment_scrub_extended_profile();
notify pgrst,'reload schema';
commit;
