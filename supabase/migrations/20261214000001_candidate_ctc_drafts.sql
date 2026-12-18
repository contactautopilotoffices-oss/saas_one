begin;

create table public.candidate_ctc_drafts (
  candidate_id uuid primary key references public.candidates(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  version integer not null check (version > 0),
  draft jsonb not null check (jsonb_typeof(draft) = 'object')
);
alter table public.candidate_ctc_drafts enable row level security;
revoke all on public.candidate_ctc_drafts from public, anon, authenticated;
grant select, insert, update, delete on public.candidate_ctc_drafts to service_role;

create function public.save_candidate_ctc_draft(p_org uuid, p_candidate uuid, p_version integer, p_draft jsonb)
returns integer language plpgsql set search_path = public, pg_temp as $$
declare saved integer;
begin
  perform 1 from candidates where organization_id = p_org and id = p_candidate and removed_at is null for share;
  if not found then raise exception using errcode = 'P4040', message = 'Candidate unavailable'; end if;
  if p_version = 0 then
    insert into candidate_ctc_drafts values (p_candidate, p_org, 1, p_draft)
    on conflict do nothing returning version into saved;
  else
    update candidate_ctc_drafts set draft = p_draft, version = version + 1
    where candidate_id = p_candidate and organization_id = p_org and version = p_version returning version into saved;
  end if;
  if saved is null then raise exception using errcode = 'P4090', message = 'Draft has changed'; end if;
  return saved;
end;
$$;
revoke all on function public.save_candidate_ctc_draft(uuid, uuid, integer, jsonb) from public, anon, authenticated;
grant execute on function public.save_candidate_ctc_draft(uuid, uuid, integer, jsonb) to service_role;

create function public.erase_candidate_ctc_draft() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  delete from candidate_ctc_drafts where candidate_id = new.id;
  return new;
end;
$$;
create trigger erase_candidate_ctc_draft after update of removed_at on public.candidates
for each row when (old.removed_at is null and new.removed_at is not null) execute function public.erase_candidate_ctc_draft();

commit;
