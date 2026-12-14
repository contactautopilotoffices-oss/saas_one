begin;

create table public.application_reminder_rules (
  organization_id uuid primary key references public.organizations on delete cascade,
  enabled boolean not null default true,
  minutes integer not null default 180 check (minutes between 1 and 525600),
  recipients text[] not null default '{recruiter}' check (recipients <@ array['recruiter','sender','team'] and cardinality(recipients)>0),
  channels text[] not null default '{app}' check (channels <@ array['app','email'] and cardinality(channels)>0)
);
alter table public.application_reminder_rules enable row level security;
alter table public.recruitment_application_links add column reminder_sent_at timestamptz,
  add column reminder_due_at timestamptz, add column reminder_sender uuid;
create index application_reminders_due on public.recruitment_application_links(reminder_due_at) where reminder_due_at is not null;
create index if not exists application_responses_by_link on public.recruitment_applications(link_id);

create function public.start_application_reminder() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
  update recruitment_application_links l set reminder_sent_at=new.sent_at,
    reminder_due_at=new.sent_at + make_interval(mins=>coalesce(r.minutes,180)), reminder_sender=c.created_by
  from recruitment_outreach_campaigns c left join application_reminder_rules r using (organization_id)
  where c.id=new.campaign_id and c.organization_id=new.organization_id and l.organization_id=c.organization_id
    and l.id=new.link_id and l.kind='personal' and l.reminder_sent_at is null;
  return new;
end $$;
create trigger start_application_reminder after insert or update of status,link_id,sent_at on public.recruitment_outreach_sends
  for each row when (new.status='sent' and new.link_id is not null and new.sent_at is not null)
  execute function public.start_application_reminder();

create function public.adjust_application_deadlines() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
  update recruitment_application_links set reminder_due_at=reminder_sent_at+make_interval(mins=>new.minutes)
  where organization_id=new.organization_id and reminder_due_at>now() and submitted_at is null;
  return new;
end $$;
create trigger adjust_application_deadlines after insert or update of minutes on public.application_reminder_rules
  for each row execute function public.adjust_application_deadlines();

create view public.application_followups with (security_invoker=true) as
select l.id,l.organization_id,l.reminder_due_at as due_at,l.reminder_sender as sender_id,
  p.recruiter_id,p.title as position,c.full_name,c.phone,
  coalesce(l.submitted_at,(select min(a.created_at) from recruitment_applications a where a.link_id=l.id)) as submitted_at
from recruitment_application_links l
join candidates c on c.id=l.candidate_id and c.organization_id=l.organization_id
left join candidate_positions p on p.id=l.position_id and p.organization_id=l.organization_id
left join candidate_applications rec on rec.id=l.application_id
where l.reminder_due_at is not null and l.disabled_at is null and c.removed_at is null and c.merged_into is null
  and c.blacklisted_at is null and c.do_not_contact_at is null and rec.deleted_at is null and p.deleted_at is null;

create view public.application_followup_totals with (security_invoker=true) as
select organization_id, count(*) filter(where submitted_at is null and due_at<=now()) as overdue,
  count(*) filter(where submitted_at is null and due_at>now()) as waiting,
  count(*) filter(where submitted_at is not null) as submitted
from application_followups group by organization_id;

create view public.application_reminder_jobs with (security_invoker=true) as
with hr as (
 select distinct m.organization_id,m.user_id,u.email from organization_memberships m join users u on u.id=m.user_id
 where m.is_active and lower(m.role::text) in ('hr','hr_head','hr_manager','hr_ops','recruiter')
)
select f.id,f.organization_id,f.full_name,f.position,f.due_at,h.user_id,h.email,ch.channel,
  'application/'||f.id||'/'||ch.channel as notice_key
