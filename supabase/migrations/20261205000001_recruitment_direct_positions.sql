begin;

create or replace function public.recruitment_require_approved_position() returns trigger
language plpgsql security definer set search_path = public as $$
declare request recruitment_requisitions%rowtype;
begin
  if new.requisition_id is null then
    if tg_op = 'UPDATE' and old.requisition_id is not null then
      raise exception using errcode = 'P4090', message = 'An approved position must keep its hiring request.';
    end if;
    return new;
  end if;
  -- Existing roles remain usable; new/reopened roles and changes to approved scope require approval.
  if tg_op = 'UPDATE' then
    if (new.status, new.requisition_id, new.title, new.department, new.location, new.openings)
      is not distinct from (old.status, old.requisition_id, old.title, old.department, old.location, old.openings) then return new; end if;
    if new.status <> 'open' then return new; end if;
  end if;
  select * into request from recruitment_requisitions
    where id = new.requisition_id and organization_id = new.organization_id and status = 'approved' and deleted_at is null;
  if not found then raise exception using errcode = 'P4090', message = 'An approved hiring request is required before opening a position.'; end if;
  if lower(trim(new.title)) <> lower(trim(request.role_title))
    or lower(trim(coalesce(new.department, ''))) <> lower(trim(coalesce(request.department, '')))
    or lower(trim(coalesce(new.location, ''))) <> lower(trim(coalesce(request.location, '')))
    or new.openings > request.positions then
    raise exception using errcode = 'P4090', message = 'The position must stay within the role, department, location and openings approved in its hiring request.';
  end if;
  return new;
end;
$$;
commit;
