import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import type { PettyCashAccess } from '@/backend/lib/pettyCash/access';
import type { ClaimScope, VisibilityRule } from '@/frontend/lib/reimbursements/visibility';

export const visibilityTable = 'reimbursement_claim_visibility';
export const visibilityUnavailable = (code?: string) => code === 'PGRST205' || code === '42P01';

export function resolveClaimScope(access: Pick<PettyCashAccess, 'user' | 'roles' | 'isAdmin'>, rules: VisibilityRule[]): ClaimScope {
    const employee = rules.find(rule => rule.subject_type === 'employee' && rule.subject === access.user.id);
    if (employee?.scope) return employee.scope;
    const roles = rules.filter(rule => rule.subject_type === 'role' && access.roles.includes(rule.subject));
    if (roles.some(rule => rule.scope === 'assigned')) return 'assigned';
    return roles.some(rule => rule.scope === 'all') || access.isAdmin ? 'all' : 'assigned';
}

export async function claimScope(access: PettyCashAccess): Promise<ClaimScope | NextResponse> {
    const { data, error } = await supabaseAdmin.from(visibilityTable).select('subject_type, subject, scope')
        .eq('organization_id', access.organizationId).in('subject', [access.user.id, ...access.roles]);
    if (visibilityUnavailable(error?.code)) return 'assigned';
    if (error) return NextResponse.json({ error: 'Could not verify reimbursement claim visibility.' }, { status: 503 });
    return resolveClaimScope(access, (data ?? []) as VisibilityRule[]);
}
