begin;

-- The case reference and active-employee uniqueness are shared with the earlier exit tracker.
alter table hr_exit_cases add column mh6_managed boolean not null default false;
create table mh6_policy (
 organization_id uuid primary key references organizations(id), rules jsonb not null default '{}', revision integer not null default 0
);
create table mh6_terms (
 employee_id uuid primary key references employee_profiles(id), grade text not null, notice_days integer not null check(notice_days between 0 and 730),
 reference text not null, recorded_by uuid not null references users(id), recorded_at timestamptz not null default now()
);
create table mh6_flow (
 case_id uuid primary key references hr_exit_cases(id), route text not null check(route in ('resignation','contract','probation','performance','disciplinary','abandonment')),
 stage text not null default 'submitted', intended date, proposed date, notice_basis text, site uuid references properties(id), hod uuid references users(id),
 department text, grade text, terms_days integer, rules jsonb not null default '{}', confirmed date, deadline date, cycle integer not null default 0,
 revoke_at timestamptz, revoke_approver uuid references users(id), it_confirmed timestamptz, removed_memberships jsonb not null default '[]',
 handover_signed timestamptz, interview jsonb, notice_effect bigint not null default 0, source_inputs bytea, paid_on date,
 eligibility text, eligibility_reason text, limited_until date, retain_until date, retention_alerted_at timestamptz, requisition uuid references recruitment_requisitions(id),
 absent_since date, ack_at timestamptz, completed_at timestamptz, request jsonb, ack_due date, next_scan timestamptz default now()
);
create index mh6_retention_due on mh6_flow(retain_until) where stage='closed' and retention_alerted_at is null;
create index mh6_due on mh6_flow(next_scan) where next_scan is not null;
create table mh6_sources (
 organization_id uuid not null references organizations(id), kind text not null, source_ref text not null, case_id uuid not null references mh6_flow(case_id),
 primary key(organization_id,kind,source_ref)
);
create table mh6_lines (
 id uuid primary key default gen_random_uuid(), case_id uuid not null references mh6_flow(case_id), label text not null, mandatory boolean not null,
 owner_id uuid not null references users(id), offset_days integer not null, due_on date not null, state text not null default 'open',
 note text, amount bigint not null default 0 check(amount>=0), completed_at timestamptz, unique(case_id,label)
);
create index mh6_line_owner on mh6_lines(owner_id,case_id);
-- Custody and recoverable value supplement the existing property asset register.
create table mh6_asset_custody (
 id uuid primary key default gen_random_uuid(), asset_id uuid not null references assets(id), employee_id uuid not null references employee_profiles(id),
 owner_id uuid not null references users(id),value_paise bigint not null check(value_paise>=0), assigned_at timestamptz not null default now(), returned_at timestamptz
);
create unique index mh6_current_custody on mh6_asset_custody(asset_id) where returned_at is null;
create table mh6_case_assets(case_id uuid references mh6_flow(case_id), custody uuid references mh6_asset_custody(id), status text not null default 'due',
 amount bigint not null check(amount>=0), primary key(case_id,custody));
create table mh6_handover(id uuid primary key default gen_random_uuid(), case_id uuid not null references mh6_flow(case_id),
 subject text not null, open_items text not null, documents text not null, recipient uuid not null references users(id));
create table mh6_contacts(id uuid primary key default gen_random_uuid(),case_id uuid not null references mh6_flow(case_id), at timestamptz not null,
 channel text not null,evidence text not null, actor uuid not null references users(id), unique(case_id,at,channel));
create table mh6_letters(id uuid primary key default gen_random_uuid(),case_id uuid not null references mh6_flow(case_id),kind text not null,
 body text, issued_at timestamptz, issued_by uuid references users(id), acknowledged_at timestamptz, unique(case_id,kind));
create table mh6_statements(id uuid primary key default gen_random_uuid(),case_id uuid not null references mh6_flow(case_id),
 version integer not null, snapshot bytea not null, released_at timestamptz, released_by uuid references users(id), paid_on date, payment_ref text,
 created_at timestamptz not null default now(),unique(case_id,version));
create table mh6_history(id bigint generated always as identity primary key,case_id uuid references hr_exit_cases(id),organization_id uuid not null,
 actor uuid references users(id),event text not null,details jsonb not null default '{}',at timestamptz not null default now());
create index mh6_case_history on mh6_history(case_id,id);
create table mh6_delivery(id uuid primary key default gen_random_uuid(),case_id uuid not null references hr_exit_cases(id),event_key text not null,
 recipient uuid not null references users(id),title text not null,delivered_at timestamptz,attempts int not null default 0,due_at timestamptz not null default now(),unique(case_id,event_key,recipient));
create index mh6_pending_notice on mh6_delivery(due_at) where delivered_at is null;
create table mh6_payslips(id uuid primary key default gen_random_uuid(),case_id uuid not null references mh6_flow(case_id),period date not null,content bytea not null,unique(case_id,period));
create table mh6_alumni(case_id uuid primary key references mh6_flow(case_id),organization_id uuid not null,employee_id uuid not null references employee_profiles(id),
 eligibility text not null,reason text not null,exit_date date not null,recorded_at timestamptz not null default now());

do $$ declare n text; begin
 foreach n in array array['mh6_policy','mh6_terms','mh6_flow','mh6_sources','mh6_lines','mh6_asset_custody','mh6_case_assets','mh6_handover','mh6_contacts','mh6_letters','mh6_statements','mh6_history','mh6_delivery','mh6_payslips','mh6_alumni'] loop
 execute format('alter table %I enable row level security',n);
 execute format('revoke all on %I from public,anon,authenticated,service_role',n);
 end loop;
end $$;

create function mh6_rules(o uuid) returns jsonb language sql stable set search_path=public,pg_temp as $$
 select '{"grades":{},"clearances":[],"reasonCodes":[],"templates":{}}'::jsonb
 ||coalesce((select rules from mh6_policy where organization_id=o),'{}')
$$;
create function mh6_roles(o uuid,u uuid,k text) returns boolean language sql stable set search_path=public,pg_temp as $$
 select hr_exit_member(o,u) and (mh2_role(o,u,k) or (k in ('it','admin','finance') and coalesce((mh6_rules(o)->(k||'Owners')) ? u::text,false)))
$$;
create function mh6_asset_access(o uuid,u uuid,a assets) returns boolean language sql stable set search_path=public,pg_temp as $$
 select a.organization_id=o and a.deleted_at is null and (
 (mh6_roles(o,u,'admin') and (mh2_site_access(o,u,a.property_id) or (mh6_rules(o)->'adminOwners') ? u::text or exists(select from organization_memberships where organization_id=o and user_id=u and is_active and role::text='admin')))
 or (mh6_roles(o,u,'it') and exists(select from asset_categories cat where cat.id=a.category_id and upper(cat.code)='IT')
 and (mh2_site_access(o,u,a.property_id) or (mh6_rules(o)->'itOwners') ? u::text or exists(select from organization_memberships where organization_id=o and user_id=u and is_active and role::text='it'))))
$$;
create function mh6_hod(o uuid,dept text) returns uuid language sql stable set search_path=public,pg_temp as $$
 select (h->>'userId')::uuid from organization_settings s, jsonb_array_elements(coalesce(s.recruitment_config->'departmentHeads','[]')) h
 where s.organization_id=o and lower(h->>'department')=lower(dept) and hr_exit_member(o,(h->>'userId')::uuid) limit 1
$$;
create function mh6_site(o uuid,loc text) returns uuid language sql stable set search_path=public,pg_temp as $$
 select (array_agg(id))[1] from properties where organization_id=o and lower(trim(loc)) in (lower(trim(name)),lower(trim(code))) having count(*)=1
$$;
create function mh6_log(c hr_exit_cases,u uuid,ev text,d jsonb default '{}') returns void language sql set search_path=public,pg_temp as $$
 insert into mh6_history(case_id,organization_id,actor,event,details) values(c.id,c.organization_id,u,ev,d)
$$;
create function mh6_notify(c hr_exit_cases,k text,title text,people uuid[],roles text[] default '{}') returns void language sql set search_path=public,pg_temp as $$
 insert into mh6_delivery(case_id,event_key,recipient,title) select c.id,k,u,title from (
 select unnest(people) u union select r.user_id from recruitment_internal_roles(c.organization_id,null) r,unnest(roles) role_name
 where mh6_roles(c.organization_id,r.user_id,role_name)
 and (role_name not in ('it','admin') or exists(select from mh6_flow f where f.case_id=c.id and
 (mh2_site_access(c.organization_id,r.user_id,f.site) or (mh6_rules(c.organization_id)->(role_name||'Owners')) ? r.user_id::text
 or exists(select from mh6_lines l where l.case_id=c.id and l.owner_id=r.user_id) or exists(select from mh6_asset_custody a where a.employee_id=c.employee_profile_id and a.owner_id=r.user_id))))) n where u is not null on conflict do nothing
$$;
create function mh6_refresh_terms(c hr_exit_cases) returns void language plpgsql set search_path=public,pg_temp as $$
declare e employee_profiles%rowtype; t mh6_terms%rowtype; cfg jsonb:=mh6_rules(c.organization_id); g text; days int;
begin
 select * into strict e from employee_profiles where id=c.employee_profile_id and organization_id=c.organization_id;
 select * into t from mh6_terms where employee_id=e.id;
 if c.manager_user_id is distinct from e.reporting_manager_id and exists(select from mh6_flow where case_id=c.id and confirmed is null) then
 update hr_exit_cases set manager_user_id=e.reporting_manager_id where id=c.id;
 perform mh6_notify(c,'manager:'||coalesce(e.reporting_manager_id::text,'missing'),'Reporting manager updated on exit case',array[e.reporting_manager_id],array['hr_ops']);
 end if;
 g:=coalesce(t.grade,e.onboarding_grade);
 days:=coalesce(t.notice_days,(cfg->'grades'->g->>'noticeDays')::int);
 update mh6_flow set grade=g,terms_days=days,proposed=c.submitted_on+days,site=mh6_site(c.organization_id,e.location),
 hod=mh6_hod(c.organization_id,e.department),department=e.department,notice_basis=case when t.employee_id is not null then 'Appointment '||t.reference||' · grade '||g
 when days is not null then 'Grade policy · '||g else 'HR must record the grade and appointment terms' end,
 ack_due=c.submitted_on+(cfg->>'ackDays')::int where case_id=c.id and confirmed is null;
end $$;
create function mh6_attach(c hr_exit_cases,kind text,wanted date) returns void language plpgsql set search_path=public,pg_temp as $$
declare h uuid;
begin
 insert into mh6_flow(case_id,route,intended,rules) values(c.id,kind,wanted,mh6_rules(c.organization_id)) on conflict do nothing;
 if not found then return; end if;
 insert into mh6_letters(case_id,kind,body)
 select c.id,k,mh6_rules(c.organization_id)->'templates'->>k from unnest(array['acknowledgement','relieving','experience']) k;
 update hr_exit_cases set mh6_managed=true where id=c.id;
 perform mh6_refresh_terms(c);
 select hod into h from mh6_flow where case_id=c.id;
 perform mh6_notify(c,'opened','Exit case submitted',array[c.manager_user_id,h],array['hr_ops']);
 perform mh6_log(c,c.created_by,'submitted',jsonb_build_object('route',kind));
