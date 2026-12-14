begin;

-- A panel can include employees with logins and directory-only guest interviewers.
create function public.recruitment_check_round_scorecards(p_org uuid, p_position uuid, p_candidate uuid, required_count integer, final_step boolean)
returns void language plpgsql security definer set search_path=public as $$
declare
  plan text[];
  finished text[] := '{}';
  interview record;
  planned text;
begin
  select interview_rounds into strict plan from candidate_positions where organization_id=p_org and id=p_position;
  for interview in select id,status,round,interviewer_ids from recruitment_interviews
    where organization_id=p_org and position_id=p_position and candidate_id=p_candidate and status in ('scheduled','done')
  loop
    if interview.status='scheduled' then
      if final_step then raise exception using errcode='P4201', message='Finish the scheduled interviews and collect their scorecards before continuing.'; end if;
      continue;
    end if;
    if not exists (select 1 from recruitment_scorecards where interview_id=interview.id and submitted_at is not null)
      or exists (select 1 from recruitment_scorecards where interview_id=interview.id and submitted_at is null)
      or exists (select 1 from unnest(interview.interviewer_ids) panel(id) where not exists
        (select 1 from recruitment_scorecards c where c.interview_id=interview.id and c.submitted_at is not null
          and panel.id=coalesce(c.panel_user_id,c.panel_profile_id))) then
      raise exception using errcode='P4201', message=format('Waiting for %s to submit a scorecard for %s.',coalesce((select string_agg(panel_name, ', ' order by panel_name) from recruitment_scorecards where interview_id=interview.id and submitted_at is null),'the interview panel'),coalesce(nullif(interview.round,''),'the completed interview'));
    end if;
    finished := array_append(finished,coalesce(nullif(lower(trim(interview.round)),''),interview.id::text));
  end loop;
  foreach planned in array plan[1:case when final_step then cardinality(plan) else required_count end] loop
    if not (lower(trim(planned))=any(finished)) then
      raise exception using errcode='P4201', message=format('Complete %s and collect its scorecards before continuing.',planned);
    end if;
  end loop;
  if (select count(distinct r) from unnest(finished) r) < (case when final_step then 1 when cardinality(plan)>0 then least(required_count,cardinality(plan)) else required_count end) then
    raise exception using errcode='P4201', message='Complete the preceding interview rounds and collect their scorecards before continuing.';
  end if;
end;
$$;

create or replace function public.recruitment_require_interviews(p_org uuid, p_position uuid, p_candidate uuid)
returns void language sql security definer set search_path=public as $$
  select recruitment_check_round_scorecards(p_org,p_position,p_candidate,1,true);
$$;
revoke all on function public.recruitment_check_round_scorecards(uuid,uuid,uuid,integer,boolean) from public,anon,authenticated;
grant execute on function public.recruitment_check_round_scorecards(uuid,uuid,uuid,integer,boolean) to service_role;

create function public.recruitment_check_approved_pay(p_org uuid,p_member uuid,p_lines jsonb default null)
returns void language plpgsql set search_path=public as $$
declare details jsonb; lines jsonb; cfg jsonb; earnings jsonb; deductions jsonb; benefits jsonb; gross numeric; net numeric; annual numeric;
begin
  select a.details,coalesce(p_lines,a.details->'_salaryDraft'->'lines',a.breakup) into details,lines from recruitment_candidate_approvals a
    where a.organization_id=p_org and a.member_id=p_member order by a.created_at desc,a.id desc limit 1;
  if lines is null or coalesce(nullif(details->>'proposedCtc','')::numeric,0)<=0 then raise exception using errcode='P4201',message='Save the salary calculation and approved CTC first.'; end if;
  if lines->>'CTC calculator snapshot'='1' then
    earnings:='["Basic pay","Variable dearness allowance","House rent allowance","Leave travel allowance","Statutory bonus","Personal allowance"]';
    deductions:='["Employee PF","Employee ESI","Professional tax (monthly average)","Employee welfare fund (monthly average)","TDS (estimated)","Other deductions","Professional tax"]';
    benefits:='["Employer PF","Employer ESI","PF administration and EDLI","Medical insurance","Employer welfare fund","Gratuity","Other benefits","Annual CTC rounding adjustment","Performance bonus","Joining bonus (one-time)"]';
  else
    select recruitment_config#>'{outreach,offer}' into cfg from organization_settings where organization_id=p_org;
    earnings:=coalesce(cfg->'earnings','["Basic","HRA","Special allowance","Conveyance","Other allowances"]');
    deductions:=coalesce(cfg->'deductions','["Employee PF","Professional tax","TDS (estimated)"]');
    benefits:=coalesce(cfg->'benefits','["Employer PF","Gratuity","Medical insurance","Performance bonus"]');
  end if;
  select coalesce(sum(value::numeric) filter(where earnings ? key),0),
    coalesce(sum(value::numeric) filter(where deductions ? key),0),coalesce(sum(value::numeric) filter(where benefits ? key),0)
    into gross,net,annual from jsonb_each_text(lines);
  net:=round(gross-net,2); annual:=round(gross*12+annual,2);
  if annual<>round((details->>'proposedCtc')::numeric,2) or gross<>round(nullif(details->>'joiningGrossMonthly','')::numeric,2)
    or net<>round(nullif(details->>'proposedSalary','')::numeric,2) then
    raise exception using errcode='P4201',message='The calculated annual CTC, monthly gross and take-home must match their approved amounts.';
  end if;
