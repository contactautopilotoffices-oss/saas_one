begin;

create table public.hr_exit_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  config jsonb not null
);

create table public.hr_exit_cases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  employee_profile_id uuid not null references public.employee_profiles(id) on delete cascade,
  employee_user_id uuid references public.users(id) on delete set null,
  employee_name text not null,
  employee_code text not null,
  manager_user_id uuid references public.users(id) on delete set null,
  source text not null check (source in ('resignation', 'administrative')),
  status text not null check (status in ('pending', 'declined', 'active', 'relieved')),
  resignation jsonb,
  submitted_on date not null default ((now() at time zone 'Asia/Kolkata')::date),
  decision_note text,
  decided_by uuid references public.users(id) on delete set null,
  decided_at timestamptz,
  reason text,
  last_working_day date,
  notice_type text check (notice_type in ('full', 'manual', 'waiver', 'buyout')),
  notice_days integer check (notice_days between 0 and 365),
  waived_days integer check (waived_days between 0 and 365),
  buyout_paise bigint check (buyout_paise >= 0),
  access_through date,
  access_approved_by uuid references public.users(id) on delete set null,
  access_revoked_at timestamptz,
  access_error text,
  settled_at timestamptz,
  relieved_at timestamptz,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  revision integer not null default 0
);

create unique index hr_exit_one_open_case on public.hr_exit_cases (employee_profile_id) where status in ('pending', 'active');
create index hr_exit_cases_org on public.hr_exit_cases (organization_id, created_at desc);
create index hr_exit_access_due on public.hr_exit_cases (access_through)
  where status = 'active' and access_approved_by is not null and access_revoked_at is null and access_error is null;

create table public.hr_exit_tasks (
  id uuid primary key default gen_random_uuid(),
  exit_id uuid not null references public.hr_exit_cases(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('clearance', 'handover', 'asset', 'feedback', 'letter')),
  label text not null,
  assignee_id uuid references public.users(id) on delete set null,
  report_id uuid references public.employee_profiles(id) on delete set null,
  notify_on date not null,
  due_on date not null check (due_on >= notify_on),
  questions jsonb not null default '[]',
  file_path text,
  file_name text,
  signed_path text,
  signed_name text,
  result jsonb,
  completed_by uuid references public.users(id) on delete set null,
  completed_at timestamptz,
  notified_at timestamptz,
  released_at timestamptz,
  cancelled_at timestamptz,
  error text,
  created_at timestamptz not null default now()
);

create index hr_exit_tasks_case on public.hr_exit_tasks (exit_id);
create index hr_exit_tasks_assignee on public.hr_exit_tasks (organization_id, assignee_id);
create unique index hr_exit_one_report_handover on public.hr_exit_tasks (exit_id, report_id) where cancelled_at is null and report_id is not null;
create index hr_exit_tasks_due on public.hr_exit_tasks (notify_on) where cancelled_at is null and completed_at is null;

alter table public.hr_exit_settings enable row level security;
alter table public.hr_exit_cases enable row level security;
alter table public.hr_exit_tasks enable row level security;
revoke all on public.hr_exit_settings, public.hr_exit_cases, public.hr_exit_tasks from public, anon, authenticated;
grant select, insert, update on public.hr_exit_settings to service_role;
grant select on public.hr_exit_cases, public.hr_exit_tasks to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hr-exit-letters', 'hr-exit-letters', false, 3500000, array['application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do nothing;

create function public.hr_exit_member(p_org uuid, p_user uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from users u where u.id = p_user and u.deleted_at is null and (
      exists (select 1 from organization_memberships m where m.user_id = u.id and m.organization_id = p_org
        and m.is_active is not false and lower(m.role::text) not in ('client','resident') and m.role::text !~* 'tenant|vendor')
      or exists (select 1 from property_memberships m join properties p on p.id = m.property_id
        where m.user_id = u.id and p.organization_id = p_org and m.is_active is not false
          and lower(m.role::text) not in ('client','resident') and m.role::text !~* 'tenant|vendor')
    )
  )
$$;

create function public.hr_exit_access_admin(p_org uuid, p_user uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from users u where u.id = p_user and u.deleted_at is null and (
    u.is_master_admin or exists (select 1 from organization_memberships m where m.user_id = u.id and m.organization_id = p_org
      and m.is_active and m.role::text in ('org_super_admin', 'ops_super_admin', 'admin', 'owner'))
  ))