end $$;
create function mh6_onboarding_link() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare c hr_exit_cases%rowtype;
begin
 if new.exit_case_id is null then return new; end if;
 select * into strict c from hr_exit_cases where id=new.exit_case_id and organization_id=new.organization_id;
 if new.owns_exit or c.mh6_managed then
 begin
 perform mh6_attach(c,'probation',c.last_working_day);
 insert into mh6_sources values(c.organization_id,'probation',new.case_id::text,c.id) on conflict do nothing;
 exception when others then
 insert into mh6_inbound(organization_id,kind,source_ref,employee_id,approved_by,agreed_day,reason) values(c.organization_id,'probation',new.case_id::text,c.employee_profile_id,c.created_by,c.last_working_day,c.reason) on conflict do nothing;
 end;
 end if;
 return new;
end $$;
create trigger mh6_onboarding_link after update of exit_case_id on mh2_lifecycle for each row execute function mh6_onboarding_link();
-- Register existing untouched MH2 transfers without replaying a resignation or taking over legacy work.
do $$ declare c hr_exit_cases%rowtype; origin uuid; begin
 for c in select e.* from hr_exit_cases e join mh2_lifecycle l on l.exit_case_id=e.id where l.owns_exit and e.status='active' and e.revision=0
 and not exists(select from hr_exit_tasks t where t.exit_id=e.id) loop
 perform mh6_attach(c,'probation',c.last_working_day);
 select case_id into origin from mh2_lifecycle where exit_case_id=c.id and owns_exit limit 1;
 insert into mh6_sources values(c.organization_id,'probation',origin::text,c.id) on conflict do nothing;
 end loop;
end $$;
create function mh6_scope(c hr_exit_cases,f mh6_flow,u uuid) returns text[] language sql stable set search_path=public,pg_temp as $$
 select case when not hr_exit_member(c.organization_id,u) or (c.employee_user_id=u and (c.access_revoked_at is not null or c.status='relieved')) then '{}'::text[] when c.employee_user_id=u then array['self'] else array_remove(array[
 case when c.employee_user_id=u then 'self' end,case when c.manager_user_id=u then 'manager' end,case when f.hod=u then 'hod' end,
 case when mh6_roles(c.organization_id,u,'hr_ops') then 'ops' end,case when mh6_roles(c.organization_id,u,'hr_head') then 'head' end,
 case when mh6_roles(c.organization_id,u,'director') then 'director' end,case when mh6_roles(c.organization_id,u,'finance') then 'finance' end,
 case when mh2_role(c.organization_id,u,'hr','hr_executive') and mh2_site_access(c.organization_id,u,f.site) then 'executive' end,
 case when mh6_roles(c.organization_id,u,'it') and (mh2_site_access(c.organization_id,u,f.site) or (mh6_rules(c.organization_id)->'itOwners') ? u::text or exists(select from mh6_lines where case_id=c.id and owner_id=u) or exists(select from mh6_asset_custody where employee_id=c.employee_profile_id and owner_id=u)) then 'it' end,
 case when mh6_roles(c.organization_id,u,'admin') and (mh2_site_access(c.organization_id,u,f.site) or (mh6_rules(c.organization_id)->'adminOwners') ? u::text or exists(select from mh6_lines where case_id=c.id and owner_id=u) or exists(select from mh6_asset_custody where employee_id=c.employee_profile_id and owner_id=u)) then 'assets' end,
 case when exists(select from mh6_lines where case_id=c.id and owner_id=u) then 'owner' end,
 case when exists(select from mh6_handover where case_id=c.id and recipient=u) then 'receiver' end],null) end
$$;

create function mh6_issue(c hr_exit_cases,f mh6_flow,k text,u uuid) returns void language plpgsql set search_path=public,pg_temp as $$
declare rendered text:=mh6_rules(c.organization_id)->'templates'->>k; missing text;
begin
 if exists(select from mh6_letters where case_id=c.id and kind=k and issued_at is not null) then return; end if;
 if nullif(trim(rendered),'') is null then raise exception using errcode='P4090',message='Configure the approved '||k||' letter template.'; end if;
 rendered:=replace(replace(replace(rendered,'{{name}}',c.employee_name),'{{employeeCode}}',c.employee_code),'{{submitted}}',c.submitted_on::text);
 if coalesce(f.confirmed,f.proposed) is not null then rendered:=replace(rendered,'{{lastDay}}',coalesce(f.confirmed,f.proposed)::text); end if;
 missing:=substring(rendered from '\{\{[^}]*\}\}|\[\[[^]]*\]\]|\{\{|\}\}|\[\[|\]\]');
 if missing is not null then raise exception using errcode='P4090',message='Complete letter field '||missing||'.';end if;
 update mh6_letters l set body=rendered,issued_by=u,issued_at=now() where l.case_id=c.id and l.kind=k;
 perform mh6_notify(c,'letter:'||k,'Your '||k||' letter is available',array[c.employee_user_id]);
end $$;

create function mh6_asset_sync(c hr_exit_cases) returns void language plpgsql set search_path=public,pg_temp as $$
begin
 insert into mh6_case_assets(case_id,custody,amount)
 select c.id,a.id,a.value_paise from mh6_asset_custody a join assets b on b.id=a.asset_id where a.employee_id=c.employee_profile_id and a.returned_at is null
 and b.organization_id=c.organization_id on conflict do nothing;
end $$;
create function mh6_restore_access(c hr_exit_cases,f mh6_flow) returns void language plpgsql set search_path=public,pg_temp as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('hr-exit:'||c.organization_id,0));
 update organization_memberships m set is_active=true from jsonb_array_elements(f.removed_memberships) v
 where m.user_id=c.employee_user_id and m.organization_id=c.organization_id and m.id=(v->>'org')::uuid and m.role::text=v->>'role';
 update property_memberships m set is_active=true from properties p,jsonb_array_elements(f.removed_memberships) v
 where p.id=m.property_id and p.organization_id=c.organization_id and m.user_id=c.employee_user_id and m.property_id=(v->>'site')::uuid and m.role::text=v->>'role';
 update hr_exit_cases set access_revoked_at=null where id=c.id;
 update mh6_flow set it_confirmed=null,removed_memberships='[]' where case_id=c.id;
 perform mh6_log(c,null,'previous_memberships_restored');
end $$;
create function mh6_confirm(c hr_exit_cases,f mh6_flow,d date,u uuid) returns void language plpgsql set search_path=public,pg_temp as $$
declare cfg jsonb:=case when f.confirmed is null then mh6_rules(c.organization_id) else f.rules end; line jsonb; owner_id uuid; total int:=0; newcycle int:=f.cycle+1; chosen jsonb;
begin
 if c.manager_user_id is null or c.manager_user_id=c.employee_user_id or not hr_exit_member(c.organization_id,c.manager_user_id) then raise exception using errcode='P4090',message='Set an active reporting manager in the employee record before confirming the exit.';end if;
 if f.ack_at is null or f.hod is null or f.terms_days is null or f.site is null then raise exception using errcode='P4090',message='Complete appointment terms, site, department head and written acknowledgement first.'; end if;
 if d is null or d<c.submitted_on and f.route='resignation' then raise exception using errcode='P4000',message='Choose a valid last working day.'; end if;
 if (cfg->>'settlementDays')::int is null or (cfg->>'settlementDays')::int<1 or (cfg->>'itHours')::int is null or (cfg->>'retainDays')::int is null or (cfg->>'limitedDays')::int is null or (cfg->>'ackDays')::int is null then raise exception using errcode='P4090',message='Configure the approved settlement period, retention and IT confirmation window.'; end if;
 if f.confirmed is null then
   select coalesce(jsonb_agg(t.v),'[]') into chosen from (
    select distinct on (lower(v->>'label')) v from jsonb_array_elements(cfg->'clearances') v where v->>'site'=f.site::text
    and (nullif(v->>'department','') is null or lower(v->>'department')=lower(f.department))
    order by lower(v->>'label'),(lower(v->>'department')=lower(f.department)) desc nulls last) t;
   for line in select value from jsonb_array_elements(chosen) loop
    owner_id:=case when line->>'owner'='manager' then c.manager_user_id else (line->>'owner')::uuid end;
    if owner_id is null or not hr_exit_member(c.organization_id,owner_id) or owner_id=c.employee_user_id then raise exception using errcode='P4090',message='Assign an active clearance owner for '||(line->>'label');end if;
    if mh6_roles(c.organization_id,owner_id,'finance') then raise exception using errcode='P4090',message='Assign a clearance delegate independent of Finance payment for '||(line->>'label');end if;
    insert into mh6_lines(case_id,label,mandatory,owner_id,offset_days,due_on) values(c.id,line->>'label',(line->>'mandatory')::boolean,owner_id,(line->>'offset')::int,d+(line->>'offset')::int);
    total:=total+1;
   end loop;
   if total=0 then raise exception using errcode='P4090',message='Configure clearance owners for this location and department first.'; end if;
 else
   if exists(select from mh6_statements where case_id=c.id and released_at is not null) then raise exception using errcode='P4090',message='A payroll release already uses this date. Raise a settlement dispute for a correction.';end if;
   if c.access_revoked_at is not null and f.revoke_at+make_interval(days=>d-f.confirmed)>now() then perform mh6_restore_access(c,f);end if;
   update mh6_lines set due_on=d+offset_days where case_id=c.id;
   delete from mh6_statements where case_id=c.id and released_at is null;
 end if;
 update mh6_flow set stage='clearance',confirmed=d,cycle=newcycle,deadline=d+(cfg->>'settlementDays')::int,rules=cfg,limited_until=d+(cfg->>'limitedDays')::int,
 retain_until=d+(cfg->>'retainDays')::int,revoke_at=case when f.revoke_at is not null then f.revoke_at+make_interval(days=>d-f.confirmed) end,
 source_inputs=case when f.confirmed is null or d=f.confirmed then source_inputs end,next_scan=now() where case_id=c.id;
 update hr_exit_cases set status='active',last_working_day=d where id=c.id;
 perform mh6_asset_sync(c);
 perform mh6_notify(c,'date:'||newcycle,'Confirmed last working day · '||d,array[c.employee_user_id,c.manager_user_id,f.hod],array['hr_ops','it','admin','finance']);
 for line in select to_jsonb(l) from mh6_lines l where l.case_id=c.id loop
 perform mh6_notify(c,'due:'||newcycle||':'||(line->>'id'),(line->>'label')||' clearance due '||(line->>'due_on'),array[(line->>'owner_id')::uuid]);
 end loop;
end $$;

