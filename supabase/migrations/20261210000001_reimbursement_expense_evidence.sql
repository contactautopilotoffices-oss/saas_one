BEGIN;

ALTER TABLE public.reimbursement_monthly_claims
    ADD COLUMN IF NOT EXISTS expense_evidence_requests jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(expense_evidence_requests) = 'array');

CREATE OR REPLACE FUNCTION public.fn_reimbursement_expense_evidence_outbox()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_event text;
    v_count integer;
    v_requester_name text;
    v_approvers jsonb;
BEGIN
    v_count := jsonb_array_length(NEW.expense_evidence_requests) - jsonb_array_length(OLD.expense_evidence_requests);
    IF v_count > 0 THEN
        v_event := 'REIMBURSEMENT_CLAIM_EVIDENCE_REQUESTED';
    ELSE
        v_event := 'REIMBURSEMENT_CLAIM_EVIDENCE_PROVIDED';
        SELECT count(*) INTO v_count
        FROM jsonb_array_elements(NEW.expense_evidence_requests) AS current_request(value)
        JOIN jsonb_array_elements(OLD.expense_evidence_requests) AS previous_request(value)
          ON current_request.value->>'id' = previous_request.value->>'id'
        WHERE current_request.value ? 'response' AND NOT (previous_request.value ? 'response');
        IF v_count = 0 THEN RETURN NEW; END IF;
    END IF;

    SELECT full_name INTO v_requester_name FROM public.users WHERE id = NEW.requester_id;
    v_approvers := NEW.approval_steps -> NEW.current_step -> 'approver_ids';
    INSERT INTO public.event_outbox(event_type, entity_id, payload)
    VALUES (v_event, NEW.id, jsonb_build_object(
        'claim_id', NEW.id, 'organization_id', NEW.organization_id, 'property_id', NEW.property_id,
        'month', to_char(NEW.month, 'YYYY-MM'), 'status', NEW.status, 'expense_count', v_count,
        'requester_id', NEW.requester_id, 'requester_name', v_requester_name, 'manager_id', NEW.manager_id,
        'approver_ids', v_approvers
    ));
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reimbursement_expense_evidence_outbox ON public.reimbursement_monthly_claims;
CREATE TRIGGER trg_reimbursement_expense_evidence_outbox
    AFTER UPDATE OF expense_evidence_requests ON public.reimbursement_monthly_claims
    FOR EACH ROW WHEN (NEW.status = 'submitted' AND NEW.expense_evidence_requests IS DISTINCT FROM OLD.expense_evidence_requests)
    EXECUTE FUNCTION public.fn_reimbursement_expense_evidence_outbox();

REVOKE ALL ON FUNCTION public.fn_reimbursement_expense_evidence_outbox() FROM PUBLIC, anon, authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
