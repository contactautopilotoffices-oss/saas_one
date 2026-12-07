begin;
alter table candidate_applications drop constraint candidate_applications_status_check;
alter table candidate_applications add constraint candidate_applications_status_check check
 (status in ('new','in_process','shortlisted','interview','on_hold','not_responding','rejected','joined','others','offered','declined'));

create or replace function recruitment_offer_declined() returns trigger language plpgsql security definer set search_path=public as $$
declare member record; actor_name text; note text;
begin
 if new.status='released' and old.status is distinct from new.status then
   update candidate_applications set status='offered',updated_by=new.updated_by,updated_at=now()
     where organization_id=new.organization_id and id=new.application_id and candidate_id=new.candidate_id and deleted_at is null;
 end if;
 if new.status<>'declined' or old.status='declined' then return new; end if;
 if nullif(trim(new.response_reason),'') is null then raise exception 'Record the reason the offer was declined'; end if;
 note:='Offer declined: '||new.response_reason;
 select full_name into actor_name from users where id=new.updated_by;
 update candidate_applications set status='declined',remark=note,updated_by=new.updated_by,updated_at=now()
 where organization_id=new.organization_id and id=new.application_id and candidate_id=new.candidate_id and deleted_at is null;
 for member in select id,stage from candidate_position_members where organization_id=new.organization_id and candidate_id=new.candidate_id and position_id=new.position_id and deleted_at is null for update loop
  update candidate_position_members set stage='backout',remark=note,stage_changed_at=now(),stage_changed_by=new.updated_by,updated_by=new.updated_by,updated_at=now() where id=member.id;
  insert into candidate_actions(organization_id,candidate_id,application_id,position_id,action,from_value,to_value,remark,meta,created_by,created_by_name)
  values(new.organization_id,new.candidate_id,new.application_id,new.position_id,'stage_change',member.stage,'Backout',note,jsonb_build_object('kind','offer_declined','offerId',new.id,'stage','backout','stageKind','out'),new.updated_by,coalesce(actor_name,'Candidate response'));
 end loop;
 return new;
end $$;

with latest as (
 select distinct on (organization_id,application_id) * from recruitment_offers
 where application_id is not null order by organization_id,application_id,updated_at desc,id desc
)
update candidate_applications a set status=case when o.status='released' then 'offered' else 'declined' end
from latest o where a.id=o.application_id and a.organization_id=o.organization_id and a.candidate_id=o.candidate_id and a.deleted_at is null
 and ((o.status='released' and a.status in ('new','in_process','shortlisted','interview') and not exists (
 select 1 from candidate_actions h where h.application_id=a.id and h.action='status_change' and h.created_at>o.released_at))
 or (o.status='declined' and a.status='others' and a.remark='Offer declined: '||o.response_reason));

do $$
declare def text := pg_get_functiondef('recruitment_org_people(uuid)'::regprocedure);
begin
 execute replace(def, '(''hr'',''hr_head'',''hr_manager'',''hr_ops'',''recruiter'',''tech'')', '(''hr_head'',''hr_manager'')');
end $$;
create function recruitment_reject_application(p_org uuid,p_id uuid,p_by uuid,p_name text,p_reason text)
returns void language plpgsql set search_path=public as $$
declare app candidate_applications%rowtype;
begin
 if nullif(trim(p_reason),'') is null then raise exception 'Give a reason for rejecting this candidate'; end if;
 select * into strict app from candidate_applications where organization_id=p_org and id=p_id and deleted_at is null for update;
 if app.status='rejected' then return; end if;
 update candidate_applications set status='rejected',updated_by=p_by,updated_at=now() where id=app.id;
 insert into candidate_actions(organization_id,candidate_id,application_id,action,from_value,to_value,remark,created_by,created_by_name)
 values(p_org,app.candidate_id,app.id,'status_change',app.status,'rejected',trim(p_reason),p_by,p_name);
