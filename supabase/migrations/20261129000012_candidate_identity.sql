begin;

alter table public.candidates add column if not exists merged_into uuid references public.candidates(id);
alter table public.candidates add column if not exists identity_locked_fields text[] not null default '{}';
alter table public.candidates add column if not exists do_not_contact_at timestamptz;
create index if not exists candidates_merged_into on public.candidates(organization_id,merged_into) where merged_into is not null;

create table if not exists public.candidate_contact_keys (
  organization_id uuid not null references public.organizations(id), kind text not null check(kind in ('email','phone')),
  value text not null, candidate_id uuid not null references public.candidates(id) deferrable initially deferred, created_at timestamptz not null default now(),
  primary key(organization_id,kind,value)
);
create index if not exists candidate_contact_keys_candidate on public.candidate_contact_keys(organization_id,candidate_id);
create table if not exists public.candidate_identity_sources (
  organization_id uuid not null references public.organizations(id), source text not null, source_ref text not null,
  candidate_id uuid not null references public.candidates(id), primary key(organization_id,source,source_ref)
);
create table if not exists public.candidate_identity_reviews (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
  source text not null, source_ref text not null, payload jsonb not null, candidate_ids uuid[] not null default '{}',
  reason text not null, status text not null default 'open' check(status in ('open','resolved')),
  created_at timestamptz not null default now(), resolved_at timestamptz, resolved_by uuid references auth.users(id),
  resolution jsonb
);
create unique index if not exists candidate_identity_review_open on public.candidate_identity_reviews(organization_id,source,source_ref) where status='open';
alter table public.candidate_contact_keys enable row level security;
alter table public.candidate_identity_sources enable row level security;
alter table public.candidate_identity_reviews enable row level security;
revoke all on public.candidate_contact_keys,public.candidate_identity_sources,public.candidate_identity_reviews from public,anon,authenticated;
grant select,insert,update,delete on public.candidate_contact_keys,public.candidate_identity_sources,public.candidate_identity_reviews to service_role;

create or replace function public.candidate_canonical_id(p_org uuid,p_id uuid) returns uuid
language sql stable set search_path=public as $$
  with recursive lineage as (
    select id,merged_into,array[id] as visited from candidates where organization_id=p_org and id=p_id
    union all select c.id,c.merged_into,l.visited||c.id from candidates c join lineage l on c.id=l.merged_into
      where c.organization_id=p_org and not c.id=any(l.visited)
  ) select id from lineage where merged_into is null limit 1
$$;

