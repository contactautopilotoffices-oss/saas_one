begin;

-- Older workers must not claim work using the former unfiltered pool during deployment.
alter function public.recruitment_claim_matches(uuid,uuid) rename to recruitment_claim_filtered_matches;
create or replace function public.recruitment_claim_filtered_matches(p_lease uuid,p_request uuid default null)
returns setof public.recruitment_match_jobs language plpgsql set search_path=public as $$
declare job recruitment_match_jobs%rowtype;
begin
  select * into job from recruitment_match_jobs where status in ('queued','ranking') and next_run<=now()
    and (p_request is null or requisition_id=p_request) order by next_run,requisition_id limit 1 for update skip locked;
  if not found then return; end if;
  if not exists(select 1 from recruitment_requisitions where id=job.requisition_id and organization_id=job.organization_id
      and status='approved' and deleted_at is null)
    or (job.position_id is not null and not exists(select 1 from candidate_positions where id=job.position_id
      and organization_id=job.organization_id and status='open' and deleted_at is null)) then
    update recruitment_match_jobs set status='closed',lease=null where requisition_id=job.requisition_id;
    return;
  end if;
  return query update recruitment_match_jobs set lease=p_lease,next_run=now()+interval '3 minutes'
    where requisition_id=job.requisition_id returning *;
end; $$;

create function public.recruitment_prepare_filtered_matches(p_org uuid,p_request uuid,p_lease uuid,
  p_filters jsonb,p_sort text,p_ascending boolean)
returns boolean language plpgsql set search_path=public as $$
begin
  update recruitment_match_jobs set status='ranking',last_error=null
    where organization_id=p_org and requisition_id=p_request and lease=p_lease and status='queued';
  if not found then return false; end if;
  insert into recruitment_match_candidates(requisition_id,candidate_id,application_id)
    select p_request,m.candidate_id,m.id from recruitment_candidate_matches(p_org,p_filters,p_sort,p_ascending) m
    join candidates c on c.id=m.candidate_id and c.organization_id=p_org
    where c.removed_at is null and c.blacklisted_at is null and c.do_not_contact_at is null and c.merged_into is null;
  return true;
end; $$;
revoke all on function public.recruitment_prepare_filtered_matches(uuid,uuid,uuid,jsonb,text,boolean) from public,anon,authenticated;
grant execute on function public.recruitment_prepare_filtered_matches(uuid,uuid,uuid,jsonb,text,boolean) to service_role;

-- One row per eligible person and delivery channel, including the most recent attempt.
create view public.recruitment_match_deliveries with (security_invoker=true) as
select j.organization_id,m.requisition_id,m.candidate_id,m.application_id,c.full_name,m.score,ch.channel,
  last_send.status,coalesce(last_send.error,last_send.skip_reason) as reason
from recruitment_match_candidates m join recruitment_match_jobs j using(requisition_id)
join candidates c on c.id=m.candidate_id and c.organization_id=j.organization_id
cross join (values ('whatsapp'),('email')) ch(channel)
left join lateral (
  select s.status,s.error,s.skip_reason from recruitment_outreach_sends s
  join recruitment_outreach_campaigns k on k.id=s.campaign_id and k.organization_id=s.organization_id
  where k.organization_id=j.organization_id and k.requisition_id=j.requisition_id
    and s.candidate_id=m.candidate_id and s.channel=ch.channel
  order by s.created_at desc,s.id desc limit 1
) last_send on true
where m.reviewed and m.score>80 and c.blacklisted_at is null and c.removed_at is null
  and c.do_not_contact_at is null and c.merged_into is null;
revoke all on public.recruitment_match_deliveries from public,anon,authenticated;
grant select on public.recruitment_match_deliveries to service_role;

create function public.recruitment_read_matches(p_org uuid,p_request uuid,p_page integer,p_channels text[])
returns jsonb language sql stable set search_path=public as $$
  with people as materialized (
    select candidate_id as id,application_id as "applicationId",full_name as name,score,
      jsonb_object_agg(channel,jsonb_build_object('status',status,'reason',reason)) as deliveries,
      max(status) filter(where channel='whatsapp') as status,max(reason) filter(where channel='whatsapp') as reason,
      bool_or(status is null) as unsent,coalesce(bool_or(status in ('sent','failed','skipped')),false) as resendable
    from recruitment_match_deliveries where organization_id=p_org and requisition_id=p_request and channel=any(p_channels)
    group by candidate_id,application_id,full_name,score
  ), page as (select * from people order by score desc,id limit 40 offset (p_page::bigint*40)),
  progress as (select count(*) as total,count(*) filter(where reviewed) as reviewed from recruitment_match_candidates
    where requisition_id=p_request)
  select jsonb_build_object('open',p.position_status is not distinct from 'open','positionId',p.position_id,
    'job',case when j.requisition_id is not null then jsonb_build_object('revision',j.revision,'status',j.status,'last_error',j.last_error) end,
    'due',coalesce(j.status in ('queued','ranking') and j.next_run<=now(),false),
    'progress',(select to_jsonb(progress) from progress), 'total',count(people.id),
    'unsent',count(*) filter(where unsent),'resendable',count(*) filter(where resendable),
    'rows',coalesce((select jsonb_agg(to_jsonb(page) order by score desc,id) from page),'[]'::jsonb))
  from recruitment_match_positions p left join recruitment_match_jobs j using(organization_id,requisition_id)
  left join people on true where p.organization_id=p_org and p.requisition_id=p_request
  group by p.position_status,p.position_id,j.requisition_id,j.revision,j.status,j.last_error
