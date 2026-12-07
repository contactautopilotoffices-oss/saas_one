begin;

create or replace function public.recruitment_scrub_extended_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.removed_at is not null then
    new.alternate_phone:=null; new.state:=null; new.willing_to_relocate:=null; new.certifications:='{}';
    new.date_of_birth:=null; new.last_working_day:=null; new.current_ctc:=null; new.expected_ctc:=null;
  end if;
  return new;
end;
$$;

create or replace function public.candidate_scrub_enrichment() returns trigger language plpgsql set search_path=public as $$begin
 if new.removed_at is not null then
  update candidates set profile_data='{}',current_inhand=null,expected_inhand=null,notice_period_days=null,relevant_exp_months=null where id=new.id;
  -- Scrub notes after the removed state is visible to the application trigger.
  update candidate_applications set legacy_notes=null where organization_id=new.organization_id and candidate_id=new.id and legacy_notes is not null;
  delete from candidate_profile_values where organization_id=new.organization_id and candidate_id=new.id;
  delete from candidate_source_resumes where organization_id=new.organization_id and candidate_id=new.id;
  delete from candidate_ingestion_cleanups where organization_id=new.organization_id;
  update candidate_resume_files set status='rejected',extract_status='skipped',resume_text=null,extracted=null,emails='{}',phones='{}',extract_error='Candidate removed' where organization_id=new.organization_id and source_candidate_id=new.id;
 end if;return new;end $$;

create or replace function public.candidate_enrich_application() returns trigger
language plpgsql set search_path=public as $$
declare source text; ref text; note text; begin
 if new.deleted_at is not null then return new;end if;
 -- Privacy removal scrubs application notes after marking the person removed.
 if exists(select 1 from candidates where organization_id=new.organization_id and id=new.candidate_id and removed_at is not null) then return new;end if;
 source:=case when new.sheet_id is null then 'application' else 'sheet' end;ref:=coalesce(new.sheet_id::text,new.id::text);
 perform candidate_enrich(new.organization_id,new.candidate_id,jsonb_build_object('current_inhand',new.current_inhand,'expected_inhand',new.expected_inhand,'notice_period_days',new.notice_period_days,'relevant_exp_months',new.relevant_exp_months),source,ref,coalesce(new.updated_by,new.created_by),false);
 foreach note in array array[new.remark,new.legacy_notes] loop
  if nullif(trim(note),'') is not null and not exists(select 1 from candidate_actions where organization_id=new.organization_id and candidate_id=new.candidate_id and action='remark' and remark=note and meta->>'sourceRef'=ref) then
   insert into candidate_actions(organization_id,candidate_id,application_id,action,remark,meta,created_by) values(new.organization_id,new.candidate_id,new.id,'remark',note,jsonb_build_object('source',source,'sourceRef',ref,'sourceRow',new.source_row,'sourceDate',new.sourcing_date),coalesce(new.updated_by,new.created_by));
  end if;
 end loop;return new;
end $$;

commit;
