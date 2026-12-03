begin;
alter table public.candidate_positions add column if not exists interview_rounds text[] not null default '{}';
alter table public.candidate_positions drop constraint if exists candidate_positions_interview_rounds_check;
alter table public.candidate_positions add constraint candidate_positions_interview_rounds_check check (cardinality(interview_rounds) <= 12);

create or replace function public.recruitment_require_interviews(p_org uuid, p_position uuid, p_candidate uuid)
returns void language plpgsql security definer set search_path = public as $$
declare plan text[]; required_round text; interview record; completed boolean := false;
begin
  select interview_rounds into plan from candidate_positions where organization_id=p_org and id=p_position and deleted_at is null;
  if not found then raise exception using errcode='P4201', message='The position is unavailable.'; end if;
  foreach required_round in array plan loop
    if not exists (select 1 from recruitment_interviews where organization_id=p_org and position_id=p_position and candidate_id=p_candidate
      and lower(trim(round))=lower(trim(required_round)) and status='done') then
      raise exception using errcode='P4201', message='Complete every round in the role interview plan before final selection.';
    end if;
  end loop;
  for interview in select id,status,interviewer_ids from recruitment_interviews
    where organization_id=p_org and position_id=p_position and candidate_id=p_candidate and status in ('scheduled','done')
  loop
    if interview.status='scheduled' then raise exception using errcode='P4201', message='Finish the scheduled interviews before final selection or an offer.'; end if;
    completed := true;
    if not exists (select 1 from recruitment_scorecards where interview_id=interview.id and submitted_at is not null)
      or exists (select 1 from recruitment_scorecards where interview_id=interview.id and submitted_at is null)
      or exists (select 1 from unnest(interview.interviewer_ids) panel(user_id) where not exists
        (select 1 from recruitment_scorecards where interview_id=interview.id and panel_user_id=panel.user_id and submitted_at is not null)) then
      raise exception using errcode='P4201', message='Collect all panel scorecards for every completed interview before final selection or an offer.';
    end if;
  end loop;
  if not completed then raise exception using errcode='P4201', message='Complete an interview with panel feedback before final selection or an offer.'; end if;
end;
$$;
revoke execute on function public.recruitment_require_interviews(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_require_interviews(uuid,uuid,uuid) to service_role;

create or replace function public.require_offer_interviews() returns trigger
language plpgsql security definer set search_path=public as $$
declare decision record;
begin
  perform recruitment_require_interviews(new.organization_id,new.position_id,new.candidate_id);
  select a.meta,a.created_by into decision from candidate_actions a
    where a.organization_id=new.organization_id and a.position_id=new.position_id and a.candidate_id=new.candidate_id
      and a.meta->>'kind'='hiring_manager_review' and a.meta->>'reviewStage'='final_select' and a.meta->>'decision' in ('select','hold','reject')
      and exists (select 1 from candidate_position_members m where m.organization_id=new.organization_id and m.position_id=new.position_id
        and m.candidate_id=new.candidate_id and m.deleted_at is null and m.id::text=a.meta->>'memberId')
    order by a.created_at desc,a.id desc limit 1;
  if not found or decision.meta->>'decision' <> 'select' or not exists (
    select 1 from recruitment_requisitions r where r.organization_id=new.organization_id and r.position_id=new.position_id
      and r.status='approved' and r.deleted_at is null and r.raised_by=decision.created_by
  ) then raise exception using errcode='P4201', message='The hiring manager must record final selection before an offer can be proposed.'; end if;
  if (decision.meta->>'proposedCtc')::numeric is distinct from new.proposed_ctc then
    raise exception using errcode='P4201', message='Use the CTC proposed in the hiring manager final selection.';
  end if;
  return new;
end;
$$;
notify pgrst,'reload schema';
commit;
