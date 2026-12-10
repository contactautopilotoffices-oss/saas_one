begin;
create table public.recruitment_pipeline_workflows (
  id uuid primary key default gen_random_uuid(), organization_id uuid not null references public.organizations(id),
  family uuid not null default gen_random_uuid(), revision integer not null default 1, name text not null check(length(btrim(name)) between 1 and 80),
  steps jsonb not null check(jsonb_typeof(steps)='array'), created_by uuid not null references public.users(id),
  created_at timestamptz not null default now(), unique(organization_id,family,revision), unique(organization_id,id)
);
create unique index recruitment_workflow_names on public.recruitment_pipeline_workflows(organization_id,lower(name)) where revision=1;
alter table public.recruitment_pipeline_workflows enable row level security;
revoke all on public.recruitment_pipeline_workflows from anon,authenticated;
grant select,insert on public.recruitment_pipeline_workflows to service_role;
alter table public.candidate_positions add column pipeline_workflow_id uuid,
  add foreign key(organization_id,pipeline_workflow_id) references public.recruitment_pipeline_workflows(organization_id,id);
alter table public.candidate_position_members add column workflow_results jsonb not null default '{}', add column workflow_resume_stage text;

create function public.recruitment_workflow_move_guard() returns trigger language plpgsql set search_path=public as $$
declare
  template_id uuid; plan jsonb; step record; item jsonb; target_kind text; origin integer; target integer; source_key text; passed integer; total integer;
begin
  select pipeline_workflow_id into template_id from candidate_positions where id=new.position_id and organization_id=new.organization_id for share;
  if template_id is null then return new; end if;
  select steps into strict plan from recruitment_pipeline_workflows where id=template_id and organization_id=new.organization_id;
  if tg_op='UPDATE' then source_key:=coalesce(old.workflow_resume_stage,old.stage); end if;
  for step in select value,ordinality as n from jsonb_array_elements(plan) with ordinality loop
    for item in select value from jsonb_array_elements(step.value->'statuses') loop
      if item->>'key'=source_key then origin:=step.n; end if;
      if item->>'key'=new.stage then target:=step.n; target_kind:=item->>'kind'; end if;
    end loop;
  end loop;
  if target is null then raise exception using errcode='P4201',message='This status is not in the position workflow. Refresh the pipeline.'; end if;
  if tg_op='INSERT' then
    if target=1 or target_kind in ('out','rejected') then return new; end if;
    origin:=1;
  end if;
  if target_kind in ('out','rejected') then new.workflow_resume_stage:=source_key; return new; end if;
  new.workflow_resume_stage:=null;
  if origin is null then return new; end if;
  for step in select value,ordinality as n from jsonb_array_elements(plan) with ordinality loop
    if step.n<origin or step.n>target then continue; end if;
    if step.n=target and (target_kind<>'selected' or (origin<>target and not exists (
      select 1 from jsonb_array_elements(step.value->'statuses') s where s->>'kind' in ('active','neutral')
    ))) then continue; end if;
    select count(*),count(*) filter(where new.workflow_results->>(a->>'id')='Passed') into total,passed
      from jsonb_array_elements(step.value->'activities') a;
    if total>0 and (passed=0 or (step.value->>'rule'='all' and passed<total)) then
      raise exception using errcode='P4201',message=format('Complete %s before advancing (%s).',step.value->>'name',
        case step.value->>'rule' when 'any' then 'pass any one activity' else 'pass all activities' end);
    end if;
  end loop;
  return new;
end $$;
create trigger recruitment_workflow_guard_insert before insert on public.candidate_position_members for each row execute function public.recruitment_workflow_move_guard();
create trigger recruitment_workflow_guard_move before update of stage on public.candidate_position_members for each row when (new.stage is distinct from old.stage) execute function public.recruitment_workflow_move_guard();

create function public.recruitment_apply_pipeline_workflow(p_org uuid,p_position uuid,p_expected uuid,p_template uuid,p_default jsonb,p_moves jsonb,p_by uuid)
returns void language plpgsql set search_path=public as $$
declare pos candidate_positions%rowtype; plan jsonb; m record; dest text; changed integer:=0; label text; source_name text;
begin
  select * into pos from candidate_positions where id=p_position and organization_id=p_org and deleted_at is null and status='open' for update;
  if not found or pos.pipeline_workflow_id is distinct from p_expected then raise exception using errcode='P4201',message='The position or its workflow changed. Refresh before applying.'; end if;
  if p_template is null then plan:=p_default; else
    select steps into strict plan from recruitment_pipeline_workflows where id=p_template and organization_id=p_org;
  end if;
  update candidate_positions set pipeline_workflow_id=p_template,updated_at=now(),updated_by=p_by where id=p_position;
  for m in select * from candidate_position_members where organization_id=p_org and position_id=p_position and deleted_at is null order by id for update loop
    if exists(select 1 from jsonb_array_elements(plan) g,jsonb_array_elements(g->'statuses') s where s->>'key'=m.stage) then continue; end if;
    dest:=p_moves->m.id::text->>'to';
    if (p_moves->m.id::text->>'from') is distinct from m.stage or dest is null then
      raise exception using errcode='P4201',message='A candidate needs a destination. Refresh and review the affected candidates.';
    end if;
    select s->>'name' into label from jsonb_array_elements(plan) g,jsonb_array_elements(g->'statuses') s where s->>'key'=dest
      and s->>'kind' in ('active','out','neutral') and not exists(select 1 from jsonb_array_elements(g->'statuses') t
        where t->>'key' in ('salary_pending','salary_completed','pending_approval','approval_granted','offer','joined'));
    if label is null then raise exception using errcode='P4201',message='Choose an active round or out-of-flow status as the destination.'; end if;
    select s->>'name' into source_name from recruitment_pipeline_workflows w,jsonb_array_elements(w.steps) g,jsonb_array_elements(g->'statuses') s where w.id=p_expected and s->>'key'=m.stage;
    update candidate_position_members set stage=dest,updated_at=now(),updated_by=p_by,stage_changed_at=now(),stage_changed_by=p_by where id=m.id;
    insert into candidate_actions(organization_id,candidate_id,application_id,position_id,action,from_value,to_value,remark,created_by,meta)
      values(p_org,m.candidate_id,m.application_id,p_position,'stage_change',coalesce(source_name,m.stage),label,'Position workflow changed',p_by,jsonb_build_object('kind','pipeline_workflow','stage',dest));
    changed:=changed+1;
  end loop;
  if changed<>(select count(*) from jsonb_object_keys(p_moves)) then raise exception using errcode='P4201',message='The affected candidates changed. Refresh the pipeline.'; end if;
