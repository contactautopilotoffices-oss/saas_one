-- RUN THIS IN THE SUPABASE SQL EDITOR (live project, the one in .env). Run the whole file once.
-- Generated from supabase/migrations/20261217000003_petty_cash_department_routing.sql; it adds a guard at the start and checks at the end.
-- Petty cash: department-wise routing on top of property routing (owner 2026-12-17).
--
-- * A department can have its own allocator and approver, for one property or for all properties.
-- * A request uses, in order: department + property, department for all properties, then the property routing
--   that exists today. With no department rows every request routes exactly as before.
-- * The same person may be both allocator and approver. Their single "allocate" decision then also approves.
--   Nobody may allocate, approve or pay their own request, and whoever allocated or approved still cannot pay it.
--
-- Function bodies are the latest repo versions with only those changes:
--   pc_action 20261207000002, pc_create_request 20261004000001, pc_set_routing + pc_report 20261030000001.
-- * Saving or removing a department setup moves that department's requests still waiting for allocation to the
--   people the routing now gives. Requests already allocated keep their people.
-- Safe to run before the app is deployed, and safe to run twice.
BEGIN;

-- Guard: stop, changing nothing, if a live function is not the version this script was built from.
DO $guard$
DECLARE f record; live text;
BEGIN
 FOR f IN SELECT * FROM (VALUES
  ('public.pc_action(uuid,uuid,text,jsonb)','b16ff720f7183dec116f92b0fec3d0df','bcc5ddbda251e1daa252c3ffefbad815'),
  ('public.pc_create_request(uuid,uuid,jsonb)','a6540a515773e56e0717859a5b06b261','2f6806ee565fc17737d869eef97c108f'),
  ('public.pc_set_routing(uuid,uuid,uuid,uuid,uuid[],uuid[],numeric)','029ac9ea7054525b6533a56ae12abd94','c3d53a5968eb2ea45233be2166b486c2'),
  ('public.pc_report(uuid,uuid)','d91adc6cdc1e46f72caf4c2961777720','ca2683e7ccee0152d7c4e2118d4d95cb')
 ) AS v(signature,before_hash,after_hash) LOOP
  SELECT md5(regexp_replace(prosrc,'\s','','g')) INTO live FROM pg_proc WHERE oid=to_regprocedure(f.signature);
  IF live IS NULL OR live NOT IN (f.before_hash,f.after_hash) THEN
   RAISE EXCEPTION 'STOPPED, nothing changed: live % differs from the repo version (hash %)',f.signature,coalesce(live,'missing');
  END IF;
 END LOOP;
END $guard$;

CREATE TABLE IF NOT EXISTS public.petty_cash_department_assignments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 organization_id uuid NOT NULL REFERENCES public.organizations(id),
 department_id uuid NOT NULL REFERENCES public.departments(id),
 property_id uuid REFERENCES public.properties(id), -- null = all properties
 allocator_id uuid NOT NULL REFERENCES public.users(id),
 approver_id uuid NOT NULL REFERENCES public.users(id),
 updated_by uuid REFERENCES public.users(id),
 updated_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS pc_department_property_assignment ON public.petty_cash_department_assignments(organization_id,department_id,property_id) WHERE property_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS pc_department_default_assignment ON public.petty_cash_department_assignments(organization_id,department_id) WHERE property_id IS NULL;
-- Server only: no browser policies.
ALTER TABLE public.petty_cash_department_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.petty_cash_department_assignments FROM anon, authenticated;
GRANT SELECT ON public.petty_cash_department_assignments TO service_role;

-- The same routing history table records department changes.
ALTER TABLE public.petty_cash_configuration_activity ALTER COLUMN property_id DROP NOT NULL;
ALTER TABLE public.petty_cash_configuration_activity
 ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES public.departments(id),
 ADD COLUMN IF NOT EXISTS removed boolean NOT NULL DEFAULT false;

