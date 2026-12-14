begin;
-- Company-wide summaries are returned only by the Director-authorized server route.
create function public.recruitment_director_overview(p_org uuid, p_days integer)
returns jsonb language sql stable set search_path=public as $$
with req as (
 select r.id,r.position_id,r.role_title title,r.department,r.form_details->'property'->>'name' property,
 r.status,r.positions,r.in_plan,r.current_level,r.level_entered_at,r.submitted_at,r.decided_at,r.raised_by_name,
 coalesce(u.full_name,replace(r.current_level,'_',' ')) owner
 from recruitment_requisitions r left join users u on u.id=r.current_approver_id
 where r.organization_id=p_org and r.deleted_at is null and r.status<>'draft'
), pos as (
 select p.id,p.title,coalesce(r.department,p.department) department,r.property,p.status,
 coalesce(p.target_days,21) target,coalesce(r.decided_at,p.created_at) opened from candidate_positions p
 left join req r on r.position_id=p.id where p.organization_id=p_org and p.deleted_at is null
), offers as (
 select o.id,p.title,coalesce(r.department,p.department) department,coalesce(r.property,p.property) property,
 o.status,o.released_at,o.response_at,o.joined_at,o.joining_date,o.updated_at
 from recruitment_offers o left join pos p on p.id=o.position_id left join req r on r.id=o.requisition_id
 where o.organization_id=p_org
), pipeline as (
 select p.department,p.property,coalesce(s.column_name,s.name,initcap(replace(m.stage,'_',' '))) stage,count(*) total
 from candidate_position_members m join pos p on p.id=m.position_id and p.status='open'
 left join recruitment_stages s on s.organization_id=p_org and s.key=m.stage and s.deleted_at is null
 where m.organization_id=p_org and m.deleted_at is null group by 1,2,3
), events as (
 select a.created_at at,r.title,r.department,r.property,replace(a.action,'_',' ') event,a.by_name actor
 from recruitment_requisition_approvals a join req r on r.id=a.requisition_id
 where a.organization_id=p_org and a.action in ('submitted','approved','rejected','sent_back','on_hold')
 and a.created_at>=now()-make_interval(days=>p_days)
 union all
 select e.created_at,o.title,o.department,o.property,'Offer · '||replace(e.action,'_',' '),e.by_name
 from recruitment_offer_events e join offers o on o.id=e.offer_id
 where e.organization_id=p_org and e.created_at>=now()-make_interval(days=>p_days)
), waits as (
 select r.id,r.title,r.department,r.property,
 case when r.status='sent_back' then 'Request sent back' else 'Requisition approval' end task,
 case when r.status='sent_back' then coalesce(r.owner,r.raised_by_name) else r.owner end owner,
 coalesce(r.level_entered_at,r.submitted_at) since from req r where r.status in ('submitted','sent_back','on_hold')
 union all
 select i.id,p.title,p.department,p.property,'Interview feedback',c.panel_name,coalesce(i.at,c.created_at)
 from recruitment_scorecards c join recruitment_interviews i on i.id=c.interview_id and i.organization_id=p_org
 join pos p on p.id=i.position_id where c.organization_id=p_org and c.submitted_at is null and i.status='done'
)
select jsonb_build_object(
 'positions',coalesce((select jsonb_agg(to_jsonb(p)) from pos p where p.status='open'),'[]'),
 'plan',coalesce((select jsonb_agg(to_jsonb(t)) from (select department,property,in_plan,sum(positions) total from req
 where status='approved' and decided_at>=now()-make_interval(days=>p_days) group by 1,2,3)t),'[]'),
 'pipeline',coalesce((select jsonb_agg(to_jsonb(p)) from pipeline p),'[]'),
 'offers',coalesce((select jsonb_agg(to_jsonb(o)) from offers o where status in ('released','accepted') or
 greatest(released_at,response_at,joined_at)>=now()-make_interval(days=>p_days) or joined_at>=date_trunc('month',now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'),'[]'),
 'waits',coalesce((select jsonb_agg(to_jsonb(w) order by since) from waits w),'[]'),
 'events',coalesce((select jsonb_agg(to_jsonb(e) order by at desc) from events e),'[]'))
$$;
revoke all on function public.recruitment_director_overview(uuid,integer) from public,anon,authenticated;
grant execute on function public.recruitment_director_overview(uuid,integer) to service_role;
notify pgrst,'reload schema';
commit;
