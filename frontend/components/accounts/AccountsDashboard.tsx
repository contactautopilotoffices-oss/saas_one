'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import { Search, RefreshCw, Plus, RefreshCcwDot, FileText, IndianRupee, Settings2, AlertTriangle, ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import { createClient } from '@/frontend/utils/supabase/client';
import {
    accountsCaps, getRolePaymentTrackerConfig, PaymentTrackerTab, payStatusMeta, statusPillStyle, CRITICAL_META, inr,
    PurchaseOrder, PoPayment, PoWorkflowState,
} from '@/frontend/lib/accounts/roles';
import AlignPaymentModal from './AlignPaymentModal';
import MarkPaidModal from './MarkPaidModal';
import AddPoModal from './AddPoModal';
import ZohoConfigModal from './ZohoConfigModal';
import ElectricityPaymentQueue from './ElectricityPaymentQueue';
import PaymentTrackerTable from './PaymentTrackerTable';
import PaymentTrackerSettingsModal from './PaymentTrackerSettingsModal';
import PaymentSheetBuilderModal from './PaymentSheetBuilderModal';
import ApprovalWorkspace from './ApprovalWorkspace';
import InvoiceControl from '../invoices/InvoiceControl';
import PoDrawer from './PoDrawer';
import { maskStorageUrl } from '@/frontend/utils/storageUrl';

type Tab = PaymentTrackerTab;

const PAGE_SIZE = 50;

interface AccountsDashboardProps {
    organizationId?: string;
}


/**
 * Whether the invoice agreed with the PO when this tranche was aligned. Green when it did; amber,
 * with the aligner's reason on hover, when the money was lined up before a clean invoice existed.
 */
function InvoiceAtAlignBadge({ p }: { p: PoPayment }) {
    if (p.invoice_override_reason) {
        const what = (p.invoice_match_at_align ?? 'none').replace(/_/g, ' ');
        return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20" title={`Invoice ${what} at alignment. Reason given: ${p.invoice_override_reason}`}>Invoice {what === 'none' ? 'missing' : what}</span>;
    }
    if (p.invoice_match_at_align === 'matched') return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">Invoice matched</span>;
    return null;
}


/** The PO's own approval state from Zoho, one short line under the PO number. */
const PO_APPROVAL: Record<string, { label: string; cls: string }> = {
    pending_approval: { label: 'Awaiting approval', cls: 'text-amber-700 dark:text-amber-400' },
    submitted: { label: 'Awaiting approval', cls: 'text-amber-700 dark:text-amber-400' },
    approved: { label: 'PO approved', cls: 'text-emerald-700 dark:text-emerald-400' },
    open: { label: 'PO approved', cls: 'text-emerald-700 dark:text-emerald-400' },
    partially_billed: { label: 'Partly billed', cls: 'text-text-tertiary' },
    billed: { label: 'Billed', cls: 'text-text-tertiary' },
    closed: { label: 'Closed', cls: 'text-text-tertiary' },
    cancelled: { label: 'PO cancelled', cls: 'text-red-600' },
    rejected: { label: 'PO rejected', cls: 'text-red-600' },
};
export function PoApprovalLine({ status }: { status?: string | null }) {
    const m = status ? PO_APPROVAL[status] ?? { label: status.replace(/_/g, ' '), cls: 'text-text-tertiary' } : null;
    return m ? <span className={`block text-[11px] font-medium ${m.cls}`}>{m.label}</span> : null;
}

