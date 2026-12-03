begin;

create function public.recruitment_save_application_with_resume(
  p_link uuid, p_id uuid, p_previous uuid, p_response_key uuid, p_allow_edits boolean,
  p_profile jsonb, p_facts jsonb, p_submission jsonb, p_resume_sha text, p_resume_size integer
) returns jsonb language plpgsql set search_path=public as $$
declare
  saved jsonb;
  submission recruitment_applications%rowtype;
  position_title text;
  extension text;
  name text;
  file_id uuid;
begin
  saved := recruitment_save_application(p_link,p_id,p_previous,p_response_key,p_allow_edits,p_profile,p_facts,p_submission);
  if saved ? 'reviewId' or p_resume_sha is null then return saved; end if;

  select * into strict submission from recruitment_applications where id=p_id;
  extension := substring(submission.resume_path from '\.(pdf|docx?)$');
  if extension is null or submission.resume_path is distinct from 'applications/'||submission.organization_id||'/'||p_id||'.'||extension
    or p_resume_sha !~ '^[a-f0-9]{64}$' or p_resume_size is null or p_resume_size not between 1 and 4194304 then
    raise exception 'Invalid application resume';
  end if;
  name := coalesce(nullif(btrim(submission.resume_name),''),'Resume');
  if lower(right(name,length(extension)+1)) <> '.'||extension then name := left(name,195)||'.'||extension; end if;
  select title into position_title from candidate_positions where organization_id=submission.organization_id and id=submission.position_id;

  -- The application's private object is already uploaded. Register it and the submission in one transaction.
  insert into candidate_resume_files (organization_id,sha256,file_name,file_type,file_size,storage_path,status,
    candidate_id,match_reason,matched_at,device_label,sourced_role)
  values (submission.organization_id,p_resume_sha,name,
    case extension when 'pdf' then 'application/pdf' when 'doc' then 'application/msword'
      else 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' end,p_resume_size,submission.resume_path,'ready',
    submission.candidate_id,'manual',submission.created_at,'Job application',position_title)
  on conflict (organization_id,sha256) do nothing returning id into file_id;
  if file_id is null and exists (select 1 from candidate_resume_files where organization_id=submission.organization_id
    and sha256=p_resume_sha and candidate_id is distinct from submission.candidate_id) then
    insert into candidate_actions (organization_id,candidate_id,application_id,position_id,action,to_value,meta)
    values (submission.organization_id,submission.candidate_id,submission.application_id,submission.position_id,'remark',
      'Application résumé needs review',jsonb_build_object('kind','application_resume_review','applicationFormId',p_id));
  end if;
  return saved;
end;
$$;

revoke all on function public.recruitment_save_application_with_resume(uuid,uuid,uuid,uuid,boolean,jsonb,jsonb,jsonb,text,integer) from public,anon,authenticated;
grant execute on function public.recruitment_save_application_with_resume(uuid,uuid,uuid,uuid,boolean,jsonb,jsonb,jsonb,text,integer) to service_role;

do $$ declare name text; definition text; begin
  foreach name in array array['candidate_records','candidate_filter_records'] loop
    definition := rtrim(pg_get_viewdef(('public.'||name)::regclass,true), E'; \n');
    execute format('create or replace view public.%I with (security_invoker=true) as select r.*, exists (
      select 1 from public.recruitment_applications a where a.organization_id=r.organization_id and a.candidate_id=r.candidate_id
      ) as has_job_application from (%s) r',name,definition);
  end loop;
end $$;

notify pgrst,'reload schema';
commit;
