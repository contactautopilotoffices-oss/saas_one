begin;

-- Store each encrypted submission and its checklist transition in the same transaction.
create table public.mh2_document_versions (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.recruitment_onboarding_cases(id) on delete cascade,
  item_id uuid not null,
  purpose text not null check (purpose in ('submission','appointment')),
  media_type text not null check (media_type in ('application/pdf','image/jpeg','image/png')),
  ciphertext text not null check (length(ciphertext) between 40 and 4194400),
  created_at timestamptz not null default now(),
  supplied_by uuid,
  original_id uuid references public.mh2_document_versions(id),
  check ((supplied_by is null) = (purpose='submission'))
);
create index mh2_document_item on public.mh2_document_versions(case_id,item_id,purpose,created_at desc);

create table public.mh2_document_reads (
  id bigint generated always as identity primary key,
  file_id uuid not null,
  actor_id uuid,
  opened_at timestamptz not null default now()
);

create table public.mh2_document_mail (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.recruitment_onboarding_cases(id) on delete cascade,
  item_id uuid,
  due_at timestamptz not null default now(),
  sent_count integer not null default 0 check (sent_count between 0 and 3),
  claim uuid,
  unique(case_id,item_id)
);
create unique index mh2_document_welcome_case on public.mh2_document_mail(case_id) where item_id is null;
create index mh2_document_mail_due on public.mh2_document_mail(due_at) where sent_count<3;

alter table public.mh2_document_versions enable row level security;
alter table public.mh2_document_reads enable row level security;
alter table public.mh2_document_mail enable row level security;
revoke all on public.mh2_document_versions, public.mh2_document_reads, public.mh2_document_mail from public,anon,authenticated,service_role;
grant select(case_id,item_id) on public.mh2_document_mail to service_role;
create or replace view public.hr_onboarding_workspace with (security_invoker=true) as
select q.*, j.effective_date as actual_joining_date, m.case_id is not null as portal_enabled
from public.recruitment_onboarding_queue q
left join public.hr_payroll_joiners j on j.organization_id=q.organization_id and j.onboarding_case_id=q.case_id
left join public.mh2_document_mail m on m.case_id=q.case_id and m.item_id is null
where q.offer_id is not null or q.candidate_id is null;

create function public.mh2_queue_document_welcome() returns trigger language plpgsql security definer
set search_path=public,pg_temp as $$
begin
  if exists(select from jsonb_array_elements(new.checklist) i where i->>'kind'='document') then
    insert into mh2_document_mail(case_id) values(new.id) on conflict do nothing;
  end if;
  return new;
end $$;
create trigger mh2_queue_document_welcome after update of finalized_at on public.recruitment_onboarding_cases
for each row when (old.finalized_at is null and new.finalized_at is not null)
execute function public.mh2_queue_document_welcome();

-- A free-text recruitment location grants access only when it identifies one property in the organization.
create function public.mh2_document_reviewer(p_org uuid,p_actor uuid,p_location text,p_readonly boolean default false) returns boolean
language sql stable set search_path=public,pg_temp as $$
  select exists(select from organization_memberships m where m.organization_id=p_org and m.user_id=p_actor and m.is_active
    and ((p_readonly and m.role::text='hr_head') or (m.role::text='hr_ops' and exists (
      select from property_memberships pm where pm.user_id=p_actor and pm.is_active and pm.property_id=(
        select (array_agg(p.id))[1] from properties p where p.organization_id=p_org
          and nullif(lower(trim(p_location)),'') in (lower(trim(p.name)),lower(trim(p.code))) having count(*)=1)
        and (pm.organization_id is null or pm.organization_id=p_org)))));
$$;

create function public.mh2_document_file(p_org uuid,p_case uuid,p_item uuid,p_actor uuid,p_email text,
  p_purpose text,p_type text,p_ciphertext text,p_original uuid default null) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  q hr_onboarding_workspace%rowtype;
  item jsonb;
  idx integer;
  file mh2_document_versions%rowtype;
