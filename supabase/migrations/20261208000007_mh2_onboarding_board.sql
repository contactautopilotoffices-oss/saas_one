-- Onboarding board add-ons, after the owner's HRMS walkthrough video (2026-12-08): the Offered â†’ Onboarding Task â†’
-- Onboarding Status â†’ Confirmation board, HR ticking which documents and assets each candidate gets, a reminder for one
-- document, a reminder to the asset team, an optional activation email and a portal welcome message.
-- Additive only. No existing function, trigger or table is replaced, so the current MH2 flow behaves exactly as before:
--   * the welcome email still goes out when a case is admitted (mh2_admit is untouched);
--   * the FRD 5.4 mandatory documents stay mandatory: only an HR Head can waive one, with a reason, as with the
--     relieving letter today; HR can untick optional documents and add extra ones while documents are being collected;
--   * the per-candidate asset list only replaces the job-title default on the "Issue employee assets" request.
begin;

create table public.mh2_case_setup (
  case_id uuid primary key references public.recruitment_onboarding_cases(id) on delete cascade,
  organization_id uuid not null,
  assets jsonb not null default '[]',
  assets_set boolean not null default false,
  removed jsonb not null default '[]',
  changed boolean not null default false,
  finalized_at timestamptz,
  finalized_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.mh2_case_setup enable row level security;
revoke all on table public.mh2_case_setup from public,anon,authenticated,service_role;

-- Cases admitted before the board existed already went through the old flow: count them as set up.
insert into public.mh2_case_setup(case_id,organization_id,finalized_at)
select l.case_id,l.organization_id,coalesce(i.admitted_at,now()) from public.mh2_lifecycle l join public.mh2_intakes i on i.case_id=l.case_id
on conflict (case_id) do nothing;

-- The documents HR can tick for a candidate: the FRD 5.4 list (whatever the employment type) plus custom ones.
create function public.mh2_document_catalog() returns jsonb language sql immutable set search_path=public,pg_temp as $$
 select '[{"code":"photo","label":"Photograph"},{"code":"identity","label":"Identity and address proof"},{"code":"pan","label":"PAN"},
  {"code":"education","label":"Educational certificates"},{"code":"relieving","label":"Previous employer relieving letter"},
  {"code":"slips","label":"Last three salary slips"},{"code":"bank","label":"Bank proof"},{"code":"pf","label":"Provident fund member details"},
  {"code":"medical","label":"Medical or fitness certificate"}]'::jsonb
$$;

create function public.mh2_board_tab(p_phase text,p_activated timestamptz,p_finalized timestamptz) returns text
language sql immutable as $$
 select case when p_phase is null or p_phase in ('handoff','duplicate','linked') then 'offered'
  when p_phase in ('documents','verification','approval','ready') and p_activated is null and p_finalized is null then 'tasks'
  when p_phase in ('documents','verification','approval','ready','withdrawn','no_show') then 'status'
  else 'confirmation' end
$$;

