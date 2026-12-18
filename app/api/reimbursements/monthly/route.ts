import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { isInternalPettyCashRole, isPettyCashAccessError, readOrgId, resolvePettyCashAccess, resolvePettyCashAccessForUser, type PettyCashAccess } from '@/backend/lib/pettyCash/access';
import { isUuid } from '@/backend/lib/pettyCash/api';
import { EVIDENCE_BUCKET } from '@/backend/lib/pettyCash/evidence';
import { decisionSchema, monthSchema, sheetSchema, type Claim, type ExpenseEvidenceRequest, type ManagerOption, type RoutePreview } from '@/frontend/lib/reimbursements/monthly';
import { buildClaimSteps, claimSteps, decide, isApproverOnClaim, isMyTurn, peopleByIds, resolveFlowFor, storableSteps, toPeople } from '@/backend/lib/reimbursements/approvalFlow';
import { claimScope } from '@/backend/lib/reimbursements/visibility';
import type { ClaimScope } from '@/frontend/lib/reimbursements/visibility';

const table = 'reimbursement_monthly_claims';
const columns = `id, month, requester_id, manager_id, revision, status, expenses, expense_evidence_requests, rejection_reason,
    property_id, approval_steps, current_step, payer_ids, submitted_at, paid_at,
    requester:users!reimbursement_monthly_claims_requester_id_fkey(full_name),
    manager:users!reimbursement_monthly_claims_manager_id_fkey(full_name),
    paid_by_user:users!reimbursement_monthly_claims_paid_by_fkey(id, full_name),
    property:properties!reimbursement_monthly_claims_property_id_fkey(name)`;
type Tab = 'mine' | 'history' | 'team' | 'all';

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
const conflict = () => fail('This claim changed. Reload it before trying again.', 409);
const hasAdminPaymentAccess = (access: PettyCashAccess, scope: ClaimScope) => access.isAdmin && scope === 'all';
/** Payers named in the claim's flow; when none were named, Accounts (and admins) as before. */
const canPay = (access: PettyCashAccess, claim: Pick<Claim, 'requester_id' | 'expenses' | 'payer_ids'>, scope: ClaimScope) => {
    if (claim.requester_id === access.user.id) return false;
    const admin = hasAdminPaymentAccess(access, scope);
    if (claim.payer_ids?.length) return claim.payer_ids.includes(access.user.id) || admin;
    return (admin || access.canDisburse) && (admin || access.propertyIds.length === 0 ||
        claim.expenses.every(row => !row.property_id || access.propertyIds.includes(row.property_id)));
};
const billUploads = (org: string, requester: string) => supabaseAdmin.from('petty_cash_uploads')
    .select('id, storage_path, file_name, file_type').eq('organization_id', org).eq('uploaded_by', requester)
    .like('storage_path', `${org}/${requester}/reimbursements/%`);

async function defaultManagerId(org: string, userId: string) {
    const { data, error } = await supabaseAdmin.from('employee_profiles')
        .select('reporting_manager_id, alternate_manager_id')
        .eq('organization_id', org).eq('user_id', userId).eq('is_active', true).maybeSingle();
    if (error) return { error };
    const id = data?.reporting_manager_id || data?.alternate_manager_id || null;
    return { id: id === userId ? null : id };
}

/** People an employee can send a claim to: active internal members of the organization, HR manager first. */
async function managerOptions(org: string, userId: string, defaultId: string | null) {
    const [om, pm] = await Promise.all([
        supabaseAdmin.from('organization_memberships').select('user_id, role').eq('organization_id', org).eq('is_active', true),
        supabaseAdmin.from('property_memberships').select('user_id, role').eq('organization_id', org).eq('is_active', true),
    ]);
    const error = om.error || pm.error;
    if (error) return { error };
    const ids = [...new Set([...(om.data ?? []), ...(pm.data ?? [])]
        .filter(member => isInternalPettyCashRole(member.role) && member.user_id !== userId).map(member => member.user_id as string))];
    if (defaultId && !ids.includes(defaultId)) ids.push(defaultId);
    const managers: ManagerOption[] = [];
    for (let offset = 0; offset < ids.length; offset += 200) {
        const { data, error: userError } = await supabaseAdmin.from('users').select('id, full_name').in('id', ids.slice(offset, offset + 200));
        if (userError) return { error: userError };
        for (const user of data ?? []) if (user.full_name) managers.push({ id: user.id, full_name: user.full_name, is_default: user.id === defaultId });
    }
    managers.sort((a, b) => Number(b.is_default) - Number(a.is_default) || a.full_name.localeCompare(b.full_name));
    return { managers };
}

