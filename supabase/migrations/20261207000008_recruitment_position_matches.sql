begin;

-- Existing request jobs keep their key. Standalone jobs use the position ID.
alter table public.recruitment_match_candidates drop constraint recruitment_match_candidates_requisition_id_fkey;
alter table public.recruitment_match_jobs
  drop constraint recruitment_match_jobs_pkey,
  add unique (requisition_id),
  add column match_id uuid generated always as (coalesce(requisition_id,position_id)) stored primary key;
alter table public.recruitment_match_jobs alter column requisition_id drop not null;
-- Keep the candidate foreign-key column readable by workers running during rollout.
alter table public.recruitment_match_candidates add foreign key (requisition_id)
  references public.recruitment_match_jobs(match_id) on delete cascade;
comment on column public.recruitment_match_candidates.requisition_id is
  'Shortlist key referencing recruitment_match_jobs.match_id for a request or standalone position.';
alter table public.recruitment_outreach_campaigns add column match_id uuid
  references public.recruitment_match_jobs(match_id) on delete set null;
create index recruitment_campaigns_by_match on public.recruitment_outreach_campaigns(match_id) where match_id is not null;

create view public.recruitment_match_targets with (security_invoker=true) as
select organization_id,requisition_id as match_id,requisition_id,position_id,position_status
from public.recruitment_match_positions
union all
select p.organization_id,p.id,null::uuid,p.id,p.status from public.candidate_positions p
where p.requisition_id is null and p.deleted_at is null and not exists (
  select from public.recruitment_requisitions r where r.organization_id=p.organization_id and r.position_id=p.id
);
revoke all on public.recruitment_match_targets from public,anon,authenticated;
grant select on public.recruitment_match_targets to service_role;

drop function public.recruitment_claim_filtered_matches(uuid,uuid);
create function public.recruitment_claim_filtered_matches(p_lease uuid,p_request uuid default null,p_include_standalone boolean default false)
returns setof public.recruitment_match_jobs language plpgsql set search_path=public as $$
declare job recruitment_match_jobs%rowtype;
begin
  select * into job from recruitment_match_jobs where status in ('queued','ranking') and next_run<=now()
    and (p_include_standalone or requisition_id is not null)
    and (p_request is null or match_id=p_request) order by next_run,match_id limit 1 for update skip locked;
  if not found then return; end if;
  if not exists(select from recruitment_match_targets t where t.organization_id=job.organization_id
    and t.match_id=job.match_id and ((t.position_status='open' and t.position_id=job.position_id) or (job.requisition_id is not null and job.position_id is null))) then
    update recruitment_match_jobs set status='closed',lease=null where match_id=job.match_id;
    return;
  end if;
  return query update recruitment_match_jobs set lease=p_lease,next_run=now()+interval '3 minutes'
    where match_id=job.match_id returning *;
end; $$;