create function public.mh2_board(p_org uuid,p_actor uuid,p_tab text,p_search text default '',p_offset int default 0) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare result jsonb; cfg jsonb:=mh2_setting(p_org);
begin
 if not mh2_role(p_org,p_actor,'hr_ops','hr','hr_executive','hr_head','hr_manager','director') then raise insufficient_privilege; end if;
 if p_tab is null or p_tab not in ('offered','tasks','status','confirmation') then raise exception using errcode='P4000',message='Choose an onboarding stage.'; end if;
 with visible as materialized (
  select i.id,i.case_id,i.profile,i.issues,i.created_at,l.phase as lphase,l.revision as lrev,l.default_outcome,c.checklist,c.revision as crev,c.activated_at,
   s.finalized_at,s.assets,s.assets_set,
   coalesce(l.phase,case when i.profile ? 'matchedId' then 'linked' when i.issues @> array['Offer reference already admitted'] then 'duplicate' else 'handoff' end) as phase,
   mh2_board_tab(l.phase,c.activated_at,s.finalized_at) as tab
  from mh2_intakes i left join mh2_lifecycle l on l.case_id=i.case_id
   left join recruitment_onboarding_cases c on c.id=i.case_id left join mh2_case_setup s on s.case_id=i.case_id
  where i.organization_id=p_org and mh2_visible(i,p_actor)
   and lower(concat_ws(' ',i.profile->>'name',i.profile->>'role',i.profile->>'location',i.profile->>'department',i.profile->>'email')) like '%'||lower(coalesce(p_search,''))||'%'
 ), page as (
  select * from visible where tab=p_tab order by
   case when p_tab='offered' then created_at end desc,
   (profile->>'joiningDate') nulls last, created_at desc, id
  offset greatest(0,p_offset) limit 50
 ), shaped as (
  select p.*,
   (select count(*) from jsonb_array_elements(coalesce(p.checklist,'[]')) e where e->>'kind'='document') as docs_total,
   (select count(*) from jsonb_array_elements(coalesce(p.checklist,'[]')) e where e->>'kind'='document' and (e->>'hasSubmission'='true' or e->>'status' in ('received','verified'))) as docs_uploaded,
   (select count(*) from jsonb_array_elements(coalesce(p.checklist,'[]')) e where e->>'kind'='document' and e->>'status'='verified') as docs_verified,
   (select count(*) from jsonb_array_elements(coalesce(p.checklist,'[]')) e where e->>'kind'='document' and e->>'status'='rejected') as docs_rejected,
   (select count(*) from jsonb_array_elements(coalesce(p.checklist,'[]')) e where e->>'kind'='document' and (e->>'required')::boolean and e->>'status'<>'verified') as docs_blocking,
   case when p.assets_set then p.assets else coalesce(cfg->'provisioning'->(p.profile->>'role')->'admin','[]'::jsonb) end as asset_list,
   (select jsonb_build_object('done',t.completed_at is not null,'ack',t.acknowledged_at is not null) from mh2_tasks t where t.case_id=p.case_id and t.code='assets') as asset_task
  from page p
 )
 select jsonb_build_object(
  'rows',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',s.id,'caseId',s.case_id,'name',s.profile->>'name','role',s.profile->>'role',
    'department',s.profile->>'department','location',s.profile->>'location','email',s.profile->>'email','employmentType',s.profile->>'employmentType',
    'joiningDate',s.profile->>'joiningDate','phase',s.phase,'revision',s.lrev,'docRevision',s.crev,'activated',s.activated_at is not null,
    'decisionOverdue',s.lphase='probation' and s.default_outcome is not null,'issues',to_jsonb(s.issues),
    'documents',case when s.case_id is not null then jsonb_build_object('total',s.docs_total,'uploaded',s.docs_uploaded,'verified',s.docs_verified,
      'rejected',s.docs_rejected,'blocking',s.docs_blocking) end,
    'assets',case when s.case_id is not null then jsonb_build_object('items',s.asset_list,'done',coalesce((s.asset_task->>'done')::boolean,false),
      'requested',s.asset_task is not null) end))
    order by case when p_tab='offered' then s.created_at end desc,(s.profile->>'joiningDate') nulls last,s.created_at desc,s.id) from shaped s),'[]'),
  'total',(select count(*) from visible where tab=p_tab),
  'tabs',(select coalesce(jsonb_object_agg(tab,n),'{}') from (select tab,count(*) n from visible group by tab) t),
  'canAdd',mh2_role(p_org,p_actor,'hr_ops','hr_head'),
  'canWaive',mh2_role(p_org,p_actor,'hr_head')) into result;
 return result;
end $$;

