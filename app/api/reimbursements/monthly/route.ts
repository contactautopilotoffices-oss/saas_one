import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { isPettyCashAccessError, readOrgId, resolvePettyCashAccess, resolvePettyCashAccessForUser, type PettyCashAccess } from '@/backend/lib/pettyCash/access';
import { isUuid } from '@/backend/lib/pettyCash/api';
import { EVIDENCE_BUCKET } from '@/backend/lib/pettyCash/evidence';
import { decisionSchema, monthSchema, sheetSchema, type Claim } from '@/frontend/lib/reimbursements/monthly';

const table = 'reimbursement_monthly_claims';
const columns = `id, month, requester_id, manager_id, revision, status, expenses, rejection_reason,
    requester:users!reimbursement_monthly_claims_requester_id_fkey(full_name),
    manager:users!reimbursement_monthly_claims_manager_id_fkey(full_name)`;

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const conflict = () => fail('This claim changed. Reload it before trying again.', 409);
const isFinance = (access: PettyCashAccess) => access.isAdmin || access.canDisburse;
const canPay = (access: PettyCashAccess, claim: Pick<Claim, 'requester_id' | 'expenses'>) =>
    claim.requester_id !== access.user.id && isFinance(access) &&
    (access.isAdmin || access.propertyIds.length === 0 ||
        claim.expenses.every(row => !row.property_id || access.propertyIds.includes(row.property_id)));
const billUploads = (org: string, requester: string) => supabaseAdmin.from('petty_cash_uploads')
    .select('id, storage_path, file_name, file_type').eq('organization_id', org).eq('uploaded_by', requester)
    .like('storage_path', `${org}/${requester}/reimbursements/%`);

function databaseError(error: { code?: string; message: string }) {
    if (['PGRST200', 'PGRST204', 'PGRST205', '42P01'].includes(error.code ?? '')) {
        return fail('Apply the monthly reimbursement claims migration before using this page.', 503);
    }
    console.error('Monthly reimbursement:', error.code, error.message);
    return fail('Could not access monthly reimbursement claims.', 500);
}

