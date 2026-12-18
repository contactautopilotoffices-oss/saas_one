'use client';
import { SkeletonList, SkeletonTiles } from '@/frontend/components/ui/Skeleton';
import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CheckCircle2, FilePlus2, Inbox, Plus, RefreshCw, Search, X } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import PettyCashStyles from './PettyCashStyles';
import { inr, PC_PAYMENT_MODES, PC_STATUS_META } from '@/frontend/lib/pettyCash/roles';
import NewRequestModal from './NewRequestModal';
import PersonIdentity, { PETTY_CASH_IDENTITY_ENDPOINT } from '@/frontend/components/shared/PersonIdentity';
import WorkflowRequestDetail from './WorkflowRequestDetail';
import PropertyRoutingSettings from './PropertyRoutingSettings';
import ExpenseHistory from './ExpenseHistory';
import { createClient } from '@/frontend/utils/supabase/client';
import ConsolidatedOverview from './ConsolidatedOverview';
import VisionUsageAudit from './VisionUsageAudit';
import { clearPettyCashCache, departmentNames, isDirectApproval, pcCached, pcFetch, pcJson, pcLoad, pettyCashDate, pettyCashToday, type Context, type PettyCashRequest } from './workflowTypes';
type RequestsPage = { requests: PettyCashRequest[]; pagination: { total_pages: number } };
const DONE: Record<string, string> = { allocate: 'allocated', approve: 'approved', pay: 'marked paid', send_back: 'sent back', reject: 'rejected' };
// Tabs whose queue can hold more than one status; the others are fixed to a single stage.
const STATUS_FILTER_TABS = ['mine', 'all', 'assigned', 'reconciliation'];