-- The Onboarding Task panel for one candidate: their documents, the ones HR unticked, the standard list and the assets.
create function public.mh2_setup_detail(p_org uuid,p_actor uuid,p_case uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; c recruitment_onboarding_cases%rowtype; l mh2_lifecycle%rowtype; s mh2_case_setup%rowtype; cfg jsonb:=mh2_setting(p_org);
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not coalesce(mh2_visible(i,p_actor),false) or not mh2_role(p_org,p_actor,'hr_ops','hr','hr_executive','hr_head','hr_manager','director') then raise insufficient_privilege; end if;
 select * into strict c from recruitment_onboarding_cases where id=p_case;
 select * into strict l from mh2_lifecycle where case_id=p_case;
 select * into s from mh2_case_setup where case_id=p_case;
 return jsonb_build_object('caseId',p_case,'name',i.profile->>'name','role',i.profile->>'role','employmentType',i.profile->>'employmentType',
  'phase',l.phase,'revision',l.revision,'docRevision',c.revision,'activated',c.activated_at is not null,'finalized',s.finalized_at is not null,
  'canEdit',coalesce(mh2_ops(i,p_actor),false),'canWaive',mh2_role(p_org,p_actor,'hr_head'),
  'documents',(select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',e->>'id','code',e->>'code','label',e->>'label','required',(e->>'required')::boolean,
     'waived',(e->>'waived')::boolean,'status',e->>'status','hasSubmission',(e->>'hasSubmission')::boolean,'appointmentLetter',(e->>'appointmentLetter')::boolean)) order by n),'[]')
     from jsonb_array_elements(c.checklist) with ordinality x(e,n) where e->>'kind'='document'),
  'removed',coalesce(s.removed,'[]'),
  'catalog',(select coalesce(jsonb_agg(k),'[]') from jsonb_array_elements(mh2_document_catalog()) k
     where not exists(select from jsonb_array_elements(c.checklist) e where e->>'code'=k->>'code')
       and not exists(select from jsonb_array_elements(coalesce(s.removed,'[]')) r where r->>'code'=k->>'code')),
  'assets',case when s.assets_set then s.assets else coalesce(cfg->'provisioning'->(i.profile->>'role')->'admin','[]'::jsonb) end,
  'assetChoices',(select coalesce(jsonb_agg(distinct a order by a),'[]') from (
     select jsonb_array_elements_text(v->'admin') a from jsonb_each(coalesce(cfg->'provisioning','{}')) p(k,v)
     union select jsonb_array_elements_text(case when s.assets_set then s.assets else '[]' end)) x),
  'assetsRequested',exists(select from mh2_tasks t where t.case_id=p_case and t.code='assets'));
end $$;