async function viewBill(access: PettyCashAccess, claimId: string | null, billId: string | null) {
    if (!isUuid(claimId) || !isUuid(billId)) return fail('Invalid bill.', 400);
    const org = access.organizationId;
    const { data: claim, error } = await supabaseAdmin.from(table)
        .select('requester_id, manager_id, status, expenses').eq('organization_id', org).eq('id', claimId).maybeSingle();
    if (error) return databaseError(error);
    if (!claim) return fail('Bill not found.', 404);
    const userId = access.user.id;
    const canRead = claim.requester_id === userId || (claim.status !== 'draft' &&
        (claim.manager_id === userId || (['approved', 'paid'].includes(claim.status) && canPay(access, claim))));
    if (!canRead || !(claim.expenses as Claim['expenses']).some(expense => expense.bill_upload_id === billId)) {
        return fail('Bill not found.', 404);
    }
    const { data: bill, error: billError } = await billUploads(org, claim.requester_id).eq('id', billId).maybeSingle();
    if (billError) return databaseError(billError);
    if (!bill) return fail('Bill not found.', 404);
    const { data: file, error: storageError } = await supabaseAdmin.storage.from(EVIDENCE_BUCKET).download(bill.storage_path);
    if (storageError || !file) return fail('Could not open this bill.', 502);
    return new NextResponse(file, { headers: {
        'Content-Type': bill.file_type,
        'Content-Disposition': `inline; filename="${encodeURIComponent(bill.file_name)}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
    } });
}

export async function GET(request: NextRequest) {
    const access = await resolvePettyCashAccess(request, readOrgId(request));
    if (isPettyCashAccessError(access)) return access;
    const billId = request.nextUrl.searchParams.get('bill_id');
    if (billId !== null) return viewBill(access, request.nextUrl.searchParams.get('claim_id'), billId);
    const team = request.nextUrl.searchParams.get('tab') === 'team';
    let query = supabaseAdmin.from(table).select(columns).eq('organization_id', access.organizationId);
    const userId = access.user.id;
    if (team) {
        query = query.neq('requester_id', userId).neq('status', 'draft');
        query = isFinance(access) ? query.or(`manager_id.eq.${userId},status.in.(approved,paid)`) : query.eq('manager_id', userId);
    } else {
        const month = monthSchema.safeParse(request.nextUrl.searchParams.get('month'));
        if (!month.success) return fail('Choose a valid claim month.', 400);
        query = query.eq('requester_id', userId).eq('month', `${month.data}-01`);
    }

    const { data, error } = await query.order('updated_at', { ascending: false });
    if (error) return databaseError(error);
    const claims = (data ?? []).filter(claim => !team || claim.manager_id === userId || canPay(access, claim));
    const propertyIds = team ? [...new Set(claims.flatMap(claim =>
        (claim.expenses as Claim['expenses']).flatMap(row => row.property_id ? [row.property_id] : [])))] : access.propertyIds;
    const properties = propertyIds.length > 0 ? await supabaseAdmin.from('properties')
        .select('id, name, code').eq('organization_id', access.organizationId).in('id', propertyIds).order('name') : null;
    if (properties?.error) return databaseError(properties.error);
    return NextResponse.json({
        claims: claims.map(claim => ({ ...claim, can_pay: canPay(access, claim) })),
        properties: properties?.data ?? [],
    });
}

export async function POST(request: NextRequest) {
    const body = await request.json().catch(() => null);
    const parsed = sheetSchema.safeParse(body);
    if (!parsed.success) {
        const { path, message } = parsed.error.issues[0];
        return fail(typeof path[1] === 'number' ? `Row ${path[1] + 1}: ${message}` : message, 400);
    }
    const access = await resolvePettyCashAccess(request, readOrgId(request, body));
    if (isPettyCashAccessError(access)) return access;
    const { action, month, revision, expenses } = parsed.data;
    if (expenses.some(row => row.property_id && !access.propertyIds.includes(row.property_id))) {
        return fail('One of the expenses uses a property you cannot access.', 403);
    }

    const key = { organization_id: access.organizationId, requester_id: access.user.id, month: `${month}-01` };
    const legacyUrls = expenses.flatMap(expense => expense.receipt_url && !expense.bill_upload_id ? [expense.receipt_url] : []);
    if (legacyUrls.length) {
        if (revision === null) return fail('Upload a file to attach a bill.', 400);
        const { data: saved, error } = await supabaseAdmin.from(table)
            .select('expenses').match({ ...key, revision, status: 'draft' }).maybeSingle();
        if (error) return databaseError(error);
        if (!saved) return conflict();
        const existing = new Set((saved.expenses as Claim['expenses']).map(expense => expense.receipt_url));
        if (legacyUrls.some(url => !existing.has(url))) return fail('Upload a file to attach a bill.', 400);
    }
    const billIds = [...new Set(expenses.flatMap(expense => expense.bill_upload_id ? [expense.bill_upload_id] : []))];
    const billNames = new Map<string, string>();
    for (let offset = 0; offset < billIds.length; offset += 75) {
        const { data, error } = await billUploads(key.organization_id, key.requester_id).in('id', billIds.slice(offset, offset + 75));
        if (error) return databaseError(error);
        for (const bill of data ?? []) billNames.set(bill.id, bill.file_name);
    }
    if (billNames.size !== billIds.length) return fail('One of the uploaded bills is unavailable.', 400);
    const savedExpenses = expenses.map(expense => expense.bill_upload_id
        ? { ...expense, receipt_url: undefined, bill_file_name: billNames.get(expense.bill_upload_id) }
        : expense);
    const now = new Date().toISOString();
    const changes = { expenses: savedExpenses, updated_at: now, status: 'draft', manager_id: null as string | null, submitted_at: null as string | null };
    if (action === 'submit') {
        const { data: employee, error } = await supabaseAdmin.from('employee_profiles')
            .select('reporting_manager_id, alternate_manager_id')
            .eq('organization_id', key.organization_id).eq('user_id', key.requester_id).eq('is_active', true).maybeSingle();
        if (error) return databaseError(error);
        const managerId = employee?.reporting_manager_id || employee?.alternate_manager_id;
        if (!managerId || managerId === key.requester_id) {
            return fail('Ask HR to assign a reporting manager before submitting this claim.', 422);
        }
        const manager = await resolvePettyCashAccessForUser({ id: managerId }, key.organization_id);
        if (isPettyCashAccessError(manager)) {
            return manager.status === 403 ? fail('Your reporting manager needs active access to this organization. Contact HR.', 422) : manager;
        }
        if (manager.roles.length === 0) return fail('Your reporting manager needs active access to this organization. Contact HR.', 422);
        changes.status = 'submitted';
        changes.manager_id = managerId;
        changes.submitted_at = now;
    }

    const { data, error } = revision === null
        ? await supabaseAdmin.from(table).insert({ ...key, ...changes }).select(columns).single()
        : await supabaseAdmin.from(table).update({ ...changes, revision: revision + 1 })
            .match({ ...key, revision, status: 'draft' }).select(columns).maybeSingle();
    if (error?.code === '23505') return conflict();
    if (error) return databaseError(error);
    if (!data) return conflict();
    return NextResponse.json({ claim: data });
}

export async function PATCH(request: NextRequest) {
    const body = await request.json().catch(() => null);
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) return fail('Invalid claim action.', 400);
    const access = await resolvePettyCashAccess(request, readOrgId(request, body));
    if (isPettyCashAccessError(access)) return access;
    const { id, action, revision, rejection_reason } = parsed.data;
    const key = { id, organization_id: access.organizationId };
    const { data: claim, error } = await supabaseAdmin.from(table)
        .select('requester_id, manager_id, expenses').match(key).maybeSingle();
    if (error) return databaseError(error);
    const paying = action === 'mark_paid';
    if (!claim || !(paying ? canPay(access, claim) : claim.manager_id === access.user.id)) {
        return fail('Claim not found or unavailable to you.', 404);
    }
    if (action === 'reject' && !rejection_reason) return fail('Enter a reason for rejection.', 400);
    const now = new Date().toISOString();
    const changes = paying ? { status: 'paid', paid_by: access.user.id, paid_at: now }
        : { status: action === 'approve' ? 'approved' : 'rejected', reviewed_at: now, rejection_reason };
    const result = await supabaseAdmin.from(table).update({ ...changes, revision: revision + 1, updated_at: now })
        .match({ ...key, revision, status: paying ? 'approved' : 'submitted' }).select('id').maybeSingle();
    if (result.error) return databaseError(result.error);
    if (!result.data) return conflict();
    return NextResponse.json({ ok: true });
}
