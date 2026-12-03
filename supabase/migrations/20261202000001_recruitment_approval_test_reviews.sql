begin;

create table public.recruitment_approval_test_reviews (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  member_id uuid not null references public.candidate_position_members(id) on delete cascade,
  reviewer_id uuid not null references auth.users(id) on delete cascade,
  reviewer_name text not null,
  details jsonb not null,
  review_hash text not null unique,
  review_expires_at timestamptz not null default now() + interval '7 days',
  created_at timestamptz not null default now(),
  state text not null default 'pending' check (state in ('pending', 'approved', 'rejected', 'changes')),
  reviewed_at timestamptz,
  review_reason text
);
create index recruitment_approval_test_reviews_member on public.recruitment_approval_test_reviews (organization_id, member_id, created_at desc);
alter table public.recruitment_approval_test_reviews enable row level security;
revoke all on public.recruitment_approval_test_reviews from anon, authenticated;
grant select, insert, update, delete on public.recruitment_approval_test_reviews to service_role;

create or replace function public.recruitment_scrub_candidate_approval() returns trigger language plpgsql set search_path=public as $$
begin
  delete from recruitment_candidate_approvals where organization_id=new.organization_id and member_id in (
    select id from candidate_position_members where organization_id=new.organization_id and candidate_id=new.id
  );
  delete from recruitment_approval_test_reviews where organization_id=new.organization_id and member_id in (
    select id from candidate_position_members where organization_id=new.organization_id and candidate_id=new.id
  );
  return new;
end;
$$;

notify pgrst,'reload schema';
commit;
