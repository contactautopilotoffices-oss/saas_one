// Client-side petty-cash capabilities, derived from the user's membership.
// Mirrors backend/lib/pettyCash/access.ts so the UI shows the right tabs/actions.
// (The API still enforces permissions server-side.)

export const isInternalPettyCashRole = (role: string | null | undefined) => Boolean(role && !/tenant|vendor/i.test(role) && !['client', 'resident'].includes(role.toLowerCase()));
const ORG_ADMIN = new Set(['org_super_admin', 'ops_super_admin']);
export interface PettyCashCaps {
    canSee: boolean;
    isAdmin: boolean;
    canApprove: boolean;
    canDisburse: boolean;
    properties: { id: string; name: string; code?: string; role?: string }[];
}

interface MembershipLike {
    org_id?: string | null;
    all_org_memberships?: { org_id: string; role: string }[];
    org_role?: string | null;
    is_master_admin?: boolean;
    properties?: { id: string; name: string; code?: string; role?: string; organization_id?: string | null }[];
}

export function pettyCashCaps(membership: MembershipLike | null | undefined, organizationId?: string): PettyCashCaps {
    const orgRoles = organizationId
        ? [...(membership?.all_org_memberships?.filter(m => m.org_id === organizationId).map(m => m.role) || []), ...(membership?.org_id === organizationId ? [membership.org_role] : [])]
        : [membership?.org_role];
    const properties = (membership?.properties || []).filter(p => !organizationId || p.organization_id === organizationId);
    const roles = [...orgRoles, ...properties.map(p => p.role)].filter(Boolean) as string[];
    const isMaster = !!membership?.is_master_admin;
    const isAdmin = isMaster || roles.some(r => ORG_ADMIN.has(r));
    return {
        canSee: isMaster || roles.some(isInternalPettyCashRole),
        isAdmin,
        canApprove: false, // Assigned actions come from the server context, never a role label.
        canDisburse: roles.includes('accounts'),
        properties: properties.filter(p => isInternalPettyCashRole(p.role)),
    };
}

export const PC_STATUS_META: Record<string, { label: string; color: string }> = {
    draft: { label: 'Draft', color: '#6B7280' },
    submitted: { label: 'Pending Allocation', color: '#F59E0B' },
    pending_approval: { label: 'Pending Approval', color: '#F59E0B' },
    approved: { label: 'Approved', color: '#3B82F6' },
    rejected: { label: 'Rejected', color: '#EF4444' },
    sent_back: { label: 'Sent Back', color: '#F97316' },
    paid: { label: 'Paid', color: '#8B5CF6' },
    settlement_submitted: { label: 'Settlement Submitted', color: '#0EA5E9' },
    closed: { label: 'Closed', color: '#22C55E' },
    cancelled: { label: 'Cancelled', color: '#94A3B8' },
};

export const PC_CATEGORIES = [
    'Travel', 'Food & Beverages', 'Office Supplies', 'Repairs & Maintenance',
    'Housekeeping', 'Fuel', 'Courier', 'Printing & Stationery', 'Utilities', 'Miscellaneous',
];
export const PC_PAYMENT_MODES = ['Cash', 'UPI', 'Bank Transfer', 'Company Card', 'Other'];
export const PC_DEPARTMENTS = ['Operations', 'Admin', 'Projects', 'HR', 'IT', 'Finance', 'Sales', 'Security'];

export interface PettyCashRequest {
    id: string;
    request_no: string;
    workflow_version: number;
    version: number;
    assigned_allocator_id?: string | null;
    allocated_amount?: number | null;
    allocated_at?: string | null;
    assigned_allocator?: { id: string; full_name?: string; email?: string } | null;
    organization_id: string;
    property_id: string;
    requester_id: string;
    request_type: string;
    department?: string | null;
    category?: string | null;
    amount_requested: number;
    purpose: string;
    payment_mode?: string | null;
    expected_date?: string | null;
    vendor_name?: string | null;
    /** Custodian — who physically receives the cash. Often not the requester. */
    recipient_name?: string | null;
    recipient_phone?: string | null;
    assigned_approver_id?: string | null;
    /** Who allocated and who approved; neither may also disburse the same request. */
    allocated_by?: string | null;
    approver_id?: string | null;
    status: string;
    approved_amount?: number | null;
    approved_at?: string | null;
    approval_remarks?: string | null;
    sent_back_stage?: string | null;
    paid_amount?: number | null;
    paid_mode?: string | null;
    payment_ref?: string | null;
    paid_at?: string | null;
    payment_date?: string | null;
    actual_spent?: number | null;
    amount_returned?: number | null;
    extra_claimed?: number | null;
    settlement_remarks?: string | null;
    settled_at?: string | null;
    closed_at?: string | null;
    close_remarks?: string | null;
    /** Set when the requester asks to cancel a paid request; it becomes cancelled once accounts confirms the cash is back. */
    cancel_requested_at?: string | null;
    cancel_reason?: string | null;
    remarks?: string | null;
    created_at: string;
    requester?: { id: string; full_name?: string; email?: string } | null;
    approver?: { id: string; full_name?: string } | null;
    assigned_approver?: { id: string; full_name?: string; email?: string } | null;
    payer?: { id: string; full_name?: string } | null;
    property?: { id: string; name?: string; code?: string } | null;
    requester_wallet?: { received: number; spent: number; returned: number; balance: number } | null;
}

export interface PettyCashDocument {
    id: string; request_id: string; stage: string; file_url: string; file_name?: string | null; file_type?: string | null; created_at: string;
    /** Settlement bills carry their own value/date/vendor; other attachments leave these null. */
    amount?: number | null;
    bill_date?: string | null;
    vendor?: string | null;
    review_status?: 'pending' | 'accepted' | 'rejected';
    review_remarks?: string | null;
    reviewed_at?: string | null;
}

/** One row of petty_cash_settlement_status — disbursed vs bills vs cash returned. */
export interface PettyCashReconciliation {
    request_id: string;
    disbursed: number;
    bills_total: number;
    bills_count: number;
    bills_pending_review: number;
    bills_rejected: number;
    amount_returned: number;
    accounted: number;
    unaccounted: number;
    accounted_pct: number | null;
    is_open_advance: boolean;
    days_outstanding: number | null;
    recipient_name?: string | null;
    recipient_phone?: string | null;
    property_name?: string | null;
    request_no?: string;
    status?: string;
}
export interface PettyCashActivity {
    id: string; action: string; from_status?: string | null; to_status?: string | null; remark?: string | null; created_at: string;
    actor?: { id: string; full_name?: string } | null;
}

export const inr = (n: number | null | undefined) =>
    `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