$$;

create function public.hr_exit_notify(p_id uuid, p_org uuid, p_user uuid, p_exit uuid, p_tab text, p_title text, p_message text)
returns void language sql set search_path = public, pg_temp as $$
  insert into notifications (id, organization_id, property_id, user_id, notification_type, title, message, deep_link)
  values (p_id, p_org, (select id from properties where organization_id = p_org order by id limit 1),
    p_user, 'HR_EXIT', p_title, p_message, '/' || p_org || '/exit-management?tab=' || p_tab || '&case=' || p_exit)
  on conflict (id) do nothing
$$;

create function public.hr_exit_write(p_org uuid, p_actor uuid, p_admin boolean, p_input jsonb)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  op text := p_input->>'action';
  today date := (now() at time zone 'Asia/Kolkata')::date;
  case_id uuid := (p_input->>'caseId')::uuid;
  subject employee_profiles%rowtype;
  exit_case hr_exit_cases%rowtype;
  task hr_exit_tasks%rowtype;
  assignee uuid := (p_input->>'assigneeId')::uuid;
  report uuid := (p_input->>'reportId')::uuid;
  task_kind text := p_input->>'kind';
  last_day date := (p_input->>'lastWorkingDay')::date;
  access_day date := (p_input->>'accessThrough')::date;
  unresolved boolean;
