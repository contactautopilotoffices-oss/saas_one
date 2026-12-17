begin;

-- Other settings forms replace recruitment_config without knowing about HR rules.
create or replace function public.preserve_hr_rules() returns trigger language plpgsql set search_path=public as $$
begin
  if old.recruitment_config ? 'hrRules' and
     coalesce((new.recruitment_config #>> '{hrRules,revision}')::int,0) <= (old.recruitment_config #>> '{hrRules,revision}')::int then
    new.recruitment_config := jsonb_set(coalesce(new.recruitment_config,'{}'),'{hrRules}',old.recruitment_config->'hrRules');
  end if;
  return new;
end $$;
drop trigger if exists preserve_hr_rules on public.organization_settings;
create trigger preserve_hr_rules before update of recruitment_config on public.organization_settings
  for each row execute function public.preserve_hr_rules();

create or replace function public.save_recruitment_hr_rules(p_org uuid,p_revision int,p_routes jsonb,p_muted jsonb)
returns boolean language plpgsql set search_path=public as $$
begin
  if p_revision=0 then
    insert into organization_settings(organization_id) values(p_org) on conflict do nothing;
  end if;
  update organization_settings
  set recruitment_config=jsonb_set(coalesce(recruitment_config,'{}'),'{hrRules}',
        jsonb_build_object('revision',p_revision+1,'routes',p_routes,'muted',p_muted)),updated_at=now()
  where organization_id=p_org and coalesce((recruitment_config #>> '{hrRules,revision}')::int,0)=p_revision;
  return found;
end $$;
revoke all on function public.save_recruitment_hr_rules(uuid,int,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.save_recruitment_hr_rules(uuid,int,jsonb,jsonb) to service_role;

alter table public.recruitment_interviews add column if not exists leadership_ids uuid[];
drop trigger if exists recruitment_leadership_alert on public.recruitment_interviews;

-- Import a previously installed version without dropping data or requeueing delivered alerts.
do $$
begin
  if to_regclass('public.recruitment_hr_rules') is not null then
    insert into organization_settings(organization_id,recruitment_config)
    select organization_id,jsonb_build_object('hrRules',jsonb_build_object('revision',revision,'routes',routes,'muted',muted))
    from recruitment_hr_rules
    on conflict (organization_id) do update set recruitment_config=coalesce(organization_settings.recruitment_config,'{}') || excluded.recruitment_config
    where organization_settings.recruitment_config->'hrRules' is null;
  end if;
  if to_regclass('public.recruitment_interview_alerts') is not null then
    insert into event_outbox(id,event_type,entity_id,status,retry_count,payload)
    select id,'RECRUITMENT_INTERVIEW_ALERT',interview_id,'retry',attempts,
      jsonb_build_object('event',event,'delivered',delivered,'due_at',to_char(due_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    from recruitment_interview_alerts where due_at is not null on conflict(id) do nothing;
    update recruitment_interview_alerts set due_at=null where due_at is not null;
  end if;
end $$;

-- Only the recruitment worker handles these retries. The generic webhook claims pending events.
create or replace function public.queue_interview_alert() returns trigger language plpgsql set search_path=public as $$
declare event_name text;
begin
 if tg_op <> 'DELETE' then
   if tg_op='INSERT' then event_name:='Scheduled';
   elsif new.status='cancelled' and old.status is distinct from new.status then event_name:='Cancelled';
   elsif new.at is distinct from old.at then event_name:='Rescheduled';
   else return new; end if;
 end if;
 update event_outbox set status='completed',error_message='Superseded'
 where event_type='RECRUITMENT_INTERVIEW_ALERT' and entity_id=coalesce(new.id,old.id) and status='retry';
 if tg_op='DELETE' or coalesce(cardinality(new.leadership_ids),0)=0 then return null; end if;
 insert into event_outbox(event_type,entity_id,status,payload)
 values('RECRUITMENT_INTERVIEW_ALERT',new.id,'retry',jsonb_build_object('event',event_name,'due_at','','delivered','[]'::jsonb));
 return new;
end $$;
create trigger recruitment_leadership_alert after insert or update of at,status or delete on public.recruitment_interviews
 for each row execute function public.queue_interview_alert();

create or replace function public.hr_exit_notify(p_id uuid, p_org uuid, p_user uuid, p_exit uuid, p_tab text, p_title text, p_message text)
returns void language plpgsql set search_path=public,pg_temp as $$
begin
  if exists(select 1 from organization_settings where organization_id=p_org and hrms_disabled_notifications->('hr_exit_' || p_tab) ? 'app') then return; end if;
  if exists(select 1 from organization_settings where organization_id=p_org and recruitment_config->'hrRules'->'muted'->p_user::text ? ('hr_exit_' || p_tab)) then return; end if;
  insert into notifications(id,organization_id,property_id,user_id,notification_type,title,message,deep_link)
  values(p_id,p_org,(select id from properties where organization_id=p_org order by id limit 1),p_user,'HR_EXIT',p_title,p_message,
    '/' || p_org || '/exit-management?tab=' || p_tab || '&case=' || p_exit)
  on conflict(id) do nothing;
end $$;
revoke all on function public.hr_exit_notify(uuid,uuid,uuid,uuid,text,text,text) from public,anon,authenticated;
commit;
