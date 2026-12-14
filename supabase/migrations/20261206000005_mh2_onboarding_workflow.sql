-- Install the MH2 lifecycle, permissions and application entry points together.
begin;

-- lifecycle

-- A rejected or duplicate handoff belongs to Recruitment until it acquires a case.
create table public.mh2_intakes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id),
  offer_id uuid unique references recruitment_offers(id) on delete cascade,
  case_id uuid unique references recruitment_onboarding_cases(id) on delete restrict,
  legacy_case_id uuid unique references recruitment_onboarding_cases(id) on delete restrict,
  profile jsonb not null default '{}',
  pay_cipher bytea,
  issues text[] not null default '{}',
  matches jsonb not null default '[]',
  previous_employee_id uuid references employee_profiles(id),
  property_id uuid references properties(id),
  owner_id uuid references users(id),
  manager_id uuid references users(id),
  hod_id uuid references users(id),
  created_by uuid references users(id),
  revision integer not null default 0,
  created_at timestamptz not null default now(),
  admitted_at timestamptz
);
create unique index mh2_offer_reference on mh2_intakes(organization_id,lower(trim(profile->>'offerRef'))) where admitted_at is not null;
create index mh2_pending_intakes on mh2_intakes(organization_id,property_id) where case_id is null;

-- Supabase Vault holds the key separately from the onboarding rows.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
do $$
begin
 if not exists(select from vault.decrypted_secrets where name='mh2_salary_v1') then
   perform vault.create_secret(gen_random_uuid()::text||gen_random_uuid()::text,'mh2_salary_v1','MH2 salary and released payroll inputs');
 end if;
end $$;
create function mh2_pay_key() returns text language sql stable set search_path=pg_catalog,pg_temp as $$
 select decrypted_secret from vault.decrypted_secrets where name='mh2_salary_v1'
$$;
create function mh2_seal_pay(p_id uuid,p_value jsonb) returns bytea language plpgsql set search_path=pg_catalog,extensions,public,pg_temp as $$
declare k text:=public.mh2_pay_key();
begin
 if nullif(k,'') is null then raise exception 'MH2 salary key unavailable'; end if;
 return pgp_sym_encrypt(jsonb_build_array(p_id,p_value)::text,k,'cipher-algo=aes256');
end $$;
create function mh2_open_pay(p_id uuid,p_bytes bytea) returns jsonb language plpgsql stable strict set search_path=pg_catalog,extensions,public,pg_temp as $$
declare value jsonb:=pgp_sym_decrypt(p_bytes,public.mh2_pay_key())::jsonb;
begin
 if (value->>0)::uuid is distinct from p_id then raise exception 'MH2 salary record could not be opened'; end if;
 return value->1;
end $$;
create function mh2_store_intake_pay() returns trigger language plpgsql set search_path=public,pg_temp as $$
declare fields text[]:=array['ctc','salaryTemplate','salaryBreakup']; pay jsonb;
begin
 if new.profile ?| fields then
   select jsonb_object_agg(key,value) into pay from jsonb_each(new.profile) where key=any(fields);
   new.pay_cipher:=mh2_seal_pay(new.id,coalesce(mh2_open_pay(new.id,new.pay_cipher),'{}')||pay);
   new.profile:=new.profile-fields;
 end if;
 return new;
end $$;
create trigger mh2_protect_intake_pay before insert or update of profile on mh2_intakes for each row execute function mh2_store_intake_pay();
revoke all on function mh2_pay_key(),mh2_seal_pay(uuid,jsonb),mh2_open_pay(uuid,bytea),mh2_store_intake_pay() from public,anon,authenticated,service_role;

create table public.mh2_settings (
  organization_id uuid primary key references organizations(id),
  config jsonb not null,
  updated_by uuid not null references users(id),
  revision int not null default 1
);
create table public.mh2_locations (
  organization_id uuid not null references organizations(id),
  property_id uuid primary key references properties(id),
  owner_id uuid not null references users(id)
);
create table public.mh2_delegations (
  organization_id uuid not null references organizations(id),
  owner_id uuid not null references users(id),
  delegate_id uuid not null references users(id),
  starts date not null, ends date not null,
  primary key(organization_id,owner_id,delegate_id,starts), check(owner_id<>delegate_id and ends>=starts)
);
create table public.mh2_lifecycle (
  case_id uuid primary key references recruitment_onboarding_cases(id),
  organization_id uuid not null references organizations(id),
  phase text not null default 'documents' check(phase in ('documents','verification','approval','ready','induction','probation','letter','closed','withdrawn','no_show','separation')),
  original_joining_date date not null,
  verification text check(verification in ('pending','clear','discrepancy','unable')),
  verification_report text,
  approval_head jsonb, approval_hod jsonb,
  date_request jsonb, candidate_response_at timestamptz,
  buddy_id uuid references users(id),
  probation_end date, review_opens date, review_round integer not null default 1,
  recommendation jsonb, hod_review jsonb, final_review jsonb, default_outcome text,
  closed_at timestamptz, portal_reopened_at timestamptz, exit_case_id uuid, owns_exit boolean not null default false,
  revision integer not null default 0
);
create table public.mh2_tasks (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references mh2_lifecycle(case_id),
  code text not null, kind text not null check(kind in ('induction','checkin','feedback','policy','training','it','admin')),
  label text not null, resource text, assignee_id uuid references users(id), due_on date not null,
  mandatory boolean not null default true, acknowledged_at timestamptz, completed_at timestamptz,
  response text, concern boolean not null default false, unique(case_id,code)
);
create index mh2_task_due on mh2_tasks(due_on) where completed_at is null;
create table public.mh2_letters (
  id uuid primary key default gen_random_uuid(), case_id uuid not null references mh2_lifecycle(case_id),
  round integer not null, outcome text not null, body text not null, released_at timestamptz, released_by uuid references users(id),
  unique(case_id,round)
);
create table public.mh2_history (
  id bigint generated always as identity primary key, organization_id uuid not null references organizations(id),
  case_id uuid, intake_id uuid, actor_id uuid, delegated_by uuid, event text not null, details jsonb not null default '{}',
  occurred_at timestamptz not null default now()
);
create index mh2_case_history on mh2_history(case_id,id);
create table public.mh2_deliveries (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id), case_id uuid,
  event_key text not null, recipient text not null, title text not null, message text not null, channel text not null check(channel in ('app','email')),
  due_at timestamptz not null default now(), attempts integer not null default 0, claim uuid, sent_at timestamptz, suppressed_at timestamptz,
  unique(organization_id,event_key,recipient,channel)
);
create index mh2_delivery_due on mh2_deliveries(due_at) where sent_at is null;
create index mh2_delivery_case on mh2_deliveries(case_id,due_at);
create index mh2_intake_list on mh2_intakes(organization_id,created_at desc,id);
alter table employee_profiles add column if not exists actual_joining_date date,
  add column if not exists onboarding_employment_type text, add column if not exists onboarding_grade text,
  add column if not exists pf_eligible boolean, add column if not exists previous_employee_id uuid references employee_profiles(id);
alter table hr_payroll_joiners add column if not exists payroll_month date, add column if not exists arrears boolean,
  add column if not exists released_at timestamptz;
create table public.mh2_payroll_calendar (
  organization_id uuid not null references organizations(id), payroll_month date not null, cutoff date not null,
  primary key(organization_id,payroll_month), check(payroll_month=date_trunc('month',cutoff)::date)
);

do $permissions$
declare t text;
begin
  foreach t in array array['mh2_intakes','mh2_settings','mh2_locations','mh2_delegations','mh2_lifecycle','mh2_tasks','mh2_letters','mh2_history','mh2_deliveries','mh2_payroll_calendar'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on table public.%I from public,anon,authenticated,service_role',t);
  end loop;
end $permissions$;

create function public.mh2_role(p_org uuid,p_actor uuid,variadic roles text[]) returns boolean
language sql stable set search_path=public,pg_temp as $$
 select exists(select from recruitment_internal_roles(p_org,p_actor) r where r.user_id=p_actor and r.role=any(roles))
$$;
create function public.mh2_site_access(p_org uuid,p_actor uuid,p_site uuid) returns boolean
language sql stable set search_path=public,pg_temp as $$
 select exists(select from property_memberships m join properties p on p.id=m.property_id where m.user_id=p_actor
   and m.is_active and p.organization_id=p_org and p.id=p_site and (m.organization_id is null or m.organization_id=p_org))
$$;
create function public.mh2_delegator(p_org uuid,p_actor uuid,p_owner uuid) returns uuid language sql stable set search_path=public,pg_temp as $$
 select d.owner_id from mh2_delegations d where d.organization_id=p_org and d.delegate_id=p_actor and d.owner_id=p_owner
   and (now() at time zone 'Asia/Kolkata')::date between starts and ends
   and mh2_role(p_org,p_actor,'hr','hr_executive') and mh2_role(p_org,p_owner,'hr','hr_executive') limit 1
$$;
create function mh2_fulfills(p_org uuid,p_actor uuid,p_kind text) returns boolean language sql stable set search_path=public,pg_temp as $$
 select p_kind in ('it','admin') and exists(select from recruitment_internal_roles(p_org,p_actor) where user_id=p_actor) and
 (mh2_role(p_org,p_actor,p_kind) or coalesce(((select config from mh2_settings where organization_id=p_org)->(p_kind||'Owners')) ? p_actor::text,false))
$$;
create function public.mh2_visible(i mh2_intakes,p_actor uuid) returns boolean language sql stable set search_path=public,pg_temp as $$
 select exists(select from recruitment_internal_roles(i.organization_id,p_actor) where user_id=p_actor) and (
   mh2_role(i.organization_id,p_actor,'hr_head','director') or
   (mh2_site_access(i.organization_id,p_actor,i.property_id) and (mh2_role(i.organization_id,p_actor,'hr_ops','hr','hr_executive','site_head')
    or exists(select from mh2_settings s where s.organization_id=i.organization_id and s.config->'siteHeads'->>i.property_id::text=p_actor::text))) or
   mh2_delegator(i.organization_id,p_actor,i.owner_id) is not null or
   (i.admitted_at is not null and p_actor in (i.manager_id,i.hod_id)) or (i.admitted_at is null and p_actor=i.created_by) or
   exists(select from recruitment_onboarding_cases c join employee_profiles e on e.id=c.employee_profile_id where c.id=i.case_id and e.user_id=p_actor) or
   exists(select from mh2_tasks t where t.case_id=i.case_id and (t.assignee_id=p_actor or (t.kind in ('it','admin') and mh2_fulfills(i.organization_id,p_actor,t.kind)))))
$$;
create function public.mh2_ops(i mh2_intakes,p_actor uuid) returns boolean language sql stable set search_path=public,pg_temp as $$
 select mh2_role(i.organization_id,p_actor,'hr_ops') and mh2_site_access(i.organization_id,p_actor,i.property_id)
$$;
create function public.mh2_setting(p_org uuid) returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('noShowDays',7,'reviewLeadDays',30,'checkinDays',jsonb_build_array(7,30,60),
   'probationMonths',jsonb_build_object('onroll',6,'intern',0),'defaultOutcome','pending_review',
   'reminderHours',jsonb_build_array(24,48),'medicalTypes','[]'::jsonb,'employeeCodePrefix','E',
   'employeeCodeDigits',3,'overdueDays',3,'ackHours',24,'inductionDays',jsonb_build_array(0,1),
   'packs','[]'::jsonb,'gradeRules','{}'::jsonb,'departmentPlans','{}'::jsonb,'letterTemplates','{}'::jsonb)
   || coalesce((select config from mh2_settings where organization_id=p_org),'{}')
$$;
create function public.mh2_audit(p_org uuid,p_case uuid,p_intake uuid,p_actor uuid,p_event text,p_details jsonb default '{}')
returns void language sql set search_path=public,pg_temp as $$
 insert into mh2_history(organization_id,case_id,intake_id,actor_id,delegated_by,event,details)
 values(p_org,p_case,p_intake,p_actor,(select mh2_delegator(p_org,p_actor,i.owner_id) from mh2_intakes i where i.id=p_intake),
 p_event,p_details)
$$;
create function public.mh2_notice(p_org uuid,p_case uuid,p_key text,p_recipient text,p_title text,p_message text,p_channel text default 'app')
returns void language sql set search_path=public,pg_temp as $$
 insert into mh2_deliveries(organization_id,case_id,event_key,recipient,title,message,channel)
 select p_org,p_case,p_key,p_recipient,p_title,p_message||case when p_channel='app' then E'\n'||case
   when lower(p_title) like '%probation%' then 'परिवीक्षा की समीक्षा या निर्णय देखने के लिए ऑनबोर्डिंग खोलें।'
   when lower(p_title) like '%document%' then 'दस्तावेज़ की स्थिति और आवश्यक कार्रवाई देखने के लिए ऑनबोर्डिंग खोलें।'
   when lower(p_title) like '%induction%' then 'परिचय सत्र की तारीख़ और कार्य देखने के लिए ऑनबोर्डिंग खोलें।'
   when lower(p_title) like '%joining%' then 'जॉइनिंग की जानकारी और तारीख़ देखने के लिए ऑनबोर्डिंग खोलें।'
   when lower(p_title) like '%buddy%' then 'अपने सहयोगी की जानकारी देखने के लिए ऑनबोर्डिंग खोलें।'
   else 'इस सूचना का विवरण और अगला कार्य देखने के लिए ऑनबोर्डिंग खोलें।' end else '' end,p_channel where nullif(trim(p_recipient),'') is not null
 on conflict(organization_id,event_key,recipient,channel) do nothing
$$;
create function public.mh2_notify_roles(p_org uuid,p_case uuid,p_key text,p_title text,p_message text,variadic roles text[])
returns void language sql set search_path=public,pg_temp as $$
 select mh2_notice(p_org,p_case,p_key,r.user_id::text,p_title,p_message) from
 (select distinct user_id from recruitment_internal_roles(p_org,null) where role=any(roles) and (role not in ('hr_ops','hr','hr_executive') or p_case is null or
 exists(select from mh2_intakes i where i.case_id=p_case and mh2_site_access(p_org,user_id,i.property_id)))) r
$$;
-- A suppressed edit records the attempted action without rolling its evidence back.
create function public.mh2_protect_history() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
  insert into mh2_history(organization_id,case_id,intake_id,actor_id,event,details)
    values(old.organization_id,old.case_id,old.intake_id,auth.uid(),'audit_edit_denied',
      jsonb_build_object('entry',old.id,'operation',tg_op,'databaseRole',session_user));
  return null;
end $$;
create trigger mh2_protect_history before delete or update on mh2_history for each row execute function mh2_protect_history();
-- The service account can attempt a change, but the trigger suppresses it and appends denial evidence.
grant select,update,delete on mh2_history to service_role;

create function public.mh2_checklist(p_org uuid,p_type text,p_pf boolean) returns jsonb language sql volatile set search_path=public,pg_temp as $$
 with items(code,label,required,applicable) as (values
 ('photo','Photograph',true,true),('identity','Identity and address proof',true,true),('pan','PAN',true,true),
 ('education','Educational certificates',p_type<>'contract',true),('relieving','Previous employer relieving letter',p_type='onroll',p_type<>'intern'),
 ('slips','Last three salary slips',p_type='onroll',p_type<>'intern'),('bank','Bank proof',true,true),
 ('pf','Provident fund member details',p_type='onroll' or p_pf,p_type<>'intern'),
 ('appointment','Signed appointment letter',true,true),('medical','Medical or fitness certificate',true,(mh2_setting(p_org)->'medicalTypes') ? p_type))
 select coalesce(jsonb_agg(jsonb_build_object('id',gen_random_uuid(),'code',code,'label',label,'kind','document','status','pending',
 'required',required) || case when code='appointment' then '{"appointmentLetter":true}'::jsonb else '{}'::jsonb end),'[]') from items where applicable
$$;
-- PostgreSQL grants EXECUTE to PUBLIC by default. Only the application RPCs receive service grants.
do $private$ declare f regprocedure; begin
 for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in
 ('mh2_role','mh2_site_access','mh2_delegator','mh2_fulfills','mh2_visible','mh2_ops','mh2_setting','mh2_audit','mh2_notice','mh2_notify_roles','mh2_protect_history','mh2_checklist')
 loop execute format('revoke all on function %s from public,anon,authenticated,service_role',f); end loop;
end $private$;

-- admission

create function public.mh2_mobile(s text) returns text language sql immutable as $$
 select nullif(regexp_replace(regexp_replace(s,'[^0-9]','','g'),'^91([0-9]{10})$','\1'),'')
$$;
create function public.mh2_matches(i mh2_intakes) returns jsonb language sql stable set search_path=public,pg_temp as $$
 with people as (
  select e.id,'employee'::text kind,concat_ws(' ',e.first_name,e.last_name) as name,e.phone,e.email,
    coalesce(to_jsonb(e)->>'date_of_birth',p.profile->>'dob') dob,e.is_active active
  from employee_profiles e left join recruitment_onboarding_cases c on c.employee_profile_id=e.id left join mh2_intakes p on p.case_id=c.id
  where e.organization_id=i.organization_id
  union all
  select q.case_id,'case',q.person->>'name',q.person->>'phone',q.person->>'email',p.profile->>'dob',true
  from hr_onboarding_workspace q left join mh2_intakes p on p.case_id=q.case_id
  where q.organization_id=i.organization_id and q.case_id is not null and q.activated_at is null and not q.cancelled
   and q.case_id is distinct from i.case_id and q.case_id is distinct from i.legacy_case_id and (i.offer_id is null or q.offer_id is distinct from i.offer_id)
 ), scores as (
  select *,case when mh2_mobile(phone)=mh2_mobile(i.profile->>'phone') then 1
   when lower(trim(email))=lower(trim(i.profile->>'email')) then 2
   when lower(trim(name))=lower(trim(i.profile->>'name')) and dob=i.profile->>'dob' then 3 end as rank from people)
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'name',name,'active',active,'match',
   case rank when 1 then 'mobile' when 2 then 'email' else 'name and birth date' end) order by rank,id),'[]') from scores where rank is not null
