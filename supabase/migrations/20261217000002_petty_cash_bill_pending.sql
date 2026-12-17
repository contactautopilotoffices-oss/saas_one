-- Migration: Petty Cash - "Bill pending" (save now, add the bill later)
--
-- Per property, admins turn this on in Property Routing (properties.petty_cash_allow_bill_pending, off by default).
-- Off: the normal rule, bills over the limit must be uploaded. On: an expense can be saved with "bill to follow"
-- ticked even when it is above the property's bill limit.
-- It carries a Bill pending tag; the requester adds the bill later with "Add bill" (pc_add_bill).
-- Accounts cannot accept a bill-pending expense, and so the request cannot be closed, until the bill is in.
--
-- pc_expense below is the 20261113000005 definition with only the bill-pending changes (marked "bill pending").
-- Idempotent: safe to run more than once.
BEGIN;

ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS petty_cash_allow_bill_pending boolean NOT NULL DEFAULT false;

ALTER TABLE public.petty_cash_expenses
  ADD COLUMN IF NOT EXISTS bill_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS bill_added_at timestamptz;

CREATE INDEX IF NOT EXISTS petty_cash_expenses_bill_pending_idx
  ON public.petty_cash_expenses(request_id) WHERE bill_pending;

CREATE OR REPLACE FUNCTION public.pc_expense(actor uuid, rid uuid, body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
 r petty_cash_requests;
 e petty_cash_expenses;
 amount numeric;
 key uuid;
 threshold numeric;
 mode text;
 docs_count int;
 reason text;
 ref text;
 bill_date date;
 request_date date;
 is_no_bill boolean;
 pending boolean; -- bill pending
 allow_pending boolean; -- bill pending: property switch
BEGIN
 SELECT * INTO r FROM petty_cash_requests WHERE id=rid;
 IF r.requester_id IS DISTINCT FROM actor OR NOT pc_internal(actor, r.organization_id, r.property_id) THEN
   RAISE EXCEPTION 'Forbidden';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(r.organization_id::text||actor::text, 0));
 SELECT * INTO r FROM petty_cash_requests WHERE id=rid FOR UPDATE;
 key := (body->>'idempotency_key')::uuid;
 IF key IS NULL THEN RAISE EXCEPTION 'Idempotency key required'; END IF;
 SELECT * INTO e FROM petty_cash_expenses WHERE requester_id=actor AND idempotency_key=key;
 IF e.id IS NOT NULL THEN
  IF e.request_id<>rid OR e.amount IS DISTINCT FROM (body->>'amount')::numeric OR e.description IS DISTINCT FROM trim(body->>'description') OR e.category IS DISTINCT FROM body->>'category' OR e.vendor IS DISTINCT FROM body->>'vendor' OR e.expense_date IS DISTINCT FROM (body->>'expense_date')::date OR e.payment_mode IS DISTINCT FROM body->>'payment_mode' OR e.payment_ref IS DISTINCT FROM body->>'payment_ref' OR EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(body->'documents','[]'::jsonb)) doc WHERE NOT EXISTS(SELECT 1 FROM petty_cash_documents d WHERE d.expense_id=e.id AND d.upload_id=(doc->>'upload_id')::uuid)) THEN
    RAISE EXCEPTION 'Idempotency key belongs to another expense';
  END IF;
  RETURN to_jsonb(e);
 END IF;
 IF r.workflow_version<>2 OR r.status NOT IN ('paid','settlement_submitted') THEN RAISE EXCEPTION 'Invalid expense stage'; END IF;
 IF r.cancel_requested_at IS NOT NULL THEN RAISE EXCEPTION 'Cancellation requested; no new expenses. Return the cash to accounts'; END IF;
 amount := (body->>'amount')::numeric;
 IF amount IS NULL OR amount<=0 OR amount<>round(amount,2) OR amount::text IN ('NaN','Infinity','-Infinity') OR amount>pc_balance(r.organization_id,actor,rid) THEN
   RAISE EXCEPTION 'Invalid expense amount or insufficient balance';
 END IF;
 IF length(trim(coalesce(body->>'description','')))=0 OR length(trim(coalesce(body->>'category','')))=0 OR length(trim(coalesce(body->>'vendor','')))=0 OR nullif(body->>'expense_date','') IS NULL OR (body->>'expense_date')::date>(now() AT TIME ZONE 'Asia/Kolkata')::date THEN
   RAISE EXCEPTION 'Complete expense details and valid date are required';
 END IF;
 bill_date := (body->>'expense_date')::date;
 request_date := (r.created_at AT TIME ZONE 'Asia/Kolkata')::date;
 IF bill_date < request_date THEN
   RAISE EXCEPTION 'Bill date cannot be before the request date (%)', to_char(request_date,'DD Mon YYYY');
 END IF;
 IF coalesce(body->>'payment_mode','') NOT IN ('Cash','UPI','Bank Transfer','Company Card','Other') OR (body->>'payment_mode'<>'Cash' AND length(trim(coalesce(body->>'payment_ref','')))=0) THEN
   RAISE EXCEPTION 'Payment details required';
 END IF;

 mode := coalesce(body->>'spend_mode', 'Operation');
 IF mode NOT IN ('Operation', 'Client') THEN
   RAISE EXCEPTION 'Invalid spend mode; must be Operation or Client';
 END IF;

 SELECT coalesce(p.petty_cash_proof_threshold, 500.00), coalesce(p.petty_cash_allow_bill_pending, false) INTO threshold, allow_pending FROM properties p WHERE p.id=r.property_id;
 IF threshold IS NULL THEN threshold := 500.00; END IF;
 docs_count := jsonb_array_length(coalesce(body->'documents', '[]'::jsonb));
 -- bill pending: only when no file is attached now, and only where the property allows it
 pending := coalesce((body->>'bill_pending')::boolean, false) AND docs_count = 0;
 IF pending AND NOT coalesce(allow_pending, false) THEN
   RAISE EXCEPTION 'Adding the bill later is not turned on for this property. Upload the bill now';
 END IF;
 IF amount > threshold AND docs_count = 0 AND NOT pending THEN
   RAISE EXCEPTION 'Proof / bill is required for expenses exceeding ₹%', threshold;
 END IF;

 is_no_bill := coalesce((body->>'has_no_bill')::boolean, (body->>'is_no_bill')::boolean, docs_count = 0);
 reason := nullif(trim(coalesce(body->>'no_bill_reason','')),'');

 IF docs_count = 0 AND NOT pending AND length(coalesce(reason,'')) < 10 THEN
   RAISE EXCEPTION 'Explain why there is no bill (at least 10 characters)';
 END IF;

 -- When amount <= threshold:
 -- If documents are attached under standard bill upload (is_no_bill = false), clear reason.
 -- If is_no_bill = true (chat screenshot or unbilled), preserve the reason.
 IF docs_count > 0 AND NOT is_no_bill THEN
   reason := null;
 END IF;

 -- Reason can never replace a required bill over threshold (a bill-pending note is kept: the bill still has to come)
 IF amount > threshold AND NOT pending THEN
   reason := null;
 END IF;

 ref := trim(coalesce(body->>'payment_ref', ''));
 IF body->>'payment_mode'<>'Cash' AND length(ref) > 0 AND EXISTS (
   SELECT 1 FROM petty_cash_expenses ex
   WHERE ex.organization_id = r.organization_id
     AND ex.payment_mode <> 'Cash'
     AND lower(trim(ex.payment_ref)) = lower(ref)
     AND ex.review_status NOT IN ('rejected','withdrawn')
 ) THEN
   RAISE EXCEPTION 'Duplicate payment reference: % was already claimed in this organization', ref;
 END IF;

 INSERT INTO petty_cash_expenses(request_id,organization_id,property_id,requester_id,amount,description,category,vendor,expense_date,payment_mode,payment_ref,spend_mode,no_bill_reason,idempotency_key,bill_pending)
 VALUES(rid,r.organization_id,r.property_id,actor,amount,trim(body->>'description'),body->>'category',body->>'vendor',bill_date,body->>'payment_mode',body->>'payment_ref',mode,reason,key,pending) RETURNING * INTO e;
 PERFORM pc_attach(actor,rid,coalesce(body->'documents','[]'::jsonb),'settlement',e.id);
 INSERT INTO petty_cash_wallet_entries(organization_id,requester_id,request_id,expense_id,kind,amount,actor_id) VALUES(r.organization_id,actor,rid,e.id,'debit',amount,actor);
 UPDATE petty_cash_requests SET actual_spent=(SELECT sum(ex.amount) FROM petty_cash_expenses ex WHERE ex.request_id=rid AND ex.review_status<>'withdrawn'),version=version+1,updated_at=now() WHERE id=rid;
 INSERT INTO petty_cash_activity(request_id,organization_id,actor_id,action,remark,metadata) VALUES(rid,r.organization_id,actor,'expense_recorded',e.description||' ('||amount||' - '||mode||')'||CASE WHEN pending THEN ' [bill pending]' ELSE '' END,jsonb_build_object('expense_id',e.id,'bill_pending',pending));
 RETURN to_jsonb(e);