create function mh6_settlement(c hr_exit_cases,f mh6_flow) returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare blocking text; src jsonb; grade jsonb:=f.rules->'grades'->f.grade; salary numeric; enc bigint; recovery bigint; assets_total bigint; att numeric;
begin
 select string_agg(label,', ' order by label) into blocking from mh6_lines where case_id=c.id and mandatory and state<>'cleared';
 if blocking is not null then raise exception using errcode='P4090',message='Open mandatory clearances: '||blocking;end if;
 if f.confirmed is null or f.source_inputs is null then raise exception using errcode='P4090',message='Record approved attendance, leave and salary inputs for the confirmed last working day.'; end if;
 src:=mh2_open_pay(c.id,f.source_inputs);
 if (src->>'through')::date<>f.confirmed or grade->>'basis' is null or (grade->>'divisor')::int is null then raise exception using errcode='P4090',message='Complete the grade encashment basis and attendance period.';end if;
 salary:=case when (grade->>'belowAM')::boolean or grade->>'basis'='basic' then (src->>'basicPaise')::numeric else (src->>'grossPaise')::numeric end;
 enc:=round(salary*(src->>'leaveDays')::numeric/(grade->>'divisor')::numeric);
 att:=(src->>'attendanceDays')::numeric;
 select coalesce(sum(amount),0) into recovery from mh6_lines where case_id=c.id and state='cleared';
 perform mh6_asset_sync(c);
 if exists(select from mh6_case_assets where case_id=c.id and status='due') and (now() at time zone 'Asia/Kolkata')::date<f.confirmed then raise exception using errcode='P4090',message='Record asset outcomes or wait until the last working day.'; end if;
 select coalesce(sum(amount),0) into assets_total from mh6_case_assets where case_id=c.id and status in ('due','lost','damaged');
 return jsonb_build_object('employeeCode',c.employee_code,'lastDay',f.confirmed,'attendanceDays',att,'evidence',src->>'reference','leaveDays',src->'leaveDays','encashmentPaise',enc,
 'basis',case when (grade->>'belowAM')::boolean then 'basic' else grade->>'basis' end,'divisor',grade->'divisor','noticeDays',f.terms_days,'noticeType',case when c.notice_type='manual' then 'shortfall' else coalesce(c.notice_type,'full') end,'noticePaise',f.notice_effect,'recoveriesPaise',recovery,'assetsPaise',assets_total,
 'netAdjustmentPaise',enc+f.notice_effect-recovery-assets_total,'clearances',(select jsonb_agg(jsonb_build_object('label',label,'owner',owner_id,'signedBy',case when completed_at is not null then (select full_name from users where id=owner_id) end,'status',state,'required',mandatory,'signedAt',completed_at,'note',note,'amountPaise',amount) order by label) from mh6_lines where case_id=c.id),
 'assets',(select coalesce(jsonb_agg(jsonb_build_object('asset',a.asset_id,'status',x.status,'amountPaise',case when x.status='returned' then 0 else x.amount end) order by a.asset_id),'[]') from mh6_case_assets x join mh6_asset_custody a on a.id=x.custody where x.case_id=c.id));
end $$;
create function mh6_generate(c hr_exit_cases,f mh6_flow,u uuid) returns uuid language plpgsql set search_path=public,pg_temp as $$
declare full_data jsonb:=mh6_settlement(c,f); previous mh6_statements%rowtype; draft mh6_statements%rowtype; v int; key_id uuid; original jsonb; data jsonb;
begin
 select * into previous from mh6_statements where case_id=c.id and released_at is not null order by version desc limit 1;
 select * into draft from mh6_statements where case_id=c.id and released_at is null for update;
 v:=coalesce(previous.version,0)+1; key_id:=coalesce(draft.id,gen_random_uuid());
 original:=mh2_open_pay(previous.id,previous.snapshot)->'current';
 data:=jsonb_build_object('kind',case when previous.id is null then 'original' else 'adjustment' end,'previous',previous.id,'current',full_data,
 'deltaPaise',(full_data->>'netAdjustmentPaise')::bigint-coalesce((original->>'netAdjustmentPaise')::bigint,0));
 insert into mh6_statements(id,case_id,version,snapshot) values(key_id,c.id,v,mh2_seal_pay(key_id,data))
 on conflict(case_id,version) do update set snapshot=excluded.snapshot where mh6_statements.released_at is null;
 return key_id;
end $$;
create function mh6_revoke(c hr_exit_cases,f mh6_flow) returns boolean language plpgsql set search_path=public,pg_temp as $$
declare removed jsonb; idu uuid:=c.employee_user_id;
begin
 if c.access_revoked_at is not null then return true;end if;
 if f.revoke_approver is null or f.revoke_at>now() or f.revoke_at is null then return false;end if;
 perform pg_advisory_xact_lock(hashtextextended('hr-exit:'||c.organization_id,0));
 if idu is null and exists(select from employee_profiles where id=c.employee_profile_id and user_id is null and organization_id=c.organization_id) then
 update hr_exit_cases set access_revoked_at=now() where id=c.id;perform mh6_log(c,null,'no_linked_login');return true;end if;
 if idu is null or not exists(select from employee_profiles where id=c.employee_profile_id and user_id=idu and organization_id=c.organization_id)
 or exists(select from users where id=idu and is_master_admin)
 or (hr_exit_access_admin(c.organization_id,idu) and not exists(select from organization_memberships m where m.organization_id=c.organization_id and m.user_id<>idu and m.is_active and hr_exit_access_admin(c.organization_id,m.user_id))) then
 perform mh6_notify(c,'unsafe-revocation','Review exit access before removal',array[]::uuid[],array['hr_ops','hr_head']);return false;end if;
 with orgs as (update organization_memberships set is_active=false where organization_id=c.organization_id and user_id=idu and is_active returning id,role),
 sites as (update property_memberships m set is_active=false from properties p where p.id=m.property_id and p.organization_id=c.organization_id and m.user_id=idu and m.is_active returning m.property_id,m.role)
 select coalesce((select jsonb_agg(jsonb_build_object('org',id,'role',role)) from orgs),'[]')||coalesce((select jsonb_agg(jsonb_build_object('site',property_id,'role',role)) from sites),'[]') into removed;
 update mh6_flow set removed_memberships=removed where case_id=c.id;
 update hr_exit_cases set access_revoked_at=now() where id=c.id;
 perform mh6_log(c,null,'access_revoked');return true;
end $$;
create function mh6_start(o uuid,u uuid,kind text,employee uuid,wanted date,why text,reference text) returns uuid language plpgsql set search_path=public,pg_temp as $$
declare e employee_profiles%rowtype; c hr_exit_cases%rowtype; existing uuid; today date:=(now() at time zone 'Asia/Kolkata')::date;
begin
 if not hr_exit_member(o,u) then raise insufficient_privilege;end if;
 if kind='resignation' then
 select * into strict e from employee_profiles where organization_id=o and user_id=u and is_active is not false for update;
 if employee is not null and employee<>e.id then raise insufficient_privilege; end if;
 elsif kind in ('contract','performance','disciplinary','probation','abandonment') then
 if not (mh6_roles(o,u,'hr_ops') or mh6_roles(o,u,'hr_head')) or (kind='abandonment' and not mh6_roles(o,u,'hr_head')) then raise insufficient_privilege;end if;
 if nullif(trim(reference),'') is null then raise exception using errcode='P4000',message='Supply the source case or contract reference.';end if;
 select * into strict e from employee_profiles where organization_id=o and id=employee for update;
 select s.case_id into existing from mh6_sources s where s.organization_id=o and s.kind=mh6_start.kind and s.source_ref=reference;
 if found then
 if not exists(select from hr_exit_cases where id=existing and employee_profile_id=e.id) then raise exception using errcode='P4090',message='This source belongs to another employee.';end if;
 return existing;end if;
 if not e.is_active then raise exception using errcode='P4090',message='Choose an active employee.';end if;
 else raise insufficient_privilege;end if;
 if nullif(trim(why),'') is null or wanted is null or (kind='resignation' and wanted<today) then raise exception using errcode='P4000',message='Give a reason and a valid intended last working day.';end if;
 select * into c from hr_exit_cases where employee_profile_id=e.id and status in ('pending','active') for update;
 if found then
 if not c.mh6_managed then raise exception using errcode='P4090',message='This employee already has an open historical exit.';end if;
 if kind<>'resignation' then insert into mh6_sources values(o,kind,reference,c.id) on conflict do nothing; end if;
 return c.id;
 end if;
 insert into hr_exit_cases(organization_id,employee_profile_id,employee_user_id,employee_name,employee_code,manager_user_id,source,status,reason,created_by,mh6_managed)
 values(o,e.id,e.user_id,trim(e.first_name||' '||e.last_name),e.employee_code,e.reporting_manager_id,case when kind='resignation' then 'resignation' else 'administrative' end,'pending',why,u,true) returning * into c;
 perform mh6_attach(c,kind,wanted);
 if kind<>'resignation' then insert into mh6_sources values(o,kind,reference,c.id);end if;
 if kind='abandonment' then update mh6_flow set stage='contact',absent_since=wanted where case_id=c.id; end if;
 return c.id;
exception when no_data_found then raise exception using errcode='P4040',message='No active employee profile linked to this login or selection.';
when too_many_rows then raise exception using errcode='P4090',message='HR must resolve duplicate employee profiles for this login.';
end $$;

create function mh6_admin(o uuid,u uuid,p jsonb) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare op text:=p->>'action';emp uuid:=(p->>'employee')::uuid; v jsonb; c hr_exit_cases%rowtype;
begin
 if op='policy' then
 if not mh6_roles(o,u,'hr_head') then raise insufficient_privilege;end if;
 insert into mh6_policy(organization_id) values(o) on conflict do nothing;
 v:=mh6_rules(o)||(p->'rules');
 if (v->>'retainDays')::int<(v->>'limitedDays')::int then raise exception using errcode='P4000',message='Retention must cover the employee document access period.';end if;
 update mh6_policy set rules=rules||(p->'rules'),revision=revision+1 where organization_id=o and revision=(p->>'revision')::int;
 if not found then raise exception using errcode='P4090',message='The settings changed. Refresh before saving.';end if;
 elsif op='terms' then
 if not (mh6_roles(o,u,'hr_ops') or mh6_roles(o,u,'hr_head')) then raise insufficient_privilege;end if;
 if not exists(select from employee_profiles where id=emp and organization_id=o) then raise insufficient_privilege;end if;
 insert into mh6_terms values(emp,p->>'grade',(p->>'days')::int,p->>'reference',u,now())
 on conflict(employee_id) do update set grade=excluded.grade,notice_days=excluded.notice_days,reference=excluded.reference,recorded_by=u,recorded_at=now();
 for c in select * from hr_exit_cases where organization_id=o and employee_profile_id=emp and mh6_managed and status in ('pending','active') for update loop
 perform mh6_refresh_terms(c); update hr_exit_cases set revision=revision+1 where id=c.id; end loop;
 elsif op='custody' then
 if not (mh6_roles(o,u,'admin') or mh6_roles(o,u,'it')) then raise insufficient_privilege;end if;
 if not exists(select from employee_profiles where id=emp and organization_id=o and is_active) or not exists(select from assets a where id=(p->>'asset')::uuid and mh6_asset_access(o,u,a)) then raise insufficient_privilege;end if;
 perform 1 from employee_profiles where id=emp for update;
 if exists(select from mh6_flow f join hr_exit_cases e on e.id=f.case_id where e.employee_profile_id=emp and e.status='active' and f.confirmed is not null) then raise exception using errcode='P4090',message='The employee already has confirmed exit clearances.';end if;
 insert into mh6_asset_custody(asset_id,employee_id,owner_id,value_paise) values((p->>'asset')::uuid,emp,u,(p->>'valuePaise')::bigint);
 else raise insufficient_privilege;end if;
 insert into mh6_history(organization_id,actor,event,details) values(o,u,op,jsonb_strip_nulls(jsonb_build_object('employee',emp,'reference',p->>'reference')));
