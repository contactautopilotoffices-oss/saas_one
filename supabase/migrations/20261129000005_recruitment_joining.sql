begin;
alter table public.recruitment_offers add column if not exists approval_started_at timestamptz;
alter table public.recruitment_offers add column if not exists last_response_at timestamptz;
alter table public.recruitment_offers add column if not exists unanswered_since timestamptz;
update public.recruitment_offers set approval_started_at=created_at where approval_started_at is null;
alter table public.recruitment_requisitions add column if not exists fulfilment_status text not null default 'open'
  check (fulfilment_status in ('open','filled','reopened'));

create table if not exists public.recruitment_onboarding_cases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  offer_id uuid not null unique references public.recruitment_offers(id) on delete cascade,
  handover_id uuid not null references public.recruitment_handovers(id) on delete cascade,
  joining_date date not null,
  status text not null default 'open' check(status in ('scheduled','open','taken','cancelled')),
  created_at timestamptz not null default now()
);
alter table public.recruitment_onboarding_cases enable row level security;
revoke all on public.recruitment_onboarding_cases from anon,authenticated;
grant select,insert,update on public.recruitment_onboarding_cases to service_role;

create or replace function public.recruitment_open_onboarding(p_org uuid,p_offer uuid,p_now timestamptz)
returns jsonb language plpgsql security definer set search_path=public as $$
declare offer recruitment_offers%rowtype; handover recruitment_handovers%rowtype; case_id uuid;
begin
  select * into offer from recruitment_offers where organization_id=p_org and id=p_offer for update;
  if not found or offer.status not in ('accepted','joined') or offer.joining_date is null then return null; end if;
  if not exists (select 1 from candidates where organization_id=p_org and id=offer.candidate_id and removed_at is null) then return null; end if;
  if offer.status <> 'joined' and offer.joining_date > (p_now at time zone 'Asia/Kolkata')::date then return null; end if;
  select * into handover from recruitment_handovers where organization_id=p_org and offer_id=p_offer;
  if not found then raise exception 'Create the preboarding handover before opening onboarding'; end if;
  insert into recruitment_onboarding_cases(organization_id,offer_id,handover_id,joining_date,status,created_at)
    values(p_org,p_offer,handover.id,offer.joining_date,'open',p_now)
    on conflict(offer_id) do nothing returning id into case_id;
  if found then return jsonb_build_object('id',case_id,'created',true); end if;
  update recruitment_onboarding_cases set status=case when handover.taken_at is not null then 'taken' else 'open' end
    where organization_id=p_org and offer_id=p_offer and status <> 'cancelled' returning id into case_id;
  return jsonb_build_object('id',case_id,'created',false);