begin
  if op in ('resign', 'start') then
    select * into subject from employee_profiles where organization_id = p_org and id = (p_input->>'profileId')::uuid
      and is_active is not false for update;
    if not found then raise exception using errcode = 'P4040', message = 'Active employee not found.'; end if;
    if not p_admin or subject.user_id = p_actor then
      raise exception using errcode = 'P4030', message = 'Only HR can initiate an exit for another employee.';
    end if;
    if op = 'resign' then
      if subject.reporting_manager_id is not distinct from subject.user_id or not hr_exit_member(p_org, subject.reporting_manager_id) then
        raise exception using errcode = 'P4090', message = 'Ask HR to set an active reporting manager before submitting.';
      end if;
    end if;
    insert into hr_exit_cases (organization_id, employee_profile_id, employee_user_id, employee_name, employee_code,
      manager_user_id, source, status, resignation, created_by)
    values (p_org, subject.id, subject.user_id, trim(concat_ws(' ', subject.first_name, subject.last_name)), subject.employee_code,
      subject.reporting_manager_id, case when op = 'resign' then 'resignation' else 'administrative' end,
      case when op = 'resign' then 'pending' else 'active' end, p_input->'resignation', p_actor)
    on conflict do nothing returning id into case_id;
    if not found then raise exception using errcode = 'P4090', message = 'This employee already has an open exit.'; end if;
    if op = 'resign' then
      perform hr_exit_notify(case_id, p_org, subject.reporting_manager_id, case_id, 'approvals',
        'Resignation awaiting review', 'Open Exit Management to review the request.');
    end if;
    return case_id;
  end if;

  select * into exit_case from hr_exit_cases where organization_id = p_org and id = case_id for update;
  if not found then raise exception using errcode = 'P4040', message = 'Exit case not found.'; end if;
  if op = 'decide' then
    if exit_case.manager_user_id is distinct from p_actor or exit_case.employee_user_id = p_actor then
      raise exception using errcode = 'P4030', message = 'Only the assigned manager can decide this resignation.';
    end if;
    if exit_case.status <> 'pending' then raise exception using errcode = 'P4090', message = 'This resignation was already reviewed.'; end if;
    update hr_exit_cases set status = case when (p_input->>'approve')::boolean then 'active' else 'declined' end,
      decision_note = p_input->>'note', decided_by = p_actor, decided_at = now(), revision = revision + 1 where id = case_id;
    return case_id;
  end if;

  if op in ('task_done', 'task_cancel', 'release') then
    select * into task from hr_exit_tasks where organization_id = p_org and exit_id = case_id and id = (p_input->>'taskId')::uuid for update;
    if not found or task.cancelled_at is not null then raise exception using errcode = 'P4040', message = 'Exit task not found.'; end if;
  end if;
  if not p_admin and not (op = 'task_done' and coalesce(task.assignee_id = p_actor, false)) then
    raise exception using errcode = 'P4030', message = 'You do not have permission to change this exit.';
  end if;
  if exit_case.status <> 'active' then raise exception using errcode = 'P4090', message = 'The exit must be active first.'; end if;
  if exit_case.revision is distinct from (p_input->>'revision')::integer then
    raise exception using errcode = 'P4090', message = 'This exit changed. Refresh before saving.';
  end if;

  if op = 'details' then
    if exit_case.settled_at is not null then raise exception using errcode = 'P4090', message = 'Exit details are locked after settlement.'; end if;
    if (exit_case.source = 'resignation' and last_day < exit_case.submitted_on) or (access_day is not null and access_day < last_day) then
      raise exception using errcode = 'P4000', message = 'Check the last working day and access end date.';
    end if;
    if exit_case.access_revoked_at is not null and access_day is distinct from exit_case.access_through then
      raise exception using errcode = 'P4090', message = 'Access has already ended.';
    end if;
    update hr_exit_cases set reason = p_input->>'reason', last_working_day = last_day, notice_type = p_input->>'noticeType',
      notice_days = (p_input->>'noticeDays')::integer, waived_days = (p_input->>'waivedDays')::integer,
      buyout_paise = (p_input->>'buyoutPaise')::bigint, access_through = access_day,
      access_approved_by = case when access_day is not distinct from exit_case.access_through then access_approved_by end,
      access_error = case when access_day is not distinct from exit_case.access_through then access_error end where id = case_id;
  elsif op = 'authorize_access' then
    if not hr_exit_access_admin(p_org, p_actor) or p_actor = exit_case.employee_user_id then
      raise exception using errcode = 'P4030', message = 'An account administrator must authorize access removal.';
    end if;
    if exit_case.access_through is null or exit_case.access_revoked_at is not null or exit_case.employee_user_id is null
       or exists (select 1 from users where id = exit_case.employee_user_id and is_master_admin) then
      raise exception using errcode = 'P4090', message = 'Check the date and account. Master admin access is managed separately.';
    end if;
    update hr_exit_cases set access_approved_by = p_actor, access_error = null where id = case_id;
  elsif op = 'cancel_access' then
    if exit_case.access_approved_by is null or exit_case.access_revoked_at is not null then
      raise exception using errcode = 'P4090', message = 'There is no pending access removal to cancel.';
    end if;
    update hr_exit_cases set access_approved_by = null, access_error = null where id = case_id;
  elsif op = 'task_add' then
    if exit_case.last_working_day is null or (exit_case.settled_at is not null and task_kind <> 'letter') then
      raise exception using errcode = 'P4090', message = 'Save exit details first. Settled clearance tasks are locked.';
    end if;
    if assignee = exit_case.employee_user_id or not hr_exit_member(p_org, assignee) then
      raise exception using errcode = 'P4000', message = 'Choose an active colleague in this organization.';
    end if;
    if report is not null and (task_kind <> 'handover' or not exists (select 1 from employee_profiles p where p.id = report
      and p.organization_id = p_org and p.reporting_manager_id = exit_case.employee_user_id and p.user_id is distinct from assignee
      and p.is_active is not false)) then
      raise exception using errcode = 'P4000', message = 'Choose a current direct report and a different manager.';
    end if;
    insert into hr_exit_tasks (id, exit_id, organization_id, kind, label, assignee_id, report_id, notify_on, due_on, questions, file_path, file_name)
    values ((p_input->>'taskId')::uuid, case_id, p_org, task_kind, p_input->>'label', assignee, report,
      (p_input->>'notifyOn')::date, (p_input->>'dueOn')::date, coalesce(p_input->'questions','[]'), p_input->>'filePath', p_input->>'fileName');
  elsif op = 'task_done' then
    if task.completed_at is not null or task.report_id is not null or (exit_case.settled_at is not null and task.kind <> 'letter') then
      raise exception using errcode = 'P4090', message = 'This task is closed or managed by the handover schedule.';
    end if;
    if task.kind = 'letter' and (task.assignee_id is distinct from p_actor or task.notify_on > today or p_input->>'signedPath' is null) then
      raise exception using errcode = 'P4030', message = 'The signing authority can upload the signed letter on or after the trigger date.';
    end if;
    update hr_exit_tasks set result = p_input->'result', completed_at = now(), completed_by = p_actor,
      signed_path = p_input->>'signedPath', signed_name = p_input->>'signedName' where id = task.id;
  elsif op = 'task_cancel' then
    if task.completed_at is not null or (exit_case.settled_at is not null and task.kind <> 'letter') then
      raise exception using errcode = 'P4090', message = 'Completed or settled tasks cannot be cancelled.';
    end if;
    update hr_exit_tasks set cancelled_at = now() where id = task.id;
  elsif op = 'release' then
    if task.kind <> 'letter' or task.signed_path is null or exit_case.settled_at is null or task.released_at is not null then
      raise exception using errcode = 'P4090', message = 'Settle the exit and collect the signed letter before releasing it.';
    end if;
    update hr_exit_tasks set released_at = now() where id = task.id;
  elsif op in ('settle', 'finish') then
    select exists (select 1 from hr_exit_tasks where exit_id = case_id and cancelled_at is null
      and ((kind <> 'letter' and completed_at is null) or (op = 'finish' and kind = 'letter' and released_at is null)))
      or exists (select 1 from employee_profiles p where p.organization_id = p_org and p.is_active is not false
        and p.reporting_manager_id = exit_case.employee_user_id) into unresolved;
    if unresolved or exit_case.last_working_day is null then
      raise exception using errcode = 'P4090', message = 'Complete the required clearances and reporting handovers first.';
    end if;
    if op = 'settle' then
      if exit_case.employee_user_id is not null and exit_case.access_through is null then
        raise exception using errcode = 'P4090', message = 'Set the organization access end date before confirming settlement.';
      end if;
      update hr_exit_cases set settled_at = coalesce(settled_at, now()) where id = case_id;
    else
      if exit_case.settled_at is null or exit_case.last_working_day >= today
        or (exit_case.employee_user_id is not null and exit_case.access_revoked_at is null) then
        raise exception using errcode = 'P4090', message = 'Confirm settlement and finish the last working day and access removal first.';
      end if;
      update employee_profiles set is_active = false, updated_at = now()
      where organization_id = p_org and id = exit_case.employee_profile_id and user_id is not distinct from exit_case.employee_user_id;
      if not found then raise exception using errcode = 'P4090', message = 'The employee account changed. Review the case first.'; end if;
      update hr_exit_cases set status = 'relieved', relieved_at = now() where id = case_id;
    end if;
  else
    raise exception using errcode = 'P4000', message = 'Unknown exit action.';
  end if;
  update hr_exit_cases set revision = revision + 1 where id = case_id;
  return case_id;