create function public.mh2_setup_case(p_org uuid,p_actor uuid,p_case uuid,p_revision int,p_input jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; c recruitment_onboarding_cases%rowtype; l mh2_lifecycle%rowtype; s mh2_case_setup%rowtype;
 list jsonb; unticked jsonb; e jsonb; x jsonb; v text; label text; code text; changed boolean:=false; reason text; asset_list jsonb; n int;
 docs_editable boolean; queued boolean:=false;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not coalesce(mh2_visible(i,p_actor),false) then raise insufficient_privilege; end if;
 select * into strict c from recruitment_onboarding_cases where id=p_case and organization_id=p_org for update;
 select * into strict l from mh2_lifecycle where case_id=p_case for update;
 if c.revision is distinct from p_revision then raise exception using errcode='P4090',message='Another person updated the checklist. Refresh before saving.'; end if;
 if l.closed_at is not null or c.activated_at is not null then raise exception using errcode='P4090',message='This candidate has already joined or the case is closed.'; end if;
 insert into mh2_case_setup(case_id,organization_id) values(p_case,p_org) on conflict(case_id) do nothing;
 select * into strict s from mh2_case_setup where case_id=p_case for update;
 list:=c.checklist; unticked:=s.removed; docs_editable:=l.phase='documents';
 if not coalesce(mh2_ops(i,p_actor),false) then raise insufficient_privilege; end if;
 if (p_input ? 'remove' or p_input ? 'restore' or p_input ? 'add' or p_input ? 'waive') and not docs_editable then
   raise exception using errcode='P4090',message='Documents can be changed only while they are being collected.'; end if;

 -- An HR Head waives a mandatory document with a reason, as the relieving-letter waiver does.
 if p_input ? 'waive' then
   if not mh2_role(p_org,p_actor,'hr_head') then raise insufficient_privilege; end if;
   reason:=nullif(trim(p_input->'waive'->>'reason'),'');
   select value into e from jsonb_array_elements(list) where value->>'id'=p_input->'waive'->>'itemId' and value->>'kind'='document';
   if e is null or reason is null or not (e->>'required')::boolean or e->>'status'='verified' or (e->>'appointmentLetter')::boolean then
     raise exception using errcode='P4090',message='Choose a mandatory document that is not yet verified, and give the waiver reason.'; end if;
   select jsonb_agg(case when y->>'id'=e->>'id' then y||jsonb_build_object('required',false,'waived',true,'waiveReason',reason) else y end order by k)
     into list from jsonb_array_elements(list) with ordinality z(y,k);
   perform mh2_audit(p_org,p_case,i.id,p_actor,'document_waived',jsonb_build_object('item',e->>'id','label',e->>'label','reason',reason));
   changed:=true;
 end if;

 -- Untick optional documents that the candidate has not uploaded. They are kept so HR can tick them again.
 for v in select jsonb_array_elements_text(coalesce(p_input->'remove','[]')) loop
   select value into e from jsonb_array_elements(list) where value->>'id'=v and value->>'kind'='document';
   if e is null or (e->>'required')::boolean or (e->>'appointmentLetter')::boolean or e->>'status' not in ('pending','rejected')
     or coalesce((e->>'hasSubmission')::boolean,false) then
     raise exception using errcode='P4090',message='Only an optional document the candidate has not uploaded can be unticked. An HR Head must waive a mandatory one first.'; end if;
   select coalesce(jsonb_agg(y order by k),'[]') into list from jsonb_array_elements(list) with ordinality z(y,k) where y->>'id'<>v;
   unticked:=unticked||jsonb_build_array(e-'note');
   changed:=true;
 end loop;

 for v in select jsonb_array_elements_text(coalesce(p_input->'restore','[]')) loop
   select value into e from jsonb_array_elements(unticked) where value->>'id'=v;
   if e is null then raise exception using errcode='P4090',message='Refresh the checklist.'; end if;
   select coalesce(jsonb_agg(y),'[]') into unticked from jsonb_array_elements(unticked) y where y->>'id'<>v;
   list:=list||jsonb_build_array(e||jsonb_build_object('status','pending'));
   changed:=true;
 end loop;

 for x in select value from jsonb_array_elements(coalesce(p_input->'add','[]')) loop
   code:=coalesce(nullif(x->>'code',''),'custom');
   if code<>'custom' then
     select k->>'label' into label from jsonb_array_elements(mh2_document_catalog()) k where k->>'code'=code;
     if label is null then raise exception using errcode='P4000',message='Choose a listed document or add a custom one.'; end if;
   else
     label:=nullif(regexp_replace(trim(coalesce(x->>'label','')),'\s+',' ','g'),'');
     if label is null or length(label)>120 then raise exception using errcode='P4000',message='Name the extra document in up to 120 characters.'; end if;
   end if;
   if exists(select from jsonb_array_elements(list) y where y->>'kind'='document' and (lower(y->>'label')=lower(label) or (code<>'custom' and y->>'code'=code)))
     or exists(select from jsonb_array_elements(unticked) y where code<>'custom' and y->>'code'=code) then
     raise exception using errcode='P4090',message=label||' is already on the checklist.'; end if;
   list:=list||jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'code',code,'label',label,'kind','document','status','pending',
     'required',coalesce((x->>'required')::boolean,false)));
   changed:=true;
 end loop;

 if p_input ? 'assets' then
   if jsonb_typeof(p_input->'assets')<>'array' or jsonb_array_length(p_input->'assets')>40 then raise exception using errcode='P4000',message='Choose up to 40 assets.'; end if;
   select coalesce(jsonb_agg(distinct t order by t),'[]') into asset_list from (
     select nullif(regexp_replace(trim(a),'\s+',' ','g'),'') t from jsonb_array_elements_text(p_input->'assets') a) q where t is not null;
   if exists(select from jsonb_array_elements_text(asset_list) a where length(a)>120) then raise exception using errcode='P4000',message='Keep each asset name under 120 characters.'; end if;
   update mh2_case_setup set assets=asset_list,assets_set=true,updated_at=now() where case_id=p_case;
   perform mh2_audit(p_org,p_case,i.id,p_actor,'assets_selected',jsonb_build_object('assets',asset_list));
 end if;

 if changed then
   update recruitment_onboarding_cases set checklist=list,revision=revision+1 where id=p_case;
   update mh2_case_setup set removed=unticked,changed=true,updated_at=now() where case_id=p_case;
   perform mh2_audit(p_org,p_case,i.id,p_actor,'checklist_setup',jsonb_build_object('removed',coalesce(p_input->'remove','[]'),
     'restored',coalesce(p_input->'restore','[]'),'added',(select coalesce(jsonb_agg(a->>'label'),'[]') from jsonb_array_elements(coalesce(p_input->'add','[]')) a)));
 end if;

 if coalesce((p_input->>'finalize')::boolean,false) then
   select * into strict s from mh2_case_setup where case_id=p_case;
   update mh2_case_setup set finalized_at=coalesce(finalized_at,now()),finalized_by=coalesce(finalized_by,p_actor),changed=false,updated_at=now() where case_id=p_case;
   -- The welcome went out at admission. When HR changed the list, tell the candidate the checklist was updated.
   if s.changed and exists(select from mh2_document_mail where case_id=p_case and item_id is null)
     and exists(select from jsonb_array_elements(list) y where y->>'kind'='document' and y->>'status' in ('pending','rejected')) then
     perform mh2_notice(p_org,p_case,p_case||':portal-link:setup:'||floor(extract(epoch from now())/300),i.profile->>'email',
       'Your private onboarding checklist','HR updated the documents you need to upload. Open your private checklist to see the current list.','email');
     queued:=true;
   end if;
   perform mh2_audit(p_org,p_case,i.id,p_actor,'onboarding_setup_finalized',jsonb_build_object('candidateNotified',queued));
 end if;
 select count(*) into n from jsonb_array_elements(list) y where y->>'kind'='document';
 return jsonb_build_object('ok',true,'documents',n,'notified',queued);
