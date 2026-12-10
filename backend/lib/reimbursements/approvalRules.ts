// Approval flows for monthly reimbursement claims.
//
// An admin sets up, per organization, a default list of steps and optional per-property
// overrides (reimbursement_approval_flows). Each step is either the employee's reporting
// manager or a fixed list of people; any one person on a step can approve it. When a claim
// is submitted the steps are frozen on the claim (approval_steps) with the people resolved,
// so later config edits never re-route claims already in review.
//
// Pure rules only (no database), so they can be unit-tested. Loading lives in approvalFlow.ts.
import type { ClaimStep, FlowStep, RoutePreview } from '@/frontend/lib/reimbursements/monthly';

export type ResolvedFlow = {
    propertyId: string | null;
    source: RoutePreview['source'];
    steps: FlowStep[];
    payerIds: string[];
};

/** Used when an organization has not set up any flow: the old single manager step. */
export const BUILTIN_STEPS: FlowStep[] = [{ id: 'manager', name: 'Reporting manager', type: 'manager', user_ids: [] }];

export type FlowRow = { property_id: string | null; steps: unknown; payer_ids: string[] | null };

/** Picks the property's flow, else the organization default, else the built-in manager step. */
export function chooseFlow(rows: FlowRow[], propertyId: string | null): ResolvedFlow {
    const own = propertyId ? rows.find(row => row.property_id === propertyId) : undefined;
    const fallback = rows.find(row => row.property_id === null);
    const row = own ?? fallback;
    const steps = Array.isArray(row?.steps) ? (row.steps as FlowStep[]) : [];
    if (!row || steps.length === 0) return { propertyId, source: 'builtin', steps: BUILTIN_STEPS, payerIds: [] };
    return { propertyId, source: own ? 'property' : 'default', steps, payerIds: row.payer_ids ?? [] };
}

/** An employee's home property: their only active property membership, otherwise none. */
export function homeProperty(propertyIds: string[]): string | null {
    const unique = [...new Set(propertyIds.filter(Boolean))];
    return unique.length === 1 ? unique[0] : null;
}

/** Freezes the flow onto a claim. Returns an error message when a step would have nobody to approve it. */
export function buildClaimSteps(steps: FlowStep[], requesterId: string, managerId: string | null): { steps: ClaimStep[] } | { error: string } {
    const built: ClaimStep[] = [];
    for (const step of steps) {
        const ids = step.type === 'manager' ? (managerId ? [managerId] : []) : [...new Set(step.user_ids)];
        const approvers = ids.filter(id => id !== requesterId);
        if (approvers.length === 0) {
            return {
                error: step.type === 'manager'
                    ? 'Choose the manager who should approve this claim.'
                    : `Nobody other than you can approve the "${step.name}" step. Ask your admin to add an approver to it.`,
            };
        }
        built.push({ name: step.name, type: step.type, approver_ids: approvers, status: built.length === 0 ? 'pending' : 'waiting' });
    }
    return { steps: built };
}

/** Steps for a claim submitted before approval flows existed: one step for its manager. */
export function claimSteps(claim: { approval_steps?: ClaimStep[] | null; manager_id: string | null; status: string }): ClaimStep[] {
    if (Array.isArray(claim.approval_steps) && claim.approval_steps.length > 0) return claim.approval_steps;
    if (!claim.manager_id || claim.status === 'draft') return [];
    const status: ClaimStep['status'] = claim.status === 'submitted' ? 'pending' : claim.status === 'rejected' ? 'rejected' : 'approved';
    return [{ name: 'Reporting manager', type: 'manager', approver_ids: [claim.manager_id], status }];
}

export function isMyTurn(claim: { status: string; current_step?: number | null; approval_steps?: ClaimStep[] | null; manager_id: string | null }, userId: string) {
    if (claim.status !== 'submitted') return false;
    const step = claimSteps(claim)[claim.current_step ?? 0];
    return Boolean(step?.approver_ids.includes(userId));
}

export function isApproverOnClaim(claim: { approval_steps?: ClaimStep[] | null; manager_id: string | null; status: string }, userId: string) {
    return claimSteps(claim).some(step => step.approver_ids.includes(userId));
}

export type Decision =
    | { ok: true; steps: ClaimStep[]; currentStep: number; status: 'submitted' | 'approved' | 'rejected' }
    | { ok: false; error: string };

/** Applies one approver's decision to the step the claim is waiting on. */
export function decide(steps: ClaimStep[], currentStep: number, actorId: string, action: 'approve' | 'reject', now: string, remarks?: string | null): Decision {
    const step = steps[currentStep];
    if (!step || step.status !== 'pending') return { ok: false, error: 'This claim is not waiting for approval.' };
    if (!step.approver_ids.includes(actorId)) return { ok: false, error: 'This step is waiting for someone else.' };
    const next = steps.map(item => ({ ...item }));
    next[currentStep] = { ...step, status: action === 'approve' ? 'approved' : 'rejected', acted_by: actorId, acted_at: now, remarks: remarks || null };
    if (action === 'reject') return { ok: true, steps: next, currentStep, status: 'rejected' };
    if (currentStep + 1 >= next.length) return { ok: true, steps: next, currentStep, status: 'approved' };
    next[currentStep + 1] = { ...next[currentStep + 1], status: 'pending' };
    return { ok: true, steps: next, currentStep: currentStep + 1, status: 'submitted' };
}

/** Strips names and other display-only fields before a step list is written back. */
export const storableSteps = (steps: ClaimStep[]): ClaimStep[] =>
    steps.map(({ name, type, approver_ids, status, acted_by, acted_at, remarks }) => ({ name, type, approver_ids, status, acted_by: acted_by ?? null, acted_at: acted_at ?? null, remarks: remarks ?? null }));