function databaseError(error: { code?: string; message: string }) {
    if (['PGRST200', 'PGRST204', 'PGRST205', '42P01', '42703'].includes(error.code ?? '')) {
        return fail('Apply the reimbursement approval flow and evidence request migrations before using this page.', 503);
    }
    console.error('Monthly reimbursement:', error.code, error.message);
    return fail('Could not access monthly reimbursement claims.', 500);
}

async function viewBill(access: PettyCashAccess, scope: ClaimScope, claimId: string | null, billId: string | null) {
    if (!isUuid(claimId) || !isUuid(billId)) return fail('Invalid bill.', 400);
    const org = access.organizationId;
    const { data: claim, error } = await supabaseAdmin.from(table)
        .select('requester_id, manager_id, status, expenses, expense_evidence_requests, approval_steps, payer_ids').eq('organization_id', org).eq('id', claimId).maybeSingle();
    if (error) return databaseError(error);
    if (!claim) return fail('Bill not found.', 404);
    const userId = access.user.id;
    const canRead = claim.requester_id === userId || (claim.status !== 'draft' &&
        (scope === 'all' || isApproverOnClaim(claim, userId) || (['approved', 'paid'].includes(claim.status) && canPay(access, claim, scope))));
    if (!canRead || !((claim.expenses as Claim['expenses']).some(expense => expense.bill_upload_id === billId) ||
        (claim.expense_evidence_requests as ExpenseEvidenceRequest[] | null)?.some(item => item.response?.bill_upload_id === billId))) {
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

type ClaimRow = Claim & Record<string, unknown>;

/** Adds approver names, whose turn it is and whether this user can pay. */
async function present(access: PettyCashAccess, rows: ClaimRow[], scope: ClaimScope) {
    const userId = access.user.id;
    const ids = rows.flatMap(claim => [...claimSteps(claim).flatMap(step => [...step.approver_ids, step.acted_by ?? '']), ...(claim.payer_ids ?? [])]);
    const names = await peopleByIds(ids);
    return rows.map(claim => ({
        ...claim,
        approval_steps: claimSteps(claim).map(step => ({
            ...step, approvers: toPeople(step.approver_ids, names),
            acted_by_name: step.acted_by ? names.get(step.acted_by) ?? null : null,
        })),
        payers: toPeople(claim.payer_ids ?? [], names),
        my_turn: isMyTurn(claim, userId),
        can_pay: claim.status === 'approved' && canPay(access, claim, scope),
    }));
}

/** Claims this user approves (any step), or pays. */
async function teamClaims(access: PettyCashAccess, scope: ClaimScope) {
    const org = access.organizationId;
    const userId = access.user.id;
    const base = () => supabaseAdmin.from(table).select(columns).eq('organization_id', org).neq('requester_id', userId).neq('status', 'draft');
    const queries = [
        // A JSON string: postgrest-js would write an array value as a Postgres array literal, which jsonb rejects (22P02).
        base().contains('approval_steps', JSON.stringify([{ approver_ids: [userId] }])),
        base().eq('manager_id', userId),
        base().contains('payer_ids', [userId]).in('status', ['approved', 'paid']),
        ...(hasAdminPaymentAccess(access, scope) || access.canDisburse ? [base().eq('payer_ids', '{}').in('status', ['approved', 'paid'])] : []),
    ];
    const results = await Promise.all(queries.map(query => query.order('updated_at', { ascending: false }).limit(500)));
    const failed = results.find(result => result.error);
    if (failed?.error) return { error: failed.error };
    const byId = new Map<string, ClaimRow>();
    for (const result of results) for (const claim of (result.data ?? []) as unknown as ClaimRow[]) byId.set(claim.id, claim);
    const claims = [...byId.values()].filter(claim => isApproverOnClaim(claim, userId) ||
        (['approved', 'paid'].includes(claim.status) && canPay(access, claim, scope)));
    return { claims };
}

async function routePreview(access: PettyCashAccess, managerId: string | null): Promise<{ route: RoutePreview } | { error: { code?: string; message: string } }> {
    const resolved = await resolveFlowFor(access.organizationId, access.user.id);
    if ('error' in resolved) return { error: resolved.error };
    const { flow } = resolved;
    const ids = [...flow.steps.flatMap(step => step.user_ids), ...flow.payerIds, managerId ?? ''];
    const names = await peopleByIds(ids);
    let property: RoutePreview['property'] = null;
    if (flow.propertyId) {
        const { data } = await supabaseAdmin.from('properties').select('id, name').eq('id', flow.propertyId).maybeSingle();
        property = data ? { id: data.id, name: data.name } : null;
    }
    return { route: {
        property,
        source: flow.source,
        steps: flow.steps.map(step => ({
            name: step.name, type: step.type,
            people: toPeople(step.type === 'manager' ? (managerId ? [managerId] : []) : step.user_ids.filter(id => id !== access.user.id), names),
        })),
        payers: toPeople(flow.payerIds, names),
    } };
}

export async function GET(request: NextRequest) {
    const access = await resolvePettyCashAccess(request, readOrgId(request));
    if (isPettyCashAccessError(access)) return access;
    const scope = await claimScope(access);
    if (scope instanceof NextResponse) return scope;
    const billId = request.nextUrl.searchParams.get('bill_id');
    if (billId !== null) return viewBill(access, scope, request.nextUrl.searchParams.get('claim_id'), billId);
    const requested = request.nextUrl.searchParams.get('tab');
    const tab: Tab = requested === 'team' || requested === 'history' || requested === 'all' ? requested : 'mine';
    if (tab === 'all' && scope !== 'all') return fail('You can only view your own and assigned claims.', 403);
    const userId = access.user.id;
    let rows: ClaimRow[];
    if (tab === 'team') {
        const result = await teamClaims(access, scope);
        if ('error' in result && result.error) return databaseError(result.error);
        rows = result.claims ?? [];
    } else {
        let query = supabaseAdmin.from(table).select(columns).eq('organization_id', access.organizationId);
        if (tab === 'mine') {
            const month = monthSchema.safeParse(request.nextUrl.searchParams.get('month'));
            if (!month.success) return fail('Choose a valid claim month.', 400);
            query = query.eq('requester_id', userId).eq('month', `${month.data}-01`);
        } else if (tab === 'history') {
            query = query.eq('requester_id', userId);
        } else {
            query = query.neq('status', 'draft');
        }
        const { data, error } = await query.order('updated_at', { ascending: false }).limit(500);
        if (error) return databaseError(error);
        rows = (data ?? []) as unknown as ClaimRow[];
    }

    const propertyIds = tab === 'mine' ? access.propertyIds : [...new Set(rows.flatMap(claim =>
        (claim.expenses as Claim['expenses']).flatMap(row => row.property_id ? [row.property_id] : [])))];
    const properties = propertyIds.length > 0 ? await supabaseAdmin.from('properties')
        .select('id, name, code').eq('organization_id', access.organizationId).in('id', propertyIds).order('name') : null;
    if (properties?.error) return databaseError(properties.error);
    let managers: ManagerOption[] = [];
    let route: RoutePreview | null = null;
    if (tab === 'mine') {
        const fallback = await defaultManagerId(access.organizationId, userId);
        if (fallback.error) return databaseError(fallback.error);
        const options = await managerOptions(access.organizationId, userId, fallback.id ?? null);
        if (options.error) return databaseError(options.error);
        managers = options.managers ?? [];
        const preview = await routePreview(access, fallback.id ?? null);
        if ('error' in preview) return databaseError(preview.error);
        route = preview.route;
    }
    return NextResponse.json({
        claims: await present(access, rows, scope),
        properties: properties?.data ?? [],
        managers,
        route,
        can_configure: access.isAdmin,
        can_view_all: scope === 'all',
        can_manage_visibility: Boolean(access.isOrganizationSuperAdmin),
        is_admin: access.isAdmin,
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
    const { action, month, revision, expenses, manager_id: chosenManager } = parsed.data;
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
    const changes = {
        expenses: savedExpenses, updated_at: now, status: 'draft', manager_id: null as string | null, submitted_at: null as string | null,
        property_id: null as string | null, approval_steps: [] as unknown[], current_step: 0, payer_ids: [] as string[],
    };
    if (action === 'submit') {
        const resolved = await resolveFlowFor(key.organization_id, key.requester_id);
        if ('error' in resolved) return databaseError(resolved.error);
        const { flow } = resolved;
        let managerId: string | null = null;
        if (flow.steps.some(step => step.type === 'manager')) {
            if (chosenManager === key.requester_id) return fail('You cannot approve your own claim. Choose another manager.', 422);
            const fallback = chosenManager ? { id: chosenManager } : await defaultManagerId(key.organization_id, key.requester_id);
            if ('error' in fallback && fallback.error) return databaseError(fallback.error);
            managerId = fallback.id ?? null;
            if (!managerId) return fail('Choose the manager who should approve this claim.', 422);
            const manager = await resolvePettyCashAccessForUser({ id: managerId }, key.organization_id);
            if (isPettyCashAccessError(manager)) {
                return manager.status === 403 ? fail('The chosen manager needs active access to this organization. Choose someone else.', 422) : manager;
            }
            if (manager.roles.length === 0) return fail('The chosen manager needs active access to this organization. Choose someone else.', 422);
        }
        const built = buildClaimSteps(flow.steps, key.requester_id, managerId);
        if ('error' in built) return fail(built.error, 422);
        changes.status = 'submitted';
        changes.manager_id = managerId;
        changes.submitted_at = now;
        changes.property_id = flow.propertyId;
        changes.approval_steps = built.steps;
        changes.payer_ids = flow.payerIds.filter(id => id !== key.requester_id);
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
    const { id, action, revision } = parsed.data;
    const key = { id, organization_id: access.organizationId };
    const { data: claim, error } = await supabaseAdmin.from(table)
        .select('requester_id, manager_id, status, expenses, expense_evidence_requests, approval_steps, current_step, payer_ids').match(key).maybeSingle();
    if (error) return databaseError(error);
    const unavailable = () => fail('Claim not found or unavailable to you.', 404);
    if (!claim) return unavailable();
    const now = new Date().toISOString();
    const currentStep = claim.current_step ?? 0;
    const requests = (claim.expense_evidence_requests ?? []) as ExpenseEvidenceRequest[];

    if (action === 'request_evidence' || action === 'provide_evidence') {
        if (action === 'request_evidence' ? !isMyTurn(claim, access.user.id) : claim.requester_id !== access.user.id) return unavailable();
        if (claim.status !== 'submitted') return conflict();
        let updated: ExpenseEvidenceRequest[];
        if (action === 'request_evidence') {
            const expenses = parsed.data.expenses;
            const indices = new Set(expenses.map(item => item.expense_index));
            if (indices.size !== expenses.length || expenses.some(item => !claim.expenses[item.expense_index])) return fail('Choose valid expense rows once each.', 400);
            if (requests.some(item => !item.response && indices.has(item.expense_index))) return fail('One of these expenses is already waiting for evidence.', 409);
            updated = [...requests, ...expenses.map(item => ({ ...item, id: crypto.randomUUID(), requested_by: access.user.id, requested_at: now }))];
        } else {
            const uploads = new Map(parsed.data.uploads.map(item => [item.request_id, item.bill_upload_id]));
            const open = new Set(requests.filter(item => !item.response).map(item => item.id));
            if (uploads.size !== parsed.data.uploads.length || [...uploads.keys()].some(requestId => !open.has(requestId))) return fail('One of the requests is no longer waiting for a bill.', 409);
            const files = new Map<string, string>();
            const ids = [...new Set(uploads.values())];
            for (let offset = 0; offset < ids.length; offset += 75) {
                const result = await billUploads(access.organizationId, access.user.id).in('id', ids.slice(offset, offset + 75));
                if (result.error) return databaseError(result.error);
                for (const bill of result.data ?? []) files.set(bill.id, bill.file_name);
            }
            if (files.size !== ids.length) return fail('One of the uploaded files is unavailable.', 400);
            updated = requests.map(item => {
                const billId = uploads.get(item.id);
                return billId ? { ...item, response: { bill_upload_id: billId, bill_file_name: files.get(billId)!, uploaded_at: now } } : item;
            });
        }
        const result = await supabaseAdmin.from(table).update({ expense_evidence_requests: updated, revision: revision + 1, updated_at: now })
            .match({ ...key, revision, status: 'submitted', current_step: currentStep }).select('id').maybeSingle();
        if (result.error) return databaseError(result.error);
        if (!result.data) return conflict();
        return NextResponse.json({ ok: true });
    }

    if (action === 'mark_paid') {
        const scope = await claimScope(access);
        if (scope instanceof NextResponse) return scope;
        if (!canPay(access, claim, scope)) return unavailable();
        const result = await supabaseAdmin.from(table).update({ status: 'paid', paid_by: access.user.id, paid_at: now, revision: revision + 1, updated_at: now })
            .match({ ...key, revision, status: 'approved' }).select('id').maybeSingle();
        if (result.error) return databaseError(result.error);
        if (!result.data) return conflict();
        return NextResponse.json({ ok: true });
    }

    if (!isApproverOnClaim(claim, access.user.id)) return unavailable();
    const { rejection_reason } = parsed.data;
    if (action === 'reject' && !rejection_reason) return fail('Enter a reason for rejection.', 400);
    if (action === 'approve' && requests.some(item => !item.response)) return fail('Wait for the requested evidence before approving this claim.', 409);
    const outcome = decide(claimSteps(claim), currentStep, access.user.id, action, now, rejection_reason);
    if (!outcome.ok) return fail(outcome.error, 409);
    const result = await supabaseAdmin.from(table).update({
        approval_steps: storableSteps(outcome.steps),
        current_step: outcome.currentStep,
        status: outcome.status,
        reviewed_at: now,
        rejection_reason: outcome.status === 'rejected' ? rejection_reason : null,
        revision: revision + 1,
        updated_at: now,
    }).match({ ...key, revision, status: 'submitted', current_step: currentStep }).select('id').maybeSingle();
    if (result.error) return databaseError(result.error);
    if (!result.data) return conflict();
    return NextResponse.json({ ok: true, status: outcome.status, current_step: outcome.currentStep });
}
