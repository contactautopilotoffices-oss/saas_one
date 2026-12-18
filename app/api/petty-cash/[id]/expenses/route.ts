import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolvePettyCashAccess, isPettyCashAccessError, readOrgId } from '@/backend/lib/pettyCash/access';
import { pcRequest, pcError, isUuid } from '@/backend/lib/pettyCash/api';
import { detectDuplicateExpense, findReusedReceipt, findClaimedReceipt, hashUploads, scansOfFiles, recordReceiptHashes, normalizeRef } from '@/backend/lib/pettyCash/fraudDetection';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const body = await request.json().catch(() => null);
    const access = await resolvePettyCashAccess(request, readOrgId(request, body));
    if (isPettyCashAccessError(access)) return access;
    const { id } = await params;
    if (!isUuid(id) || !body) return NextResponse.json({ error: 'Invalid expense' }, { status: 400 });
    const req = await pcRequest(access, id);
    if (!req || req.requester_id !== access.user.id) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const typedRef = typeof body.payment_ref === 'string' ? body.payment_ref.trim() : '';
    const paymentMode = typeof body.payment_mode === 'string' ? body.payment_mode : 'Cash';
    const amount = Number(body.amount);
    const vendor = typeof body.vendor === 'string' ? body.vendor.trim() : '';
    const expenseDate = typeof body.expense_date === 'string' ? body.expense_date : '';

    // The attached files themselves are fingerprinted here, so this does not depend on the bill scan having worked.
    const fileHashes = await hashUploads(access.organizationId, body.documents);
    const claimed = await findClaimedReceipt(access.organizationId, fileHashes);
    if (claimed) return NextResponse.json({ error: claimed.reason }, { status: 409 });

    // What the scan read off these exact files. The UTR is optional for UPI, so a UTR printed on the bill is kept and
    // checked even when the box was left empty; otherwise clearing the box would switch the duplicate check off.
    const scans = await scansOfFiles(id, fileHashes);
    const scannedRef = paymentMode !== 'Cash' ? (scans.find(s => s.ref && normalizeRef(s.ref).length >= 4)?.ref || '') : '';
    const paymentRef = typedRef || scannedRef;
    if (!typedRef && scannedRef) body.payment_ref = scannedRef;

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

    // Notes for Accounts: saved, never blocked (a scan can misread a bill).
    const notes: string[] = dupCheck.warning ? [dupCheck.warning] : [];
    if (typedRef && scannedRef && normalizeRef(typedRef) !== normalizeRef(scannedRef)) {
        const onBill = await detectDuplicateExpense({ organizationId: access.organizationId, paymentRef: scannedRef, paymentMode });
        if (onBill.isDuplicate) return NextResponse.json({ error: onBill.reason }, { status: 409 });
        notes.push(`The UTR typed ('${typedRef}') is not the one read from the bill ('${scannedRef}').`);
    }
    if (scans.some(s => s.status === 'FAILED')) notes.push('The payment screenshot looks like a failed or declined payment.');
    const billTotal = scans.length > 0 && scans.every(s => s.amount !== null) ? scans.reduce((sum, s) => sum + (s.amount || 0), 0) : null;
    if (billTotal !== null && Number.isFinite(amount) && amount > billTotal + 0.5) notes.push(`Claimed ₹${amount}, but the attached bill${scans.length > 1 ? 's add up to' : ' shows'} ₹${billTotal}.`);
    const note = notes.join(' ') || null;

    // Check if uploaded document was already attached to an active expense
    const reusedReceipt = await findReusedReceipt(body.documents);
    if (reusedReceipt) return NextResponse.json({ error: reusedReceipt }, { status: 409 });

    const { data, error } = await supabaseAdmin.rpc('pc_expense', { actor: access.user.id, rid: id, body });
    // A UPI expense without a UTR is accepted once sql/petty_cash_expense_rules.sql has been run on the database.
    if (error && /Payment details required/i.test(error.message) && paymentMode === 'UPI' && !paymentRef) {
        return NextResponse.json({ error: 'This database still needs a UTR for UPI. Enter the UTR for now, or ask an admin to run sql/petty_cash_expense_rules.sql in Supabase.' }, { status: 409 });
    }
    if (!error && data) await recordReceiptHashes(id, (data as { id: string }).id, fileHashes, note);
    return error ? pcError(error) : NextResponse.json({ expense: data, ...(note ? { warning: note } : {}) }, { status: 201 });
}