end $$;

create function mh6_command(p_org uuid,p_actor uuid,p_case uuid,p_revision int,p jsonb) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare c hr_exit_cases%rowtype; f mh6_flow%rowtype; roles text[]; op text:=p->>'action'; r jsonb; why text:=nullif(trim(p->>'reason'),'');
 d date:=(p->>'date')::date; who uuid:=(p->>'user')::uuid; item uuid:=(p->>'item')::uuid; qty bigint:=(p->>'amountPaise')::bigint;
 cfg jsonb:=mh6_rules(p_org); today date:=(now() at time zone 'Asia/Kolkata')::date; msg text; k text; s mh6_statements%rowtype;
 chosen boolean:=coalesce((p->>'approve')::boolean,false); subject employee_profiles%rowtype; ts timestamptz:=(p->>'at')::timestamptz;
 key_id uuid; prior jsonb; current_input jsonb; asset_status text; line mh6_lines%rowtype;
begin
 if op='start' then return mh6_start(p_org,p_actor,p->>'route',(p->>'employee')::uuid,d,why,p->>'reference');end if;
 select * into c from hr_exit_cases where id=p_case and organization_id=p_org and mh6_managed for update;
 if not found then raise insufficient_privilege;end if;
 select * into strict f from mh6_flow where case_id=c.id for update; roles:=mh6_scope(c,f,p_actor);
 if cardinality(roles)=0 then raise insufficient_privilege;end if;
 if c.revision is distinct from p_revision then raise exception using errcode='P4090',message='The case changed. Refresh before saving.';end if;
 if c.employee_user_id=p_actor and op not in ('withdraw','handover','acknowledge') then raise insufficient_privilege;end if;
 if c.status in ('declined','relieved') and op not in ('reopen','decide','acknowledge') then raise exception using errcode='P4090',message='The case is closed.';end if;
 if f.stage='contact' and op not in ('contact','declare') then raise exception using errcode='P4090',message='Complete the evidenced abandonment process first.'; end if;
 r:=f.request;
 if op in ('variation','withdraw','revise','early','reopen','decide','contact','declare','eligibility','hold') and why is null then raise exception using errcode='P4000',message='Record a reason for this action.';end if;
 case op
 when 'ack' then
 if not 'ops'=any(roles) or f.stage<>'submitted' then raise insufficient_privilege;end if;
 perform mh6_refresh_terms(c);select * into f from mh6_flow where case_id=c.id;
 perform mh6_issue(c,f,'acknowledgement',p_actor);update mh6_flow set ack_at=now(),stage='notice' where case_id=c.id;
 when 'variation','withdraw','revise','early','reopen' then
 if r is not null then raise exception using errcode='P4090',message='Resolve the pending decision first.';end if;
 case op
 when 'variation' then
 if p->>'kind'='waiver' and (cfg->>'waiverDays')::int is null then raise exception using errcode='P4090',message='Configure the Director waiver threshold first.';end if;
 if not 'ops'=any(roles) or f.stage<>'notice' or d is null or qty is null or f.proposed is null or p->>'kind' not in ('waiver','shortfall','buyout') then raise insufficient_privilege;end if;
 when 'withdraw' then
 if not 'self'=any(roles) or f.route<>'resignation' or today>=coalesce(f.confirmed,f.proposed,f.intended) then raise exception using errcode='P4090',message='Withdraw through your own resignation before your last working day.';end if;
 when 'revise' then
 if not 'ops'=any(roles) or f.confirmed is null or d is null or f.confirmed=d then raise insufficient_privilege;end if;
 when 'early' then
 if not 'hod'=any(roles) or f.route not in ('disciplinary','abandonment') or f.confirmed is null or ts is null or (ts at time zone 'Asia/Kolkata')::date>=f.confirmed then raise insufficient_privilege;end if;
 when 'reopen' then
 if not 'head'=any(roles) or f.stage<>'closed' then raise insufficient_privilege;end if;
 end case;
 update mh6_flow set request=p||jsonb_build_object('by',p_actor,'next',case op when 'early' then 'head' when 'reopen' then 'director' else 'hod' end) where case_id=c.id;
 perform mh6_notify(c,'request:'||c.revision,'Exit decision requested',array[f.hod,c.manager_user_id],array['hr_head','hr_ops']||case when op='reopen' then array['director'] else '{}'::text[] end);
 when 'recommend' then
 if not 'manager'=any(roles) or r->>'action' is distinct from 'withdraw' or why is null then raise insufficient_privilege;end if;
 update mh6_flow set request=request||jsonb_build_object('managerNote',why) where case_id=c.id;
 when 'decide' then
 if r is null or not (r->>'next'=any(roles)) or (r->>'by')::uuid=p_actor or
 p_actor::text=any(array[coalesce(r->>'hodActor',''),coalesce(r->>'headActor','')]) then raise insufficient_privilege;end if;
 k:=r->>'action';
 if k='withdraw' and chosen and today>=coalesce(f.confirmed,f.proposed,f.intended) then raise exception using errcode='P4090',message='The withdrawal window has closed.';end if;
 if not chosen then update mh6_flow set request=null where case_id=c.id;
 elsif r->>'next'='hod' and k in ('variation','withdraw') then
 update mh6_flow set request=request||jsonb_build_object('next','head','hodActor',p_actor,'hodReason',why) where case_id=c.id;
 perform mh6_notify(c,'head:'||c.revision,'Exit decision awaits HR Head',array[]::uuid[],array['hr_head']);
 elsif r->>'next'='head' and k='variation' and r->>'kind'='waiver' and greatest(f.proposed-(r->>'date')::date,0)>(cfg->>'waiverDays')::int then
 update mh6_flow set request=request||jsonb_build_object('next','director','headActor',p_actor,'headReason',why) where case_id=c.id;
 perform mh6_notify(c,'director:'||c.revision,'Notice waiver needs Director approval',array[]::uuid[],array['director']);
 else
 case k
 when 'variation' then update mh6_flow set intended=(r->>'date')::date,notice_effect=(r->>'amountPaise')::bigint where case_id=c.id;
 update hr_exit_cases set notice_type=case when r->>'kind'='shortfall' then 'manual' else r->>'kind' end where id=c.id;
 when 'revise' then perform mh6_confirm(c,f,(r->>'date')::date,p_actor);
 when 'early' then update mh6_flow set revoke_at=(r->>'at')::timestamptz,revoke_approver=(r->>'by')::uuid,next_scan=now() where case_id=c.id;
 when 'withdraw' then
 update mh6_lines set state='cancelled' where case_id=c.id and state<>'cleared';
 if c.access_revoked_at is not null then perform mh6_restore_access(c,f);end if;
 update mh6_flow set stage='withdrawn',revoke_at=null,revoke_approver=null,next_scan=null where case_id=c.id;
 update hr_exit_cases set status='declined',access_revoked_at=null where id=c.id;
 if f.requisition is not null then perform mh6_notify(c,'replacement-withdrawn','Review the replacement requisition after withdrawal',array[]::uuid[],array['recruiter','hr_ops']);
 update recruitment_requisitions set fulfilment_status='reopened' where id=f.requisition and organization_id=p_org and fulfilment_status='filled';end if;
 perform mh6_notify(c,'withdrawn','Resignation withdrawn · cancel pending exit work',array[c.employee_user_id,c.manager_user_id,f.hod],array['hr_ops','it','admin','finance']);
 when 'reopen' then
 if exists(select from hr_exit_cases where employee_profile_id=c.employee_profile_id and id<>c.id and status in ('active','pending')) then raise exception using errcode='P4090',message='Reconcile the newer exit first.';end if;
 update mh6_flow set stage='dispute',next_scan=now(),completed_at=null where case_id=c.id;
 update hr_exit_cases set status='active' where id=c.id;
 perform mh6_notify(c,'reopened:'||c.revision,'Exit reopened for review',array[c.employee_user_id],array['finance','hr_ops']);
 end case;
 update mh6_flow set request=null where case_id=c.id;
 end if;
 perform mh6_notify(c,'decision:'||c.revision,'Exit decision recorded',array[c.employee_user_id,c.manager_user_id,f.hod],array['hr_ops']);
 when 'confirm' then
 if 'ops'=any(roles) and f.stage='notice' then
 perform mh6_refresh_terms(c);
 select * into c from hr_exit_cases where id=p_case;
 select * into f from mh6_flow where case_id=p_case;
 end if;
 if not 'ops'=any(roles) or f.stage<>'notice' or r is not null or d is distinct from (case when c.notice_type is not null or f.route<>'resignation' then f.intended else f.proposed end) then raise exception using errcode='P4090',message='Use the proposed date or complete notice-variation approval first.';end if;
 perform mh6_confirm(c,f,d,p_actor);
 when 'schedule' then
 if not 'hod'=any(roles) or f.confirmed is null or ts is null or (ts at time zone 'Asia/Kolkata')::date<>f.confirmed or c.access_revoked_at is not null then raise insufficient_privilege;end if;
 update mh6_flow set revoke_at=ts,revoke_approver=p_actor,next_scan=now() where case_id=c.id;
 perform mh6_notify(c,'schedule:'||c.revision,'IT revocation time approved',array[]::uuid[],array['it','admin']);
 when 'it_confirm' then
 if not 'it'=any(roles) or f.it_confirmed is not null or why is null then raise insufficient_privilege;end if;
 if not mh6_revoke(c,f) then raise exception using errcode='P4090',message='Access removal must succeed at the approved time before IT confirmation.';end if;
 update mh6_flow set it_confirmed=now() where case_id=c.id;
 when 'handover' then
 if not roles && array['self','manager'] or f.confirmed is null or f.handover_signed is not null or who=c.employee_user_id or not hr_exit_member(p_org,who) then raise insufficient_privilege;end if;
 insert into mh6_handover(case_id,subject,open_items,documents,recipient) values(c.id,p->>'subject',p->>'openItems',p->>'documents',who);
 perform mh6_notify(c,'handover:'||c.revision,'You are receiving an exit handover item',array[who]);
 when 'sign' then
 if not 'manager'=any(roles) or not exists(select from mh6_handover where case_id=c.id) then raise insufficient_privilege;end if;
 update mh6_flow set handover_signed=now() where case_id=c.id; perform mh6_notify(c,'handover-signed','Manager signed off the handover',array[f.hod]);
 when 'interview','interview_unavailable' then
 if op='interview_unavailable' and (f.route<>'abandonment' or f.confirmed is null or why is null) then raise insufficient_privilege;end if;
 if not 'executive'=any(roles) or not (coalesce(cfg->'reasonCodes','[]') ? (p->>'code')) then raise insufficient_privilege;end if;
 update mh6_flow set interview=jsonb_build_object('outcome',case when op='interview' then 'conducted' else 'unreachable' end,'code',p->>'code','themes',coalesce(p->'themes','[]'),'notes',why,'by',p_actor,'at',now()) where case_id=c.id;
 perform mh6_notify(c,'interview','Exit interview recorded',array[]::uuid[],array['hr_head']);
 when 'escalated_hold' then
 if not 'director'=any(roles) or why is null then raise insufficient_privilege;end if;
 select * into line from mh6_lines where id=item and case_id=c.id and state='hold' and due_on+7<=today for update;
 if not found then raise exception using errcode='P4090',message='Choose a hold escalated to the Director.';end if;
 perform mh6_notify(c,'hold-decision:'||c.revision,'Director reviewed the escalated hold: '||left(why,180),array[line.owner_id,f.hod],array['hr_ops']);
 when 'clear','hold' then
 select * into line from mh6_lines where case_id=c.id and id=item for update;
 if not found or line.owner_id<>p_actor or line.state='cancelled' or 'finance'=any(roles) then raise insufficient_privilege;end if;
 if line.state='cleared' and exists(select from mh6_statements where case_id=c.id and released_at is not null) and f.stage<>'dispute' then raise exception using errcode='P4090',message='Reopen the exit to amend released clearance evidence.';end if;
 update mh6_lines set state=case op when 'clear' then 'cleared' else 'hold' end,note=why,amount=coalesce(qty,0),completed_at=case when op='clear' then now() end where id=item;
 if op='hold' then perform mh6_notify(c,'hold:'||c.revision,'Clearance on hold · '||line.label,array[]::uuid[],array['hr_ops']);end if;
 when 'asset' then
 if not roles && array['it','assets'] or not exists(select from mh6_asset_custody a where a.id=item and a.owner_id=p_actor) or p->>'state' not in ('returned','lost','damaged') then raise insufficient_privilege;end if;
 select status into asset_status from mh6_case_assets where case_id=c.id and custody=item for update;
 if not found or asset_status='returned' then raise exception using errcode='P4090',message='Choose an outstanding asset.';end if;
 update mh6_case_assets set status=p->>'state' where case_id=c.id and custody=item;
 if p->>'state'='returned' then update mh6_asset_custody set returned_at=now() where id=item;end if;
 perform mh6_notify(c,'asset:'||item||':'||(p->>'state'),'Asset recovery updated · '||(p->>'state'),array[c.employee_user_id],array['hr_ops','finance']);
 when 'inputs' then
 if not 'ops'=any(roles) or f.confirmed is null or (p->>'through')::date<>f.confirmed then raise insufficient_privilege;end if;
 if p ? 'attendance' then
 if exists(select from jsonb_array_elements(p->'attendance') q where q->>'employee_code'<>c.employee_code or (q->>'work_date')::date>f.confirmed)
 or exists(select from jsonb_array_elements(p->'attendance') q group by q->>'work_date' having count(*)>1) then raise exception using errcode='P4000',message='Attendance must match the employee and contain one row per date through the last working day.';end if;
 p:=p||jsonb_build_object('attendanceDays',(select sum((q->>'paid_days')::numeric) from jsonb_array_elements(p->'attendance') q));
 end if;
 if not (p ? 'attendanceDays') or (p->>'basicPaise')::numeric>(p->>'grossPaise')::numeric then raise exception using errcode='P4000',message='Enter certified attendance days or upload the attendance extract, and check basic and gross salary.';end if;
 update mh6_flow set source_inputs=mh2_seal_pay(c.id,p-'action') where case_id=c.id;
 when 'generate','release' then
 if not 'ops'=any(roles) then raise insufficient_privilege;end if;
 if op='release' then
 select * into s from mh6_statements where case_id=c.id and released_at is null for update;
 if not found or s.id is distinct from item then raise exception using errcode='P4090',message='Generate and review the current input before release.';end if;
 prior:=mh2_open_pay(s.id,s.snapshot)->'current'; current_input:=mh6_settlement(c,f);
 if prior is distinct from current_input then raise exception using errcode='P4090',message='Inputs changed. Generate and review again.';end if;
 update mh6_statements set released_at=now(),released_by=p_actor,paid_on=case when s.version>1 and (mh2_open_pay(s.id,s.snapshot)->>'deltaPaise')::bigint=0 then today end,
 payment_ref=case when s.version>1 and (mh2_open_pay(s.id,s.snapshot)->>'deltaPaise')::bigint=0 then 'Zero adjustment. No payment instruction.' end where id=s.id;
 if exists(select from mh6_statements where case_id=c.id and released_at is not null and paid_on is null) then update mh6_flow set paid_on=null where case_id=c.id;end if;
 perform mh6_notify(c,'release:'||s.id,'Settlement input released to Finance and payroll',array[]::uuid[],array['hr_ops','finance']);
 else key_id:=mh6_generate(c,f,p_actor);end if;
 when 'pay' then
 if not 'finance'=any(roles) or d is null or d>today or why is null then raise insufficient_privilege;end if;
 update mh6_statements set paid_on=d,payment_ref=why where id=item and case_id=c.id and released_at is not null and paid_on is null;
 if not found then raise exception using errcode='P4090',message='Choose an unpaid released input.';end if;
 update mh6_flow set paid_on=(select case when count(*) filter(where paid_on is null)=0 then max(paid_on) end from mh6_statements where case_id=c.id and released_at is not null) where case_id=c.id;
 perform mh6_notify(c,'paid:'||item,'Finance confirmed settlement payment',array[c.employee_user_id],array['hr_ops']);
 when 'letters' then
 if not 'ops'=any(roles) or f.confirmed is null then raise insufficient_privilege;end if;
 select string_agg(label,', ') into msg from mh6_lines where case_id=c.id and state<>'cleared';
 if msg is not null then raise exception using errcode='P4090',message='Open clearances: '||msg; end if;
 if f.paid_on is null then raise exception using errcode='P4090',message='Finance must confirm settlement payment before final letters.';end if;
 perform mh6_issue(c,f,'relieving',p_actor);perform mh6_issue(c,f,'experience',p_actor);
 when 'acknowledge' then
 if not 'self'=any(roles) then raise insufficient_privilege;end if;
 update mh6_letters set acknowledged_at=coalesce(acknowledged_at,now()) where id=item and case_id=c.id and issued_at is not null;
 if not found then raise exception using errcode='P4040',message='Released letter unavailable.';end if;
 when 'contact' then
 if not roles && array['executive','head','ops'] or f.stage<>'contact' or ts>now() or (ts at time zone 'Asia/Kolkata')::date<f.absent_since then raise insufficient_privilege;end if;
 insert into mh6_contacts(case_id,at,channel,evidence,actor) values(c.id,ts,p->>'channel',why,p_actor);
 when 'declare' then
 if not 'head'=any(roles) or f.stage<>'contact' or (cfg->>'abandonDays')::int is null or (cfg->>'attempts')::int is null or today-f.absent_since<(cfg->>'abandonDays')::int or
 (select count(*) from mh6_contacts where case_id=c.id)<(cfg->>'attempts')::int then raise exception using errcode='P4090',message='The configured absence period and evidenced contact attempts are required.';end if;
 if d is null then raise exception using errcode='P4000',message='Record the approved last working day separately from the first absence.';end if;
 update mh6_flow set stage='submitted',intended=d where case_id=c.id;perform mh6_notify(c,'abandoned','Abandonment declared after contact review',array[]::uuid[],array['director','hr_ops']);
 when 'eligibility' then
 if not 'head'=any(roles) or p->>'kind' not in ('eligible','ineligible','conditional') then raise insufficient_privilege;end if;
 update mh6_flow set eligibility=p->>'kind',eligibility_reason=why where case_id=c.id;
 when 'replacement' then
 if not 'ops'=any(roles) or not exists(select from recruitment_requisitions where id=item and organization_id=p_org and request_type='replacement') then raise insufficient_privilege;end if;
 update mh6_flow set requisition=item where case_id=c.id;
 when 'close' then
 if not 'ops'=any(roles) then raise insufficient_privilege;end if;
 perform mh6_close(c,f,p_actor);
 else raise exception using errcode='P4000',message='Unknown exit action.';
 end case;
 perform mh6_log(c,p_actor,op,case when op in ('variation','decide','withdraw','reopen','revise','early') then
 jsonb_build_object('reason',why,'date',d,'decision',p->'approve','request',coalesce(r->>'action',op),'stage',r->>'next')
 when op='escalated_hold' then jsonb_build_object('line',item,'decision',why) when op in ('release','pay') then jsonb_build_object('statement',item) else '{}'::jsonb end);
 update hr_exit_cases set revision=revision+1 where id=c.id;
 return c.id;
