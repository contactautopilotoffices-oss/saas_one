CREATE TABLE public.reimbursement_monthly_claims (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    requester_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    month date NOT NULL CHECK (extract(day FROM month) = 1),
    expenses jsonb NOT NULL CHECK (jsonb_typeof(expenses) = 'array' AND jsonb_array_length(expenses) <= 500),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'paid')),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    manager_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
    submitted_at timestamptz,
    reviewed_at timestamptz,
    rejection_reason text,
    paid_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    paid_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, requester_id, month),
    CHECK (status = 'draft' OR (jsonb_array_length(expenses) > 0 AND submitted_at IS NOT NULL)),
    CHECK (manager_id IS DISTINCT FROM requester_id)
);

CREATE INDEX reimbursement_monthly_claims_inbox
    ON public.reimbursement_monthly_claims (organization_id, month, manager_id) WHERE status <> 'draft';

ALTER TABLE public.reimbursement_monthly_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reimbursement_monthly_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.reimbursement_monthly_claims TO service_role;
NOTIFY pgrst, 'reload schema';