export default function PettyCashDashboard({ orgId: propOrgId }: { orgId?: string | null } = {}) {
    const params = useParams<{ orgId?: string }>();
    const { membership } = useAuth();
    const orgId = propOrgId || params?.orgId || membership?.org_id || '';
    const router=useRouter();const pathname=usePathname();const searchParams=useSearchParams();const linkedRequest=searchParams.get('request_id');
    const invalidLink=linkedRequest!==null&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(linkedRequest);
    const [storedContext, setContext] = useState<Context>();const context=storedContext?.organization_id===orgId?storedContext:undefined; const [requests, setRequests] = useState<PettyCashRequest[]>([]); const [selectedTab, setTab] = useState<string|null>(null);const tab=selectedTab || (context?.caps.isAdmin?'overview':'mine');
    const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [showNew, setShowNew] = useState(false);
    const [detailTarget, setDetailTarget] = useState<{ organizationId: string; id: string; action?: string }>();
    const detailId = detailTarget?.organizationId === orgId ? detailTarget.id : '';
    const detailAction = detailTarget?.organizationId === orgId ? detailTarget.action : undefined;
    const setDetailId = (id: string, action?: string) => setDetailTarget({ organizationId: orgId, id, action });
    useEffect(()=>setDetailTarget(linkedRequest&&!invalidLink?{organizationId:orgId,id:linkedRequest}:undefined),[orgId,linkedRequest,invalidLink]);
    const closeDetail=()=>{setDetailTarget(undefined);if(linkedRequest!==null){const remaining=new URLSearchParams(searchParams.toString());remaining.delete('request_id');router.replace(`${pathname}${remaining.size?`?${remaining}`:''}`,{scroll:false});}};
    const [selected, setSelected] = useState<string[]>([]); const [amounts, setAmounts] = useState<Record<string, string>>({}); const [message, setMessage] = useState(''); const [page, setPage] = useState(1); const [pages, setPages] = useState(1); const [revision, setRevision] = useState(0);
    const [searchQuery, setSearchQuery] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [monthFilter, setMonthFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState('all');
    const [departmentFilter, setDepartmentFilter] = useState('all');
    const monthOptions = useMemo(() => {
        const out: { value: string; label: string }[] = [];
        const d = new Date();
        for (let i = 0; i < 12; i++) {
            const cur = new Date(d.getFullYear(), d.getMonth() - i, 1);
            const val = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}`;
            const label = cur.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
            out.push({ value: val, label });
        }
        return out;
    }, []);
    useEffect(() => {
        const t = setTimeout(() => { setDebouncedSearch(searchQuery.trim()); }, 250);
        return () => clearTimeout(t);
    }, [searchQuery]);
    // Typed once in the bulk bar; used by both the bulk button and the per-row buttons.
    const [bulkRemark, setBulkRemark] = useState(''); const [payMode, setPayMode] = useState('Cash'); const [payDate, setPayDate] = useState(pettyCashToday()); const [refs, setRefs] = useState<Record<string, string>>({});
    const [loading,setLoading]=useState(true);const [contextLoading,setContextLoading]=useState(true);const [contextError,setContextError]=useState('');const [requestError,setRequestError]=useState('');const [requestsOrg,setRequestsOrg]=useState('');
    const contextSequence=useRef(0);const requestSequence=useRef(0);const lastMutationAt=useRef(0);
    const loadContext=useCallback(async(signal?:AbortSignal, silent = false)=>{const sequence=++contextSequence.current;if(!silent)setContextLoading(true);setContextError('');try{const data=await pcFetch<Context>(`/api/petty-cash/context?org_id=${orgId}`,{signal});if(!signal?.aborted&&sequence===contextSequence.current)setContext(data);}catch(reason){if(!signal?.aborted&&sequence===contextSequence.current&&!silent){setContext(undefined);setContextError(reason instanceof Error?reason.message:'Could not load wallet and permissions');}}finally{if(!signal?.aborted&&sequence===contextSequence.current&&!silent)setContextLoading(false);}},[orgId]);
    // Visited tabs keep their rows (pcCached) until a petty cash change, Refresh or an org change empties the cache.
    const requestsUrl=useCallback((forTab:string,forPage:number)=>`/api/petty-cash?org_id=${orgId}&tab=${forTab}&page=${forPage}${debouncedSearch?`&search=${encodeURIComponent(debouncedSearch)}`:''}${monthFilter!=='all'?`&month=${encodeURIComponent(monthFilter)}`:''}${statusFilter!=='all'&&STATUS_FILTER_TABS.includes(forTab)?`&status=${encodeURIComponent(statusFilter)}`:''}${departmentFilter!=='all'?`&department=${encodeURIComponent(departmentFilter)}`:''}`,[orgId,debouncedSearch,monthFilter,statusFilter,departmentFilter]);
    const loadRequests=useCallback(async(signal?:AbortSignal, silent = false)=>{const sequence=++requestSequence.current;setRequestError('');if(!context || ['routing','overview','expenses','vision_usage'].includes(tab)){setLoading(false);return;}if(!silent)setLoading(true);const url=requestsUrl(tab,page);const cached=pcCached<RequestsPage>(url);if(cached){setRequests(cached.requests);setRequestsOrg(orgId);setPages(Math.max(1,cached.pagination.total_pages));setLoading(false);return;}try{const data=await pcLoad<RequestsPage>(url,{signal});if(!signal?.aborted&&sequence===requestSequence.current){setRequests(data.requests);setRequestsOrg(orgId);setPages(Math.max(1,data.pagination.total_pages));}}catch(reason){if(!signal?.aborted&&sequence===requestSequence.current&&!silent){setRequests([]);setRequestsOrg('');setRequestError(reason instanceof Error?reason.message:'Could not load requests');}}finally{if(!signal?.aborted&&sequence===requestSequence.current&&!silent)setLoading(false);}},[orgId,tab,page,requestsUrl,Boolean(context)]);
    useEffect(()=>{const controller=new AbortController();clearPettyCashCache();setContext(undefined);setError('');setRequests([]);setRequestsOrg('');setSelected([]);setTab(null);setPage(1);void loadContext(controller.signal);return()=>{controller.abort();contextSequence.current++;};},[loadContext]);
    useEffect(()=>{const controller=new AbortController();void loadRequests(controller.signal);return()=>{controller.abort();requestSequence.current++;};},[loadRequests]);
    const refresh=useCallback(async(silent = false)=>{clearPettyCashCache();setError('');if(silent)lastMutationAt.current=Date.now();await Promise.all([loadContext(undefined,silent),loadRequests(undefined,silent)]);if(!silent)setRevision(n=>n+1);},[loadContext,loadRequests]);
    const visibleError=invalidLink?'Invalid petty cash request link. Open a request from the table or use a valid notification link.':error||contextError||requestError;
    const refreshRef = useRef(refresh);
    useEffect(() => { refreshRef.current = refresh; }, [refresh]);
    useEffect(() => {
        const client = createClient();let timer:ReturnType<typeof setTimeout>|undefined;
        const channel = client.channel(`pc_${orgId}`).on('postgres_changes', { event: '*', schema: 'public', table: 'petty_cash_requests', filter: `organization_id=eq.${orgId}` }, () => {
            if (Date.now() - lastMutationAt.current < 1500) return;
            clearTimeout(timer);timer=setTimeout(()=>{void refreshRef.current(true);},350);
        }).subscribe();
        return () => {clearTimeout(timer);void client.removeChannel(channel);};
    }, [orgId]);
    const tabs = [...(context?.caps.isAdmin ? [{key:'overview',label:'Overview'}] : []),{ key: 'mine', label: 'My Wallet & Requests' }, { key: 'expenses', label: 'My Expenses' },
        ...(context?.caps.canAllocate ? [{ key: 'allocations', label: context.caps.allocatesAndApproves ? 'To Allocate & Approve' : 'To Allocate' }] : []),
        ...(context?.caps.canApprove ? [{ key: 'approvals', label: 'To Approve' }] : []),
        ...(context?.caps.canAllocate || context?.caps.canApprove ? [{ key: 'assigned', label: 'Assigned Requests & Spends' }] : []),
        ...(context?.caps.canDisburse ? [{ key: 'disbursements', label: 'To Pay' }, { key: 'reconciliation', label: 'Reconciliation' }] : []),
        ...(context?.caps.isAdmin ? [{ key: 'all', label: 'All Requests' }, { key: 'vision_usage', label: 'Vision AI Usage' }] : []),
        ...(context?.caps.canManageRouting ? [{ key: 'routing', label: 'Department & Property Routing' }] : []),
    ];
    const isBulk = tab === 'allocations' || tab === 'approvals' || tab === 'disbursements';
    const bulkAction = tab === 'allocations' ? 'allocate' : tab === 'approvals' ? 'approve' : 'pay';
    const me = context?.user_id;
    // Mirrors the database rules so a row only offers what will succeed; the database still decides.
    const rowCan = (r: PettyCashRequest) => ({
        allocate: r.workflow_version === 2 && (r.status === 'submitted' || (r.status === 'sent_back' && r.sent_back_stage === 'approval')) && r.assigned_allocator_id === me && r.requester_id !== me,
        approve: r.workflow_version === 2 && r.status === 'pending_approval' && r.assigned_approver_id === me && r.requester_id !== me,
        pay: tab === 'disbursements' && !!context?.caps.canDisburse && r.status === 'approved' && r.requester_id !== me && r.allocated_by !== me && r.approver_id !== me,
    });
    const allocationOf = (r: PettyCashRequest) => amounts[r.id] || String(r.amount_requested);
    const payableOf = (r: PettyCashRequest) => Number(r.approved_amount ?? r.amount_requested);
    const missingRefs = (rows: PettyCashRequest[]) => payMode === 'Cash' ? [] : rows.filter(r => !(refs[r.id] || '').trim()).map(r => r.request_no);
    const visibleRequests = searchQuery.trim()
        ? requests.filter(r => {
            const q = searchQuery.trim().toLowerCase();
            return (
                (r.request_no || '').toLowerCase().includes(q) ||
                (r.purpose || '').toLowerCase().includes(q) ||
                (r.requester?.full_name || '').toLowerCase().includes(q) ||
                (r.requester?.email || '').toLowerCase().includes(q) ||
                (r.assigned_allocator?.full_name || '').toLowerCase().includes(q) ||
                (r.assigned_approver?.full_name || '').toLowerCase().includes(q) ||
                (r.recipient_name || '').toLowerCase().includes(q) ||
                (r.property?.name || '').toLowerCase().includes(q) ||
                (r.property?.code || '').toLowerCase().includes(q) ||
                (r.department || '').toLowerCase().includes(q)
            );
        })
        : requests;

    const actOnRow = async (r: PettyCashRequest, action: string, extra: Record<string, unknown> = {}) => {
        setBusy(true); setError(''); setMessage('');
        try {
            await pcFetch(`/api/petty-cash/${r.id}`, pcJson({ organization_id: orgId, action, expected_version: r.version, ...extra }, 'PATCH'));
            setMessage(`${r.request_no} ${action === 'allocate' && isDirectApproval(r) ? 'allocated and approved' : DONE[action] || 'updated'}.`); setSelected(prev => prev.filter(id => id !== r.id)); await refresh(true);
        } catch (e) { setError(`${r.request_no}: ${e instanceof Error ? e.message : 'Action failed'}`); } finally { setBusy(false); }
    };
    const selectedDirect = bulkAction === 'allocate' && !!selected.length && requests.filter(r => selected.includes(r.id)).every(isDirectApproval);
    const askReason = (r: PettyCashRequest, action: 'send_back' | 'reject') => {
        const reason = window.prompt(`${action === 'reject' ? 'Reason for rejecting' : 'Reason for sending back'} ${r.request_no} (required)`);
        if (reason?.trim()) void actOnRow(r, action, { remark: reason.trim() });
    };
    const summary = [{ key: 'received', label: 'Received', note: 'All paid requests' }, { key: 'spent', label: 'Spent', note: 'Expenses recorded' }, { key: 'returned', label: 'Returned', note: 'Cash returned to Accounts' }, { key: 'balance', label: 'Available balance', note: 'Cash still with you' }] as const;
    const isMine = tab === 'mine';
    const columns = ['Request & Purpose', isMine ? 'Property' : 'Requester & Property', 'Stage / Status', 'Requested', 'Allocated', tab === 'allocations' ? 'Requester Wallet' : tab === 'disbursements' ? 'Ref / UTR' : 'Available Balance', ...(tab === 'allocations' ? [] : ['Action Required By']), 'Actions'];
    // Display only: the same sum the bulk button's confirm shows.
    const selectedTotal = requests.filter(r => selected.includes(r.id)).reduce((sum, r) => sum + Number(bulkAction === 'allocate' ? allocationOf(r) : bulkAction === 'approve' ? r.allocated_amount || r.amount_requested : payableOf(r)), 0);
    return <div className="petty-cash-workflow space-y-6">
        <PettyCashStyles />
        {detailId && context ? (
            <WorkflowRequestDetail
                key={`${orgId}:${detailId}`}
                context={context}
                id={detailId}
                initialAction={detailAction}
                onClose={closeDetail}
                onChanged={() => { void refresh(true); }}
            />
        ) : (
            <>
                <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                        <h1>Petty Cash</h1>
                        <p className="mt-1 text-sm text-text-secondary">Manage requests, approvals, payments, and real-time ledger settlement.</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className="pc-hbtn" aria-label="Refresh" title="Refresh" disabled={loading || contextLoading || busy} onClick={() => { void refresh(); }}><RefreshCw size={16} className={loading || contextLoading ? 'animate-spin' : ''} /><span aria-hidden="true">Refresh</span></button>
                        <button type="button" className="pc-hbtn" disabled={!context?.properties.length} onClick={() => setShowNew(true)}><FilePlus2 size={16} />Prepare draft</button>
                        <button type="button" className="pc-hbtn pc-hbtn-primary" disabled={!context?.wallet.can_request || !context.properties.length} onClick={() => setShowNew(true)}><Plus size={16} />Request Petty Cash</button>
                    </div>
                </div>
        {visibleError && <p role="alert" className="pc-alert">{visibleError}</p>}{!context && !visibleError && <div className="space-y-6"><SkeletonTiles /><div className="pc-panel overflow-hidden"><SkeletonList rows={6} columns={7} label="Loading petty cash…" /></div></div>}
        {!contextError && (context || requestsOrg===orgId) && <>
            {context?.counts_error && tab!=='overview' && <p role="status" className="pc-notice">{context.counts_error}</p>}
            <nav aria-label="Petty cash views" className="pc-tabs">
                {tabs.map(t => (
                    <button
                        key={t.key}
                        type="button"
                        aria-label={t.label}
                        aria-description={context?.counts?.[t.key as keyof NonNullable<Context['counts']>] === undefined ? undefined : `${context.counts[t.key as keyof NonNullable<Context['counts']>]} items awaiting action, approval or review`}
                        title={context?.counts?.[t.key as keyof NonNullable<Context['counts']>] === undefined ? t.label : `${t.label}: ${context.counts[t.key as keyof NonNullable<Context['counts']>]} pending items`}
                        aria-pressed={t.key === tab}
                        disabled={busy}
                        onClick={() => { if (t.key === tab) return; const cached = pcCached<RequestsPage>(requestsUrl(t.key, 1)); setTab(t.key); setRequests(cached?.requests ?? []); if (cached) setPages(Math.max(1, cached.pagination.total_pages)); setLoading(!cached); setSelected([]); setPage(1); setMessage(''); setBulkRemark(''); setRefs({}); }}
                        className="pc-tab"
                    >
                        {t.label}
                        {(context?.counts?.[t.key as keyof NonNullable<Context['counts']>] || 0) > 0 && (
                            <span data-pending-count className="pc-count">
                                {context?.counts?.[t.key as keyof NonNullable<Context['counts']>]}
                            </span>
                        )}
                    </button>
                ))}
            </nav>
            {context && tab === 'mine' && <>
                <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
                    {summary.map(({ key, label, note }) => (
                        <div className={`pc-panel pc-tile${key === 'balance' ? ' pc-tile-hero' : ''}`} key={key}>
                            <p className="pc-tile-l">{label}</p>
                            <p className="pc-tile-v">{inr(context.wallet[key])}</p>
                            <p className="pc-tile-s">{note}</p>
                        </div>
                    ))}
                </div>
                {context.wallet.blocker && <p role="status" className="pc-notice"><span aria-hidden="true" className="font-bold">!</span><span><b>Next request unavailable:</b> {context.wallet.blocker}</span></p>}
                {!context.properties.length && <p className="pc-notice"><span aria-hidden="true" className="font-bold">!</span>An active property assignment is needed to request cash.</p>}
            </>}
            {tab === 'routing' && context ? <PropertyRoutingSettings context={context} revision={revision} onSaved={() => { clearPettyCashCache(); void loadContext(); }} /> : tab === 'expenses' ? <ExpenseHistory key={revision} org={orgId} onOpen={setDetailId} /> : tab === 'overview' ? <ConsolidatedOverview key={revision} countsIssue={context?.counts_error||undefined} org={orgId} onOpen={setDetailId} context={context} /> : tab === 'vision_usage' ? <VisionUsageAudit key={revision} org={orgId} onOpenRequest={setDetailId} /> : <>
                {message && <p role="status" className="pc-success"><CheckCircle2 size={18} />{message}</p>}
                <section className="pc-panel overflow-hidden" aria-busy={loading}>
                    <div className="pc-list-head">
                        <h2>{tab === 'mine' ? 'My requests' : tabs.find(t => t.key === tab)?.label || 'Requests'}<span className="font-normal text-text-secondary"> · {visibleRequests.length}{(searchQuery || monthFilter !== 'all' || departmentFilter !== 'all' || (statusFilter !== 'all' && STATUS_FILTER_TABS.includes(tab))) ? ' matching filter' : ''}</span></h2>
                        <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
                            <div className="relative flex-1 min-w-[220px] sm:min-w-[320px] max-w-[400px]">
                                <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                                <input
                                    type="search"
                                    value={searchQuery}
                                    onChange={e => { setSearchQuery(e.target.value); setPage(1); }}
                                    placeholder="Search request #, requester, property, or purpose..."
                                    aria-label="Search petty cash requests"
                                    className="pc-input !mt-0 !min-h-9 !py-1.5 !pl-9 !pr-8 !text-sm"
                                />
                                {searchQuery && (
                                    <button
                                        type="button"
                                        aria-label="Clear search"
                                        onClick={() => { setSearchQuery(''); setPage(1); }}
                                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                                    >
                                        <X size={14} />
                                    </button>
                                )}
                            </div>
                            <select
                                aria-label="Filter by department"
                                value={departmentFilter}
                                onChange={e => { setDepartmentFilter(e.target.value); setSelected([]); setPage(1); }}
                                className="pc-input !mt-0 !min-h-9 !py-1.5 !w-auto min-w-[170px] !text-sm cursor-pointer"
                            >
                                <option value="all">All Departments</option>
                                {departmentNames(context?.departments, departmentFilter === 'all' ? null : departmentFilter).map(name => (
                                    <option key={name} value={name}>{name}</option>
                                ))}
                            </select>
                            <select
                                aria-label="Filter by month"
                                value={monthFilter}
                                onChange={e => { setMonthFilter(e.target.value); setPage(1); }}
                                className="pc-input !mt-0 !min-h-9 !py-1.5 !w-auto min-w-[170px] !text-sm cursor-pointer"
                            >
                                <option value="all">All Months</option>
                                {monthOptions.map(m => (
                                    <option key={m.value} value={m.value}>{m.label}</option>
                                ))}
                            </select>
                            {STATUS_FILTER_TABS.includes(tab) && (
                                <select
                                    aria-label="Filter by status"
                                    value={statusFilter}
                                    onChange={e => { setStatusFilter(e.target.value); setPage(1); }}
                                    className="pc-input !mt-0 !min-h-9 !py-1.5 !w-auto min-w-[170px] !text-sm cursor-pointer"
                                >
                                    <option value="all">All Statuses</option>
                                    {(tab === 'reconciliation' ? ['paid', 'settlement_submitted'] : Object.keys(PC_STATUS_META)).map(s => (
                                        <option key={s} value={s}>{PC_STATUS_META[s]?.label || s}</option>
                                    ))}
                                </select>
                            )}
                            {(monthFilter !== 'all' || departmentFilter !== 'all' || (statusFilter !== 'all' && STATUS_FILTER_TABS.includes(tab))) && (
                                <button
                                    type="button"
                                    onClick={() => { setMonthFilter('all'); setDepartmentFilter('all'); setStatusFilter('all'); setPage(1); }}
                                    className="pc-tlink pc-bad"
                                >
                                    Clear
                                </button>
                            )}
                        </div>
                    </div>
                    {isBulk && <div className="pc-bulk">
                        <b className="whitespace-nowrap text-[var(--primary-dark)] dark:text-white">{selected.length} selected · {inr(selectedTotal)}</b>
                        <input className="pc-input flex-1 min-w-56 max-w-sm" aria-label="Remarks (optional, saved on each request you process)" title={tab === 'disbursements' ? 'e.g. Paid from site cash box' : 'e.g. Within monthly norm'} value={bulkRemark} maxLength={500} disabled={busy} onChange={e => setBulkRemark(e.target.value)} placeholder="Remarks (optional, saved on each request you process)" />
                        {tab === 'disbursements' && <>
                            <select className="pc-input min-w-36" aria-label="Payment mode" value={payMode} disabled={busy} onChange={e => setPayMode(e.target.value)}>{PC_PAYMENT_MODES.map(m => <option key={m} value={m}>{m}</option>)}</select>
                            <input className="pc-input" aria-label="Payment date" type="date" value={payDate} max={pettyCashToday()} disabled={busy} onChange={e => setPayDate(e.target.value)} />
                        </>}
                        <button type="button" disabled={busy || loading || !selected.length} className="pc-button ml-auto" onClick={async () => {
                            const rows = requests.filter(r => selected.includes(r.id));
                            if (bulkAction === 'pay') { const missing = missingRefs(rows); if (missing.length) { setError(`Enter the ${payMode} reference for ${missing.join(', ')}`); return; } }
                            const total = rows.reduce((sum, r) => sum + Number(bulkAction === 'allocate' ? allocationOf(r) : bulkAction === 'approve' ? r.allocated_amount || r.amount_requested : payableOf(r)), 0);
                            const directCount = bulkAction === 'allocate' ? rows.filter(isDirectApproval).length : 0;
                            const verb = bulkAction === 'allocate' ? selectedDirect ? 'Allocate and approve' : 'Allocate' : bulkAction === 'approve' ? 'Approve' : `Pay (${payMode})`;
                            if (!window.confirm(`${verb} ${rows.length} requests totalling ${inr(total)}?${directCount && !selectedDirect ? ` ${directCount} of them will also be approved, because you are the approver too.` : ''}`)) return;
                            setBusy(true); setMessage(''); setError(''); try {
                                const data = await pcFetch<{ results: { id: string; ok: boolean; error?: string }[] }>('/api/petty-cash/bulk', pcJson({
                                    organization_id: orgId, action: bulkAction, remark: bulkRemark,
                                    ...(bulkAction === 'pay' ? { paid_mode: payMode, payment_date: payDate } : {}),
                                    items: rows.map(r => ({ id: r.id, expected_version: r.version, ...(bulkAction === 'allocate' ? { allocated_amount: allocationOf(r) } : {}), ...(bulkAction === 'pay' ? { payment_ref: (refs[r.id] || '').trim() } : {}) })),
                                }));
                                const numberOf = (id: string) => rows.find(r => r.id === id)?.request_no || id;
                                const failed = data.results.filter(r => !r.ok);
                                setSelected(failed.map(r => r.id));
                                setMessage(`${data.results.length - failed.length} of ${data.results.length} ${selectedDirect ? 'allocated and approved' : DONE[bulkAction]}.${failed.length ? ` Not done: ${failed.map(r => `${numberOf(r.id)} (${r.error})`).join('; ')}` : ''}`);
                                await refresh(true);
                            } catch (e) { setError(e instanceof Error ? e.message : 'Bulk action failed'); } finally { setBusy(false); }
                        }}>{bulkAction === 'allocate' ? selectedDirect ? 'Allocate & Approve' : 'Allocate' : bulkAction === 'approve' ? 'Approve' : 'Pay'} selected ({selected.length})</button>
                    </div>}
                    <div className="pc-table-wrap !rounded-none !border-0 !shadow-none">
                    <table className={`pc-list-table w-full min-w-[960px]${isBulk ? ' pc-list-tight' : ''}`}>
                        <thead>
                            <tr>
                                {isBulk && <th className="w-10"><input type="checkbox" aria-label="Select all visible requests" disabled={loading || busy} checked={!!visibleRequests.length && visibleRequests.every(r => selected.includes(r.id))} onChange={e => setSelected(e.target.checked ? visibleRequests.map(r => r.id) : [])} /></th>}
                                {columns.map(h => (
                                    <th className={`${['Requested', 'Allocated', 'Requester Wallet', 'Available Balance', 'Actions'].includes(h) ? '!text-right' : ''}${h === 'Actions' ? ' sticky right-0 z-10 shadow-[-10px_0_12px_-12px_rgba(15,23,42,0.35)]' : ''}`} key={h}>{h}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {!loading && visibleRequests.map(r => {
                                const isPaidStage = ['paid', 'settlement_submitted', 'settled'].includes(r.status);
                                const advancePaid = Number(r.paid_amount ?? r.allocated_amount ?? 0);
                                const spentAmt = Number(r.actual_spent ?? 0);
                                const returnedAmt = Number(r.amount_returned ?? 0);
                                const availAmt = isPaidStage ? Math.max(0, advancePaid - spentAmt - returnedAmt) : 0;
                                const percentSpent = advancePaid > 0 ? Math.min(100, Math.round((spentAmt / advancePaid) * 100)) : 0;
                                const can = rowCan(r);
                                const stepHint = r.status === 'submitted' ? isDirectApproval(r) ? 'Step 1/4: Allocate & approve' : 'Step 1/4: With Allocator' : r.status === 'pending_approval' ? 'Step 2/4: With Approver' : r.status === 'approved' ? 'Step 3/4: Ready for Payment' : r.status === 'paid' ? 'Step 4/4: Cash Active' : r.status === 'settlement_submitted' ? 'Reviewing Bills' : '';
                                const actor = r.status === 'submitted' ? { role: isDirectApproval(r) ? 'Allocator & Approver' : 'Allocator', name: r.assigned_allocator?.full_name || 'Assigned Allocator', id: r.assigned_allocator_id }
                                    : r.status === 'pending_approval' ? { role: 'Approver', name: r.assigned_approver?.full_name || 'Assigned Approver', id: r.assigned_approver_id }
                                    : r.status === 'approved' ? { role: 'Disbursement', name: 'Treasury / Finance', id: null }
                                    : r.status === 'paid' ? { role: 'Custodian', name: r.requester?.full_name || 'Requester', id: r.requester_id }
                                    : r.status === 'sent_back' && r.sent_back_stage === 'approval' ? { role: 'Allocator (Reallocate)', name: r.assigned_allocator?.full_name || 'Assigned Allocator', id: r.assigned_allocator_id, warn: true }
                                    : r.status === 'sent_back' ? { role: 'Requester (Revise)', name: r.requester?.full_name || 'Requester', id: r.requester_id, warn: true }
                                    : null;

                                return (
                                <tr key={r.id} className={selected.includes(r.id) ? '!bg-[var(--pc-soft)]' : r.status === 'sent_back' ? 'bg-[#FFFBEB] dark:bg-transparent' : undefined}>
                                    {isBulk && <td><input type="checkbox" aria-label={`Select ${r.request_no}`} disabled={loading || busy || (tab === 'disbursements' && !can.pay)} title={tab === 'disbursements' && !can.pay ? 'You allocated or approved this request, so another accountant must pay it' : undefined} checked={selected.includes(r.id)} onChange={e => setSelected(prev => e.target.checked ? [...prev, r.id] : prev.filter(id => id !== r.id))} /></td>}
                                    <td className="max-w-[220px]">
                                        <button type="button" className={`block text-left text-[13.5px] font-semibold leading-snug line-clamp-2 hover:underline ${tab === 'mine' ? 'text-[var(--pc-heading)] dark:text-white' : 'text-primary'}`} title={r.purpose ? `${r.purpose} (open request details)` : 'Open request details'} disabled={!context} onClick={() => setDetailId(r.id)}>{r.purpose || 'No description provided'}</button>
                                        <span className="pc-l2 whitespace-nowrap"><span className="pc-mono">{r.request_no}</span> · {pettyCashDate(r.created_at)}</span>
                                    </td>
                                    {tab === 'mine' ? (
                                        <td className="whitespace-nowrap">
                                            <span className="block">{r.property?.name || '—'}</span>
                                            {r.property?.code && <span className="pc-l2 pc-mono">{r.property.code}</span>}
                                        </td>
                                    ) : (
                                        <td className="whitespace-nowrap">
                                            <span className="block font-medium"><PersonIdentity endpoint={PETTY_CASH_IDENTITY_ENDPOINT} userId={r.requester_id} name={r.requester?.full_name || r.requester?.email || '—'} orgId={orgId} /></span>
                                            <span className="pc-l2">{[r.department, r.property?.name].filter(Boolean).join(' · ') || '—'}</span>
                                        </td>
                                    )}
                                    <td className="whitespace-nowrap">
                                        <span className="pc-status" data-status={r.status}>
                                            {r.request_type === 'reimbursement' ? 'Historical reimbursement' : r.workflow_version === 1 && r.status === 'submitted' ? 'Needs routing reassignment' : PC_STATUS_META[r.status]?.label || r.status}
                                        </span>
                                        {stepHint && <span className="pc-l2 mt-1"><span aria-hidden="true">● </span>{stepHint}</span>}
                                        {r.status === 'closed' && <span className="pc-l2 mt-1">✓ Settled & Closed</span>}
                                    </td>
                                    <td className="text-right font-semibold whitespace-nowrap tabular-nums">{inr(r.amount_requested)}</td>
                                    <td className="text-right whitespace-nowrap tabular-nums">
                                        {tab === 'allocations' ? (
                                            <span className="relative inline-block">
                                                <span aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-text-secondary">₹</span>
                                                <input className="pc-input !mt-0 !w-28 !min-h-9 !py-1.5 !pl-7 text-right tabular-nums" aria-label={`Allocated amount ${r.request_no}`} type="number" min="0.01" max={r.amount_requested} step="0.01" value={amounts[r.id] ?? String(r.amount_requested)} onChange={e => setAmounts(prev => ({ ...prev, [r.id]: e.target.value }))} />
                                            </span>
                                        ) : (
                                            <span className="font-semibold">{inr(r.allocated_amount || (isPaidStage ? r.paid_amount : null) || r.amount_requested)}</span>
                                        )}
                                    </td>
                                    {tab === 'disbursements' ? (
                                        <td className="whitespace-nowrap">
                                            {can.pay ? <input className="pc-input !mt-0 !w-36 !min-h-9 !py-1.5" aria-label={`Payment reference ${r.request_no}`} placeholder={payMode === 'Cash' ? 'Ref (optional)' : `${payMode} ref / UTR`} value={refs[r.id] || ''} maxLength={100} disabled={busy} onChange={e => setRefs(prev => ({ ...prev, [r.id]: e.target.value }))} /> : <span className="text-text-secondary">—</span>}
                                        </td>
                                    ) : (
                                        <td className="text-right whitespace-nowrap tabular-nums">
                                            {isPaidStage ? (<>
                                                <span className={`block font-semibold ${availAmt > 0 ? 'text-emerald-700 dark:text-emerald-400' : ''}`}>{inr(availAmt)}</span>
                                                <span className="pc-l2">Spent {inr(spentAmt)} ({percentSpent}%)</span>
                                            </>) : r.requester_wallet ? (<>
                                                <span className={`block font-semibold ${r.requester_wallet.balance > 0 ? 'text-amber-700 dark:text-amber-400' : ''}`}>{inr(r.requester_wallet.balance)}</span>
                                                <span className="pc-l2">{r.requester_wallet.received > 0 ? `Rec ${inr(r.requester_wallet.received)} · Spent ${inr(r.requester_wallet.spent)}` : 'Empty wallet'}</span>
                                            </>) : (
                                                <span className="text-text-secondary" title="Pending payment">—</span>
                                            )}
                                        </td>
                                    )}
                                    {tab !== 'allocations' && (
                                        <td className="whitespace-nowrap">
                                            {actor ? (<>
                                                <span className={`block font-medium ${actor.warn ? 'text-amber-700 dark:text-amber-400' : ''}`}>{actor.role}</span>
                                                <span className="pc-l2"><PersonIdentity endpoint={PETTY_CASH_IDENTITY_ENDPOINT} userId={actor.id} name={actor.name} orgId={orgId} /></span>
                                            </>) : (
                                                <span>{r.assigned_approver?.full_name || r.assigned_approver?.email || '—'}</span>
                                            )}
                                        </td>
                                    )}
                                    {/* Pinned so the row buttons stay visible while the wide table scrolls. */}
                                    <td className="whitespace-nowrap text-right sticky right-0 z-10 bg-white dark:bg-[#161b22] shadow-[-10px_0_12px_-12px_rgba(15,23,42,0.35)]">
                                        <div className="flex flex-col items-end gap-1">
                                        {can.allocate && <button type="button" className="pc-sm-btn" title={`${isDirectApproval(r) ? 'Allocate and approve' : 'Allocate'} ${inr(Number(allocationOf(r)))}`} disabled={busy} onClick={() => { if (window.confirm(`${isDirectApproval(r) ? 'Allocate and approve' : 'Allocate'} ${inr(Number(allocationOf(r)))} to ${r.request_no}?`)) void actOnRow(r, 'allocate', { allocated_amount: allocationOf(r), remark: bulkRemark }); }}>{isDirectApproval(r) ? 'Allocate & Approve' : r.status === 'sent_back' ? 'Reallocate' : 'Allocate'}</button>}
                                        {can.approve && <button type="button" className="pc-sm-btn" title={`Approve ${inr(r.allocated_amount || r.amount_requested)}`} disabled={busy} onClick={() => { if (window.confirm(`Approve ${inr(r.allocated_amount || r.amount_requested)} for ${r.request_no}?`)) void actOnRow(r, 'approve', { remark: bulkRemark }); }}>Approve</button>}
                                        {can.pay && <button type="button" className="pc-sm-btn" title={`Pay ${inr(payableOf(r))} by ${payMode}`} disabled={busy} onClick={() => { if (missingRefs([r]).length) { setError(`Enter the ${payMode} reference for ${r.request_no}`); return; } if (window.confirm(`Pay ${inr(payableOf(r))} to ${r.requester?.full_name || r.request_no} by ${payMode}?`)) void actOnRow(r, 'pay', { paid_mode: payMode, payment_ref: (refs[r.id] || '').trim(), payment_date: payDate, remark: bulkRemark, documents: [] }); }}>Pay</button>}
                                        <span className="flex items-center gap-1">
                                            {(can.allocate || can.approve) && <>
                                                <button type="button" className="pc-tlink pc-warn" title="Send back to the requester (reason required)" disabled={busy} onClick={() => askReason(r, 'send_back')}>Send back</button>
                                                <button type="button" className="pc-tlink pc-bad" title="Reject (reason required)" disabled={busy} onClick={() => askReason(r, 'reject')}>Reject</button>
                                            </>}
                                            {!(can.allocate || can.approve || can.pay) && <button type="button" className="pc-tlink" title="Open request details" disabled={!context} onClick={() => setDetailId(r.id)}>Track</button>}
                                        </span>
                                        </div>
                                    </td>
                                </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    </div>
                    {loading ? <SkeletonList rows={6} columns={7} label="Loading requests…" /> : !visibleRequests.length && <div className="pc-empty"><Inbox size={32} className="text-slate-400" /><h3>{searchQuery ? 'No matching requests' : 'No requests in this queue'}</h3><p>{searchQuery ? 'Try clearing or changing your search query.' : tab === 'mine' ? 'Your petty cash requests will appear here. Create a request to get started.' : 'Requests will appear here when they reach this stage.'}</p></div>}
                    <div className="pc-pager">
                        {isBulk && <p className="w-full sm:w-auto sm:flex-1 text-xs text-text-secondary">{tab === 'allocations' ? 'Allocation amounts can be edited in each row.' : tab === 'disbursements' ? 'Payment proof is optional; add a reference (UTR) in each row for non-cash payments. You cannot pay a request you allocated or approved.' : 'Approves the allocated amount; to change it, send the request back.'} Each row also has its own buttons.</p>}
                        <button type="button" disabled={loading || page <= 1} onClick={() => { setPage(p => p - 1); setSelected([]); }}>‹ Previous</button>
                        <span>Page {page} of {pages}</span>
                        <button type="button" disabled={loading || page >= pages} onClick={() => { setPage(p => p + 1); setSelected([]); }}>Next ›</button>
                    </div>
                </section>
            </>}
            {showNew && context && <NewRequestModal open properties={context.properties} organizationId={orgId} routes={context.routes} departments={context.departments} departmentRoutes={context.department_routes} defaultDepartment={context.requester_department} canSubmit={context.wallet.can_request} blocker={context.wallet.blocker} onClose={() => setShowNew(false)} onCreated={() => { setShowNew(false); void refresh(); }} />}
        </>}
        </>
        )}
    </div>;
}