end $$;
create function mh6_close(c hr_exit_cases,f mh6_flow,u uuid) returns void language plpgsql set search_path=public,pg_temp as $$
declare req uuid:=f.requisition; e employee_profiles%rowtype; st mh6_statements%rowtype;
begin
 if f.stage not in ('clearance','dispute') or f.request is not null or f.eligibility_reason is null or f.interview is null or f.handover_signed is null or
 f.confirmed>(now() at time zone 'Asia/Kolkata')::date or f.it_confirmed is null or f.paid_on is null or
 exists(select from mh6_lines where case_id=c.id and state<>'cleared') or
 (select count(*) from mh6_letters where case_id=c.id and issued_at is not null and kind in ('relieving','experience'))<>2 or
 exists(select from mh6_statements where case_id=c.id and (released_at is null or paid_on is null)) then
 raise exception using errcode='P4090',message='Complete handover, interview, access confirmation, clearance, payment, letters and rehire eligibility before closure.';end if;
 select * into st from mh6_statements where case_id=c.id order by version desc limit 1;
 if st.id is null or (mh2_open_pay(st.id,st.snapshot)->'current') is distinct from mh6_settlement(c,f) then
 raise exception using errcode='P4090',message='Reconcile updated inputs and pay the reviewed adjustment before closure.';end if;
 select * into strict e from employee_profiles where id=c.employee_profile_id and organization_id=c.organization_id for update;
 if e.user_id is distinct from c.employee_user_id then raise exception using errcode='P4090',message='Employee login changed. Reconcile the exit identity.';end if;
 if exists(select from employee_profiles where organization_id=c.organization_id and reporting_manager_id=e.user_id and is_active) then raise exception using errcode='P4090',message='Reassign active direct reports before closure.';end if;
 update employee_profiles set is_active=false where id=e.id;
 insert into mh6_alumni values(c.id,c.organization_id,e.id,f.eligibility,f.eligibility_reason,f.confirmed,now())
 on conflict(case_id) do update set eligibility=excluded.eligibility,reason=excluded.reason,exit_date=excluded.exit_date;
 if req is null then
 insert into recruitment_requisitions(organization_id,role_title,department,location,request_type,replacing_name,raised_by,fulfilment_status)
 values(c.organization_id,coalesce(nullif(e.designation,''),'Replacement for '||c.employee_code),e.department,e.location,'replacement',c.employee_name,u,'open') returning id into req;
 else update recruitment_requisitions set fulfilment_status='reopened' where organization_id=c.organization_id and id=req and fulfilment_status='filled';end if;
 update mh6_flow set stage='closed',requisition=req,completed_at=now(),next_scan=null where case_id=c.id;
 update hr_exit_cases set status='relieved',relieved_at=now(),settled_at=now() where id=c.id;
 perform mh6_log(c,u,'closed');perform mh6_notify(c,'closed:'||c.revision,'Exit closed · alumni and replacement requisition available',array[]::uuid[],array['hr_head','recruiter']);
