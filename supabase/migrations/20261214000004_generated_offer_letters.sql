begin;
create table public.recruitment_final_letter_templates (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  document jsonb not null check (jsonb_typeof(document)='object')
);
alter table public.recruitment_final_letter_templates enable row level security;
revoke all on public.recruitment_final_letter_templates from public,anon,authenticated;
grant select,insert,update on public.recruitment_final_letter_templates to service_role;

alter table public.recruitment_offers
  add column generated_offer_document jsonb,
  add column generated_offer_pdf text,
  add column generated_offer_revision uuid,
  add column uploaded_offer_revision uuid;
update public.recruitment_offers set uploaded_offer_revision=gen_random_uuid() where final_offer_file_name is not null;

create or replace function public.recruitment_guard_final_offer_pdf() returns trigger language plpgsql set search_path=public as $$
begin
  if new.status<>'accepted' or not exists (
    select 1 from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
    where a.id=new.candidate_approval_id and a.organization_id=new.organization_id and m.organization_id=new.organization_id
      and m.position_id=new.position_id and m.candidate_id=new.candidate_id and m.stage='offer' and m.deleted_at is null
    for update of m
  ) then raise exception using errcode='P4201', message='Upload the offer letter in the Offer Letter stage after the LOI is accepted.';
  end if;
  if new.final_offer_pdf_base64 is distinct from old.final_offer_pdf_base64 or
     new.generated_offer_revision is distinct from old.generated_offer_revision then
    if old.final_offer_email_state='pending' then
      raise exception using errcode='P4201', message='Wait for the offer letter email to finish before replacing its PDF.';
    end if;
    if new.final_offer_pdf_base64 is distinct from old.final_offer_pdf_base64 then new.uploaded_offer_revision := gen_random_uuid(); end if;
    new.final_offer_email_state := null;
    new.final_offer_emailed_at := null;
  end if;
  return new;
end;
$$;


create trigger recruitment_guard_generated_offer before update of generated_offer_revision on public.recruitment_offers
  for each row when (new.generated_offer_revision is not null) execute function public.recruitment_guard_final_offer_pdf();

create function public.recruitment_remove_generated_letter() returns trigger language plpgsql set search_path=public as $$
begin
  update recruitment_offers set generated_offer_revision=null,generated_offer_pdf=null,generated_offer_document=null
    where organization_id=old.organization_id and candidate_approval_id=old.id;
  return old;
end $$;
create trigger recruitment_remove_generated_letter before delete on public.recruitment_candidate_approvals
  for each row execute function public.recruitment_remove_generated_letter();

drop function public.recruitment_claim_final_offer_email(uuid,uuid,text);
create or replace function public.recruitment_claim_final_offer_email(p_org uuid,p_offer uuid,p_email text,p_source text default null,p_revision uuid default null)
returns jsonb language plpgsql set search_path=public as $$
declare offer recruitment_offers%rowtype; chosen_pdf text; chosen_name text; revision uuid;
begin
  select * into offer from recruitment_offers where organization_id=p_org and id=p_offer for update;
  if not found or offer.status<>'accepted' or not exists (
    select 1 from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
    where a.id=offer.candidate_approval_id and a.organization_id=p_org and m.organization_id=p_org
      and m.position_id=offer.position_id and m.candidate_id=offer.candidate_id and m.stage='offer' and m.deleted_at is null
    for update of m
  ) then raise exception using errcode='P4201', message='Send the PDF from the Offer Letter stage after the candidate accepts the LOI.';
  end if;
  if p_source is null and offer.final_offer_file_name is not null and offer.generated_offer_revision is not null then
    raise exception using errcode='P4201', message='Choose the uploaded or generated offer letter.';
  end if;
  if coalesce(p_source, case when offer.final_offer_file_name is null then 'generated' else 'uploaded' end)='generated' then
    chosen_pdf := offer.generated_offer_pdf;
    chosen_name := 'Generated offer letter.pdf';
    revision := offer.generated_offer_revision;
  elsif p_source is null or p_source='uploaded' then
    chosen_pdf := offer.final_offer_pdf_base64;
    chosen_name := offer.final_offer_file_name;
    revision := offer.uploaded_offer_revision;
  else
    raise exception using errcode='P4201', message='Choose a valid attachment.';
  end if;
  if p_revision is not null and revision is distinct from p_revision then
    raise exception using errcode='P4201', message='The selected PDF changed. Review it again.';
  end if;
  if chosen_name is null or chosen_pdf is null then
    raise exception using errcode='P4201', message='Upload the offer letter PDF before sending the email.';
  end if;
  if not exists (select 1 from candidates where organization_id=p_org and id=offer.candidate_id and removed_at is null
    and do_not_contact_at is null and blacklisted_at is null and lower(btrim(email))=lower(p_email) for share) then
    raise exception using errcode='P4201', message='The candidate’s email or contact permissions have changed. Refresh the profile.';
  end if;
  if offer.final_offer_email_state='sent' then raise exception using errcode='P4201', message='This offer letter PDF has already been emailed.'; end if;
  if offer.final_offer_email_state is not null then
    raise exception using errcode='P4201', message='Email delivery is pending or unconfirmed. Check the sent mailbox before trying another copy.';
  end if;
  update recruitment_offers set final_offer_email_state='pending' where id=p_offer;
  return jsonb_build_object('candidateId',offer.candidate_id,'applicationId',offer.application_id,
    'positionId',offer.position_id,'fileName',chosen_name,'pdf',chosen_pdf,'revision',revision,
    'source',coalesce(p_source,case when offer.final_offer_file_name is null then 'generated' else 'uploaded' end));
end;
$$;
revoke all on function public.recruitment_claim_final_offer_email(uuid,uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_claim_final_offer_email(uuid,uuid,text,text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
