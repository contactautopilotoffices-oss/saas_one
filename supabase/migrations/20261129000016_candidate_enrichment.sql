begin;
alter table public.candidate_resume_files add column if not exists source_candidate_id uuid references public.candidates(id);
alter table public.candidates add column if not exists profile_data jsonb not null default '{}';
alter table public.candidates add column if not exists current_inhand integer;
alter table public.candidates add column if not exists expected_inhand integer;
alter table public.candidates add column if not exists notice_period_days integer;
alter table public.candidates add column if not exists relevant_exp_months integer;
create table if not exists public.candidate_profile_values(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),candidate_id uuid not null references public.candidates(id),
 field text not null,value jsonb not null,source text not null,source_ref text not null,value_hash text not null,
 state text not null check(state in ('accepted','review','retained')),created_by uuid references auth.users(id),created_at timestamptz not null default now(),
 unique(organization_id,candidate_id,field,source,source_ref,value_hash)
);
create index if not exists candidate_profile_values_review on public.candidate_profile_values(organization_id,candidate_id,state);
create index if not exists candidate_profile_data_search on public.candidates using gin(profile_data);
alter table public.candidate_profile_values enable row level security;
revoke all on public.candidate_profile_values from public,anon,authenticated;
grant select,insert,update,delete on public.candidate_profile_values to service_role;
do $$begin
 if to_regclass('public.recruitment_provider_connections') is not null then
  alter table recruitment_provider_connections drop constraint if exists recruitment_provider_connections_provider_check;
  alter table recruitment_provider_connections add constraint recruitment_provider_connections_provider_check check(provider in ('google_calendar','zoho_calendar','zoho_sign','google_drive'));
 end if;
