begin;
create table public.recruitment_vendor_jobs (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
 position_id uuid not null references public.candidate_positions(id), email text not null check(email=lower(trim(email))),
 agency text not null, shared_jd text not null, vendor_user_id uuid references auth.users(id),
 active boolean not null default true, updated_by uuid not null references auth.users(id), updated_at timestamptz not null default now(),
 unique(organization_id,position_id,email)
);
create index recruitment_vendor_jobs_email on public.recruitment_vendor_jobs(email) where active;
create table public.recruitment_vendor_submissions (
 id uuid primary key, job_id uuid not null references public.recruitment_vendor_jobs(id), vendor_user_id uuid not null references auth.users(id),
 name text not null, email text not null, sha text not null, member_id uuid references public.candidate_position_members(id) on delete set null,
 resume_path text, created_at timestamptz not null default now(), unique(job_id,email)
);
alter table public.recruitment_vendor_jobs enable row level security;
alter table public.recruitment_vendor_submissions enable row level security;
revoke all on public.recruitment_vendor_jobs,public.recruitment_vendor_submissions from public,anon,authenticated;
grant select,insert,update on public.recruitment_vendor_jobs,public.recruitment_vendor_submissions to service_role;

create function public.recruitment_vendor_portal(p_user uuid,p_email text) returns jsonb language sql stable set search_path=public as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'title',p.title,'department',p.department,'location',p.location,
 'jd',j.shared_jd,'open',p.status='open','agency',j.agency,'submissions',(
 select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',v.name,'at',v.created_at,
 'stage',case when m.deleted_at is not null then 'Closed' else coalesce(s.name,initcap(replace(m.stage,'_',' ')),'Received') end) order by v.created_at desc),'[]')
 from recruitment_vendor_submissions v left join candidate_position_members m on m.id=v.member_id and m.organization_id=j.organization_id and m.position_id=p.id
 left join recruitment_stages s on s.organization_id=j.organization_id and s.key=m.stage and s.deleted_at is null
 where v.job_id=j.id and v.vendor_user_id=p_user)) order by p.title),'[]')
 from recruitment_vendor_jobs j join candidate_positions p on p.id=j.position_id and p.organization_id=j.organization_id and p.deleted_at is null
 where j.active and j.email=p_email and (j.vendor_user_id is null or j.vendor_user_id=p_user)
$$;

create function public.recruitment_vendor_submit(p_job uuid,p_user uuid,p_email text,p_id uuid,p_profile jsonb,p_sha text,
 p_name text,p_type text,p_size integer,p_stage text) returns jsonb language plpgsql set search_path=public as $$
declare job recruitment_vendor_jobs%rowtype; pos candidate_positions%rowtype; receipt recruitment_vendor_submissions%rowtype;
 identity_result jsonb; person uuid; application uuid; member uuid; resume uuid; object_path text; email_key text:=p_profile->>'email_key';
begin
 select * into job from recruitment_vendor_jobs where id=p_job and email=p_email and active
 and (vendor_user_id is null or vendor_user_id=p_user) for update;
 if not found then raise exception using errcode='42501',message='Role is unavailable';end if;
 select * into pos from candidate_positions where id=job.position_id and organization_id=job.organization_id and deleted_at is null for share;
 if not found or pos.status<>'open' then raise exception using errcode='P0002',message='Role is closed';end if;
 if length(trim(coalesce(p_profile->>'full_name',''))) not between 1 and 120 or nullif(email_key,'') is null or
 p_sha !~ '^[a-f0-9]{64}$' or p_type not in ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document')
 or p_size not between 1 and 4194304 then raise exception 'Invalid submission';end if;
 object_path:='vendor/'||job.organization_id||'/'||job.id||'/'||p_user||'/'||p_id||'/'||p_sha||case when p_type='application/pdf' then '.pdf' else '.docx' end;
 select * into receipt from recruitment_vendor_submissions where job_id=job.id and (id=p_id or email=email_key) and vendor_user_id=p_user limit 1;
 if found then return jsonb_build_object('keep',coalesce(receipt.resume_path=object_path,false));end if;
 update recruitment_vendor_jobs set vendor_user_id=p_user where id=job.id and vendor_user_id is null;
 insert into recruitment_vendor_submissions(id,job_id,vendor_user_id,name,email,sha) values(p_id,job.id,p_user,p_profile->>'full_name',email_key,p_sha);
 -- Never let a second source claim the first source's stage, or reveal a suppressed candidate.
 perform pg_advisory_xact_lock(hashtextextended('candidate-identity:'||job.organization_id::text,0));
 if exists(select 1 from candidate_identity_matches(job.organization_id,p_profile) match_id join candidates c on c.id=match_id
 where c.removed_at is not null or c.do_not_contact_at is not null or c.blacklisted_at is not null or c.consent_status='archived'
 or exists(select 1 from candidate_position_members m where m.organization_id=job.organization_id and m.position_id=pos.id and m.candidate_id=c.id and m.deleted_at is null))
 then return jsonb_build_object('keep',false);end if;
 identity_result:=candidate_resolve_identity(job.organization_id,p_profile,p_user,'consultant',p_id::text);
 person:=(identity_result->>'candidateId')::uuid;
 insert into candidate_resume_files(organization_id,sha256,file_name,file_type,file_size,storage_path,status,candidate_id,device_label,sourced_role,uploaded_by)
 values(job.organization_id,p_sha,p_name,p_type,p_size,object_path,'ready',person,'Consultant · '||job.agency,pos.title,p_user)
 on conflict(organization_id,sha256) do nothing returning id into resume;
 if resume is not null then update recruitment_vendor_submissions set resume_path=object_path where id=p_id;end if;
 if person is not null then
   if not coalesce((identity_result->>'matchedExisting')::boolean,false) then
     update candidates set consent_status='verified',consent_at=now(),consent_basis='Consultant submission',consent_evidence='Candidate permission confirmed by '||job.agency where id=person;
   end if;
   insert into candidate_applications(organization_id,candidate_id,candidate_source,sourcing_date,role)
   values(job.organization_id,person,'Consultant · '||job.agency,current_date,pos.title) returning id into application;
   insert into candidate_position_members(organization_id,position_id,candidate_id,application_id,stage,added_by,stage_changed_by)
   values(job.organization_id,pos.id,person,application,p_stage,p_user,p_user)
   on conflict(position_id,candidate_id) where deleted_at is null do nothing returning id into member;
   update recruitment_vendor_submissions set member_id=member where id=p_id;
   insert into candidate_actions(organization_id,candidate_id,application_id,position_id,action,to_value,created_by,created_by_name,meta)
   values(job.organization_id,person,application,pos.id,case when member is null then 'remark' else 'added_to_position' end,
   'Submitted by '||job.agency,p_user,job.agency,jsonb_build_object('kind','vendor_submission','submissionId',p_id));
 end if;
 return jsonb_build_object('keep',resume is not null);
end $$;
revoke all on function public.recruitment_vendor_portal(uuid,text),public.recruitment_vendor_submit(uuid,uuid,text,uuid,jsonb,text,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.recruitment_vendor_portal(uuid,text),public.recruitment_vendor_submit(uuid,uuid,text,uuid,jsonb,text,text,text,integer,text) to service_role;
notify pgrst,'reload schema';
commit;
