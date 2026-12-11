-- Petty cash for org-level internal roles (owner 2026-12-11).
--
-- Tech, IT, Design, HR, HR Head, BD, Procurement, Accounts and other internal people who hold only an
-- ORGANIZATION membership (no property membership) already see Petty Cash and Reimbursements in their
-- console, but pc_eligible_properties returned no property for them, so pc_create_request always failed
-- with "Select an assigned property". An org-level internal member works for the whole organization, so
-- they may now raise a request against any active property of that organization.
--
-- Only "which property may the requester pick" changes. Who can READ a request (pc_can_read), and who
-- allocates, approves and pays it (property routing + accounts) are unchanged. Tenant, vendor, client and
-- resident memberships stay excluded, matching isInternalPettyCashRole in backend/lib/pettyCash/access.ts.
-- backend/lib/pettyCash/access.ts mirrors this rule for the property picker.

CREATE OR REPLACE FUNCTION public.pc_eligible_properties(actor uuid, org uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
 SELECT CASE
   WHEN pc_super(actor, org) OR EXISTS(SELECT 1 FROM users WHERE id=actor AND is_master_admin)
     OR EXISTS(SELECT 1 FROM organization_memberships m WHERE m.user_id=actor AND m.organization_id=org AND m.is_active
       AND coalesce(m.role::text, '') <> '' AND m.role::text !~* '(tenant|vendor)' AND lower(m.role::text) NOT IN ('client','resident')) THEN
     (SELECT coalesce(array_agg(p.id ORDER BY p.name), '{}'::uuid[]) FROM properties p WHERE p.organization_id=org AND p.deleted_at IS NULL AND coalesce(p.is_active, true))
   ELSE
     (SELECT coalesce(array_agg(DISTINCT p.id), '{}'::uuid[]) FROM property_memberships m JOIN properties p ON p.id=m.property_id
      WHERE m.user_id=actor AND m.organization_id=org AND p.organization_id=org AND m.is_active
      AND p.deleted_at IS NULL AND coalesce(p.is_active, true)
      AND coalesce(m.role::text, '') <> '' AND m.role::text !~* '(tenant|vendor)')
 END; $$;