revoke all on function public.recruitment_claim_filtered_matches(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.recruitment_claim_filtered_matches(uuid,uuid,boolean) to service_role;

create or replace function public.recruitment_prepare_filtered_matches(p_org uuid,p_request uuid,p_lease uuid,
  p_filters jsonb,p_sort text,p_ascending boolean)
returns boolean language plpgsql set search_path=public as $$
begin
  update recruitment_match_jobs set status='ranking',last_error=null
    where organization_id=p_org and match_id=p_request and lease=p_lease and status='queued';
  if not found then return false; end if;
  insert into recruitment_match_candidates(requisition_id,candidate_id,application_id)
    select p_request,m.candidate_id,m.id from recruitment_candidate_matches(p_org,p_filters,p_sort,p_ascending) m
    join candidates c on c.id=m.candidate_id and c.organization_id=p_org
    where c.removed_at is null and c.blacklisted_at is null and c.do_not_contact_at is null and c.merged_into is null;
  return true;
end; $$;

create or replace function public.recruitment_finish_match_batch(p_request uuid,p_lease uuid,p_results jsonb,p_error text)
returns void language plpgsql set search_path=public as $$
begin
  perform 1 from recruitment_match_jobs where match_id=p_request and lease=p_lease for update;
  if not found then return; end if;
  update recruitment_match_candidates m set reviewed=true,score=r.score from jsonb_to_recordset(p_results) r(id uuid,score integer)
    where m.requisition_id=p_request and m.candidate_id=r.id;
  update recruitment_match_jobs set lease=null,last_error=p_error,
    next_run=now()+case when p_error is null then interval '0 seconds' else interval '2 minutes' end,
    status=case when exists(select 1 from recruitment_match_candidates where requisition_id=p_request and not reviewed) then 'ranking' else 'ready' end
    where match_id=p_request;
end; $$;

create or replace function public.recruitment_refresh_position_matches() returns trigger language plpgsql set search_path=public as $$
begin
  with changed as (
    update recruitment_match_jobs set status='queued',revision=gen_random_uuid(),lease=null,next_run=now(),last_error=null
    where position_id=new.id and organization_id=new.organization_id returning match_id
  )
  delete from recruitment_match_candidates m using changed where m.requisition_id=changed.match_id;
  return new;
end; $$;

create or replace function public.recruitment_restart_matches(p_org uuid,p_request uuid,p_revision uuid)
returns void language plpgsql set search_path=public as $$
declare job recruitment_match_jobs%rowtype; target recruitment_match_targets%rowtype;
begin
  select * into target from recruitment_match_targets where organization_id=p_org
    and match_id=p_request and position_status='open';
  if not found then raise exception using errcode='P4201',message='An open position is required.'; end if;
  insert into recruitment_match_jobs(organization_id,requisition_id,position_id) values(p_org,target.requisition_id,target.position_id)
    on conflict(match_id) do nothing;
  select * into strict job from recruitment_match_jobs where organization_id=p_org and match_id=p_request for update;
  if job.status in ('queued','ranking') then return; end if;
  if job.revision is distinct from p_revision then
    raise exception using errcode='P4201',message='The shortlist changed. Refresh and try again.';
  end if;
  delete from recruitment_match_candidates where requisition_id=p_request;
  update recruitment_match_jobs set position_id=target.position_id,status='queued',revision=gen_random_uuid(),
    lease=null,last_error=null,next_run=now() where match_id=p_request;
end; $$;

alter view public.recruitment_match_deliveries rename column requisition_id to match_id;
create or replace view public.recruitment_match_deliveries with (security_invoker=true) as
select j.organization_id,j.match_id,m.candidate_id,m.application_id,c.full_name,m.score,ch.channel,
  last_send.status,coalesce(last_send.error,last_send.skip_reason) as reason
from recruitment_match_candidates m join recruitment_match_jobs j on j.match_id=m.requisition_id
join candidates c on c.id=m.candidate_id and c.organization_id=j.organization_id
cross join (values ('whatsapp'),('email')) ch(channel)
left join lateral (
  select s.status,s.error,s.skip_reason from recruitment_outreach_sends s
  join recruitment_outreach_campaigns k on k.id=s.campaign_id and k.organization_id=s.organization_id
  where k.organization_id=j.organization_id and (k.match_id=j.match_id or k.requisition_id=j.requisition_id)
    and s.candidate_id=m.candidate_id and s.channel=ch.channel
  order by s.created_at desc,s.id desc limit 1
) last_send on true
where m.reviewed and m.score>80 and c.blacklisted_at is null and c.removed_at is null
  and c.do_not_contact_at is null and c.merged_into is null;

create or replace function public.recruitment_read_matches(p_org uuid,p_request uuid,p_page integer,p_channels text[])
returns jsonb language sql stable set search_path=public as $$
  with people as materialized (
    select candidate_id as id,application_id as "applicationId",full_name as name,score,
      jsonb_object_agg(channel,jsonb_build_object('status',status,'reason',reason)) as deliveries,
      max(status) filter(where channel='whatsapp') as status,max(reason) filter(where channel='whatsapp') as reason,
      bool_or(status is null) as unsent,coalesce(bool_or(status in ('sent','failed','skipped')),false) as resendable
    from recruitment_match_deliveries where organization_id=p_org and match_id=p_request and channel=any(p_channels)
    group by candidate_id,application_id,full_name,score
  ), page as (select * from people order by score desc,id limit 40 offset (p_page::bigint*40)),
  progress as (select count(*) as total,count(*) filter(where reviewed) as reviewed from recruitment_match_candidates
    where requisition_id=p_request)
  select jsonb_build_object('open',p.position_status is not distinct from 'open','positionId',p.position_id,
    'job',case when j.match_id is not null then jsonb_build_object('revision',j.revision,'status',j.status,'last_error',j.last_error) end,
    'due',coalesce(j.status in ('queued','ranking') and j.next_run<=now(),false),
    'progress',(select to_jsonb(progress) from progress), 'total',count(people.id),
    'unsent',count(*) filter(where unsent),'resendable',count(*) filter(where resendable),
    'rows',coalesce((select jsonb_agg(to_jsonb(page) order by score desc,id) from page),'[]'::jsonb))
  from recruitment_match_targets p left join recruitment_match_jobs j using(organization_id,match_id)
  left join people on true where p.organization_id=p_org and p.match_id=p_request
  group by p.position_status,p.position_id,j.match_id,j.revision,j.status,j.last_error
$$;

create or replace function public.recruitment_dispatch_match_channels(p_org uuid,p_request uuid,p_user uuid,p_name text,
  p_whatsapp jsonb,p_email jsonb,p_mailbox uuid,p_resend boolean,p_candidate uuid,p_revision uuid)
returns uuid language plpgsql set search_path=public as $$
declare job recruitment_match_jobs%rowtype; campaign uuid; recipients integer;
  channels_to_send text[]:=array_remove(array[case when p_whatsapp is not null then 'whatsapp' end,
                                               case when p_email is not null then 'email' end],null);
begin
  select * into job from recruitment_match_jobs where organization_id=p_org and match_id=p_request for update;
  if not found or job.status not in ('ranking','ready','sent') or not exists(select from recruitment_match_targets
    where organization_id=p_org and match_id=p_request and position_id=job.position_id and position_status='open') then
    raise exception using errcode='P4201',message='Matching must start for an open position first.';
  end if;
  if (p_revision is not null or p_resend) and p_revision is distinct from job.revision then
    raise exception using errcode='P4201',message='The shortlist changed. Refresh and try again.';
  end if;
  insert into recruitment_outreach_campaigns(organization_id,source,channels,position_id,requisition_id,match_id,whatsapp_template,email_template,mail_connection_id,created_by,created_by_name)
    values(p_org,'manual',channels_to_send,job.position_id,job.requisition_id,job.match_id,p_whatsapp,p_email,p_mailbox,p_user,p_name) returning id into campaign;
  insert into recruitment_outreach_sends(organization_id,campaign_id,candidate_id,application_id,channel)
    select p_org,campaign,d.candidate_id,d.application_id,d.channel from recruitment_match_deliveries d
    where d.organization_id=p_org and d.match_id=p_request and d.channel=any(channels_to_send)
      and (p_candidate is null or d.candidate_id=p_candidate)
      and ((not p_resend and d.status is null) or (p_resend and d.status in ('sent','failed','skipped')));
  get diagnostics recipients=row_count;
  if recipients=0 then
    if not p_resend and p_candidate is null and p_revision is null and exists(select from recruitment_outreach_campaigns
      where id=job.campaign_id and channels=channels_to_send) then
      delete from recruitment_outreach_campaigns where id=campaign;
      return job.campaign_id;
    end if;
    raise exception using errcode='P4201',message='No eligible matches for this send. Refresh the shortlist.';
  end if;
  update recruitment_outreach_campaigns set total=recipients where id=campaign;
  update recruitment_match_jobs set status=case when job.status='ranking' then 'ranking' else 'sent' end,
    campaign_id=campaign,revision=gen_random_uuid() where match_id=p_request;
  return campaign;
end; $$;

notify pgrst,'reload schema';
commit;
