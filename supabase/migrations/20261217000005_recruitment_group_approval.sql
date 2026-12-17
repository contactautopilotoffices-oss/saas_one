begin;
-- Reuse the original locked transition (including its stage, expiry, membership and token checks).
alter function public.recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb) rename to recruitment_candidate_single_step;
create function public.recruitment_candidate_step(p_org uuid,p_member uuid,p_latest uuid,p_action text,p_by uuid,p_name text,p_values jsonb)
returns uuid language plpgsql set search_path=public as $$
begin
 if p_action='review' then
   perform 1 from candidate_position_members where id=p_member and organization_id=p_org for update;
   update recruitment_candidate_approvals set reviewer_id=p_by,reviewer_name=p_name
     where organization_id=p_org and member_id=p_member and id=p_latest and state='pending'
       and submitted_by is distinct from p_by and details->'_reviewers' ? p_by::text;
 end if;
 return recruitment_candidate_single_step(p_org,p_member,p_latest,p_action,p_by,p_name,p_values);
end $$;
revoke all on function public.recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb) to service_role;
commit;