create or replace function public.candidate_identity_keys(p_profile jsonb) returns table(kind text,value text)
language sql immutable set search_path=public as $$
  with contacts as (
    select 'email'::text as kind,lower(regexp_replace(btrim(raw),'\s','','g')) as value
      from (select p_profile->>'email' as raw union all select jsonb_array_elements_text(coalesce(p_profile->'_emails','[]'))) e
    union all
    select 'phone',case when digits ~ '^91[6-9][0-9]{9}$' then right(digits,10)
      when digits ~ '^0[6-9][0-9]{9}$' then right(digits,10)
      when digits ~ '^[6-9][0-9]{9}$' then digits
      when raw ~ '^\+' and digits ~ '^[1-9][0-9]{7,14}$' then '+'||digits end
    from (select raw,regexp_replace(raw,'\D','','g') as digits from (
      select p_profile->>'phone' as raw union all select p_profile->>'alternate_phone'
      union all select jsonb_array_elements_text(coalesce(p_profile->'_phones','[]'))
    ) phones) normalized
  ) select distinct kind,value from contacts where value is not null and
    (kind='phone' or value ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$')
$$;

create or replace function public.candidate_identity_matches(p_org uuid,p_profile jsonb) returns setof uuid
language sql stable set search_path=public as $$
  with incoming as materialized (select * from candidate_identity_keys(p_profile)), owners as (
    select k.candidate_id as id from candidate_contact_keys k join incoming i using(kind,value) where k.organization_id=p_org
    union select c.id from candidates c where c.organization_id=p_org and (
      c.email_key in (select value from incoming where kind='email') or c.phone_key in (select value from incoming where kind='phone'))
    union select c.id from candidate_identity_reviews r join incoming i on r.source_ref=i.kind||':'||md5(i.value)
      join candidates c on c.organization_id=r.organization_id and c.id=any(r.candidate_ids)
      where r.organization_id=p_org and r.source='existing' and r.status='open' and exists(
        select 1 from candidate_identity_keys(to_jsonb(c)) own join incoming x using(kind,value))
  ) select distinct c.id from candidates c join owners o on o.id=c.id where c.organization_id=p_org and c.merged_into is null

$$;

create or replace function public.candidate_queue_identity(p_org uuid,p_source text,p_ref text,p_payload jsonb,p_ids uuid[],p_reason text) returns uuid
language plpgsql set search_path=public as $$ declare result uuid; begin
  insert into candidate_identity_reviews(organization_id,source,source_ref,payload,candidate_ids,reason)
    values(p_org,p_source,p_ref,p_payload,p_ids,p_reason)
    on conflict(organization_id,source,source_ref) where status='open'
    do update set payload=excluded.payload,candidate_ids=excluded.candidate_ids,reason=excluded.reason
    returning id into result;
  return result;
end $$;

-- Claim every contact under one transaction lock, including writes outside the importer.
create or replace function public.candidate_guard_identity() returns trigger
language plpgsql set search_path=public as $$ declare ids uuid[]; contact record; begin
  perform pg_advisory_xact_lock(hashtextextended('candidate-identity:'||new.organization_id::text,0));
  if new.removed_at is not null then
    delete from candidate_contact_keys where organization_id=new.organization_id and candidate_id=new.id;
    update candidate_identity_reviews set payload='{}',status='resolved',reason='Candidate data removed',resolved_at=now()
      where organization_id=new.organization_id and new.id=any(candidate_ids);
    return new;
  end if;
  if new.merged_into is not null then return new; end if;
  if tg_op='UPDATE' and new.email is not distinct from old.email and new.phone is not distinct from old.phone and new.alternate_phone is not distinct from old.alternate_phone then return new; end if;
  for contact in select * from candidate_identity_keys(to_jsonb(new)) loop
    select array_agg(id) into ids from candidate_identity_matches(new.organization_id,
      case when contact.kind='email' then jsonb_build_object('email',contact.value) else jsonb_build_object('phone',contact.value) end) id where id<>new.id;
    if cardinality(ids)>0 then
      -- Unchanged legacy conflicts remain editable; no new owner or conflicting contact is allowed.
      if tg_op='INSERT' or not exists(select 1 from candidate_identity_keys(to_jsonb(old)) k where k.kind=contact.kind and k.value=contact.value) then
        raise exception using errcode='P4210',message='These contact details belong to another candidate. Review the identity before saving.';
      end if;
    else
      insert into candidate_contact_keys(organization_id,kind,value,candidate_id) values(new.organization_id,contact.kind,contact.value,new.id)
        on conflict(organization_id,kind,value) do update set candidate_id=excluded.candidate_id
        where candidate_contact_keys.candidate_id=excluded.candidate_id;
    end if;
  end loop;
  return new;
end $$;
drop trigger if exists candidate_guard_identity on public.candidates;
create trigger candidate_guard_identity before insert or update on public.candidates for each row execute function public.candidate_guard_identity();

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
    if p_edit or (entry.value not in ('null'::jsonb,'""'::jsonb,'[]'::jsonb) and ((synced and not entry.key=any(person.identity_locked_fields)) or to_jsonb(person)->entry.key is null or to_jsonb(person)->entry.key in ('null'::jsonb,'""'::jsonb,'[]'::jsonb))) then
      patch:=patch||jsonb_build_object(entry.key,entry.value);
    end if;
  end loop;
  if patch ? 'email' then patch:=patch||jsonb_build_object('email_key',(select value from candidate_identity_keys(jsonb_build_object('email',patch->'email')) where kind='email')); end if;
  if patch ? 'phone' then patch:=patch||jsonb_build_object('phone_key',(select value from candidate_identity_keys(jsonb_build_object('phone',patch->'phone')) where kind='phone')); end if;
  patch:=patch||jsonb_build_object('updated_by',p_actor,'updated_at',now());
  if p_edit or (not matched and p_source='manual') then patch:=patch||jsonb_build_object('identity_locked_fields',array(select distinct x from unnest(person.identity_locked_fields||array(select jsonb_object_keys(patch))) x)); end if;
  select string_agg(format('%I',key),','),string_agg(format('(jsonb_populate_record(null::candidates,$1)).%I',key),',') into cols,expressions from jsonb_each(patch);
  execute format('update candidates set (%s)=(select %s) where organization_id=$2 and id=$3',cols,expressions) using patch,p_org,target;
  for contact in select * from candidate_identity_keys(p_profile) loop
    insert into candidate_contact_keys(organization_id,kind,value,candidate_id) values(p_org,contact.kind,contact.value,target)
      on conflict(organization_id,kind,value) do nothing;
  end loop;
  insert into candidate_identity_sources values(p_org,p_source,ref,target) on conflict(organization_id,source,source_ref) do update set candidate_id=excluded.candidate_id;
  return jsonb_build_object('candidateId',target,'matchedExisting',matched);
end $$;

create or replace function public.candidate_resolve_profiles(p_org uuid,p_profiles jsonb,p_actor uuid,p_source text,p_prefix text) returns jsonb
language plpgsql set search_path=public as $$ declare profile jsonb; result jsonb; results jsonb:='[]'; begin
  if jsonb_typeof(p_profiles)<>'array' or jsonb_array_length(p_profiles)>500 then raise exception 'Send at most 500 profiles'; end if;
  for profile in select * from jsonb_array_elements(p_profiles) loop
    result:=candidate_resolve_identity(p_org,profile,p_actor,p_source,p_prefix||':'||(profile->>'id'),
      candidate_canonical_id(p_org,(profile->>'id')::uuid),false,false);
    results:=results||jsonb_build_array(result||jsonb_build_object('inputId',profile->>'id'));
  end loop;
  return results;
end $$;

-- Seed unambiguous contacts; existing conflicts go to HR instead of being merged automatically.
insert into candidate_contact_keys(organization_id,kind,value,candidate_id)
select c.organization_id,k.kind,k.value,(array_agg(c.id))[1] from candidates c cross join lateral candidate_identity_keys(to_jsonb(c)) k
where c.removed_at is null and c.merged_into is null group by c.organization_id,k.kind,k.value having count(distinct c.id)=1
on conflict do nothing;
insert into candidate_identity_sources(organization_id,source,source_ref,candidate_id)
select distinct a.organization_id,'sheet',a.sheet_id::text||':'||a.candidate_id::text,a.candidate_id from candidate_applications a
join candidates c on c.id=a.candidate_id and c.organization_id=a.organization_id where a.sheet_id is not null and c.merged_into is null
on conflict do nothing;
insert into candidate_identity_reviews(organization_id,source,source_ref,payload,candidate_ids,reason)
select c.organization_id,'existing',k.kind||':'||md5(k.value),jsonb_build_object('contactKind',k.kind,'contact',k.value),array_agg(distinct c.id),'Existing profiles share contact details'
from candidates c cross join lateral candidate_identity_keys(to_jsonb(c)) k where c.removed_at is null and c.merged_into is null
group by c.organization_id,k.kind,k.value having count(distinct c.id)>1
on conflict(organization_id,source,source_ref) where status='open' do nothing;

-- Merged rows remain as history anchors; all mutable references move in one transaction.
create or replace function public.candidate_merge_identity(p_org uuid,p_review uuid,p_target uuid,p_actor uuid) returns uuid
language plpgsql set search_path=public as $$
declare review candidate_identity_reviews%rowtype; donor candidates%rowtype; target candidates%rowtype; link record; retained record; before_ids uuid[];
begin
  perform pg_advisory_xact_lock(hashtextextended('candidate-identity:'||p_org::text,0));
  select * into review from candidate_identity_reviews where organization_id=p_org and id=p_review and status='open' for update;
  before_ids:=review.candidate_ids;
  review.candidate_ids:=array(select distinct candidate_canonical_id(p_org,id) from unnest(review.candidate_ids) id);
  p_target:=candidate_canonical_id(p_org,p_target);
  if not found or not p_target=any(review.candidate_ids) then raise exception 'Choose a profile from this review'; end if;
  select * into target from candidates where organization_id=p_org and id=p_target and merged_into is null and removed_at is null for update;
  if not found then raise exception 'The selected profile is unavailable'; end if;
  for donor in select * from candidates where organization_id=p_org and id=any(review.candidate_ids) and id<>p_target and merged_into is null for update loop
    if donor.removed_at is not null then raise exception 'Removed profiles cannot be merged'; end if;
    -- Keep both job histories if they cannot safely share one membership; HR must resolve that conflict first.
    if exists(select 1 from candidate_position_members a join candidate_position_members b on b.position_id=a.position_id and b.organization_id=a.organization_id
      where a.organization_id=p_org and a.candidate_id=donor.id and b.candidate_id=p_target and a.deleted_at is null and b.deleted_at is null and a.stage<>b.stage) then
      raise exception 'The profiles have different active stages in the same hiring pipeline. Resolve that stage conflict before merging.';
    end if;
    update candidate_position_members a set deleted_at=now() where a.organization_id=p_org and a.candidate_id=donor.id and a.deleted_at is null
      and exists(select 1 from candidate_position_members b where b.organization_id=p_org and b.position_id=a.position_id and b.candidate_id=p_target and b.deleted_at is null and b.stage=a.stage);
    for link in select c.relname,a.attname from pg_constraint fk join pg_class c on c.oid=fk.conrelid
      join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid and a.attnum=fk.conkey[1]
      where fk.contype='f' and fk.confrelid='public.candidates'::regclass and cardinality(fk.conkey)=1 and n.nspname='public'
        and c.relname not in ('candidates','candidate_contact_keys','candidate_actions','recruitment_audit_values') loop
      begin
        execute format('update public.%I set %I=$1 where %I=$2',link.relname,link.attname,link.attname) using p_target,donor.id;
      exception when unique_violation then
        if link.relname not in ('candidate_outreach','recruitment_outreach_sends','candidate_assessment_invites','recruitment_screenings','recruitment_application_links') then raise; end if;
        -- Conflicting receipts/public links keep their original identity anchor and existing send protection.
        for retained in execute format('select id from public.%I where %I=$1',link.relname,link.attname) using donor.id loop
          begin
            execute format('update public.%I set %I=$1 where id=$2',link.relname,link.attname) using p_target,retained.id;
          exception when unique_violation then null;
          end;
        end loop;
      end;
    end loop;
    update candidate_contact_keys set candidate_id=p_target where organization_id=p_org and candidate_id=donor.id;
    update candidates set merged_into=p_target,email_key=null,phone_key=null,updated_by=p_actor where id=donor.id;
    for link in select * from candidate_identity_keys(to_jsonb(donor)) loop
      insert into candidate_contact_keys values(p_org,link.kind,link.value,p_target,now()) on conflict do nothing;
    end loop;
    perform candidate_resolve_identity(p_org,to_jsonb(donor)-'full_name'-'date_of_birth'||
      case when target.date_of_birth is null then jsonb_build_object('date_of_birth',donor.date_of_birth) else '{}'::jsonb end,
      p_actor,'merge',donor.id::text,p_target,false,false);
    update candidates c set skills=array(select distinct x from unnest(c.skills||donor.skills) x),
      certifications=array(select distinct x from unnest(c.certifications||donor.certifications) x),
      preferred_locations=array(select distinct x from unnest(c.preferred_locations||donor.preferred_locations) x),
      past_companies=(select coalesce(jsonb_agg(distinct x),'[]') from jsonb_array_elements(coalesce(c.past_companies,'[]')||coalesce(donor.past_companies,'[]')) x),
      resume_text=concat_ws(E'\n',c.resume_text,donor.full_name,donor.current_organization,donor.current_designation,donor.location,donor.resume_summary,donor.resume_text)
      where c.id=p_target;
    update candidates set blacklisted_at=coalesce(blacklisted_at,donor.blacklisted_at),blacklist_reason=coalesce(blacklist_reason,donor.blacklist_reason),
      do_not_contact_at=coalesce(do_not_contact_at,donor.do_not_contact_at),updated_by=p_actor where id=p_target;
  end loop;
  update candidate_identity_reviews set status='resolved',resolved_at=now(),resolved_by=p_actor,resolution=jsonb_build_object('mergedInto',p_target,'originalIds',before_ids)
    where organization_id=p_org and status='open' and candidate_ids && before_ids and not exists(
      select 1 from unnest(candidate_ids) id where candidate_canonical_id(p_org,id) is distinct from p_target);
  insert into recruitment_audit_log(organization_id,user_id,entity_type,entity_id,action,after_value)
    values(p_org,p_actor,'candidate',p_target::text,'merge',jsonb_build_object('originalIds',before_ids,'candidateId',p_target));
  return p_target;
end $$;

-- Keep all application rows; merged candidates are excluded from new directory/search results.
alter table public.candidate_applications add column if not exists identity_review_id uuid references public.candidate_identity_reviews(id);
create unique index if not exists candidate_application_identity_review on public.candidate_applications(organization_id,identity_review_id) where identity_review_id is not null;

create or replace function public.candidate_finalize_identity_indexes() returns boolean
language plpgsql security definer set search_path=pg_catalog,public as $$ declare item record; begin
  perform pg_advisory_xact_lock(hashtextextended('candidate-identity-indexes',0));
  for item in select * from (values('email_key','candidates_unique_email'),('phone_key','candidates_unique_phone')) as names(column_name,index_name) loop
    if exists(select 1 from pg_index where indexrelid=to_regclass('public.'||item.index_name) and indisunique and indisvalid) then continue; end if;
    execute format('drop index if exists public.%I',item.index_name);
    begin
      execute format('create unique index %I on public.candidates(organization_id,%I) where %I is not null',item.index_name,item.column_name,item.column_name);
    exception when unique_violation then null;
    end;
  end loop;
  return exists(select 1 from pg_index where indexrelid=to_regclass('public.candidates_unique_email') and indisunique and indisvalid)
    and exists(select 1 from pg_index where indexrelid=to_regclass('public.candidates_unique_phone') and indisunique and indisvalid);
end $$;

create or replace function public.candidate_apply_identity_review(p_org uuid,p_review uuid,p_actor uuid,p_target uuid,p_profile jsonb,p_application jsonb,p_correct boolean)
returns jsonb language plpgsql set search_path=public as $$
declare review candidate_identity_reviews%rowtype; result jsonb; profile jsonb; app jsonb; fields text; expressions text; target uuid; remaining uuid[];
begin
  perform pg_advisory_xact_lock(hashtextextended('candidate-identity:'||p_org::text,0));
  select * into review from candidate_identity_reviews where organization_id=p_org and id=p_review for update;
  if not found then raise exception 'Identity review not found'; end if;
  if review.status='resolved' then return review.resolution; end if;
  review.candidate_ids:=array(select distinct candidate_canonical_id(p_org,id) from unnest(review.candidate_ids) id);
  if p_target is not null then p_target:=candidate_canonical_id(p_org,p_target); end if;
  if p_target is not null and not p_target=any(review.candidate_ids) then raise exception 'Choose a candidate from this review'; end if;
  if p_correct and p_target is null then raise exception 'Choose the profile to correct'; end if;
  profile:=p_profile;
  if p_target is null then
    select array_agg(id) into remaining from candidate_identity_matches(p_org,profile) id;
    if cardinality(remaining)>0 then
      return jsonb_build_object('reviewId',candidate_queue_identity(p_org,'review',p_review::text,profile,remaining,'Corrected contacts still belong to an existing profile; choose that profile'));
    end if;
  end if;
  if p_correct then profile:=jsonb_build_object('email',p_profile->'email','phone',p_profile->'phone','alternate_phone',p_profile->'alternate_phone'); end if;
  result:=candidate_resolve_identity(p_org,profile,p_actor,'review',p_review::text,p_target,p_correct,p_correct);
  if result ? 'reviewId' then return result; end if;
  target:=(result->>'candidateId')::uuid;
  if not p_correct then
    app:=coalesce(p_application,'{}')||jsonb_build_object('organization_id',p_org,'candidate_id',target,'identity_review_id',p_review,'created_by',p_actor);
    select string_agg(format('%I',key),','),string_agg(format('(jsonb_populate_record(null::candidate_applications,$1)).%I',key),',') into fields,expressions
      from jsonb_each(app) where key=any(array['organization_id','candidate_id','identity_review_id','created_by','role','candidate_source','sourcing_date',
        'relevant_exp_months','notice_period_days','current_inhand','expected_inhand','remark','status','legacy_notes']);
    execute format('insert into candidate_applications(%s) select %s',fields,expressions) using app;
    if review.payload ? '_fileId' then
      update candidate_resume_files set candidate_id=target,match_reason='manual',matched_at=now(),extract_error=null,
        emails=array(select value from candidate_identity_keys(profile) where kind='email'),phones=array(select value from candidate_identity_keys(profile) where kind='phone')
        where organization_id=p_org and id=(review.payload->>'_fileId')::uuid and status='ready';
    end if;
  end if;
  result:=result||jsonb_build_object('corrected',p_correct);
  if review.source='existing' and p_correct then
    select array_agg(id) into remaining from candidate_identity_matches(p_org,
      case when review.payload->>'contactKind'='email' then jsonb_build_object('email',review.payload->'contact') else jsonb_build_object('phone',review.payload->'contact') end) id;
    if cardinality(remaining)>1 then
      update candidate_identity_reviews set candidate_ids=remaining where id=p_review;
      return result||jsonb_build_object('reviewOpen',true);
    end if;
  end if;
  update candidate_identity_reviews set status='resolved',resolved_at=now(),resolved_by=p_actor,resolution=result where id=p_review;
  insert into recruitment_audit_log(organization_id,user_id,entity_type,entity_id,action,after_value)
    values(p_org,p_actor,'candidate',target::text,'merge',jsonb_build_object('identityReview',p_review,'corrected',p_correct,'candidateId',target));
  return result;
end $$;

do $$ declare view_name text; definition text; columns text; begin
  foreach view_name in array array['candidate_records','candidate_filter_records'] loop
    definition:=rtrim(pg_get_viewdef(('public.'||view_name)::regclass,true),E'; \n');
    if definition !~ 'identity_candidate' then
      select string_agg(case when attname='lookup_text' then
        'concat_ws('' '',f.lookup_text,(select string_agg(k.value,'' '') from public.candidate_contact_keys k where k.organization_id=f.organization_id and k.candidate_id=f.candidate_id)) as lookup_text'
        else format('f.%I',attname) end,',' order by attnum) into columns
        from pg_attribute where attrelid=('public.'||view_name)::regclass and attnum>0 and not attisdropped;
      execute 'create or replace view public.'||quote_ident(view_name)||' with(security_invoker=true) as select '||columns||' from ('||definition||') f
        join public.candidates identity_candidate on identity_candidate.id=f.candidate_id and identity_candidate.organization_id=f.organization_id where identity_candidate.merged_into is null';
    end if;
  end loop;
end $$;

-- Rank one person using their best matches across all applications and sources.
create or replace function public.hybrid_search_candidates(
  p_organization_id uuid,
  p_filters jsonb default '{}'::jsonb,
  p_preferences jsonb default '{}'::jsonb,
  p_query_text text default '',
  p_query_embedding extensions.vector default null,
  p_match_count integer default 30,
  p_rrf_k integer default 50,
  p_embedding_model text default null
)
returns table (
  application_id uuid,
  rrf_score double precision,
  structured_rank integer,
  keyword_rank integer,
  semantic_rank integer,
  matching_count integer
)
language sql
stable
set search_path = public, extensions
as $$
  with f as (
    select coalesce(p_filters, '{}'::jsonb) as j, coalesce(p_preferences, '{}'::jsonb) as p
  ),
  pool as (
    select a.id, a.candidate_id, a.role, a.relevant_exp_months, a.notice_period_days, a.expected_inhand, a.sourcing_date,
           a.fts, a.embedding, a.embedding_model, c.location, c.current_designation
    from public.candidate_applications a
    join public.candidates c on c.id = a.candidate_id
    left join public.candidate_sheets s on s.id = a.sheet_id
    cross join f
    where a.organization_id = p_organization_id
      and a.deleted_at is null
      and c.blacklisted_at is null and c.merged_into is null and c.removed_at is null and c.do_not_contact_at is null
      and (a.sheet_id is null or (s.deleted_at is null and s.status = 'ready'))
      and (not (f.j ? 'roles') or exists (
            select 1 from jsonb_array_elements_text(f.j -> 'roles') r(v)
            where a.role ilike '%' || replace(replace(replace(r.v, '\', '\\'), '%', '\%'), '_', '\_') || '%'
               or c.current_designation ilike '%' || replace(replace(replace(r.v, '\', '\\'), '%', '\%'), '_', '\_') || '%'))
      and (not (f.j ? 'locations') or exists (
            select 1 from jsonb_array_elements_text(f.j -> 'locations') l(v)
            where c.location ilike '%' || replace(replace(replace(l.v, '\', '\\'), '%', '\%'), '_', '\_') || '%'))
      and (not (f.j ? 'min_relevant_exp_months') or a.relevant_exp_months >= (f.j ->> 'min_relevant_exp_months')::int)
      and (not (f.j ? 'max_relevant_exp_months') or a.relevant_exp_months <= (f.j ->> 'max_relevant_exp_months')::int)
      and (not (f.j ? 'min_total_exp_months') or c.total_exp_months >= (f.j ->> 'min_total_exp_months')::int)
      and (not (f.j ? 'max_notice_days') or a.notice_period_days <= (f.j ->> 'max_notice_days')::int)
      and (not (f.j ? 'max_expected_inhand') or a.expected_inhand <= (f.j ->> 'max_expected_inhand')::int)
      and (not (f.j ? 'statuses') or a.status in (select jsonb_array_elements_text(f.j -> 'statuses')))
      and (not (f.j ? 'exclude_statuses') or a.status not in (select jsonb_array_elements_text(f.j -> 'exclude_statuses')))
      and (not (f.j ? 'sourced_after') or a.sourcing_date >= (f.j ->> 'sourced_after')::date)
      and (not (f.j ? 'sourced_before') or a.sourcing_date <= (f.j ->> 'sourced_before')::date)
  ),
  leg_size as (
    select greatest(least(coalesce(p_match_count, 30), 100) * 2, 50) as n
  ),
  structured as (
    select pool.id,
           row_number() over (
             order by
               (case when f.p ? 'roles' and exists (
                     select 1 from jsonb_array_elements_text(f.p -> 'roles') r(v)
                     where pool.role ilike '%' || r.v || '%' or pool.current_designation ilike '%' || r.v || '%')
                   then 1 else 0 end
                + case when f.p ? 'locations' and exists (
                     select 1 from jsonb_array_elements_text(f.p -> 'locations') l(v)
                     where pool.location ilike '%' || l.v || '%')
                   then 1 else 0 end
                + case when f.p ? 'min_relevant_exp_months'
                        and pool.relevant_exp_months >= (f.p ->> 'min_relevant_exp_months')::int then 1 else 0 end
                + case when f.p ? 'max_notice_days'
                        and pool.notice_period_days <= (f.p ->> 'max_notice_days')::int then 1 else 0 end
                + case when f.p ? 'max_expected_inhand'
                        and pool.expected_inhand <= (f.p ->> 'max_expected_inhand')::int then 1 else 0 end) desc,
               pool.relevant_exp_months desc nulls last,
               pool.sourcing_date desc nulls last,
               pool.id
           ) as rank_ix
    from pool cross join f
  ),
  keywords as (
    select nullif(replace(plainto_tsquery('english', coalesce(p_query_text, ''))::text, '&', '|'), '')::tsquery as q
  ),
  keyword as (
    select pool.id, row_number() over (order by ts_rank_cd(pool.fts, keywords.q) desc, pool.id) as rank_ix
    from pool, keywords
    where keywords.q is not null and pool.fts @@ keywords.q
  ),
  semantic as (
    select pool.id, row_number() over (order by pool.embedding <=> p_query_embedding, pool.id) as rank_ix
    from pool
    where p_query_embedding is not null and pool.embedding is not null
      and (p_embedding_model is null or pool.embedding_model = p_embedding_model)
  ),
  structured_candidates as (
    select id,row_number() over(order by rank_ix,id) as rank_ix from (
      select leg.*,row_number() over(partition by pool.candidate_id order by leg.rank_ix,leg.id) as identity_rank
      from structured leg join pool on pool.id=leg.id
    ) ranked where identity_rank=1
  ),
  keyword_candidates as (
    select id,row_number() over(order by rank_ix,id) as rank_ix from (
      select leg.*,row_number() over(partition by pool.candidate_id order by leg.rank_ix,leg.id) as identity_rank
      from keyword leg join pool on pool.id=leg.id
    ) ranked where identity_rank=1
  ),
  semantic_candidates as (
    select id,row_number() over(order by rank_ix,id) as rank_ix from (
      select leg.*,row_number() over(partition by pool.candidate_id order by leg.rank_ix,leg.id) as identity_rank
      from semantic leg join pool on pool.id=leg.id
    ) ranked where identity_rank=1
  ),
  legs as (
    select id, rank_ix, 's' as leg from structured_candidates where rank_ix <= (select n from leg_size)
    union all
    select id, rank_ix, 'k' from keyword_candidates where rank_ix <= (select n from leg_size)
    union all
    select id, rank_ix, 'v' from semantic_candidates where rank_ix <= (select n from leg_size)
  ),
  fused as (
    select (array_agg(id order by rank_ix,id))[1] as id,
           sum(1.0 / (coalesce(p_rrf_k, 50) + rank_ix))::double precision as score,
           max(case when leg = 's' then rank_ix end)::int as s_rank,
           max(case when leg = 'k' then rank_ix end)::int as k_rank,
           max(case when leg = 'v' then rank_ix end)::int as v_rank
    from legs join pool using(id)
    group by pool.candidate_id
  )
  select fused.id, fused.score, fused.s_rank, fused.k_rank, fused.v_rank,
         (select count(distinct candidate_id) from pool)::int
  from fused
  order by fused.score desc, fused.id
  limit least(greatest(coalesce(p_match_count, 30), 1), 100);
$$;

revoke all on function public.candidate_canonical_id(uuid,uuid),public.candidate_identity_keys(jsonb),public.candidate_identity_matches(uuid,jsonb),
  public.candidate_queue_identity(uuid,text,text,jsonb,uuid[],text),public.candidate_resolve_identity(uuid,jsonb,uuid,text,text,uuid,boolean,boolean),
  public.candidate_merge_identity(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.candidate_canonical_id(uuid,uuid),public.candidate_identity_keys(jsonb),public.candidate_identity_matches(uuid,jsonb),
  public.candidate_queue_identity(uuid,text,text,jsonb,uuid[],text),public.candidate_resolve_identity(uuid,jsonb,uuid,text,text,uuid,boolean,boolean),
  public.candidate_merge_identity(uuid,uuid,uuid,uuid) to service_role;
revoke all on function public.candidate_resolve_profiles(uuid,jsonb,uuid,text,text) from public,anon,authenticated;
grant execute on function public.candidate_resolve_profiles(uuid,jsonb,uuid,text,text) to service_role;
revoke all on function public.candidate_apply_identity_review(uuid,uuid,uuid,uuid,jsonb,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.candidate_apply_identity_review(uuid,uuid,uuid,uuid,jsonb,jsonb,boolean) to service_role;
revoke all on function public.candidate_finalize_identity_indexes() from public,anon,authenticated;
grant execute on function public.candidate_finalize_identity_indexes() to service_role;
notify pgrst,'reload schema';
commit;
