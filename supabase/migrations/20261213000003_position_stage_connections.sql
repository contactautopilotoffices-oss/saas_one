create or replace function public.recruitment_workflow_move_guard() returns trigger language plpgsql set search_path=public as $$
declare
  template_id uuid; plan jsonb; step record; item jsonb; target_kind text; origin integer; target integer; source_key text; passed integer; total integer; routes jsonb;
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
  routes := plan->(origin-1)->'next';
  if routes is not null and origin <> target and target_kind <> 'out' and
     (target_kind = 'rejected' or not (routes ? (plan->(target-1)->>'id'))) then
    raise exception using errcode='P4201',message='Choose a connected stage in this position workflow.';
  end if;
  if target_kind in ('out','rejected') then new.workflow_resume_stage:=source_key; return new; end if;
  new.workflow_resume_stage:=null;
  if origin is null then return new; end if;
  for step in select value,ordinality as n from jsonb_array_elements(plan) with ordinality loop
    if routes is not null then
      if step.n not in (origin,target) then continue; end if;
    elsif step.n<origin or step.n>target then continue;
    end if;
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