$$;

alter function public.recruitment_open_onboarding(uuid,uuid,timestamptz) rename to mh2_open_admitted_offer;
revoke execute on function public.mh2_open_admitted_offer(uuid,uuid,timestamptz) from service_role;

create function public.mh2_admit(p_org uuid,p_id uuid,p_actor uuid,p_decision jsonb default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; p jsonb; missing text[]:='{}'; k text; site uuid; manager uuid; hod uuid; owner_id_value uuid;
  cfg jsonb:=mh2_setting(p_org); identity_matches jsonb; previous_id uuid; chosen jsonb; hide_notice boolean; c uuid; built jsonb; person jsonb;
  card jsonb; legacy_list jsonb; available boolean; role_type text;
begin
  -- Use offer -> organization -> intake -> case lock order on admission and replay.
  perform 1 from recruitment_offers where organization_id=p_org and id=(select offer_id from mh2_intakes where id=p_id and organization_id=p_org) for update;
  perform 1 from organizations where id=p_org for no key update;
  select * into strict i from mh2_intakes where id=p_id and organization_id=p_org for update;
  if i.admitted_at is not null then return jsonb_build_object('id',i.case_id,'created',false); end if;
  p:=i.profile||coalesce(mh2_open_pay(i.id,i.pay_cipher),'{}'); role_type:=p->>'employmentType';
  if nullif(p->>'probationMonths','') is null then
    p:=p||jsonb_strip_nulls(jsonb_build_object('probationMonths',coalesce(cfg->'gradeRules'->(p->>'grade')->>role_type,cfg->'probationMonths'->>role_type)));
    update mh2_intakes set profile=p where id=i.id;
  end if;
  foreach k in array array['name','dob','gender','phone','email','address','role','department','location','site','manager','employmentType','grade',
    'ctc','salaryTemplate','offerDate','offerRef','approvalRef','joiningDate','noticeServed','probationMonths','requisition','requisitionType','source'] loop
    if nullif(trim(p->>k),'') is null then missing:=array_append(missing,k); end if;
  end loop;
  foreach k in array array['dob','offerDate','joiningDate'] loop
    if nullif(p->>k,'') is not null then
      begin
        if (p->>k) !~ '^\d{4}-\d{2}-\d{2}$' or not isfinite((p->>k)::date) or (k='dob' and (p->>k)::date>=current_date) then missing:=array_append(missing,'valid '||k); end if;
      exception when datetime_field_overflow or invalid_datetime_format then missing:=array_append(missing,'valid '||k);
      end;
    end if;
  end loop;
  if (p->>'noticeServed') is not null and (p->>'noticeServed') !~ '^[0-9]{1,4}$' then missing:=array_append(missing,'notice served in days'); end if;
  if p->>'requisitionType'='replacement' and nullif(trim(p->>'replaces'),'') is null then missing:=array_append(missing,'replaces'); end if;
  if p->>'email' is not null and p->>'email' !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then missing:=array_append(missing,'valid email'); end if;
  if p->>'phone' is not null and coalesce(length(mh2_mobile(p->>'phone')),0) not between 7 and 15 then missing:=array_append(missing,'valid mobile'); end if;
  if role_type is not null and role_type not in ('onroll','intern','contract') then missing:=array_append(missing,'employment type'); end if;
  if nullif(p->>'ctc','') is not null and ((p->>'ctc') !~ '^\d{1,12}(\.\d{1,2})?$') then missing:=array_append(missing,'valid CTC'); end if;
  if nullif(p->>'probationMonths','') is not null and (p->>'probationMonths') !~ '^([0-9]|[12][0-9]|3[0-6])$' then missing:=array_append(missing,'valid probation period'); end if;
  if p->>'requisitionType' is not null and p->>'requisitionType' not in ('new','replacement') then missing:=array_append(missing,'requisition type'); end if;
  select (array_agg(id))[1] into site from properties where organization_id=p_org and
    (id::text=p->>'site' or lower(trim(p->>'site')) in (lower(trim(name)),lower(trim(code)))) having count(*)=1;
  if site is null then missing:=array_append(missing,'registered site'); end if;
  select user_id into manager from recruitment_internal_roles(p_org,null) where user_id::text=p->>'manager' limit 1;
  if manager is null then missing:=array_append(missing,'active reporting manager'); end if;
  select (h->>'userId')::uuid into hod from organization_settings s,jsonb_array_elements(coalesce(s.recruitment_config->'departmentHeads','[]')) h
   where s.organization_id=p_org and lower(trim(h->>'department'))=lower(trim(p->>'department'))
   and exists(select from recruitment_internal_roles(p_org,null) where user_id::text=h->>'userId') limit 1;
  if hod is null then missing:=array_append(missing,'department head assignment'); end if;
  select l.owner_id into owner_id_value from mh2_locations l where l.organization_id=p_org and l.property_id=site and
    mh2_role(p_org,l.owner_id,'hr','hr_executive') and mh2_site_access(p_org,l.owner_id,site);
  if owner_id_value is null then select (array_agg(distinct r.user_id))[1] into owner_id_value from recruitment_internal_roles(p_org,null) r
   where r.role in ('hr','hr_executive') and mh2_site_access(p_org,r.user_id,site) having count(distinct r.user_id)=1; end if;
  if owner_id_value is null then missing:=array_append(missing,'location HR owner'); end if;
  update mh2_intakes set property_id=site,owner_id=owner_id_value,manager_id=manager,hod_id=hod where id=i.id;
  if cardinality(missing)>0 then
    if i.issues is distinct from missing then
      perform mh2_audit(p_org,null,i.id,p_actor,'handoff_incomplete',jsonb_build_object('fields',missing));
      perform mh2_notice(p_org,null,i.id||':missing:'||md5(missing::text),i.created_by::text,'Complete the onboarding handoff',array_to_string(missing,', '));
    end if;
    update mh2_intakes set issues=missing,matches='[]' where id=i.id;
    return jsonb_build_object('created',false,'intakeId',i.id,'issues',missing);
  end if;
  -- Resolve the reference before creating any employee or checklist.
  select case_id into c from mh2_intakes where organization_id=p_org and admitted_at is not null and lower(trim(profile->>'offerRef'))=lower(trim(p->>'offerRef'));
  if c is not null then
    perform mh2_audit(p_org,c,i.id,p_actor,'duplicate_offer_ignored');
    update mh2_intakes set issues=array['Offer reference already admitted'] where id=i.id;
    return jsonb_build_object('created',false,'duplicate',true);
  end if;
  identity_matches:=mh2_matches(i);
  if jsonb_array_length(identity_matches)>0 then
    if p_decision is null then
      if i.matches is distinct from identity_matches then perform mh2_notify_roles(p_org,null,i.id||':duplicate','Review a possible duplicate','An onboarding handoff needs an identity decision.','hr_ops'); end if;
      update mh2_intakes set matches=identity_matches,issues=array['Identity review required'] where id=i.id;
      return jsonb_build_object('created',false,'duplicate',true,'intakeId',i.id);
    end if;
    if not mh2_role(p_org,p_actor,'hr_ops') or not mh2_site_access(p_org,p_actor,site) then raise insufficient_privilege; end if;
    if i.matches is distinct from identity_matches then raise exception using errcode='P4090',message='Review the current identity matches before deciding.'; end if;
    if nullif(trim(p_decision->>'reason'),'') is null or p_decision->>'kind' is null or p_decision->>'kind' not in ('different','rehire','same') then
      raise exception using errcode='P4000',message='Record the identity decision and reason.'; end if;
    if p_decision->>'kind'<>'different' then
      select value into chosen from jsonb_array_elements(identity_matches) where value->>'id'=p_decision->>'matchId';
      if chosen is null then raise exception using errcode='P4090',message='Refresh the possible matches.'; end if;
      if p_decision->>'kind'='rehire' then
        if chosen->>'kind'<>'employee' or (chosen->>'active')::boolean then raise exception using errcode='P4090',message='Choose a previous inactive employee.'; end if;
        previous_id:=(chosen->>'id')::uuid;
      else
        update mh2_intakes set matches=identity_matches,issues=array['Linked to existing person'],profile=profile||jsonb_build_object('matchedId',chosen->>'id') where id=i.id;
        perform mh2_audit(p_org,null,i.id,p_actor,'linked_existing_person',p_decision);
        return jsonb_build_object('created',false,'linked',true);
      end if;
    end if;
    perform mh2_audit(p_org,null,i.id,p_actor,'identity_resolved',p_decision);
  end if;
  if i.legacy_case_id is not null then
    select id into c from recruitment_onboarding_cases where organization_id=p_org and id=i.legacy_case_id and activated_at is null and status<>'cancelled' and onboarding_removed_at is null for update;
    if c is null then raise exception using errcode='P4090',message='The historical case changed. Review it before continuing.'; end if;
  elsif i.offer_id is not null then
    built:=mh2_open_admitted_offer(p_org,i.offer_id,now()); c:=(built->>'id')::uuid;
    if c is null then raise exception using errcode='P4090',message='The offer is no longer available for onboarding.'; end if;
  else
    person:=jsonb_build_object('name',p->>'name','email',lower(trim(p->>'email')),'phone',p->>'phone','role',p->>'role','department',p->>'department','location',p->>'location');
    insert into recruitment_onboarding_cases(organization_id,manual_hire,joining_date,started_at)
      values(p_org,person,(p->>'joiningDate')::date,now()) returning id into c;
  end if;
  update mh2_intakes set case_id=c,admitted_at=now(),issues='{}',matches=identity_matches,previous_employee_id=previous_id,revision=revision+1 where id=i.id;
  insert into mh2_lifecycle(case_id,organization_id,original_joining_date) values(c,p_org,(p->>'joiningDate')::date);
  select checklist into legacy_list from recruitment_onboarding_cases where id=c;
  if i.legacy_case_id is null and exists(select from recruitment_onboarding_cases where id=c and finalized_at is not null) then
    raise exception using errcode='P4090',message='This existing finalized case needs a reviewed checklist migration.'; end if;
  card:=mh2_checklist(p_org,role_type,coalesce((p->>'pfApplicable')::boolean,false));
  if i.legacy_case_id is not null then
    card:=mh2_merge_checklist(c,card,legacy_list);
    perform mh2_audit(p_org,c,i.id,p_actor,'historical_checklist_adopted',jsonb_build_object('items',jsonb_array_length(legacy_list)));
  end if;
  -- Carry over custom preparation tasks when the salary-stage draft is adopted.
  select card||coalesce(jsonb_agg(old),'[]') into card from jsonb_array_elements(legacy_list) old where
    not exists(select from jsonb_array_elements(card) n where n->>'id'=old->>'id' or lower(n->>'label')=lower(old->>'label'));
  update recruitment_onboarding_cases set checklist=card,joining_date=(p->>'joiningDate')::date,finalized_at=coalesce(finalized_at,now()),revision=revision+1 where id=c;
  if i.legacy_case_id is not null then insert into mh2_document_mail(case_id) values(c) on conflict do nothing; end if;
  perform mh2_audit(p_org,c,i.id,p_actor,'case_admitted');
  perform mh2_notice(p_org,c,c||':owner',owner_id_value::text,'New onboarding case','Review the new joiner checklist.');
  perform mh2_notice(p_org,c,c||':manager',manager::text,'New joiner welcome','The candidate has been invited to complete their private checklist.');
  perform mh2_notice(p_org,c,c||':manager-email',(select email from users where id=manager),'New joiner welcome','Your new joiner has been sent their onboarding checklist.','email');
  return jsonb_build_object('id',c,'created',true);
end $$;

create or replace function public.recruitment_open_onboarding(p_org uuid,p_offer uuid,p_now timestamptz)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare o recruitment_offers%rowtype; h recruitment_handovers%rowtype; p candidates%rowtype; pos candidate_positions%rowtype;
  req jsonb; application jsonb; profile jsonb; intake mh2_intakes%rowtype; existing_case uuid; employment text; manager_ref uuid;
begin
 select * into o from recruitment_offers where organization_id=p_org and id=p_offer for update;
 if not found or o.status not in ('accepted','joined') or o.onboarding_removed_at is not null then return null; end if;
 select * into h from recruitment_handovers where organization_id=p_org and offer_id=p_offer;
 if not found then return null; end if;
 select * into intake from mh2_intakes where organization_id=p_org and offer_id=p_offer;
 if found then
   if intake.admitted_at is not null then
     if not exists(select from mh2_history where intake_id=intake.id and event='offer_replayed') then perform mh2_audit(p_org,intake.case_id,intake.id,null,'offer_replayed'); end if;
     return jsonb_build_object('id',intake.case_id,'created',false); end if;
   if intake.profile ? 'matchedId' then return null; end if;
   if not exists(select from mh2_history where intake_id=intake.id and event='offer_replayed') then perform mh2_audit(p_org,intake.case_id,intake.id,null,'offer_replayed'); end if;
   if intake.profile->>'joiningDate' is distinct from o.joining_date::text then update mh2_intakes set profile=mh2_intakes.profile||jsonb_build_object('joiningDate',o.joining_date),revision=revision+1 where id=intake.id; end if;
   return mh2_admit(p_org,intake.id,null);
 end if;
 select id into existing_case from recruitment_onboarding_cases where organization_id=p_org and offer_id=p_offer and finalized_at is not null;
 if existing_case is not null then return jsonb_build_object('id',existing_case,'created',false); end if;
 if o.status='joined' then return null; end if;
 select * into p from candidates where organization_id=p_org and id=o.candidate_id and removed_at is null;
 if not found then return null; end if;
 select * into pos from candidate_positions where organization_id=p_org and id=o.position_id;
 select to_jsonb(r) into req from recruitment_requisitions r where organization_id=p_org and id=coalesce(o.requisition_id,pos.requisition_id);
 employment:=case pos.employment_type when 'full_time' then 'onroll' when 'internship' then 'intern' when 'contract' then 'contract' end;
 select to_jsonb(a) into application from candidate_applications a where a.organization_id=p_org and a.id=o.application_id and a.candidate_id=p.id;
 select (array_agg(u.id))[1] into manager_ref from users u where exists(select from recruitment_internal_roles(p_org,null) r where r.user_id=u.id) and
 (u.id::text=coalesce(req->>'reporting_manager_id',req->>'reporting_manager') or lower(trim(u.full_name))=lower(trim(req->>'reporting_manager'))) having count(*)=1;
 profile:=jsonb_strip_nulls(jsonb_build_object('name',p.full_name,'email',p.email,'phone',p.phone,'dob',coalesce(p.date_of_birth::text,application->>'date_of_birth'),
  'gender',to_jsonb(p)->>'gender','address',to_jsonb(p)->>'current_address','role',pos.title,'department',pos.department,'location',pos.location,
  'site',pos.location,'employmentType',employment,'grade',to_jsonb(pos)->>'grade','manager',manager_ref,
  'ctc',o.proposed_ctc,'salaryBreakup',o.breakup,'salaryTemplate',case when coalesce(o.breakup,'{}')<>'{}'::jsonb then 'Approved offer '||o.id end,
  'offerDate',(o.released_at at time zone 'Asia/Kolkata')::date,'offerRef',o.id,'approvalRef',case when o.released_at is not null then o.id||'/'||o.approval_revision end,
  'joiningDate',o.joining_date,'noticeServed',coalesce(application->>'notice_period_days',to_jsonb(p)->>'notice_period_days'),
  'requisition',req->>'id','requisitionType',req->>'request_type','replaces',req->>'replacing_name','source',coalesce(application->>'candidate_source',to_jsonb(p)->>'candidate_source'),'candidateId',p.id,'applicationId',o.application_id));
 insert into mh2_intakes(organization_id,offer_id,profile,created_by) values(p_org,p_offer,profile,o.created_by) returning * into intake;
 return mh2_admit(p_org,intake.id,null);
end $$;

revoke all on function mh2_mobile(text),mh2_matches(mh2_intakes),mh2_admit(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
revoke all on function recruitment_open_onboarding(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function recruitment_open_onboarding(uuid,uuid,timestamptz) to service_role;

-- progression

create table public.mh2_code_sequences(organization_id uuid primary key references organizations(id), last_number bigint not null);
alter table mh2_code_sequences enable row level security;
revoke all on mh2_code_sequences from public,anon,authenticated,service_role;
alter table mh2_lifecycle add column verification_round integer not null default 0;
alter table mh2_intakes add column submitted_by uuid;
create function public.mh2_start_verification() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare flow mh2_lifecycle%rowtype; i mh2_intakes%rowtype; partner text;
begin
 select * into flow from mh2_lifecycle where case_id=new.id for update;
 if not found or new.activated_at is not null or flow.phase not in ('documents','verification','approval','ready') then return new; end if;
 select * into strict i from mh2_intakes where case_id=new.id;
 if exists(select from jsonb_array_elements(new.checklist) e where e->>'kind'='document' and (e->>'required')::boolean and e->>'status'<>'verified') then
   if flow.phase<>'documents' then
     update mh2_lifecycle set phase='documents',verification=null,verification_report=null,approval_head=null,approval_hod=null,revision=revision+1 where case_id=new.id;
   end if;
 elsif flow.phase='documents' then
   update mh2_lifecycle set phase='verification',verification='pending',verification_round=verification_round+1,revision=revision+1 where case_id=new.id;
   partner:=mh2_setting(i.organization_id)->>'verificationEmail';
   perform mh2_notice(i.organization_id,new.id,new.id||':bgv:'||(flow.verification_round+1),partner,'Background verification requested',
     'Please contact HR Operations regarding onboarding reference '||new.id||'.','email');
   perform mh2_notice(i.organization_id,new.id,new.id||':bgv:'||(flow.verification_round+1),i.owner_id::text,'Background verification pending','Mandatory documents have been verified.');
   perform mh2_notify_roles(i.organization_id,new.id,new.id||':bgv:'||(flow.verification_round+1),'Background verification pending','Review the verification request.','hr_ops');
   perform mh2_audit(i.organization_id,new.id,i.id,null,'verification_opened');
 end if;
 return new;
end $$;
create trigger mh2_start_verification after update of checklist on recruitment_onboarding_cases for each row execute function mh2_start_verification();

create function public.mh2_file_access(p_org uuid,p_case uuid,p_actor uuid,p_location text,p_read boolean) returns boolean
language sql stable set search_path=public,pg_temp as $$
 select coalesce((select mh2_ops(i,p_actor) or (p_read and mh2_role(p_org,p_actor,'hr_head','director')) from mh2_intakes i where i.case_id=p_case and i.organization_id=p_org),
  mh2_document_reviewer(p_org,p_actor,p_location,p_read))
$$;
do $bind$ declare f text:=pg_get_functiondef('mh2_document_file(uuid,uuid,uuid,uuid,text,text,text,text,uuid)'::regprocedure);
begin
 if strpos(f,'mh2_document_reviewer(p_org,p_actor,q.person->>''location'',p_ciphertext is null)')=0 then raise exception 'Unexpected document workflow version'; end if;
 f:=replace(f,'mh2_document_reviewer(p_org,p_actor,q.person->>''location'',p_ciphertext is null)','mh2_file_access(p_org,p_case,p_actor,q.person->>''location'',p_ciphertext is null)');
 if strpos(f,'if p_actor is null and item->>')=0 then raise exception 'Unexpected document permission block'; end if;
 execute replace(f,'if p_actor is null and item->>',$guard$if p_actor is not null and item->>'code' in ('identity','pan','bank','pf') and
   not (mh2_role(p_org,p_actor,'hr_head') or exists(select from mh2_intakes i where i.case_id=p_case and mh2_ops(i,p_actor))) then raise insufficient_privilege; end if;
  if p_actor is null and item->>$guard$);
end $bind$;
drop function public.mh2_reviewable_cases(uuid,uuid);
create function public.mh2_reviewable_cases(p_org uuid,p_actor uuid) returns table(id uuid,can_review boolean,managed boolean)
language sql stable security definer set search_path=public,pg_temp as $$
 select q.case_id,mh2_file_access(p_org,q.case_id,p_actor,q.person->>'location',false),exists(select from mh2_intakes i where i.case_id=q.case_id) from hr_onboarding_workspace q
 where q.organization_id=p_org and q.portal_enabled and mh2_file_access(p_org,q.case_id,p_actor,q.person->>'location',true) order by q.case_id
$$;
revoke all on function mh2_reviewable_cases(uuid,uuid) from public,anon,authenticated;
grant execute on function mh2_reviewable_cases(uuid,uuid) to service_role;
alter function public.recruitment_write_onboarding(uuid,uuid,text,jsonb) rename to mh2_legacy_writer;
revoke execute on function mh2_legacy_writer(uuid,uuid,text,jsonb) from service_role;
create function public.recruitment_write_onboarding(p_org uuid,p_actor uuid,p_name text,p_input jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare q hr_onboarding_workspace%rowtype; i mh2_intakes%rowtype; entry jsonb; result uuid;
begin
 if p_input->>'action'='add' then raise exception using errcode='P4090',message='Use the onboarding handoff form for a direct hire or rehire.'; end if;
 select * into q from hr_onboarding_workspace where organization_id=p_org and (id=(p_input->>'id')::uuid or offer_id=(p_input->>'offerId')::uuid);
 if not found then raise exception using errcode='P4040',message='Onboarding case unavailable.'; end if;
 select * into i from mh2_intakes where organization_id=p_org and (case_id=q.case_id or offer_id=q.offer_id);
 if found then
   if not coalesce(mh2_visible(i,p_actor),false) then raise insufficient_privilege; end if;
   if i.admitted_at is null or p_input->>'action'<>'review' then raise exception using errcode='P4090',message='Open the onboarding case workflow to continue.'; end if;
   if not mh2_ops(i,p_actor) then raise insufficient_privilege; end if;
   select value into entry from jsonb_array_elements(q.checklist) where value->>'id'=p_input->>'itemId';
   if entry->>'kind'='document' and (p_input->>'status'='received' or entry->>'hasSubmission' is distinct from 'true') then
     raise exception using errcode='P4090',message='Wait for the candidate submission.'; end if;
   result:=mh2_write_onboarding_base(p_org,p_actor,p_name,p_input);
   if p_input->>'status'='rejected' and entry->>'kind'='document' then
     insert into mh2_document_mail(case_id,item_id) values(result,(entry->>'id')::uuid) on conflict(case_id,item_id)
       do update set due_at=now(),sent_count=0,claim=null;
   end if;
   perform mh2_audit(p_org,result,i.id,p_actor,'document_review',p_input-'revision'-'action');
   return result;
 end if;
 if q.case_id is null then raise exception using errcode='P4090',message='Complete the Recruitment handoff before opening a case.'; end if;
 if p_input->>'action'='activate' and q.activated_at is null then raise exception using errcode='P4090',message='Continue this earlier case in the onboarding workspace before confirming joining.'; end if;
 if not mh2_document_reviewer(p_org,p_actor,q.person->>'location',true) then raise insufficient_privilege; end if;
 return mh2_legacy_writer(p_org,p_actor,p_name,p_input);
end $$;

create function public.mh2_assign_task(i mh2_intakes,p_code text,p_kind text,p_label text,p_user uuid,p_due date,p_resource text default null,p_mandatory boolean default true)
returns void language plpgsql set search_path=public,pg_temp as $$
declare task_id uuid;
begin
 insert into mh2_tasks(case_id,code,kind,label,assignee_id,due_on,resource,mandatory) values(i.case_id,p_code,p_kind,p_label,p_user,p_due,p_resource,p_mandatory)
 on conflict(case_id,code) do nothing returning id into task_id;
 if found then
   perform mh2_notice(i.organization_id,i.case_id,task_id||':assigned',p_user::text,p_label,'Open your onboarding tasks.');
   if p_kind='induction' then perform mh2_notice(i.organization_id,i.case_id,task_id||':assigned',i.manager_id::text,p_label,'Induction scheduled for '||p_due); end if;
   if p_kind in ('it','admin') then perform mh2_notify_roles(i.organization_id,i.case_id,task_id||':assigned',p_label,'An onboarding request is waiting in your queue.',p_kind); end if;
 end if;
end $$;

create function public.mh2_join(i mh2_intakes,p_actual date,p_actor uuid) returns void language plpgsql set search_path=public,pg_temp as $$
declare cfg jsonb:=mh2_setting(i.organization_id); p jsonb:=i.profile; employee_id uuid; new_code text; counter bigint; prefix text;
  months int; end_date date; step_days int; pack jsonb; plan jsonb; max_no bigint; profile_user uuid;
begin
 if p_actual is null or not isfinite(p_actual) or p_actual>(now() at time zone 'Asia/Kolkata')::date then raise exception using errcode='P4000',message='Enter the actual joining date, today or earlier.'; end if;
 if exists(select from recruitment_onboarding_cases c,jsonb_array_elements(c.checklist) e where c.id=i.case_id and (e->>'required')::boolean and e->>'status'<>'verified') then
   raise exception using errcode='P4090',message='Complete the required checklist before confirming joining.'; end if;
 perform 1 from organizations where id=i.organization_id for no key update;
 if exists(select from employee_profiles ep where ep.organization_id=i.organization_id and ep.is_active and lower(trim(ep.email))=lower(trim(p->>'email'))) then
   raise exception using errcode='P4090',message='An active employee already uses this email. Review the employee master.'; end if;
 prefix:=cfg->>'employeeCodePrefix';
 select coalesce(max(substr(employee_code,length(prefix)+1)::bigint),0) into max_no from employee_profiles
 where organization_id=i.organization_id and left(employee_code,length(prefix))=prefix and substr(employee_code,length(prefix)+1) ~ '^[0-9]{1,14}$';
 insert into mh2_code_sequences(organization_id,last_number) values(i.organization_id,max_no+1) on conflict(organization_id)
 do update set last_number=greatest(excluded.last_number,mh2_code_sequences.last_number+1) returning last_number into counter;
 new_code:=prefix||lpad(counter::text,greatest(length(counter::text),(cfg->>'employeeCodeDigits')::int),'0');
 -- A personal email never grants a login. User Management links the new record after verifying the account.
 insert into employee_profiles(organization_id,employee_code,first_name,last_name,email,phone,department,designation,location,reporting_manager_id,
   actual_joining_date,onboarding_employment_type,onboarding_grade,pf_eligible,previous_employee_id,is_active)
 values(i.organization_id,new_code,split_part(trim(p->>'name'),' ',1),trim(substr(trim(p->>'name'),length(split_part(trim(p->>'name'),' ',1))+1)),
   lower(trim(p->>'email')),p->>'phone',p->>'department',p->>'role',p->>'location',i.manager_id,p_actual,p->>'employmentType',p->>'grade',
   p->>'employmentType'='onroll' or (p->>'employmentType'='contract' and coalesce((p->>'pfApplicable')::boolean,false)),i.previous_employee_id,true)
 returning id,user_id into employee_id,profile_user;
 if i.offer_id is not null then
   update recruitment_offers set status='joined',joined_at=coalesce(joined_at,now()),updated_by=p_actor where id=i.offer_id and organization_id=i.organization_id and status in ('accepted','joined');
   if not found then raise exception using errcode='P4090',message='The accepted offer changed.'; end if;
 end if;
 update recruitment_onboarding_cases set employee_profile_id=employee_id,activated_at=now(),revision=revision+1 where id=i.case_id;
 insert into hr_payroll_joiners(onboarding_case_id,organization_id,employee_profile_id,employee_code,effective_date,confirmed_by)
 values(i.case_id,i.organization_id,employee_id,new_code,p_actual,p_actor);
 perform mh2_prepare_payroll(i.case_id);
 months:=(p->>'probationMonths')::int;
 end_date:=case when months>0 then (p_actual+make_interval(months=>months))::date end;
 update mh2_lifecycle set phase='induction',probation_end=end_date,review_opens=end_date-(cfg->>'reviewLeadDays')::int where case_id=i.case_id;
 plan:=coalesce(cfg->'departmentPlans'->(i.property_id||'/'||(p->>'department')),cfg);
 perform mh2_assign_task(i,'it','it','Provision employee access',null,p_actual);
 perform mh2_assign_task(i,'assets','admin','Issue employee assets',null,p_actual);
 perform mh2_assign_task(i,'hr-induction','induction','HR induction',i.owner_id,p_actual+(coalesce(plan->'inductionDays',cfg->'inductionDays')->>0)::int);
 perform mh2_assign_task(i,'department-induction','induction','Department induction',i.hod_id,p_actual+(coalesce(plan->'inductionDays',cfg->'inductionDays')->>1)::int);
 for step_days in select value::int from jsonb_array_elements_text(cfg->'checkinDays') loop
   perform mh2_assign_task(i,'checkin-'||step_days,'checkin','Day '||step_days||' manager check-in',i.manager_id,p_actual+step_days);
 end loop;
 perform mh2_assign_task(i,'employee-feedback','feedback','Day 30 employee feedback',profile_user,p_actual+30);
 for pack in select value from jsonb_array_elements(coalesce(plan->'packs',cfg->'packs')) loop
   perform mh2_assign_task(i,pack->>'kind'||'/'||(pack->>'version')||'/'||(pack->>'label'),pack->>'kind',pack->>'label'||' · '||(pack->>'version'),profile_user,p_actual,pack->>'url',(pack->>'mandatory')::boolean);
 end loop;
 perform mh2_notify_roles(i.organization_id,i.case_id,i.case_id||':joined','Employee joined','Actual joining date has been confirmed.','it','admin','finance','accounts');
 perform mh2_notice(i.organization_id,i.case_id,i.case_id||':joined',i.manager_id::text,'Your employee has joined','Review induction and check-in dates.');
 perform mh2_audit(i.organization_id,i.case_id,i.id,p_actor,'joined',jsonb_build_object('actualDate',p_actual,'employeeCode',new_code));
end $$;

create function public.mh2_close(i mh2_intakes,p_actor uuid) returns void language plpgsql set search_path=public,pg_temp as $$
declare l mh2_lifecycle%rowtype;
begin
 select * into strict l from mh2_lifecycle where case_id=i.case_id;
 if l.phase not in ('induction','letter') or (l.probation_end is not null and not exists(select from mh2_letters where case_id=i.case_id and round=l.review_round and outcome='confirm' and released_at is not null)) then
   raise exception using errcode='P4090',message='Release the approved confirmation letter before closure.'; end if;
 if not exists(select from mh2_tasks where case_id=i.case_id and kind='policy') or not exists(select from mh2_tasks where case_id=i.case_id and kind='training') then
   raise exception using errcode='P4090',message='Configure the applicable versioned policies and training before closure.'; end if;
 if l.buddy_id is null or exists(select from mh2_tasks where case_id=i.case_id and mandatory and completed_at is null) then
   raise exception using errcode='P4090',message='Assign a buddy and finish mandatory tasks, acknowledgements and training.'; end if;
 perform mh2_prepare_payroll(i.case_id);
 if not exists(select from hr_payroll_joiners where onboarding_case_id=i.case_id and payroll_month is not null) then
   raise exception using errcode='P4090',message='Payroll input held. Configure the payroll cut-off for the joining and processing months.'; end if;
 update mh2_lifecycle set phase='closed',closed_at=now() where case_id=i.case_id;
 perform mh2_notify_roles(i.organization_id,i.case_id,i.case_id||':closed','Onboarding closed','The joiner is available in the payroll input.','hr_ops','recruiter');
end $$;
revoke all on function mh2_start_verification(),mh2_file_access(uuid,uuid,uuid,text,boolean),mh2_assign_task(mh2_intakes,text,text,text,uuid,date,text,boolean),
 mh2_join(mh2_intakes,date,uuid),mh2_close(mh2_intakes,uuid),recruitment_write_onboarding(uuid,uuid,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function recruitment_write_onboarding(uuid,uuid,text,jsonb) to service_role;

-- case actions

create function public.mh2_update_intake(p_org uuid,p_actor uuid,p_id uuid,p_revision int,p_profile jsonb,p_decision jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; site uuid; merged jsonb; result jsonb;
begin
 perform 1 from recruitment_offers where organization_id=p_org and id=(select offer_id from mh2_intakes where id=p_id and organization_id=p_org) for update;
 perform 1 from organizations where id=p_org for no key update;
 select * into i from mh2_intakes where id=p_id and organization_id=p_org for update;
 if found then
   if not (mh2_role(p_org,p_actor,'hr_head') or mh2_ops(i,p_actor) or
     (i.offer_id is not null and i.created_by=p_actor and mh2_role(p_org,p_actor,'recruiter','hr','hr_ops'))) then raise insufficient_privilege; end if;
   if i.admitted_at is not null then return jsonb_build_object('id',i.case_id,'created',false); end if;
   if i.revision<>p_revision or i.profile ? 'matchedId' then raise exception using errcode='P4090',message='The handoff changed. Refresh it.'; end if;
   if i.legacy_case_id is not null then p_profile:=p_profile-'name'-'email'; end if;
   if i.offer_id is not null then
     -- The candidate address that receives the invitation must remain the verified Recruitment address.
     p_profile:=p_profile-'candidateId'-'email'-'name'-'offerRef'-'joiningDate'-'ctc';
     if i.legacy_case_id is not null and mh2_ops(i,p_actor) and mh2_open_pay(i.id,i.pay_cipher)->>'ctc' is null then
       p_profile:=p_profile||jsonb_build_object('ctc',(select proposed_ctc from recruitment_offers where id=i.offer_id));
     end if;
     if nullif(i.profile->>'approvalRef','') is not null then p_profile:=p_profile-'approvalRef'; end if;
   end if;
 else
   select id into site from properties where organization_id=p_org and id::text=p_profile->>'site';
   if not (mh2_role(p_org,p_actor,'hr_head') or (mh2_role(p_org,p_actor,'hr_ops') and mh2_site_access(p_org,p_actor,site))) then raise insufficient_privilege; end if;
   insert into mh2_intakes(id,organization_id,created_by) values(p_id,p_org,p_actor) returning * into i;
 end if;
 merged:=i.profile||p_profile;
 if p_profile ? 'site' and not mh2_role(p_org,p_actor,'hr_head') and not (i.offer_id is not null and i.created_by=p_actor and mh2_role(p_org,p_actor,'recruiter','hr')) and not exists
   (select from properties s where s.organization_id=p_org and s.id::text=merged->>'site' and mh2_site_access(p_org,p_actor,s.id)) then raise insufficient_privilege; end if;
 update mh2_intakes set profile=merged,revision=revision+1,submitted_by=p_actor where id=i.id;
 result:=mh2_admit(p_org,i.id,p_actor,p_decision);
 return result||jsonb_build_object('intakeId',i.id);
end $$;

create function public.mh2_end_offer(i mh2_intakes,p_actor uuid,p_phase text,p_reason text) returns void
language plpgsql set search_path=public,pg_temp as $$
begin
 if i.offer_id is not null then
   update recruitment_offers set status='dropped',dropped_reason=p_reason,updated_by=p_actor,updated_at=now()
     where id=i.offer_id and organization_id=i.organization_id and status='accepted';
   if not found then raise exception using errcode='P4090',message='Refresh the accepted offer before closing the case.'; end if;
   insert into recruitment_offer_events(organization_id,offer_id,action,reason,by_user)
     values(i.organization_id,i.offer_id,'dropped',p_reason,p_actor);
 end if;
 update recruitment_onboarding_cases set status='cancelled',revision=revision+1 where id=i.case_id;
 update mh2_lifecycle set phase=p_phase,closed_at=now() where case_id=i.case_id;
 perform mh2_notice(i.organization_id,i.case_id,i.case_id||p_phase,i.hod_id::text,'Pre-joining case closed','Review the vacancy with Recruitment.');
 perform mh2_notify_roles(i.organization_id,i.case_id,i.case_id||p_phase,'Pre-joining case closed','Review the vacancy and next steps.','recruiter','director');
end $$;

create function public.mh2_command(p_org uuid,p_actor uuid,p_case uuid,p_revision int,p_input jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; l mh2_lifecycle%rowtype; c recruitment_onboarding_cases%rowtype; t mh2_tasks%rowtype;
 op text:=p_input->>'action'; reason text:=nullif(trim(p_input->>'reason'),''); outcome text:=p_input->>'outcome';
 d date:=(p_input->>'date')::date; today date:=(now() at time zone 'Asia/Kolkata')::date;
 head boolean; ops boolean; executive boolean; employee uuid; buddy uuid; decision jsonb; opposite jsonb; cfg jsonb;
 new_end date; letter_body text; letter mh2_letters%rowtype; exit_id uuid; audit_details jsonb; stage text; q date;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not coalesce(mh2_visible(i,p_actor),false) then raise insufficient_privilege; end if;
 if i.offer_id is not null then perform 1 from recruitment_offers where id=i.offer_id and organization_id=p_org for update; end if;
 select * into strict c from recruitment_onboarding_cases where id=p_case and organization_id=p_org for update;
 select * into strict l from mh2_lifecycle where case_id=p_case for update;
 head:=mh2_role(p_org,p_actor,'hr_head'); ops:=mh2_ops(i,p_actor);
 executive:=(i.owner_id=p_actor and mh2_role(p_org,p_actor,'hr','hr_executive') and mh2_site_access(p_org,p_actor,i.property_id))
    or mh2_delegator(p_org,p_actor,i.owner_id) is not null;
 select user_id into employee from employee_profiles where id=c.employee_profile_id and organization_id=p_org;
 cfg:=mh2_setting(p_org);
 if i.offer_id is not null then perform set_config('mh2.authorized_offer',i.offer_id::text,true); end if;
 if op='join' and ops and c.activated_at is not null and exists(select from hr_payroll_joiners where onboarding_case_id=p_case and effective_date=d)
 then return p_case; end if;
 if l.revision is distinct from p_revision then raise exception using errcode='P4090',message='Another person updated the case. Refresh before saving.'; end if;
 if l.closed_at is not null and op<>'reopen' then raise exception using errcode='P4090',message='This case is closed.'; end if;
 decision:=jsonb_strip_nulls(jsonb_build_object('actor',p_actor,'at',now(),'outcome',outcome,'reason',reason,'date',d));
 audit_details:=decision-'actor'-'at';
 case op
 when 'resend_link' then
   if not (ops or coalesce(executive,false)) then raise insufficient_privilege; end if;
   if c.activated_at is not null then raise exception using errcode='P4090',message='The pre-joining portal has closed.'; end if;
   perform mh2_notice(p_org,p_case,p_case||':portal-link:'||floor(extract(epoch from now())/300),i.profile->>'email','Your private onboarding checklist','Open your private checklist to upload files or confirm the joining date.','email');
 when 'waive' then
   if not head then raise insufficient_privilege; end if;
   if reason is null or l.phase<>'documents' then raise exception using errcode='P4090',message='A pending relieving-letter waiver needs a reason.'; end if;
   if not exists(select from jsonb_array_elements(c.checklist) e where e->>'code'='relieving' and (e->>'required')::boolean) then raise exception using errcode='P4090',message='No mandatory relieving letter to waive.'; end if;
   update recruitment_onboarding_cases set checklist=(select jsonb_agg(case when e->>'code'='relieving' then e||jsonb_build_object('required',false,'waived',true) else e end order by n)
     from jsonb_array_elements(checklist) with ordinality x(e,n)),revision=revision+1 where id=p_case;
 when 'verification' then
   if not ops then raise insufficient_privilege; end if;
   if l.phase<>'verification' or nullif(p_input->>'report','') is null or outcome is null or outcome not in ('clear','discrepancy','unable') then raise exception using errcode='P4090',message='Attach the report after all mandatory documents are verified.'; end if;
   update mh2_lifecycle set verification=outcome,verification_report=p_input->>'report',phase=case when outcome='clear' then 'ready' else 'approval' end,
     approval_head=null,approval_hod=null where case_id=p_case;
   if outcome<>'clear' then
     perform mh2_notify_roles(p_org,p_case,p_case||':bgv-head:'||l.revision,'Verification decision required','Review the non-clear result.','hr_head');
     perform mh2_notice(p_org,p_case,p_case||':bgv-hod:'||l.revision,i.hod_id::text,'Verification decision required','Review the verification outcome.');
   end if;
 when 'verification_head','verification_hod' then
   if (op='verification_head' and not head) or (op='verification_hod' and p_actor is distinct from i.hod_id) then raise insufficient_privilege; end if;
   if l.phase<>'approval' or outcome is null or outcome not in ('proceed','conditional','withdraw') or reason is null then raise exception using errcode='P4090',message='Record a decision and reason on the non-clear result.'; end if;
   opposite:=case op when 'verification_head' then l.approval_hod else l.approval_head end;
   if opposite->>'actor'=p_actor::text then raise insufficient_privilege; end if;
   update mh2_lifecycle set approval_head=case when op='verification_head' then decision else approval_head end,
     approval_hod=case when op='verification_hod' then decision else approval_hod end,
     phase=case when opposite->>'outcome'=outcome and outcome<>'withdraw' then 'ready' else 'approval' end where case_id=p_case;
 when 'withdraw' then
   if not ops then raise insufficient_privilege; end if;
   if reason is null or l.phase<>'approval' or l.approval_head->>'outcome' is distinct from 'withdraw' or l.approval_hod->>'outcome' is distinct from 'withdraw'
    then raise exception using errcode='P4090',message='Withdrawal requires both decisions and a reason.'; end if;
   perform mh2_end_offer(i,p_actor,'withdrawn',reason);
 when 'date_request' then
   if not ops then raise insufficient_privilege; end if;
   if c.activated_at is not null or d is null or d<=c.joining_date or reason is null then raise exception using errcode='P4000',message='Enter a later planned joining date and a reason.'; end if;
   update mh2_lifecycle set date_request=decision,candidate_response_at=now() where case_id=p_case;
   perform mh2_notice(p_org,p_case,p_case||':delay:'||l.revision,i.hod_id::text,'Revised joining date requested','Review the proposed joining date.');
 when 'date_decision' then
   if p_actor is distinct from i.hod_id or l.date_request->>'actor'=p_actor::text then raise insufficient_privilege; end if;
   if c.activated_at is not null or l.date_request is null or reason is null or outcome is null or outcome not in ('approve','decline') then raise exception using errcode='P4090',message='Choose an outcome for the pending date request.'; end if;
   d:=(l.date_request->>'date')::date;
   if outcome='approve' then
     if i.offer_id is not null then perform recruitment_change_joining_date(p_org,i.offer_id,c.joining_date,d,reason,p_actor,null); end if;
     update recruitment_onboarding_cases set joining_date=d,revision=revision+1 where id=p_case;
     update mh2_intakes set profile=jsonb_set(profile,'{joiningDate}',to_jsonb(d)) where id=i.id;
     update mh2_lifecycle set candidate_response_at=null where case_id=p_case;
     perform mh2_notify_roles(p_org,p_case,p_case||':date:'||l.revision,'Joining date revised','Review the revised date on the case.','it','admin');
     perform mh2_notice(p_org,p_case,p_case||':date:'||l.revision,i.manager_id::text,'Joining date revised',d::text);
   end if;
   audit_details:=audit_details||jsonb_build_object('from',c.joining_date,'to',d);
   update mh2_lifecycle set date_request=null where case_id=p_case;
 when 'no_show' then
   if not ops then raise insufficient_privilege; end if;
   if c.activated_at is not null or today<c.joining_date+(cfg->>'noShowDays')::int or reason is null or l.date_request is not null
     or l.candidate_response_at>=c.joining_date::timestamp at time zone 'Asia/Kolkata' or not coalesce((p_input->>'noResponse')::boolean,false) then
     raise exception using errcode='P4090',message='Wait for the no-show window and confirm there was no response.'; end if;
   perform mh2_end_offer(i,p_actor,'no_show',reason);
 when 'join' then
   if not ops then raise insufficient_privilege; end if;
   if l.phase<>'ready' or l.date_request is not null then raise exception using errcode='P4090',message='Complete background verification and resolve any date request before joining.'; end if;
   perform mh2_join(i,d,p_actor);
 when 'buddy' then
   if not coalesce(executive,false) then raise insufficient_privilege; end if;
   buddy:=(p_input->>'userId')::uuid;
   if c.activated_at is null or buddy is not distinct from employee or not exists(select from employee_profiles e where e.organization_id=p_org and e.user_id=buddy and e.is_active
     and (lower(e.department)=lower(i.profile->>'department') or lower(e.location)=lower(i.profile->>'location'))) then raise exception using errcode='P4000',message='Choose an active buddy from the same department or location.'; end if;
   update mh2_lifecycle set buddy_id=buddy where case_id=p_case;
   perform mh2_notice(p_org,p_case,p_case||':buddy:'||l.revision,buddy::text,'Buddy assignment','You are the new joiner’s buddy.');
   perform mh2_notice(p_org,p_case,p_case||':buddy:'||l.revision,employee::text,'Buddy assigned','Your buddy is listed on the case.');
   audit_details:=jsonb_build_object('buddy',buddy);
 when 'pf_override' then
   if not head then raise insufficient_privilege; end if;
   if c.activated_at is null or reason is null or not(p_input ? 'eligible') then raise exception using errcode='P4000',message='Record the statutory override and reason.'; end if;
   update employee_profiles set pf_eligible=(p_input->>'eligible')::boolean where id=c.employee_profile_id and organization_id=p_org;
   audit_details:=audit_details||jsonb_build_object('eligible',p_input->'eligible');
 when 'task','reschedule','ack_ticket' then
   select * into t from mh2_tasks where case_id=p_case and id=(p_input->>'taskId')::uuid for update;
   if not found or t.completed_at is not null then raise exception using errcode='P4090',message='This task is unavailable or complete.'; end if;
   if not coalesce(case t.kind when 'it' then mh2_fulfills(p_org,p_actor,'it') when 'admin' then mh2_fulfills(p_org,p_actor,'admin')
     when 'feedback' then p_actor=employee when 'training' then p_actor=employee when 'policy' then p_actor=employee
     when 'induction' then p_actor=t.assignee_id or (executive and t.code='hr-induction') else p_actor=t.assignee_id end,false) then raise insufficient_privilege; end if;
   if op='reschedule' then
     if t.kind<>'induction' or reason is null or d is null then raise exception using errcode='P4000',message='Choose an induction date and give the reason.'; end if;
     update mh2_tasks set due_on=d where id=t.id;
   elsif op='ack_ticket' then
     if t.kind not in ('it','admin') then raise exception using errcode='P4000',message='Choose an IT or Admin ticket.'; end if;
     update mh2_tasks set acknowledged_at=coalesce(acknowledged_at,now()) where id=t.id;
   else
     if t.kind in ('feedback','checkin') and (t.due_on>today or reason is null) then raise exception using errcode='P4000',message='A due check-in or feedback form requires a response.'; end if;
     update mh2_tasks set acknowledged_at=coalesce(acknowledged_at,now()),completed_at=now(),response=reason,concern=coalesce((p_input->>'concern')::boolean,false) where id=t.id;
     if coalesce((p_input->>'concern')::boolean,false) then perform mh2_notice(p_org,p_case,t.id||':concern',i.owner_id::text,'A check-in needs attention','Review the case.'); end if;
   end if;
   audit_details:=jsonb_build_object('task',t.id,'kind',t.kind,'date',d);
 when 'recommend','hod_review','head_review' then
   if (op='recommend' and p_actor is distinct from i.manager_id) or (op='hod_review' and (p_actor is distinct from i.hod_id or l.recommendation->>'actor'=p_actor::text))
      or (op='head_review' and (not head or p_actor::text in (l.hod_review->>'actor',l.recommendation->>'actor'))) then raise insufficient_privilege; end if;
   if l.phase<>'probation' or reason is null or outcome is null or outcome not in ('confirm','extend','separate','send_back') then raise exception using errcode='P4090',message='Open probation review and record an outcome with supporting comments.'; end if;
   if outcome in ('extend','separate') and (d is null or (outcome='extend' and d<=greatest(l.probation_end,today))) then raise exception using errcode='P4000',message='Enter the agreed end date.'; end if;
   if op='recommend' then
     if outcome='send_back' or l.recommendation is not null then raise exception using errcode='P4090',message='A recommendation is already awaiting review.'; end if;
     update mh2_lifecycle set recommendation=decision where case_id=p_case;
     perform mh2_notice(p_org,p_case,p_case||':recommend:'||l.revision,i.hod_id::text,'Probation recommendation ready','Review the recommendation.');
   elsif op='hod_review' then
     if l.recommendation is null or l.hod_review is not null then raise exception using errcode='P4090',message='A manager recommendation is required.'; end if;
     update mh2_lifecycle set recommendation=case when outcome='send_back' then null else recommendation end,hod_review=case when outcome<>'send_back' then decision end where case_id=p_case;
     perform mh2_notify_roles(p_org,p_case,p_case||':review:'||l.revision,'Probation review updated','Review the decision queue.','hr_head');
   else
     if l.hod_review is null then raise exception using errcode='P4090',message='Department head review is required.'; end if;
     if outcome='send_back' then update mh2_lifecycle set hod_review=null where case_id=p_case;
     else
       update mh2_lifecycle set final_review=decision,phase='letter' where case_id=p_case;
       if outcome<>'separate' then
         letter_body:=coalesce(cfg->'letterTemplates'->>outcome,'');
         letter_body:=replace(replace(replace(replace(letter_body,'{{name}}',i.profile->>'name'),'{{role}}',i.profile->>'role'),
           '{{employee_code}}',(select employee_code from employee_profiles where id=c.employee_profile_id)),
           '{{end_date}}',coalesce(d,l.probation_end)::text);
         insert into mh2_letters(case_id,round,outcome,body) values(p_case,l.review_round,outcome,letter_body);
       end if;
       perform mh2_notify_roles(p_org,p_case,p_case||':letter:'||l.revision,'Probation decision approved','Review the letter or separation handoff.','hr_ops');
     end if;
   end if;
 when 'save_letter','release_letter' then
   if not ops then raise insufficient_privilege; end if;
   select * into letter from mh2_letters where case_id=p_case and round=l.review_round for update;
   if l.phase<>'letter' or not found then raise exception using errcode='P4090',message='No approved letter for this review.'; end if;
   if letter.released_at is not null then raise exception using errcode='P4090',message='This version was already released.'; end if;
   if op='save_letter' then update mh2_letters set body=p_input->>'body' where id=letter.id;
   else
     if nullif(trim(letter.body),'') is null then raise exception using errcode='P4090',message='Add approved letter text and fill the placeholders before release.'; end if;
     if letter.body ~ '\{\{|\}\}|\[\[|\]\]' then raise exception using errcode='P4090',message='Fill the missing placeholder '||coalesce(substring(letter.body from '\{\{[^}]{1,100}\}\}|\[\[[^]]{1,100}\]\]'),'in the draft')||' before release.'; end if;
     update mh2_letters set released_at=now(),released_by=p_actor where id=letter.id;
     if letter.outcome='extend' then
       new_end:=(l.final_review->>'date')::date;
       perform mh2_audit(p_org,p_case,i.id,p_actor,'probation_extended',jsonb_build_object('from',l.probation_end,'to',new_end,'round',l.review_round));
       perform mh2_notice(p_org,p_case,letter.id||':extension',i.hod_id::text,'Probation extended','The revised end date is '||new_end);
       update mh2_lifecycle set phase='induction',probation_end=new_end,review_opens=new_end-(cfg->>'reviewLeadDays')::int,review_round=review_round+1,
         recommendation=null,hod_review=null,final_review=null,default_outcome=null where case_id=p_case;
     end if;
     perform mh2_notice(p_org,p_case,letter.id||':released',employee::text,'Probation letter released','Your letter is available in Onboarding.');
     perform mh2_notice(p_org,p_case,letter.id||':released',i.manager_id::text,'Probation letter released','HR Operations released the approved letter.');
   end if;
 when 'separate' then
   if not ops then raise insufficient_privilege; end if;
   if l.phase<>'letter' or l.final_review->>'outcome' is distinct from 'separate' then raise exception using errcode='P4090',message='An approved separation decision is required.'; end if;
   -- Link a pre-existing exit rather than overwriting another case owner’s decision.
   select id into exit_id from hr_exit_cases where organization_id=p_org and employee_profile_id=c.employee_profile_id and status in ('pending','active') for update;
   if exit_id is null then
     update mh2_lifecycle set owns_exit=true where case_id=p_case;
     insert into hr_exit_cases(organization_id,employee_profile_id,employee_user_id,employee_name,employee_code,manager_user_id,source,status,reason,last_working_day,created_by)
       select p_org,e.id,e.user_id,trim(e.first_name||' '||e.last_name),e.employee_code,i.manager_id,'administrative','active',l.final_review->>'reason',(l.final_review->>'date')::date,p_actor
       from employee_profiles e where e.id=c.employee_profile_id returning id into exit_id;
   end if;
   update mh2_lifecycle set phase='separation',closed_at=now(),exit_case_id=exit_id where case_id=p_case;
   perform mh2_notify_roles(p_org,p_case,p_case||':separation','Probation separation approved','An exit case is available.','director','it','admin','finance');
   perform mh2_notice(p_org,p_case,p_case||':separation',i.hod_id::text,'Probation separation approved','An exit case is available.');
 when 'close' then
   if not ops then raise insufficient_privilege; end if;
   perform mh2_close(i,p_actor);
 when 'reopen' then
   if not head then raise insufficient_privilege; end if;
   if l.closed_at is null or reason is null then raise exception using errcode='P4090',message='A closed case and reason are required.'; end if;
   if l.phase in ('withdrawn','no_show') then
     if i.offer_id is not null then
       if exists(select from recruitment_offers o join candidate_positions pos on pos.id=o.position_id where o.id=i.offer_id and pos.status='closed') then
         raise exception using errcode='P4090',message='Recruitment must confirm an open vacancy before the offer can be restored.'; end if;
       update recruitment_offers set status='accepted',dropped_reason=null,updated_by=p_actor,updated_at=now() where id=i.offer_id and status='dropped';
       if not found then raise exception using errcode='P4090',message='Reconcile the offer status with Recruitment.'; end if;
     end if;
     update recruitment_onboarding_cases set status='open',revision=revision+1 where id=p_case;
     update mh2_lifecycle set closed_at=null,portal_reopened_at=now(),candidate_response_at=null,date_request=null,
       phase=case when verification is null then 'documents' when verification='pending' then 'verification' when verification='clear' then 'ready' else 'approval' end,
       approval_head=null,approval_hod=null,next_scan=now() where case_id=p_case;
     perform mh2_notice(p_org,p_case,p_case||':portal-link:reopen:'||l.revision,i.profile->>'email','Your onboarding case has reopened','Use the new private checklist link to review your joining details.','email');
     if exists(select from jsonb_array_elements(c.checklist) e where e->>'kind'='document' and e->>'status' in ('pending','rejected')) then
       update mh2_document_mail set due_at=now(),claim=null,sent_count=0 where case_id=p_case and item_id is null;
     end if;
   else
     if l.phase='separation' and exists(select from hr_exit_cases where id=l.exit_case_id and status<>'declined') then
       update hr_exit_cases set status='declined',decision_note=p_input->>'reason',decided_by=p_actor,decided_at=now(),revision=revision+1
        where id=l.exit_case_id and l.owns_exit and status='active' and revision=0 and access_approved_by is null and settled_at is null and relieved_at is null
        and not exists(select from hr_exit_tasks xt where xt.exit_id=l.exit_case_id);
       if not found then raise exception using errcode='P4090',message='Exit Management must reconcile existing clearance or access changes before reopening.'; end if;
     end if;
     update mh2_lifecycle set closed_at=null,phase=case when probation_end is null then 'induction' else 'probation' end,
       review_round=review_round+1,recommendation=null,hod_review=null,final_review=null,default_outcome=null,owns_exit=false where case_id=p_case;
   end if;
   audit_details:=audit_details||jsonb_build_object('previousPhase',l.phase,'priorExit',l.exit_case_id);
   perform mh2_notice(p_org,p_case,p_case||':reopen:'||l.revision,i.hod_id::text,'Onboarding reopened','HR Head reopened the case.');
   perform mh2_notice(p_org,p_case,p_case||':reopen:'||l.revision,i.owner_id::text,'Onboarding reopened','Review the reopened case.');
 else raise exception using errcode='P4000',message='Unknown onboarding action.';
 end case;
 update mh2_lifecycle set revision=revision+1 where case_id=p_case;
 perform mh2_audit(p_org,p_case,i.id,p_actor,op,audit_details);
 return p_case;
end $$;
revoke all on function mh2_update_intake(uuid,uuid,uuid,int,jsonb,jsonb),mh2_end_offer(mh2_intakes,uuid,text,text),mh2_command(uuid,uuid,uuid,int,jsonb)
 from public,anon,authenticated,service_role;
grant execute on function mh2_update_intake(uuid,uuid,uuid,int,jsonb,jsonb),mh2_command(uuid,uuid,uuid,int,jsonb) to service_role;

-- workspace

create function mh2_can_export(p_org uuid,p_actor uuid) returns boolean language sql stable set search_path=public,pg_temp as $$
 select mh2_role(p_org,p_actor,'hr_ops','hr_head','director') and coalesce((mh2_setting(p_org)->'exportUsers') ? p_actor::text,false)
$$;
create function mh2_workspace(p_org uuid,p_actor uuid,p_search text default '',p_offset int default 0) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare hr boolean:=mh2_role(p_org,p_actor,'hr_ops','hr_head','hr','hr_executive','recruiter'); result jsonb;
begin
 if not exists(select from recruitment_internal_roles(p_org,p_actor)) then raise insufficient_privilege; end if;
 with visible as materialized (
  select i.id, i.case_id as "caseId",i.profile->>'name' as name,i.profile->>'role' as role,i.profile->>'department' as department,
   i.profile->>'location' as location,i.profile->>'joiningDate' as "joiningDate",coalesce(l.phase,case when i.profile ? 'matchedId' then 'linked' when i.issues @> array['Offer reference already admitted'] then 'duplicate' else 'handoff' end) as phase,
   l.probation_end as "probationEnd",l.default_outcome as "defaultOutcome",i.created_at
  from mh2_intakes i left join mh2_lifecycle l on l.case_id=i.case_id
  where i.organization_id=p_org and mh2_visible(i,p_actor) and lower(concat_ws(' ',i.profile->>'name',i.profile->>'role',i.profile->>'location',i.profile->>'department')) like '%'||lower(coalesce(p_search,''))||'%'
 ), page as (select * from visible order by created_at desc,id offset greatest(0,p_offset) limit 50)
 select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(p)-'created_at' order by created_at desc,id) from page p),'[]'),
 'total',(select count(*) from visible),'counts',(select coalesce(jsonb_object_agg(phase,n),'{}') from (select phase,count(*) n from visible group by phase) s),
 'canAdd',mh2_role(p_org,p_actor,'hr_ops','hr_head'),'canConfigure',mh2_role(p_org,p_actor,'hr_head'),'canExport',mh2_can_export(p_org,p_actor),
 'canSetCutoff',mh2_role(p_org,p_actor,'hr_ops','hr_head'),
 'sites',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name) order by p.name),'[]') from properties p where p.organization_id=p_org and (mh2_role(p_org,p_actor,'hr_head') or mh2_site_access(p_org,p_actor,p.id))) else '[]'::jsonb end,
 'people',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.full_name) order by u.full_name),'[]') from users u where exists(select from recruitment_internal_roles(p_org,null) r where r.user_id=u.id)) else '[]'::jsonb end,
 'settings',case when mh2_role(p_org,p_actor,'hr_head') then mh2_setting(p_org) end,
 'settingsRevision',coalesce((select revision from mh2_settings where organization_id=p_org),0)) into result;
 return result||mh2_insights(p_org,p_actor);