end $$;

create function public.recruitment_review_pipeline_activity(p_org uuid,p_position uuid,p_member uuid,p_workflow uuid,p_stage text,p_activity uuid,p_expected text,p_result text,p_by uuid)
returns void language plpgsql set search_path=public as $$
declare plan_id uuid; m candidate_position_members%rowtype; activity jsonb;
begin
  select pipeline_workflow_id into plan_id from candidate_positions where organization_id=p_org and id=p_position and deleted_at is null and status='open' for share;
  if plan_id is null or plan_id<>p_workflow then raise exception using errcode='P4201',message='The workflow changed. Refresh before recording a result.'; end if;
  select * into m from candidate_position_members where organization_id=p_org and position_id=p_position and id=p_member and deleted_at is null for update;
  if not found or m.stage<>p_stage or coalesce(m.workflow_results->>p_activity::text,'Pending') is distinct from p_expected then
    raise exception using errcode='P4201',message='The stage or activity result changed. Refresh and review it again.'; end if;
  select a into activity from recruitment_pipeline_workflows w,jsonb_array_elements(w.steps) g,jsonb_array_elements(g->'activities') a
    where w.id=plan_id and a->>'id'=p_activity::text and exists(select 1 from jsonb_array_elements(g->'statuses') s where s->>'key'=m.stage);
  if activity is null or p_result not in ('Pending','Passed','Failed','Submitted') or (p_result='Submitted' and activity->>'type'<>'Assignment') then
    raise exception using errcode='P4201',message='Choose a valid outcome for an activity in this stage.'; end if;
  update candidate_position_members set workflow_results=jsonb_set(workflow_results,array[p_activity::text],to_jsonb(p_result)),updated_at=now(),updated_by=p_by where id=p_member;
  insert into candidate_actions(organization_id,candidate_id,application_id,position_id,action,to_value,created_by,meta)
    values(p_org,m.candidate_id,m.application_id,p_position,'remark',format('%s: %s',activity->>'name',p_result),p_by,
      jsonb_build_object('kind','pipeline_activity','workflow',plan_id,'activity',p_activity,'stage',p_stage,'previous',p_expected));
end $$;
revoke all on function public.recruitment_apply_pipeline_workflow(uuid,uuid,uuid,uuid,jsonb,jsonb,uuid), public.recruitment_review_pipeline_activity(uuid,uuid,uuid,uuid,text,uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function public.recruitment_apply_pipeline_workflow(uuid,uuid,uuid,uuid,jsonb,jsonb,uuid), public.recruitment_review_pipeline_activity(uuid,uuid,uuid,uuid,text,uuid,text,text,uuid) to service_role;
-- For an assigned workflow, screening is required only when the workflow includes screening.
create or replace function public.recruitment_guard_screening() returns trigger language plpgsql set search_path=public as $$
declare plan jsonb;
begin
  if new.stage in ('sourced','screening_pending','screening','backout','on_hold','not_responding','already_sourced','rejected','withdrawn') or new.stage like '%_reject'
    or exists(select 1 from recruitment_stages where organization_id=new.organization_id and key=new.stage and kind in ('out','rejected','hold')) then return new; end if;
  select w.steps into plan from candidate_positions p join recruitment_pipeline_workflows w on w.id=p.pipeline_workflow_id
    where p.id=new.position_id and p.organization_id=new.organization_id;
  if plan is not null and (
    not exists(select 1 from jsonb_array_elements(plan) g, jsonb_array_elements(g->'statuses') s where s->>'key' in ('screening','screening_pending'))
    or exists(select 1 from jsonb_array_elements(plan) g, jsonb_array_elements(g->'statuses') s where s->>'key'=new.stage and s->>'kind' in ('out','rejected'))
  ) then return new; end if;
  raise exception using errcode='P4201',message='Mark screening complete in Calls before moving this candidate forward.';
end $$;
notify pgrst,'reload schema';
commit;
