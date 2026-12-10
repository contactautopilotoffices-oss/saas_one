import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolvePettyCashAccess, isPettyCashAccessError, readOrgId } from '@/backend/lib/pettyCash/access';
import { claimScope } from '@/backend/lib/reimbursements/visibility';

const SELECT_COLS = `
    id, organization_id, property_id, requester_id, title, category, amount,
    expense_date, description, receipt_url, status, reviewed_by, reviewed_at,
    rejection_reason, paid_at, created_at, updated_at,
    requester:users!reimbursements_requester_id_fkey(id, full_name, email),
    reviewer:users!reimbursements_reviewed_by_fkey(id, full_name, email),
    property:properties(id, name, code)
`;

export async function GET(request: NextRequest) {
    const access = await resolvePettyCashAccess(request, readOrgId(request));
    if (isPettyCashAccessError(access)) return access;
    const scope = await claimScope(access);
    if (scope instanceof NextResponse) return scope;

    const tab = request.nextUrl.searchParams.get('tab') || 'mine';
    const canReview = access.isAdmin || access.canApprove;
    const canDisburse = access.isAdmin || access.canDisburse;

    let query = supabaseAdmin
        .from('reimbursements')
        .select(SELECT_COLS)
        .eq('organization_id', access.organizationId)
        .order('created_at', { ascending: false })
        .limit(100);

    if (tab === 'team') {
        if (scope === 'assigned') query = query.eq('reviewed_by', access.user.id);
    } else {
        query = query.eq('requester_id', access.user.id);
    }

    const [{ data: rows, error }, { data: properties }] = await Promise.all([
        query,
        access.propertyIds.length > 0
            ? supabaseAdmin
                .from('properties')
                .select('id, name, code')
                .in('id', access.propertyIds)
                .is('deleted_at', null)
                .eq('is_active', true)
                .order('name')
            : Promise.resolve({ data: [] as Array<{ id: string; name: string; code: string | null }> }),
    ]);

    if (error) {
        if (error.code === 'PGRST205' || error.code === '42P01') {
            return NextResponse.json(
                { error: 'Reimbursements migration (20261207000003_reimbursements.sql) must be applied first.' },
                { status: 503 }
            );
        }
        return NextResponse.json({ error: error.message || 'Failed to load reimbursements' }, { status: 500 });
    }

    return NextResponse.json({
        reimbursements: rows || [],
        properties: properties || [],
        capabilities: { canReview, canDisburse, canViewTeam: scope === 'all' || canReview || canDisburse },
    });
}
