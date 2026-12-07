begin;

alter table public.recruitment_applications add column read_at timestamptz;
create index recruitment_unread_applications on public.recruitment_applications(organization_id) where read_at is null;
alter table public.recruitment_application_links
  add column referrer_id uuid references public.candidates(id) on delete cascade,
  add column followup_due_at timestamptz;
create index recruitment_application_due on public.recruitment_application_links(followup_due_at) where followup_due_at is not null and submitted_at is null;
drop index public.recruitment_application_links_open;
create unique index recruitment_application_links_open on public.recruitment_application_links
 (organization_id,coalesce(position_id,'00000000-0000-0000-0000-000000000000'::uuid),coalesce(posting_source,''),coalesce(referrer_id,'00000000-0000-0000-0000-000000000000'::uuid))
 where kind='open' and disabled_at is null;
alter table public.candidate_positions add column screening_questionnaire jsonb;
alter table public.recruitment_screenings add column question_snapshot jsonb;
-- Freeze the wording on outstanding and previously answered questionnaires.
with defaults as (select '[{"id":"total_exp","label":"Total experience (years)","type":"number","required":true,"target":"totalExpYears"},{"id":"relevant_exp","label":"Experience relevant to this role (years)","type":"number","required":false,"target":"relevantExpYears"},{"id":"city","label":"Current city","type":"text","required":true,"target":"location"},{"id":"preferred_locations","label":"Locations you can work from","type":"text","required":false,"help":"Separate them with commas","target":"preferredLocations"},{"id":"notice","label":"Notice period (days)","type":"number","required":true,"help":"0 if you can join now","target":"noticePeriodDays"},{"id":"current_salary","label":"Current in-hand salary (₹ per month)","type":"number","required":false,"target":"currentInhand"},{"id":"expected_salary","label":"Expected in-hand salary (₹ per month)","type":"number","required":true,"target":"expectedInhand"},{"id":"reason","label":"Why are you looking for a change?","type":"textarea","required":true,"target":null}]'::jsonb as fields),
 saved as (select p.id,p.organization_id,p.screening_fields,coalesce(o.recruitment_config#>'{outreach,screening,fields}',defaults.fields) as fields
 from candidate_positions p cross join defaults left join organization_settings o on o.organization_id=p.organization_id)
update recruitment_screenings s set question_snapshot=case when jsonb_array_length(coalesce(saved.screening_fields,'[]'::jsonb))>0 then
 (select coalesce(jsonb_agg(q order by n),'[]') from jsonb_array_elements(saved.fields) with ordinality items(q,n) where q->>'target' is not null) || saved.screening_fields
 else saved.fields end from saved where saved.id=s.position_id and saved.organization_id=s.organization_id;

alter table public.candidate_position_members add column screening_completed_at timestamptz;
-- Keep already-reviewed and in-flight interviews usable after rollout.
update public.candidate_position_members m set screening_completed_at = coalesce(
 (select max(a.created_at) from public.candidate_actions a where a.organization_id=m.organization_id and a.meta @> jsonb_build_object('kind','screening_review','memberId',m.id)),m.stage_changed_at,now())
 where exists(select 1 from public.candidate_actions a where a.organization_id=m.organization_id and a.meta @> jsonb_build_object('kind','screening_review','memberId',m.id))
 or (m.stage not in ('sourced','screening','screening_pending') and (m.stage in ('shortlisted','interview','offer','joined','l1_pending','l1_select','l2_pending','l3_pending','director_pending','final_select','pending_approval','approval_granted','salary_pending','salary_completed')
 or exists(select 1 from public.recruitment_stages s where s.organization_id=m.organization_id and s.key=m.stage and s.kind in ('progress','selected'))));

create function public.recruitment_complete_screening_review() returns trigger language plpgsql set search_path=public as $$
begin
  update candidate_position_members set screening_completed_at = coalesce(screening_completed_at,new.created_at,now())
   where id=(new.meta->>'memberId')::uuid and organization_id=new.organization_id and candidate_id=new.candidate_id
   and position_id=new.position_id and deleted_at is null and stage in ('screening_pending','screening');
  if not found then raise exception using errcode='P4201',message='Move the candidate to Screening Pending first.'; end if;
  return new;
end $$;
create trigger complete_recruitment_screening after insert on public.candidate_actions for each row
 when (new.meta->>'kind'='screening_review') execute function public.recruitment_complete_screening_review();

create function public.recruitment_accept_screening_answers() returns trigger language plpgsql set search_path=public as $$
begin
  perform 1 from candidate_position_members where organization_id=new.organization_id
    and candidate_id=new.candidate_id and position_id=new.position_id and (new.member_id is null or id=new.member_id)
    and deleted_at is null and screening_completed_at is null and stage in ('screening','screening_pending') for update;
  if not found then raise exception using errcode='P4201',message='This screening is closed.'; end if;
  return new;
end $$;
create trigger require_open_screening before update of status on public.recruitment_screenings for each row
 when(new.status='answered' and old.status is distinct from new.status) execute function public.recruitment_accept_screening_answers();

create function public.recruitment_guard_screening() returns trigger language plpgsql set search_path=public as $$
begin
  if new.stage in ('sourced','screening_pending','screening','backout','on_hold','not_responding','already_sourced','rejected','withdrawn') or new.stage like '%_reject'
   or exists(select 1 from recruitment_stages where organization_id=new.organization_id and key=new.stage and kind in ('out','rejected','hold')) then return new; end if;
  raise exception using errcode='P4201',message='Mark screening complete in Calls before moving this candidate forward.';
end $$;
create trigger require_screening_review before update of stage on public.candidate_position_members for each row
 when(new.stage is distinct from old.stage and new.screening_completed_at is null) execute function public.recruitment_guard_screening();

create function public.recruitment_application_sent() returns trigger language plpgsql set search_path=public as $$
begin
  update recruitment_application_links set followup_due_at=coalesce(followup_due_at,new.sent_at + interval '3 hours')
    where id=new.link_id and organization_id=new.organization_id and kind='personal' and submitted_at is null and disabled_at is null
      and not exists(select 1 from recruitment_application_followups where link_id=new.link_id);
  return new;
end $$;
create table public.recruitment_application_followups(link_id uuid primary key references public.recruitment_application_links(id) on delete cascade);
alter table public.recruitment_application_followups enable row level security;
create trigger recruitment_application_sent after update on public.recruitment_outreach_sends for each row
 when(new.status='sent' and old.status is distinct from new.status and new.link_id is not null) execute function public.recruitment_application_sent();

create function public.recruitment_notify_unanswered_applications() returns integer language plpgsql set search_path=public as $$
declare l record; recipients uuid[]; n integer:=0; sent integer;
begin
 for l in select a.*, c.full_name, p.title, p.recruiter_ids, p.recruiter_id, p.status as position_status
  from recruitment_application_links a join candidates c on c.organization_id=a.organization_id and c.id=a.candidate_id
  left join candidate_positions p on p.id=a.position_id and p.organization_id=a.organization_id
  where a.followup_due_at<=now() and a.submitted_at is null and a.disabled_at is null order by a.followup_due_at limit 150 for update of a skip locked
 loop
   update recruitment_application_links set followup_due_at=null where id=l.id;
   insert into recruitment_application_followups values(l.id) on conflict do nothing;
   if not found or (l.position_id is not null and l.position_status is distinct from 'open') or
    exists(select 1 from organization_settings where organization_id=l.organization_id and hrms_disabled_notifications->'application_unanswered' ? 'app') then continue; end if;
   recipients:=case when cardinality(l.recruiter_ids)>0 then l.recruiter_ids else array[coalesce(l.recruiter_id,l.created_by)] end;
   insert into notifications(id,organization_id,property_id,user_id,notification_type,title,message,deep_link)
    select gen_random_uuid(),l.organization_id,(select id from properties where organization_id=l.organization_id order by id limit 1),u,'recruitment_update',
     'Job application awaiting a response',l.full_name || ' has not submitted the ' || coalesce(l.title,'job') || ' application after three hours. Call to follow up.',
     '/' || l.organization_id || '/recruitment?view=outreach'
    from (select distinct unnest(recipients) as u) users_to_notify where u is not null
     and not exists(select 1 from candidates c where c.id=l.candidate_id and (c.removed_at is not null or c.do_not_contact_at is not null or c.blacklisted_at is not null));
   get diagnostics sent=row_count; n:=n+sent;
 end loop;
 return n;
end $$;
revoke all on function public.recruitment_notify_unanswered_applications() from public,anon,authenticated;
grant execute on function public.recruitment_notify_unanswered_applications() to service_role;

-- A queued report can become ready in either order: marking Done or receiving the final scorecard.
alter table public.recruitment_interviews add column report_due_at timestamptz;
create index recruitment_interviews_due_report on public.recruitment_interviews(report_due_at) where report_due_at is not null;
create function public.recruitment_schedule_interview_report() returns trigger language plpgsql set search_path=public as $$
begin
 if tg_table_name='recruitment_interviews' then new.report_due_at:=date_trunc('milliseconds',now()); return new; end if;
 update recruitment_interviews set report_due_at=date_trunc('milliseconds',now()) where id=new.interview_id and status='done';
 return new;
end $$;
create trigger queue_completed_interview before update of status on public.recruitment_interviews for each row
 when(new.status='done' and old.status is distinct from new.status) execute function public.recruitment_schedule_interview_report();
create trigger queue_submitted_interview after update of submitted_at on public.recruitment_scorecards for each row
 when(new.submitted_at is not null and old.submitted_at is null) execute function public.recruitment_schedule_interview_report();
create table public.recruitment_report_deliveries(
 interview_id uuid not null references public.recruitment_interviews(id) on delete cascade, user_id uuid not null references public.users(id) on delete cascade,
 channel text not null check(channel in ('app','email','whatsapp')), status text not null check(status in ('sending','sent','failed')),
 primary key(interview_id,user_id,channel)
);
alter table public.recruitment_report_deliveries enable row level security;
create or replace function public.recruitment_hiring_interviews(p_org uuid,p_user uuid,p_hr boolean,p_card uuid default null)
returns table(card_id uuid, interview_id uuid,candidate_id uuid,candidate_name text,position_id uuid,role_title text,
  panel_name text,panel_names text[], round_name text, scheduled_at timestamptz, mode text, venue text, status text,
  own boolean, submitted_at timestamptz, overall integer, recommendation text,comments text,ratings jsonb)
language sql stable set search_path=public as $$
  with people as materialized (select * from recruitment_org_people(p_org)),
  config as (select recruitment_config as settings from organization_settings where organization_id=p_org)
  select card.id,i.id,c.id,c.full_name,p.id,p.title,card.panel_name,
    array(select pcard.panel_name from recruitment_scorecards pcard where pcard.interview_id=i.id order by pcard.panel_name),
    i.round,i.at,i.mode,i.venue,i.status,coalesce(card.panel_user_id=p_user,false),card.submitted_at,card.overall,card.recommendation,card.comments,card.ratings
  from recruitment_scorecards card join recruitment_interviews i on i.id=card.interview_id and i.organization_id=p_org
  join candidates c on c.id=i.candidate_id and c.organization_id=p_org and c.removed_at is null and c.do_not_contact_at is null
  left join candidate_positions p on p.id=i.position_id and p.organization_id=p_org
  where card.organization_id=p_org and (p_card is null or p_card=card.id)
    and coalesce(card.panel_user_id,card.panel_profile_id)=any(i.interviewer_ids)
    and (card.panel_user_id=p_user or (i.status='done' and card.submitted_at is not null
      and not exists(select 1 from recruitment_scorecards waiting where waiting.interview_id=i.id and waiting.submitted_at is null)
      and not exists(select 1 from unnest(i.interviewer_ids) panel(id) where not exists
        (select 1 from recruitment_scorecards submitted where submitted.interview_id=i.id and submitted.submitted_at is not null
          and coalesce(submitted.panel_user_id,submitted.panel_profile_id)=panel.id))
      and (p_hr or exists(select 1 from people me where me.user_id=p_user and me.login_active and me.director)
        or exists(select 1 from recruitment_internal_roles(p_org,p_user) where role='director')
        or exists(select 1 from config where p_user::text in (settings->'director'->>'userId',settings->'director'->>'backupUserId'))
        or exists(select 1 from recruitment_scorecards member join people reviewer on reviewer.user_id=member.panel_user_id or reviewer.id=member.panel_profile_id
          where member.interview_id=i.id and (exists(select 1 from people boss where boss.id=reviewer.manager_id and boss.user_id=p_user and boss.login_active)
            or exists(select 1 from config,lateral jsonb_array_elements(coalesce(settings->'departmentHeads','[]'::jsonb)) h
             where h->>'userId'=p_user::text and lower(trim(h->>'department'))=lower(trim(reviewer.department))))))))
  order by (card.panel_user_id=p_user and card.submitted_at is null and i.status='done') desc nulls last,i.at desc,card.id;
$$;

revoke all on function public.recruitment_hiring_interviews(uuid,uuid,boolean,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_hiring_interviews(uuid,uuid,boolean,uuid) to service_role;
update public.organization_settings os set recruitment_config=jsonb_set(os.recruitment_config,'{outreach,templates}',(
 select jsonb_agg(case when t->>'id'='wa_job_opening' and t->>'campaign'='hr_candidate_job_opening_v1'
 and t->>'body'=E'Hello {{first_name}},\n\nWe at Autopilot Offices found your profile a good fit for the {{role}} role in {{location}}.\n\nIf you are interested, please apply here: {{application_link}}\n\nAutopilot Offices Recruitment Team' then
 t || jsonb_build_object('campaign','hr_candidate_job_opening_v2','body',replace(t->>'body','please apply here: {{application_link}}',
 E'please apply here: {{application_link}}\\n\\nKnow someone who might be interested? Open the link and tap Refer someone to get a link you can share.')) else t end order by n)
 from jsonb_array_elements(os.recruitment_config#>'{outreach,templates}') with ordinality items(t,n)))
 where jsonb_typeof(os.recruitment_config#>'{outreach,templates}')='array' and (os.recruitment_config#>'{outreach,templates}') @> '[{"id":"wa_job_opening","campaign":"hr_candidate_job_opening_v1"}]';
notify pgrst,'reload schema';
commit;