-- Always one row; both ids are null when nothing is configured.
CREATE OR REPLACE FUNCTION public.pc_resolve_routing(org uuid,prop uuid,dept text) RETURNS TABLE(allocator_id uuid,approver_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT s.a,s.b FROM (
  SELECT d.allocator_id a,d.approver_id b,CASE WHEN d.property_id IS NULL THEN 2 ELSE 1 END AS priority
  FROM petty_cash_department_assignments d JOIN departments x ON x.id=d.department_id AND x.is_active
  WHERE d.organization_id=org AND lower(trim(x.name))=lower(trim(dept)) AND (d.property_id IS NULL OR d.property_id=prop)
  UNION ALL
  SELECT (SELECT p.user_id FROM petty_cash_property_assignments p WHERE p.property_id=prop AND p.kind='allocator' AND p.is_active AND p.is_primary),
         (SELECT p.user_id FROM petty_cash_property_assignments p WHERE p.property_id=prop AND p.kind='approver' AND p.is_active AND p.is_primary),3
 ) s ORDER BY s.priority LIMIT 1; $$;

CREATE OR REPLACE FUNCTION public.pc_is_routed(org uuid,prop uuid,dept text,member uuid,stage text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT EXISTS(SELECT 1 FROM petty_cash_property_assignments p WHERE p.property_id=prop AND p.kind=stage AND p.is_active AND p.user_id=member)
 OR EXISTS(SELECT 1 FROM petty_cash_department_assignments d JOIN departments x ON x.id=d.department_id AND x.is_active
  WHERE d.organization_id=org AND lower(trim(x.name))=lower(trim(dept)) AND (d.property_id IS NULL OR d.property_id=prop)
  AND member=CASE stage WHEN 'allocator' THEN d.allocator_id ELSE d.approver_id END); $$;

-- Requests still waiting for allocation follow the department's current routing; later stages keep their people.
-- Skipped: a request whose new person is its own requester, or is inactive. Each move is logged and notified as a reassignment.
CREATE OR REPLACE FUNCTION public.pc_reroute_pending(actor uuid,org uuid,dept uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r petty_cash_requests; a uuid; b uuid; moved integer:=0;
BEGIN
 FOR r IN SELECT q.* FROM petty_cash_requests q JOIN departments x ON x.id=dept AND lower(trim(x.name))=lower(trim(q.department))
  WHERE q.organization_id=org AND q.status='submitted' AND q.workflow_version=2 ORDER BY q.created_at,q.id FOR UPDATE OF q LOOP
  SELECT s.allocator_id,s.approver_id INTO a,b FROM pc_resolve_routing(org,r.property_id,r.department) s;
  CONTINUE WHEN a IS NULL OR b IS NULL OR r.requester_id IN (a,b)
   OR (a IS NOT DISTINCT FROM r.assigned_allocator_id AND b IS NOT DISTINCT FROM r.assigned_approver_id)
   OR NOT pc_internal(a,org,r.property_id) OR NOT pc_internal(b,org,r.property_id);
  UPDATE petty_cash_requests SET assigned_allocator_id=a,assigned_approver_id=b,version=version+1,updated_at=now() WHERE id=r.id;
  INSERT INTO petty_cash_activity(request_id,organization_id,actor_id,action,from_status,to_status,remark,metadata)
  VALUES(r.id,org,actor,'reassign','submitted','submitted','Routing changed',jsonb_build_object('routing_change',true,
   'before',jsonb_build_object('assigned_allocator_id',r.assigned_allocator_id,'assigned_approver_id',r.assigned_approver_id)));
  moved:=moved+1;
 END LOOP;
 RETURN moved;
END; $$;

CREATE OR REPLACE FUNCTION public.pc_set_department_routing(actor uuid,org uuid,dept uuid,prop uuid,allocator uuid,approver uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE member uuid;
BEGIN
 IF org IS NULL OR NOT pc_super(actor,org) THEN RAISE EXCEPTION 'Forbidden'; END IF;
 IF NOT EXISTS(SELECT 1 FROM departments x WHERE x.id=dept AND x.is_active) THEN RAISE EXCEPTION 'Choose an active department'; END IF;
 IF prop IS NOT NULL AND NOT EXISTS(SELECT 1 FROM properties p WHERE p.id=prop AND p.organization_id=org AND p.deleted_at IS NULL AND coalesce(p.is_active,true)) THEN RAISE EXCEPTION 'Forbidden property'; END IF;
 FOREACH member IN ARRAY ARRAY[allocator,approver] LOOP
  IF member IS NULL THEN RAISE EXCEPTION 'Choose eligible internal users'; END IF;
  IF prop IS NOT NULL AND NOT pc_internal(member,org,prop) THEN RAISE EXCEPTION 'Choose eligible internal users for this property'; END IF;
  -- All properties: only an organization member is eligible everywhere.
  IF prop IS NULL AND NOT EXISTS(SELECT 1 FROM organization_memberships m WHERE m.user_id=member AND m.organization_id=org AND m.is_active
   AND coalesce(m.role::text,'')<>'' AND m.role::text !~* '(tenant|vendor)') THEN RAISE EXCEPTION 'Choose organization staff to cover all properties'; END IF;
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended(org::text||dept::text,0));
 UPDATE petty_cash_department_assignments d SET allocator_id=allocator,approver_id=approver,updated_by=actor,updated_at=now()
 WHERE d.organization_id=org AND d.department_id=dept AND d.property_id IS NOT DISTINCT FROM prop;
 IF NOT FOUND THEN
  INSERT INTO petty_cash_department_assignments(organization_id,department_id,property_id,allocator_id,approver_id,updated_by) VALUES(org,dept,prop,allocator,approver,actor);
 END IF;
 INSERT INTO petty_cash_configuration_activity(organization_id,property_id,department_id,actor_id,allocator_id,approver_id) VALUES(org,prop,dept,actor,allocator,approver);
 RETURN jsonb_build_object('department_id',dept,'property_id',prop,'allocator_id',allocator,'approver_id',approver,'moved',pc_reroute_pending(actor,org,dept));
END; $$;

-- New requests, and requests still waiting for allocation, go back to the next routing that applies.
CREATE OR REPLACE FUNCTION public.pc_remove_department_routing(actor uuid,org uuid,dept uuid,prop uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE old petty_cash_department_assignments;
BEGIN
 IF org IS NULL OR NOT pc_super(actor,org) THEN RAISE EXCEPTION 'Forbidden'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(org::text||dept::text,0));
 DELETE FROM petty_cash_department_assignments d WHERE d.organization_id=org AND d.department_id=dept AND d.property_id IS NOT DISTINCT FROM prop RETURNING * INTO old;
 IF old.id IS NULL THEN RAISE EXCEPTION 'Department routing is not set'; END IF;
 INSERT INTO petty_cash_configuration_activity(organization_id,property_id,department_id,actor_id,allocator_id,approver_id,removed) VALUES(org,prop,dept,actor,old.allocator_id,old.approver_id,true);
 RETURN jsonb_build_object('department_id',dept,'property_id',prop,'removed',true,'moved',pc_reroute_pending(actor,org,dept));
END; $$;

-- Same as 2026-10-30 except the allocator and approver may be the same person.
CREATE OR REPLACE FUNCTION public.pc_set_routing(actor uuid, prop uuid, allocator uuid, approver uuid, allocator_backups uuid[], approver_backups uuid[], proof_threshold numeric DEFAULT null) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE org uuid; member uuid; kind_name text; primary_id uuid; backups uuid[];
BEGIN
 SELECT organization_id INTO org FROM properties WHERE id=prop AND deleted_at IS NULL AND coalesce(is_active,true);
 IF org IS NULL OR NOT pc_super(actor,org) THEN RAISE EXCEPTION 'Forbidden'; END IF;
 IF allocator IS NULL OR approver IS NULL THEN RAISE EXCEPTION 'Choose eligible internal users'; END IF;
 allocator_backups:=coalesce(allocator_backups,'{}'::uuid[]);approver_backups:=coalesce(approver_backups,'{}'::uuid[]);
 IF cardinality(allocator_backups)>25 OR cardinality(approver_backups)>25 THEN RAISE EXCEPTION 'At most 25 backups per stage'; END IF;
 IF proof_threshold IS NOT NULL AND (proof_threshold < 0 OR proof_threshold > 999999999999.99) THEN RAISE EXCEPTION 'Invalid proof threshold'; END IF;
 FOR kind_name,primary_id,backups IN SELECT 'allocator',allocator,allocator_backups UNION ALL SELECT 'approver',approver,approver_backups LOOP
  IF primary_id=ANY(backups) OR cardinality(backups)<>(SELECT count(DISTINCT x) FROM unnest(backups)x) THEN RAISE EXCEPTION 'Choose distinct eligible primary and backup users'; END IF;
  FOREACH member IN ARRAY array_prepend(primary_id,backups) LOOP
   IF member IS NULL OR NOT pc_internal(member,org,prop) THEN RAISE EXCEPTION 'Choose eligible internal users for this property'; END IF;
  END LOOP;
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended(prop::text,0));
 IF proof_threshold IS NOT NULL THEN
   UPDATE properties SET petty_cash_proof_threshold = round(proof_threshold, 2) WHERE id = prop;
 END IF;
 UPDATE petty_cash_property_assignments SET is_active=false,is_primary=false,updated_by=actor,updated_at=now() WHERE property_id=prop;
 FOR kind_name,primary_id,backups IN SELECT 'allocator',allocator,allocator_backups UNION ALL SELECT 'approver',approver,approver_backups LOOP
  FOREACH member IN ARRAY array_prepend(primary_id,backups) LOOP
   INSERT INTO petty_cash_property_assignments(organization_id,property_id,user_id,kind,is_active,is_primary,updated_by)
   VALUES(org,prop,member,kind_name,true,member=primary_id,actor)
   ON CONFLICT(property_id,user_id,kind) DO UPDATE SET is_active=true,is_primary=EXCLUDED.is_primary,updated_by=actor,updated_at=now();
  END LOOP;
 END LOOP;
 INSERT INTO petty_cash_configuration_activity(organization_id,property_id,actor_id,allocator_id,approver_id,allocator_backups,approver_backups)
 VALUES(org,prop,actor,allocator,approver,allocator_backups,approver_backups);
 RETURN jsonb_build_object('property_id',prop,'allocator_id',allocator,'approver_id',approver,'allocator_backups',allocator_backups,'approver_backups',approver_backups,'proof_threshold',proof_threshold);
END; $$;

-- Same as 2026-10-04 except the department takes part in routing and one person may hold both roles.
CREATE OR REPLACE FUNCTION public.pc_create_request(actor uuid,org uuid,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE prop uuid; allocator uuid; approver uuid; r petty_cash_requests; amount numeric; eligible uuid[]; draft boolean; dept text;
BEGIN
 IF NOT pc_internal(actor,org) THEN RAISE EXCEPTION 'Forbidden'; END IF;
 IF body ? 'assigned_allocator_id' OR body ? 'assigned_approver_id' THEN RAISE EXCEPTION 'Actors are system configured'; END IF;
 eligible:=pc_eligible_properties(actor,org);draft:=coalesce((body->>'save_draft')::boolean,false);
 prop:=nullif(body->>'property_id','')::uuid;
 IF prop IS NULL AND cardinality(eligible)=1 THEN prop:=eligible[1]; END IF;
 IF prop IS NULL THEN RAISE EXCEPTION 'Select an assigned property'; END IF;
 IF NOT (coalesce(prop=ANY(eligible),false)) OR NOT EXISTS(SELECT 1 FROM properties WHERE id=prop AND organization_id=org) THEN RAISE EXCEPTION 'Forbidden property'; END IF;
 amount:=(body->>'amount_requested')::numeric;
 IF amount IS NULL OR amount<=0 OR amount>999999999999.99 OR amount<>round(amount,2) OR amount::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid amount'; END IF;
 IF length(trim(coalesce(body->>'purpose','')))=0 THEN RAISE EXCEPTION 'Purpose is required'; END IF;
 IF coalesce(body->>'request_type','advance')<>'advance' THEN RAISE EXCEPTION 'New requests must be advances'; END IF;
 dept:=nullif(trim(body->>'department'),'');
 IF NOT draft THEN
 PERFORM pc_gate(org,actor);
 SELECT x.allocator_id,x.approver_id INTO allocator,approver FROM pc_resolve_routing(org,prop,dept) x;
 IF allocator IS NULL OR approver IS NULL OR NOT pc_internal(allocator,org,prop) OR NOT pc_internal(approver,org,prop) THEN RAISE EXCEPTION 'Property routing is not configured or inactive; ask a super admin to check the department and property routing'; END IF;
 IF actor IN (allocator,approver) THEN RAISE EXCEPTION 'Self allocation or approval is not allowed; ask a super admin to configure another user'; END IF;
 END IF;
 INSERT INTO petty_cash_requests(organization_id,property_id,requester_id,workflow_version,assigned_allocator_id,assigned_approver_id,amount_requested,purpose,category,department,payment_mode,expected_date,status)
 VALUES(org,prop,actor,2,allocator,approver,amount,trim(body->>'purpose'),body->>'category',dept,body->>'payment_mode',nullif(body->>'expected_date','')::date,CASE WHEN draft THEN 'draft' ELSE 'submitted' END) RETURNING * INTO r;
 PERFORM pc_attach(actor,r.id,coalesce(body->'documents','[]'::jsonb),'request');
 INSERT INTO petty_cash_activity(request_id,organization_id,actor_id,action,to_status) VALUES(r.id,org,actor,CASE WHEN draft THEN 'draft_saved' ELSE 'submitted' END,r.status);
 RETURN to_jsonb(r);
END; $$;

-- Same as 2026-12-07 except department routing, department edits by the requester, and one-step allocate + approve.
CREATE OR REPLACE FUNCTION public.pc_action(actor uuid,rid uuid,action text,body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r petty_cash_requests; before_status text; amount numeric; remark text; allocator uuid; approver uuid; prop uuid; eligible uuid[]; before_record jsonb; dept text; direct boolean:=false;
BEGIN
 -- Consistent lock order: requester gate before request row.
 SELECT * INTO r FROM petty_cash_requests WHERE id=rid;
 IF r.id IS NULL OR NOT pc_can_read(actor,rid) THEN RAISE EXCEPTION 'Forbidden'; END IF;
 IF body ? 'organization_id' AND (body->>'organization_id')::uuid IS DISTINCT FROM r.organization_id THEN RAISE EXCEPTION 'Forbidden organization'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(r.organization_id::text||r.requester_id::text,0));
 SELECT * INTO r FROM petty_cash_requests WHERE id=rid FOR UPDATE;
 IF r.request_type='reimbursement' THEN RAISE EXCEPTION 'Historical reimbursements are read-only'; END IF;
 IF body->>'expected_version' IS NULL OR (body->>'expected_version')::integer<>r.version THEN RAISE EXCEPTION 'Request changed; refresh before acting'; END IF;
 IF body ? 'assigned_allocator_id' OR body ? 'assigned_approver_id' THEN RAISE EXCEPTION 'Actors are system configured'; END IF;
 before_record:=to_jsonb(r);before_status:=r.status; remark:=nullif(trim(body->>'remark'),'');
 IF action IN ('allocate','approve','reject','send_back') THEN
  IF r.status NOT IN ('submitted','pending_approval') AND NOT (action IN ('allocate','reject','send_back') AND r.status='sent_back' AND r.sent_back_stage='approval') THEN
   RAISE EXCEPTION 'Invalid stage';
  END IF;
  IF r.requester_id=actor THEN RAISE EXCEPTION 'Forbidden self action'; END IF;
  IF r.workflow_version=2 THEN
   IF ((r.status='submitted' OR (r.status='sent_back' AND r.sent_back_stage='approval')) AND actor IS DISTINCT FROM r.assigned_allocator_id)
   OR (r.status='pending_approval' AND actor IS DISTINCT FROM r.assigned_approver_id)
   OR NOT pc_internal(actor,r.organization_id,r.property_id) THEN RAISE EXCEPTION 'Forbidden'; END IF;
  ELSE
   RAISE EXCEPTION 'Legacy pending request needs super admin reassignment before allocation';
  END IF;
 END IF;
 CASE action
 WHEN 'allocate' THEN
  IF r.workflow_version<>2 OR (r.status<>'submitted' AND NOT (r.status='sent_back' AND r.sent_back_stage='approval')) THEN RAISE EXCEPTION 'Invalid stage'; END IF;
  amount:=(body->>'allocated_amount')::numeric;
  IF amount IS NULL OR amount<=0 OR amount>r.amount_requested OR amount<>round(amount,2) OR amount::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid allocated amount'; END IF;
  IF NOT pc_internal(r.assigned_approver_id,r.organization_id,r.property_id) OR r.assigned_approver_id=r.requester_id THEN RAISE EXCEPTION 'Approver is inactive; ask a super admin to reassign'; END IF;
  r.status:='pending_approval';r.allocated_amount:=amount;r.allocated_by:=actor;r.allocated_at:=now();r.allocation_remarks:=remark;r.sent_back_stage:=null;
  -- One person holds both roles: their single decision allocates and approves.
  IF r.assigned_approver_id=actor THEN
   direct:=true;r.status:='approved';r.approved_amount:=amount;r.approver_id:=actor;r.approved_at:=now();r.approval_remarks:=remark;
  END IF;
 WHEN 'approve' THEN
  IF (r.workflow_version=2 AND r.status<>'pending_approval') OR (r.workflow_version=1 AND r.status<>'submitted') THEN RAISE EXCEPTION 'Invalid stage'; END IF;
  amount:=CASE WHEN r.workflow_version=2 THEN r.allocated_amount ELSE r.amount_requested END;
  IF body ? 'approved_amount' AND (body->>'approved_amount')::numeric<>amount THEN RAISE EXCEPTION 'Send back to change amount'; END IF;
  r.status:='approved';r.approved_amount:=amount;r.approver_id:=actor;r.approved_at:=now();r.approval_remarks:=remark;
 WHEN 'reject' THEN
  IF remark IS NULL THEN RAISE EXCEPTION 'Reason is required'; END IF;
  r.status:='rejected';r.approval_remarks:=remark;
 WHEN 'send_back' THEN
  IF remark IS NULL THEN RAISE EXCEPTION 'Reason is required'; END IF;
  r.sent_back_stage:=CASE WHEN r.status IN ('submitted','sent_back') THEN 'allocation' ELSE 'approval' END;r.status:='sent_back';r.approval_remarks:=remark;
 WHEN 'save_draft','submit','resubmit' THEN
  IF actor<>r.requester_id OR NOT pc_internal(actor,r.organization_id) THEN RAISE EXCEPTION 'Forbidden'; END IF;
  IF (action IN ('save_draft','submit') AND r.status<>'draft') OR (action='resubmit' AND r.status<>'sent_back') THEN RAISE EXCEPTION 'Invalid stage'; END IF;
  IF r.workflow_version<>2 THEN RAISE EXCEPTION 'Legacy request needs super admin reassignment'; END IF;
  eligible:=pc_eligible_properties(actor,r.organization_id);
  prop:=coalesce(nullif(body->>'property_id','')::uuid,r.property_id);
  IF NOT coalesce(prop=ANY(eligible),false) THEN RAISE EXCEPTION 'Forbidden property; an active assigned property is required'; END IF;
  amount:=coalesce((body->>'amount_requested')::numeric,r.amount_requested);
  IF amount IS NULL OR amount<=0 OR amount>999999999999.99 OR amount<>round(amount,2) OR amount::text IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid amount'; END IF;
  IF body ? 'purpose' THEN r.purpose:=trim(body->>'purpose'); END IF;
  IF length(trim(coalesce(r.purpose,'')))=0 THEN RAISE EXCEPTION 'Purpose required'; END IF;
  dept:=CASE WHEN body ? 'department' THEN nullif(trim(body->>'department'),'') ELSE r.department END;
  IF action<>'save_draft' THEN
   PERFORM pc_gate(r.organization_id,actor,rid);
   IF r.status='draft' OR prop<>r.property_id OR dept IS DISTINCT FROM r.department THEN
    SELECT x.allocator_id,x.approver_id INTO allocator,approver FROM pc_resolve_routing(r.organization_id,prop,dept) x;
    r.assigned_allocator_id:=allocator;r.assigned_approver_id:=approver;
   END IF;
   IF r.assigned_allocator_id IS NULL OR r.assigned_approver_id IS NULL OR NOT pc_internal(r.assigned_allocator_id,r.organization_id,prop) OR NOT pc_internal(r.assigned_approver_id,r.organization_id,prop) THEN RAISE EXCEPTION 'Inactive or missing routing; ask a super admin to reassign'; END IF;
   IF actor IN (r.assigned_allocator_id,r.assigned_approver_id) THEN RAISE EXCEPTION 'Forbidden self action'; END IF;
   r.status:='submitted';
  END IF;
  r.property_id:=prop;r.department:=dept;r.amount_requested:=amount;
  r.allocated_amount:=null;r.allocated_by:=null;r.approved_amount:=null;r.approver_id:=null;r.approved_at:=null;r.allocated_at:=null;
  r.allocation_remarks:=null;r.approval_remarks:=null;r.sent_back_stage:=null;
  PERFORM pc_attach(actor,rid,coalesce(body->'documents','[]'::jsonb),'request');
 WHEN 'pay' THEN
  IF r.status<>'approved' THEN RAISE EXCEPTION 'Invalid stage'; END IF;
  IF NOT pc_finance(actor,r.organization_id,r.property_id) OR actor=r.requester_id THEN RAISE EXCEPTION 'Forbidden'; END IF;
  IF actor IN (r.allocated_by,r.approver_id) THEN RAISE EXCEPTION 'Forbidden: whoever allocated or approved a request cannot also disburse it'; END IF;
  IF r.workflow_version=2 THEN PERFORM pc_gate(r.organization_id,r.requester_id,rid); END IF;
  amount:=coalesce(r.approved_amount,r.amount_requested);
  IF body ? 'paid_amount' AND (body->>'paid_amount')::numeric<>amount THEN RAISE EXCEPTION 'Paid amount must equal approved amount'; END IF;
  IF amount IS NULL OR amount<=0 THEN RAISE EXCEPTION 'Invalid payment amount'; END IF;
  IF coalesce(body->>'paid_mode','') NOT IN ('Cash','UPI','Bank Transfer','Company Card','Other') THEN RAISE EXCEPTION 'Payment mode required'; END IF;
  IF body->>'paid_mode'<>'Cash' AND length(trim(coalesce(body->>'payment_ref','')))=0 THEN RAISE EXCEPTION 'Payment reference required'; END IF;
  -- Payment proof is optional upon disbursal
  PERFORM pc_attach(actor,rid,coalesce(body->'documents','[]'::jsonb),'payment_proof');
  r.payment_date:=coalesce(nullif(body->>'payment_date','')::date,(now() AT TIME ZONE 'Asia/Kolkata')::date);
  IF r.payment_date>(now() AT TIME ZONE 'Asia/Kolkata')::date THEN RAISE EXCEPTION 'Payment date cannot be in the future'; END IF;
  r.status:='paid';r.paid_by:=actor;r.paid_at:=now();r.paid_mode:=body->>'paid_mode';r.payment_ref:=body->>'payment_ref';r.paid_amount:=amount;
  IF r.workflow_version=2 THEN INSERT INTO petty_cash_wallet_entries(organization_id,requester_id,request_id,kind,amount,actor_id) VALUES(r.organization_id,r.requester_id,rid,'credit',amount,actor); END IF;
 WHEN 'settle' THEN
  IF r.status NOT IN ('paid','settlement_submitted') OR actor<>r.requester_id THEN RAISE EXCEPTION 'Invalid stage or Forbidden'; END IF;
  IF r.cancel_requested_at IS NOT NULL THEN RAISE EXCEPTION 'Cancellation pending; return the cash to accounts'; END IF;
  IF r.workflow_version=2 THEN
   IF pc_balance(r.organization_id,actor,rid)<>0 THEN RAISE EXCEPTION 'Wallet balance must be zero'; END IF;
   IF EXISTS(SELECT 1 FROM petty_cash_expenses WHERE request_id=rid AND review_status='rejected') THEN RAISE EXCEPTION 'Correct rejected proof'; END IF;
   SELECT coalesce(sum(ex.amount),0) INTO r.actual_spent FROM petty_cash_expenses ex WHERE ex.request_id=rid AND ex.review_status<>'withdrawn';
  ELSE
   PERFORM pc_attach(actor,rid,coalesce(body->'documents','[]'::jsonb),'settlement');
   SELECT coalesce(sum(d.amount),0) INTO r.actual_spent FROM petty_cash_documents d WHERE d.request_id=rid AND d.stage='settlement' AND d.review_status<>'rejected' AND d.superseded_by IS NULL;
   IF coalesce((body->>'actual_spent')::numeric,r.actual_spent)<>r.actual_spent OR r.actual_spent+coalesce(r.amount_returned,0)>coalesce(r.paid_amount,r.approved_amount,r.amount_requested) THEN RAISE EXCEPTION 'Actual spent must match bill proofs and available advance'; END IF;
   IF body ? 'amount_returned' AND coalesce((body->>'amount_returned')::numeric,0)<>coalesce(r.amount_returned,0) THEN RAISE EXCEPTION 'Accounts must confirm cash returns'; END IF;
  END IF;
  r.status:='settlement_submitted';r.settled_at:=now();r.settlement_remarks:=remark;
 WHEN 'close' THEN
  IF r.status<>'settlement_submitted' THEN RAISE EXCEPTION 'Invalid stage'; END IF;
  IF NOT pc_finance(actor,r.organization_id,r.property_id) OR actor=r.requester_id THEN RAISE EXCEPTION 'Forbidden'; END IF;
  IF r.workflow_version=2 THEN
   IF pc_balance(r.organization_id,r.requester_id,rid)<>0 OR EXISTS(SELECT 1 FROM petty_cash_expenses WHERE request_id=rid AND review_status NOT IN ('accepted','withdrawn')) THEN RAISE EXCEPTION 'Accept all proofs and reconcile balance before closing'; END IF;
  ELSE
   IF EXISTS(SELECT 1 FROM petty_cash_settlement_status WHERE request_id=rid AND (unaccounted>0 OR bills_pending_review>0 OR bills_rejected>0)) THEN RAISE EXCEPTION 'Reconcile legacy proofs before closing'; END IF;
  END IF;
  r.status:='closed';r.closed_by:=actor;r.closed_at:=now();r.close_remarks:=remark;
 WHEN 'cancel' THEN
  IF r.status IN ('draft','submitted','pending_approval','sent_back','approved') THEN
   IF actor<>r.requester_id THEN RAISE EXCEPTION 'Forbidden'; END IF;
   r.status:='cancelled';
  ELSIF r.status='paid' AND r.workflow_version=2 THEN
   IF actor<>r.requester_id THEN RAISE EXCEPTION 'Forbidden'; END IF;
   IF r.cancel_requested_at IS NOT NULL THEN RAISE EXCEPTION 'Cancellation already requested; return the cash to accounts'; END IF;
   IF EXISTS(SELECT 1 FROM petty_cash_expenses WHERE request_id=rid AND review_status<>'withdrawn') THEN RAISE EXCEPTION 'Some cash is already spent; return the rest to accounts and submit reconciliation instead'; END IF;
   IF remark IS NULL THEN RAISE EXCEPTION 'A reason is required to cancel a paid request'; END IF;
   r.cancel_requested_at:=now();r.cancel_requested_by:=actor;r.cancel_reason:=remark;
  ELSE
   RAISE EXCEPTION 'Cannot cancel funded request or invalid stage';
  END IF;
 WHEN 'reassign' THEN
  IF NOT pc_super(actor,r.organization_id) OR r.status NOT IN ('submitted','pending_approval','sent_back') THEN RAISE EXCEPTION 'Forbidden reassignment or invalid stage'; END IF;
  -- Default is the routing a new request would get; a named person must be configured for this department or property.
  SELECT x.allocator_id,x.approver_id INTO allocator,approver FROM pc_resolve_routing(r.organization_id,r.property_id,r.department) x;
  IF nullif(body->>'reassign_allocator_id','') IS NOT NULL THEN
   allocator:=(body->>'reassign_allocator_id')::uuid;
   IF NOT pc_is_routed(r.organization_id,r.property_id,r.department,allocator,'allocator') THEN RAISE EXCEPTION 'Invalid routing'; END IF;
  END IF;
  IF nullif(body->>'reassign_approver_id','') IS NOT NULL THEN
   approver:=(body->>'reassign_approver_id')::uuid;
   IF NOT pc_is_routed(r.organization_id,r.property_id,r.department,approver,'approver') THEN RAISE EXCEPTION 'Invalid routing'; END IF;
  END IF;
  IF allocator IS NULL OR approver IS NULL OR r.requester_id IN (allocator,approver) OR NOT pc_internal(allocator,r.organization_id,r.property_id) OR NOT pc_internal(approver,r.organization_id,r.property_id) THEN RAISE EXCEPTION 'Invalid routing'; END IF;
  r.assigned_allocator_id:=allocator;r.assigned_approver_id:=approver;r.workflow_version:=2;r.status:='submitted';r.allocated_amount:=null;r.approved_amount:=null;
  r.allocated_by:=null;r.allocated_at:=null;r.allocation_remarks:=null;r.approver_id:=null;r.approved_at:=null;r.approval_remarks:=null;r.sent_back_stage:=null;
 WHEN 'return' THEN
  IF r.status NOT IN ('paid','settlement_submitted') OR NOT pc_finance(actor,r.organization_id,r.property_id) OR actor=r.requester_id THEN RAISE EXCEPTION 'Forbidden or invalid stage'; END IF;
  amount:=(body->>'amount_returned')::numeric;
  IF amount IS NULL OR amount<=0 OR amount<>round(amount,2) OR amount>(CASE WHEN r.workflow_version=2 THEN pc_balance(r.organization_id,r.requester_id,rid) ELSE (SELECT unaccounted FROM petty_cash_settlement_status WHERE request_id=rid) END) OR amount::text IN ('NaN','Infinity','-Infinity') OR remark IS NULL THEN RAISE EXCEPTION 'Valid returned amount and confirmation remarks required'; END IF;
  IF r.workflow_version=2 THEN INSERT INTO petty_cash_wallet_entries(organization_id,requester_id,request_id,kind,amount,actor_id) VALUES(r.organization_id,r.requester_id,rid,'return',amount,actor); END IF;r.amount_returned:=coalesce(r.amount_returned,0)+amount;
  IF r.workflow_version=2 AND r.cancel_requested_at IS NOT NULL AND pc_balance(r.organization_id,r.requester_id,rid)=0
   AND NOT EXISTS(SELECT 1 FROM petty_cash_expenses WHERE request_id=rid AND review_status<>'withdrawn') THEN r.status:='cancelled'; END IF;
 ELSE RAISE EXCEPTION 'Unknown action';
 END CASE;
 r.version:=r.version+1;r.updated_at:=now();
 UPDATE petty_cash_requests SET property_id=r.property_id,department=r.department,payment_date=r.payment_date,status=r.status,version=r.version,workflow_version=r.workflow_version,updated_at=r.updated_at,
 assigned_allocator_id=r.assigned_allocator_id,assigned_approver_id=r.assigned_approver_id,allocated_amount=r.allocated_amount,allocated_by=r.allocated_by,allocated_at=r.allocated_at,allocation_remarks=r.allocation_remarks,
 approved_amount=r.approved_amount,approver_id=r.approver_id,approved_at=r.approved_at,approval_remarks=r.approval_remarks,sent_back_stage=r.sent_back_stage,amount_requested=r.amount_requested,purpose=r.purpose,
 paid_amount=r.paid_amount,paid_by=r.paid_by,paid_at=r.paid_at,paid_mode=r.paid_mode,payment_ref=r.payment_ref,
 actual_spent=r.actual_spent,amount_returned=r.amount_returned,settled_at=r.settled_at,settlement_remarks=r.settlement_remarks,closed_by=r.closed_by,closed_at=r.closed_at,close_remarks=r.close_remarks,
 cancel_requested_at=r.cancel_requested_at,cancel_requested_by=r.cancel_requested_by,cancel_reason=r.cancel_reason WHERE id=rid;
 INSERT INTO petty_cash_activity(request_id,organization_id,actor_id,action,from_status,to_status,remark,metadata) VALUES(rid,r.organization_id,actor,CASE WHEN action='cancel' AND r.status<>'cancelled' THEN 'cancel_requested' WHEN direct THEN 'approve' ELSE action END,before_status,r.status,CASE WHEN action='reassign' THEN concat_ws(' ',remark,'Allocator: '||(SELECT coalesce(full_name,email,'Assigned user') FROM users WHERE id=allocator)||'; approver: '||(SELECT coalesce(full_name,email,'Assigned user') FROM users WHERE id=approver)) ELSE remark END,jsonb_build_object('before',before_record,'after',to_jsonb(r))||CASE WHEN direct THEN '{"direct_approval":true}'::jsonb ELSE '{}'::jsonb END);
 RETURN to_jsonb(r);
END; $$;

-- Same as 2026-10-30 plus the department of each request.
CREATE OR REPLACE FUNCTION public.pc_report(actor uuid,org uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 WITH scoped AS (SELECT r.*,u.full_name requester_name,p.name property_name,
 CASE WHEN r.workflow_version=2 THEN coalesce((SELECT sum(e.amount) FROM petty_cash_expenses e WHERE e.request_id=r.id AND e.review_status<>'withdrawn'),0) ELSE coalesce((SELECT bills_total FROM petty_cash_settlement_status WHERE request_id=r.id),0) END spent,
 coalesce((SELECT count(*) FROM petty_cash_expenses e WHERE e.request_id=r.id AND e.review_status='rejected'),0) unresolved_proofs,
 CASE WHEN r.workflow_version=2 THEN pc_balance(org,r.requester_id,r.id) WHEN r.request_type='reimbursement' THEN 0 ELSE coalesce((SELECT unaccounted FROM petty_cash_settlement_status WHERE request_id=r.id AND is_open_advance),0) END balance
 , (SELECT full_name FROM users WHERE id=r.assigned_allocator_id) assigned_allocator_name, (SELECT full_name FROM users WHERE id=r.assigned_approver_id) assigned_approver_name
 FROM pc_requests(actor,org) r JOIN users u ON u.id=r.requester_id JOIN properties p ON p.id=r.property_id)
 SELECT jsonb_build_object('totals',jsonb_build_object('requested',coalesce(sum(amount_requested),0),'allocated',coalesce(sum(allocated_amount),0),'approved',coalesce(sum(approved_amount),0),'paid',coalesce(sum(paid_amount),0),'spent',coalesce(sum(spent),0),'balance',coalesce(sum(balance),0),'unresolved_proofs',coalesce(sum(unresolved_proofs),0),'requests',count(*)),
 'rows',coalesce(jsonb_agg(jsonb_build_object('id',id,'request_no',request_no,'requester_id',requester_id,'requester_name',requester_name,'property_id',property_id,'property_name',property_name,'department',department,'status',status,'request_type',request_type,'workflow_version',workflow_version,'created_at',created_at,'requested',amount_requested,'allocated',coalesce(allocated_amount,0),'approved',coalesce(approved_amount,0),'assigned_allocator_id',assigned_allocator_id,'assigned_allocator_name',assigned_allocator_name,'assigned_approver_name',assigned_approver_name,'assigned_approver_id',assigned_approver_id,'paid',coalesce(paid_amount,0),'spent',spent,'balance',balance,'unresolved_proofs',unresolved_proofs) ORDER BY created_at DESC),'[]'::jsonb)) FROM scoped; $$;

REVOKE ALL ON FUNCTION public.pc_resolve_routing(uuid,uuid,text), public.pc_is_routed(uuid,uuid,text,uuid,text),
 public.pc_set_department_routing(uuid,uuid,uuid,uuid,uuid,uuid), public.pc_remove_department_routing(uuid,uuid,uuid,uuid),
 public.pc_reroute_pending(uuid,uuid,uuid),
 public.pc_set_routing(uuid,uuid,uuid,uuid,uuid[],uuid[],numeric), public.pc_create_request(uuid,uuid,jsonb),
 public.pc_action(uuid,uuid,text,jsonb), public.pc_report(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pc_resolve_routing(uuid,uuid,text), public.pc_is_routed(uuid,uuid,text,uuid,text),
 public.pc_set_department_routing(uuid,uuid,uuid,uuid,uuid,uuid), public.pc_remove_department_routing(uuid,uuid,uuid,uuid),
 public.pc_reroute_pending(uuid,uuid,uuid),
 public.pc_set_routing(uuid,uuid,uuid,uuid,uuid[],uuid[],numeric), public.pc_create_request(uuid,uuid,jsonb),
 public.pc_action(uuid,uuid,text,jsonb), public.pc_report(uuid,uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;

-- Checks (read-only). Expected: table_ready = true, department_setups = 0 on the first run, functions_ready = 5.
SELECT to_regclass('public.petty_cash_department_assignments') IS NOT NULL AS table_ready,
 (SELECT count(*) FROM public.petty_cash_department_assignments) AS department_setups,
 (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('pc_resolve_routing','pc_is_routed','pc_set_department_routing','pc_remove_department_routing','pc_reroute_pending')) AS functions_ready;
