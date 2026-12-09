-- Owner 2026-12-09: a scorecard is mandatory only when HR sent the scorecard request (by email or WhatsApp, from
-- Mark Done or a Resend button). The link inside the interview invite does not count, and a copied link does not count.
-- An interview that is still Scheduled no longer blocks moving the candidate ahead; neither does a conducted interview
-- whose scorecards were never sent.
-- Run after 20261208000008_recruitment_salary_before_approval.sql. Safe to run twice.
begin;

do $$
begin
  if to_regprocedure('public.recruitment_loi_accepted(uuid)') is null then
    raise exception 'Apply 20261208000008_recruitment_salary_before_approval.sql first.';
  end if;
end;
$$;

-- When HR last sent this scorecard request (null = never sent; the invite link alone leaves it null).
alter table public.recruitment_scorecards add column if not exists requested_at timestamptz;

-- Until now marking an interview Done always sent its scorecards, so cards of Done interviews were sent.
update public.recruitment_scorecards c set requested_at = coalesce(i.status_at, i.updated_at, now())
  from public.recruitment_interviews i
  where i.id = c.interview_id and i.status = 'done' and c.requested_at is null;

-- From 20261208000008. New: only scorecards whose request was sent are checked; Scheduled interviews never block.
create or replace function public.recruitment_check_interview_plan(p_org uuid, p_position uuid, p_candidate uuid,
  plan text[], minimum_finished integer, final_step boolean, only_planned boolean)
returns void language plpgsql security definer set search_path=public as $$
declare
  interview record;
  waiting text;
begin
  if exists (select 1 from candidate_position_members where organization_id=p_org and position_id=p_position
    and candidate_id=p_candidate and deleted_at is null and interview_gate_waived_at is not null) then return; end if;
  for interview in select id,round,interviewer_ids from recruitment_interviews
    where organization_id=p_org and position_id=p_position and candidate_id=p_candidate and status in ('scheduled','done')
      and (not only_planned or recruitment_round_key(round)=any(plan))
    order by at,id
  loop
    select string_agg(coalesce(nullif(btrim(c.panel_name),''),'an interviewer'), ', ' order by c.panel_name) into waiting
      from recruitment_scorecards c
      where c.organization_id=p_org and c.interview_id=interview.id and c.requested_at is not null and c.submitted_at is null
        and coalesce(c.panel_user_id,c.panel_profile_id)=any(interview.interviewer_ids);
    if waiting is not null then
      raise exception using errcode='P4201', message=format('Waiting for %s to submit a scorecard for %s.',
        waiting, coalesce(nullif(interview.round,''),'the interview'));
    end if;
  end loop;
end;
$$;
revoke all on function public.recruitment_check_interview_plan(uuid,uuid,uuid,text[],integer,boolean,boolean) from public,anon,authenticated;
grant execute on function public.recruitment_check_interview_plan(uuid,uuid,uuid,text[],integer,boolean,boolean) to service_role;

commit;