export default function AccountsDashboard({ organizationId: propOrgId }: AccountsDashboardProps = {}) {
    const { membership, user } = useAuth();
    const params = useParams();
    const router = useRouter();
    const orgId = propOrgId || (params?.orgId as string | undefined) || membership?.organization_id || membership?.org_id || (user?.user_metadata?.organization_id as string | undefined);
    const caps = useMemo(() => accountsCaps(membership, orgId, user), [membership, orgId, user]);
    const [supabase] = useState(() => createClient());

    const [isDesignatedApprover, setIsDesignatedApprover] = useState(false);

    useEffect(() => {
        if (!orgId || !user?.id) return;
        fetch(`/api/accounts/settings?org_id=${orgId}`)
            .then(res => res.json())
            .then(data => {
                const approverIds = data?.settings?.approver_user_ids || [];
                setIsDesignatedApprover(approverIds.includes(user.id));
            })
            .catch(() => {});
    }, [orgId, user?.id]);

    const roleConfig = useMemo(() => {
        return getRolePaymentTrackerConfig(membership, user, orgId, isDesignatedApprover);
    }, [membership, user, orgId, isDesignatedApprover]);

    const [tab, setTab] = useState<Tab>(() => roleConfig.defaultTab);

    // Keep active tab valid if role config resolves after mount
    useEffect(() => {
        if (!roleConfig.visibleTabs.includes(tab)) {
            setTab(roleConfig.defaultTab);
        }
    }, [roleConfig, tab]);

    const [pos, setPos] = useState<PurchaseOrder[]>([]);
    const [payments, setPayments] = useState<PoPayment[]>([]);
    const [loading, setLoading] = useState(true);
    const [total, setTotal] = useState(0);
    const [search, setSearch] = useState('');
    const [dept, setDept] = useState('');
    const [syncing, setSyncing] = useState(false);
    const [syncMsg, setSyncMsg] = useState<string | null>(null);
    const [criticalOnly, setCriticalOnly] = useState(false);
    const [flagMsg, setFlagMsg] = useState<string | null>(null);
    const [page, setPage] = useState(1);

    // Per-PO workflow state (critical flag / SPOC), keyed by po_id. Loaded over the
    // service-role API and kept live by the realtime channel below.
    const [workflow, setWorkflow] = useState<Record<string, PoWorkflowState>>({});
    const [flagBusy, setFlagBusy] = useState<Record<string, boolean>>({});

    const [alignPo, setAlignPo] = useState<PurchaseOrder | null>(null);
    const [payPayment, setPayPayment] = useState<PoPayment | null>(null);
    const [showAdd, setShowAdd] = useState(false);
    const [showZoho, setShowZoho] = useState(false);
    const [showSettings, setShowSettings] = useState(false);
    const [showCreateSheet, setShowCreateSheet] = useState(false);

    const [listError, setListError] = useState<string | null>(null);
    const fetchData = useCallback(async () => {
        // The electricity queue, live sheet, batches, approvals and invoices each own their own fetch cycle
        if (tab === 'electricity-payments' || tab === 'live_sheet' || tab === 'batches' || tab === 'approvals' || tab === 'invoices') { setLoading(false); return; }
        setLoading(true);
        try {
            if (tab === 'to_align') {
                const p = new URLSearchParams({ tab: 'to_align', page: String(page), page_size: String(PAGE_SIZE) });
                if (orgId) p.set('org_id', orgId);
                if (search) p.set('search', search);
                if (dept) p.set('department', dept);
                // Criticality is filtered and ranked in SQL. Doing it client-side only ever
                // reordered the page already in hand, so a PO flagged critical at position
                // ~300 of a 5k queue was unreachable — which defeats the flag entirely.
                if (criticalOnly) p.set('critical_only', 'true');
                const res = await fetch(`/api/accounts/pos?${p}`);
                const d = await res.json().catch(() => ({}));
                setListError(res.ok ? null : (d.error || `Could not load (HTTP ${res.status})`));
                setPos(res.ok ? d.pos || [] : []); setTotal(res.ok ? d.pagination?.total || 0 : 0);
            } else {
                const p = new URLSearchParams({ status: tab, page: String(page), page_size: String(PAGE_SIZE) });
                if (orgId) p.set('org_id', orgId);
                if (search) p.set('search', search);
                const res = await fetch(`/api/accounts/payments?${p}`);
                const d = await res.json().catch(() => ({}));
                setListError(res.ok ? null : (d.error || `Could not load (HTTP ${res.status})`));
                setPayments(res.ok ? d.payments || [] : []); setTotal(res.ok ? d.pagination?.total || 0 : 0);
            }
        } catch { setPos([]); setPayments([]); setListError('Could not load: the connection failed.'); }
        finally { setLoading(false); }
    }, [tab, search, dept, criticalOnly, page, orgId]);

    useEffect(() => { fetchData(); }, [fetchData]);

    // Any filter change invalidates the current page number.
    useEffect(() => { setPage(1); }, [tab, search, dept, criticalOnly]);

    // Workflow flags come from the service role, NOT from a browser read of
    // po_workflow_state. RLS and resolveAccountsAccess do not grant the same set — a
    // master_admin needs no membership row (access.ts:91) and accounts roles may live on
    // property_memberships (access.ts:82,85) — so the direct read returned an empty map
    // with no error for exactly those users.
    const loadWorkflow = useCallback(async () => {
        try {
            const p = new URLSearchParams();
            if (orgId) p.set('org_id', orgId);
            const res = await fetch(`/api/accounts/pos/workflow?${p}`);
            if (!res.ok) { setFlagMsg('Could not load critical flags for this organisation.'); return; }
            const d = await res.json();
            setWorkflow(Object.fromEntries(((d.workflow || []) as PoWorkflowState[]).map(r => [r.po_id, r])));
            setFlagMsg(null);
        } catch {
            setFlagMsg('Could not load critical flags for this organisation.');
        }
    }, [orgId]);

    useEffect(() => { loadWorkflow(); }, [loadWorkflow]);

    // The Finance overview above deep-links into a specific tab, both as a shareable
    // ?tab=&focus= URL (which survives a reload) and as an event (which is instant).
    const searchParams = useSearchParams();
    const openPoId = searchParams.get('po');
    const setPoParam = useCallback((poId: string | null) => {
        const next = new URLSearchParams(Array.from(searchParams.entries()));
        if (poId) next.set('po', poId); else next.delete('po');
        const qs = next.toString();
        router.push(qs ? `?${qs}` : '?', { scroll: false });
    }, [router, searchParams]);

    // Escape closes the PO drawer, and the body does not scroll behind it.
    useEffect(() => {
        if (!openPoId) return;
        // Esc inside an open form (Align, Mark paid, any Invoice Control modal) must not throw the drawer away.
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('[data-esc-guard]')) setPoParam(null); };
        window.addEventListener('keydown', onKey);
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
    }, [openPoId, setPoParam]);

    const tabParam = searchParams.get('tab') as Tab | null;
    const focusParam = searchParams.get('focus');
    useEffect(() => {
        if (tabParam && roleConfig.visibleTabs.includes(tabParam)) setTab(tabParam);
    }, [tabParam, roleConfig.visibleTabs]);
    useEffect(() => { if (focusParam) setSearch(focusParam); }, [focusParam]);

    useEffect(() => {
        const onSetTab = (e: Event) => {
            const detail = (e as CustomEvent).detail || {};
            const next = detail.tab as Tab | undefined;
            if (next && roleConfig.visibleTabs.includes(next)) setTab(next);
            if (detail.focus) setSearch(String(detail.focus));
        };
        window.addEventListener('accounts:set-tab', onSetTab);
        return () => window.removeEventListener('accounts:set-tab', onSetTab);
    }, [roleConfig.visibleTabs]);

    // Realtime — refetch on any PO / payment change in this org; workflow rows are small
    // enough to merge straight from the payload so a critical flip lands instantly.
    const fetchRef = useRef(fetchData);
    useEffect(() => { fetchRef.current = fetchData; });
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => {
        if (!orgId) return;
        const bump = () => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => fetchRef.current(), 400); };
        const mergeWorkflow = (payload: { eventType: string; new: Record<string, any>; old: Record<string, any> }) => {
            const raw = payload.eventType === 'DELETE' ? payload.old : payload.new;
            const row = raw as unknown as PoWorkflowState | undefined;
            if (!row?.po_id) return;
            setWorkflow(w => {
                const next = { ...w };
                if (payload.eventType === 'DELETE') delete next[row.po_id];
                else next[row.po_id] = row;
                return next;
            });
        };
        // Deliberately NOT subscribed to zoho_purchase_orders: the 2-hourly Zoho sync
        // upserts all ~5k rows and that table is REPLICA IDENTITY FULL, so every open tab
        // would receive ~5k multi-KB payloads (each carrying the whole `raw` Zoho object)
        // in one burst — enough to rate-limit the socket and take the critical-flag feed
        // down with it. New POs already arrive via the Sync and Add/Import handlers, which
        // both call fetchData(). FinanceOverview.tsx:120 avoids the same subscription.
        const channel = supabase
            .channel(`accounts_${orgId}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'po_payments', filter: `organization_id=eq.${orgId}` }, bump)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'po_workflow_state', filter: `organization_id=eq.${orgId}` }, mergeWorkflow)
            .subscribe();
        return () => { if (timer.current) clearTimeout(timer.current); supabase.removeChannel(channel); };
    }, [orgId, supabase]);

    const canFlag = caps.canAlign || caps.isAdmin;

    // Optimistic flip, then reconcile with the row the API returns (it owns raised_by/at).
    const toggleCritical = async (poId: string, next: boolean) => {
        if (flagBusy[poId]) return;
        const prev = workflow[poId];
        setFlagBusy(b => ({ ...b, [poId]: true }));
        setWorkflow(w => ({ ...w, [poId]: { ...(prev || { po_id: poId }), po_id: poId, is_critical: next } }));
        try {
            const res = await fetch(`/api/accounts/pos/${poId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ is_critical: next, ...(orgId ? { organization_id: orgId } : {}) }),
            });
            const d = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(d.error || 'Failed');
            setWorkflow(w => ({ ...w, [poId]: d.workflow as PoWorkflowState }));
            setFlagMsg(null);
        } catch (e) {
            setWorkflow(w => {
                const revert = { ...w };
                if (prev) revert[poId] = prev; else delete revert[poId];
                return revert;
            });
            setFlagMsg(e instanceof Error ? e.message : 'Could not update the critical flag');
        } finally {
            setFlagBusy(b => ({ ...b, [poId]: false }));
        }
    };

    // The workflow map is the live source (realtime merges into it); the row's own
    // is_critical, computed by the po_alignment_queue view, covers the window before
    // loadWorkflow resolves.
    const isCritical = (poId?: string | null, row?: { is_critical?: boolean }) =>
        poId && workflow[poId] ? !!workflow[poId].is_critical : !!row?.is_critical;

    // Filtering and critical-first ordering are done in SQL by the queue view, so the
    // page the server returned is already the right page — do not re-slice it here.
    const visiblePos = pos;

    const runSync = async () => {
        setSyncing(true); setSyncMsg(null);
        try {
            const res = await fetch('/api/accounts/pos/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
            const d = await res.json();
            setSyncMsg(d.error ? `Sync: ${d.error}` : `Synced ${d.synced} POs from Zoho.`);
            fetchData();
        } catch { setSyncMsg('Sync failed'); }
        finally { setSyncing(false); }
    };

    const fmtDate = (d?: string | null) => d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

    const handleExportTableCsv = () => {
        const escapeVal = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const downloadCsv = (content: string, filename: string) => {
            const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        };

        if (tab === 'to_align') {
            if (pos.length === 0) return;
            const headers = ['PO Number', 'PO Date', 'Vendor Name', 'Site', 'Department', 'PO Amount', 'Pending Amount', 'Status'];
            const lines = [
                headers.join(','),
                ...pos.map(p => [
                    escapeVal(p.po_number),
                    escapeVal(p.po_date),
                    escapeVal(p.vendor_name),
                    escapeVal(p.project_name),
                    escapeVal(p.department),
                    p.po_amount || 0,
                    p.pending_amount || 0,
                    'To Align'
                ].join(','))
            ];
            downloadCsv(lines.join('\n'), `To_Align_POs_${new Date().toISOString().split('T')[0]}.csv`);
        } else if (tab === 'aligned' || tab === 'completed') {
            if (payments.length === 0) return;
            const headers = ['PO Number', 'Vendor Name', 'Tranche', 'Requested Amount', 'Paid Amount', 'GST Hold', 'Payment Date', 'UTR Number', 'Status'];
            const lines = [
                headers.join(','),
                ...payments.map(p => [
                    escapeVal(p.po_number),
                    escapeVal(p.vendor_name),
                    p.tranche_no || 1,
                    p.requested_amount || 0,
                    p.paid_amount || 0,
                    p.gst_hold || 0,
                    escapeVal(p.payment_date || ''),
                    escapeVal(p.utr_no || ''),
                    escapeVal(p.status)
                ].join(','))
            ];
            downloadCsv(lines.join('\n'), `${tab === 'aligned' ? 'Aligned_Payments' : 'Completed_Payments'}_${new Date().toISOString().split('T')[0]}.csv`);
        }
    };

    if (!caps.canSee) return <div className="text-center py-20 text-text-secondary">The Payment Tracker isn’t available for your role.</div>;

    const ALL_TAB_DEFS: Record<Tab, { key: Tab; label: string }> = {
        approvals: { key: 'approvals', label: 'Approval Workspace' },
        aligned: { key: 'aligned', label: 'Aligned & Ready to Pay' },
        to_align: { key: 'to_align', label: 'To Align · Procurement' },
        batches: { key: 'batches', label: 'Payment Sheets' },
        completed: { key: 'completed', label: 'Completed' },
        'electricity-payments': { key: 'electricity-payments', label: 'Electricity' },
        live_sheet: { key: 'live_sheet', label: 'Live Sheet · All POs' },
        invoices: { key: 'invoices', label: 'Invoice Control' },
    };

    // Plain computation, not a hook: it runs after the early return above.
    const tabs = roleConfig.visibleTabs.map(key => ALL_TAB_DEFS[key]).filter(Boolean);

    return (
        <div className="space-y-5">
            {/* Header */}
            <div className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                    <h1 className="text-2xl font-bold text-text-primary flex items-center gap-2">
                        <IndianRupee className="w-6 h-6 text-primary" /> Payment Tracker
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                            {roleConfig.roleName}
                        </span>
                    </h1>
                    <p className="text-sm text-text-secondary mt-0.5">Align PO payments, disburse, and track UTRs — live.</p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                    {roleConfig.canManageApprovers && (
                        <button onClick={() => setShowSettings(true)} title="Payment Approver Settings"
                            className="flex items-center gap-1.5 px-3 py-2.5 border border-border rounded-xl text-sm font-bold text-text-secondary hover:bg-surface-elevated transition">
                            <Settings2 className="w-4 h-4" /> Approvers
                        </button>
                    )}
                    {(tab === 'to_align' || tab === 'aligned' || tab === 'completed') && (
                        <button onClick={handleExportTableCsv} title="Export current view as CSV"
                            className="flex items-center gap-1.5 px-3 py-2.5 border border-border rounded-xl text-sm font-bold text-text-secondary hover:bg-surface-elevated transition">
                            <Download className="w-4 h-4 text-[#587e85]" /> Export CSV
                        </button>
                    )}
                    {roleConfig.canCreateSheet && (
                        <button onClick={() => setShowCreateSheet(true)}
                            className="flex items-center gap-1.5 px-3.5 py-2.5 bg-[#587e85] text-white rounded-xl text-sm font-bold hover:bg-[#48686e] shadow-xs transition active:scale-95">
                            <Plus className="w-4 h-4" /> Create Payment Sheet
                        </button>
                    )}
                    {caps.canAlign && roleConfig.roleName !== 'Accounts' && (
                        <>
                            <button onClick={() => setShowZoho(true)} title="Zoho Books connection"
                                className="flex items-center gap-2 px-3 py-2.5 border border-border rounded-xl text-sm font-bold text-text-secondary hover:bg-surface-elevated">
                                <Settings2 className="w-4 h-4" /> Zoho
                            </button>
                            <button onClick={runSync} disabled={syncing}
                                className="flex items-center gap-2 px-3.5 py-2.5 border border-border rounded-xl text-sm font-bold text-text-secondary hover:bg-surface-elevated disabled:opacity-50">
                                <RefreshCcwDot className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} /> Sync Zoho
                            </button>
                            <button onClick={() => setShowAdd(true)}
                                className="flex items-center gap-2 px-4 py-2.5 bg-primary text-white rounded-xl text-sm font-bold hover:bg-primary/90">
                                <Plus className="w-4 h-4" /> Add / Import PO
                            </button>
                        </>
                    )}
                </div>
            </div>
            {syncMsg && <p className="text-xs text-text-tertiary -mt-3">{syncMsg}</p>}
            {flagMsg && <p className="text-xs -mt-3" style={{ color: CRITICAL_META.color }}>{flagMsg}</p>}

            {/* Tabs */}
            <div className="flex items-center gap-1 border-b border-border overflow-x-auto">
                {tabs.map(t => (
                    <button key={t.key} onClick={() => setTab(t.key)}
                        className={`flex items-center gap-2 px-4 py-2.5 text-sm font-bold whitespace-nowrap border-b-2 transition-colors ${
                            tab === t.key ? 'border-primary text-primary' : 'border-transparent text-text-secondary hover:text-text-primary'}`}>
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: payStatusMeta(t.key).color }} />
                        {t.label}
                    </button>
                ))}
                <button onClick={fetchData} title="Refresh" className="ml-auto p-2 text-text-tertiary hover:text-text-primary">
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
            </div>

            {/* Filters — the live sheet, batches, approvals and invoices have their own interfaces. */}
            {tab !== 'electricity-payments' && tab !== 'live_sheet' && tab !== 'batches' && tab !== 'approvals' && tab !== 'invoices' && (
            <div className="flex items-center gap-2 flex-wrap">
                <div className="relative flex-1 min-w-[220px] max-w-sm">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-tertiary" />
                    <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search PO# / vendor / UTR…"
                        className="w-full pl-9 pr-4 py-2.5 border border-border rounded-xl text-sm bg-surface text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary" />
                </div>
                {tab === 'to_align' && (
                    <select value={dept} onChange={e => setDept(e.target.value)}
                        className="px-3 py-2.5 border border-border rounded-xl text-sm bg-surface text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/20">
                        <option value="">All departments</option>
                        <option value="Capex">Capex</option>
                        <option value="Opex">Opex</option>
                    </select>
                )}
                {tab === 'to_align' && (
                    <button onClick={() => setCriticalOnly(v => !v)}
                        className={`flex items-center gap-1.5 px-3 py-2.5 border rounded-xl text-sm font-bold transition-colors ${
                            criticalOnly ? '' : 'border-border text-text-secondary hover:bg-surface-elevated'}`}
                        style={criticalOnly ? statusPillStyle(CRITICAL_META) : undefined}>
                        <AlertTriangle className="w-4 h-4" /> Critical only
                    </button>
                )}
                <span className="text-xs text-text-tertiary ml-auto">
                    {total > 0
                        ? `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, total)} of ${total}${criticalOnly && tab === 'to_align' ? ' critical' : ''}`
                        : '0 rows'}
                </span>
            </div>
            )}

            {/* Payment Sheets & Approval Workspace */}
            {(tab === 'batches' || tab === 'approvals') && (
                <ApprovalWorkspace orgId={orgId} onBatchUpdated={fetchData} />
            )}

            {/* The live shared sheet — every PO's payment status, identical for procurement,
                accounts and super admin, updating in place as anyone touches a row. */}
            {tab === 'live_sheet' && <PaymentTrackerTable orgId={orgId} onOpenPo={setPoParam} />}

            {/* Invoice collection, PO matching and fast-track exceptions (deep-linkable via ?tab=invoices) */}
            {tab === 'invoices' && orgId && <InvoiceControl orgId={orgId} />}

            {/* Electricity payment queue (deep-linkable via ?tab=electricity-payments) */}
            {tab === 'electricity-payments' && (
                <ElectricityPaymentQueue orgId={orgId} canMarkPaid={caps.canComplete} />
            )}

            {/* Table */}
            {tab !== 'electricity-payments' && tab !== 'live_sheet' && tab !== 'batches' && tab !== 'approvals' && tab !== 'invoices' && (
            <div className="bg-surface rounded-xl border border-border overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="w-full">
                        <thead>
                            <tr className="bg-surface-elevated border-b border-border text-left">
                                {(tab === 'to_align'
                                    ? ['PO #', 'PO Date', 'Vendor', 'Site', 'Dept', 'PO Amount', 'Pending', 'Status', '']
                                    : tab === 'aligned'
                                    ? ['PO #', 'Vendor', 'Tranche', 'Req. Amount', 'GST Hold', 'Term', 'Aligned by', 'Status', '']
                                    : ['PO #', 'Vendor', 'Paid', 'Payment Date', 'UTR', 'Proof', 'Status']
                                ).map((h, i) => <th key={i} className="px-4 py-3 text-xs font-bold text-text-secondary uppercase tracking-wide">{h}</th>)}
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {loading ? (
                                [...Array(5)].map((_, i) => <tr key={i}><td colSpan={9} className="px-4 py-4"><div className="h-8 bg-muted rounded animate-pulse" /></td></tr>)
                            ) : tab === 'to_align' ? (
                                visiblePos.length === 0 ? <EmptyRow msg={listError ?? (criticalOnly ? 'No critical POs right now.' : 'No POs pending alignment.')} /> : visiblePos.map(po => (
                                    <tr key={po.id}
                                        onClick={() => setPoParam(po.id)}
                                        className="hover:bg-surface-elevated transition-colors cursor-pointer"
                                        style={criticalRowStyle(isCritical(po.id, po as any))}>
                                        <td className="px-4 py-3 font-bold text-text-primary text-sm">{po.po_number}</td>
                                        <td className="px-4 py-3 text-sm text-text-secondary whitespace-nowrap">{fmtDate(po.po_date)}</td>
                                        <td className="px-4 py-3 text-sm text-text-primary">{po.vendor_name || '—'}</td>
                                        <td className="px-4 py-3 text-sm text-text-secondary">{po.project_name || '—'}</td>
                                        <td className="px-4 py-3 text-sm text-text-secondary">{po.department || '—'}</td>
                                        <td className="px-4 py-3 text-sm text-text-primary">{inr(po.po_amount)}</td>
                                        <td className="px-4 py-3 text-sm font-bold text-amber-600">{inr(po.pending_amount)}</td>
                                        <td className="px-4 py-3">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <StatusBadge status="to_align" />
                                                {isCritical(po.id, po as any) && <CriticalBadge state={workflow[po.id]} />}
                                            </div>
                                        </td>
                                        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                                            <div className="flex items-center justify-end gap-2">
                                                {canFlag && (
                                                    <CriticalToggle
                                                        active={isCritical(po.id, po as any)} busy={!!flagBusy[po.id]} state={workflow[po.id]}
                                                        onToggle={() => toggleCritical(po.id, !isCritical(po.id, po as any))}
                                                    />
                                                )}
                                                {caps.canAlign && <button onClick={() => setAlignPo(po)} className="px-3 py-1.5 bg-primary text-white rounded-lg text-xs font-bold hover:bg-primary/90">Align ▸</button>}
                                            </div>
                                        </td>
                                    </tr>
                                ))
                            ) : tab === 'aligned' ? (
                                payments.length === 0 ? <EmptyRow msg={listError ?? 'Nothing awaiting payment.'} /> : payments.map(p => (
                                    <tr key={p.id} onClick={() => setPoParam(p.po_id)} title="Open this PO" className="group hover:bg-surface-elevated transition-colors cursor-pointer" style={criticalRowStyle(isCritical(p.po_id))}>
                                        <td className="px-4 py-3 text-sm whitespace-nowrap"><span className="font-bold text-text-primary group-hover:text-primary group-hover:underline">{p.po_number}</span> {(p as { po?: { zoho_po_id?: string | null } }).po?.zoho_po_id && <a href={`/api/accounts/po/${p.po_id}/pdf?org_id=${orgId ?? ''}`} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="ml-1 inline-flex align-middle text-text-tertiary hover:text-primary" title="Open the PO PDF from Zoho"><Download className="w-3.5 h-3.5" /></a>}<PoApprovalLine status={(p as { po?: { status?: string | null } }).po?.status} /></td>
                                        <td className="px-4 py-3 text-sm text-text-primary">{p.vendor_name || '—'}</td>
                                        <td className="px-4 py-3 text-sm text-text-secondary">#{p.tranche_no}</td>
                                        <td className="px-4 py-3 text-sm font-bold text-text-primary">{inr(p.requested_amount)}</td>
                                        <td className="px-4 py-3 text-sm text-text-secondary">{inr(p.gst_hold)}</td>
                                        <td className="px-4 py-3 text-sm text-text-secondary">{p.payment_term || '—'}</td>
                                        <td className="px-4 py-3 text-sm text-text-secondary">{p.aligner?.full_name || '—'}</td>
                                        <td className="px-4 py-3">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <StatusBadge status={p.status} />
                                                <InvoiceAtAlignBadge p={p} />
                                                {isCritical(p.po_id) && <CriticalBadge state={workflow[p.po_id]} />}
                                            </div>
                                        </td>
                                        <td className="px-4 py-3 text-right">
                                            {caps.canComplete && <button onClick={e => { e.stopPropagation(); setPayPayment(p); }} className="px-3 py-1.5 bg-primary text-white rounded-lg text-xs font-bold hover:bg-primary/90 whitespace-nowrap">Mark paid ▸</button>}
                                        </td>
                                    </tr>
                                ))
                            ) : (
                                payments.length === 0 ? <EmptyRow msg={listError ?? 'No completed payments yet.'} /> : payments.map(p => (
                                    <tr key={p.id} onClick={() => setPoParam(p.po_id)} title="Open this PO" className="group hover:bg-surface-elevated transition-colors cursor-pointer">
                                        <td className="px-4 py-3 text-sm whitespace-nowrap"><span className="font-bold text-text-primary group-hover:text-primary group-hover:underline">{p.po_number}</span> {(p as { po?: { zoho_po_id?: string | null } }).po?.zoho_po_id && <a href={`/api/accounts/po/${p.po_id}/pdf?org_id=${orgId ?? ''}`} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="ml-1 inline-flex align-middle text-text-tertiary hover:text-primary" title="Open the PO PDF from Zoho"><Download className="w-3.5 h-3.5" /></a>}<PoApprovalLine status={(p as { po?: { status?: string | null } }).po?.status} /></td>
                                        <td className="px-4 py-3 text-sm text-text-primary">{p.vendor_name || '—'}</td>
                                        <td className="px-4 py-3 text-sm font-bold text-text-primary">{inr(p.paid_amount)}</td>
                                        <td className="px-4 py-3 text-sm text-text-secondary whitespace-nowrap">{fmtDate(p.payment_date)}</td>
                                        <td className="px-4 py-3 text-xs font-mono text-text-secondary">{p.utr_no || '—'}</td>
                                        <td className="px-4 py-3">
                                            {p.payment_proof_url
                                                ? <a href={maskStorageUrl(p.payment_proof_url)} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} className="text-primary inline-flex items-center gap-1 text-xs font-bold"><FileText className="w-3.5 h-3.5" /> View</a>
                                                : <span className="text-xs text-text-tertiary">—</span>}
                                        </td>
                                        <td className="px-4 py-3"><div className="flex items-center gap-1.5 flex-wrap"><StatusBadge status={p.status} /><InvoiceAtAlignBadge p={p} /></div></td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>

                {/* A 5k-row queue needs real paging: without it a critical PO deep in the
                    backlog is reachable only through the Critical-only filter. */}
                {!loading && total > PAGE_SIZE && (
                    <div className="flex items-center justify-between gap-3 px-4 py-3 border-t border-border bg-surface-elevated">
                        <span className="text-xs text-text-tertiary tabular-nums">
                            Page {page} of {Math.max(1, Math.ceil(total / PAGE_SIZE))}
                        </span>
                        <div className="flex items-center gap-2">
                            <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1}
                                className="flex items-center gap-1 px-3 py-1.5 border border-border rounded-lg text-xs font-bold text-text-secondary hover:bg-surface disabled:opacity-40 disabled:cursor-not-allowed">
                                <ChevronLeft className="w-3.5 h-3.5" /> Prev
                            </button>
                            <button onClick={() => setPage(p => p + 1)} disabled={page >= Math.ceil(total / PAGE_SIZE)}
                                className="flex items-center gap-1 px-3 py-1.5 border border-border rounded-lg text-xs font-bold text-text-secondary hover:bg-surface disabled:opacity-40 disabled:cursor-not-allowed">
                                Next <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    </div>
                )}
            </div>
            )}

            {/* PO workspace as a drawer (shared with Invoice Control). */}
            {openPoId && orgId && <PoDrawer orgId={orgId} poId={openPoId} onClose={() => setPoParam(null)} />}

            {alignPo && <AlignPaymentModal po={alignPo} orgId={orgId ?? undefined} onClose={() => setAlignPo(null)} onDone={() => { setAlignPo(null); fetchData(); }} />}
            {payPayment && <MarkPaidModal payment={payPayment} orgId={orgId ?? undefined} onClose={() => setPayPayment(null)} onDone={() => { setPayPayment(null); fetchData(); }} />}
            {showAdd && <AddPoModal onClose={() => setShowAdd(false)} onDone={() => { setShowAdd(false); fetchData(); }} />}
            {showZoho && <ZohoConfigModal orgId={orgId} onClose={() => setShowZoho(false)} onSynced={fetchData} />}
            <PaymentTrackerSettingsModal isOpen={showSettings} onClose={() => setShowSettings(false)} orgId={orgId} />
            <PaymentSheetBuilderModal isOpen={showCreateSheet} onClose={() => setShowCreateSheet(false)} orgId={orgId} onCreated={() => { setTab('batches'); fetchData(); }} />
        </div>
    );
}