end $$;

-- Ask the candidate for one outstanding document. The email carries their private checklist link.
create function public.mh2_document_reminder(p_org uuid,p_actor uuid,p_case uuid,p_item uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; c recruitment_onboarding_cases%rowtype; e jsonb; executive boolean;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not coalesce(mh2_visible(i,p_actor),false) then raise insufficient_privilege; end if;
 executive:=(i.owner_id=p_actor and mh2_role(p_org,p_actor,'hr','hr_executive','hr_head')) or mh2_delegator(p_org,p_actor,i.owner_id) is not null;
 if not (coalesce(mh2_ops(i,p_actor),false) or coalesce(executive,false)) then raise insufficient_privilege; end if;
 select * into strict c from recruitment_onboarding_cases where id=p_case;
 if c.activated_at is not null or not exists(select from mh2_document_mail where case_id=p_case and item_id is null) then
   raise exception using errcode='P4090',message='The candidate checklist is closed.'; end if;
 select value into e from jsonb_array_elements(c.checklist) where value->>'id'=p_item::text and value->>'kind'='document';
 if e is null or e->>'status' not in ('pending','rejected') or ((e->>'appointmentLetter')::boolean and not coalesce((e->>'hasOriginal')::boolean,false)) then
   raise exception using errcode='P4090',message='This document is not waiting for the candidate.'; end if;
 perform mh2_notice(p_org,p_case,p_case||':portal-link:item:'||p_item||':'||floor(extract(epoch from now())/300),i.profile->>'email',
   'Your private onboarding checklist','Please upload your '||(e->>'label')||'. Open your private checklist to upload it.','email');
 perform mh2_audit(p_org,p_case,i.id,p_actor,'document_reminder',jsonb_build_object('item',p_item,'label',e->>'label'));
end $$;

-- Remind the asset team about the open "Issue employee assets" request.
create function public.mh2_asset_reminder(p_org uuid,p_actor uuid,p_case uuid) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; t mh2_tasks%rowtype; u text; k text;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not coalesce(mh2_visible(i,p_actor),false) or not coalesce(mh2_ops(i,p_actor),false) then raise insufficient_privilege; end if;
 select * into t from mh2_tasks where case_id=p_case and code='assets';
 if not found or t.completed_at is not null then raise exception using errcode='P4090',message='There is no open asset request for this joiner.'; end if;
 k:=t.id||':asset-reminder:'||floor(extract(epoch from now())/300);
 perform mh2_notify_roles(p_org,p_case,k,'Asset request reminder','Issue the assets for '||(i.profile->>'name')||'.','admin');
 for u in select jsonb_array_elements_text(coalesce(mh2_setting(p_org)->'adminOwners','[]')) loop
   if mh2_fulfills(p_org,u::uuid,'admin') then perform mh2_notice(p_org,p_case,k,u,'Asset request reminder','Issue the assets for '||(i.profile->>'name')||'.'); end if;
 end loop;
 perform mh2_audit(p_org,p_case,i.id,p_actor,'asset_reminder');
end $$;

-- After joining, optionally email the new employee the company's activation message. Sent once per case.
create function public.mh2_activation_email(p_org uuid,p_actor uuid,p_case uuid) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare i mh2_intakes%rowtype; c recruitment_onboarding_cases%rowtype; cfg jsonb:=mh2_setting(p_org); body text; subject text; code text; before int; after int;
begin
 select * into i from mh2_intakes where organization_id=p_org and case_id=p_case;
 if not found or not coalesce(mh2_visible(i,p_actor),false) or not coalesce(mh2_ops(i,p_actor),false) then raise insufficient_privilege; end if;
 select * into strict c from recruitment_onboarding_cases where id=p_case;
 if c.activated_at is null then raise exception using errcode='P4090',message='Confirm the joining before sending the activation email.'; end if;
 select employee_code into code from employee_profiles where id=c.employee_profile_id;
 subject:=coalesce(nullif(trim(cfg->>'activationSubject'),''),'Welcome aboard');
 body:=coalesce(nullif(trim(cfg->>'activationEmail'),''),'Dear {{name}}, your onboarding formalities are now complete. Welcome to the company.');
 body:=replace(replace(replace(replace(replace(body,'{{name}}',coalesce(i.profile->>'name','')),'{{role}}',coalesce(i.profile->>'role','')),
   '{{employee_code}}',coalesce(code,'')),'{{location}}',coalesce(i.profile->>'location','')),'{{joining_date}}',coalesce((select actual_joining_date::text from employee_profiles where id=c.employee_profile_id),''));
 if body ~ '\{\{|\}\}' then raise exception using errcode='P4090',message='Fill the missing placeholder in the activation email template before sending.'; end if;
 select count(*) into before from mh2_deliveries where organization_id=p_org and event_key=p_case||':activation' and channel='email';
 perform mh2_notice(p_org,p_case,p_case||':activation',i.profile->>'email',subject,body,'email');
 select count(*) into after from mh2_deliveries where organization_id=p_org and event_key=p_case||':activation' and channel='email';
 if after>before then perform mh2_audit(p_org,p_case,i.id,p_actor,'activation_email'); end if;
 return jsonb_build_object('queued',after>before);
end $$;

-- The candidate portal's welcome message (set by the HR Head in Settings).
create function public.mh2_portal_welcome(p_org uuid) returns text language sql stable security definer set search_path=public,pg_temp as $$
 select nullif(trim(mh2_setting(p_org)->>'welcomeMessage'),'')
$$;

-- A per-candidate asset list replaces the job-title default on the "Issue employee assets" request.
-- Named to sort after mh2_ticket_details, so it runs after that trigger has filled the request details.
create function public.mh2_ticket_details_selected() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare s mh2_case_setup%rowtype;
begin
 select * into s from mh2_case_setup where case_id=new.case_id;
 if found and s.assets_set then new.request_details:=coalesce(new.request_details,'{}')||jsonb_build_object('requested',s.assets); end if;
 return new;
end $$;
create trigger mh2_ticket_details_selected before insert on public.mh2_tasks for each row when (new.kind='admin')
execute function public.mh2_ticket_details_selected();

revoke all on function public.mh2_document_catalog(),public.mh2_board_tab(text,timestamptz,timestamptz),public.mh2_ticket_details_selected(),
  public.mh2_board(uuid,uuid,text,text,int),public.mh2_setup_detail(uuid,uuid,uuid),public.mh2_setup_case(uuid,uuid,uuid,int,jsonb),
  public.mh2_document_reminder(uuid,uuid,uuid,uuid),public.mh2_asset_reminder(uuid,uuid,uuid),public.mh2_activation_email(uuid,uuid,uuid),
  public.mh2_portal_welcome(uuid) from public,anon,authenticated;
revoke all on function public.mh2_document_catalog(),public.mh2_board_tab(text,timestamptz,timestamptz),public.mh2_ticket_details_selected() from service_role;
grant execute on function public.mh2_board(uuid,uuid,text,text,int),public.mh2_setup_detail(uuid,uuid,uuid),public.mh2_setup_case(uuid,uuid,uuid,int,jsonb),
  public.mh2_document_reminder(uuid,uuid,uuid,uuid),public.mh2_asset_reminder(uuid,uuid,uuid),public.mh2_activation_email(uuid,uuid,uuid),
  public.mh2_portal_welcome(uuid) to service_role;

commit;
notify pgrst,'reload schema';
