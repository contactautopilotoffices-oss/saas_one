import { NextRequest, NextResponse, after } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import {
    resolveReimbAccess,
    readOrgId,
    signReimbBill,
    getOrgReimbSettings,
    resolveCostMapping,
} from '@/backend/lib/reimbursements/access';
import { sendReimbOmnichannelNotification } from '@/backend/lib/reimbursements/notify';

async function loadClaim(claimId: string, orgId: string) {
    const { data: claim } = await supabaseAdmin
        .from('reimbursement_claims')
        .select(`
            *,
            employee:users!reimbursement_claims_employee_id_fkey(id, full_name, email),
            manager:users!reimbursement_claims_manager_id_fkey(id, full_name, email)
        `)
        .eq('id', claimId)
        .eq('organization_id', orgId)
        .maybeSingle();
    return claim;
}

async function recomputeClaimStatus(claimId: string, currentStatus: string) {
    const { data: items } = await supabaseAdmin
        .from('reimbursement_items')
        .select('status, amount')
        .eq('claim_id', claimId);

    const rows = items || [];
    const totalClaimed = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const totalApproved = rows
        .filter((r) => r.status === 'approved' || r.status === 'paid')
        .reduce((s, r) => s + Number(r.amount || 0), 0);

    if (currentStatus === 'draft') {
        await supabaseAdmin
            .from('reimbursement_claims')
            .update({ total_claimed: totalClaimed, total_approved: 0, updated_at: new Date().toISOString() })
            .eq('id', claimId);
        return;
    }

    const pendingOrBill = rows.some((r) => r.status === 'pending' || r.status === 'bill_requested');
    const anyApproved = rows.some((r) => r.status === 'approved' || r.status === 'paid');
    const anyRejected = rows.some((r) => r.status === 'rejected');
    const allPaid = rows.length > 0 && rows.every((r) => r.status === 'paid' || r.status === 'rejected') && rows.some((r) => r.status === 'paid');

    let nextStatus = 'in_review';
    if (allPaid) nextStatus = 'paid';
    else if (pendingOrBill) nextStatus = 'in_review';
    else if (anyApproved && anyRejected) nextStatus = 'partially_approved';
    else if (anyApproved) nextStatus = 'approved';
    else if (anyRejected) nextStatus = 'rejected';

    await supabaseAdmin
        .from('reimbursement_claims')
        .update({
            status: nextStatus,
            total_claimed: totalClaimed,
            total_approved: totalApproved,
            reviewed_at: pendingOrBill ? null : new Date().toISOString(),
            updated_at: new Date().toISOString(),
        })
        .eq('id', claimId);
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const access = await resolveReimbAccess(request, readOrgId(request));
    if (access instanceof NextResponse) return access;

    const claim = await loadClaim(id, access.organizationId);
    if (!claim) return NextResponse.json({ error: 'Claim not found' }, { status: 404 });

    const canView =
        claim.employee_id === access.user.id ||
        claim.manager_id === access.user.id ||
        access.canPay ||
        access.isAdmin;
    if (!canView) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const { data: items, error } = await supabaseAdmin
        .from('reimbursement_items')
        .select('*')
        .eq('claim_id', id)
        .order('row_order', { ascending: true });

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    const signedItems = await Promise.all(
        (items || []).map(async (it) => ({
            ...it,
            amount: Number(it.amount),
            signed_url: await signReimbBill(it.bill_url),
        })),
    );

    return NextResponse.json({ claim, items: signedItems });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });

    const access = await resolveReimbAccess(request, readOrgId(request, body));
    if (access instanceof NextResponse) return access;

    const claim = await loadClaim(id, access.organizationId);
    if (!claim) return NextResponse.json({ error: 'Claim not found' }, { status: 404 });

    const action = String(body.action || '');

    // 1. Employee edits or submits a draft
    if (action === 'update_draft' || action === 'submit_draft') {
        if (claim.employee_id !== access.user.id) {
            return NextResponse.json({ error: 'Only the employee can edit this draft' }, { status: 403 });
        }
        if (claim.status !== 'draft') {
            return NextResponse.json({ error: 'Only draft claims can be edited' }, { status: 400 });
        }

        const submit = action === 'submit_draft';
        const settings = await getOrgReimbSettings(access.organizationId);
        const rawItems = Array.isArray(body.items) ? body.items : null;

        if (rawItems) {
            if (rawItems.length === 0) {
                return NextResponse.json({ error: 'At least one row is required' }, { status: 400 });
            }
            for (let i = 0; i < rawItems.length; i++) {
                const it = rawItems[i];
                const amt = Number(it.amount || 0);
                if (!/^\d{4}-\d{2}-\d{2}$/.test(String(it.expense_date || '').slice(0, 10))) {
                    return NextResponse.json({ error: `Row ${i + 1}: valid date is required` }, { status: 400 });
                }
                if (!String(it.description || '').trim()) {
                    return NextResponse.json({ error: `Row ${i + 1}: description is required` }, { status: 400 });
                }
                if (!Number.isFinite(amt) || amt <= 0) {
                    return NextResponse.json({ error: `Row ${i + 1}: amount must be > 0` }, { status: 400 });
                }
                if (submit && settings.bill_required_above > 0 && amt >= settings.bill_required_above && !it.bill_url) {
                    return NextResponse.json({
                        error: `Row ${i + 1}: bill proof is required for expenses >= Rs. ${settings.bill_required_above}`,
                    }, { status: 400 });
                }
            }

            await supabaseAdmin.from('reimbursement_items').delete().eq('claim_id', id);
            await supabaseAdmin.from('reimbursement_items').insert(
                rawItems.map((it: Record<string, unknown>, idx: number) => {
                    const cat = String(it.category || 'Misc').trim() || 'Misc';
                    const prop = it.property_name ? String(it.property_name).trim() : null;
                    const mapped = resolveCostMapping(cat, prop, settings.cost_mappings);
                    return {
                        claim_id: id,
                        organization_id: access.organizationId,
                        row_order: idx,
                        expense_date: String(it.expense_date || '').slice(0, 10),
                        category: cat,
                        description: String(it.description || '').trim(),
                        property_name: prop,
                        payment_mode: String(it.payment_mode || 'UPI').trim() || 'UPI',
                        amount: Number(it.amount || 0),
                        bill_url: it.bill_url ? String(it.bill_url) : null,
                        bill_name: it.bill_name ? String(it.bill_name) : null,
                        bill_hash: it.bill_hash ? String(it.bill_hash) : null,
                        ai_check: it.ai_check && typeof it.ai_check === 'object' ? it.ai_check : null,
                        cost_center: it.cost_center ? String(it.cost_center) : mapped.cost_center,
                        gl_code: it.gl_code ? String(it.gl_code) : mapped.gl_code,
                        custom_fields: it.custom_fields && typeof it.custom_fields === 'object' ? it.custom_fields : {},
                        status: 'pending',
                    };
                }),
            );
        }

        const updates: Record<string, unknown> = {
            updated_at: new Date().toISOString(),
        };
        if (typeof body.title === 'string' && body.title.trim()) updates.title = body.title.trim();
        if (typeof body.manager_id === 'string' && body.manager_id.trim()) updates.manager_id = body.manager_id.trim();
        if (Array.isArray(body.custom_columns) && settings.allow_custom_columns) {
            updates.custom_columns = body.custom_columns;
        }
        if (submit) {
            updates.status = 'submitted';
            updates.submitted_at = new Date().toISOString();
        }

        await supabaseAdmin.from('reimbursement_claims').update(updates).eq('id', id);
        await recomputeClaimStatus(id, submit ? 'submitted' : 'draft');
        const updated = await loadClaim(id, access.organizationId);
        if (submit && updated) {
            after(async () => {
                await sendReimbOmnichannelNotification({
                    organizationId: access.organizationId,
                    recipientUserId: updated.manager_id,
                    event: 'reimb_submitted',
                    claimId: updated.id,
                    claimNumber: updated.claim_number,
                    claimTitle: updated.title,
                    actorName: updated.employee?.full_name || updated.employee?.email || 'Employee',
                    itemAmount: Number(updated.total_claimed || 0),
                });
            });
        }
        return NextResponse.json({ claim: updated });
    }

    // 2. Employee attaches requested bill & resubmits a specific row
    if (action === 'resubmit_item') {
        if (claim.employee_id !== access.user.id) {
            return NextResponse.json({ error: 'Only the employee can update this item' }, { status: 403 });
        }
        const itemId = String(body.item_id || '');
        if (!itemId) return NextResponse.json({ error: 'item_id is required' }, { status: 400 });

        const { data: itemRow } = await supabaseAdmin
            .from('reimbursement_items')
            .select('description, amount')
            .eq('id', itemId)
            .maybeSingle();

        const { error: upErr } = await supabaseAdmin
            .from('reimbursement_items')
            .update({
                bill_url: body.bill_url ? String(body.bill_url) : null,
                bill_name: body.bill_name ? String(body.bill_name) : null,
                bill_hash: body.bill_hash ? String(body.bill_hash) : null,
                ai_check: body.ai_check && typeof body.ai_check === 'object' ? body.ai_check : null,
                status: 'pending',
                manager_note: null,
                updated_at: new Date().toISOString(),
            })
            .eq('id', itemId)
            .eq('claim_id', id);

        if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });
        await recomputeClaimStatus(id, 'in_review');
        after(async () => {
            await sendReimbOmnichannelNotification({
                organizationId: access.organizationId,
                recipientUserId: claim.manager_id,
                event: 'reimb_bill_resubmitted',
                claimId: claim.id,
                claimNumber: claim.claim_number,
                claimTitle: claim.title,
                actorName: claim.employee?.full_name || claim.employee?.email || 'Employee',
                itemDescription: itemRow?.description || undefined,
                itemAmount: itemRow?.amount !== undefined ? Number(itemRow.amount) : undefined,
            });
        });
        return NextResponse.json({ claim: await loadClaim(id, access.organizationId) });
    }

    // 3. Manager reviews one row (approve | bill_requested | rejected)
    if (action === 'review_item') {
        if (claim.manager_id !== access.user.id && !access.isAdmin) {
            return NextResponse.json({ error: 'Only the assigned manager can review items' }, { status: 403 });
        }
        const itemId = String(body.item_id || '');
        const itemStatus = String(body.status || '');
        if (!itemId || !['approved', 'bill_requested', 'rejected'].includes(itemStatus)) {
            return NextResponse.json({ error: 'Valid item_id and status are required' }, { status: 400 });
        }

        const { data: itemRow } = await supabaseAdmin
            .from('reimbursement_items')
            .select('description, amount')
            .eq('id', itemId)
            .maybeSingle();

        const remark = body.manager_note ? String(body.manager_note).trim() : null;
        const { error: upErr } = await supabaseAdmin
            .from('reimbursement_items')
            .update({
                status: itemStatus,
                manager_note: remark,
                reviewed_by: access.user.id,
                reviewed_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            })
            .eq('id', itemId)
            .eq('claim_id', id);

        if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 });
        await recomputeClaimStatus(id, 'in_review');
        after(async () => {
            const { data: actor } = await supabaseAdmin.from('users').select('full_name, email').eq('id', access.user.id).maybeSingle();
            await sendReimbOmnichannelNotification({
                organizationId: access.organizationId,
                recipientUserId: claim.employee_id,
                event: 'reimb_row_reviewed',
                claimId: claim.id,
                claimNumber: claim.claim_number,
                claimTitle: claim.title,
                actorName: actor?.full_name || actor?.email || 'Manager',
                itemDescription: itemRow?.description || undefined,
                itemAmount: itemRow?.amount !== undefined ? Number(itemRow.amount) : undefined,
                rowStatus: itemStatus as 'approved' | 'bill_requested' | 'rejected',
                remark,
            });
        });
        return NextResponse.json({ claim: await loadClaim(id, access.organizationId) });
    }

    // 4. Manager bulk-approves all pending items
    if (action === 'approve_all') {
        if (claim.manager_id !== access.user.id && !access.isAdmin) {
            return NextResponse.json({ error: 'Only the assigned manager can approve items' }, { status: 403 });
        }
        const remark = body.manager_note ? String(body.manager_note).trim() : null;
        await supabaseAdmin
            .from('reimbursement_items')
            .update({
                status: 'approved',
                ...(remark ? { manager_note: remark } : {}),
                reviewed_by: access.user.id,
                reviewed_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            })
            .eq('claim_id', id)
            .eq('status', 'pending');

        await recomputeClaimStatus(id, 'in_review');
        const updated = await loadClaim(id, access.organizationId);
        after(async () => {
            const { data: actor } = await supabaseAdmin.from('users').select('full_name, email').eq('id', access.user.id).maybeSingle();
            await sendReimbOmnichannelNotification({
                organizationId: access.organizationId,
                recipientUserId: claim.employee_id,
                event: 'reimb_row_reviewed',
                claimId: claim.id,
                claimNumber: claim.claim_number,
                claimTitle: claim.title,
                actorName: actor?.full_name || actor?.email || 'Manager',
                itemDescription: 'All pending transactions',
                itemAmount: Number(updated?.total_approved || claim.total_claimed || 0),
                rowStatus: 'approved',
                remark,
            });
        });
        return NextResponse.json({ claim: updated });
    }

    // 5. Accounts marks approved items as paid with UTR & payment date
    if (action === 'mark_paid') {
        if (!access.canPay && !access.isAdmin) {
            return NextResponse.json({ error: 'Only Accounts or Admin can mark reimbursements paid' }, { status: 403 });
        }
        const utrNumber = String(body.utr_number || '').trim();
        const paymentDate = String(body.payment_date || '').slice(0, 10);
        if (!utrNumber) return NextResponse.json({ error: 'UTR number is required' }, { status: 400 });
        if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
            return NextResponse.json({ error: 'Valid payment date (YYYY-MM-DD) is required' }, { status: 400 });
        }

        await supabaseAdmin
            .from('reimbursement_items')
            .update({ status: 'paid', updated_at: new Date().toISOString() })
            .eq('claim_id', id)
            .eq('status', 'approved');

        await supabaseAdmin
            .from('reimbursement_claims')
            .update({
                utr_number: utrNumber,
                payment_date: paymentDate,
                accounts_note: body.accounts_note ? String(body.accounts_note).trim() : null,
                paid_by: access.user.id,
                paid_at: new Date().toISOString(),
            })
            .eq('id', id);

        await recomputeClaimStatus(id, 'paid');
        const updated = await loadClaim(id, access.organizationId);
        after(async () => {
            await sendReimbOmnichannelNotification({
                organizationId: access.organizationId,
                recipientUserId: claim.employee_id,
                event: 'reimb_paid',
                claimId: claim.id,
                claimNumber: claim.claim_number,
                claimTitle: claim.title,
                itemAmount: Number(updated?.total_approved || claim.total_approved || 0),
                rowStatus: 'paid',
                utrNumber,
                paymentDate,
                remark: body.accounts_note ? String(body.accounts_note).trim() : null,
            });
        });
        return NextResponse.json({ claim: updated });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const access = await resolveReimbAccess(request, readOrgId(request));
    if (access instanceof NextResponse) return access;

    const claim = await loadClaim(id, access.organizationId);
    if (!claim) return NextResponse.json({ error: 'Claim not found' }, { status: 404 });
    if (claim.employee_id !== access.user.id && !access.isAdmin) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    if (claim.status !== 'draft') {
        return NextResponse.json({ error: 'Only draft claims can be deleted' }, { status: 400 });
    }

    const { error } = await supabaseAdmin.from('reimbursement_claims').delete().eq('id', id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
}
