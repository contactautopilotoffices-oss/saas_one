begin;

create or replace function recruitment_prepare_profile_offer(p_org uuid,p_member uuid,p_latest uuid,p_by uuid,p_name text,
 p_draft uuid,p_amount numeric,p_letter text,p_joining date,p_hr uuid)
returns jsonb language plpgsql set search_path=public as $$
declare m candidate_position_members%rowtype; a recruitment_candidate_approvals%rowtype;
 o recruitment_offers%rowtype; r recruitment_requisitions%rowtype; lines jsonb; above boolean;
begin
 select * into m from candidate_position_members where organization_id=p_org and id=p_member and deleted_at is null for update;
 select * into a from recruitment_candidate_approvals where organization_id=p_org and member_id=m.id order by created_at desc,id desc limit 1 for update;
 if m.stage is distinct from 'salary_completed' or a.id is null or a.id<>p_latest or a.state<>'approved' or a.salary_response is distinct from 'agreed'
   or (a.details#>>'{_salaryDraft,id}')::uuid is distinct from p_draft or p_amount is distinct from (a.details->>'proposedCtc')::numeric then
   raise exception using errcode='P4201',message='The approved salary changed. Reopen the candidate profile.';
 end if;
 select * into r from recruitment_requisitions where organization_id=p_org and position_id=m.position_id and deleted_at is null and status='approved'
   order by decided_at desc nulls last,id limit 1 for share;
 lines:=coalesce(a.details#>'{_salaryDraft,lines}',a.breakup);
 above:=coalesce(p_amount>r.budget_max_ctc,false);
 select * into o from recruitment_offers where organization_id=p_org and position_id=m.position_id and candidate_id=m.candidate_id
  and (status in ('pending','approved','released','accepted') or candidate_approval_id=a.id)
  order by (candidate_approval_id=a.id) desc nulls last,created_at desc limit 1 for update;
 if o.id is not null and (o.status not in ('pending','approved','rejected') or o.letter_release_started_at>now()-interval '10 minutes') then
   raise exception using errcode='P4201',message='The offer has already been sent or is being delivered.';
 end if;
 if o.candidate_approval_id=a.id and o.profile_approved_revision is not null and o.proposed_ctc=p_amount and o.breakup=lines
   and o.needs_director=above and o.band_max is not distinct from r.budget_max_ctc then
   if o.status='rejected' and o.letter=p_letter and o.joining_date=p_joining then
     raise exception using errcode='P4201',message='Revise the offer before resubmitting for approval.';
   elsif o.status='pending' or (o.status='approved' and o.profile_approved_revision=o.approval_revision) then
     update recruitment_offers set letter=p_letter,joining_date=p_joining where id=o.id;
     return jsonb_build_object('id',o.id,'ready',o.status='approved' and o.profile_approved_revision=o.approval_revision);
   end if;
 end if;
 if p_hr is null or p_hr=p_by or o.created_by=p_hr then raise exception using errcode='P4201',message='Configure an independent HR Head to review this offer.'; end if;
 if o.id is null then
   insert into recruitment_offers(organization_id,candidate_id,application_id,position_id,requisition_id,candidate_approval_id,
    proposed_ctc,band_min,band_max,breakup,joining_date,status,letter,created_by,created_by_name,current_level,current_approver_id,
    level_entered_at,needs_director,profile_approved_revision)
   values(p_org,m.candidate_id,m.application_id,m.position_id,r.id,a.id,p_amount,r.budget_min_ctc,r.budget_max_ctc,lines,p_joining,
    'pending',p_letter,p_by,p_name,'hr_head',p_hr,now(),above,0) returning * into o;
 else
   update recruitment_offers set candidate_approval_id=a.id,application_id=m.application_id,requisition_id=r.id,proposed_ctc=p_amount,
    band_min=r.budget_min_ctc,band_max=r.budget_max_ctc,breakup=lines,joining_date=p_joining,status='pending',letter=p_letter,
    approval_submitted_by=p_by,current_level='hr_head',current_approver_id=p_hr,level_entered_at=now(),needs_director=above,
    approval_revision=approval_revision+1,profile_approved_revision=0,approval_started_at=now(),notices='{}',response_reason=null,
    letter_file_name=null,letter_pdf_base64=null,updated_at=now() where id=o.id returning * into o;
 end if;
 insert into recruitment_offer_events(organization_id,offer_id,action,by_user,by_name) values(p_org,o.id,'proposed',p_by,p_name);
 return jsonb_build_object('id',o.id,'notify',p_hr,'ready',false);
end $$;
revoke all on function recruitment_prepare_profile_offer(uuid,uuid,uuid,uuid,text,uuid,numeric,text,date,uuid) from public,anon,authenticated;
grant execute on function recruitment_prepare_profile_offer(uuid,uuid,uuid,uuid,text,uuid,numeric,text,date,uuid) to service_role;

do $$
declare def text:=pg_get_functiondef('recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb)'::regprocedure);
 start_at integer:=strpos(def,'  elsif p_action=''loi'''); end_at integer;
begin
 if start_at=0 and strpos(def,'''loi''')=0 then return; end if;
 end_at:=strpos(substr(def,start_at),'  else raise exception using errcode=''P4201'', message=''This action is unavailable');
 if start_at=0 or end_at=0 then raise exception 'Cannot locate the old LOI approval path'; end if;
 execute substr(def,1,start_at-1)||substr(def,start_at+end_at-1);
end $$;

create or replace function recruitment_invalidate_profile_offer() returns trigger language plpgsql set search_path=public as $$
begin
 update recruitment_offers set profile_approved_revision=null,approval_revision=approval_revision+1 where candidate_approval_id=new.id
   and status in ('pending','approved','rejected');
 return new;
end $$;
create or replace trigger recruitment_salary_changed after update of details on recruitment_candidate_approvals for each row
 when ((new.details#>'{_salaryDraft,lines}') is distinct from (old.details#>'{_salaryDraft,lines}')) execute function recruitment_invalidate_profile_offer();

create or replace function recruitment_require_offer_revision() returns trigger language plpgsql set search_path=public as $$
begin
 if old.status<>'approved' or new.profile_approved_revision is distinct from new.approval_revision
   or (not new.needs_director and exists(select from recruitment_requisitions where organization_id=new.organization_id and position_id=new.position_id
      and status='approved' and deleted_at is null and budget_max_ctc<new.proposed_ctc)) then
   raise exception using errcode='P4201',message='Complete offer approval for this salary before sending.';
 end if;
 return new;
end $$;
create or replace trigger recruitment_profile_offer_revision before update on recruitment_offers for each row when
 (new.candidate_approval_id is not null and ((new.letter_release_started_at is not null and old.letter_release_started_at is distinct from new.letter_release_started_at)
 or (new.status='released' and old.status is distinct from new.status))) execute function recruitment_require_offer_revision();
notify pgrst,'reload schema';
commit;
