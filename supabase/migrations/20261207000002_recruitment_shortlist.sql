begin;

alter table public.recruitment_match_jobs add column revision uuid not null default gen_random_uuid();

-- Older data can have the position link on just one side.
create view public.recruitment_match_positions with (security_invoker=true) as
select r.organization_id,r.id as requisition_id,p.id as position_id,p.status as position_status
from public.recruitment_requisitions r left join public.candidate_positions p
  on p.organization_id=r.organization_id and p.deleted_at is null
  and (p.id=r.position_id or (r.position_id is null and p.requisition_id=r.id))
where r.status='approved' and r.deleted_at is null;

insert into public.recruitment_match_jobs(organization_id,requisition_id,position_id)
select organization_id,requisition_id,position_id from public.recruitment_match_positions where position_status='open'
on conflict(requisition_id) do nothing;

create index recruitment_outreach_campaigns_for_request on public.recruitment_outreach_campaigns(organization_id,requisition_id)
  where requisition_id is not null;

create view public.recruitment_match_shortlist with (security_invoker=true) as
select j.organization_id,m.requisition_id,m.candidate_id,m.application_id,c.full_name,m.score,
  last_send.status,coalesce(last_send.error,last_send.skip_reason) as reason
from public.recruitment_match_candidates m join public.recruitment_match_jobs j using(requisition_id)
join public.candidates c on c.id=m.candidate_id and c.organization_id=j.organization_id
left join lateral (
  select s.status,s.error,s.skip_reason from public.recruitment_outreach_campaigns campaign
  join public.recruitment_outreach_sends s on s.campaign_id=campaign.id and s.organization_id=campaign.organization_id
  where campaign.organization_id=j.organization_id and campaign.requisition_id=j.requisition_id
    and s.candidate_id=m.candidate_id and s.channel='whatsapp'
  order by s.created_at desc,s.id desc limit 1
) last_send on true
where m.reviewed and m.score>80 and c.blacklisted_at is null and c.removed_at is null
  and c.do_not_contact_at is null and c.merged_into is null;

revoke all on public.recruitment_match_positions,public.recruitment_match_shortlist from public,anon,authenticated;
grant select on public.recruitment_match_positions,public.recruitment_match_shortlist to service_role;

create function public.recruitment_restart_matches(p_org uuid,p_request uuid,p_revision uuid)
returns void language plpgsql set search_path=public as $$
declare job recruitment_match_jobs%rowtype; position_key uuid;
begin
  select position_id into position_key from recruitment_match_positions where organization_id=p_org
    and requisition_id=p_request and position_status='open';
  if not found then raise exception using errcode='P4201',message='An approved request with an open position is required.'; end if;
  insert into recruitment_match_jobs(organization_id,requisition_id,position_id) values(p_org,p_request,position_key)
    on conflict(requisition_id) do nothing;
  select * into strict job from recruitment_match_jobs where organization_id=p_org and requisition_id=p_request for update;
  if job.status in ('queued','ranking') then return; end if;
  if job.revision is distinct from p_revision then
    raise exception using errcode='P4201',message='The shortlist changed. Refresh and try again.';
  end if;
  delete from recruitment_match_candidates where requisition_id=p_request;
  update recruitment_match_jobs set position_id=position_key,status='queued',revision=gen_random_uuid(),
    lease=null,last_error=null,next_run=now() where requisition_id=p_request;
end; $$;

create function public.recruitment_dispatch_matches(p_org uuid,p_request uuid,p_user uuid,p_name text,p_template jsonb,
  p_resend boolean,p_candidate uuid,p_revision uuid)
returns uuid language plpgsql set search_path=public as $$
declare job recruitment_match_jobs%rowtype; campaign uuid; recipients integer;
begin
  select * into job from recruitment_match_jobs where organization_id=p_org and requisition_id=p_request for update;
  if not found or job.status not in ('ready','sent') or not exists(select from recruitment_match_positions
    where organization_id=p_org and requisition_id=p_request and position_id=job.position_id and position_status='open') then
    raise exception using errcode='P4201',message='Matching must finish for an open, approved position first.';
  end if;
  if (p_revision is not null or p_resend) and p_revision is distinct from job.revision then
    raise exception using errcode='P4201',message='The shortlist changed. Refresh and try again.';
  end if;
  insert into recruitment_outreach_campaigns(organization_id,source,channels,position_id,requisition_id,whatsapp_template,created_by,created_by_name)
    values(p_org,'manual',array['whatsapp'],job.position_id,p_request,p_template,p_user,p_name) returning id into campaign;
  insert into recruitment_outreach_sends(organization_id,campaign_id,candidate_id,application_id,channel)
    select p_org,campaign,s.candidate_id,s.application_id,'whatsapp' from recruitment_match_shortlist s
    where s.organization_id=p_org and s.requisition_id=p_request and (p_candidate is null or s.candidate_id=p_candidate)
      and ((not p_resend and s.status is null) or (p_resend and s.status in ('sent','failed','skipped')));
  get diagnostics recipients=row_count;
  if recipients=0 then
    if not p_resend and p_candidate is null and p_revision is null and job.campaign_id is not null then
      delete from recruitment_outreach_campaigns where id=campaign;
      return job.campaign_id;
    end if;
    raise exception using errcode='P4201',message='No eligible matches for this send. Refresh the shortlist.';
  end if;
  update recruitment_outreach_campaigns set total=recipients where id=campaign;
  update recruitment_match_jobs set status='sent',campaign_id=campaign,revision=gen_random_uuid() where requisition_id=p_request;
  return campaign;
end; $$;

create or replace function public.recruitment_send_matches(p_org uuid,p_request uuid,p_user uuid,p_name text,p_template jsonb)
returns uuid language sql set search_path=public as $$
  select recruitment_dispatch_matches(p_org,p_request,p_user,p_name,p_template,false,null,null)
$$;
revoke all on function public.recruitment_restart_matches(uuid,uuid,uuid),public.recruitment_dispatch_matches(uuid,uuid,uuid,text,jsonb,boolean,uuid,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_restart_matches(uuid,uuid,uuid),public.recruitment_dispatch_matches(uuid,uuid,uuid,text,jsonb,boolean,uuid,uuid) to service_role;
notify pgrst,'reload schema';
commit;