end; $$;
revoke all on function public.recruitment_check_approved_pay(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_check_approved_pay(uuid,uuid,jsonb) to service_role;

create function public.recruitment_guard_stage_scorecards() returns trigger language plpgsql set search_path=public as $$
declare
  progression text[] := array['sourced','screening_pending','l1_pending','l1_select','l2_pending','l3_pending','director_pending','final_select','pending_approval','approval_granted','salary_pending','salary_completed','offer','joined'];
  previous_order integer;
  next_order integer;
  next_kind text;
  previous_kind text;
  final_step boolean := new.stage in ('final_select','pending_approval','approval_granted','salary_pending','salary_completed','offer','joined');
begin
  select sort_order,kind into next_order,next_kind from recruitment_stages where organization_id=new.organization_id and key=new.stage and deleted_at is null;
  select sort_order,kind into previous_order,previous_kind from recruitment_stages where organization_id=new.organization_id and key=old.stage and deleted_at is null;
  if next_kind in ('out','rejected') or (next_kind is null and array_position(progression,new.stage) is null)
    or (previous_kind in ('progress','selected') and previous_order>=next_order and not final_step)
    or (next_order is null and array_position(progression,old.stage)>=array_position(progression,new.stage) and not final_step) then return new; end if;
  if new.stage='salary_completed' then perform recruitment_check_approved_pay(new.organization_id,new.id); end if;
  perform recruitment_check_round_scorecards(new.organization_id,new.position_id,new.candidate_id,
    case new.stage when 'l1_select' then 1 when 'l2_pending' then 1 when 'l3_pending' then 2 when 'director_pending' then 3 else 0 end, final_step);
  return new;
end;
$$;
create trigger recruitment_guard_stage_scorecards before update of stage on public.candidate_position_members
  for each row when (new.stage is distinct from old.stage) execute function public.recruitment_guard_stage_scorecards();

-- A candidate already at Salary Discussion Completed must also pass the gate before any delivery.
create function public.recruitment_guard_loi_scorecards() returns trigger language plpgsql set search_path=public as $$
begin
  perform recruitment_check_approved_pay(new.organization_id,(select member_id from recruitment_candidate_approvals where organization_id=new.organization_id and id=new.candidate_approval_id),new.breakup);
  perform recruitment_require_interviews(new.organization_id,new.position_id,new.candidate_id);
  return new;
end;
$$;
create trigger recruitment_guard_loi_scorecards before update on public.recruitment_offers for each row when (
  new.letter_release_started_at is not null and new.letter_release_started_at is distinct from old.letter_release_started_at
) execute function public.recruitment_guard_loi_scorecards();
create index if not exists recruitment_scorecards_by_reviewer on public.recruitment_scorecards(organization_id,panel_user_id,interview_id);

create function public.recruitment_hiring_interviews(p_org uuid,p_user uuid,p_hr boolean,p_card uuid default null)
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
  left join people reviewer on reviewer.user_id=card.panel_user_id or reviewer.id=card.panel_profile_id
  where card.organization_id=p_org and (p_card is null or p_card=card.id)
    and coalesce(card.panel_user_id,card.panel_profile_id)=any(i.interviewer_ids)
    and (card.panel_user_id=p_user or (card.submitted_at is not null
      and not exists(select 1 from recruitment_scorecards mine where mine.interview_id=i.id and mine.panel_user_id=p_user and mine.submitted_at is null)
      and (p_hr or exists(select 1 from people me where me.user_id=p_user and me.login_active and (me.director or me.id=reviewer.manager_id))
        or exists(select 1 from config where p_user::text in (settings->'director'->>'userId',settings->'director'->>'backupUserId'))
        or exists(select 1 from config, lateral jsonb_array_elements(coalesce(settings->'departmentHeads','[]'::jsonb)) h
          where h->>'userId'=p_user::text and lower(trim(h->>'department'))=lower(trim(reviewer.department))))))
  order by (card.panel_user_id=p_user and card.submitted_at is null and i.status='done') desc nulls last,i.at desc,card.id;
$$;
revoke all on function public.recruitment_hiring_interviews(uuid,uuid,boolean,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_hiring_interviews(uuid,uuid,boolean,uuid) to service_role;
create function public.recruitment_has_hiring_feedback(p_org uuid,p_user uuid)
returns boolean language sql stable set search_path=public as $$
select exists(select 1 from recruitment_hiring_interviews(p_org,p_user,false));
$$;
revoke all on function public.recruitment_has_hiring_feedback(uuid,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_has_hiring_feedback(uuid,uuid) to service_role;

create function public.recruitment_locked_interview_analysis(p_org uuid,p_user uuid,p_candidate uuid)
returns table(meeting_id uuid,call_id uuid) language sql stable set search_path=public as $$
  select distinct ca.meeting_id,ca.id from recruitment_scorecards card
  join recruitment_interviews i on i.id=card.interview_id and i.organization_id=p_org
  join candidate_actions a on a.organization_id=p_org and a.candidate_id=i.candidate_id and a.meta @> jsonb_build_object('kind','interview','interviewId',i.id)
  left join candidate_actions rec on rec.organization_id=p_org and rec.candidate_id=i.candidate_id and rec.meta @> jsonb_build_object('kind','interview_recording','entryId',a.id)
  join call_analyses ca on ca.organization_id=p_org and ca.candidate_id=i.candidate_id and ca.meeting_id::text=coalesce(a.meta->>'meetingId',rec.meta->>'meetingId')
  where card.organization_id=p_org and i.candidate_id=p_candidate and card.submitted_at is null and
    (card.panel_user_id=p_user or not exists(select 1 from recruitment_scorecards feedback
      where feedback.interview_id=i.id and feedback.submitted_at is not null));
$$;
revoke all on function public.recruitment_locked_interview_analysis(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_locked_interview_analysis(uuid,uuid,uuid) to service_role;
notify pgrst,'reload schema';
commit;