// Colour-coded status pill — To Align orange, Aligned yellow, Completed green.
// Tinted background with a solid dot so the state reads at a glance without relying
// on colour alone. Palette lives in frontend/lib/accounts/roles.ts.
function StatusBadge({ status }: { status?: string | null }) {
    const meta = payStatusMeta(status);
    const { color, backgroundColor } = statusPillStyle(meta);
    return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold whitespace-nowrap"
            style={{ color, backgroundColor }}>
            <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: meta.color }} />
            {meta.label}
        </span>
    );
}

// Criticality is a separate axis from status: red, triangle icon, never a dot — so it
// can never be confused with the orange/yellow/green status pill sitting next to it.
function CriticalBadge({ state }: { state?: PoWorkflowState }) {
    return (
        <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-bold whitespace-nowrap"
            style={statusPillStyle(CRITICAL_META)}
            title={state?.critical_reason ? `Critical — ${state.critical_reason}` : 'Marked critical — needs alignment ASAP'}>
            <AlertTriangle className="w-3 h-3" /> {CRITICAL_META.label}
        </span>
    );
}

function CriticalToggle({ active, busy, state, onToggle }: { active: boolean; busy: boolean; state?: PoWorkflowState; onToggle: () => void }) {
    return (
        <button onClick={onToggle} disabled={busy} aria-pressed={active}
            title={active
                ? `Critical${state?.critical_reason ? ` — ${state.critical_reason}` : ''} · click to clear`
                : 'Mark critical — needs alignment ASAP'}
            className={`p-1.5 rounded-lg border transition-colors disabled:opacity-40 ${
                active ? '' : 'border-border text-text-tertiary hover:text-text-primary hover:bg-surface-elevated'}`}
            style={active ? statusPillStyle(CRITICAL_META) : undefined}>
            <AlertTriangle className="w-3.5 h-3.5" />
        </button>
    );
}

// Inset left bar — a shape cue for critical rows that survives the hover background.
function criticalRowStyle(critical: boolean): React.CSSProperties | undefined {
    return critical ? { boxShadow: `inset 3px 0 0 0 ${CRITICAL_META.color}` } : undefined;
}

function EmptyRow({ msg }: { msg: string }) {
    return <tr><td colSpan={9} className="px-4 py-16 text-center text-text-secondary">
        <IndianRupee className="w-10 h-10 mx-auto mb-3 text-text-tertiary" />
        <p className="font-medium">{msg}</p>
    </td></tr>;
}
