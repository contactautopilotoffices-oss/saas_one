begin;

create table public.recruitment_match_jobs (
  requisition_id uuid primary key references public.recruitment_requisitions(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  position_id uuid references public.candidate_positions(id) on delete cascade,
  status text not null default 'queued' check(status in ('queued','ranking','ready','sent','closed')),
  lease uuid, next_run timestamptz not null default now(), last_error text,
  campaign_id uuid references public.recruitment_outreach_campaigns(id) on delete set null
);
create index recruitment_match_work on public.recruitment_match_jobs(next_run) where status in ('queued','ranking');
create table public.recruitment_match_candidates (
  requisition_id uuid not null references public.recruitment_match_jobs on delete cascade,
  candidate_id uuid not null references public.candidates on delete cascade,
  application_id uuid not null references public.candidate_applications on delete cascade,
  reviewed boolean not null default false, score integer check(score between 0 and 100),
  primary key(requisition_id,candidate_id)
);
create index recruitment_pending_matches on public.recruitment_match_candidates(requisition_id,candidate_id) where not reviewed;
alter table public.recruitment_match_jobs enable row level security;
alter table public.recruitment_match_candidates enable row level security;

grant select,insert,update,delete on public.recruitment_match_jobs,public.recruitment_match_candidates to service_role;

create function public.recruitment_enqueue_matches() returns trigger language plpgsql set search_path=public as $$
begin
  if new.status='approved' and new.deleted_at is null then
    insert into recruitment_match_jobs(requisition_id,organization_id,position_id,next_run)
      values(new.id,new.organization_id,new.position_id,case when new.position_id is null then now()+interval '3 minutes' else now() end)
      on conflict(requisition_id) do update set position_id=excluded.position_id,next_run=now(),lease=null
        where recruitment_match_jobs.position_id is null and excluded.position_id is not null;

  end if;
  return new;
end; $$;
create trigger recruitment_enqueue_matches after insert or update of status,position_id on public.recruitment_requisitions for each row execute function public.recruitment_enqueue_matches();

create function public.recruitment_claim_matches(p_lease uuid,p_request uuid default null)
returns setof public.recruitment_match_jobs language plpgsql set search_path=public as $$
declare job recruitment_match_jobs%rowtype;
begin
  select * into job from recruitment_match_jobs where status in ('queued','ranking') and next_run<=now()
    and (p_request is null or requisition_id=p_request) order by next_run,requisition_id limit 1 for update skip locked;
  if not found then return; end if;
  if job.position_id is null and exists(select 1 from recruitment_requisitions where id=job.requisition_id and status='approved' and deleted_at is null) then
    return query update recruitment_match_jobs set lease=p_lease,next_run=now()+interval '3 minutes'
      where requisition_id=job.requisition_id returning *;
    return;
  end if;
  if not exists(select 1 from candidate_positions where id=job.position_id and organization_id=job.organization_id and status='open' and deleted_at is null) then
    update recruitment_match_jobs set status='closed' where requisition_id=job.requisition_id;
    return;
  end if;
  if job.status='queued' then
    insert into recruitment_match_candidates(requisition_id,candidate_id,application_id)
      select distinct on (r.candidate_id) job.requisition_id,r.candidate_id,r.id from candidate_records r
      join candidates c on c.id=r.candidate_id and c.organization_id=job.organization_id
      where r.organization_id=job.organization_id and r.sheet_live and r.deleted_at is null
        and c.removed_at is null and c.blacklisted_at is null and c.do_not_contact_at is null and c.merged_into is null
      order by r.candidate_id,r.updated_at desc,r.id;
  end if;
  return query update recruitment_match_jobs set status='ranking',lease=p_lease,next_run=now()+interval '3 minutes'
    where requisition_id=job.requisition_id returning *;
end; $$;

create function public.recruitment_finish_match_batch(p_request uuid,p_lease uuid,p_results jsonb,p_error text)
returns void language plpgsql set search_path=public as $$
begin
  perform 1 from recruitment_match_jobs where requisition_id=p_request and lease=p_lease for update;
  if not found then return; end if;
  update recruitment_match_candidates m set reviewed=true,score=r.score from jsonb_to_recordset(p_results) r(id uuid,score integer)
    where m.requisition_id=p_request and m.candidate_id=r.id;
  update recruitment_match_jobs set lease=null,last_error=p_error,
    next_run=now()+case when p_error is null then interval '0 seconds' else interval '2 minutes' end,
    status=case when exists(select 1 from recruitment_match_candidates where requisition_id=p_request and not reviewed) then 'ranking' else 'ready' end
    where requisition_id=p_request;
end; $$;

create function public.recruitment_send_matches(p_org uuid,p_request uuid,p_user uuid,p_name text,p_template jsonb)
returns uuid language plpgsql set search_path=public as $$
declare job recruitment_match_jobs%rowtype; campaign uuid; recipients integer;
begin
  select * into strict job from recruitment_match_jobs where organization_id=p_org and requisition_id=p_request for update;
  if job.campaign_id is not null then return job.campaign_id; end if;
  if job.status<>'ready' or not exists(select 1 from recruitment_requisitions r join candidate_positions p on p.id=r.position_id
    where r.id=p_request and r.organization_id=p_org and r.status='approved' and r.deleted_at is null and p.status='open' and p.deleted_at is null) then
    raise exception using errcode='P4201',message='Matching must finish for an open, approved position first.';
  end if;
  insert into recruitment_outreach_campaigns(organization_id,source,channels,position_id,requisition_id,whatsapp_template,created_by,created_by_name)
    values(p_org,'manual',array['whatsapp'],job.position_id,p_request,p_template,p_user,p_name) returning id into campaign;
  insert into recruitment_outreach_sends(organization_id,campaign_id,candidate_id,application_id,channel)
    select p_org,campaign,m.candidate_id,m.application_id,'whatsapp' from recruitment_match_candidates m
    join candidates c on c.id=m.candidate_id and c.organization_id=p_org
    where m.requisition_id=p_request and m.score>=80 and c.blacklisted_at is null and c.removed_at is null and c.do_not_contact_at is null and c.merged_into is null;
  get diagnostics recipients=row_count;
  if recipients=0 then raise exception using errcode='P4201',message='There are no eligible matches to send to.'; end if;
  update recruitment_outreach_campaigns set total=recipients where id=campaign;
  update recruitment_match_jobs set status='sent',campaign_id=campaign where requisition_id=p_request;
  return campaign;
end; $$;
revoke all on function public.recruitment_claim_matches(uuid,uuid), public.recruitment_finish_match_batch(uuid,uuid,jsonb,text), public.recruitment_send_matches(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_claim_matches(uuid,uuid), public.recruitment_finish_match_batch(uuid,uuid,jsonb,text), public.recruitment_send_matches(uuid,uuid,uuid,text,jsonb) to service_role;

-- Keep the installed hybrid search definition, including consent and identity filters.
do $$ declare f record; definition text; begin
 for f in select oid from pg_proc where pronamespace='public'::regnamespace and proname='hybrid_search_candidates' loop
   definition:=pg_get_functiondef(f.oid);
   execute replace(replace(definition,'a.notice_period_days <=','coalesce(a.notice_period_days,0) <='),'pool.notice_period_days <=','coalesce(pool.notice_period_days,0) <=');
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
