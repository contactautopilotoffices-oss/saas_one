begin;
create or replace function recruitment_offer_declined() returns trigger language plpgsql security definer set search_path=public as $$
declare member record; actor_name text; note text;
begin
 if new.status<>'declined' or old.status='declined' then return new; end if;
 if nullif(trim(new.response_reason),'') is null then raise exception 'Record the reason the offer was declined'; end if;
 note:='Offer declined: '||new.response_reason;
 select full_name into actor_name from users where id=new.updated_by;
 update candidate_applications set status='others',remark=note,updated_by=new.updated_by,updated_at=now()
 where organization_id=new.organization_id and id=new.application_id and candidate_id=new.candidate_id and deleted_at is null;
 for member in select id,stage from candidate_position_members where organization_id=new.organization_id and candidate_id=new.candidate_id and position_id=new.position_id and deleted_at is null for update loop
  update candidate_position_members set stage='backout',remark=note,stage_changed_at=now(),stage_changed_by=new.updated_by,updated_by=new.updated_by,updated_at=now() where id=member.id;
  insert into candidate_actions(organization_id,candidate_id,application_id,position_id,action,from_value,to_value,remark,meta,created_by,created_by_name)
  values(new.organization_id,new.candidate_id,new.application_id,new.position_id,'stage_change',member.stage,'Backout',note,jsonb_build_object('kind','offer_declined','offerId',new.id,'stage','backout','stageKind','out'),new.updated_by,coalesce(actor_name,'Candidate response'));
 end loop;
 return new;
end $$;
drop trigger if exists recruitment_offer_declined on recruitment_offers;
create trigger recruitment_offer_declined after update of status on recruitment_offers for each row execute function recruitment_offer_declined();
notify pgrst,'reload schema';
commit;
