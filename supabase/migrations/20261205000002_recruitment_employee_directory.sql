begin;

-- Older profiles have no organization_id. Attribute them only to organizations their account belongs to.
create view public.hr_directory_profiles with (security_invoker = true) as
select e.*, scope.organization_id as directory_org_id,
  case when u.id is not null then jsonb_build_object('id',u.id,'email',u.email,'full_name',u.full_name,
    'phone',u.phone,'user_photo_url',u.user_photo_url,'deleted_at',u.deleted_at) end as "user",
  case when mgr.id is not null then jsonb_build_object('id',mgr.id,'email',mgr.email,'full_name',mgr.full_name,
    'phone',mgr.phone,'user_photo_url',mgr.user_photo_url) end as reporting_manager
from public.employee_profiles e
left join public.users u on u.id=e.user_id
left join public.users mgr on mgr.id=e.reporting_manager_id
cross join lateral (
  select e.organization_id where e.organization_id is not null
  union
  select m.organization_id from public.organization_memberships m
    where e.organization_id is null and m.user_id=e.user_id
  union
  select p.organization_id from public.property_memberships m join public.properties p on p.id=m.property_id
    where e.organization_id is null and m.user_id=e.user_id
) scope
where e.is_active is distinct from false
  and u.deleted_at is null
  and not exists (select 1 from public.organization_memberships m where m.user_id=e.user_id and m.role::text ~* 'tenant|vendor')
  and not exists (select 1 from public.property_memberships m where m.user_id=e.user_id and m.role::text ~* 'tenant|vendor');

revoke all on public.hr_directory_profiles from public, anon, authenticated;
grant select on public.hr_directory_profiles to service_role;
create view public.recruitment_interviewer_directory with (security_invoker = true) as
select distinct on (e.directory_org_id, coalesce(e.user_id,e.id))
  e.directory_org_id as organization_id, coalesce(e.user_id,e.id) as id, e.user_id, e.user_id is null as guest,
  trim(concat_ws(' ', nullif(trim(e.first_name),''), nullif(trim(e.last_name),''))) as name, e.department,
  coalesce(u.email,e.email) as email, coalesce(u.phone,e.phone) as phone,
  m.role::text as role, (m.user_id is null or (m.is_active is true and m.role is not null)) as available
from public.hr_directory_profiles e
left join public.users u on u.id=e.user_id
left join public.organization_memberships m on m.organization_id=e.directory_org_id and m.user_id=e.user_id
order by e.directory_org_id, coalesce(e.user_id,e.id), e.organization_id nulls last, e.id;

revoke all on public.recruitment_interviewer_directory from public, anon, authenticated;
grant select on public.recruitment_interviewer_directory to service_role;

alter table public.recruitment_scorecards add column if not exists panel_profile_id uuid,
  add foreign key(panel_profile_id) references public.employee_profiles(id) on delete set null,
  add check (panel_profile_id is null or panel_user_id is null);
create unique index recruitment_guest_scorecard_one on public.recruitment_scorecards(interview_id,panel_profile_id)
  where panel_profile_id is not null;

create table public.recruitment_guest_scorecard_links (
  token_hash text primary key,
  scorecard_id uuid not null references public.recruitment_scorecards(id) on delete cascade,
  expires_at timestamptz not null
);
create index recruitment_guest_links_card on public.recruitment_guest_scorecard_links(scorecard_id);
alter table public.recruitment_guest_scorecard_links enable row level security;
revoke all on public.recruitment_guest_scorecard_links from public, anon, authenticated;
grant select,insert,delete on public.recruitment_guest_scorecard_links to service_role;

create view public.recruitment_open_guest_scorecards with (security_invoker = true) as
select l.token_hash, l.expires_at, c.id as scorecard_id, c.organization_id, c.panel_profile_id
from public.recruitment_guest_scorecard_links l
join public.recruitment_scorecards c on c.id=l.scorecard_id
join public.recruitment_interviews i on i.id=c.interview_id and i.organization_id=c.organization_id
join public.recruitment_interviewer_directory d on d.organization_id=i.organization_id and d.id=c.panel_profile_id and d.guest
join public.candidates p on p.id=i.candidate_id and p.organization_id=i.organization_id
where l.expires_at>now() and c.submitted_at is null and c.panel_user_id is null
  and c.panel_profile_id=any(i.interviewer_ids) and i.status in ('scheduled','done')
  and p.removed_at is null and p.do_not_contact_at is null;
revoke all on public.recruitment_open_guest_scorecards from public, anon, authenticated;
grant select on public.recruitment_open_guest_scorecards to service_role;

create function public.recruitment_submit_guest_scorecard(p_hash text,p_card uuid,p_values jsonb) returns uuid
language sql set search_path=public,pg_temp as $$
  update recruitment_scorecards c set ratings=p_values->'ratings', overall=(p_values->>'overall')::integer,
    comments=nullif(p_values->>'comments',''), recommendation=p_values->>'recommendation', submitted_at=now()
  from recruitment_open_guest_scorecards g where g.token_hash=p_hash and g.scorecard_id=p_card
    and c.id=g.scorecard_id and c.panel_profile_id=g.panel_profile_id and c.submitted_at is null returning c.id
