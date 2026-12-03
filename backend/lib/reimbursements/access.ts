import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/frontend/utils/supabase/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

const ORG_ADMIN_ROLES = ['org_super_admin', 'org_admin', 'master_admin', 'ops_super_admin', 'director'];
const ACCOUNTS_PAY_ROLES = [...ORG_ADMIN_ROLES, 'accounts'];

export const REIMB_BUCKET = 'reimbursement_bills';
export const SIGNED_URL_TTL_SECONDS = 3600;

export interface ReimbColumnDef {
    key: string;
    label: string;
    type: 'date' | 'text' | 'number' | 'select' | 'file';
    enabled: boolean;
    required?: boolean;
    system?: boolean;
    options?: string[];
}

export interface CostMappingRule {
    id: string;
    category: string;
    property_name?: string;
    cost_center: string;
    gl_code: string;
    department?: string;
}

export interface ReimbSettings {
    organization_id: string;
    categories: string[];
    payment_modes: string[];
    bill_required_above: number;
    allow_custom_columns: boolean;
    cost_mappings: CostMappingRule[];
    columns: ReimbColumnDef[];
}

export const DEFAULT_COLUMNS: ReimbColumnDef[] = [
    { key: 'expense_date', label: 'Date', type: 'date', enabled: true, required: true, system: true },
    { key: 'category', label: 'Category', type: 'select', enabled: true, required: true, system: true },
    { key: 'description', label: 'Description', type: 'text', enabled: true, required: true, system: true },
    { key: 'property_name', label: 'Property / Site', type: 'text', enabled: true, required: false, system: true },
    { key: 'payment_mode', label: 'Payment Mode', type: 'select', enabled: true, required: true, system: true },
    { key: 'amount', label: 'Amount (Rs.)', type: 'number', enabled: true, required: true, system: true },
    { key: 'bill', label: 'Bill / Proof', type: 'file', enabled: true, required: false, system: true },
];

export const DEFAULT_CATEGORIES = ['Travel', 'Food', 'Stay', 'Laundry', 'Site Purchase', 'Misc'];
export const DEFAULT_PAYMENT_MODES = ['UPI', 'Card', 'Cash'];

export interface ReimbAccess {
    user: { id: string; email?: string };
    organizationId: string;
    isMasterAdmin: boolean;
    isAdmin: boolean;
    canPay: boolean;
    roles: string[];
}

export function readOrgId(request: NextRequest, body?: Record<string, unknown>): string | null {
    const sp = new URL(request.url).searchParams;
    return (
        sp.get('org_id') ||
        sp.get('organization_id') ||
        sp.get('orgId') ||
        (typeof body?.organization_id === 'string' ? body.organization_id : null) ||
        (typeof body?.org_id === 'string' ? body.org_id : null) ||
        null
    );
}

export async function resolveReimbAccess(
    request: NextRequest,
    requestedOrgId?: string | null,
): Promise<ReimbAccess | NextResponse> {
    const supabase = await createClient();
    let user: { id: string; email?: string } | null = null;

    const { data: { user: cookieUser } } = await supabase.auth.getUser();
    if (cookieUser) {
        user = { id: cookieUser.id, email: cookieUser.email ?? undefined };
    } else {
        const authHeader = request.headers.get('authorization') || '';
        const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7) : null;
        if (token) {
            const { data: { user: tokenUser } } = await supabaseAdmin.auth.getUser(token);
            if (tokenUser) user = { id: tokenUser.id, email: tokenUser.email ?? undefined };
        }
    }

    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const { data: userRow } = await supabaseAdmin
        .from('users')
        .select('is_master_admin')
        .eq('id', user.id)
        .maybeSingle();
    const isMasterAdmin = !!userRow?.is_master_admin;

    const { data: orgMem } = await supabaseAdmin
        .from('organization_memberships')
        .select('organization_id, role')
        .eq('user_id', user.id);

    const { data: propMem } = await supabaseAdmin
        .from('property_memberships')
        .select('organization_id, role')
        .eq('user_id', user.id);

    const allMem = [...(orgMem || []), ...(propMem || [])];
    const orgId = requestedOrgId || allMem.find((m) => m.organization_id)?.organization_id || null;
    if (!orgId) return NextResponse.json({ error: 'No organization found for user' }, { status: 400 });

    const orgRoles = allMem
        .filter((m) => m.organization_id === orgId && m.role)
        .map((m) => String(m.role).toLowerCase());

    if (!isMasterAdmin && orgRoles.length === 0) {
        return NextResponse.json({ error: 'Forbidden: not a member of this organization' }, { status: 403 });
    }

    const isAdmin = isMasterAdmin || orgRoles.some((r) => ORG_ADMIN_ROLES.includes(r));
    const canPay = isMasterAdmin || orgRoles.some((r) => ACCOUNTS_PAY_ROLES.includes(r));

    return { user, organizationId: orgId, isMasterAdmin, isAdmin, canPay, roles: orgRoles };
}

export async function ensureReimbBucket(): Promise<void> {
    const { error } = await supabaseAdmin.storage.getBucket(REIMB_BUCKET);
    if (error && (error as { status?: number }).status === 400) {
        await supabaseAdmin.storage.createBucket(REIMB_BUCKET, {
            public: false,
            allowedMimeTypes: ['application/pdf', 'image/*', 'text/csv'],
        });
    }
}

export async function signReimbBill(path: string | null | undefined): Promise<string | null> {
    if (!path) return null;
    if (/^https?:\/\//i.test(path)) return path;
    try {
        const { data } = await supabaseAdmin.storage
            .from(REIMB_BUCKET)
            .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
        return data?.signedUrl ?? null;
    } catch {
        return null;
    }
}

export async function getOrgReimbSettings(orgId: string): Promise<ReimbSettings> {
    const { data } = await supabaseAdmin
        .from('reimbursement_settings')
        .select('*')
        .eq('organization_id', orgId)
        .maybeSingle();

    if (!data) {
        return {
            organization_id: orgId,
            categories: DEFAULT_CATEGORIES,
            payment_modes: DEFAULT_PAYMENT_MODES,
            bill_required_above: 0,
            allow_custom_columns: true,
            cost_mappings: [],
            columns: DEFAULT_COLUMNS,
        };
    }

    return {
        organization_id: orgId,
        categories: Array.isArray(data.categories) && data.categories.length ? data.categories : DEFAULT_CATEGORIES,
        payment_modes: Array.isArray(data.payment_modes) && data.payment_modes.length ? data.payment_modes : DEFAULT_PAYMENT_MODES,
        bill_required_above: Number(data.bill_required_above ?? 0),
        allow_custom_columns: data.allow_custom_columns !== false,
        cost_mappings: Array.isArray(data.cost_mappings) ? data.cost_mappings : [],
        columns: Array.isArray(data.columns) && data.columns.length ? data.columns : DEFAULT_COLUMNS,
    };
}

export { resolveCostMapping } from '@/frontend/components/reimbursements/types';