end $$;
revoke all on function recruitment_reject_application(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function recruitment_reject_application(uuid,uuid,uuid,text,text) to service_role;
create function recruitment_record_initial_rejection() returns trigger language plpgsql set search_path=public as $$
begin
 insert into candidate_actions(organization_id,candidate_id,application_id,action,to_value,remark,created_by)
 values(new.organization_id,new.candidate_id,new.id,'status_change','rejected',new.remark,new.created_by);
 return new;
end $$;
create trigger recruitment_initial_rejection after insert on candidate_applications for each row when
 (new.status='rejected' and new.sheet_id is null and new.remark is not null and new.created_by is not null)
 execute function recruitment_record_initial_rejection();

create unique index recruitment_reminder_attempt on recruitment_message_log(organization_id, source_ref) where kind='interview_reminder' and channel='whatsapp';
create function recruitment_claim_interview_reminder(p_org uuid,p_id uuid,p_at timestamptz,p_phone text,p_template text,p_content text)
returns uuid language plpgsql set search_path=public as $$
declare i recruitment_interviews%rowtype; ref text; previous text; result uuid;
begin
 select * into i from recruitment_interviews where organization_id=p_org and id=p_id and at=p_at and status='scheduled'
   and wa_reminded_at is null and rsvp is distinct from 'no' for update;
 if not found then return null; end if;
 ref:=p_id::text||'/'||extract(epoch from p_at)::text||'/';
 select status into previous from recruitment_message_log where organization_id=p_org and source_ref=ref||'1' and kind='interview_reminder';
 if found and previous<>'failed' then return null; end if;
 insert into recruitment_message_log(organization_id,candidate_id,channel,kind,subject,recipient,template_id,content,source_ref,status,sent_by_name)
 values(p_org,i.candidate_id,'whatsapp','interview_reminder',case when previous is null then 'Interview reminder' else 'Interview reminder (retry)' end,
 p_phone,p_template,p_content,ref||case when previous is null then '1' else '2' end,'pending','System') on conflict do nothing returning id into result;
 return result;
end $$;
revoke all on function recruitment_claim_interview_reminder(uuid,uuid,timestamptz,text,text,text) from public,anon,authenticated;
grant execute on function recruitment_claim_interview_reminder(uuid,uuid,timestamptz,text,text,text) to service_role;

alter table recruitment_offers add column if not exists profile_approved_revision integer;
alter table recruitment_offers add column if not exists director_decision text check (director_decision in ('approve','reject','revise'));
create table if not exists recruitment_director_notices(
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references organizations(id) on delete cascade,
 offer_id uuid not null references recruitment_offers(id) on delete cascade, revision integer not null,
 user_id uuid not null references users(id) on delete cascade, channel text not null check(channel in ('email','whatsapp')),
 message text not null, status text not null default 'queued' check(status in ('queued','sending','sent','failed','unknown','cancelled')), error text,
 last_attempt_at timestamptz, unique(offer_id,revision,user_id,channel)
);
alter table recruitment_director_notices enable row level security;
grant select,update,insert on recruitment_director_notices to service_role;
create or replace function recruitment_claim_director_notice(p_org uuid,p_id uuid) returns boolean
language sql set search_path=public as $$
 update recruitment_director_notices n set status=case when exists(
   select 1 from recruitment_internal_roles(p_org,n.user_id) where role in ('hr','hr_head','hr_manager','hr_ops','recruiter')
 ) then 'sending' else 'cancelled' end, last_attempt_at=now()
 where n.id=p_id and n.organization_id=p_org and n.status in ('queued','failed')
 returning n.status='sending';
$$;
revoke all on function recruitment_claim_director_notice(uuid,uuid) from public,anon,authenticated;
grant execute on function recruitment_claim_director_notice(uuid,uuid) to service_role;
create or replace function recruitment_queue_director_notices() returns trigger language plpgsql set search_path=public as $$
declare message text;
begin
 select concat('The Director ',case new.director_decision when 'approve' then 'approved' when 'revise' then 'requested changes to' else 'rejected' end,
   ' the offer for ',c.full_name,' (',p.title,').',case when new.director_decision<>'approve' then ' '||new.response_reason end)
 into message from candidates c left join candidate_positions p on p.id=new.position_id where c.id=new.candidate_id;
 insert into recruitment_director_notices(organization_id,offer_id,revision,user_id,channel,message)
 select distinct new.organization_id,new.id,new.approval_revision,m.user_id,ch,message
 from recruitment_internal_roles(new.organization_id,null) m cross join unnest(array['email','whatsapp']) ch
 where m.role in ('hr','hr_head','hr_manager','hr_ops','recruiter') on conflict do nothing;
 return new;
end $$;
create or replace trigger recruitment_director_decided after update on recruitment_offers for each row when
 (old.status='pending' and old.current_level='director' and new.status in ('approved','rejected') and new.director_decision is not null)
 execute function recruitment_queue_director_notices();
notify pgrst,'reload schema';
commit;
