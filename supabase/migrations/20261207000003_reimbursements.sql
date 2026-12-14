CREATE TABLE IF NOT EXISTS public.reimbursements (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    property_id uuid REFERENCES public.properties(id) ON DELETE SET NULL,
    requester_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    title text NOT NULL,
    category text NOT NULL DEFAULT 'other',
    amount numeric(12, 2) NOT NULL CHECK (amount > 0),
    expense_date date NOT NULL DEFAULT CURRENT_DATE,
    description text,
    receipt_url text,
    status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'paid')),
    reviewed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    reviewed_at timestamptz,
    rejection_reason text,
    paid_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reimbursements_org_status_created
    ON public.reimbursements (organization_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reimbursements_requester_created
    ON public.reimbursements (requester_id, created_at DESC);

ALTER TABLE public.reimbursements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "reimbursements_org_read" ON public.reimbursements;
CREATE POLICY "reimbursements_org_read" ON public.reimbursements
    FOR SELECT TO authenticated
    USING (
        requester_id = auth.uid()
        OR EXISTS (
            SELECT 1 FROM public.organization_memberships om
            WHERE om.organization_id = reimbursements.organization_id
              AND om.user_id = auth.uid()
              AND om.is_active = true
        )
    );