END; $$;

REVOKE ALL ON FUNCTION public.pc_expense(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pc_expense(uuid,uuid,jsonb) TO service_role;

-- Add the bill to a bill-pending expense. Only the person who recorded it; not on a closed request.
-- A rejected bill-pending expense goes back to pending review once the bill is in.
CREATE OR REPLACE FUNCTION public.pc_add_bill(actor uuid, eid uuid, body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE e petty_cash_expenses; r petty_cash_requests;
BEGIN
 SELECT * INTO e FROM petty_cash_expenses WHERE id=eid;
 IF e.id IS NULL THEN RAISE EXCEPTION 'Forbidden'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(e.organization_id::text||e.requester_id::text,0));
 SELECT * INTO r FROM petty_cash_requests WHERE id=e.request_id FOR UPDATE;
 IF r.status='closed' THEN RAISE EXCEPTION 'Closed expense cannot be changed'; END IF;
 SELECT * INTO e FROM petty_cash_expenses WHERE id=eid FOR UPDATE;
 IF e.requester_id<>actor OR NOT pc_internal(actor,e.organization_id,e.property_id) THEN RAISE EXCEPTION 'Forbidden'; END IF;
 IF NOT e.bill_pending THEN RAISE EXCEPTION 'This expense is not waiting for a bill'; END IF;
 IF e.review_status NOT IN ('pending','rejected') THEN RAISE EXCEPTION 'A % expense cannot take a bill', e.review_status; END IF;
 IF jsonb_array_length(coalesce(body->'documents','[]'::jsonb))=0 THEN RAISE EXCEPTION 'Attach the bill first'; END IF;
 PERFORM pc_attach(actor,e.request_id,body->'documents','settlement',eid);
 UPDATE petty_cash_expenses
    SET bill_pending=false, bill_added_at=now(),
        review_status='pending',
        review_remarks=CASE WHEN review_status='rejected' THEN null ELSE review_remarks END,
        reviewed_by=CASE WHEN review_status='rejected' THEN null ELSE reviewed_by END,
        reviewed_at=CASE WHEN review_status='rejected' THEN null ELSE reviewed_at END
  WHERE id=eid RETURNING * INTO e;
 UPDATE petty_cash_requests SET version=version+1,updated_at=now() WHERE id=e.request_id;
 INSERT INTO petty_cash_activity(request_id,organization_id,actor_id,action,remark,metadata)
 VALUES(e.request_id,e.organization_id,actor,'bill_added',e.description||' ('||e.amount||')',jsonb_build_object('expense_id',eid));
 RETURN to_jsonb(e);
END; $$;

REVOKE ALL ON FUNCTION public.pc_add_bill(uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pc_add_bill(uuid,uuid,jsonb) TO service_role;

-- A bill attached any other way (e.g. "Replace proof" after a rejection) also clears the pending flag.
CREATE OR REPLACE FUNCTION public.pc_bill_pending_clear() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
 IF NEW.expense_id IS NOT NULL THEN
   UPDATE petty_cash_expenses SET bill_pending=false, bill_added_at=coalesce(bill_added_at, now())
    WHERE id=NEW.expense_id AND bill_pending;
 END IF;
 RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS petty_cash_documents_bill_pending_clear ON public.petty_cash_documents;
CREATE TRIGGER petty_cash_documents_bill_pending_clear
 AFTER INSERT ON public.petty_cash_documents
 FOR EACH ROW EXECUTE FUNCTION public.pc_bill_pending_clear();

-- Accounts cannot accept an expense whose bill has not come in. Because closing a request needs every
-- expense accepted, this also keeps the request open until all bills are in.
CREATE OR REPLACE FUNCTION public.pc_bill_pending_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF NEW.review_status='accepted' AND NEW.bill_pending THEN
   RAISE EXCEPTION 'Bill is still pending. Ask the requester to add the bill before accepting this expense';
 END IF;
 RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS petty_cash_expenses_bill_pending_guard ON public.petty_cash_expenses;
CREATE TRIGGER petty_cash_expenses_bill_pending_guard
 BEFORE INSERT OR UPDATE OF review_status, bill_pending ON public.petty_cash_expenses
 FOR EACH ROW EXECUTE FUNCTION public.pc_bill_pending_guard();

-- One-off: turn the switch on for D Mafatlal Chambers, where Meena's sheet rows are waiting for bills.
-- An admin can untick it in Property Routing later; expenses already bill pending can still take their bill.
UPDATE public.properties SET petty_cash_allow_bill_pending=true
 WHERE id='4f0f44eb-5169-4c67-9d09-325016125a8d' AND NOT petty_cash_allow_bill_pending;

-- One-off: the 36 cash rows entered for PC-2026-00015 from the cash register sheet (17 Dec 2026) were saved
-- "bill to follow" before this feature existed. Mark them bill pending so Meena can use "Add bill" on them.
UPDATE public.petty_cash_expenses e
   SET bill_pending=true
 WHERE e.request_id='630e5b0d-de21-4448-bdd5-490c29f16386'
   AND e.no_bill_reason='Bill to follow - will upload later (entered from cash register sheet)'
   AND e.review_status IN ('pending','rejected')
   AND NOT e.bill_pending
   AND NOT EXISTS (SELECT 1 FROM public.petty_cash_documents d WHERE d.expense_id=e.id);

COMMIT;

-- Check (run after): expect bill_pending_rows = 36 once Meena's sheet rows are in.
-- SELECT count(*) FILTER (WHERE bill_pending) AS bill_pending_rows FROM petty_cash_expenses
--  WHERE request_id='630e5b0d-de21-4448-bdd5-490c29f16386';