$$;
revoke all on function public.recruitment_submit_guest_scorecard(text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.recruitment_submit_guest_scorecard(text,uuid,jsonb) to service_role;

-- After HR links an account, future invites and pending feedback use the assigned login.
create function public.recruitment_link_guest_reviewer() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare booking recruitment_interviews%rowtype;
begin
  for booking in select i.* from recruitment_interviews i
    where new.id=any(i.interviewer_ids) and i.status in ('scheduled','done')
      and exists (select 1 from hr_directory_profiles d where d.id=new.id and d.directory_org_id=i.organization_id)
      and exists (select 1 from recruitment_scorecards c where c.interview_id=i.id and c.panel_profile_id=new.id and c.submitted_at is null)
    order by i.id for update
  loop
    if new.user_id=any(booking.interviewer_ids) then
      delete from recruitment_scorecards where interview_id=booking.id and panel_profile_id=new.id and submitted_at is null;
      update recruitment_interviews set interviewer_ids=array_remove(interviewer_ids,new.id) where id=booking.id;
    else
      update recruitment_scorecards set panel_profile_id=null,panel_user_id=new.user_id
        where interview_id=booking.id and panel_profile_id=new.id and submitted_at is null;
      update recruitment_interviews set interviewer_ids=array_replace(interviewer_ids,new.id,new.user_id) where id=booking.id;
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.recruitment_link_guest_reviewer() from public, anon, authenticated;
create trigger recruitment_link_guest_reviewer after update of user_id on public.employee_profiles
  for each row when (old.user_id is null and new.user_id is not null) execute function public.recruitment_link_guest_reviewer();

create or replace function public.recruitment_add_interviewer(
  p_org uuid, p_interview uuid, p_at timestamptz, p_interviewer uuid, p_name text, p_actor uuid, p_actor_name text
) returns uuid language plpgsql set search_path = public as $$
declare
  interview recruitment_interviews%rowtype;
  meeting_id uuid;
  card_id uuid;
  reviewer recruitment_interviewer_directory%rowtype;
begin
  select * into interview from recruitment_interviews
    where organization_id = p_org and id = p_interview for update;
  if not found or interview.status <> 'scheduled' or interview.at is distinct from p_at then
    raise exception using errcode = 'PT409', message = 'The interview changed. Refresh and try again.';
  end if;
  if p_interviewer = any(interview.interviewer_ids) then
    raise exception using errcode = 'PT409', message = 'This interviewer is already assigned.';
  end if;
  if cardinality(interview.interviewer_ids) >= 10 then
    raise exception using errcode = 'PT409', message = 'An interview can have up to 10 interviewers.';
  end if;
  select * into reviewer from recruitment_interviewer_directory where organization_id=p_org and id=p_interviewer and available;
  if not found then
    raise exception using errcode = 'PT409', message = 'Choose an active interviewer in this organization.';
  end if;

  if interview.mode = 'online' then
    select (a.meta->>'meetingId')::uuid into meeting_id from candidate_actions a
      where a.organization_id = p_org and a.candidate_id = interview.candidate_id
        and a.meta @> jsonb_build_object('kind', 'interview', 'interviewId', p_interview)
        and a.meta->>'joinPath' = interview.join_path
      order by a.created_at desc limit 1;
    -- The meeting service may be updating the attendees under its lease.
    update meeting_notes set
      extra_names = case when reviewer.guest and not (reviewer.name = any(extra_names)) then array_append(extra_names, reviewer.name) else extra_names end,
      attendee_ids = case when reviewer.guest or p_interviewer = any(attendee_ids) then attendee_ids else array_append(attendee_ids, p_interviewer) end,
      updated_at = now()
      where id = meeting_id and workspace = 'hr' and kind = 'online' and purpose = 'interview'
        and status in ('scheduled', 'live') and (lease_until is null or lease_until < now());
    if not found then
      raise exception using errcode = 'PT409', message = 'The video call is unavailable or busy. Refresh and try again.';
    end if;
  end if;

  update recruitment_interviews set interviewer_ids = array_append(interview.interviewer_ids, p_interviewer),
    updated_by = p_actor, updated_at = now() where id = interview.id;

  insert into recruitment_scorecards (organization_id, interview_id, panel_user_id, panel_profile_id, panel_name)
    values (p_org, p_interview, reviewer.user_id, case when reviewer.guest then reviewer.id end, reviewer.name) returning id into card_id;

  insert into candidate_actions (organization_id, candidate_id, application_id, position_id, action, to_value, meta, created_by, created_by_name)
    values (p_org, interview.candidate_id, interview.application_id, interview.position_id, 'remark', 'Interviewer added: ' || p_name,
      jsonb_build_object('kind', 'interview_interviewer_added', 'interviewId', p_interview, 'interviewerId', p_interviewer), p_actor, p_actor_name);
  return card_id;
end;
$$;

notify pgrst, 'reload schema';
commit;