end $$;

create function mh2_detail(p_org uuid,p_actor uuid,p_id uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; l mh2_lifecycle%rowtype; c recruitment_onboarding_cases%rowtype; e employee_profiles%rowtype;
 ops boolean; head boolean; priv boolean; hr boolean; exec_role boolean; own boolean; data jsonb; f jsonb;
begin
 select * into i from mh2_intakes where organization_id=p_org and (id=p_id or case_id=p_id);
 if not found or not coalesce(mh2_visible(i,p_actor),false) then raise insufficient_privilege; end if;
 select * into l from mh2_lifecycle where case_id=i.case_id;
 select * into c from recruitment_onboarding_cases where id=i.case_id;
 select * into e from employee_profiles where id=c.employee_profile_id;
 ops:=mh2_ops(i,p_actor); head:=mh2_role(p_org,p_actor,'hr_head'); priv:=ops or head or mh2_role(p_org,p_actor,'director');
 exec_role:=coalesce(i.owner_id=p_actor and mh2_role(p_org,p_actor,'hr','hr_executive') and mh2_site_access(p_org,p_actor,i.property_id),false) or mh2_delegator(p_org,p_actor,i.owner_id) is not null;
 hr:=priv or exec_role or (mh2_site_access(p_org,p_actor,i.property_id) and mh2_role(p_org,p_actor,'hr','hr_executive')); own:=coalesce(e.user_id=p_actor,false);
 data:=jsonb_build_object('name',i.profile->>'name','department',i.profile->>'department','location',i.profile->>'location','role',i.profile->>'role','joiningDate',i.profile->>'joiningDate');
 if hr or (i.case_id is null and i.created_by=p_actor) then data:=i.profile-array['ctc','salaryTemplate','salaryBreakup','approvalRef','matchedId']; end if;
 if priv then
   data:=i.profile||coalesce(mh2_open_pay(i.id,i.pay_cipher),'{}');
   if i.pay_cipher is not null then perform mh2_audit(p_org,i.case_id,i.id,p_actor,'salary_read'); end if;
 end if;
 f:=jsonb_build_object('phase',coalesce(l.phase,case when i.profile ? 'matchedId' then 'linked' when i.issues @> array['Offer reference already admitted'] then 'duplicate' else 'handoff' end),'revision',l.revision,'probationEnd',l.probation_end,'reviewOpens',l.review_opens,'round',l.review_round,
 'actualDate',e.actual_joining_date,'employeeCode',e.employee_code,'defaultOutcome',l.default_outcome,'buddy',(select full_name from users where id=l.buddy_id));
 if not hr and not own and p_actor is distinct from i.hod_id and p_actor is distinct from i.manager_id then
   f:=jsonb_build_object('phase',l.phase,'revision',l.revision,'actualDate',e.actual_joining_date,'employeeCode',e.employee_code);
 end if;
 if hr or i.hod_id=p_actor then f:=f||jsonb_build_object('verification',l.verification,'dateRequest',l.date_request,'candidateResponse',l.candidate_response_at,'originalDate',l.original_joining_date,
 'headDecision',l.approval_head,'departmentDecision',l.approval_hod); end if;
 if priv or p_actor in (i.hod_id,i.manager_id) then f:=f||jsonb_build_object('recommendation',l.recommendation,'hodReview',l.hod_review,'finalReview',l.final_review); end if;
 return jsonb_build_object('id',i.id,'caseId',i.case_id,'offerId',i.offer_id,'revision',i.revision,'profile',data,'flow',f,'issues',i.issues,'matches',case when ops then i.matches else '[]'::jsonb end,
 'permissions',jsonb_build_object('ops',ops,'head',head,'hr',hr,'executive',exec_role,'manager',p_actor=i.manager_id,'hod',p_actor=i.hod_id,'employee',own,
 'edit',i.case_id is null and (ops or head or i.offer_id is not null and i.created_by=p_actor),'pay',priv,'report',priv and l.verification_report is not null),
 'docRevision',c.revision,'candidateNote',case when hr then to_jsonb(l)->>'candidate_note' end,
 'candidateChoices',case when ops and i.offer_id is null and not (i.profile ? 'candidateId') then
 (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name)),'[]') from candidates p where p.organization_id=p_org and p.removed_at is null and
 (mh2_mobile(p.phone)=mh2_mobile(i.profile->>'phone') or lower(trim(p.email))=lower(trim(i.profile->>'email')))) else '[]'::jsonb end,
 'documents',case when hr then (select coalesce(jsonb_agg((case when priv then j.value else j.value-'note' end)||case when (ops or head) and n.last_four is not null then jsonb_build_object('masked','••••'||n.last_four) else '{}'::jsonb end order by j.ordinality),'[]')
 from jsonb_array_elements(c.checklist) with ordinality j left join mh2_identifiers n on n.file_id::text=j.value->>'submissionId' and n.case_id=i.case_id) else '[]'::jsonb end,
 'tasks',(select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'code',t.code,'kind',t.kind,'label',t.label,'due',t.due_on,'provisioning',to_jsonb(t)->'request_details','resource',t.resource,'done',t.completed_at,'ack',t.acknowledged_at,
 'response',case when t.kind='feedback' then case when ops or head or exec_role or (mh2_site_access(p_org,p_actor,i.property_id) and mh2_role(p_org,p_actor,'hr','hr_executive')) then t.response end
 else case when hr or p_actor=t.assignee_id or p_actor=i.hod_id then t.response end end,
 'canAct',coalesce(case when t.kind in ('it','admin') then mh2_fulfills(p_org,p_actor,t.kind) when t.kind in ('feedback','policy','training') then own else t.assignee_id=p_actor or (t.code='hr-induction' and exec_role) end,false)) order by t.due_on,t.label),'[]') from mh2_tasks t where t.case_id=i.case_id and
 (hr or own and t.kind in ('feedback','policy','training','induction') or t.assignee_id=p_actor or (p_actor=i.hod_id and t.kind in ('induction','checkin')) or t.kind in ('it','admin') and mh2_fulfills(p_org,p_actor,t.kind))),
 'letters',(select coalesce(jsonb_agg(to_jsonb(a) order by round desc),'[]') from mh2_letters a where a.case_id=i.case_id and (priv or ((own or i.manager_id=p_actor) and released_at is not null))),
 'notices',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'title',d.title,'recipient',coalesce(u.full_name,d.recipient),'channel',d.channel,'at',d.sent_at,
 'state',case when d.suppressed_at is not null then 'Withheld' when d.sent_at is not null then 'Sent' when d.attempts>0 then 'Retry pending' else 'Queued' end) order by coalesce(d.sent_at,d.due_at) desc),'[]')
 from mh2_deliveries d left join users u on d.channel='app' and u.id::text=d.recipient where d.case_id=i.case_id) else '[]'::jsonb end,
 'history',(select coalesce(jsonb_agg(jsonb_build_object('event',h.event,'at',h.occurred_at,'actor',u.full_name,'details',case when priv or (hr and h.event in ('date_request','date_decision','probation_extended')) then h.details else '{}'::jsonb end) order by h.id desc),'[]')
 from mh2_history h left join users u on u.id=h.actor_id where h.intake_id=i.id and hr));