from application_followups f left join application_reminder_rules r using (organization_id)
left join hr recruiter on recruiter.organization_id=f.organization_id and recruiter.user_id=f.recruiter_id
left join hr sender on sender.organization_id=f.organization_id and sender.user_id=f.sender_id
join hr h on h.organization_id=f.organization_id
cross join lateral unnest(coalesce(r.channels,array['app'])) ch(channel)
where f.submitted_at is null and f.due_at<=now() and coalesce(r.enabled,true)
 and (ch.channel='app' or nullif(trim(h.email),'') is not null)
 and ('team'=any(r.recipients) or ('sender'=any(r.recipients) and h.user_id=sender.user_id)
   or ('recruiter'=any(coalesce(r.recipients,array['recruiter'])) and
       (coalesce(recruiter.user_id,sender.user_id) is null or h.user_id=coalesce(recruiter.user_id,sender.user_id))))
 and not exists(select 1 from recruitment_followup_notices n where n.organization_id=f.organization_id
   and n.recipient_id=h.user_id and n.notice_key='application/'||f.id||'/'||ch.channel
   and (n.sent_at is not null or n.claimed_at>now()-interval '10 minutes'));

create view public.application_reminder_history with (security_invoker=true) as
select f.organization_id,f.id,f.full_name,f.position,f.submitted_at,max(n.sent_at) as notified_at
from application_followups f join recruitment_followup_notices n on n.organization_id=f.organization_id
  and n.notice_key in ('application/'||f.id||'/app','application/'||f.id||'/email')
where n.sent_at is not null group by f.organization_id,f.id,f.full_name,f.position,f.submitted_at;

-- Recruitment notifications can belong to an organization before its first property is created.
do $$
begin
  if exists(select 1 from pg_attribute where attrelid='public.notifications'::regclass
    and attname='property_id' and attnotnull) then
    alter table public.notifications add constraint notifications_property_or_application_reminder
      check (property_id is not null or (notification_type='recruitment_application_reminder'
        and organization_id is not null and user_id is not null)) not valid;
    alter table public.notifications alter column property_id drop not null;
  end if;
end $$;

create function public.claim_application_reminder(p_link uuid,p_user uuid,p_channel text)
returns timestamptz language plpgsql set search_path=public,pg_temp as $$
declare job application_reminder_jobs%rowtype; claimed timestamptz;
begin
  perform 1 from recruitment_application_links where id=p_link for share;
  select * into job from application_reminder_jobs where id=p_link and user_id=p_user and channel=p_channel;
  if not found then return null; end if;
  insert into recruitment_followup_notices(organization_id,notice_key,recipient_id,claimed_at)
  values(job.organization_id,job.notice_key,p_user,now())
  on conflict(organization_id,notice_key,recipient_id) do update set claimed_at=excluded.claimed_at
    where recruitment_followup_notices.sent_at is null and recruitment_followup_notices.claimed_at<=now()-interval '10 minutes'
  returning claimed_at into claimed;
  if claimed is not null and p_channel='app' then
    insert into notifications(id,organization_id,property_id,user_id,notification_type,title,message,deep_link)
    values(gen_random_uuid(),job.organization_id,(select id from properties where organization_id=job.organization_id order by id limit 1),
      p_user,'recruitment_application_reminder','Application overdue',concat_ws(' · ',job.full_name,job.position),
      '/'||job.organization_id||'/recruitment?view=home&applicationReminder='||job.id);
    update recruitment_followup_notices set sent_at=now() where organization_id=job.organization_id and notice_key=job.notice_key and recipient_id=p_user;
  end if;
  return claimed;
end $$;

revoke all on public.application_reminder_rules,public.application_followups,public.application_reminder_jobs,public.application_reminder_history,public.application_followup_totals from public,anon,authenticated;
grant select,insert,update on public.application_reminder_rules to service_role;
grant select on public.application_followups,public.application_reminder_jobs,public.application_reminder_history,public.application_followup_totals to service_role;
revoke all on function public.claim_application_reminder(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.claim_application_reminder(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
