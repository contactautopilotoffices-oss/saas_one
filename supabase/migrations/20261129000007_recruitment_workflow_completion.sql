begin;
-- Fail safely on legacy conflicts; do not merge or delete people's data implicitly.
create unique index if not exists candidates_unique_email on public.candidates(organization_id,email_key) where email_key is not null;
create unique index if not exists candidates_unique_phone on public.candidates(organization_id,phone_key) where phone_key is not null;
alter table public.recruitment_audit_log add column if not exists ip inet;
alter table public.candidate_resume_files add column if not exists extraction_confirmed_at timestamptz;
do $$ declare view_name text; definition text; begin
 foreach view_name in array array['candidate_records','candidate_filter_records'] loop
 if not exists(select 1 from pg_attribute where attrelid=to_regclass('public.'||view_name) and attname='updated_by_name' and not attisdropped) then
 definition:=rtrim(pg_get_viewdef(to_regclass('public.'||view_name),true),E'; \n');
 execute 'create or replace view public.'||quote_ident(view_name)||' with (security_invoker=true) as select f.*, coalesce(u.full_name,''System'') as updated_by_name from ('||definition||') f join candidates c on c.id=f.candidate_id and c.organization_id=f.organization_id join candidate_applications a on a.id=f.id and a.organization_id=f.organization_id left join users u on u.id=case when c.updated_at>a.updated_at then coalesce(c.updated_by,c.created_by) else coalesce(a.updated_by,a.created_by,c.updated_by,c.created_by) end';
 end if; end loop; end $$;
notify pgrst,'reload schema';
commit;