end;
$$;
revoke execute on function public.recruitment_open_onboarding(uuid,uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.recruitment_open_onboarding(uuid,uuid,timestamptz) to service_role;

create or replace function public.recruitment_sync_joining() returns trigger
language plpgsql security definer set search_path=public as $$
declare planned_slots integer; joined_total integer; today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if new.joining_date is distinct from old.joining_date then
    update recruitment_handovers set joining_date=new.joining_date,
      snapshot=jsonb_set(snapshot,'{joiningDate}',coalesce(to_jsonb(new.joining_date),'null'::jsonb))
      where organization_id=new.organization_id and offer_id=new.id;
    update recruitment_onboarding_cases c set joining_date=new.joining_date,
      status=case when new.joining_date>today then 'scheduled' when h.taken_at is not null then 'taken' else 'open' end
      from recruitment_handovers h where c.organization_id=new.organization_id and c.offer_id=new.id and h.id=c.handover_id
        and c.status in ('scheduled','open','taken');
  end if;
  if new.status is distinct from old.status and new.status in ('joined','dropped') then
    select p.openings into planned_slots from candidate_positions p where p.organization_id=new.organization_id and p.id=new.position_id for update;
    if found then
      select count(*) into joined_total from recruitment_offers where organization_id=new.organization_id and position_id=new.position_id and status='joined';
      update candidate_positions set status=case when joined_total>=planned_slots then 'closed' else 'open' end,
        closed_at=case when joined_total>=planned_slots then coalesce(closed_at,new.joined_at,now()) else null end,
        updated_by=new.updated_by,updated_at=now() where organization_id=new.organization_id and id=new.position_id;
      update recruitment_requisitions set fulfilment_status=case when joined_total>=planned_slots then 'filled' when new.status='dropped' then 'reopened' else fulfilment_status end,
        updated_by=new.updated_by,updated_at=now() where organization_id=new.organization_id and position_id=new.position_id;
    end if;
    if new.status='dropped' then update recruitment_onboarding_cases set status='cancelled'
      where organization_id=new.organization_id and offer_id=new.id; end if;
  end if;
  return new;
end;
$$;
drop trigger if exists recruitment_sync_joining on public.recruitment_offers;
create trigger recruitment_sync_joining after update of status,joining_date on public.recruitment_offers
  for each row execute function public.recruitment_sync_joining();

create or replace function public.recruitment_sync_handover_claim() returns trigger
language plpgsql security definer set search_path=public as $$
begin
  if new.status='taken' then update recruitment_onboarding_cases set status='taken'
    where organization_id=new.organization_id and handover_id=new.id and status='open'; end if;
  return new;
end;
$$;
drop trigger if exists recruitment_sync_handover_claim on public.recruitment_handovers;
create trigger recruitment_sync_handover_claim after update of status on public.recruitment_handovers
  for each row execute function public.recruitment_sync_handover_claim();

create or replace function public.recruitment_change_joining_date(p_org uuid,p_offer uuid,p_previous date,p_date date,p_reason text,p_actor uuid,p_name text)
returns void language plpgsql security definer set search_path=public as $$
declare offer recruitment_offers%rowtype; explanation text;
begin
  if p_date is null or length(trim(coalesce(p_reason,'')))=0 or length(p_reason)>1000 then raise exception 'Give the date and change reason'; end if;
  select * into offer from recruitment_offers where organization_id=p_org and id=p_offer for update;
  if not found or offer.status <> 'accepted' or offer.joining_date is distinct from p_previous then
    raise exception using errcode='P4090',message='The joining details changed. Refresh before saving.';
  end if;
  update recruitment_offers set joining_date=p_date,notices=notices-'week_before'-'joining_passed',updated_by=p_actor,updated_at=now() where id=p_offer;
  explanation := p_previous::text || ' → ' || p_date::text || ': ' || trim(p_reason);
  insert into recruitment_offer_events(organization_id,offer_id,action,reason,by_user,by_name)
    values(p_org,p_offer,'joining_date_changed',explanation,p_actor,p_name);
  insert into candidate_actions(organization_id,candidate_id,application_id,position_id,action,remark,meta,created_by,created_by_name)
    values(p_org,offer.candidate_id,offer.application_id,offer.position_id,'remark',explanation,
      jsonb_build_object('kind','joining_date_changed','offerId',p_offer,'from',p_previous,'to',p_date),p_actor,p_name);
end;
$$;
revoke execute on function public.recruitment_change_joining_date(uuid,uuid,date,date,text,uuid,text) from public,anon,authenticated;
grant execute on function public.recruitment_change_joining_date(uuid,uuid,date,date,text,uuid,text) to service_role;

update public.recruitment_requisitions r set fulfilment_status='filled'
  from public.candidate_positions p where p.organization_id=r.organization_id and p.id=r.position_id and p.status='closed'
  and (select count(*) from public.recruitment_offers o where o.organization_id=p.organization_id and o.position_id=p.id and o.status='joined')>=p.openings;
update public.recruitment_requisitions r set fulfilment_status='reopened'
  from public.candidate_positions p where p.organization_id=r.organization_id and p.id=r.position_id and p.status='open'
  and exists (select 1 from public.recruitment_offers o where o.organization_id=p.organization_id and o.position_id=p.id and o.status='dropped');
notify pgrst,'reload schema';
commit;