$$;

create function public.recruitment_matches_for_jd(p_org uuid,p_text text)
returns table(request_id uuid,title text,filters jsonb,prefer jsonb) language sql stable set search_path=public as $$
  select m.requisition_id,p.title,p.filters,p.prefer from recruitment_match_positions m
  join candidate_positions p on p.id=m.position_id and p.organization_id=m.organization_id
  where m.organization_id=p_org and m.position_status='open' and
    lower(trim(regexp_replace(p.jd_text,'[[:space:]]+',' ','g')))=lower(trim(regexp_replace(p_text,'[[:space:]]+',' ','g')))
  order by m.requisition_id limit 2
$$;

create function public.recruitment_dispatch_match_channels(p_org uuid,p_request uuid,p_user uuid,p_name text,
  p_whatsapp jsonb,p_email jsonb,p_mailbox uuid,p_resend boolean,p_candidate uuid,p_revision uuid)
returns uuid language plpgsql set search_path=public as $$
declare job recruitment_match_jobs%rowtype; campaign uuid; recipients integer;
  channels_to_send text[]:=array_remove(array[case when p_whatsapp is not null then 'whatsapp' end,
                                               case when p_email is not null then 'email' end],null);
begin
  select * into job from recruitment_match_jobs where organization_id=p_org and requisition_id=p_request for update;
  if not found or job.status not in ('ranking','ready','sent') or not exists(select from recruitment_match_positions
    where organization_id=p_org and requisition_id=p_request and position_id=job.position_id and position_status='open') then
    raise exception using errcode='P4201',message='Matching must start for an open, approved position first.';
  end if;
  if (p_revision is not null or p_resend) and p_revision is distinct from job.revision then
    raise exception using errcode='P4201',message='The shortlist changed. Refresh and try again.';
  end if;
  insert into recruitment_outreach_campaigns(organization_id,source,channels,position_id,requisition_id,whatsapp_template,email_template,mail_connection_id,created_by,created_by_name)
    values(p_org,'manual',channels_to_send,job.position_id,p_request,p_whatsapp,p_email,p_mailbox,p_user,p_name) returning id into campaign;
  insert into recruitment_outreach_sends(organization_id,campaign_id,candidate_id,application_id,channel)
    select p_org,campaign,d.candidate_id,d.application_id,d.channel from recruitment_match_deliveries d
    where d.organization_id=p_org and d.requisition_id=p_request and d.channel=any(channels_to_send)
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
    campaign_id=campaign,revision=gen_random_uuid() where requisition_id=p_request;
  return campaign;
end; $$;
revoke all on function public.recruitment_read_matches(uuid,uuid,integer,text[]), public.recruitment_matches_for_jd(uuid,text),
  public.recruitment_dispatch_match_channels(uuid,uuid,uuid,text,jsonb,jsonb,uuid,boolean,uuid,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_read_matches(uuid,uuid,integer,text[]), public.recruitment_matches_for_jd(uuid,text),
  public.recruitment_dispatch_match_channels(uuid,uuid,uuid,text,jsonb,jsonb,uuid,boolean,uuid,uuid) to service_role;

create function public.recruitment_refresh_position_matches() returns trigger language plpgsql set search_path=public as $$
begin
  with changed as (
    update recruitment_match_jobs set status='queued',revision=gen_random_uuid(),lease=null,next_run=now(),last_error=null
    where position_id=new.id and organization_id=new.organization_id returning requisition_id
  )
  delete from recruitment_match_candidates m using changed where m.requisition_id=changed.requisition_id;
  return new;
end; $$;
create trigger recruitment_refresh_position_matches after update of title,location,jd_text,summary,filters,prefer,status on candidate_positions
  for each row when (new.status='open' and new.deleted_at is null and
    (old.title,old.location,old.jd_text,old.summary,old.filters,old.prefer,old.status)
    is distinct from (new.title,new.location,new.jd_text,new.summary,new.filters,new.prefer,new.status))
  execute function public.recruitment_refresh_position_matches();

-- Rebuild only derived scores for open roles. Keep campaign history and personal application links.
with requeued as (
  update recruitment_match_jobs j set status='queued',lease=null,next_run=now(),last_error=null,revision=gen_random_uuid()
    from recruitment_match_positions p where p.organization_id=j.organization_id
      and p.requisition_id=j.requisition_id and p.position_status='open'
    returning j.requisition_id
)
delete from recruitment_match_candidates m using requeued r where m.requisition_id=r.requisition_id;
notify pgrst,'reload schema';
commit;