end $$;
create function mh6_tick() returns int language plpgsql security definer set search_path=public,pg_temp as $$
declare c hr_exit_cases%rowtype; f mh6_flow%rowtype; l mh6_lines%rowtype; day date:=(now() at time zone 'Asia/Kolkata')::date; pct int; n int:=0; j mh6_delivery%rowtype; a record;
begin
 for c in select e.* from hr_exit_cases e join mh6_flow x on x.case_id=e.id where e.status in ('pending','active') and x.next_scan<=now()
 order by x.next_scan,e.id limit 200 for update of e skip locked loop
 select * into strict f from mh6_flow where case_id=c.id for update;
 begin
 if f.ack_at is null and f.ack_due<=day then perform mh6_notify(c,'ack-due','Written acknowledgement overdue',array[]::uuid[],array['hr_ops','hr_head']);end if;
 for l in select * from mh6_lines where case_id=c.id and state in ('open','hold') and due_on<=day loop
 perform mh6_notify(c,'owner:'||f.cycle||l.id,'Clearance due · '||l.label,array[l.owner_id]);
 if day>=l.due_on+3 then perform mh6_notify(c,'hod:'||f.cycle||l.id,'Clearance overdue · '||l.label,array[f.hod]);end if;
 if day>=l.due_on+7 then perform mh6_notify(c,'director:'||f.cycle||l.id,'Clearance escalation · '||l.label,array[]::uuid[],array['director']);end if;
 end loop;
 if f.confirmed is not null and day>=f.confirmed and f.paid_on is null then
 foreach pct in array array[50,75,90,100] loop
 if 100*(day-f.confirmed)>=pct*(f.deadline-f.confirmed) then
 perform mh6_notify(c,'settlement:'||f.cycle||':'||pct,'Settlement clock · '||pct||'% elapsed',array[]::uuid[],case pct when 50 then array['hr_ops'] when 75 then array['hr_head'] else array['director'] end);end if;
 end loop;
 end if;
 if f.confirmed<=day then
 for a in select custody from mh6_case_assets where case_id=c.id and status in ('due','lost','damaged') loop
 perform mh6_notify(c,'recovery:'||a.custody,'Outstanding asset included in recovery',array[c.employee_user_id],array['hr_ops','finance']);end loop;
 end if;
 if f.revoke_at<=now() and c.access_revoked_at is null then if mh6_revoke(c,f) then update hr_exit_cases set revision=revision+1 where id=c.id;end if;end if;
 if f.confirmed<=day and f.revoke_at is null then perform mh6_notify(c,'missing-schedule:'||f.cycle,'Approve IT revocation time',array[f.hod],array['hr_ops']);end if;
 if f.it_confirmed is null and now()>=f.revoke_at+make_interval(hours=>(f.rules->>'itHours')::int) then
 perform mh6_notify(c,'it-unconfirmed:'||f.cycle,'IT access removal awaiting confirmation',array[]::uuid[],array['hr_ops','it']);end if;
 if f.confirmed is not null and f.source_inputs is not null and not exists(select from mh6_statements where case_id=c.id) then
 begin perform mh6_generate(c,f,null);perform mh6_notify(c,'generated','Settlement input ready for review',array[]::uuid[],array['hr_ops']);
 exception when sqlstate 'P4090' then null;end;
 end if;
 if f.eligibility is not null and f.paid_on is not null then
 begin perform mh6_close(c,f,null);update hr_exit_cases set revision=revision+1 where id=c.id;
 exception when sqlstate 'P4090' then null;end;
 end if;
 update mh6_flow set next_scan=case when completed_at is null then least(now()+interval '15 minutes',case when revoke_at>now() then revoke_at end) end where case_id=c.id;
 exception when others then
 perform mh6_notify(c,'retry:'||day,'Exit processing needs attention · retry scheduled',array[]::uuid[],array['hr_ops']);
 update mh6_flow set next_scan=now()+interval '15 minutes' where case_id=c.id;
 end;
 n:=n+1;end loop;
 for c in select e.* from hr_exit_cases e join mh6_flow x on x.case_id=e.id where x.stage='closed' and x.request is null and x.retain_until<day and x.retention_alerted_at is null order by x.retain_until limit 100 for update of e skip locked loop
 perform mh6_notify(c,'retention-review','Exit record reached the approved retention period. Review disposition.',array[]::uuid[],array['hr_head']);
 update mh6_flow set retention_alerted_at=now() where case_id=c.id;
 end loop;
 for j in select * from mh6_delivery where delivered_at is null and due_at<=now() order by due_at,id limit 200 for update skip locked loop
 begin
 select * into strict c from hr_exit_cases where id=j.case_id;
 if hr_exit_member(c.organization_id,j.recipient) then
 insert into notifications(id,organization_id,property_id,user_id,notification_type,title,message,deep_link)
 values(j.id,c.organization_id,coalesce((select site from mh6_flow where case_id=c.id),(select id from properties where organization_id=c.organization_id order by id limit 1)),
 j.recipient,'HR_EXIT',j.title,'Open Exit Management to review the update.','/'||c.organization_id||'/exit-management?case='||c.id) on conflict(id) do nothing;
 end if;
 update mh6_delivery set delivered_at=now() where id=j.id;
 exception when others then update mh6_delivery set attempts=attempts+1,due_at=now()+interval '15 minutes' where id=j.id;
 end;
 end loop;
 return n;
end $$;

create function mh6_read(o uuid,u uuid,id_case uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c hr_exit_cases%rowtype; f mh6_flow%rowtype; roles text[]; hr boolean; pay boolean; req jsonb; outrow jsonb; day date:=(now() at time zone 'Asia/Kolkata')::date;
begin
 select * into c from hr_exit_cases where id=id_case and organization_id=o and mh6_managed;
 if not found then raise insufficient_privilege;end if;
 select * into strict f from mh6_flow where case_id=c.id;
 roles:=mh6_scope(c,f,u);if cardinality(roles)=0 or (c.employee_user_id=u and c.status='relieved') then raise insufficient_privilege;end if;
 hr:=roles && array['head','ops','executive'];pay:=roles && array['head','ops','director','finance'];
 if pay then perform mh6_log(c,u,'financial_view');end if;
 if f.request is not null then
 req:=jsonb_build_object('action',f.request->>'action','next',f.request->>'next','date',f.request->>'date');
 if pay or roles && array['hod','director'] then req:=f.request;elsif hr then req:=f.request-'amountPaise';elsif 'self'=any(roles) then req:=req||jsonb_build_object('reason',case when f.request->>'action'='withdraw' then f.request->>'reason' end);end if;
 end if;
 outrow:=jsonb_build_object('id',c.id,'revision',c.revision,'employee',c.employee_name,'code',c.employee_code,'route',f.route,'stage',case when c.status='declined' then 'withdrawn' else f.stage end,
 'intended',f.intended,'proposed',f.proposed,'confirmed',f.confirmed,'basis',f.notice_basis,'noticeDays',f.terms_days,'approvedVariation',case when c.notice_type='manual' then 'shortfall' else c.notice_type end,'department',f.department,'submitted',c.submitted_on,'roles',roles,'acknowledged',f.ack_at,
 'request',req,'revokeAt',f.revoke_at,'revoked',c.access_revoked_at,'itConfirmed',f.it_confirmed,'deadline',f.deadline,'daysRemaining',f.deadline-day,'signed',f.handover_signed,
 'paymentStatus',case when f.paid_on is not null then 'Paid' when exists(select from mh6_statements where case_id=c.id and released_at is not null) then 'Released' else 'Pending' end,'paidOn',f.paid_on);
 if hr or 'self'=any(roles) then outrow:=outrow||jsonb_build_object('submissionReason',c.reason);end if;
 if hr then outrow:=outrow||jsonb_build_object('interview',case when not roles && array['manager','hod'] then f.interview end,'reasonCodes',mh6_rules(o)->'reasonCodes','eligibility',f.eligibility,'eligibilityReason',f.eligibility_reason,'retainUntil',f.retain_until,
 'contacts',(select coalesce(jsonb_agg(to_jsonb(t)-'case_id'),'[]') from mh6_contacts t where case_id=c.id));end if;
 if pay or 'hod'=any(roles) then outrow:=outrow||jsonb_build_object('noticeEffect',f.notice_effect);end if;
 if roles && array['hod','head','ops','director','manager'] then outrow:=outrow||jsonb_build_object('replacement',(
 select jsonb_build_object('id',r.id,'status',r.fulfilment_status,'offered',exists(select from recruitment_offers a where a.organization_id=o and a.requisition_id=r.id and a.status in ('released','accepted','joined'))) from recruitment_requisitions r where r.id=f.requisition));end if;
 return outrow||jsonb_build_object(
 'lines',(select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'label',label,'due',due_on,'mandatory',mandatory,'state',state,'mine',owner_id=u,'escalated',l.state='hold' and l.due_on+7<=day,'owner',usr.full_name,
 'note',case when (hr or owner_id=u) and not 'self'=any(roles) then note end,'amountPaise',case when pay or owner_id=u and not 'self'=any(roles) then amount end) order by due_on,label),'[]') from mh6_lines l left join users usr on usr.id=l.owner_id where case_id=c.id and
 (roles && array['self','manager','hod','head','ops','director','executive','finance'] or owner_id=u)),
 'assets',(select coalesce(jsonb_agg(jsonb_build_object('id',x.custody,'label',b.name,'code',b.asset_code,'status',x.status,'amountPaise',case when pay or roles && array['it','assets'] then x.amount end)),'[]')
 from mh6_case_assets x join mh6_asset_custody a on a.id=x.custody join assets b on b.id=a.asset_id where x.case_id=c.id and (roles && array['self','head','ops','finance'] or a.owner_id=u and roles && array['it','assets'])),
 'handovers',(select coalesce(jsonb_agg(jsonb_build_object('subject',h.subject,'openItems',h.open_items,'documents',h.documents,'recipient',usr.full_name)),'[]') from mh6_handover h join users usr on usr.id=h.recipient where case_id=c.id and (roles && array['self','manager','hod','ops','head'] or h.recipient=u)),
 'letters',(select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'kind',l.kind,'issued',l.issued_at,'acknowledged',l.acknowledged_at)),'[]') from mh6_letters l where case_id=c.id and roles && array['self','ops','head'] and (l.issued_at is not null or roles && array['ops','head'])),
 'statements',(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'version',s.version,'released',s.released_at,'paid',s.paid_on,'input',mh2_open_pay(s.id,s.snapshot)) order by s.version desc),'[]') from mh6_statements s where s.case_id=c.id and pay and (not 'finance'=any(roles) or s.released_at is not null or roles && array['head','ops'])),
 'history',(select coalesce(jsonb_agg(jsonb_build_object('event',event,'at',at,'actor',usr.full_name,'details',h.details) order by h.id desc),'[]') from mh6_history h left join users usr on usr.id=h.actor where case_id=c.id and hr and h.event not in ('financial_view','document_read')),
 'payslips',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'period',period)),'[]') from mh6_payslips where case_id=c.id and roles && array['self','ops','finance','head']));
