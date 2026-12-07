import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolvePettyCashAccess, isPettyCashAccessError, readOrgId } from '@/backend/lib/pettyCash/access';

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

    const tab = request.nextUrl.searchParams.get('tab') || 'mine';
    const canReview = access.isAdmin || access.canApprove;
    const canDisburse = access.isAdmin || access.canDisburse;

    let query = supabaseAdmin
        .from('reimbursements')
        .select(SELECT_COLS)
        .eq('organization_id', access.organizationId)
        .order('created_at', { ascending: false })
        .limit(100);

    if (tab === 'team' && (canReview || canDisburse)) {
        if (!access.isAdmin && access.propertyIds.length > 0) {
            query = query.or(`property_id.in.(${access.propertyIds.join(',')}),property_id.is.null`);
        }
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
        capabilities: { canReview, canDisburse },
    });
}

export async function POST(request: NextRequest) {
    const body = await request.json().catch(() => null);
    if (!body || Array.isArray(body) || typeof body !== 'object') {
        return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
    }

    const access = await resolvePettyCashAccess(request, readOrgId(request, body as Record<string, unknown>));
    if (isPettyCashAccessError(access)) return access;

    const title = String((body as any).title || '').trim();
    const amount = Number((body as any).amount);
    const category = String((body as any).category || 'other').trim() || 'other';
    const expenseDate = String((body as any).expense_date || '').trim() || new Date().toISOString().slice(0, 10);
    const propertyId = (body as any).property_id ? String((body as any).property_id).trim() : null;
    const description = (body as any).description ? String((body as any).description).trim() : null;
    const receiptUrl = (body as any).receipt_url ? String((body as any).receipt_url).trim() : null;

    if (!title) return NextResponse.json({ error: 'Title is required' }, { status: 400 });
    if (!Number.isFinite(amount) || amount <= 0) {
        return NextResponse.json({ error: 'Amount must be greater than 0' }, { status: 400 });
    }
    if (propertyId && !access.isAdmin && !access.propertyIds.includes(propertyId)) {
        return NextResponse.json({ error: 'Forbidden property' }, { status: 403 });
    }

    const { data, error } = await supabaseAdmin
        .from('reimbursements')
        .insert({
            organization_id: access.organizationId,
            property_id: propertyId,
            requester_id: access.user.id,
            title,
            category,
            amount,
            expense_date: expenseDate,
            description,
            receipt_url: receiptUrl,
            status: 'submitted',
        })
        .select(SELECT_COLS)
        .single();

    if (error) {
        return NextResponse.json({ error: error.message || 'Failed to submit reimbursement' }, { status: 500 });
    }

    return NextResponse.json({ reimbursement: data }, { status: 201 });
}
