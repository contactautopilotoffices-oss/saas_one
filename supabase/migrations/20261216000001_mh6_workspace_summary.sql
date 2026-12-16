begin;

-- Exit Management screens (owner 2026-12-16): each listed case also carries what the Today, Cases, Clearance, Settlement
-- and Letters views show, plus the viewer's own roles on the case. Every added field follows the same per-case scope as
-- mh6_read, and no amount is returned here.
-- Same signature as 20261206000006, so the existing grant stays in place.
create or replace function mh6_workspace(o uuid,u uuid,search_text text default '',page_offset int default 0,risk_only boolean default false) returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare day date:=(now() at time zone 'Asia/Kolkata')::date; hr boolean:=mh2_role(o,u,'hr_ops','hr_head'); head boolean:=mh6_roles(o,u,'hr_head'); inventory boolean:=mh6_roles(o,u,'admin') or mh6_roles(o,u,'it');
 list jsonb; total bigint; risks bigint;
begin
 if not hr_exit_member(o,u) then raise insufficient_privilege;end if;
 with scoped as materialized(select c.id,c.employee_name as name,c.employee_code as code,case when c.status='declined' then 'withdrawn' else f.stage end stage,
 f.department,f.confirmed, f.deadline-day as remaining,c.created_at,f.route,c.employee_user_id=u as mine,
 (c.status in ('active','pending') and ((f.paid_on is null and day>=f.confirmed and 100*(day-f.confirmed)>=50*(f.deadline-f.confirmed)) or exists(select from mh6_lines where case_id=c.id and state in ('hold','open') and due_on<=day))) as risk,
 mh6_scope(c,f,u) as roles
 from hr_exit_cases c join mh6_flow f on f.case_id=c.id where c.organization_id=o and concat_ws(' ',c.employee_name,c.employee_code,f.department,f.stage) ilike '%'||search_text||'%'),
 visible as (select * from scoped where cardinality(roles)>0),
 filtered as (select * from visible where not risk_only or risk),
 slice as (select * from filtered order by created_at desc,id limit 50 offset greatest(page_offset,0))
 select (select coalesce(jsonb_agg(to_jsonb(s)||x.extra order by s.created_at desc,s.id),'[]')
 from slice s join hr_exit_cases c on c.id=s.id join mh6_flow f on f.case_id=s.id
 cross join lateral (select s.roles && array['head','ops','executive'] as hr_row,s.roles && array['head','ops','director','finance'] as pay_row) r
 cross join lateral (select jsonb_build_object(
 'revision',c.revision,'site',(select p.name from properties p where p.id=f.site),
 'designation',(select e.designation from employee_profiles e where e.id=c.employee_profile_id),
 'intended',f.intended,'proposed',f.proposed,'deadline',f.deadline,'submitted',c.submitted_on,'ackDue',f.ack_due,'acknowledged',f.ack_at is not null,
 'absentSince',f.absent_since,'revokeAt',f.revoke_at,'revoked',c.access_revoked_at is not null,'itConfirmed',f.it_confirmed is not null,
 'signed',f.handover_signed is not null,'paidOn',f.paid_on,
 'request',case when f.request is not null then jsonb_build_object('action',f.request->>'action','next',f.request->>'next','date',f.request->>'date')||
 case when r.hr_row or r.pay_row or s.roles && array['hod','director'] then jsonb_build_object('kind',f.request->>'kind') else '{}'::jsonb end end,
 'settlement',case when f.paid_on is not null then 'paid' when exists(select from mh6_statements where case_id=c.id and released_at is not null) then 'released'
 when r.pay_row and exists(select from mh6_statements where case_id=c.id) then 'draft' when r.pay_row and f.source_inputs is not null then 'inputs' else 'pending' end,
 'interviewed',case when r.hr_row then f.interview is not null end,'eligibility',case when r.hr_row then f.eligibility end,
 'contacts',case when r.hr_row then (select count(*) from mh6_contacts where case_id=c.id) end,
 'letters',case when s.roles && array['self','ops','head'] then (select count(*) from mh6_letters where case_id=c.id and issued_at is not null and kind in ('relieving','experience')) end,
 'assetsDue',(select count(*) from mh6_case_assets x join mh6_asset_custody a on a.id=x.custody where x.case_id=c.id and x.status<>'returned' and
 (s.roles && array['self','head','ops','finance'] or a.owner_id=u and s.roles && array['it','assets'])),
 'lines',(select coalesce(jsonb_agg(jsonb_build_object('label',l.label,'state',l.state,'due',l.due_on,'mandatory',l.mandatory,'owner',usr.full_name,'mine',l.owner_id=u,
 'escalated',l.state='hold' and l.due_on+7<=day) order by l.due_on,l.label),'[]') from mh6_lines l left join users usr on usr.id=l.owner_id
 where l.case_id=c.id and (s.roles && array['self','manager','hod','head','ops','director','executive','finance'] or l.owner_id=u))) extra) x),
 (select count(*) from filtered),(select count(*) from visible where risk) into list,total,risks;
 return jsonb_build_object('rows',list,'total',total,'risks',risks,'head',head,'ops',mh6_roles(o,u,'hr_ops'),'inventory',inventory,
 'self',(select e.id from employee_profiles e where e.organization_id=o and e.user_id=u and e.is_active order by e.id limit 1),
 'employees',case when hr or inventory then (select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',concat_ws(' ',e.employee_code,e.first_name,e.last_name)) order by e.first_name),'[]') from employee_profiles e where e.organization_id=o and e.is_active) else '[]'::jsonb end,
 'people',case when hr or exists(select from hr_exit_cases where organization_id=o and mh6_managed and status in ('pending','active') and u in (employee_user_id,manager_user_id)) then (select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.full_name) order by p.full_name),'[]') from (select distinct user_id from recruitment_internal_roles(o,null)) m join users p on p.id=m.user_id) else '[]'::jsonb end,
 'sites',case when head then (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name)),'[]') from properties where organization_id=o) end,
 'availableAssets',case when inventory then (select coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.asset_code||' · '||a.name)),'[]') from assets a where mh6_asset_access(o,u,a) and not exists(select from mh6_asset_custody x where x.asset_id=a.id and returned_at is null)) end,
 'replacementChoices',case when hr then (select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',concat_ws(' · ',role_title,replacing_name,requisition_no))),'[]') from recruitment_requisitions where organization_id=o and request_type='replacement' and status not in ('withdrawn','rejected')) end,
 'rules',case when head then mh6_rules(o) end,'revision',coalesce((select revision from mh6_policy where organization_id=o),0));
end $$;

commit;
