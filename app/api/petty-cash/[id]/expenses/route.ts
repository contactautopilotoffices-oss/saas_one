import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolvePettyCashAccess, isPettyCashAccessError, readOrgId } from '@/backend/lib/pettyCash/access';
import { pcRequest, pcError, isUuid } from '@/backend/lib/pettyCash/api';
import { detectDuplicateExpense, findReusedReceipt } from '@/backend/lib/pettyCash/fraudDetection';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const body = await request.json().catch(() => null);
    const access = await resolvePettyCashAccess(request, readOrgId(request, body));
    if (isPettyCashAccessError(access)) return access;
    const { id } = await params;
    if (!isUuid(id) || !body) return NextResponse.json({ error: 'Invalid expense' }, { status: 400 });
    const req = await pcRequest(access, id);
    if (!req || req.requester_id !== access.user.id) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const paymentRef = typeof body.payment_ref === 'string' ? body.payment_ref.trim() : '';
    const paymentMode = typeof body.payment_mode === 'string' ? body.payment_mode : 'Cash';
    const amount = Number(body.amount);
    const vendor = typeof body.vendor === 'string' ? body.vendor.trim() : '';
    const expenseDate = typeof body.expense_date === 'string' ? body.expense_date : '';

    // Multi-layer fraud and duplicate prevention check
    const dupCheck = await detectDuplicateExpense({
        organizationId: access.organizationId,
        paymentRef,
        paymentMode,
        amount,
        vendor,
        expenseDate,
        requestId: id,
    });

    if (dupCheck.isDuplicate) {
        return NextResponse.json({
            error: dupCheck.reason || 'Duplicate transaction detected. Submitting the same expense or UTR again is blocked by Fraud Guard.'
        }, { status: 409 });
    }

    // Check if uploaded document was already attached to an active expense
    const reusedReceipt = await findReusedReceipt(body.documents);
    if (reusedReceipt) return NextResponse.json({ error: reusedReceipt }, { status: 409 });

    const { data, error } = await supabaseAdmin.rpc('pc_expense', { actor: access.user.id, rid: id, body });
    // A UPI expense without a UTR is accepted once sql/petty_cash_upi_reference_optional.sql has been run on the database.
    if (error && /Payment details required/i.test(error.message) && paymentMode === 'UPI' && !paymentRef) {
        return NextResponse.json({ error: 'This database still needs a UTR for UPI. Enter the UTR for now, or ask an admin to run sql/petty_cash_upi_reference_optional.sql in Supabase.' }, { status: 409 });
    }
    if (!error && data) {
        try {
            const { data: recentScans } = await supabaseAdmin
                .from('petty_cash_activity')
                .select('metadata')
                .eq('request_id', id)
                .eq('action', 'vision_ocr_scan')
                .order('created_at', { ascending: false })
                .limit(5);

            const fileHashes = (recentScans || [])
                .map(s => (s.metadata as any)?.file_hash)
                .filter(Boolean);

            if (fileHashes.length > 0 || dupCheck.warning) {
                const { data: lastAct } = await supabaseAdmin
                    .from('petty_cash_activity')
                    .select('id, remark, metadata')
                    .eq('request_id', id)
                    .eq('action', 'expense_recorded')
                    .eq('metadata->>expense_id', (data as { id: string }).id)
                    .limit(1)
                    .maybeSingle();

                if (lastAct) {
                    // A fuzzy fraud match is saved, not blocked; the remark shows it on the timeline accounts reviews.
                    await supabaseAdmin
                        .from('petty_cash_activity')
                        .update({
                            ...(dupCheck.warning ? { remark: `${lastAct.remark || ''} [Fraud Guard: ${dupCheck.warning}]`.trim() } : {}),
                            metadata: {
                                ...((lastAct.metadata as any) || {}),
                                ...(fileHashes.length > 0 ? { file_hashes: fileHashes } : {}),
                                ...(dupCheck.warning ? { fraud_warning: dupCheck.warning } : {}),
                            }
                        })
                        .eq('id', lastAct.id);
                }
            }
        } catch (e) {
            console.warn('Metadata linking warning:', e);
        }
    }
    return error ? pcError(error) : NextResponse.json({ expense: data, ...(dupCheck.warning ? { warning: dupCheck.warning } : {}) }, { status: 201 });
}
