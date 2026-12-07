begin;

alter table public.recruitment_offers
  add column final_offer_file_name text,
  add column final_offer_pdf_base64 text,
  add constraint recruitment_final_offer_pdf_pair check (
    (final_offer_file_name is null and final_offer_pdf_base64 is null)
    or (final_offer_file_name is not null and final_offer_pdf_base64 is not null and length(final_offer_pdf_base64) between 8 and 5592408)
  );

update public.recruitment_stages set name='Offer Letter', column_name='Offer Letter', kind='progress', hidden=false, updated_at=now()
where key='offer' and deleted_at is null;
insert into public.recruitment_stages (organization_id,key,name,column_name,kind,tone,sort_order)
select organization_id,'offer','Offer Letter','Offer Letter','progress','violet',sort_order+1
from public.recruitment_stages where key='salary_completed' and deleted_at is null
on conflict (organization_id,key) do update set name=excluded.name,column_name=excluded.column_name,kind=excluded.kind,
  sort_order=excluded.sort_order,hidden=false,deleted_at=null,updated_at=now()
where recruitment_stages.deleted_at is not null;

-- Managed LOIs previously moved here on sending. Return those still awaiting acceptance to salary completion.
alter table public.candidate_position_members disable trigger recruitment_guard_candidate_stage;
update public.candidate_position_members m set stage='salary_completed', updated_at=now()
from public.recruitment_candidate_approvals a join public.recruitment_offers o on o.candidate_approval_id=a.id
where m.id=a.member_id and m.organization_id=a.organization_id and o.organization_id=m.organization_id
  and m.stage='offer' and m.deleted_at is null and o.status in ('released','declined');
alter table public.candidate_position_members enable trigger recruitment_guard_candidate_stage;

create or replace function public.recruitment_guard_candidate_stage() returns trigger language plpgsql set search_path=public as $$
declare packet recruitment_candidate_approvals%rowtype;
begin
  select * into packet from recruitment_candidate_approvals where organization_id=new.organization_id and member_id=new.id
    order by created_at desc,id desc limit 1;
  if (new.stage='approval_granted' and (old.stage<>'pending_approval' or packet.state is distinct from 'approved'))
    or (new.stage='salary_pending' and (old.stage<>'approval_granted' or packet.salary_response is distinct from 'agreed')) then
    raise exception using errcode='P4201', message='The reviewer or candidate response moves the candidate to this stage automatically.';
  end if;
  if new.stage='salary_completed' and (old.stage<>'salary_pending' or packet.salary_response is distinct from 'agreed') then
    raise exception using errcode='P4201', message='The candidate must agree to the salary before HR can complete the discussion.';
  end if;
  if new.stage='offer' and (packet.id is not null or old.stage in ('pending_approval','approval_granted','salary_pending','salary_completed'))
    and not exists (select 1 from recruitment_offers where candidate_approval_id=packet.id and status in ('accepted','joined')) then
    raise exception using errcode='P4201', message='The candidate must accept the LOI before moving to Offer Letter.';
  end if;
  if old.stage='salary_completed' and exists (select 1 from recruitment_offers where candidate_approval_id=packet.id
    and letter_release_started_at>now()-interval '10 minutes') then
    raise exception using errcode='P4201', message='The LOI is being sent. Wait before moving the candidate.';
  end if;
  return new;
end;
$$;

create function public.recruitment_advance_after_loi() returns trigger language plpgsql set search_path=public as $$
declare member candidate_position_members%rowtype;
begin
  select m.* into member from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
  where a.id=new.candidate_approval_id and a.organization_id=new.organization_id and m.organization_id=new.organization_id
    and m.candidate_id=new.candidate_id and m.position_id=new.position_id and m.deleted_at is null for update of m;
  if not found or member.stage not in ('salary_completed','offer') then
    raise exception using errcode='P4201', message='This LOI is no longer active. Contact HR for the current status.';
  end if;
  if member.stage='salary_completed' then
    update candidate_position_members set stage='offer',stage_changed_at=now(),stage_changed_by=new.updated_by,
      updated_at=now(),updated_by=new.updated_by where id=member.id;
    insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,from_value,to_value,meta,created_by,created_by_name)
    values (new.organization_id,new.candidate_id,member.application_id,new.position_id,'stage_change','Salary Discussion Completed','Offer Letter',
      jsonb_build_object('stage','offer','stageKind','progress','offerId',new.id),new.updated_by,
      case when new.updated_by is null then 'Candidate' else (select full_name from users where id=new.updated_by) end);
  end if;
  return new;
end;
$$;
create trigger recruitment_advance_after_loi after update of status on public.recruitment_offers for each row when (
  old.status='released' and new.status='accepted' and new.candidate_approval_id is not null
) execute function public.recruitment_advance_after_loi();

create function public.recruitment_guard_final_offer_pdf() returns trigger language plpgsql set search_path=public as $$
begin
  if new.status<>'accepted' or not exists (
    select 1 from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
    where a.id=new.candidate_approval_id and a.organization_id=new.organization_id and m.organization_id=new.organization_id
      and m.position_id=new.position_id and m.candidate_id=new.candidate_id and m.stage='offer' and m.deleted_at is null
    for update of m
  ) then raise exception using errcode='P4201', message='Upload the offer letter in the Offer Letter stage after the LOI is accepted.';
  end if;
  return new;
end;
$$;
create trigger recruitment_guard_final_offer_pdf before update of final_offer_pdf_base64 on public.recruitment_offers
  for each row when (new.final_offer_pdf_base64 is not null) execute function public.recruitment_guard_final_offer_pdf();

create or replace function public.recruitment_scrub_candidate_approval() returns trigger language plpgsql set search_path=public as $$
begin
  update recruitment_offers set final_offer_file_name=null,final_offer_pdf_base64=null
    where organization_id=new.organization_id and candidate_id=new.id and final_offer_file_name is not null;
  delete from recruitment_candidate_approvals where organization_id=new.organization_id and member_id in (
    select id from candidate_position_members where organization_id=new.organization_id and candidate_id=new.id
  );
  return new;
end;
$$;

notify pgrst,'reload schema';
commit;
