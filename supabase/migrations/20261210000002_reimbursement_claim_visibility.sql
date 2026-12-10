BEGIN;

CREATE TABLE IF NOT EXISTS public.reimbursement_claim_visibility (
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    subject_type text NOT NULL CHECK (subject_type IN ('role', 'employee')),
    subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 100),
    scope text NOT NULL CHECK (scope IN ('all', 'assigned')),
    PRIMARY KEY (organization_id, subject_type, subject)
);

ALTER TABLE public.reimbursement_claim_visibility ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reimbursement_claim_visibility FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reimbursement_claim_visibility TO service_role;

-- Cross-employee reads go through the server so they cannot bypass the visibility rules.
DROP POLICY IF EXISTS reimbursements_org_read ON public.reimbursements;
CREATE POLICY reimbursements_org_read ON public.reimbursements FOR SELECT TO authenticated
    USING (requester_id = auth.uid());

NOTIFY pgrst, 'reload schema';
COMMIT;