end $$;

create function mh2_export(p_org uuid,p_actor uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare rows jsonb;
begin
 if not mh2_can_export(p_org,p_actor) then raise insufficient_privilege; end if;
 select coalesce(jsonb_agg(jsonb_build_array(i.profile->>'name',i.profile->>'department',i.profile->>'location',i.profile->>'joiningDate',coalesce(l.phase,case when i.profile ? 'matchedId' then 'linked' when i.issues @> array['Offer reference already admitted'] then 'duplicate' else 'handoff' end)) order by i.created_at,i.id),'[]') into rows
 from mh2_intakes i left join mh2_lifecycle l on l.case_id=i.case_id where i.organization_id=p_org and (mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head','director'));
 perform mh2_audit(p_org,null,null,p_actor,'export',jsonb_build_object('rows',jsonb_array_length(rows))); return rows;
end $$;
create function mh2_read_report(p_org uuid,p_actor uuid,p_id uuid) returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; report text;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_id;
 if not found or not (mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head','director')) then raise insufficient_privilege; end if;
 select verification_report into report from mh2_lifecycle where case_id=p_id;
 if report is null then raise exception using errcode='P4040',message='No current verification report.'; end if;
 perform mh2_audit(p_org,p_id,i.id,p_actor,'report_read'); return report;
end $$;
create function mh2_configure(p_org uuid,p_actor uuid,p_input jsonb) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare site uuid; owner_id_value uuid; delegate uuid; start_on date; end_on date; cfg jsonb;
begin
 perform 1 from organizations where id=p_org for no key update;
 if p_input->>'kind'='cutoff' then
   if not mh2_role(p_org,p_actor,'hr_head','hr_ops') then raise insufficient_privilege; end if;
   start_on:=(p_input->>'date')::date;
   insert into mh2_payroll_calendar values(p_org,date_trunc('month',start_on)::date,start_on) on conflict(organization_id,payroll_month) do update set cutoff=excluded.cutoff;
 else
   if not mh2_role(p_org,p_actor,'hr_head') then raise insufficient_privilege; end if;
   case p_input->>'kind'
   when 'settings' then
     if coalesce((select revision from mh2_settings where organization_id=p_org),0) is distinct from (p_input->>'revision')::int then raise exception using errcode='P4090',message='Configuration changed. Refresh before saving.'; end if;
     cfg:=p_input->'config';
     insert into mh2_settings(organization_id,config,updated_by) values(p_org,cfg,p_actor) on conflict(organization_id) do update set config=mh2_settings.config||excluded.config,updated_by=p_actor,revision=mh2_settings.revision+1;
   when 'owner' then
     site:=(p_input->>'site')::uuid; owner_id_value:=(p_input->>'owner')::uuid;
     if not (mh2_role(p_org,owner_id_value,'hr','hr_executive') and mh2_site_access(p_org,owner_id_value,site)) then raise exception using errcode='P4000',message='Choose an active HR Executive assigned to this site.'; end if;
     insert into mh2_locations values(p_org,site,owner_id_value) on conflict(property_id) do update set owner_id=excluded.owner_id;
   when 'delegate' then
     owner_id_value:=(p_input->>'owner')::uuid; delegate:=(p_input->>'delegate')::uuid;
     start_on:=(p_input->>'starts')::date; end_on:=(p_input->>'ends')::date;
     if not (mh2_role(p_org,owner_id_value,'hr','hr_executive') and mh2_role(p_org,delegate,'hr','hr_executive')) or end_on<start_on then raise exception using errcode='P4000',message='Choose active HR users and a valid delegation window.'; end if;
     insert into mh2_delegations values(p_org,owner_id_value,delegate,start_on,end_on) on conflict(organization_id,owner_id,delegate_id,starts) do update set ends=excluded.ends;
   else raise exception using errcode='P4000',message='Unknown setting.';
   end case;
 end if;
 perform mh2_audit(p_org,null,null,p_actor,'configuration_'||(p_input->>'kind'),p_input-'config'||jsonb_build_object('keys',array(select jsonb_object_keys(cfg))));
end $$;
create function mh2_hr_queue(p_org uuid,p_actor uuid) returns setof hr_onboarding_workspace language sql stable security definer set search_path=public,pg_temp as $$
 select q.* from hr_onboarding_workspace q where q.organization_id=p_org and exists(
 select from mh2_intakes i where i.organization_id=p_org and i.case_id=q.case_id and (mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head','director')))
 union all select q.* from hr_onboarding_workspace q where q.organization_id=p_org and not exists(select from mh2_intakes i where i.organization_id=p_org and (i.case_id=q.case_id or i.offer_id=q.offer_id))
 and mh2_document_reviewer(p_org,p_actor,q.person->>'location',true)
$$;
create function mh2_guard_entry(p_org uuid,p_actor uuid,p_id uuid,p_remove boolean) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not exists(select from mh2_hr_queue(p_org,p_actor) q where q.id=p_id) then raise insufficient_privilege; end if;
 if p_remove and exists(select from mh2_intakes i where i.organization_id=p_org and (i.case_id=p_id or i.offer_id=p_id)) then raise exception using errcode='P4090',message='Use the case workflow to close this onboarding.'; end if;
end $$;
revoke all on function mh2_can_export(uuid,uuid),mh2_workspace(uuid,uuid,text,int),mh2_detail(uuid,uuid,uuid),mh2_export(uuid,uuid),mh2_read_report(uuid,uuid,uuid),mh2_configure(uuid,uuid,jsonb),mh2_hr_queue(uuid,uuid),mh2_guard_entry(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function mh2_workspace(uuid,uuid,text,int),mh2_detail(uuid,uuid,uuid),mh2_export(uuid,uuid),mh2_read_report(uuid,uuid,uuid),mh2_configure(uuid,uuid,jsonb),mh2_hr_queue(uuid,uuid),mh2_guard_entry(uuid,uuid,uuid,boolean) to service_role;

-- scheduling

alter table mh2_lifecycle add column next_scan timestamptz not null default now(),add column candidate_note text;
create index mh2_next_scan on mh2_lifecycle(next_scan) where closed_at is null;
create function mh2_tick() returns int language plpgsql security definer set search_path=public,pg_temp as $$
declare l mh2_lifecycle%rowtype; i mh2_intakes%rowtype; c recruitment_onboarding_cases%rowtype; t mh2_tasks%rowtype;
 cfg jsonb; today date:=(now() at time zone 'Asia/Kolkata')::date; k text; n int:=0; employee uuid;
begin
 for l in select * from mh2_lifecycle where closed_at is null and next_scan<=now() order by next_scan,case_id limit 200 for update skip locked loop
   select * into strict i from mh2_intakes where case_id=l.case_id;
   select * into strict c from recruitment_onboarding_cases where id=l.case_id;
   cfg:=mh2_setting(i.organization_id);
   perform mh2_new_partner_request(i,l);
   if c.activated_at is null and c.joining_date-7<=today and l.candidate_response_at is null then
     k:=l.case_id||':reconfirm:'||c.joining_date;
     perform mh2_notice(i.organization_id,l.case_id,k,i.profile->>'email','Please confirm your joining date','Your planned joining date is '||c.joining_date||'. Open your private checklist to confirm or contact HR.','email');
     perform mh2_notice(i.organization_id,l.case_id,k,i.manager_id::text,'Joining date reconfirmation',c.joining_date::text);
     perform mh2_notice(i.organization_id,l.case_id,k,i.owner_id::text,'Joining date reconfirmation',c.joining_date::text);
   end if;
   if c.activated_at is not null then
     select user_id into employee from employee_profiles where id=c.employee_profile_id;
     perform mh2_sync_learning(i);
     perform mh2_prepare_payroll(l.case_id);
     for t in select * from mh2_tasks where case_id=l.case_id and completed_at is null and due_on<=today loop
       k:=t.id||':due:'||t.due_on;
       perform mh2_notice(i.organization_id,l.case_id,k,coalesce(t.assignee_id,case when t.kind in ('policy','training','feedback') then employee end)::text,t.label,'Your onboarding task is due.');
       if (t.kind not in ('it','admin') and t.due_on+(cfg->>'overdueDays')::int<=today) or (t.kind in ('it','admin') and t.acknowledged_at is null and now()>=c.activated_at+make_interval(hours=>(cfg->>'ackHours')::int)) then
         perform mh2_notice(i.organization_id,l.case_id,k||':overdue',i.owner_id::text,'Overdue onboarding task',t.label);
         if t.kind='induction' then perform mh2_notify_roles(i.organization_id,l.case_id,k||':head','Induction overdue',t.label,'hr_head'); end if;
         if t.kind in ('it','admin') then
           perform mh2_notify_roles(i.organization_id,l.case_id,k||':retry:'||today,'Pending employee provisioning',t.label,t.kind);
           perform mh2_notice(i.organization_id,l.case_id,k||':retry:'||today,u.value,'Pending employee provisioning',t.label)
             from jsonb_array_elements_text(cfg->(t.kind||'Owners')) u where mh2_fulfills(i.organization_id,u.value::uuid,t.kind);
         end if;
       end if;
     end loop;
   end if;
   if l.phase='induction' and l.review_opens<=today then
     update mh2_lifecycle set phase='probation',revision=revision+1 where case_id=l.case_id;
     perform mh2_audit(i.organization_id,l.case_id,i.id,null,'review_opened',jsonb_build_object('round',l.review_round)); l.phase:='probation';
   end if;
   if l.phase='probation' then
     k:=l.case_id||':probation:'||l.review_round;
     if l.recommendation is null then perform mh2_notice(i.organization_id,l.case_id,k||':week:'||to_char(today,'IYYY-IW'),i.manager_id::text,'Probation review due','Record your recommendation.'); end if;
     if today>=l.probation_end and l.default_outcome is null then
       update mh2_lifecycle set default_outcome=cfg->>'defaultOutcome',revision=revision+1 where case_id=l.case_id;
       perform mh2_notify_roles(i.organization_id,l.case_id,k||':default','Probation decision overdue','The case is flagged for a human decision.','hr_head','director');
       perform mh2_audit(i.organization_id,l.case_id,i.id,null,'probation_default_flagged',jsonb_build_object('rule',cfg->>'defaultOutcome','round',l.review_round));
     end if;
   end if;
   perform mh2_scan_closure(i);
   update mh2_lifecycle set next_scan=now()+interval '1 hour' where case_id=l.case_id; n:=n+1;
 end loop; return n;
end $$;

create function mh2_claim_delivery() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare j mh2_deliveries%rowtype; q hr_onboarding_workspace%rowtype;
begin
 select * into j from mh2_deliveries where sent_at is null and due_at<=now() order by due_at,id limit 1 for update skip locked;
 if not found then return null; end if;
 if j.channel='app' then
   begin
   if exists(select from recruitment_internal_roles(j.organization_id,j.recipient::uuid)) then
     insert into notifications(id,organization_id,property_id,user_id,notification_type,title,message,deep_link)
     values(j.id,j.organization_id,coalesce((select property_id from mh2_intakes where case_id=j.case_id),(select id from properties where organization_id=j.organization_id order by id limit 1)),j.recipient::uuid,'HR_ONBOARDING',j.title,j.message,
     '/'||j.organization_id||'/hr-onboarding'||coalesce('?case='||j.case_id,'')) on conflict(id) do nothing;
   else update mh2_deliveries set suppressed_at=now() where id=j.id;
   end if;
   update mh2_deliveries set sent_at=now() where id=j.id; return '{"done":true}';
   exception when others then
     update mh2_deliveries set attempts=attempts+1,due_at=now()+make_interval(mins=>least((attempts+1)*15,240)) where id=j.id;
     return '{"deferred":true}';
   end;
 end if;
 if j.title='Background verification requested' and not exists(select from mh2_lifecycle l where l.case_id=j.case_id and l.phase='verification' and l.closed_at is null and j.event_key=l.case_id||':bgv:'||l.verification_round and lower(j.recipient)=lower(mh2_setting(j.organization_id)->>'verificationEmail')) then
   update mh2_deliveries set suppressed_at=now(),sent_at=now() where id=j.id; return '{"done":true}'; end if;
 if position(':reconfirm:' in j.event_key)>0 or position(':portal-link:' in j.event_key)>0 then
   select * into q from hr_onboarding_workspace where case_id=j.case_id and organization_id=j.organization_id;
   if not found or q.contact_blocked or q.cancelled or q.activated_at is not null or lower(trim(q.person->>'email')) is distinct from lower(trim(j.recipient))
     or (position(':reconfirm:' in j.event_key)>0 and j.event_key<>j.case_id||':reconfirm:'||q.joining_date) then
     update mh2_deliveries set suppressed_at=now(),sent_at=now() where id=j.id; return '{"done":true}'; end if;
 end if;
 update mh2_deliveries set claim=gen_random_uuid(),attempts=attempts+1,due_at=now()+interval '10 minutes' where id=j.id returning * into j;
 return jsonb_build_object('id',j.id,'claim',j.claim,'org',j.organization_id,'caseId',j.case_id,'recipient',j.recipient,'title',j.title,'message',j.message,
 'invite',position(':reconfirm:' in j.event_key)>0 or position(':portal-link:' in j.event_key)>0,'candidate',coalesce(q.candidate_id,(select (profile->>'candidateId')::uuid from mh2_intakes where case_id=j.case_id)));
end $$;
create function mh2_finish_delivery(p_id uuid,p_claim uuid,p_sent boolean,p_withheld boolean default false) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare j mh2_deliveries%rowtype;
begin
 update mh2_deliveries set claim=null,sent_at=case when p_sent then now() end,suppressed_at=case when p_withheld then now() end,due_at=now()+make_interval(mins=>least(attempts*15,240)) where id=p_id and claim=p_claim returning * into j;
 if found and not p_sent and j.attempts>=2 then
   perform mh2_notify_roles(j.organization_id,j.case_id,j.id||':failed','Onboarding email delayed','Check the company sender and delivery queue.','hr_ops','hr_head');
 end if;
end $$;

create or replace function mh2_finish_document_mail(p_case uuid,p_claim uuid,p_outcome text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare j mh2_document_mail%rowtype; i mh2_intakes%rowtype; hours jsonb;
begin
 select * into j from mh2_document_mail where case_id=p_case and claim=p_claim for update;
 if not found then return; end if;
 select * into i from mh2_intakes where case_id=p_case;
 hours:=mh2_setting(i.organization_id)->'reminderHours';
 update mh2_document_mail set claim=null,sent_count=case when p_outcome='blocked' or (p_outcome='sent' and item_id is not null) then 3 when p_outcome='sent' then sent_count+1 else sent_count end,
 due_at=now()+case when p_outcome='sent' then make_interval(hours=>case when j.sent_count=0 then (hours->>0)::int else (hours->>1)::int-(hours->>0)::int end) else interval '30 minutes' end where id=j.id;
 if i.id is not null and p_outcome='sent' then
   perform mh2_audit(i.organization_id,p_case,i.id,null,'document_email_sent',jsonb_build_object('sequence',j.sent_count,'item',j.item_id));
   if j.sent_count=2 and j.item_id is null then perform mh2_notice(i.organization_id,p_case,j.id||':reminders',i.owner_id::text,'Documents still outstanding','The second reminder was sent. Follow up with the candidate.'); end if;
 end if;
end $$;

create function mh2_candidate_response(p_org uuid,p_case uuid,p_email text,p_action text,p_note text) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare q hr_onboarding_workspace%rowtype; l mh2_lifecycle%rowtype; i mh2_intakes%rowtype;
begin
 perform 1 from recruitment_onboarding_cases where id=p_case and organization_id=p_org for update;
 select * into q from hr_onboarding_workspace where organization_id=p_org and case_id=p_case;
 if not found or q.contact_blocked or q.cancelled or q.activated_at is not null or not q.portal_enabled or p_email is null or lower(trim(q.person->>'email')) is distinct from p_email then raise insufficient_privilege; end if;
 select * into l from mh2_lifecycle where case_id=p_case and closed_at is null for update;
 if not found then return null; end if;
 if p_action='view' then return jsonb_build_object('date',q.joining_date,'responded',l.candidate_response_at,'note',l.candidate_note); end if;
 if p_action not in ('confirm','contact') or p_action is null or length(coalesce(p_note,''))>500 or (p_action='contact' and nullif(trim(p_note),'') is null) then
   raise exception using errcode='P4000',message='Confirm your joining date or leave a short message for HR.'; end if;
 select * into strict i from mh2_intakes where case_id=p_case;
 update mh2_lifecycle set candidate_response_at=now(),candidate_note=case when p_action='contact' then p_note end,revision=revision+1 where case_id=p_case;
 perform mh2_notice(p_org,p_case,p_case||':reply:'||l.revision,i.owner_id::text,'Candidate responded about joining','Open the case to review their response.');
 perform mh2_audit(p_org,p_case,i.id,null,'candidate_'||p_action,jsonb_build_object('planned',q.joining_date,'note',p_note)); return '{"ok":true}';
end $$;

create function mh2_guard_offer() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if (new.status is distinct from old.status or new.joining_date is distinct from old.joining_date) and exists(select from mh2_intakes where offer_id=old.id and (admitted_at is not null or new.status='joined'))
 and current_setting('mh2.authorized_offer',true) is distinct from old.id::text then raise exception using errcode='P4090',message='Record joining, changes of date and withdrawal in the onboarding case.'; end if;
 return new;
end $$;
create trigger mh2_guard_offer before update of status,joining_date on recruitment_offers for each row execute function mh2_guard_offer();
revoke all on function mh2_tick(),mh2_claim_delivery(),mh2_finish_delivery(uuid,uuid,boolean,boolean),mh2_candidate_response(uuid,uuid,text,text,text),mh2_guard_offer() from public,anon,authenticated,service_role;
grant execute on function mh2_tick(),mh2_claim_delivery(),mh2_finish_delivery(uuid,uuid,boolean,boolean),mh2_candidate_response(uuid,uuid,text,text,text) to service_role;

-- identifiers

create table mh2_identifiers (
 file_id uuid primary key references mh2_document_versions(id), case_id uuid not null references mh2_lifecycle(case_id),
 item_id uuid not null, code text not null check(code in ('pan','bank')), last_four text not null check(length(last_four)=4), ciphertext text not null
);
alter table mh2_identifiers enable row level security;
revoke all on mh2_identifiers from public,anon,authenticated,service_role;
create function mh2_identified_upload(p_org uuid,p_case uuid,p_item uuid,p_actor uuid,p_email text,p_purpose text,p_type text,p_ciphertext text,p_original uuid,
 p_code text,p_last text,p_secret text) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare f uuid; result jsonb;
begin
 if p_actor is not null or p_purpose is distinct from 'submission' or p_ciphertext is null or nullif(p_secret,'') is null then raise insufficient_privilege; end if;
 result:=mh2_document_file(p_org,p_case,p_item,null,p_email,p_purpose,p_type,p_ciphertext,p_original);
 select (e->>'submissionId')::uuid into f from recruitment_onboarding_cases c,jsonb_array_elements(c.checklist) e where c.id=p_case and c.organization_id=p_org and e->>'id'=p_item::text and e->>'code'=p_code;
 if f is null then raise exception using errcode='P4000',message='Choose the correct identity document.'; end if;
 insert into mh2_identifiers values(f,p_case,p_item,p_code,p_last,p_secret);
 return result;
end $$;
create function mh2_read_identifier(p_org uuid,p_actor uuid,p_case uuid,p_item uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; result jsonb;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not (mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head')) then raise insufficient_privilege; end if;
 select jsonb_build_object('code',n.code,'ciphertext',n.ciphertext) into result from mh2_identifiers n join recruitment_onboarding_cases c on c.id=n.case_id,
 jsonb_array_elements(c.checklist) e where c.id=p_case and n.item_id=p_item and e->>'id'=p_item::text and e->>'submissionId'=n.file_id::text;
 if result is null then raise exception using errcode='P4040',message='No identifier supplied.'; end if;
 perform mh2_audit(p_org,p_case,i.id,p_actor,'identifier_read',jsonb_build_object('item',p_item)); return result;
end $$;
create function mh2_guard_identifier_review() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if exists(select from jsonb_array_elements(new.checklist) e where e->>'code' in ('pan','bank') and e->>'status'='verified' and not exists(
 select from mh2_identifiers f where f.case_id=new.id and f.file_id::text=e->>'submissionId')) then raise exception using errcode='P4090',message='The candidate must submit their identifier with this file before verification.'; end if;
 return new;
end $$;
create trigger mh2_guard_identifier_review before update of checklist on recruitment_onboarding_cases for each row execute function mh2_guard_identifier_review();
revoke all on function mh2_identified_upload(uuid,uuid,uuid,uuid,text,text,text,text,uuid,text,text,text),mh2_read_identifier(uuid,uuid,uuid,uuid),mh2_guard_identifier_review() from public,anon,authenticated,service_role;
grant execute on function mh2_identified_upload(uuid,uuid,uuid,uuid,text,text,text,text,uuid,text,text,text),mh2_read_identifier(uuid,uuid,uuid,uuid) to service_role;

-- handoffs

alter table hr_payroll_joiners add column input_hold text;
create function mh2_prepare_payroll(p_case uuid) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare j hr_payroll_joiners%rowtype; first_month date; confirmed date; source_cutoff date; approval_cutoff date; target date; held text; late boolean;
begin
 select * into j from hr_payroll_joiners where onboarding_case_id=p_case for update;
 if not found or j.released_at is not null then return; end if;
 first_month:=date_trunc('month',j.effective_date)::date;confirmed:=(j.confirmed_at at time zone 'Asia/Kolkata')::date;
 select cutoff into source_cutoff from mh2_payroll_calendar where organization_id=j.organization_id and payroll_month=first_month;
 late:=confirmed>source_cutoff and j.effective_date<=source_cutoff;
 target:=greatest(first_month,date_trunc('month',confirmed)::date);
 select cutoff into approval_cutoff from mh2_payroll_calendar where organization_id=j.organization_id and payroll_month=target;
 if source_cutoff is null or approval_cutoff is null then held:='Missing payroll cut-off';
 else
   if greatest(j.effective_date,confirmed)>approval_cutoff then target:=(target+interval '1 month')::date; end if;
   if not exists(select from mh2_payroll_calendar where organization_id=j.organization_id and payroll_month=target) then held:='Missing next payroll cut-off'; end if;
 end if;
 update hr_payroll_joiners set payroll_month=case when held is null then target end,arrears=late,input_hold=held where onboarding_case_id=p_case;
 if held is not null then perform mh2_notify_roles(j.organization_id,p_case,p_case||':payroll:'||held,'Payroll input held',held,'hr_ops'); end if;
end $$;
alter table hr_payroll_joiners add column released_input bytea;
create function mh2_payroll_row(i mh2_intakes,j hr_payroll_joiners,e employee_profiles) returns jsonb language plpgsql stable set search_path=public,pg_temp as $$
declare pay jsonb;
begin
 if j.released_input is not null then return mh2_open_pay(j.onboarding_case_id,j.released_input); end if;
 pay:=mh2_open_pay(i.id,i.pay_cipher);
 return jsonb_build_array(j.employee_code,i.profile->>'name',j.effective_date,j.payroll_month,pay->>'ctc',pay->>'salaryTemplate',i.profile->>'approvalRef',e.pf_eligible,j.arrears,pay->>'salaryBreakup');
end $$;
revoke all on function mh2_payroll_row(mh2_intakes,hr_payroll_joiners,employee_profiles) from public,anon,authenticated,service_role;
create function mh2_payroll(p_org uuid,p_actor uuid,p_month date,p_export boolean) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare cal date; result jsonb; held int;
begin
 if not mh2_role(p_org,p_actor,'hr_ops','hr_head','director') or (p_export and not mh2_can_export(p_org,p_actor)) then raise insufficient_privilege; end if;
 if p_month is null or p_month<>date_trunc('month',p_month)::date then raise exception using errcode='P4000',message='Choose a payroll month.'; end if;
 perform 1 from organizations where id=p_org for no key update;
 perform mh2_prepare_payroll(i.case_id) from mh2_intakes i join hr_payroll_joiners j on j.onboarding_case_id=i.case_id where i.organization_id=p_org and j.released_at is null and (mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head','director'));
 select cutoff into cal from mh2_payroll_calendar where organization_id=p_org and payroll_month=p_month;
 select count(*) into held from hr_payroll_joiners j join mh2_intakes i on i.case_id=j.onboarding_case_id where i.organization_id=p_org and j.input_hold is not null and
 j.effective_date<(p_month+interval '1 month') and (mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head','director'));
 if p_export and (cal is null or (now() at time zone 'Asia/Kolkata')::date<=cal or held>0) then raise exception using errcode='P4090',message='Complete the payroll calendar and held inputs. Release the file after the cutoff date.'; end if;
 select coalesce(jsonb_agg(mh2_payroll_row(i,j,e) order by j.employee_code),'[]') into result
 from hr_payroll_joiners j join mh2_intakes i on i.case_id=j.onboarding_case_id join employee_profiles e on e.id=j.employee_profile_id
 where j.organization_id=p_org and j.payroll_month=p_month and (mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head','director'));
 if p_export then
   update hr_payroll_joiners j set released_at=now(),released_input=mh2_seal_pay(j.onboarding_case_id,mh2_payroll_row(i,j,e))
   from mh2_intakes i,employee_profiles e where j.released_at is null and e.id=j.employee_profile_id and i.case_id=j.onboarding_case_id and j.organization_id=p_org and j.payroll_month=p_month and (mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head','director'));
 end if;
 perform mh2_audit(p_org,null,null,p_actor,case when p_export then 'payroll_export' else 'payroll_read' end,jsonb_build_object('month',p_month,'rows',jsonb_array_length(result)));
 return jsonb_build_object('count',jsonb_array_length(result),'held',held,'cutoff',cal,'rows',result);
end $$;

create function mh2_sync_learning(i mh2_intakes) returns void language plpgsql set search_path=public,pg_temp as $$
declare cfg jsonb:=mh2_setting(i.organization_id); plan jsonb; pack jsonb; e employee_profiles%rowtype; material_kind text;
begin
 select ep.* into e from recruitment_onboarding_cases c join employee_profiles ep on ep.id=c.employee_profile_id where c.id=i.case_id;
 if not found then return; end if;
 plan:=coalesce(cfg->'departmentPlans'->(i.property_id||'/'||(i.profile->>'department')),cfg);
 foreach material_kind in array array['policy','training'] loop
   if not exists(select from mh2_tasks t where t.case_id=i.case_id and t.kind=material_kind) then
     for pack in select value from jsonb_array_elements(coalesce(plan->'packs',cfg->'packs')) where value->>'kind'=material_kind loop
       perform mh2_assign_task(i,material_kind||'/'||(pack->>'version')||'/'||(pack->>'label'),material_kind,pack->>'label'||' · '||(pack->>'version'),e.user_id,e.actual_joining_date,pack->>'url',(pack->>'mandatory')::boolean);
     end loop;
     if not found then perform mh2_notify_roles(i.organization_id,i.case_id,i.case_id||':missing:'||material_kind,'Onboarding material needs configuration','Add the applicable '||material_kind||' material, version and link.','hr_head'); end if;
   end if;
 end loop;
end $$;

create function mh2_scan_closure(i mh2_intakes) returns void language plpgsql set search_path=public,pg_temp as $$
declare l mh2_lifecycle%rowtype;
begin
 select * into l from mh2_lifecycle where case_id=i.case_id;
 if l.phase not in ('induction','letter') or l.closed_at is not null or l.buddy_id is null or
 (l.probation_end is not null and not exists(select from mh2_letters where case_id=i.case_id and round=l.review_round and outcome='confirm' and released_at is not null)) then return; end if;
 begin
   perform mh2_close(i,null);
   update mh2_lifecycle set revision=revision+1 where case_id=i.case_id;
   perform mh2_audit(i.organization_id,i.case_id,i.id,null,'automatic_closure');
 exception when sqlstate 'P4090' then return;
 end;
end $$;
create function mh2_employee_linked() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; t mh2_tasks%rowtype;
begin
 select a.* into i from mh2_intakes a join recruitment_onboarding_cases c on c.id=a.case_id where c.employee_profile_id=new.id and a.organization_id=new.organization_id;
 if not found then return new; end if;
 update mh2_tasks set assignee_id=new.user_id where case_id=i.case_id and kind in ('training','policy','feedback') and completed_at is null;
 for t in select * from mh2_tasks where case_id=i.case_id and kind in ('induction','policy','training') and completed_at is null loop
   perform mh2_notice(i.organization_id,i.case_id,t.id||':linked',new.user_id::text,t.label,'Open Onboarding to see your schedule.');
 end loop;
 perform mh2_audit(i.organization_id,i.case_id,i.id,null,'employee_account_linked',jsonb_build_object('user',new.user_id));
 return new;
end $$;
create trigger mh2_employee_link after update of user_id on employee_profiles for each row when(new.user_id is distinct from old.user_id) execute function mh2_employee_linked();

-- The directory's legacy permissive policies must not allow a browser to relink a managed employee.
create function mh2_directory_access(p_employee uuid,p_org uuid,p_write boolean) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
 select not exists(select from hr_payroll_joiners where employee_profile_id=p_employee)
 or (not p_write and exists(select from recruitment_internal_roles(p_org,auth.uid()) where user_id=auth.uid()))
$$;
create policy mh2_employee_read on employee_profiles as restrictive for select to authenticated using(mh2_directory_access(id,organization_id,false));
create policy mh2_employee_update on employee_profiles as restrictive for update to authenticated using(mh2_directory_access(id,organization_id,true)) with check(mh2_directory_access(id,organization_id,true));
create policy mh2_employee_delete on employee_profiles as restrictive for delete to authenticated using(mh2_directory_access(id,organization_id,true));

create function mh2_operation_failed(p_org uuid,p_actor uuid,p_case uuid,p_action text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not mh2_ops(i,p_actor) or p_action not in ('join','separate') then raise insufficient_privilege; end if;
 perform mh2_notify_roles(p_org,p_case,p_case||':failed:'||p_action||':'||current_date,'Onboarding handoff needs attention','Retry the '||p_action||' action after checking the case.','hr_ops');
 perform mh2_audit(p_org,p_case,i.id,p_actor,'handoff_failed',jsonb_build_object('action',p_action));
end $$;
revoke all on function mh2_prepare_payroll(uuid),mh2_payroll(uuid,uuid,date,boolean),mh2_sync_learning(mh2_intakes),mh2_scan_closure(mh2_intakes),mh2_employee_linked(),mh2_directory_access(uuid,uuid,boolean),mh2_operation_failed(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function mh2_payroll(uuid,uuid,date,boolean),mh2_operation_failed(uuid,uuid,uuid,text) to service_role;
grant execute on function mh2_directory_access(uuid,uuid,boolean) to authenticated;

-- reporting

create function mh2_insights(p_org uuid,p_actor uuid) returns jsonb language plpgsql stable set search_path=public,pg_temp as $$
declare dash jsonb; feedback jsonb;
begin
 if mh2_role(p_org,p_actor,'hr_head','director') then
   select jsonb_build_object('cohorts',(select coalesce(jsonb_agg(to_jsonb(s) order by month desc,location),'[]') from
     (select to_char(j.effective_date,'YYYY-MM') as month,i.profile->>'location' as location,count(*) as count from hr_payroll_joiners j join mh2_intakes i on i.case_id=j.onboarding_case_id
     where i.organization_id=p_org group by 1,2) s),'risks',jsonb_build_object(
     'Documents outstanding',(select count(*) from mh2_lifecycle l join recruitment_onboarding_cases c on c.id=l.case_id,jsonb_array_elements(c.checklist) e where l.organization_id=p_org and l.closed_at is null and (e->>'required')::boolean and e->>'status'<>'verified'),
     'Verification pending',count(*) filter(where phase in ('verification','approval')),
     'Defaults applied',(select count(*) from mh2_history where organization_id=p_org and event='probation_default_flagged'),
     'Inductions incomplete',(select count(*) from mh2_tasks t join mh2_lifecycle a on a.case_id=t.case_id where a.organization_id=p_org and a.closed_at is null and t.kind='induction' and t.completed_at is null),
     'Probation decisions due',count(*) filter(where phase='probation'),'Overdue decisions',count(*) filter(where default_outcome is not null and phase='probation'))) into dash from mh2_lifecycle where organization_id=p_org;
 end if;
 select coalesce(jsonb_agg(to_jsonb(a)),'[]') into feedback from (
   select i.profile->>'department' as department,count(*) as responses,count(*) filter(where t.concern) as concerns
   from mh2_intakes i join mh2_tasks t on t.case_id=i.case_id and t.kind='feedback' and t.completed_at is not null where i.organization_id=p_org and i.hod_id=p_actor group by 1) a;
 return jsonb_build_object('dashboard',dash,'feedback',feedback);
end $$;

-- Effective-dated master supplement. Personal and commercial history stays off the broadly readable directory table.
create view mh2_employee_joining_master with (security_invoker=true) as
 select j.organization_id,j.employee_profile_id,j.employee_code,j.effective_date,i.id as intake_id,i.case_id,i.property_id,i.manager_id,i.hod_id,
 i.previous_employee_id,i.profile->>'name' as legal_name,i.profile->>'dob' as birth_date,i.profile->>'gender' as gender,i.profile->>'address' as current_address,
 i.profile->>'permanentAddress' as permanent_address,i.profile->>'email' as personal_email,i.profile->>'phone' as mobile,
 i.profile->>'role' as designation,i.profile->>'department' as department,i.profile->>'employmentType' as employment_type,i.profile->>'grade' as grade,i.profile->>'source' as source
 from hr_payroll_joiners j join mh2_intakes i on i.case_id=j.onboarding_case_id and i.organization_id=j.organization_id;
revoke all on mh2_employee_joining_master from public,anon,authenticated,service_role;
create function mh2_joining_master(p_org uuid,p_actor uuid,p_employee uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; result jsonb;
begin
 select a.* into i from mh2_intakes a join hr_payroll_joiners j on j.onboarding_case_id=a.case_id where a.organization_id=p_org and j.employee_profile_id=p_employee;
 if not found or not (mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head') or
 exists(select from employee_profiles e where e.id=p_employee and e.user_id=p_actor and exists(select from recruitment_internal_roles(p_org,p_actor)))) then raise insufficient_privilege; end if;
 select to_jsonb(m) into result from mh2_employee_joining_master m where m.organization_id=p_org and m.employee_profile_id=p_employee;
 perform mh2_audit(p_org,i.case_id,i.id,p_actor,'joining_master_read'); return result;
end $$;
revoke all on function mh2_insights(uuid,uuid),mh2_joining_master(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function mh2_joining_master(uuid,uuid,uuid) to service_role;

-- release controls

create function mh2_appointment_source(p_org uuid,p_actor uuid,p_case uuid) returns text language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; letter text; field text;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not mh2_ops(i,p_actor) then raise insufficient_privilege; end if;
 letter:=mh2_setting(p_org)->'letterTemplates'->>'appointment';
 if nullif(trim(letter),'') is null then raise exception using errcode='P4090',message='HR Head must save the approved appointment template before generation.'; end if;
 if strpos(letter,'{{ctc}}')>0 then
   i.profile:=i.profile||coalesce(mh2_open_pay(i.id,i.pay_cipher),'{}');
   perform mh2_audit(p_org,p_case,i.id,p_actor,'salary_read',jsonb_build_object('purpose','appointment'));
 end if;
 foreach field in array array['name','role','location','department','joiningDate','offerRef','ctc'] loop
   if nullif(trim(i.profile->>field),'') is not null then letter:=replace(letter,'{{'||field||'}}',i.profile->>field); end if;
 end loop;
 if letter ~ '\{\{|\}\}|\[\[|\]\]' then raise exception using errcode='P4090',message='Complete the appointment template placeholders before issuing.'; end if;
 return letter;
end $$;

create function mh2_handover_rows(p_org uuid,p_actor uuid) returns setof recruitment_handovers language plpgsql security definer set search_path=public,pg_temp as $$
declare h recruitment_handovers%rowtype; i mh2_intakes%rowtype; priv boolean;
begin
 for h in select * from recruitment_handovers where organization_id=p_org order by created_at desc loop
   select * into i from mh2_intakes where organization_id=p_org and offer_id=h.offer_id;
   if found then
     if not coalesce(mh2_visible(i,p_actor),false) then continue; end if;
     priv:=mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head','director');
   else
     if not mh2_document_reviewer(p_org,p_actor,h.snapshot->>'location',true) then continue; end if;
     priv:=mh2_document_reviewer(p_org,p_actor,h.snapshot->>'location',false) or mh2_role(p_org,p_actor,'hr_head','director');
   end if;
   if not priv then h.snapshot:=jsonb_build_object('candidate',jsonb_build_object('name',h.snapshot->'candidate'->>'name'),'role',h.snapshot->>'role','department',h.snapshot->>'department','location',h.snapshot->>'location','joiningDate',h.joining_date); end if;
   if priv then perform mh2_audit(p_org,i.case_id,i.id,p_actor,'handover_read',jsonb_build_object('offer',h.offer_id)); end if;
   return next h;
 end loop;
end $$;
create table mh2_handoff_retries(
 case_id uuid not null references mh2_lifecycle(case_id),action text not null,actor_id uuid not null,revision int not null,input jsonb not null,
 due_at timestamptz not null default now(),attempts int not null default 0,primary key(case_id,action)
);
alter table mh2_handoff_retries enable row level security;
revoke all on mh2_handoff_retries from public,anon,authenticated,service_role;
create function mh2_queue_retry(p_org uuid,p_actor uuid,p_case uuid,p_revision int,p_input jsonb) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 perform mh2_operation_failed(p_org,p_actor,p_case,p_input->>'action');
 insert into mh2_handoff_retries(case_id,action,actor_id,revision,input) values(p_case,p_input->>'action',p_actor,p_revision,p_input)
 on conflict(case_id,action) do update set actor_id=excluded.actor_id,revision=excluded.revision,input=excluded.input,due_at=now(),attempts=0;
end $$;
create function mh2_retry_handoff() returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare r mh2_handoff_retries%rowtype; i mh2_intakes%rowtype;
begin
 select * into r from mh2_handoff_retries where due_at<=now() order by due_at limit 1 for update skip locked;
 if not found then return false; end if;
 select * into strict i from mh2_intakes where case_id=r.case_id;
 begin
   perform mh2_command(i.organization_id,r.actor_id,r.case_id,r.revision,r.input);
   delete from mh2_handoff_retries where case_id=r.case_id and action=r.action;
   perform mh2_audit(i.organization_id,r.case_id,i.id,r.actor_id,'handoff_retry_completed',jsonb_build_object('action',r.action));
 exception when sqlstate 'P4090' or sqlstate 'P4000' or insufficient_privilege then
   delete from mh2_handoff_retries where case_id=r.case_id and action=r.action;
   perform mh2_operation_failed(i.organization_id,case when mh2_ops(i,r.actor_id) then r.actor_id end,r.case_id,r.action) where mh2_ops(i,r.actor_id);
   perform mh2_audit(i.organization_id,r.case_id,i.id,r.actor_id,'handoff_retry_needs_review',jsonb_build_object('action',r.action));
 when others then
   update mh2_handoff_retries set due_at=now()+make_interval(mins=>least((attempts+1)*15,240)),attempts=attempts+1 where case_id=r.case_id and action=r.action;
 end;
 return true;
end $$;
revoke all on function mh2_appointment_source(uuid,uuid,uuid),mh2_handover_rows(uuid,uuid),mh2_queue_retry(uuid,uuid,uuid,int,jsonb),mh2_retry_handoff() from public,anon,authenticated,service_role;
grant execute on function mh2_appointment_source(uuid,uuid,uuid),mh2_handover_rows(uuid,uuid),mh2_queue_retry(uuid,uuid,uuid,int,jsonb),mh2_retry_handoff() to service_role;

-- existing cases

create function mh2_merge_checklist(p_case uuid,p_new jsonb,p_old jsonb) returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare n jsonb; prior jsonb; result jsonb:='[]';
begin
 for n in select value from jsonb_array_elements(p_new) loop
   select value into prior from jsonb_array_elements(p_old) where value->>'kind'='document' and (
     lower(trim(value->>'label'))=lower(trim(n->>'label')) or (value->>'appointmentLetter'='true' and n->>'code'='appointment')
     or (n->>'code'='relieving' and value->>'label'='Previous employer’s relieving letter')) order by value->>'id' limit 1;
   if prior is not null then
     n:=prior||n||jsonb_build_object('id',prior->>'id','status',coalesce(prior->>'status','pending'));
     if prior->>'status' in ('verified','received') and (prior->>'hasSubmission' is distinct from 'true' or (n->>'code' in ('pan','bank') and not exists(
       select from mh2_identifiers f where f.case_id=p_case and f.file_id::text=prior->>'submissionId'))) then
       n:=n||jsonb_build_object('status','rejected','note','Please submit the document and its required details through this private checklist.');
     end if;
   end if;
   result:=result||jsonb_build_array(n);
 end loop;
 return result;
end $$;
create function mh2_existing_cases(p_org uuid,p_actor uuid) returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',q.case_id,'name',q.person->>'name','location',q.person->>'location') order by q.created_at desc),'[]') from hr_onboarding_workspace q
 where q.organization_id=p_org and q.case_id is not null and q.activated_at is null and not q.cancelled and
 (mh2_role(p_org,p_actor,'hr_head') or mh2_document_reviewer(p_org,p_actor,q.person->>'location',false)) and
 not exists(select from mh2_intakes i where i.organization_id=p_org and (i.case_id=q.case_id or i.legacy_case_id=q.case_id or i.offer_id=q.offer_id))
$$;
create function mh2_adopt(p_org uuid,p_actor uuid,p_case uuid) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare q hr_onboarding_workspace%rowtype; i mh2_intakes%rowtype; o recruitment_offers%rowtype; site uuid; p jsonb;
begin
 select * into q from hr_onboarding_workspace where organization_id=p_org and case_id=p_case;
 if q.offer_id is not null then select * into o from recruitment_offers where id=q.offer_id for update; end if;
 perform 1 from organizations where id=p_org for no key update;
 perform 1 from recruitment_onboarding_cases where id=p_case and organization_id=p_org for update;
 select * into q from hr_onboarding_workspace where organization_id=p_org and case_id=p_case;
 if not found or q.activated_at is not null or q.cancelled then raise exception using errcode='P4090',message='Choose an active pre-joining case.'; end if;
 if not (mh2_role(p_org,p_actor,'hr_head') or mh2_document_reviewer(p_org,p_actor,q.person->>'location',false)) then raise insufficient_privilege; end if;
 select * into i from mh2_intakes where legacy_case_id=p_case or case_id=p_case or offer_id=q.offer_id;
 if found then return i.id; end if;
 select (array_agg(id))[1] into site from properties where organization_id=p_org and lower(trim(q.person->>'location')) in(lower(trim(name)),lower(trim(code))) having count(*)=1;
 p:=jsonb_strip_nulls(q.person||jsonb_build_object('site',site,'joiningDate',q.joining_date,'offerRef',q.offer_id,'ctc',o.proposed_ctc,'offerDate',(o.released_at at time zone 'Asia/Kolkata')::date,'candidateId',q.candidate_id,'source',case when q.offer_id is not null then 'Recruitment' end));
 insert into mh2_intakes(organization_id,offer_id,legacy_case_id,property_id,profile,created_by) values(p_org,q.offer_id,p_case,site,p,p_actor) returning * into i;
 perform mh2_audit(p_org,p_case,i.id,p_actor,'historical_case_selected');
 perform mh2_admit(p_org,i.id,p_actor); return i.id;
end $$;
create function mh2_remove_scoped(p_org uuid,p_actor uuid,p_id uuid) returns integer language plpgsql security definer set search_path=public,pg_temp as $$
begin
 perform 1 from recruitment_offers where organization_id=p_org and (id=p_id or id=(select offer_id from recruitment_onboarding_cases where id=p_id)) for update;
 perform 1 from recruitment_onboarding_cases where organization_id=p_org and (id=p_id or offer_id=p_id) for update;
 perform mh2_guard_entry(p_org,p_actor,p_id,true);
 if exists(select from mh2_intakes where organization_id=p_org and legacy_case_id=p_id) then raise exception using errcode='P4090',message='Use the case workflow to close this handoff.'; end if;
 return recruitment_remove_onboarding(p_org,p_id);
end $$;
revoke all on function mh2_merge_checklist(uuid,jsonb,jsonb),mh2_existing_cases(uuid,uuid),mh2_adopt(uuid,uuid,uuid),mh2_remove_scoped(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function mh2_existing_cases(uuid,uuid),mh2_adopt(uuid,uuid,uuid),mh2_remove_scoped(uuid,uuid,uuid) to service_role;

-- provisioning

alter table mh2_tasks add column request_details jsonb;

create function mh2_ticket_details() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; cfg jsonb; recipients jsonb; u text; e employee_profiles%rowtype;
begin
 select * into strict i from mh2_intakes where case_id=new.case_id;
 select ep.* into e from employee_profiles ep join recruitment_onboarding_cases c on c.employee_profile_id=ep.id where c.id=i.case_id;
 cfg:=mh2_setting(i.organization_id);
 new.request_details:=jsonb_build_object('employeeCode',e.employee_code,'name',i.profile->>'name','location',i.profile->>'location','role',i.profile->>'role','startDate',e.actual_joining_date,
 'requested',coalesce(cfg->'provisioning'->(i.profile->>'role')->new.kind,'[]'::jsonb));
 recipients:=cfg->(new.kind||'Owners');
 for u in select value from jsonb_array_elements_text(recipients) loop
   if mh2_fulfills(i.organization_id,u::uuid,new.kind) then perform mh2_notice(i.organization_id,i.case_id,new.id||':assigned',u,new.label,'An onboarding request is waiting in your queue.'); end if;
 end loop;
 return new;
end $$;
create trigger mh2_ticket_details before insert on mh2_tasks for each row when(new.kind in('it','admin')) execute function mh2_ticket_details();


create function mh2_new_partner_request(i mh2_intakes,l mh2_lifecycle) returns void language plpgsql set search_path=public,pg_temp as $$
declare partner text:=mh2_setting(i.organization_id)->>'verificationEmail'; k text:=i.case_id||':bgv:'||l.verification_round;
begin
 if l.phase<>'verification' then return; end if;
 if nullif(trim(partner),'') is null then
   perform mh2_notify_roles(i.organization_id,i.case_id,k||':configuration','Verification partner required','Set the partner address to deliver the pending verification request.','hr_head','hr_ops');
 elsif not exists(select from mh2_deliveries where organization_id=i.organization_id and event_key=k and channel='email' and sent_at is not null and suppressed_at is null) then
   perform mh2_notice(i.organization_id,i.case_id,k,partner,'Background verification requested','Please contact HR Operations regarding onboarding reference '||i.case_id||'.','email');
 end if;
end $$;
create function mh2_member_case_link(p_org uuid,p_actor uuid,p_case uuid,p_candidate uuid,p_reason text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case for update;
 if not found or not mh2_ops(i,p_actor) then raise insufficient_privilege; end if;
 if i.offer_id is not null or i.profile ? 'candidateId' or nullif(trim(p_reason),'') is null then raise exception using errcode='P4090',message='Choose a manual case with no existing candidate link and give the matching reason.'; end if;
 if not exists(select from candidates p where p.organization_id=p_org and p.id=p_candidate and p.removed_at is null and
 (mh2_mobile(p.phone)=mh2_mobile(i.profile->>'phone') or lower(trim(p.email))=lower(trim(i.profile->>'email')))) then raise exception using errcode='P4000',message='The candidate must have a matching verified contact in this organization.'; end if;
 update mh2_intakes set profile=profile||jsonb_build_object('candidateId',p_candidate),revision=revision+1 where id=i.id;
 perform mh2_audit(p_org,p_case,i.id,p_actor,'candidate_linked',jsonb_build_object('candidate',p_candidate,'reason',p_reason));
end $$;
revoke all on function mh2_fulfills(uuid,uuid,text),mh2_ticket_details(),mh2_new_partner_request(mh2_intakes,mh2_lifecycle),mh2_member_case_link(uuid,uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function mh2_member_case_link(uuid,uuid,uuid,uuid,text) to service_role;

-- portal access

create function mh2_portal_context(p_org uuid,p_case uuid,p_issued bigint) returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('valid',l.closed_at is null and (l.portal_reopened_at is null or floor(extract(epoch from l.portal_reopened_at)*1000)<=p_issued),
 'candidate',i.profile->>'candidateId') from mh2_intakes i join mh2_lifecycle l on l.case_id=i.case_id where i.organization_id=p_org and i.case_id=p_case
$$;
revoke all on function mh2_portal_context(uuid,uuid,bigint) from public,anon,authenticated;
grant execute on function mh2_portal_context(uuid,uuid,bigint) to service_role;
create function mh2_released_letter(p_org uuid,p_actor uuid,p_case uuid,p_letter uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; doc mh2_letters%rowtype;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not coalesce(mh2_visible(i,p_actor),false) or not coalesce((mh2_ops(i,p_actor) or mh2_role(p_org,p_actor,'hr_head','director') or i.manager_id=p_actor or
 exists(select from employee_profiles e join recruitment_onboarding_cases c on c.employee_profile_id=e.id where c.id=p_case and e.user_id=p_actor)),false) then raise insufficient_privilege; end if;
 select * into doc from mh2_letters where case_id=p_case and id=p_letter and released_at is not null;
 if not found then raise exception using errcode='P4040',message='This letter has not been released.'; end if;
 perform mh2_audit(p_org,p_case,i.id,p_actor,'released_letter_read',jsonb_build_object('letter',doc.id,'round',doc.round));
 return jsonb_build_object('body',doc.body,'outcome',doc.outcome);
end $$;
revoke all on function mh2_released_letter(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function mh2_released_letter(uuid,uuid,uuid,uuid) to service_role;
create function mh2_issue_generated(p_org uuid,p_actor uuid,p_case uuid,p_item uuid,p_checksum text,p_ciphertext text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
 perform 1 from mh2_settings where organization_id=p_org for share;
 perform 1 from recruitment_onboarding_cases where organization_id=p_org and id=p_case for update;
 if md5(mh2_appointment_source(p_org,p_actor,p_case)) is distinct from p_checksum then raise exception using errcode='P4090',message='The approved letter changed. Generate the current version.'; end if;
 result:=mh2_document_file(p_org,p_case,p_item,p_actor,null,'appointment','application/pdf',p_ciphertext,null);
 perform mh2_audit(p_org,p_case,(select id from mh2_intakes where case_id=p_case),p_actor,'appointment_issued',jsonb_build_object('item',p_item,'templateChecksum',p_checksum));
 return result;
end $$;
revoke all on function mh2_issue_generated(uuid,uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function mh2_issue_generated(uuid,uuid,uuid,uuid,text,text) to service_role;

create function mh2_deny_history_change(p_org uuid,p_actor uuid,p_case uuid,p_entry bigint,p_method text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not coalesce(mh2_visible(i,p_actor),false) or p_method not in ('PATCH','DELETE') then raise insufficient_privilege; end if;
 if exists(select from mh2_history where organization_id=p_org and case_id=p_case and id=p_entry) then
   perform mh2_audit(p_org,p_case,i.id,p_actor,'audit_edit_denied',jsonb_build_object('entry',p_entry,'operation',p_method));
 end if;
end $$;
revoke all on function mh2_deny_history_change(uuid,uuid,uuid,bigint,text) from public,anon,authenticated;
grant execute on function mh2_deny_history_change(uuid,uuid,uuid,bigint,text) to service_role;

notify pgrst,'reload schema';
commit;