begin
  perform 1 from recruitment_onboarding_cases where organization_id=p_org and id=p_case for update;
  select * into q from hr_onboarding_workspace where organization_id=p_org and case_id=p_case;
  if not found or not q.portal_enabled or q.finalized_at is null or q.cancelled or p_purpose is null or p_purpose not in ('submission','appointment') then
    raise exception using errcode='P4040',message='This onboarding document is unavailable.';
  end if;
  if p_actor is null then
    if q.activated_at is not null or q.contact_blocked or nullif(trim(p_email),'') is null
      or lower(trim(q.person->>'email')) is distinct from p_email then
      raise exception using errcode='P4040',message='This onboarding link is unavailable.';
    end if;
    if (p_ciphertext is null) <> (p_purpose='appointment') then raise insufficient_privilege; end if;
  elsif not mh2_document_reviewer(p_org,p_actor,q.person->>'location',p_ciphertext is null) then
    raise insufficient_privilege;
  end if;
  select e.value,(e.ordinality-1)::integer into item,idx from jsonb_array_elements(q.checklist) with ordinality e
    where e.value->>'id'=p_item::text and e.value->>'kind'='document';
  if item is null or (p_purpose='appointment' and item->>'appointmentLetter' is distinct from 'true') then
    raise exception using errcode='P4040',message='This checklist item is unavailable.';
  end if;
  if p_actor is null and item->>'appointmentLetter'='true'
    and (p_original is null or p_original::text is distinct from item->>'originalId') then
    raise exception using errcode='P4090',message='Refresh the checklist and use the latest appointment letter from HR.';
  end if;
  if p_ciphertext is null then
    select * into file from mh2_document_versions where case_id=p_case and item_id=p_item and purpose=p_purpose
      and id=(item->>(case when p_purpose='appointment' then 'originalId' else 'submissionId' end))::uuid;
    if not found then raise exception using errcode='P4040',message='The file has not been supplied.'; end if;
    insert into mh2_document_reads(file_id,actor_id) values(file.id,p_actor);
    return jsonb_build_object('type',file.media_type,'ciphertext',file.ciphertext);
  end if;
  if q.activated_at is not null or item->>'status' not in ('pending','rejected')
    or (p_actor is not null and (p_purpose<>'appointment' or p_type<>'application/pdf'))
    or (p_purpose='submission' and item->>'appointmentLetter'='true' and not (item ? 'hasOriginal')) then
    raise exception using errcode='P4090',message='Refresh the checklist. This item is not ready for upload.';
  end if;
  insert into mh2_document_versions(case_id,item_id,purpose,media_type,ciphertext,supplied_by,original_id)
    values(p_case,p_item,p_purpose,p_type,p_ciphertext,p_actor,case when p_purpose='submission' then (item->>'originalId')::uuid end)
    returning * into file;
  if p_purpose='appointment' then
    item:=item || jsonb_build_object('hasOriginal',true,'originalId',file.id);
  else
    item:=(item-'note') || jsonb_build_object('status','received','hasSubmission',true,'submissionId',file.id);
  end if;
  update recruitment_onboarding_cases set checklist=jsonb_set(checklist,array[idx::text],item),revision=revision+1 where id=p_case;
  return '{"ok":true}'::jsonb;
end $$;

create function public.mh2_reviewable_cases(p_org uuid,p_actor uuid) returns table(id uuid,can_review boolean)
language sql stable security definer set search_path=public,pg_temp as $$
  select q.case_id,mh2_document_reviewer(p_org,p_actor,q.person->>'location') from hr_onboarding_workspace q
    where q.organization_id=p_org and q.portal_enabled and mh2_document_reviewer(p_org,p_actor,q.person->>'location',true) order by q.case_id
$$;
revoke all on function public.mh2_reviewable_cases(uuid,uuid) from public,anon,authenticated;
grant execute on function public.mh2_reviewable_cases(uuid,uuid) to service_role;

