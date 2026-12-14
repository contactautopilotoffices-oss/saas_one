-- Owner 2026-12-08: moving candidates over from the old HR records. Some interview rounds were already held before the
-- platform, so the interview and scorecard gates would make HR start every candidate from the beginning. Tech can turn
-- on "freeStageMoves" in HR Configs (organization_settings.recruitment_config). While it is on, an HR user's move that
-- the interview/scorecard gate would refuse goes through, and the candidate is marked (interview_gate_waived_at) so the
-- later interview checks (approval, LOI) do not ask again for rounds held outside the platform. The marker stays after
-- the switch is turned off. Approvals, the salary check and the LOI rules are unchanged.
begin;

alter table public.candidate_position_members add column if not exists interview_gate_waived_at timestamptz;

create or replace function public.recruitment_free_stage_moves(p_org uuid, p_actor uuid) returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select p_actor is not null
    and coalesce((select s.recruitment_config->'freeStageMoves'='true'::jsonb from organization_settings s where s.organization_id=p_org),false)
    and exists(select from recruitment_internal_roles(p_org,p_actor) r where r.role in ('hr','hr_executive','hr_head','hr_manager','hr_ops'))
$$;
revoke all on function public.recruitment_free_stage_moves(uuid,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_free_stage_moves(uuid,uuid) to service_role;

-- From 20261207000005; only the first statement is new.
create or replace function public.recruitment_check_interview_plan(p_org uuid, p_position uuid, p_candidate uuid,
  plan text[], minimum_finished integer, final_step boolean, only_planned boolean)
returns void language plpgsql security definer set search_path=public as $$
declare
  interview record;
  finished text[] := '{}';
  planned text;
begin
  if exists (select 1 from candidate_position_members where organization_id=p_org and position_id=p_position
    and candidate_id=p_candidate and deleted_at is null and interview_gate_waived_at is not null) then return; end if;
  for interview in select id,status,round,interviewer_ids from recruitment_interviews
    where organization_id=p_org and position_id=p_position and candidate_id=p_candidate and status in ('scheduled','done')
      and (not only_planned or recruitment_round_key(round)=any(plan))
    order by at,id
  loop
    if interview.status='scheduled' then
      if only_planned or final_step then
        raise exception using errcode='P4201', message=format('Mark the %s interview Done and collect its scorecards before continuing.',interview.round);
      end if;
      continue;
    end if;
    if not exists (select 1 from recruitment_scorecards where organization_id=p_org and interview_id=interview.id and submitted_at is not null)
      or exists (select 1 from recruitment_scorecards where organization_id=p_org and interview_id=interview.id and submitted_at is null)
      or exists (select 1 from unnest(interview.interviewer_ids) panel(id) where not exists
        (select 1 from recruitment_scorecards c where c.organization_id=p_org and c.interview_id=interview.id and c.submitted_at is not null
          and panel.id=coalesce(c.panel_user_id,c.panel_profile_id))) then
      raise exception using errcode='P4201', message=format('Waiting for %s to submit a scorecard for %s.',
        coalesce((select string_agg(panel_name, ', ' order by panel_name) from recruitment_scorecards where organization_id=p_org and interview_id=interview.id and submitted_at is null),'the interview panel'),
        coalesce(nullif(interview.round,''),'the completed interview'));
    end if;
    finished := array_append(finished,coalesce(nullif(recruitment_round_key(interview.round),''),interview.id::text));
  end loop;
  foreach planned in array plan loop
    if not (recruitment_round_key(planned)=any(finished)) then
      raise exception using errcode='P4201', message=format('Complete the %s interview and collect its scorecards before continuing.',
        case when only_planned then upper(left(planned,1)) || substr(planned,2) else planned end);
    end if;
  end loop;
  if (select count(distinct r) from unnest(finished) r) < minimum_finished then
    raise exception using errcode='P4201', message='Complete the preceding interview rounds and collect their scorecards before continuing.';
  end if;
end;
$$;

-- From 20261207000005; the body is unchanged inside the new block, whose handler lets an HR user's move through.
create or replace function public.recruitment_guard_stage_scorecards() returns trigger language plpgsql set search_path=public as $$
declare
  previous_stage recruitment_stages%rowtype;
  next_stage recruitment_stages%rowtype;
  previous_round integer;
  next_round integer;
  rounds text[] := array['l1','l2','l3','director','final'];
  required_count integer;
  final_step boolean := new.stage in ('pending_approval','approval_granted','salary_pending','salary_completed','offer','joined');
begin
  begin
  select * into next_stage from recruitment_stages where organization_id=new.organization_id and key=new.stage and deleted_at is null;
  if next_stage.kind in ('out','rejected') then return new; end if;
  next_round := recruitment_stage_round(new.stage,next_stage.column_name);
  previous_round := 0;
  if tg_op='UPDATE' then
    select * into previous_stage from recruitment_stages where organization_id=new.organization_id and key=old.stage and deleted_at is null;
    if coalesce(previous_stage.kind,'progress') not in ('out','rejected') then
      previous_round := coalesce(recruitment_stage_round(old.stage,previous_stage.column_name),0);
    end if;
  elsif next_round is null then
    return new;
  end if;
  if next_round is not null and previous_round < 6 then
    required_count := case when new.stage='l1_select' then 1 else next_round-1 end;
    if required_count>0 and (next_round>previous_round or new.stage='l1_select' and previous_round=1) then
      perform recruitment_check_interview_plan(new.organization_id,new.position_id,new.candidate_id,rounds[1:required_count],0,false,true);
    end if;
    -- Apply the position's additional final-selection requirements only when entering Approval.
    if next_round<6 then return new; end if;
    final_step := true;
  end if;
  if not final_step and (previous_round>next_round
    or next_stage.key is null or previous_stage.kind in ('progress','selected') and previous_stage.sort_order>=next_stage.sort_order) then return new; end if;
  if new.stage='salary_completed' then perform recruitment_check_approved_pay(new.organization_id,new.id); end if;
  perform recruitment_check_round_scorecards(new.organization_id,new.position_id,new.candidate_id,0,final_step);
  return new;
  exception when sqlstate 'P4201' then
    if not recruitment_free_stage_moves(new.organization_id,new.stage_changed_by) then raise; end if;
    -- The approved-pay check is not an interview gate: it still applies.
    if new.stage='salary_completed' then perform recruitment_check_approved_pay(new.organization_id,new.id); end if;
    new.interview_gate_waived_at := coalesce(new.interview_gate_waived_at,now());
    return new;
  end;
end;
$$;

notify pgrst,'reload schema';
commit;
