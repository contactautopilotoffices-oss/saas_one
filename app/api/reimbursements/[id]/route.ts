import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolvePettyCashAccess, isPettyCashAccessError, readOrgId } from '@/backend/lib/pettyCash/access';
import { claimScope } from '@/backend/lib/reimbursements/visibility';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
        return NextResponse.json({ error: 'Invalid body' }, { status: 400 });
    }

    const access = await resolvePettyCashAccess(request, readOrgId(request, body as Record<string, unknown>));
    if (isPettyCashAccessError(access)) return access;

    const action = String((body as any).action || '').trim();
    const { data: existing, error: fetchErr } = await supabaseAdmin
        .from('reimbursements')
        .select('*')
        .eq('id', id)
        .eq('organization_id', access.organizationId)
        .maybeSingle();

    if (fetchErr) return NextResponse.json({ error: fetchErr.message }, { status: 500 });
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const scope = await claimScope(access);
    if (scope instanceof NextResponse) return scope;
    if (scope !== 'all' && existing.requester_id !== access.user.id && existing.reviewed_by !== access.user.id) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    if (!access.isAdmin && existing.property_id && access.propertyIds.length && !access.propertyIds.includes(existing.property_id)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const canReview = access.isAdmin || access.canApprove;
    const canDisburse = access.isAdmin || access.canDisburse;
    const now = new Date().toISOString();

    if (action === 'approve') {
        if (!canReview) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        if (existing.status !== 'submitted') {
            return NextResponse.json({ error: 'Only submitted claims can be approved' }, { status: 400 });
        }
        const { data, error } = await supabaseAdmin
            .from('reimbursements')
            .update({ status: 'approved', reviewed_by: access.user.id, reviewed_at: now, updated_at: now })
            .eq('id', id)
            .select('*')
            .single();
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ reimbursement: data });
    }

    if (action === 'reject') {
        if (!canReview) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        if (existing.status !== 'submitted') {
            return NextResponse.json({ error: 'Only submitted claims can be rejected' }, { status: 400 });
        }
        const reason = String((body as any).rejection_reason || '').trim() || 'Rejected';
        const { data, error } = await supabaseAdmin
            .from('reimbursements')
            .update({
                status: 'rejected',
                rejection_reason: reason,
                reviewed_by: access.user.id,
                reviewed_at: now,
                updated_at: now,
            })
            .eq('id', id)
            .select('*')
            .single();
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ reimbursement: data });
    }

    if (action === 'mark_paid') {
        if (!canDisburse) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        if (existing.status !== 'approved') {
            return NextResponse.json({ error: 'Only approved claims can be marked paid' }, { status: 400 });
        }
        const { data, error } = await supabaseAdmin
            .from('reimbursements')
            .update({ status: 'paid', paid_at: now, updated_at: now })
            .eq('id', id)
            .select('*')
            .single();
        if (error) return NextResponse.json({ error: error.message }, { status: 500 });
        return NextResponse.json({ reimbursement: data });
    }

    return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const access = await resolvePettyCashAccess(request, readOrgId(request));
    if (isPettyCashAccessError(access)) return access;

    const { data: existing } = await supabaseAdmin
        .from('reimbursements')
        .select('id, requester_id, status')
        .eq('id', id)
        .eq('organization_id', access.organizationId)
        .maybeSingle();

    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    if (existing.requester_id !== access.user.id) {
        if (!access.isAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        const scope = await claimScope(access);
        if (scope instanceof NextResponse) return scope;
        if (scope !== 'all') return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    if (existing.status !== 'submitted') {
        return NextResponse.json({ error: 'Only submitted claims can be deleted' }, { status: 400 });
    }

    const { error } = await supabaseAdmin.from('reimbursements').delete().eq('id', id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
}