end $$;
create table if not exists public.candidate_ingestion_cleanups(organization_id uuid not null references public.organizations(id),fingerprint text not null,changes jsonb not null,model text,primary key(organization_id,fingerprint));
alter table public.candidate_ingestion_cleanups enable row level security;
revoke all on public.candidate_ingestion_cleanups from public,anon,authenticated;
grant select,insert,update,delete on public.candidate_ingestion_cleanups to service_role;
create table if not exists public.candidate_source_resumes(
 id uuid primary key default gen_random_uuid(),organization_id uuid not null references public.organizations(id),candidate_id uuid not null references public.candidates(id),
 source text not null,source_ref text not null,url text not null,created_by uuid references auth.users(id),state text not null default 'pending' check(state in ('pending','working','done','failed')),
 file_id uuid references public.candidate_resume_files(id) on delete set null,error text,attempts integer not null default 0,updated_at timestamptz not null default now(),
 unique(organization_id,candidate_id,url)
);
alter table public.candidate_source_resumes enable row level security;
revoke all on public.candidate_source_resumes from public,anon,authenticated;
grant select,insert,update,delete on public.candidate_source_resumes to service_role;
create or replace function public.candidate_enrich(p_org uuid,p_candidate uuid,p_values jsonb,p_source text,p_ref text,p_actor uuid,p_edit boolean default false) returns void
language plpgsql set search_path=public as $$
declare person candidates%rowtype; item record; link text; prior jsonb; status text; extra jsonb; allowed text[]:=array['full_name','email','phone','alternate_phone','date_of_birth','current_organization','current_designation','location','state','total_exp_months','current_ctc','expected_ctc','current_inhand','expected_inhand','notice_period_days','relevant_exp_months','skills','preferred_locations','industry','ug_qualification','pg_qualification','ppg_qualification','institute','education_type','degree_year','certifications','last_working_day','willing_to_relocate','resume_summary','past_companies','career_break','defence_background','serving_notice'];
begin
 select * into person from candidates where organization_id=p_org and id=p_candidate and merged_into is null and removed_at is null for update;
 if not found then raise exception 'Candidate unavailable';end if;
 if jsonb_typeof(p_values)<>'object' or octet_length(p_values::text)>2000000 then raise exception 'Invalid profile values';end if;
 if p_source='sheet' and nullif(trim(p_values->>'_remark'),'') is not null and not exists(select 1 from candidate_actions where organization_id=p_org and candidate_id=p_candidate and action='remark' and remark=p_values->>'_remark' and (meta->>'sourceRef'=p_values->>'_sheetId' or meta->>'sourceRef'=p_ref)) then
  insert into candidate_actions(organization_id,candidate_id,application_id,action,remark,meta,created_by)
   values(p_org,p_candidate,(select id from candidate_applications where organization_id=p_org and candidate_id=p_candidate and sheet_id=(p_values->>'_sheetId')::uuid and role is not distinct from p_values->>'_role' order by created_at desc limit 1),'remark',p_values->>'_remark',jsonb_build_object('source',p_source,'sourceRef',p_ref,'sourceRow',p_values->'_row'),p_actor);
 end if;
 extra:=coalesce(p_values->'profile_data','{}');
 if jsonb_typeof(extra)<>'object' then raise exception 'Invalid additional fields';end if;
 for item in select key,value from jsonb_each(p_values) where key=any(allowed)
   union all select 'custom:'||key,value from jsonb_each(extra) loop
  if p_source<>'sheet' and item.key like 'custom:%' and item.key ~* '(remark|feedback|notes?|comments?)' and jsonb_typeof(item.value)='string' and nullif(trim(item.value #>> '{}'),'') is not null then
   if not exists(select 1 from candidate_actions where organization_id=p_org and candidate_id=p_candidate and action='remark' and remark=item.value #>> '{}' and meta->>'sourceRef'=p_ref) then
    insert into candidate_actions(organization_id,candidate_id,action,remark,meta,created_by) values(p_org,p_candidate,'remark',item.value #>> '{}',jsonb_build_object('source',p_source,'sourceRef',p_ref),p_actor);
   end if;
  end if;
  if item.key like 'custom:%' and item.key ~* '(resume|portfolio|profileLinks)' then
   for link in select (regexp_matches(item.value #>> '{}',$rx$https://[^[:space:],;<>"']+$rx$,'g'))[1] loop
    if item.key !~* 'resume' and link !~* '^https://(drive\.google\.com/(file/|open)|docs\.google\.com/document/)' then continue;end if;
    insert into candidate_source_resumes(organization_id,candidate_id,source,source_ref,url,created_by) values(p_org,p_candidate,p_source,p_ref,link,p_actor) on conflict do nothing;
   end loop;
  end if;
  if not p_edit and item.value in ('null'::jsonb,'""'::jsonb,'[]'::jsonb,'{}'::jsonb) then continue;end if;
  prior:=case when item.key like 'custom:%' then person.profile_data->substring(item.key from 8) else to_jsonb(person)->item.key end;
  status:=case when prior=item.value or p_edit or ((prior is null or prior in ('null'::jsonb,'""'::jsonb,'[]'::jsonb)) and not item.key=any(person.identity_locked_fields)) then 'accepted' else 'review' end;
  if not p_edit and not item.key=any(person.identity_locked_fields) and jsonb_typeof(prior)='array' and jsonb_typeof(item.value)='array' then status:='accepted';end if;
  if (item.key like 'custom:Original: %' or item.key ~* '^custom:.*(remark|feedback|notes?|comments?)') and status='review' then status:='retained';end if;
  insert into candidate_profile_values(organization_id,candidate_id,field,value,source,source_ref,value_hash,state,created_by)
   values(p_org,p_candidate,item.key,item.value,p_source,p_ref,md5(item.value::text),status,p_actor) on conflict do nothing;
  if not p_edit and not item.key=any(person.identity_locked_fields) and jsonb_typeof(prior)='array' and jsonb_typeof(item.value)='array' then
   item.value:=(select jsonb_agg(v order by first_at) from (select v,min(ord) as first_at from jsonb_array_elements(prior||item.value) with ordinality a(v,ord) group by v) merged);status:='accepted';
   if item.key not like 'custom:%' then execute format('update candidates set %I=(jsonb_populate_record(null::candidates,$1)).%I where id=$2',item.key,item.key) using jsonb_build_object(item.key,item.value),p_candidate;end if;
  end if;
  if status='accepted' then
   if item.key like 'custom:%' then update candidates set profile_data=profile_data||jsonb_build_object(substring(item.key from 8),item.value) where id=p_candidate;
   elsif item.key=any(array['current_inhand','expected_inhand','notice_period_days','relevant_exp_months']) then
    execute format('update candidates set %I=(jsonb_populate_record(null::candidates,$1)).%I where id=$2',item.key,item.key) using jsonb_build_object(item.key,item.value),p_candidate;
   end if;
  end if;
 end loop;
 if p_edit then update candidates set identity_locked_fields=array(select distinct x from unnest(identity_locked_fields||array(select key from jsonb_each(p_values) where key=any(allowed))||array(select 'custom:'||key from jsonb_each(extra))) x) where id=p_candidate;end if;
end $$;
create or replace function public.candidate_resolve_identity(
  p_org uuid,p_profile jsonb,p_actor uuid,p_source text,p_ref text,p_candidate uuid default null,p_edit boolean default false,p_release boolean default false
) returns jsonb language plpgsql set search_path=public as $$
declare ids uuid[]; target uuid; person candidates%rowtype; patch jsonb:='{}'; entry record; cols text; expressions text;
  matched boolean:=false; synced boolean:=false; review uuid; contact record; ref text:=coalesce(nullif(p_ref,''),md5(p_profile::text));
  allowed text[]:=array['full_name','email','email_key','phone','phone_key','alternate_phone','current_organization','current_designation','location','total_exp_months',
    'state','willing_to_relocate','certifications','date_of_birth','last_working_day','current_ctc','expected_ctc','industry','preferred_locations',
    'ug_qualification','pg_qualification','ppg_qualification','institute','education_type','degree_year','career_break','defence_background','serving_notice','skills','past_companies','resume_summary','resume_text'];
begin
  if jsonb_typeof(p_profile)<>'object' or length(coalesce(p_profile->>'full_name',''))>120 then raise exception 'Invalid candidate profile'; end if;
  perform pg_advisory_xact_lock(hashtextextended('candidate-identity:'||p_org::text,0));
  select array_agg(id order by id) into ids from candidate_identity_matches(p_org,p_profile) id;
  if p_candidate is not null then target:=candidate_canonical_id(p_org,p_candidate);
  else select candidate_canonical_id(p_org,candidate_id) into target from candidate_identity_sources where organization_id=p_org and source=p_source and source_ref=ref; end if;
  if target is not null then ids:=array(select distinct id from unnest(coalesce(ids,'{}')||target) id); end if;
  if cardinality(ids)>1 then
    review:=candidate_queue_identity(p_org,p_source,ref,p_profile,ids,'Contacts match different candidate profiles');
    return jsonb_build_object('reviewId',review,'candidateIds',ids);
  end if;
  target:=coalesce(target,ids[1]);
  if target is not null then
    select * into person from candidates where organization_id=p_org and id=target for update;
    if person.removed_at is not null then raise exception using errcode='P4210',message='This candidate was removed and cannot be recreated from an old source.'; end if;
    matched:=true;
    if not p_edit and p_source<>'review' and (
      (person.date_of_birth is not null and nullif(p_profile->>'date_of_birth','') is not null and person.date_of_birth<>(p_profile->>'date_of_birth')::date)
      or (nullif(p_profile->>'full_name','') is not null and (
        lower(split_part(trim(person.full_name),' ',1))<>lower(split_part(trim(p_profile->>'full_name'),' ',1))
        or (position(' ' in trim(person.full_name))>0 and position(' ' in trim(p_profile->>'full_name'))>0
          and lower(regexp_replace(trim(person.full_name),'^.*\s',''))<>lower(regexp_replace(trim(p_profile->>'full_name'),'^.*\s','')))
        or (trim(person.full_name) ~ '\S+\s+\S+\s+\S+' and trim(p_profile->>'full_name') ~ '\S+\s+\S+\s+\S+'
          and lower(regexp_replace(trim(person.full_name),'\s+',' ','g'))<>lower(regexp_replace(trim(p_profile->>'full_name'),'\s+',' ','g')))
      ))
    ) then
      review:=candidate_queue_identity(p_org,p_source,ref,p_profile,array[target],'Contact matches but name or date of birth differs');
      return jsonb_build_object('reviewId',review,'candidateIds',array[target]);
    end if;
  else
    if p_source<>'review' and nullif(p_profile->>'date_of_birth','') is not null then
      select array_agg(id) into ids from candidates where organization_id=p_org and merged_into is null and removed_at is null
        and date_of_birth=(p_profile->>'date_of_birth')::date
        and lower(regexp_replace(trim(full_name),'\s+',' ','g'))=lower(regexp_replace(trim(p_profile->>'full_name'),'\s+',' ','g'));
      if cardinality(ids)>0 then
        return jsonb_build_object('reviewId',candidate_queue_identity(p_org,p_source,ref,p_profile,ids,'Possible name/date-of-birth match with different or missing contacts'));
      end if;
    end if;
    if nullif(trim(p_profile->>'full_name'),'') is null then raise exception 'Candidate name is required'; end if;
    insert into candidates(id,organization_id,full_name,created_by) values(coalesce((p_profile->>'id')::uuid,gen_random_uuid()),p_org,p_profile->>'full_name',p_actor) returning * into person;
    target:=person.id;
  end if;
  synced:=exists(select 1 from candidate_identity_sources where organization_id=p_org and source=p_source and source_ref=ref and candidate_id=target);
  if p_edit and p_release then
    delete from candidate_contact_keys k using candidate_identity_keys(jsonb_build_object('email',person.email,'phone',person.phone,'alternate_phone',person.alternate_phone)) old_key where k.organization_id=p_org and k.candidate_id=target and k.kind=old_key.kind and k.value=old_key.value;
  end if;
  for entry in select * from jsonb_each(p_profile) where key=any(allowed) loop
    if entry.key in ('email_key','phone_key') then continue; end if;
    if p_edit or (entry.value not in ('null'::jsonb,'""'::jsonb,'[]'::jsonb) and (to_jsonb(person)->entry.key is null or to_jsonb(person)->entry.key in ('null'::jsonb,'""'::jsonb,'[]'::jsonb))) then
      patch:=patch||jsonb_build_object(entry.key,entry.value);
    end if;
  end loop;
  if patch ? 'email' then patch:=patch||jsonb_build_object('email_key',(select value from candidate_identity_keys(jsonb_build_object('email',patch->'email')) where kind='email')); end if;
  if patch ? 'phone' then patch:=patch||jsonb_build_object('phone_key',(select value from candidate_identity_keys(jsonb_build_object('phone',patch->'phone')) where kind='phone')); end if;
  patch:=patch||jsonb_build_object('updated_by',p_actor,'updated_at',now());
  if p_edit or (not matched and p_source='manual') then patch:=patch||jsonb_build_object('identity_locked_fields',array(select distinct x from unnest(person.identity_locked_fields||array(select jsonb_object_keys(patch))) x)); end if;
  select string_agg(format('%I',key),','),string_agg(format('(jsonb_populate_record(null::candidates,$1)).%I',key),',') into cols,expressions from jsonb_each(patch);
  execute format('update candidates set (%s)=(select %s) where organization_id=$2 and id=$3',cols,expressions) using patch,p_org,target;
  perform candidate_enrich(p_org,target,p_profile,p_source,ref,p_actor,p_edit);
  for contact in select * from candidate_identity_keys(p_profile) loop
    insert into candidate_contact_keys(organization_id,kind,value,candidate_id) values(p_org,contact.kind,contact.value,target)
      on conflict(organization_id,kind,value) do nothing;
  end loop;
  insert into candidate_identity_sources values(p_org,p_source,ref,target) on conflict(organization_id,source,source_ref) do update set candidate_id=excluded.candidate_id;
  return jsonb_build_object('candidateId',target,'matchedExisting',matched);
end $$;


create or replace function public.candidate_enrich_rows(p_org uuid,p_rows jsonb,p_actor uuid,p_source text,p_prefix text) returns void language plpgsql set search_path=public as $$declare r jsonb;begin
 if jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows)>500 then raise exception 'Invalid enrichment batch';end if;
 for r in select * from jsonb_array_elements(p_rows) loop
  perform candidate_enrich(p_org,(r->>'candidateId')::uuid,r->'values',p_source,p_prefix||':'||(r->>'row'),p_actor,false);
 end loop;
end $$;
create or replace function public.candidate_review_profile_value(p_org uuid,p_id uuid,p_actor uuid,p_expected jsonb,p_accept boolean) returns void language plpgsql set search_path=public as $$
declare item candidate_profile_values%rowtype;person candidates%rowtype;prior jsonb;payload jsonb;result jsonb;begin
 select * into item from candidate_profile_values where organization_id=p_org and id=p_id for update;
 if not found or item.state<>'review' then raise exception using errcode='P4210',message='This field was already reviewed. Refresh the profile.';end if;
 select * into person from candidates where organization_id=p_org and id=item.candidate_id and removed_at is null and merged_into is null for update;
 if not found then raise exception 'Candidate unavailable';end if;
 prior:=case when item.field like 'custom:%' then person.profile_data->substring(item.field from 8) else to_jsonb(person)->item.field end;
 if coalesce(prior,'null') is distinct from coalesce(p_expected,'null') then raise exception using errcode='P4210',message='The current value changed. Review it again.';end if;
 if p_accept then
  payload:=case when item.field like 'custom:%' then jsonb_build_object('profile_data',jsonb_build_object(substring(item.field from 8),item.value)) else jsonb_build_object(item.field,item.value) end;
  result:=candidate_resolve_identity(p_org,payload,p_actor,'field_review',p_id::text,item.candidate_id,true,false);
  if result ? 'reviewId' then raise exception 'Identity review required';end if;
  update candidate_profile_values set state='retained' where organization_id=p_org and candidate_id=item.candidate_id and field=item.field and state='accepted' and value<>item.value;
 end if;
 update candidate_profile_values set state=case when p_accept then 'accepted' else 'retained' end where id=item.id;
 insert into candidate_actions(organization_id,candidate_id,action,remark,meta,created_by) values(p_org,item.candidate_id,'remark',case when p_accept then 'HR accepted ' else 'HR kept the current value instead of ' end||item.field||' from '||item.source,jsonb_build_object('source',item.source,'sourceRef',item.source_ref,'originalValue',item.value),p_actor);
end $$;
revoke all on function public.candidate_enrich_rows(uuid,jsonb,uuid,text,text),public.candidate_review_profile_value(uuid,uuid,uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.candidate_enrich_rows(uuid,jsonb,uuid,text,text),public.candidate_review_profile_value(uuid,uuid,uuid,jsonb,boolean) to service_role;
-- Every source writes application values through the same enrichment and append-only remarks path.
create or replace function public.candidate_enrich_application() returns trigger language plpgsql set search_path=public as $$
declare source text; ref text; note text; begin
 if new.deleted_at is not null then return new;end if;
 source:=case when new.sheet_id is null then 'application' else 'sheet' end;ref:=coalesce(new.sheet_id::text,new.id::text);
 perform candidate_enrich(new.organization_id,new.candidate_id,jsonb_build_object('current_inhand',new.current_inhand,'expected_inhand',new.expected_inhand,'notice_period_days',new.notice_period_days,'relevant_exp_months',new.relevant_exp_months),source,ref,coalesce(new.updated_by,new.created_by),false);
 foreach note in array array[new.remark,new.legacy_notes] loop
  if nullif(trim(note),'') is not null and not exists(select 1 from candidate_actions where organization_id=new.organization_id and candidate_id=new.candidate_id and action='remark' and remark=note and meta->>'sourceRef'=ref) then
   insert into candidate_actions(organization_id,candidate_id,application_id,action,remark,meta,created_by) values(new.organization_id,new.candidate_id,new.id,'remark',note,jsonb_build_object('source',source,'sourceRef',ref,'sourceRow',new.source_row,'sourceDate',new.sourcing_date),coalesce(new.updated_by,new.created_by));
  end if;
 end loop;return new;
end $$;
drop trigger if exists candidate_enrich_application on public.candidate_applications;
create trigger candidate_enrich_application after insert or update of current_inhand,expected_inhand,notice_period_days,relevant_exp_months,remark,legacy_notes on public.candidate_applications for each row execute function public.candidate_enrich_application();
-- Fill profile gaps from existing applications without changing application history.
do $$ declare row record;begin
 for row in select * from candidate_applications where deleted_at is null order by updated_at desc loop
  if exists(select 1 from candidates where id=row.candidate_id and removed_at is null and merged_into is null) then
   perform candidate_enrich(row.organization_id,row.candidate_id,jsonb_build_object('current_inhand',row.current_inhand,'expected_inhand',row.expected_inhand,'notice_period_days',row.notice_period_days,'relevant_exp_months',row.relevant_exp_months),'existing',row.id::text,null,false);
  end if;
 end loop;
end $$;
-- Existing source rows and notes remain visible on their canonical profiles.
do $$declare r record;values jsonb;begin
 for r in select s.raw,s.row_number,s.sheet_id,a.candidate_id,a.organization_id,a.created_by from candidate_sheet_rows s join candidate_applications a on a.id=s.application_id join candidates c on c.id=a.candidate_id where a.deleted_at is null and c.removed_at is null and c.merged_into is null order by s.upload_no desc loop
  select coalesce(jsonb_object_agg('Original: '||key,value),'{}') into values from jsonb_each(r.raw);
  perform candidate_enrich(r.organization_id,r.candidate_id,jsonb_build_object('profile_data',values),'sheet',r.sheet_id::text||':'||r.row_number::text,r.created_by,false);
 end loop;
end $$;
insert into candidate_actions(organization_id,candidate_id,application_id,action,remark,meta,created_by)
select distinct a.organization_id,a.candidate_id,a.id,'remark',n.note,jsonb_build_object('source','sheet','sourceRef',coalesce(a.sheet_id::text,a.id::text),'sourceRow',a.source_row),a.created_by
from candidate_applications a join candidates c on c.id=a.candidate_id cross join lateral unnest(array[a.remark,a.legacy_notes]) n(note)
where a.deleted_at is null and c.removed_at is null and c.merged_into is null and nullif(trim(n.note),'') is not null
 and not exists(select 1 from candidate_actions h where h.organization_id=a.organization_id and h.candidate_id=a.candidate_id and h.remark=n.note and h.action='remark');
-- Preserve view contracts, adding candidate-level fallbacks for fields missing in an individual source.
do $$ declare name text; definition text; columns text;begin
 foreach name in array array['candidate_records','candidate_filter_records'] loop
  definition:=rtrim(pg_get_viewdef(('public.'||name)::regclass,true),E'; \n');
  if definition not like '%enrichment_candidate%' then
   select string_agg(case when attname=any(array['current_inhand','expected_inhand','notice_period_days','relevant_exp_months']) then format('(case when %L=any(enrichment_candidate.identity_locked_fields) then enrichment_candidate.%I else coalesce(enrichment_candidate.%I,f.%I) end)::%s as %I',attname,attname,attname,attname,format_type(atttypid,atttypmod),attname)
    when attname='lookup_text' then 'concat_ws('' '',f.lookup_text,enrichment_candidate.profile_data::text,(select string_agg(v.value::text,'' '') from public.candidate_profile_values v where v.organization_id=f.organization_id and v.candidate_id=f.candidate_id)) as lookup_text'
    else format('f.%I',attname) end,',' order by attnum) into columns from pg_attribute where attrelid=('public.'||name)::regclass and attnum>0 and not attisdropped;
   execute 'create or replace view public.'||quote_ident(name)||' with(security_invoker=true) as select '||columns||' from ('||definition||') f join public.candidates enrichment_candidate on enrichment_candidate.id=f.candidate_id and enrichment_candidate.organization_id=f.organization_id';
  end if;
 end loop;
end $$;
create or replace function public.candidate_scrub_enrichment() returns trigger language plpgsql set search_path=public as $$begin
 if new.removed_at is not null then
  update candidates set profile_data='{}',current_inhand=null,expected_inhand=null,notice_period_days=null,relevant_exp_months=null where id=new.id;
  delete from candidate_profile_values where organization_id=new.organization_id and candidate_id=new.id;
  delete from candidate_source_resumes where organization_id=new.organization_id and candidate_id=new.id;
  delete from candidate_ingestion_cleanups where organization_id=new.organization_id;
  update candidate_resume_files set status='rejected',extract_status='skipped',resume_text=null,extracted=null,emails='{}',phones='{}',extract_error='Candidate removed' where organization_id=new.organization_id and source_candidate_id=new.id;
 end if;return new;end $$;
drop trigger if exists candidate_scrub_enrichment on public.candidates;
create trigger candidate_scrub_enrichment after update of removed_at on public.candidates for each row execute function public.candidate_scrub_enrichment();
revoke all on function public.candidate_enrich(uuid,uuid,jsonb,text,text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.candidate_enrich(uuid,uuid,jsonb,text,text,uuid,boolean) to service_role;
-- Include stored resumes still awaiting identity verification in the existing removal manifest.
do $$declare definition text;fn regprocedure;begin
 fn:=to_regprocedure('public.recruitment_remove_candidate(uuid,uuid,uuid,text,jsonb)');
 if fn is not null then
  definition:=pg_get_functiondef(fn);
  definition:=replace(definition,'from candidate_resume_files where organization_id = p_org and candidate_id = p_candidate','from candidate_resume_files where organization_id = p_org and (candidate_id = p_candidate or source_candidate_id = p_candidate)');
  execute definition;
 end if;
end $$;
notify pgrst,'reload schema';
commit;
