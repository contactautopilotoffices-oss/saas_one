-- Configurable approval steps for monthly reimbursement claims.
--
-- 1. reimbursement_approval_flows: one row per organization for the default flow
--    (property_id IS NULL) plus optional rows that override it for a property.
--    steps     = [{ "id", "name", "type": "manager" | "people", "user_ids": [uuid] }]
--    payer_ids = people who mark an approved claim paid (empty = Accounts role, as before).
-- 2. reimbursement_monthly_claims gains the property it was routed by, a snapshot of the
--    steps it must pass (with who approved each one), the step it is waiting on and its payers.
-- 3. The outbox trigger also fires when a claim moves to its next step, so the people on
--    that step are notified, and sends every approver of the waiting step (approver_ids).
--
-- Safe to run more than once. Existing claims keep working: a claim with no steps is
-- treated as a single "Reporting manager" step for its manager_id.
BEGIN;

CREATE TABLE IF NOT EXISTS public.reimbursement_approval_flows (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    property_id uuid REFERENCES public.properties(id) ON DELETE CASCADE,
    steps jsonb NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 1 AND 10),
    payer_ids uuid[] NOT NULL DEFAULT '{}',
    updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS reimbursement_approval_flows_scope_key
    ON public.reimbursement_approval_flows (organization_id, coalesce(property_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- Read and written only by the server (service role); no client policies.
ALTER TABLE public.reimbursement_approval_flows ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.reimbursement_monthly_claims
    ADD COLUMN IF NOT EXISTS property_id uuid REFERENCES public.properties(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS approval_steps jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS current_step integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS payer_ids uuid[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS reimbursement_monthly_claims_steps_idx
    ON public.reimbursement_monthly_claims USING gin (approval_steps jsonb_path_ops);
CREATE INDEX IF NOT EXISTS reimbursement_monthly_claims_payers_idx
    ON public.reimbursement_monthly_claims USING gin (payer_ids);

CREATE OR REPLACE FUNCTION public.fn_reimbursement_claim_outbox()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_event text;
    v_requester_name text;
    v_approver_ids jsonb;
    v_first_approver uuid;
    v_approver_name text;
    v_step_name text;
    v_actor uuid;
    v_total numeric;
BEGIN
    IF TG_OP = 'UPDATE'
       AND NEW.status IS NOT DISTINCT FROM OLD.status
       AND NOT (NEW.status = 'submitted' AND NEW.current_step IS DISTINCT FROM OLD.current_step) THEN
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

    -- People on the step the claim is waiting on (older claims: their manager).
    IF jsonb_array_length(NEW.approval_steps) > NEW.current_step THEN
        v_approver_ids := coalesce(NEW.approval_steps -> NEW.current_step -> 'approver_ids', '[]'::jsonb);
        v_step_name := NEW.approval_steps -> NEW.current_step ->> 'name';
        -- Approved / rejected: name the person who made the decision.
        IF NEW.status IN ('approved', 'rejected') THEN
            v_actor := nullif(NEW.approval_steps -> NEW.current_step ->> 'acted_by', '')::uuid;
        END IF;
    ELSIF NEW.manager_id IS NOT NULL THEN
        v_approver_ids := jsonb_build_array(NEW.manager_id);
    ELSE
        v_approver_ids := '[]'::jsonb;
    END IF;
    IF jsonb_array_length(v_approver_ids) > 0 THEN
        v_first_approver := (v_approver_ids ->> 0)::uuid;
    END IF;

    SELECT full_name INTO v_requester_name FROM users WHERE id = NEW.requester_id;
    SELECT full_name INTO v_approver_name FROM users WHERE id = coalesce(v_actor, v_first_approver, NEW.manager_id);
    SELECT coalesce(sum(CASE WHEN (row->>'amount') ~ '^\d{1,10}(\.\d{1,2})?$' THEN (row->>'amount')::numeric ELSE 0 END), 0)
      INTO v_total
      FROM jsonb_array_elements(NEW.expenses) AS row;

    INSERT INTO event_outbox (event_type, entity_id, payload)
    VALUES (v_event, NEW.id, jsonb_build_object(
        'claim_id', NEW.id,
        'id', NEW.id,
        'organization_id', NEW.organization_id,
        'property_id', NEW.property_id,
        'month', to_char(NEW.month, 'YYYY-MM'),
        'status', NEW.status,
        'old_status', CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END,
        'requester_id', NEW.requester_id,
        'requester_name', coalesce(v_requester_name, 'Employee'),
        'manager_id', coalesce(v_actor, v_first_approver, NEW.manager_id),
        'manager_name', coalesce(v_approver_name, 'Approver'),
        'approver_ids', v_approver_ids,
        'step_name', v_step_name,
        'step_number', NEW.current_step + 1,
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
    AFTER INSERT OR UPDATE OF status, current_step ON public.reimbursement_monthly_claims
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_reimbursement_claim_outbox();

REVOKE ALL ON FUNCTION public.fn_reimbursement_claim_outbox() FROM PUBLIC, anon, authenticated;

COMMIT;
