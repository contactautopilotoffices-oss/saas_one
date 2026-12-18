import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/frontend/utils/supabase/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { departmentStagesFor } from './departments';

export const isInternalPettyCashRole = (role: string | null | undefined) => Boolean(role && !/tenant|vendor/i.test(role) && !['client', 'resident'].includes(role.toLowerCase()));
export interface PettyCashAccess {
    user: { id: string; email?: string };
    isMasterAdmin: boolean;
    organizationId: string;
    isAdmin: boolean;
    isOrganizationSuperAdmin?: boolean;
    canManageRouting: boolean;
    canAllocate: boolean;
    canApprove: boolean;
    canDisburse: boolean;
    /** Every allocation this person handles is also theirs to approve, so it takes one step. */
    allocatesAndApproves: boolean;
    propertyIds: string[];
    roles: string[];
}
export function readOrgId(request: NextRequest, body?: Record<string, unknown>): string | null {
    const q = new URL(request.url).searchParams;
    return q.get('org_id') || q.get('organization_id') || q.get('orgId') || String(body?.organization_id || body?.org_id || '') || null;
}
export async function resolvePettyCashAccess(request: NextRequest, org?: string | null): Promise<PettyCashAccess | NextResponse> {
    const client = await createClient();
    let user = (await client.auth.getUser()).data.user;
    if (!user) {
        const header = request.headers.get('authorization') || '';
        if (/^bearer /i.test(header)) user = (await supabaseAdmin.auth.getUser(header.slice(7))).data.user;
    }
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    return resolvePettyCashAccessForUser({ id: user.id, email: user.email }, org);
}
export async function resolvePettyCashAccessForUser(user: { id: string; email?: string }, org?: string | null): Promise<PettyCashAccess | NextResponse> {
    const [profile, pm, om] = await Promise.all([
        supabaseAdmin.from('users').select('is_master_admin').eq('id', user.id).maybeSingle(),
        supabaseAdmin.from('property_memberships').select('organization_id,property_id,role').eq('user_id', user.id).eq('is_active', true),
        supabaseAdmin.from('organization_memberships').select('organization_id,role').eq('user_id', user.id).eq('is_active', true),
    ]);
    if (profile.error || pm.error || om.error) return NextResponse.json({ error: 'Could not verify petty cash access' }, { status: 503 });
    const master = Boolean(profile.data?.is_master_admin);
    const memberships = [...(pm.data || []), ...(om.data || [])].filter(m => isInternalPettyCashRole(m.role));
    const orgs = [...new Set(memberships.map(m => m.organization_id).filter(Boolean))];
    const organizationId = org || (orgs.length === 1 ? orgs[0] : null);
    if (!organizationId) return NextResponse.json({ error: 'organization_id is required' }, { status: 400 });
    if (!master && !orgs.includes(organizationId)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    if (master) {
        const { error } = await supabaseAdmin.rpc('pc_audit_support', { actor: user.id, org: organizationId });
        if (error) return NextResponse.json({ error: 'Could not verify and audit selected-organization support access' }, { status: 503 });
    }
    const roles = [...new Set(memberships.filter(m => m.organization_id === organizationId).map(m => m.role as string))];
    const canManageRouting = roles.some(r => r === 'org_super_admin' || r === 'ops_super_admin');
    const isAdmin = master || canManageRouting;
    const isOrganizationSuperAdmin = Boolean(om.data?.some(m => m.organization_id === organizationId && m.role === 'org_super_admin'));

    // Owner 2026-12-11: an org-level internal member (Tech, IT, Design, HR, BD, Procurement, Accounts…) works for the
    // whole organization, so they may raise requests for any of its properties. Mirrors pc_eligible_properties
    // (supabase/migrations/20261211000001_petty_cash_org_member_properties.sql). Read access is unchanged.
    const isOrgMember = Boolean(om.data?.some(m => m.organization_id === organizationId && isInternalPettyCashRole(m.role)));
    let propertyIds: string[];
    if (isAdmin || isOrgMember) {
        const { data: allProps } = await supabaseAdmin
            .from('properties')
            .select('id')
            .eq('organization_id', organizationId)
            .is('deleted_at', null)
            .eq('is_active', true);
        propertyIds = (allProps || []).map(p => p.id);
    } else {
        propertyIds = [...new Set((pm.data || []).filter(m => m.organization_id === organizationId && isInternalPettyCashRole(m.role)).map(m => m.property_id))];
    }

    const [assignments, assigned, departmentStages] = await Promise.all([
        supabaseAdmin.from('petty_cash_property_assignments').select('kind,property_id,is_primary').eq('organization_id', organizationId).eq('user_id', user.id).eq('is_active', true),
        supabaseAdmin.from('petty_cash_requests').select('assigned_allocator_id,assigned_approver_id,status').eq('organization_id', organizationId).or(`assigned_allocator_id.eq.${user.id},assigned_approver_id.eq.${user.id}`).order('created_at', { ascending: false }).limit(200),
        departmentStagesFor(organizationId, user.id),
    ]);
    if (assignments.error || assigned.error || departmentStages.error) return NextResponse.json({ error: 'Petty cash workflow migration must be applied before using this module' }, { status: 503 });
    // One person in both roles decides once, at allocation, so those pairs never give a separate approval stage.
    const routed = assignments.data || [];
    const allocatesProperty = (propertyId: string) => routed.some(a => a.kind === 'allocator' && a.is_primary && a.property_id === propertyId);
    const history = (assigned.data || []).map(a => ({ allocates: a.assigned_allocator_id === user.id, approves: a.assigned_approver_id === user.id, open: ['submitted', 'pending_approval', 'sent_back'].includes(a.status) }));
    // Live work only: today's routing plus requests still waiting. Finished requests keep the history tab but not an empty queue.
    const pairs = [
        ...history.filter(a => a.open),
        ...(departmentStages.data || []).map(a => ({ allocates: a.allocator_id === user.id, approves: a.approver_id === user.id })),
        ...routed.map(a => a.kind === 'allocator'
            ? { allocates: true, approves: a.is_primary && routed.some(b => b.kind === 'approver' && b.is_primary && b.property_id === a.property_id) }
            : { allocates: a.is_primary && allocatesProperty(a.property_id), approves: true }),
    ];
    const allocations = pairs.filter(pair => pair.allocates);
    const canAllocate = allocations.length > 0 || history.some(a => a.allocates);
    return {
        user, organizationId, roles, propertyIds, isMasterAdmin: master, isAdmin, isOrganizationSuperAdmin, canManageRouting,
        canAllocate,
        canApprove: pairs.some(pair => pair.approves && !pair.allocates) || (!canAllocate && history.some(a => a.approves)),
        allocatesAndApproves: allocations.length > 0 && allocations.every(pair => pair.approves),
        canDisburse: roles.includes('accounts'),
    };
}
export function isPettyCashAccessError(value: PettyCashAccess | NextResponse): value is NextResponse { return value instanceof NextResponse; }