end $$;
create function mh6_workspace(o uuid,u uuid,search_text text default '',page_offset int default 0,risk_only boolean default false) returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare day date:=(now() at time zone 'Asia/Kolkata')::date; hr boolean:=mh2_role(o,u,'hr_ops','hr_head'); head boolean:=mh6_roles(o,u,'hr_head'); inventory boolean:=mh6_roles(o,u,'admin') or mh6_roles(o,u,'it');
 list jsonb; total bigint; risks bigint;
begin
 if not hr_exit_member(o,u) then raise insufficient_privilege;end if;
 with visible as materialized(select c.id,c.employee_name as name,c.employee_code as code,case when c.status='declined' then 'withdrawn' else f.stage end stage,
 f.department,f.confirmed, f.deadline-day as remaining,c.created_at,f.route,c.employee_user_id=u as mine,
 (c.status in ('active','pending') and ((f.paid_on is null and day>=f.confirmed and 100*(day-f.confirmed)>=50*(f.deadline-f.confirmed)) or exists(select from mh6_lines where case_id=c.id and state in ('hold','open') and due_on<=day))) as risk
 from hr_exit_cases c join mh6_flow f on f.case_id=c.id where c.organization_id=o and cardinality(mh6_scope(c,f,u))>0 and concat_ws(' ',c.employee_name,c.employee_code,f.department,f.stage) ilike '%'||search_text||'%'),
 filtered as (select * from visible where not risk_only or risk),
 slice as (select * from filtered order by created_at desc,id limit 50 offset greatest(page_offset,0))
 select (select coalesce(jsonb_agg(to_jsonb(slice) order by created_at desc,id),'[]') from slice),(select count(*) from filtered),(select count(*) from visible where risk) into list,total,risks;
 return jsonb_build_object('rows',list,'total',total,'risks',risks,'head',head,'ops',mh6_roles(o,u,'hr_ops'),'inventory',inventory,
 'self',(select e.id from employee_profiles e where e.organization_id=o and e.user_id=u and e.is_active order by e.id limit 1),
 'employees',case when hr or inventory then (select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',concat_ws(' ',e.employee_code,e.first_name,e.last_name)) order by e.first_name),'[]') from employee_profiles e where e.organization_id=o and e.is_active) else '[]'::jsonb end,
 'people',case when hr or exists(select from hr_exit_cases where organization_id=o and mh6_managed and status in ('pending','active') and u in (employee_user_id,manager_user_id)) then (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name) order by p.full_name),'[]') from (select distinct user_id from recruitment_internal_roles(o,null)) m join users p on p.id=m.user_id) else '[]'::jsonb end,
 'sites',case when head then (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name)),'[]') from properties where organization_id=o) end,
 'availableAssets',case when inventory then (select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.asset_code||' · '||a.name)),'[]') from assets a where mh6_asset_access(o,u,a) and not exists(select from mh6_asset_custody x where x.asset_id=a.id and returned_at is null)) end,
 'replacementChoices',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',concat_ws(' · ',role_title,replacing_name,requisition_no))),'[]') from recruitment_requisitions where organization_id=o and request_type='replacement' and status not in ('withdrawn','rejected')) end,
 'rules',case when head then mh6_rules(o) end,'revision',coalesce((select revision from mh6_policy where organization_id=o),0));
end $$;
create function mh6_limited(u uuid) returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('caseId',c.id,'org',c.organization_id,'code',c.employee_code,'name',c.employee_name,'lastDay',f.confirmed,'stage',f.stage,'paid',f.paid_on,
 'until',f.limited_until,'letters',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',kind,'acknowledged',acknowledged_at)),'[]') from mh6_letters where case_id=c.id and issued_at is not null),
 'clearances',(select coalesce(jsonb_agg(jsonb_build_object('label',label,'status',state)),'[]') from mh6_lines where case_id=c.id),
 'payslips',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'period',period)),'[]') from mh6_payslips where case_id=c.id))),'[]')
 from hr_exit_cases c join mh6_flow f on f.case_id=c.id where c.employee_user_id=u and f.limited_until>=(now() at time zone 'Asia/Kolkata')::date and c.status<>'declined'
$$;
create function mh6_document(o uuid,u uuid,cid uuid,doc uuid,kind text,ack boolean default false) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c hr_exit_cases%rowtype;f mh6_flow%rowtype;scope text[];result jsonb;
begin
 select * into c from hr_exit_cases where id=cid and organization_id=o and mh6_managed; if not found then raise insufficient_privilege;end if;
 select * into strict f from mh6_flow where case_id=cid;scope:=mh6_scope(c,f,u);
 if not coalesce(((c.employee_user_id=u and (case when c.access_revoked_at is not null or c.status='relieved' then f.limited_until>=(now() at time zone 'Asia/Kolkata')::date else hr_exit_member(o,u) end))
 or scope && array['ops','head'] or kind='payslip' and 'finance'=any(scope)),false) then raise insufficient_privilege;end if;
 if ack then
 if c.employee_user_id is distinct from u or kind<>'letter' then raise insufficient_privilege;end if;
 update mh6_letters set acknowledged_at=coalesce(acknowledged_at,now()) where id=doc and case_id=cid and issued_at is not null returning jsonb_build_object('ok',true) into result;
 elsif kind='letter' then select jsonb_build_object('body',body,'kind',l.kind) into result from mh6_letters l where l.id=doc and case_id=cid and issued_at is not null;
 elsif kind='payslip' then select mh2_open_pay(id,content) into result from mh6_payslips where id=doc and case_id=cid;
 end if;
 if result is null then raise exception using errcode='P4040',message='Document unavailable.';end if;
 perform mh6_log(c,u,case when ack then 'acknowledged' else 'document_read' end,jsonb_build_object('document',doc));return result;
end $$;
create function mh6_payslip(o uuid,u uuid,cid uuid,period_start date,pdf text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare c hr_exit_cases%rowtype; k uuid:=gen_random_uuid();
begin
 if not mh6_roles(o,u,'finance') then raise insufficient_privilege;end if;
 select * into strict c from hr_exit_cases where organization_id=o and id=cid and mh6_managed for update;
 if c.employee_user_id=u or period_start<>date_trunc('month',period_start)::date or length(pdf)>4200000 or left(pdf,6)<>'JVBERi' then raise insufficient_privilege;end if;
 insert into mh6_payslips values(k,cid,period_start,mh2_seal_pay(k,to_jsonb(pdf)));
 perform mh6_log(c,u,'payslip_issued',jsonb_build_object('month',period_start));
end $$;
create function mh6_recruitment(o uuid,u uuid,candidate uuid) returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('eligibility',a.eligibility,'reason',a.reason,'exitDate',a.exit_date) order by a.exit_date desc),'[]')
 from mh6_alumni a join employee_profiles e on e.id=a.employee_id join candidates p on p.organization_id=a.organization_id and p.id=candidate
 where a.organization_id=o and mh2_role(o,u,'recruiter','hr','hr_ops','hr_head','director') and
 (exists(select from mh2_intakes i join recruitment_onboarding_cases c on c.id=i.case_id left join recruitment_offers offer on offer.id=i.offer_id where c.employee_profile_id=e.id and (offer.candidate_id=p.id or i.profile->>'candidateId'=p.id::text))
 or (nullif(trim(e.email),'') is not null and lower(trim(e.email))=lower(trim(p.email)) and nullif(mh2_mobile(e.phone),'')=mh2_mobile(p.phone)))
$$;
create function mh6_analytics(o uuid,u uuid) returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
 select jsonb_build_object('asOf',now(),'stale',false,'rows',coalesce(jsonb_agg(to_jsonb(t)),'[]')) from
 (select date_trunc('month',f.confirmed)::date as month,e.location,f.department,
 case when mh2_role(o,u,'hr_head','director','hr_ops') then f.interview->>'code' end as reason,
 theme,count(*) as exits,round(avg(f.confirmed-e.actual_joining_date)) as tenure_days, count(*) filter(where f.paid_on>f.deadline) as late_settlements
 from mh6_flow f join hr_exit_cases c on c.id=f.case_id join employee_profiles e on e.id=c.employee_profile_id
 left join lateral jsonb_array_elements_text(f.interview->'themes') theme on true
 where c.organization_id=o and c.status='relieved' and hr_exit_member(o,u) and (mh2_role(o,u,'hr_head','director','hr_ops') or f.hod=u or c.manager_user_id=u)
 group by 1,2,3,4,5 having mh2_role(o,u,'hr_head','director','hr_ops') or count(*)>=3) t
$$;
-- Keep established legacy cases accessible through the existing tracker. It cannot mutate a managed case.
alter function hr_exit_write(uuid,uuid,boolean,jsonb) rename to hr_exit_legacy_write;
revoke all on function hr_exit_legacy_write(uuid,uuid,boolean,jsonb) from public,anon,authenticated,service_role;
create function hr_exit_write(p_org uuid,p_actor uuid,p_admin boolean,p_input jsonb) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_input->>'action' in ('resign','start') or exists(select from hr_exit_cases where id=(p_input->>'caseId')::uuid and mh6_managed) then raise exception using errcode='P4090',message='Use the employee exit workspace for new exits.';end if;
 return hr_exit_legacy_write(p_org,p_actor,p_admin,p_input);
end $$;
revoke all on function hr_exit_write(uuid,uuid,boolean,jsonb) from public,anon,authenticated;
grant execute on function hr_exit_write(uuid,uuid,boolean,jsonb) to service_role;

create table mh6_vendor_mail(statement_id uuid primary key references mh6_statements(id),recipient text not null,claim uuid,due_at timestamptz default now(),sent_at timestamptz);
alter table mh6_vendor_mail enable row level security;
revoke all on mh6_vendor_mail from public,anon,authenticated,service_role;
create function mh6_vendor_queue() returns trigger language plpgsql set search_path=public,pg_temp as $$
declare mail text;
begin
 select mh6_rules(c.organization_id)->>'vendorEmail' into mail from hr_exit_cases c where c.id=new.case_id;
 if new.version>1 and new.payment_ref='Zero adjustment. No payment instruction.' then return new;end if;
 if nullif(trim(mail),'') is null then raise exception using errcode='P4090',message='Configure the payroll vendor notification address before release.';end if;
 insert into mh6_vendor_mail(statement_id,recipient) values(new.id,mail) on conflict do nothing;return new;
