-- Monthly reimbursement claims -> event_outbox.
-- Writes one REIMBURSEMENT_CLAIM_* event when a claim is submitted, approved, rejected or paid.
-- The outbox sweeper (/api/cron/sweep-outbox) dispatches it, and Settings -> Notifications ->
-- Reimbursements decides who is told and on which channels (email, push, WhatsApp).
-- Safe to run more than once. No data is changed and no notifications are replayed.
BEGIN;

CREATE OR REPLACE FUNCTION public.fn_reimbursement_claim_outbox()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_event text;
    v_requester_name text;
    v_manager_name text;
    v_total numeric;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
        RETURN NEW;
    END IF;

    v_event := CASE NEW.status
        WHEN 'submitted' THEN 'REIMBURSEMENT_CLAIM_SUBMITTED'
        WHEN 'approved'  THEN 'REIMBURSEMENT_CLAIM_APPROVED'
        WHEN 'rejected'  THEN 'REIMBURSEMENT_CLAIM_REJECTED'
        WHEN 'paid'      THEN 'REIMBURSEMENT_CLAIM_PAID'
        ELSE NULL
    END;
    IF v_event IS NULL THEN
        RETURN NEW;
    END IF;

    SELECT full_name INTO v_requester_name FROM users WHERE id = NEW.requester_id;
    SELECT full_name INTO v_manager_name FROM users WHERE id = NEW.manager_id;
    SELECT coalesce(sum(CASE WHEN (row->>'amount') ~ '^\d{1,10}(\.\d{1,2})?$' THEN (row->>'amount')::numeric ELSE 0 END), 0)
      INTO v_total
      FROM jsonb_array_elements(NEW.expenses) AS row;

    INSERT INTO event_outbox (event_type, entity_id, payload)
    VALUES (v_event, NEW.id, jsonb_build_object(
        'claim_id', NEW.id,
        'id', NEW.id,
        'organization_id', NEW.organization_id,
        'month', to_char(NEW.month, 'YYYY-MM'),
        'status', NEW.status,
        'old_status', CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END,
        'requester_id', NEW.requester_id,
        'requester_name', coalesce(v_requester_name, 'Employee'),
        'manager_id', NEW.manager_id,
        'manager_name', coalesce(v_manager_name, 'Manager'),
        'paid_by', NEW.paid_by,
        'expense_count', jsonb_array_length(NEW.expenses),
        'total_amount', v_total::numeric(18,2)::text,
        'rejection_reason', NEW.rejection_reason,
        'occurred_at', now()
    ));
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reimbursement_claim_outbox ON public.reimbursement_monthly_claims;
CREATE TRIGGER trg_reimbursement_claim_outbox
    AFTER INSERT OR UPDATE OF status ON public.reimbursement_monthly_claims
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_reimbursement_claim_outbox();

REVOKE ALL ON FUNCTION public.fn_reimbursement_claim_outbox() FROM PUBLIC, anon, authenticated;

COMMIT;