end;
$$;

create function public.hr_exit_run_due(p_today date)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c hr_exit_cases%rowtype;
  t hr_exit_tasks%rowtype;
  target_user uuid;
  replacement_code text;
  handovers integer := 0;
  notified integer := 0;
  revoked integer := 0;
begin
  for c in select e.* from hr_exit_cases e where e.status = 'active' and (
    (e.access_through < p_today and e.access_approved_by is not null and e.access_revoked_at is null and e.access_error is null)
    or exists (select 1 from hr_exit_tasks w where w.exit_id = e.id and w.cancelled_at is null and w.completed_at is null
      and ((w.notified_at is null and w.notify_on <= p_today and hr_exit_member(e.organization_id, w.assignee_id))
        or (w.report_id is not null and w.due_on <= p_today and w.error is null)))
  ) order by e.created_at limit 100 for update skip locked loop
    -- Two due cases in the same org must not both count the other account as the remaining administrator.
    if not pg_try_advisory_xact_lock(hashtextextended('hr-exit:' || c.organization_id::text, 0)) then continue; end if;
    for t in select * from hr_exit_tasks w where w.exit_id = c.id and w.organization_id = c.organization_id
      and w.cancelled_at is null and w.completed_at is null and w.notify_on <= p_today for update loop
      if t.notified_at is null and hr_exit_member(c.organization_id, t.assignee_id) then
        perform hr_exit_notify(t.id, c.organization_id, t.assignee_id, c.id, 'tasks',
          case t.kind when 'letter' then 'Exit letter ready for signature' when 'asset' then 'Asset recovery assigned' else 'Exit task assigned' end,
          'Open Exit Management for the assignment and due date.');
        update hr_exit_tasks set notified_at = now() where id = t.id;
        notified := notified + 1;
      end if;
      if t.report_id is not null and t.due_on <= p_today and t.error is null then
        select p.user_id into target_user from employee_profiles p where p.organization_id = c.organization_id and p.id = t.report_id for update;
        if not hr_exit_member(c.organization_id, t.assignee_id) or exists (
          with recursive managers(id) as (
            select t.assignee_id union
            select p.reporting_manager_id from employee_profiles p join managers m on m.id = p.user_id
            where p.organization_id = c.organization_id and p.reporting_manager_id is not null
          ) select 1 from managers where id = target_user
        ) then
          update hr_exit_tasks set error = 'Replacement is inactive or creates a reporting loop. Cancel and reassign.' where id = t.id;
        else
          select employee_code into replacement_code from employee_profiles where organization_id = c.organization_id
            and user_id = t.assignee_id and is_active is not false order by id limit 1;
          update employee_profiles set reporting_manager_id = t.assignee_id, reporting_manager_code = replacement_code, updated_at = now()
          where organization_id = c.organization_id and id = t.report_id and reporting_manager_id = c.employee_user_id and is_active is not false;
          update hr_exit_tasks set completed_at = now(), result = jsonb_build_object('note', case when found then 'Reporting manager updated.' else 'Reporting relationship was already changed.' end)
          where id = t.id;
          update hr_exit_cases set revision = revision + 1 where id = c.id;
          handovers := handovers + 1;
        end if;
      end if;
    end loop;

    if c.access_through < p_today and c.access_approved_by is not null and c.access_revoked_at is null and c.access_error is null then
      if not hr_exit_access_admin(c.organization_id, c.access_approved_by) or c.access_approved_by = c.employee_user_id
        or c.employee_user_id is null or not exists (select 1 from employee_profiles p where p.id = c.employee_profile_id
          and p.organization_id = c.organization_id and p.user_id = c.employee_user_id)
        or exists (select 1 from users where id = c.employee_user_id and is_master_admin)
        or (exists (select 1 from organization_memberships m where m.organization_id = c.organization_id
            and m.user_id = c.employee_user_id and m.is_active and m.role::text in ('org_super_admin','ops_super_admin','admin','owner'))
          and not exists (select 1 from organization_memberships m join users u on u.id = m.user_id where m.organization_id = c.organization_id
            and m.user_id <> c.employee_user_id and m.is_active and u.deleted_at is null and m.role::text in ('org_super_admin','ops_super_admin','admin','owner'))) then
        update hr_exit_cases set access_error = 'Account or approval needs review. Check the employee and organization administrators.', revision = revision + 1 where id = c.id;
      else
        update organization_memberships set is_active = false where organization_id = c.organization_id and user_id = c.employee_user_id and is_active is not false;
        update property_memberships m set is_active = false from properties p where p.id = m.property_id
          and p.organization_id = c.organization_id and m.user_id = c.employee_user_id and m.is_active is not false;
        insert into user_management_audit_logs (action, target_user_id, admin_user_id, details)
        values ('remove_org_membership', c.employee_user_id, c.access_approved_by, jsonb_build_object('orgId', c.organization_id, 'exitId', c.id));
        update hr_exit_cases set access_revoked_at = now(), revision = revision + 1 where id = c.id;
        revoked := revoked + 1;
      end if;
    end if;
  end loop;
  return jsonb_build_object('handovers', handovers, 'notified', notified, 'revoked', revoked);
end;
$$;

revoke execute on function public.hr_exit_member(uuid, uuid), public.hr_exit_access_admin(uuid, uuid),
  public.hr_exit_notify(uuid, uuid, uuid, uuid, text, text, text),
  public.hr_exit_write(uuid, uuid, boolean, jsonb), public.hr_exit_run_due(date) from public, anon, authenticated;
grant execute on function public.hr_exit_access_admin(uuid, uuid), public.hr_exit_write(uuid, uuid, boolean, jsonb),
  public.hr_exit_run_due(date) to service_role;
notify pgrst, 'reload schema';
commit;
