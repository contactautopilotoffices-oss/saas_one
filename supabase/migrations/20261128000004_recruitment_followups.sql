begin;

create table public.recruitment_followup_notices (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  notice_key text not null,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (organization_id, notice_key, recipient_id)
);

alter table public.recruitment_followup_notices enable row level security;
revoke all on public.recruitment_followup_notices from anon, authenticated;
grant select, insert, update, delete on public.recruitment_followup_notices to service_role;

-- Candidate identity and interview summaries remain available only to the recruitment worker.
create view public.recruitment_followup_candidates with (security_invoker = true) as
select m.organization_id, m.id, m.position_id, m.stage, m.stage_changed_at,
  c.full_name, c.current_designation, c.current_organization, c.location, a.relevant_exp_months,
  coalesce(a.created_at, m.added_at) as received_at,
  exists (
    select 1 from public.recruitment_screenings s
    where s.organization_id = m.organization_id and s.position_id = m.position_id
      and s.candidate_id = m.candidate_id and s.status = 'answered'
  ) as screening_answered,
  interviews.booked,
  interviews.completed_at,
  interviews.scorecards,
  exists (
    select 1 from public.recruitment_offers o
    where o.organization_id = m.organization_id and o.position_id = m.position_id
      and o.candidate_id = m.candidate_id
  ) as has_offer
from public.candidate_position_members m
join public.candidates c on c.id = m.candidate_id and c.organization_id = m.organization_id
left join public.candidate_applications a on a.id = m.application_id and a.organization_id = m.organization_id
left join lateral (
  select count(*) > 0 as booked,
    case when bool_and(i.status = 'done' and cards.ready)
      then max(greatest(i.status_at, cards.submitted_at, i.at)) end as completed_at,
    jsonb_agg(jsonb_build_object('round', i.round, 'average', cards.average, 'count', cards.card_count) order by i.at)
      as scorecards
  from public.recruitment_interviews i
  cross join lateral (
    select count(*) > 0 and bool_and(s.submitted_at is not null)
        and i.interviewer_ids <@ coalesce(array_agg(s.panel_user_id) filter (where s.submitted_at is not null), '{}') as ready,
      count(*) as card_count,
      max(s.submitted_at) as submitted_at,
      round(avg(s.overall), 1) as average
    from public.recruitment_scorecards s
    where s.organization_id = i.organization_id and s.interview_id = i.id
  ) cards
  where m.stage in ('shortlisted', 'l1_pending', 'final_select')
    and i.organization_id = m.organization_id and i.position_id = m.position_id and i.candidate_id = m.candidate_id
    and i.status in ('scheduled', 'done')
) interviews on true
where m.deleted_at is null and c.blacklisted_at is null and c.removed_at is null
  and (a.id is null or a.deleted_at is null);

revoke all on public.recruitment_followup_candidates from anon, authenticated;
grant select on public.recruitment_followup_candidates to service_role;

commit;
