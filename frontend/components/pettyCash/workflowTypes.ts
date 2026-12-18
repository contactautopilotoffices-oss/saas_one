import type { WalletTotals } from '@/backend/lib/pettyCash/wallet';
import { PC_DEPARTMENTS, type PettyCashRequest } from '@/frontend/lib/pettyCash/roles';
import { registerSessionCache } from '@/frontend/lib/dashboard/sessionCaches';
export type { PettyCashRequest };
export interface Property { id: string; name: string; code?: string; petty_cash_proof_threshold?: number; petty_cash_allow_bill_pending?: boolean }
export interface Upload { upload_id: string; file_name: string; file_type: string }
export interface Route { property_id: string; kind: 'allocator' | 'approver'; user_id: string; user: { id: string; full_name: string; email: string } }
export interface Department { id: string; name: string }
type Person = { id: string; full_name: string; email: string };
/** property_id null = all properties. */
export interface DepartmentRoute { department_id: string; property_id: string | null; allocator_id: string; approver_id: string; allocator?: Person | null; approver?: Person | null }
export interface Context {
    departments?: Department[]; department_routes?: DepartmentRoute[];
    /** The signed-in user's own department from their HR profile, when it is an active department. Pre-fills a new request. */
    requester_department?: string | null;
    /** false until sql/petty_cash_department_routing.sql has been run on the database. */
    department_routing_ready?: boolean;
    counts?: Partial<Record<'mine'|'expenses'|'allocations'|'approvals'|'assigned'|'disbursements'|'reconciliation'|'all',number>> | null; counts_error?: string | null;
    organization_id: string; user_id: string; properties: Property[]; configuration_properties: Property[]; routes: Route[];
    caps: { isAdmin: boolean; canManageRouting: boolean; canAllocate: boolean; canApprove: boolean; canDisburse: boolean; allocatesAndApproves?: boolean };
    wallet: { balance: number; received: number; spent: number; returned: number; can_request: boolean; blocker: string | null };
}
/** The department setup a request would use: this property first, then all properties. Mirrors pc_resolve_routing. */
export function departmentRouteFor(context: Pick<Context, 'departments' | 'department_routes'>, department: string, propertyId: string): DepartmentRoute | undefined {
    const id = context.departments?.find(d => d.name.trim().toLowerCase() === department.trim().toLowerCase())?.id;
    const rows = (context.department_routes || []).filter(r => !!id && r.department_id === id);
    return rows.find(r => r.property_id === propertyId) || rows.find(r => !r.property_id);
}
/** Names for a department dropdown. A request's older department stays selectable so editing never drops it. */
export function departmentNames(departments: Department[] | undefined, current?: string | null): string[] {
    const names = departments?.length ? departments.map(d => d.name) : PC_DEPARTMENTS;
    return current && !names.includes(current) ? [current, ...names] : names;
}
/**
 * Which setup put these people on the request: the department rule, the property routing, or a manual reassignment.
 * Compared with today's setup, so a rule changed after submission shows as "differs from current routing".
 */
export function routingSource(context: Pick<Context, 'departments' | 'department_routes' | 'routes'>, r: Pick<PettyCashRequest, 'department' | 'property_id' | 'assigned_allocator_id' | 'assigned_approver_id' | 'property'>): string {
    const dept = departmentRouteFor(context, r.department || '', r.property_id);
    if (dept && dept.allocator_id === r.assigned_allocator_id && dept.approver_id === r.assigned_approver_id)
        return `${r.department} department rule (${dept.property_id ? 'this property' : 'all properties'})`;
    const property = (kind: Route['kind']) => context.routes.find(x => x.property_id === r.property_id && x.kind === kind)?.user_id;
    if (!dept && property('allocator') === r.assigned_allocator_id && property('approver') === r.assigned_approver_id)
        return `Property routing for ${r.property?.name || 'this property'}`;
    return 'Reassigned by hand, or the routing changed after it was submitted';
}
/** One person in both roles: allocating also approves. */
export const isDirectApproval = (r?: Pick<PettyCashRequest, 'assigned_allocator_id' | 'assigned_approver_id'> | null) => !!r?.assigned_allocator_id && r.assigned_allocator_id === r.assigned_approver_id;
export interface ExpenseBill { id: string; file_name: string; file_type?: string | null; superseded_by?: string | null }
export interface Expense { request?: { id?: string; request_no: string } | null; property?: { id: string; name: string } | null; documents?: ExpenseBill[]; id: string; request_id: string; requester_id?: string; amount: number; description: string; category: string; vendor: string; expense_date: string; payment_mode: string; payment_ref?: string; spend_mode?: 'Operation' | 'Client'; no_bill_reason?: string | null; bill_pending?: boolean; review_status: string; review_remarks?: string }
export interface Document { id: string; request_id: string; expense_id?: string; superseded_by?: string; stage: string; file_name: string; review_status?: string; amount?: number; review_remarks?: string }
export interface Detail { request: PettyCashRequest; documents: Document[]; expenses: Expense[]; balance: number; wallet?: WalletTotals; requester_wallet?: WalletTotals; activity: { id: string; action: string; remark?: string; created_at: string; actor?: { full_name: string }; metadata?: { direct_approval?: boolean; after?: { allocated_amount?: number; approved_amount?: number; paid_amount?: number } } }[]; reconciliation?: { unaccounted: number; bills_pending_review: number; bills_rejected: number } }
export async function pcFetch<T>(url: string, options?: RequestInit): Promise<T> {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not complete petty cash action');
    return data as T;
}
// Petty cash reads kept for the rest of the visit, so going back to a sub-tab shows its data at once with no re-fetch.
// Keyed by URL (org, tab, page and filters are in it). Emptied by clearPettyCashCache() after any petty cash change,
// the Refresh button or an org change, and by the session cache registry when the signed-in user changes.
const pcCache = new Map<string, unknown>();
let pcCacheGeneration = 0;
export function clearPettyCashCache() { pcCache.clear(); pcCacheGeneration++; }
registerSessionCache(clearPettyCashCache);
export const pcCached = <T>(url: string) => pcCache.get(url) as T | undefined;
/** pcFetch for a read, remembering the answer. An answer that started before the cache was emptied is not kept. */
export async function pcLoad<T>(url: string, options?: RequestInit): Promise<T> {
    const generation = pcCacheGeneration;
    const data = await pcFetch<T>(url, options);
    if (generation === pcCacheGeneration) pcCache.set(url, data);
    return data;
}
export const pcJson = (body: object, method = 'POST'): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const pettyCashToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export function pettyCashDate(value?: string | null): string {
    if (!value) return '—';
    const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date);
}

/** A timestamp (e.g. created_at, approved_at) shown as its India date. pettyCashDate cuts the UTC date, which is a day early before 05:30 IST. */
export function pettyCashStampDate(value?: string | null): string {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(date);
}
