begin;

alter table public.recruitment_offers
  add column final_offer_email_state text check (final_offer_email_state in ('pending','sent','unknown')),
  add column final_offer_emailed_at timestamptz;

create or replace function public.recruitment_guard_final_offer_pdf() returns trigger language plpgsql set search_path=public as $$
begin
  if new.status<>'accepted' or not exists (
    select 1 from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
    where a.id=new.candidate_approval_id and a.organization_id=new.organization_id and m.organization_id=new.organization_id
      and m.position_id=new.position_id and m.candidate_id=new.candidate_id and m.stage='offer' and m.deleted_at is null
    for update of m
  ) then raise exception using errcode='P4201', message='Upload the offer letter in the Offer Letter stage after the LOI is accepted.';
  end if;
  if new.final_offer_pdf_base64 is distinct from old.final_offer_pdf_base64 then
    if old.final_offer_email_state='pending' then
      raise exception using errcode='P4201', message='Wait for the offer letter email to finish before replacing its PDF.';
    end if;
    new.final_offer_email_state := null;
    new.final_offer_emailed_at := null;
  end if;
  return new;
end;
$$;

create function public.recruitment_claim_final_offer_email(p_org uuid,p_offer uuid,p_email text)
returns jsonb language plpgsql set search_path=public as $$
declare offer recruitment_offers%rowtype;
begin
  select * into offer from recruitment_offers where organization_id=p_org and id=p_offer for update;
  if not found or offer.status<>'accepted' or not exists (
    select 1 from recruitment_candidate_approvals a join candidate_position_members m on m.id=a.member_id
    where a.id=offer.candidate_approval_id and a.organization_id=p_org and m.organization_id=p_org
      and m.position_id=offer.position_id and m.candidate_id=offer.candidate_id and m.stage='offer' and m.deleted_at is null
    for update of m
  ) then raise exception using errcode='P4201', message='Send the PDF from the Offer Letter stage after the candidate accepts the LOI.';
  end if;
  if offer.final_offer_file_name is null or offer.final_offer_pdf_base64 is null then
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
    'positionId',offer.position_id,'fileName',offer.final_offer_file_name,'pdf',offer.final_offer_pdf_base64);
end;
$$;
revoke all on function public.recruitment_claim_final_offer_email(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.recruitment_claim_final_offer_email(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