-- Keep existing paper-based cases reviewable. Portal submissions require the scoped reviewer.
alter function public.recruitment_write_onboarding(uuid,uuid,text,jsonb) rename to mh2_write_onboarding_base;
revoke execute on function public.mh2_write_onboarding_base(uuid,uuid,text,jsonb) from service_role;
create function public.recruitment_write_onboarding(p_org uuid,p_actor uuid,p_name text,p_input jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare q hr_onboarding_workspace%rowtype; item jsonb; result uuid;
begin
  if p_input->>'action'='review' then
    select * into q from hr_onboarding_workspace where organization_id=p_org and case_id=(p_input->>'id')::uuid;
    select i into item from jsonb_array_elements(q.checklist) i where i->>'id'=p_input->>'itemId';
    if item->>'kind'='document' and exists (select from mh2_document_mail where case_id=q.case_id) then
      if not mh2_document_reviewer(p_org,p_actor,q.person->>'location') then raise insufficient_privilege; end if;
      if p_input->>'status'='received' or item->>'hasSubmission' is distinct from 'true' then
        raise exception using errcode='P4090',message='Wait for the candidate to upload this document.';
      end if;
    end if;
  end if;
  result:=mh2_write_onboarding_base(p_org,p_actor,p_name,p_input);
  if q.portal_enabled and item->>'kind'='document' and p_input->>'status'='rejected' then
    insert into mh2_document_mail(case_id,item_id) values(q.case_id,(item->>'id')::uuid)
      on conflict(case_id,item_id) do update set due_at=now(),sent_count=0,claim=null;
  end if;
  return result;
end $$;

create function public.mh2_claim_document_mail() returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare job mh2_document_mail%rowtype; q hr_onboarding_workspace%rowtype; feedback text;
begin
  select * into job from mh2_document_mail where sent_count<3 and due_at<=now() order by due_at,case_id limit 1 for update skip locked;
  if not found then return null; end if;
  select * into q from hr_onboarding_workspace where case_id=job.case_id;
  if not found or q.cancelled or q.activated_at is not null or q.contact_blocked or nullif(trim(q.person->>'email'),'') is null
    or not exists(select from jsonb_array_elements(q.checklist) i where i->>'kind'='document' and i->>'status' in ('pending','rejected')) then
    update mh2_document_mail set sent_count=3,claim=null where id=job.id;
    return '{"skipped":true}'::jsonb;
  end if;
  if job.item_id is not null then
    select i->>'label' || ': ' || (i->>'note') into feedback from jsonb_array_elements(q.checklist) i
      where i->>'id'=job.item_id::text and i->>'status'='rejected';
    if feedback is null then
      update mh2_document_mail set sent_count=3,claim=null where id=job.id;
      return '{"skipped":true}'::jsonb;
    end if;
  end if;
  update mh2_document_mail set claim=gen_random_uuid(),due_at=now()+interval '15 minutes' where id=job.id returning * into job;
  return jsonb_build_object('claim',job.claim,'caseId',job.case_id,'orgId',q.organization_id,'candidateId',q.candidate_id,
    'recipient',q.person->>'email','count',job.sent_count,'feedback',feedback);
end $$;
create function public.mh2_finish_document_mail(p_case uuid,p_claim uuid,p_outcome text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
begin
  update mh2_document_mail set claim=null,sent_count=case when p_outcome='blocked' or (p_outcome='sent' and item_id is not null) then 3
    when p_outcome='sent' then sent_count+1 else sent_count end,
    due_at=now()+case when p_outcome='sent' then interval '24 hours' else interval '30 minutes' end
    where case_id=p_case and claim=p_claim;
end $$;

revoke all on function public.mh2_queue_document_welcome(),public.mh2_document_reviewer(uuid,uuid,text,boolean),
  public.mh2_document_file(uuid,uuid,uuid,uuid,text,text,text,text,uuid),public.mh2_claim_document_mail(),
  public.mh2_finish_document_mail(uuid,uuid,text),public.recruitment_write_onboarding(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.mh2_document_file(uuid,uuid,uuid,uuid,text,text,text,text,uuid),public.mh2_claim_document_mail(),
  public.mh2_finish_document_mail(uuid,uuid,text),public.recruitment_write_onboarding(uuid,uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