end $$;
create trigger mh6_vendor_queue after update of released_at on mh6_statements for each row when(old.released_at is null and new.released_at is not null) execute function mh6_vendor_queue();
create function mh6_vendor_claim() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v mh6_vendor_mail%rowtype;
begin
 update mh6_vendor_mail set claim=gen_random_uuid(),due_at=now()+interval '15 minutes' where statement_id=(select statement_id from mh6_vendor_mail where due_at<=now() and sent_at is null order by due_at for update skip locked limit 1) returning * into v;
 if not found then return null;end if;
 return (select jsonb_build_object('id',v.statement_id,'claim',v.claim,'org',c.organization_id,'recipient',v.recipient,'version',s.version,'packet',mh6_released_packet(c,s)) from mh6_statements s join hr_exit_cases c on c.id=s.case_id where s.id=v.statement_id);
end $$;
create function mh6_vendor_done(k uuid,token uuid) returns void language sql security definer set search_path=public,pg_temp as $$
 update mh6_vendor_mail set sent_at=now() where statement_id=k and claim=token and sent_at is null
$$;
do $$ declare f regprocedure;begin
 for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and left(proname,4)='mh6_' loop
 execute format('revoke all on function %s from public,anon,authenticated,service_role',f);end loop;
end $$;
grant execute on function mh6_workspace(uuid,uuid,text,int,boolean),mh6_read(uuid,uuid,uuid),mh6_command(uuid,uuid,uuid,int,jsonb),mh6_admin(uuid,uuid,jsonb),
 mh6_limited(uuid),mh6_document(uuid,uuid,uuid,uuid,text,boolean),mh6_recruitment(uuid,uuid,uuid),mh6_analytics(uuid,uuid),mh6_payslip(uuid,uuid,uuid,date,text),
 mh6_tick(),mh6_vendor_claim(),mh6_vendor_done(uuid,uuid) to service_role;
create function mh6_released_packet(c hr_exit_cases,s mh6_statements) returns jsonb language plpgsql stable set search_path=public,pg_temp as $$
declare v jsonb;a jsonb;
begin
 v:=mh2_open_pay(s.id,s.snapshot);a:=v->'current';
 return jsonb_build_object('employee',c.employee_name,'code',c.employee_code,'lastDay',a->>'lastDay','version',s.version,'released',s.released_at,'approvedBy',(select full_name from users where id=s.released_by),'clearances',a->'clearances',
 'rows',jsonb_build_array(jsonb_build_array(c.employee_code,a->>'lastDay',s.version,v->>'kind',a->>'attendanceDays',a->>'leaveDays',a->>'basis',a->>'divisor',a->>'encashmentPaise',a->>'recoveriesPaise',a->>'assetsPaise',a->>'noticeType',a->>'noticeDays',a->>'noticePaise',v->>'deltaPaise',a->>'evidence',a->>'clearances',a->>'assets')));
end $$;
revoke all on function mh6_released_packet(hr_exit_cases,mh6_statements) from public,anon,authenticated,service_role;
create function mh6_payroll_export(o uuid,u uuid,cid uuid,statement uuid) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare c hr_exit_cases%rowtype;s mh6_statements%rowtype;v jsonb; a jsonb;
begin
 if not (mh2_role(o,u,'hr_ops','hr_head','director') or mh6_roles(o,u,'finance')) then raise insufficient_privilege;end if;
 select * into c from hr_exit_cases where id=cid and organization_id=o;
 if not found or c.employee_user_id=u then raise insufficient_privilege;end if;
 select * into s from mh6_statements where case_id=cid and id=statement and released_at is not null;
 if not found then raise exception using errcode='P4040',message='Choose a released settlement.';end if;
 perform mh6_log(c,u,'payroll_export',jsonb_build_object('statement',s.id,'rows',1));
 return mh6_released_packet(c,s);
end $$;
revoke all on function mh6_payroll_export(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function mh6_payroll_export(uuid,uuid,uuid,uuid) to service_role;
-- A producing module calls this inside its approved outcome transaction. Processing can retry independently.
create table mh6_inbound (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id), kind text not null,
 source_ref text not null, employee_id uuid not null, approved_by uuid not null, agreed_day date not null, reason text not null,
 case_id uuid references hr_exit_cases(id), attempts int not null default 0, due_at timestamptz not null default now(),last_error text,
 unique(organization_id,kind,source_ref)
);
create index mh6_inbound_due on mh6_inbound(due_at) where case_id is null;
alter table mh6_inbound enable row level security;
revoke all on mh6_inbound from public,anon,authenticated,service_role;
create function mh6_accept_outcome(o uuid,u uuid,kind text,source_ref text,employee uuid,last_day date,reason text) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare job mh6_inbound%rowtype;
begin
 if kind not in ('probation','performance','disciplinary') or nullif(trim(source_ref),'') is null or nullif(trim(reason),'') is null or last_day is null then raise exception using errcode='P4000',message='An approved source, employee, reason and date are required.';end if;
 if not mh2_role(o,u,'hr_ops','hr_head') then raise insufficient_privilege;end if;
 insert into mh6_inbound(organization_id,kind,source_ref,employee_id,approved_by,agreed_day,reason) values(o,kind,source_ref,employee,u,last_day,reason)
 on conflict on constraint mh6_inbound_organization_id_kind_source_ref_key do nothing;
 select * into strict job from mh6_inbound i where i.organization_id=o and i.kind=mh6_accept_outcome.kind and i.source_ref=mh6_accept_outcome.source_ref;
 if job.employee_id<>employee or job.agreed_day<>last_day or job.reason<>reason then raise exception using errcode='P4090',message='The approved source already has a different payload.';end if;return job.id;
end $$;
create function mh6_run_inbound() returns int language plpgsql security definer set search_path=public,pg_temp as $$
declare j mh6_inbound%rowtype;c hr_exit_cases%rowtype;cid uuid;n int:=0; recipient record;
begin
 for j in select * from mh6_inbound where case_id is null and due_at<=now() order by due_at,id limit 40 for update skip locked loop
 begin
 select * into c from hr_exit_cases where organization_id=j.organization_id and employee_profile_id=j.employee_id and not mh6_managed and status in ('pending','active') limit 1;
 if found then
 if j.kind='probation' and exists(select from mh2_lifecycle l where l.case_id::text=j.source_ref and l.exit_case_id=c.id and l.owns_exit) then
 perform mh6_attach(c,'probation',j.agreed_day);
 insert into mh6_sources values(j.organization_id,j.kind,j.source_ref,c.id) on conflict do nothing;
 end if;
 cid:=c.id;
 else cid:=mh6_start(j.organization_id,j.approved_by,j.kind,j.employee_id,j.agreed_day,j.reason,j.source_ref);end if;
 update mh6_inbound set case_id=cid,last_error=null where id=j.id;n:=n+1;
 exception when others then
 update mh6_inbound set attempts=attempts+1,last_error='Review the employee, approved source and exit case.',due_at=now()+interval '15 minutes' where id=j.id;
 for recipient in select distinct user_id from recruitment_internal_roles(j.organization_id,null) where role='hr_ops' loop
 begin
 insert into notifications(id,organization_id,property_id,user_id,notification_type,title,message,deep_link)
 values(md5(j.id::text||recipient.user_id)::uuid,j.organization_id,(select id from properties where organization_id=j.organization_id order by id limit 1),recipient.user_id,'HR_EXIT','Approved separation needs attention','Check the employee mapping and scope. A retry is queued.','/'||j.organization_id||'/exit-management') on conflict(id) do nothing;
 exception when others then null;end;
 end loop;
 end;end loop;return n;
end $$;
revoke all on function mh6_accept_outcome(uuid,uuid,text,text,uuid,date,text),mh6_run_inbound() from public,anon,authenticated;
grant execute on function mh6_accept_outcome(uuid,uuid,text,text,uuid,date,text),mh6_run_inbound() to service_role;

-- Former staff keep a signed-in document view after normal organization access is removed.
create table mh6_personal_mail(id uuid primary key default gen_random_uuid(),delivery_id uuid not null references mh6_delivery(id),purpose text not null default 'employee',unique(delivery_id,purpose),recipient text not null,claim uuid,due_at timestamptz not null default now(),sent_at timestamptz);
alter table mh6_personal_mail enable row level security;
revoke all on mh6_personal_mail from public,anon,authenticated,service_role;
create function mh6_personal_queue() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare c hr_exit_cases%rowtype; addr text;
begin
 select * into c from hr_exit_cases where id=new.case_id;
 if new.event_key like 'reopened:%' and new.recipient=c.employee_user_id then
 insert into mh6_personal_mail(delivery_id,purpose,recipient) select new.id,'payroll_review',mh6_rules(c.organization_id)->>'vendorEmail' where nullif(mh6_rules(c.organization_id)->>'vendorEmail','') is not null on conflict do nothing;
 end if;
 if new.recipient is distinct from c.employee_user_id or not(new.event_key like 'letter:%' or new.event_key like 'paid:%' or new.event_key like 'reopened:%' or new.event_key like 'date:%') then return new;end if;
 select coalesce(nullif(trim(i.profile->>'email'),''),nullif(trim(e.email),'')) into addr from employee_profiles e left join recruitment_onboarding_cases oc on oc.employee_profile_id=e.id left join mh2_intakes i on i.case_id=oc.id where e.id=c.employee_profile_id order by oc.activated_at desc nulls last limit 1;
 if addr is not null then insert into mh6_personal_mail(delivery_id,recipient) values(new.id,addr) on conflict do nothing;
 else perform mh6_notify(c,'missing-personal-address','Personal address needed for exit document delivery',array[]::uuid[],array['hr_ops']);end if;
 return new;
end $$;
create trigger mh6_personal_queue after insert on mh6_delivery for each row execute function mh6_personal_queue();
create function mh6_personal_claim() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare j mh6_personal_mail%rowtype;
begin
 update mh6_personal_mail set claim=gen_random_uuid(),due_at=now()+interval '15 minutes' where id=(select id from mh6_personal_mail where due_at<=now() and sent_at is null order by due_at for update skip locked limit 1) returning * into j;
 if not found then return null;end if;return (select jsonb_build_object('id',j.id,'claim',j.claim,'org',c.organization_id,'recipient',j.recipient,'purpose',j.purpose,'caseId',c.id) from mh6_delivery d join hr_exit_cases c on c.id=d.case_id where d.id=j.delivery_id);
end $$;
create function mh6_personal_done(k uuid,token uuid) returns void language sql security definer set search_path=public,pg_temp as $$
 update mh6_personal_mail set sent_at=now() where id=k and claim=token and sent_at is null
$$;
revoke all on function mh6_personal_queue(),mh6_personal_claim(),mh6_personal_done(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function mh6_personal_claim(),mh6_personal_done(uuid,uuid) to service_role;

notify pgrst,'reload schema';
commit;
