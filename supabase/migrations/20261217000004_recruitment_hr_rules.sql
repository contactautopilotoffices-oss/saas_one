begin;
create table public.recruitment_hr_rules (
 organization_id uuid primary key references public.organizations(id) on delete cascade,
 revision integer not null, routes jsonb not null default '{}', muted jsonb not null default '{}'
);
alter table public.recruitment_hr_rules enable row level security;
revoke all on public.recruitment_hr_rules from public, anon, authenticated;
grant select,insert,update on public.recruitment_hr_rules to service_role;

-- Snapshot the reviewed audience. A later change of department must never add viewers to an old interview.
alter table public.recruitment_interviews add column leadership_ids uuid[];
create table public.recruitment_interview_alerts (
 id uuid primary key default gen_random_uuid(),
 interview_id uuid not null references public.recruitment_interviews(id) on delete cascade,
 event text not null, due_at timestamptz default date_trunc('milliseconds',now()), attempts integer not null default 0,
 delivered text[] not null default '{}'
);
alter table public.recruitment_interview_alerts enable row level security;
revoke all on public.recruitment_interview_alerts from public,anon,authenticated;
grant select,insert,update on public.recruitment_interview_alerts to service_role;
create index recruitment_alerts_due on public.recruitment_interview_alerts(due_at) where due_at is not null;
create function public.queue_interview_alert() returns trigger language plpgsql set search_path=public as $$
declare event_name text;
begin
 if coalesce(cardinality(new.leadership_ids),0)=0 then return new; end if;
 if tg_op='INSERT' then event_name:='Scheduled';
 elsif new.status='cancelled' and old.status is distinct from new.status then event_name:='Cancelled';
 elsif new.at is distinct from old.at then event_name:='Rescheduled';
 else return new; end if;
 update recruitment_interview_alerts set due_at=null where interview_id=new.id and due_at is not null;
 insert into recruitment_interview_alerts(interview_id,event) values(new.id,event_name);
 return new;
end $$;
create trigger recruitment_leadership_alert after insert or update of at,status on public.recruitment_interviews
 for each row execute function public.queue_interview_alert();

create or replace function public.hr_exit_notify(p_id uuid, p_org uuid, p_user uuid, p_exit uuid, p_tab text, p_title text, p_message text)
returns void language plpgsql set search_path=public,pg_temp as $$
begin
  if exists(select 1 from organization_settings where organization_id=p_org and hrms_disabled_notifications->('hr_exit_' || p_tab) ? 'app') then return; end if;
  if exists(select 1 from recruitment_hr_rules where organization_id=p_org and muted->p_user::text ? ('hr_exit_' || p_tab)) then return; end if;
  insert into notifications(id,organization_id,property_id,user_id,notification_type,title,message,deep_link)
  values(p_id,p_org,(select id from properties where organization_id=p_org order by id limit 1),p_user,'HR_EXIT',p_title,p_message,
    '/' || p_org || '/exit-management?tab=' || p_tab || '&case=' || p_exit)
  on conflict(id) do nothing;
end $$;
revoke all on function public.hr_exit_notify(uuid,uuid,uuid,uuid,text,text,text) from public,anon,authenticated;
commit;
