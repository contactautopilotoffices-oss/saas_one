'use client';

import { SkeletonList, SkeletonTiles } from '@/frontend/components/ui/Skeleton';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/frontend/components/ui/button';
import {
    Inbox,
    Coins,
    CheckCircle2,
    Wallet,
    Receipt,
    Clock,
    Building2,
    User,
    AlertTriangle,
    ShieldAlert,
    TrendingUp,
    Filter,
    X,
    ChevronRight,
    ArrowUpRight,
    Search,
    ChevronLeft,
    RotateCcw
} from 'lucide-react';
import { inr, PC_STATUS_META } from '@/frontend/lib/pettyCash/roles';
import { overviewGroups } from '@/frontend/lib/pettyCash/overviewGroups';
import SearchableSelect from './SearchableSelect';
import {
    overviewAnalysis,
    periodDates,
    calendarDate,
    overviewAttention,
    matchesAttention,
    type AttentionKey
} from '@/frontend/lib/pettyCash/overviewAnalysis';
import { pcCached, pcLoad, type Context } from './workflowTypes';

interface Row {
    id: string;
    request_no: string;
    requester_id: string;
    requester_name: string;
    property_id: string;
    property_name: string;
    department?: string | null;
    status: string;
    request_type: string;
    paid: number;
    spent: number;
    balance: number;
    unresolved_proofs: number;
    requested: number;
    allocated: number;
    approved: number;
    created_at: string;
    assigned_allocator_id?: string;
    assigned_approver_id?: string;
    assigned_allocator_name?: string;
    assigned_approver_name?: string;
}

const STAGE_CONFIG = {
    submitted: {
        step: '1',
        icon: Coins,
        color: 'text-amber-500',
        bg: 'bg-amber-500/10',
        border: 'border-amber-500/20',
        ring: 'ring-2 ring-amber-500',
        activeBg: 'bg-amber-50/80 dark:bg-amber-950/30',
        label: 'To Allocate',
        desc: 'Awaiting allocation review'
    },
    pending_approval: {
        step: '2',
        icon: CheckCircle2,
        color: 'text-indigo-500',
        bg: 'bg-indigo-500/10',
        border: 'border-indigo-500/20',
        ring: 'ring-2 ring-indigo-500',
        activeBg: 'bg-indigo-50/80 dark:bg-indigo-950/30',
        label: 'To Approve',
        desc: 'Awaiting managerial sign-off'
    },
    approved: {
        step: '3',
        icon: Wallet,
        color: 'text-emerald-500',
        bg: 'bg-emerald-500/10',
        border: 'border-emerald-500/20',
        ring: 'ring-2 ring-emerald-500',
        activeBg: 'bg-emerald-50/80 dark:bg-emerald-950/30',
        label: 'To Pay',
        desc: 'Ready for treasury payout'
    },
    settlement_submitted: {
        step: '4',
        icon: Receipt,
        color: 'text-purple-500',
        bg: 'bg-purple-500/10',
        border: 'border-purple-500/20',
        ring: 'ring-2 ring-purple-500',
        activeBg: 'bg-purple-50/80 dark:bg-purple-950/30',
        label: 'Settlement Review',
        desc: 'Bills submitted for closure'
    }
} as const;

const overviewRows = (rows: Row[]): Row[] => rows.map(row => ({
    ...row,
    requester_name: row.requester_name || 'Unnamed user',
    property_name: (row.property_name || 'Unnamed property').replace(/\s*\.\s*$/, '')
}));

type MoneyKey = 'requested' | 'allocated' | 'approved' | 'paid' | 'spent' | 'balance';

const MONEY_CARDS: { key: MoneyKey; label: string; hint: string; tone: 'plain' | 'green' | 'sky' }[] = [
    { key: 'requested', label: 'Requested', hint: 'Baseline demand', tone: 'plain' },
    { key: 'allocated', label: 'Allocated', hint: 'Stage 1 approved', tone: 'plain' },
    { key: 'approved', label: 'Approved', hint: 'Stage 2 approved', tone: 'plain' },
    { key: 'paid', label: 'Disbursed (Paid)', hint: 'Transferred to staff', tone: 'green' },
    { key: 'spent', label: 'Verified Spent', hint: 'Utilized', tone: 'green' },
    { key: 'balance', label: 'Remaining Float', hint: 'Cash in hand', tone: 'sky' },
];

const TONES = {
    plain: { box: 'bg-slate-50/70 dark:bg-[#1c2128] border-slate-100 dark:border-[#30363d]', label: 'text-slate-400 dark:text-slate-500', value: 'text-slate-900 dark:text-white', hint: 'text-slate-400', ring: 'ring-slate-400' },
    green: { box: 'bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-100 dark:border-emerald-900/40', label: 'text-emerald-700 dark:text-emerald-400', value: 'text-emerald-800 dark:text-emerald-300', hint: 'text-emerald-600 dark:text-emerald-400', ring: 'ring-emerald-500' },
    sky: { box: 'bg-sky-50/60 dark:bg-sky-950/20 border-sky-100 dark:border-sky-900/40', label: 'text-sky-700 dark:text-sky-400', value: 'text-sky-800 dark:text-sky-300', hint: 'text-sky-600 dark:text-sky-400', ring: 'ring-sky-500' },
};

export default function ConsolidatedOverview({
    org,
    onOpen,
    countsIssue,
    context: contextProp
}: {
    org: string;
    onOpen: (id: string) => void;
    countsIssue?: string;
    context?: Context;
}) {
    const [period, setPeriod] = useState('all');
    const [attention, setAttention] = useState<AttentionKey | null>(null);
    // Which Treasury box was clicked: the ledger then lists only the requests that have money at that stage.
    const [money, setMoney] = useState<MoneyKey | null>(null);
    // A visit already loaded this tab: show the kept rows at once (cleared after any petty cash change or Refresh).
    const [initial] = useState(() => pcCached<{ rows: Row[] }>(`/api/petty-cash/tracker?org_id=${org}`));
    const [loading, setLoading] = useState(!initial);
    const [retry, setRetry] = useState(0);
    const [rows, setRows] = useState<Row[]>(() => initial ? overviewRows(initial.rows) : []);
    const [error, setError] = useState('');
    const [search, setSearch] = useState('');
    const [property, setProperty] = useState('');
    const [department, setDepartment] = useState('');
    const [status, setStatus] = useState('');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [actor, setActor] = useState('');
    const [requester, setRequester] = useState('');
    const [page, setPage] = useState(1);
    const [breakdownTab, setBreakdownTab] = useState<'property' | 'requester'>('requester');
    const [analyzedProperty, setAnalyzedProperty] = useState<string>('');
    const [analyzedRequester, setAnalyzedRequester] = useState<string>('');

    // Full organization metadata
    const [orgUsers, setOrgUsers] = useState<{ id: string; full_name: string; email?: string }[]>([]);
    const [orgProperties, setOrgProperties] = useState<{ id: string; name: string; code?: string }[]>([]);

    // Fetch tracker requests and all organization members & properties
    useEffect(() => {
        let active = true;
        setError('');

        // 1. Fetch tracker requests (kept for the visit; a re-opened tab uses the kept copy)
        const trackerUrl = `/api/petty-cash/tracker?org_id=${org}`;
        const cachedTracker = pcCached<{ rows: Row[] }>(trackerUrl);
        if (cachedTracker) {
            setRows(overviewRows(cachedTracker.rows));
            setLoading(false);
        } else {
            setLoading(true);
            setRows([]);
            pcLoad<{ rows: Row[] }>(trackerUrl)
                .then(data => {
                    if (active) setRows(overviewRows(data.rows));
                })
                .catch(e => {
                    if (active) setError(e.message);
                })
                .finally(() => {
                    if (active) setLoading(false);
                });
        }

        // 2. Fetch all organization users to populate dropdown
        const usersUrl = `/api/users/list?orgId=${org}`;
        const cachedUsers = pcCached<unknown[] | { users?: unknown[] }>(usersUrl);
        (cachedUsers ? Promise.resolve(cachedUsers) : pcLoad<unknown[] | { users?: unknown[] }>(usersUrl))
            .then(data => {
                if (!active || !data) return;
                const list = Array.isArray(data) ? data : Array.isArray(data.users) ? data.users : [];
                const mapped = list.map((u: any) => ({
                    id: String(u.id || u.user_id),
                    full_name: u.full_name || u.name || u.email || 'Unnamed user',
                    email: u.email
                }));
                if (mapped.length) setOrgUsers(mapped);
            })
            .catch(() => {
                /* silent fallback to rows & routes */
            });

        // 3. If context was not provided, fetch context to get configuration properties
        if (!contextProp) {
            const contextUrl = `/api/petty-cash/context?org_id=${org}`;
            const cachedContext = pcCached<Context>(contextUrl);
            (cachedContext ? Promise.resolve(cachedContext) : pcLoad<Context>(contextUrl))
                .then(data => {
                    if (!active || !data) return;
                    const props = [
                        ...(data.configuration_properties || []),
                        ...(data.properties || [])
                    ];
                    if (props.length) setOrgProperties(props);
                })
                .catch(() => {
                    /* silent fallback to rows */
                });
        }

        return () => {
            active = false;
        };
    }, [org, retry, contextProp]);

    // Build comprehensive list of all properties in the organization
    const allProperties = useMemo(() => {
        const map = new Map<string, string>();
        // Configuration properties from context (all active properties in the org)
        (contextProp?.configuration_properties || orgProperties).forEach(p => {
            if (p.id && p.name) map.set(p.id, p.name.replace(/\s*\.\s*$/, ''));
        });
        // Assigned properties from context
        contextProp?.properties?.forEach(p => {
            if (p.id && p.name) map.set(p.id, p.name.replace(/\s*\.\s*$/, ''));
        });
        // Properties present in tracker rows
        rows.forEach(r => {
            if (r.property_id && r.property_name) map.set(r.property_id, r.property_name.replace(/\s*\.\s*$/, ''));
        });
        return [...map.entries()]
            .map(([value, label]) => ({ value, label }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }, [contextProp, orgProperties, rows]);

    // Build comprehensive list of all users in the organization
    const allRequesters = useMemo(() => {
        const map = new Map<string, { label: string; email?: string }>();
        // Users from /api/users/list
        orgUsers.forEach(u => {
            if (u.id) map.set(u.id, { label: u.full_name, email: u.email });
        });
        // Users from routing assignments
        contextProp?.routes?.forEach(r => {
            if (r.user?.id) map.set(r.user.id, { label: r.user.full_name, email: r.user.email });
        });
        // Users from tracker requests
        rows.forEach(r => {
            if (r.requester_id) {
                const existing = map.get(r.requester_id);
                map.set(r.requester_id, {
                    label: r.requester_name || existing?.label || 'Unnamed user',
                    email: existing?.email
                });
            }
        });
        return [...map.entries()]
            .map(([value, { label, email }]) => ({
                value,
                label,
                description: email || (value.length > 8 ? value.slice(-8) : undefined),
                searchText: `${label} ${email || ''} ${value}`
            }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }, [orgUsers, contextProp, rows]);

    // Build comprehensive list of assigned actors (allocators / approvers)
    const allActors = useMemo(() => {
        const map = new Map<string, string>();
        contextProp?.routes?.forEach(r => {
            if (r.user?.id && r.user?.full_name) map.set(r.user.id, r.user.full_name);
        });
        rows.forEach(r => {
            if (r.assigned_allocator_id) {
                map.set(
                    r.assigned_allocator_id,
                    r.assigned_allocator_name || map.get(r.assigned_allocator_id) || `Actor ${r.assigned_allocator_id.slice(-8)}`
                );
            }
            if (r.assigned_approver_id) {
                map.set(
                    r.assigned_approver_id,
                    r.assigned_approver_name || map.get(r.assigned_approver_id) || `Actor ${r.assigned_approver_id.slice(-8)}`
                );
            }
        });
        return [...map.entries()]
            .map(([value, label]) => ({
                value,
                label,
                searchText: `${label} ${value}`
            }))
            .sort((a, b) => a.label.localeCompare(b.label));
    }, [contextProp, rows]);

    // The report carries each request's department only after sql/petty_cash_department_routing.sql has been run.
    const departmentsOn = contextProp?.department_routing_ready !== false;
    const allDepartments = useMemo(() => [...new Set([...(contextProp?.departments || []).map(d => d.name), ...rows.map(r => r.department || '').filter(Boolean)])].sort((a, b) => a.localeCompare(b)), [contextProp, rows]);

    const baseFiltered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return rows.filter(
            r =>
                (!department || department === r.department) &&
                (!property || property === r.property_id) &&
                (!requester || requester === r.requester_id) &&
                (!status || status === r.status) &&
                (!actor || actor === r.assigned_allocator_id || actor === r.assigned_approver_id) &&
                (!from || calendarDate(new Date(r.created_at)) >= from) &&
                (!to || calendarDate(new Date(r.created_at)) <= to) &&
                (!q || `${r.requester_name || ''} ${(r as any).requester_email || ''} ${r.request_no || ''} ${r.property_name || ''} ${r.department || ''} ${(r as any).property_code || ''} ${(r as any).purpose || ''} ${r.assigned_allocator_name || ''} ${r.assigned_approver_name || ''} ${r.status || ''}`.toLowerCase().includes(q))
        );
    }, [rows, department, property, requester, status, actor, from, to, search]);

    const notes = useMemo(() => overviewAttention(baseFiltered), [baseFiltered]);
    // The Treasury boxes are summed before their own filter, so their figures stay put while one is selected.
    const scoped = useMemo(() => baseFiltered.filter(row => matchesAttention(row, attention)), [baseFiltered, attention]);
    const filtered = useMemo(() => (money ? scoped.filter(row => Number(row[money] || 0) > 0) : scoped), [scoped, money]);
    const properties = useMemo(() => overviewGroups(filtered, 'property'), [filtered]);
    const requesters = useMemo(() => overviewGroups(filtered, 'requester'), [filtered]);
    // One row per person across all their requests, whoever holds the most cash first.
    const people = useMemo(() => {
        const cents = (value: number) => Math.round(value * 100);
        const rows = requesters
            .map(person => ({ ...person, returned: (cents(person.paid) - cents(person.spent) - cents(person.balance)) / 100 }))
            .sort((a, b) => b.balance - a.balance || b.paid - a.paid || a.name.localeCompare(b.name));
        const sum = (key: 'requests' | 'paid' | 'spent' | 'returned' | 'balance') => rows.reduce((total, person) => total + cents(person[key]), 0) / 100;
        return { rows, total: { requests: sum('requests'), paid: sum('paid'), spent: sum('spent'), returned: sum('returned'), balance: sum('balance') } };
    }, [requesters]);
    const showReturned = people.rows.some(person => person.returned !== 0);

    const clearFilters = () => {
        setSearch('');
        setDepartment('');
        setProperty('');
        setStatus('');
        setFrom('');
        setTo('');
        setActor('');
        setRequester('');
        setPeriod('all');
        setAttention(null);
        setMoney(null);
        setAnalyzedProperty('');
        setAnalyzedRequester('');
        setPage(1);
    };

    const activeFilterCount =
        (search ? 1 : 0) +
        (department ? 1 : 0) +
        (property ? 1 : 0) +
        (requester ? 1 : 0) +
        (status ? 1 : 0) +
        (actor ? 1 : 0) +
        (period !== 'all' || from || to ? 1 : 0) +
        (attention ? 1 : 0) +
        (money ? 1 : 0);

    const hasActiveFilters = activeFilterCount > 0;

    const analysis = useMemo(() => overviewAnalysis(filtered), [filtered]);

    const pick = (setter: (value: string) => void) => (value: string) => {
        setter(value);
        setAttention(null);
        setPage(1);
    };

    const toggleStage = (stageStatus: string) => {
        if (status === stageStatus) {
            setStatus('');
        } else {
            setStatus(stageStatus);
            setAttention(null);
        }
        setPage(1);
    };

    const toggleAttention = (key: AttentionKey) => {
        if (attention === key) {
            setAttention(null);
        } else {
            setAttention(key);
            setStatus('');
        }
        setPage(1);
    };

    const toggleMoney = (key: MoneyKey) => {
        setMoney(current => (current === key ? null : key));
        setPage(1);
        if (money !== key) document.getElementById('pc-requests-ledger')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    const showPeople = () => {
        setBreakdownTab('requester');
        setAnalyzedProperty('');
        setAnalyzedRequester('');
        document.getElementById('pc-cash-breakdown')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    const dateError = Boolean(from && to && from > to);
    const pages = Math.max(1, Math.ceil(filtered.length / 50));
    const currentPage = Math.min(page, pages);

    // Financial calculations
    const totals = useMemo(() => {
        const getSum = (key: keyof Row) =>
            scoped.reduce((sum, r) => sum + Math.round(Number(r[key] || 0) * 100), 0) / 100;
        const requested = getSum('requested');
        const allocated = getSum('allocated');
        const approved = getSum('approved');
        const paid = getSum('paid');
        const spent = getSum('spent');
        const balance = getSum('balance');
        const proofs = scoped.reduce((sum, r) => sum + Number(r.unresolved_proofs || 0), 0);

        const spentPct = paid > 0 ? Math.min(100, Math.round((spent / paid) * 100)) : 0;
        const balancePct = paid > 0 ? Math.min(100 - spentPct, Math.round((balance / paid) * 100)) : 0;
        const pendingPct = Math.max(0, 100 - spentPct - balancePct);

        return { requested, allocated, approved, paid, spent, balance, proofs, spentPct, balancePct, pendingPct };
    }, [scoped]);

    return (
        <div className="space-y-6 min-w-0">
            {/* Header & Governance Banner (light panel, as in the mockup) */}
            <div className="pc-panel flex flex-col md:flex-row md:items-center justify-between gap-4 px-5 py-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                        <span>Portfolio Governance & Treasury</span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />{filtered.length} Live Requests</span>
                    </div>
                    <h2 className="!text-[17px] mt-1">
                        Petty Cash Overview
                    </h2>
                    <p className="text-sm text-text-secondary mt-1 max-w-2xl">
                        Monitor pre-approval pipeline, track active cash float, review proof settlements, and prevent aged blockages across properties.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    <Button variant="solid" size="sm" className="rounded-xl font-bold gap-1.5" disabled={loading} onClick={showPeople}>
                        <User size={14} /> Cash by person
                    </Button>
                    <div className="pc-panel pc-tile !py-3 min-w-40">
                        <p className="pc-tile-l flex items-center gap-1.5"><Wallet className="w-3.5 h-3.5" />Disbursed Float</p>
                        <p className="pc-tile-v !text-[22px]">{loading ? '…' : inr(totals.paid)}</p>
                    </div>
                    <div className="pc-panel pc-tile pc-tile-hero !py-3 min-w-40">
                        <p className="pc-tile-l flex items-center gap-1.5"><TrendingUp className="w-3.5 h-3.5" />Spent Utilization</p>
                        <p className="pc-tile-v !text-[22px]">{loading ? '…' : `${totals.spentPct}%`}</p>
                    </div>
                </div>
            </div>

            {error && (
                <div role="alert" className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/40 text-rose-900 dark:text-rose-200 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-sm font-semibold">
                        <AlertTriangle className="w-4 h-4 text-rose-600" />
                        <span>{error}</span>
                    </div>
                    <Button variant="solid" size="sm" onClick={() => setRetry(v => v + 1)} className="rounded-xl font-bold">
                        Retry
                    </Button>
                </div>
            )}

            {loading && (
                <div className="space-y-6">
                    <SkeletonTiles />
                    <div className="pc-panel overflow-hidden"><SkeletonList rows={5} columns={6} label="Loading petty cash overview records…" /></div>
                </div>
            )}

            {/* While loading, the skeleton above stands in for the sections below. */}
            <div className={loading ? 'hidden' : 'space-y-6'}>
            {/* Interactive Workflow Pipeline Navigator */}
            <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                    <div className="flex items-center gap-2">
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                            Workflow Stages
                        </span>
                        <span className="text-xs text-slate-400 font-medium">· Click stage to filter queue</span>
                    </div>
                    {status && (
                        <button
                            onClick={() => setStatus('')}
                            className="text-xs font-bold text-primary hover:underline flex items-center gap-1"
                        >
                            <X size={12} /> Clear stage filter
                        </button>
                    )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5" aria-label="Pending workflow stages">
                    {analysis.stages.map(stage => {
                        const cfg = STAGE_CONFIG[stage.status as keyof typeof STAGE_CONFIG];
                        const isSelected = status === stage.status;
                        const Icon = cfg.icon;

                        return (
                            <button
                                key={stage.status}
                                type="button"
                                onClick={() => toggleStage(stage.status)}
                                className={`group p-4 rounded-2xl border text-left transition-all relative overflow-hidden ${
                                    isSelected
                                        ? `${cfg.ring} ${cfg.activeBg} border-transparent shadow-md`
                                        : 'bg-white dark:bg-[#161b22] border-slate-100 dark:border-[#30363d] hover:border-slate-300 dark:hover:border-slate-600 hover:shadow-sm'
                                }`}
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <div className="flex items-center gap-2">
                                        <div className={`w-8 h-8 rounded-xl ${cfg.bg} flex items-center justify-center ${cfg.color} shrink-0`}>
                                            <Icon size={16} />
                                        </div>
                                        <div>
                                            <span className="block text-[10px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500">
                                                Stage {cfg.step}
                                            </span>
                                            <span className="text-xs font-black text-slate-900 dark:text-white">
                                                {cfg.label}
                                            </span>
                                        </div>
                                    </div>
                                    <span className={`px-2 py-0.5 rounded-full text-xs font-black tabular-nums ${
                                        stage.count > 0
                                            ? `${cfg.bg} ${cfg.color}`
                                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                                    }`}>
                                        {stage.count}
                                    </span>
                                </div>

                                <div className="mt-3 flex items-baseline justify-between">
                                    <div>
                                        <div className="text-2xl font-black text-slate-900 dark:text-white tabular-nums leading-none">
                                            {stage.count}
                                            <span className="text-[11px] font-medium text-slate-400 ml-1">requests</span>
                                        </div>
                                        {stage.status !== 'settlement_submitted' && (
                                            <div className="text-xs font-bold text-slate-600 dark:text-slate-300 mt-1 tabular-nums">
                                                {inr(stage.amount)}
                                            </div>
                                        )}
                                    </div>

                                    <div className={`text-[10px] font-bold uppercase tracking-wider ${
                                        isSelected ? cfg.color : 'text-slate-400 opacity-0 group-hover:opacity-100'
                                    } transition-opacity flex items-center gap-0.5`}>
                                        {isSelected ? 'Active' : 'Filter'}
                                        <ChevronRight size={10} />
                                    </div>
                                </div>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Smart Portfolio Aging & Action Center */}
            <div className="p-4 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/40 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse" />
                        <h3 className="text-xs font-black uppercase tracking-wider text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                            <ShieldAlert size={14} className="text-amber-600 dark:text-amber-400" />
                            Action Required & Aging Alerts
                        </h3>
                    </div>
                    {attention && (
                        <button
                            onClick={() => setAttention(null)}
                            className="text-xs font-bold text-amber-800 dark:text-amber-300 hover:underline flex items-center gap-1"
                        >
                            <X size={12} /> Show all filtered
                        </button>
                    )}
                </div>

                {countsIssue && (
                    <div className="p-2.5 rounded-xl bg-amber-100/60 dark:bg-amber-900/40 text-xs font-semibold text-amber-900 dark:text-amber-200">
                        Pending badge counts are currently in repair. Full tracker totals and report data below remain active.
                    </div>
                )}

                {/* Interactive Alert Pills */}
                <div className="flex flex-wrap gap-2 pt-1">
                    <button
                        type="button"
                        onClick={() => toggleAttention('aged')}
                        className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
                            attention === 'aged'
                                ? 'bg-amber-500 text-white shadow-sm ring-2 ring-amber-400'
                                : 'bg-white/80 dark:bg-[#161b22] border border-amber-200 dark:border-amber-900/50 text-slate-800 dark:text-slate-200 hover:bg-white'
                        }`}
                    >
                        <Clock size={13} className={attention === 'aged' ? 'text-white' : 'text-amber-600'} />
                        <span>
                            <strong className="font-black tabular-nums">{analysis.sevenDays}</strong> aged 7+ days
                        </span>
                        {analysis.oldest !== null && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/10 text-current">
                                Oldest: {analysis.oldest}d
                            </span>
                        )}
                    </button>

                    <button
                        type="button"
                        onClick={() => toggleAttention('cash')}
                        className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
                            attention === 'cash'
                                ? 'bg-amber-500 text-white shadow-sm ring-2 ring-amber-400'
                                : 'bg-white/80 dark:bg-[#161b22] border border-amber-200 dark:border-amber-900/50 text-slate-800 dark:text-slate-200 hover:bg-white'
                        }`}
                    >
                        <Wallet size={13} className={attention === 'cash' ? 'text-white' : 'text-emerald-600'} />
                        <span>
                            <strong className="font-black tabular-nums">{analysis.toAccount}</strong> awaiting settlement closure
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/10 text-current">
                            Float: {inr(totals.balance)}
                        </span>
                    </button>

                    <button
                        type="button"
                        onClick={() => toggleAttention('corrections')}
                        className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
                            attention === 'corrections'
                                ? 'bg-amber-500 text-white shadow-sm ring-2 ring-amber-400'
                                : 'bg-white/80 dark:bg-[#161b22] border border-amber-200 dark:border-amber-900/50 text-slate-800 dark:text-slate-200 hover:bg-white'
                        }`}
                    >
                        <AlertTriangle size={13} className={attention === 'corrections' ? 'text-white' : 'text-rose-600'} />
                        <span>
                            <strong className="font-black tabular-nums">{analysis.corrections}</strong> rejected proofs
                        </span>
                        {analysis.corrections === 0 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 font-bold">
                                Clean
                            </span>
                        )}
                    </button>
                </div>

                {/* Additional attention notes list if multiple */}
                {notes.length > 0 && (
                    <div className="pt-2 border-t border-amber-200/60 dark:border-amber-900/40 text-xs space-y-1">
                        {notes.map(note => (
                            <div key={note.key} className="flex items-center justify-between text-slate-700 dark:text-slate-300">
                                <span className="flex items-center gap-1.5">
                                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                                    <span>{note.text}</span>
                                    {note.amount !== null && (
                                        <strong className="font-bold tabular-nums text-slate-900 dark:text-white">
                                            ({inr(note.amount)})
                                        </strong>
                                    )}
                                </span>
                                <button
                                    onClick={() => toggleAttention(note.key)}
                                    className="font-bold text-amber-700 dark:text-amber-400 hover:underline shrink-0 text-[11px]"
                                >
                                    {attention === note.key ? 'Active filter' : 'Filter this alert'}
                                </button>
                            </div>
                        ))}
                    </div>
                )}
            </div>

            {/* Financial Capital Flow & Treasury Float Card */}
            <div className="p-6 rounded-3xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d] shadow-sm space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                            Capital Flow & Live Float
                        </span>
                        <h3 className="text-base font-black text-slate-900 dark:text-white mt-0.5">
                            Treasury Lifecycle Breakdown
                        </h3>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                        <span>{filtered.length} total requests</span>
                        <span>·</span>
                        <span className="font-semibold text-emerald-600">{totals.spentPct}% spent rate</span>
                    </div>
                </div>

                {/* Visual Multi-Segment Utilization Bar */}
                <div className="space-y-1.5">
                    <div className="flex justify-between items-center text-xs font-semibold text-slate-600 dark:text-slate-300">
                        <span>Disbursed Float Utilization: {inr(totals.paid)}</span>
                        <span>{totals.spentPct}% spent</span>
                    </div>
                    <div className="h-3 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden flex shadow-inner">
                        <div
                            style={{ width: `${totals.spentPct}%` }}
                            className="h-full bg-[#2F6F73] dark:bg-emerald-500 transition-all duration-500"
                            title={`Spent: ${inr(totals.spent)} (${totals.spentPct}%)`}
                        />
                        <div
                            style={{ width: `${totals.balancePct}%` }}
                            className="h-full bg-[#A7C8CA] dark:bg-sky-500 transition-all duration-500"
                            title={`Remaining Balance: ${inr(totals.balance)} (${totals.balancePct}%)`}
                        />
                        <div
                            style={{ width: `${totals.pendingPct}%` }}
                            className="h-full bg-amber-400/80 transition-all duration-500"
                            title={`Pending / In Flight: ${totals.pendingPct}%`}
                        />
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500 dark:text-slate-400 pt-0.5">
                        <div className="flex items-center gap-1.5">
                            <span className="w-2.5 h-2.5 rounded-full bg-[#2F6F73] dark:bg-emerald-500" />
                            <span>Verified Spent: <strong className="text-slate-900 dark:text-white">{inr(totals.spent)}</strong> ({totals.spentPct}%)</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                            <span className="w-2.5 h-2.5 rounded-full bg-[#A7C8CA] dark:bg-sky-500" />
                            <span>Float in Hand: <strong className="text-slate-900 dark:text-white">{inr(totals.balance)}</strong> ({totals.balancePct}%)</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                            <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                            <span>Pending In-Flight</span>
                        </div>
                    </div>
                </div>

                {/* Financial KPI Cards: click one to list the requests that have money at that stage */}
                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
                    {MONEY_CARDS.map(card => {
                        const active = money === card.key;
                        const tone = TONES[card.tone];
                        return (
                            <button
                                key={card.key}
                                type="button"
                                onClick={() => toggleMoney(card.key)}
                                aria-pressed={active}
                                title={active ? 'Show all requests again' : `Show requests with ${card.label.toLowerCase()} money`}
                                className={`p-4 rounded-2xl border text-left transition-all hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${tone.box} ${active ? `ring-2 ${tone.ring}` : ''}`}
                            >
                                <span className={`text-[10px] font-black uppercase tracking-wider block ${tone.label}`}>{card.label}</span>
                                <div className={`text-lg font-black tabular-nums mt-1 ${tone.value}`}>{inr(totals[card.key])}</div>
                                <span className={`text-[10px] block mt-0.5 ${tone.hint}`}>
                                    {active ? 'Showing these requests · click to clear' : card.key === 'spent' ? `${totals.spentPct}% utilized` : card.hint}
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Redesigned Search & Filter Controls */}
            <div data-overview-filters className="p-5 rounded-3xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d] shadow-sm space-y-4">
                {/* Header row */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <div className="w-8 h-8 rounded-xl bg-primary/10 flex items-center justify-center text-primary">
                            <Filter size={15} />
                        </div>
                        <div>
                            <h3 className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-slate-200">
                                Search & Filter Controls
                            </h3>
                            <p className="text-[11px] text-slate-400">
                                Filter by all organization properties ({allProperties.length}) and members ({allRequesters.length})
                            </p>
                        </div>
                    </div>

                    {hasActiveFilters && (
                        <Button
                            variant="solid"
                            size="sm"
                            onClick={clearFilters}
                            className="rounded-xl font-bold text-xs gap-1.5 h-8 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700"
                        >
                            <RotateCcw size={12} /> Clear all filters ({activeFilterCount})
                        </Button>
                    )}
                </div>

                {/* Primary Search Bar + Date Period Controls */}
                <div className="flex flex-wrap items-center gap-3">
                    <div className="relative flex-1 min-w-[280px]">
                        <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            className="pc-input w-full rounded-xl pl-10 pr-9 text-xs"
                            style={{ height: 40, marginTop: 0 }}
                            aria-label="Filter requester"
                            placeholder="Search by requester name, property, or request no (e.g. PC-101)…"
                            value={search}
                            onChange={e => pick(setSearch)(e.target.value)}
                        />
                        {search && (
                            <button
                                onClick={() => pick(setSearch)('')}
                                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                aria-label="Clear search input"
                            >
                                <X size={14} />
                            </button>
                        )}
                    </div>

                    <div className="w-full sm:w-56 shrink-0">
                        <SearchableSelect
                            compact
                            label="Request date"
                            value={period}
                            options={[
                                { value: 'all', label: 'All request dates' },
                                { value: 'month', label: 'This month' },
                                { value: 'last_month', label: 'Last month' },
                                ...Array.from({ length: 6 }, (_, i) => {
                                    const now = new Date();
                                    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
                                    const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
                                    return {
                                        value: `ym_${ym}`,
                                        label: d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
                                    };
                                }),
                                { value: '7days', label: 'Last 7 days' },
                                { value: '30days', label: 'Last 30 days' },
                                { value: 'custom', label: 'Custom range' }
                            ]}
                            onChange={value => {
                                setAttention(null);
                                setPeriod(value);
                                if (value.startsWith('ym_')) {
                                    const [y, m] = value.slice(3).split('-').map(Number);
                                    const first = `${y}-${String(m).padStart(2, '0')}-01`;
                                    const lastDay = new Date(y, m, 0).getDate();
                                    setFrom(first);
                                    setTo(`${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`);
                                } else if (value !== 'custom') {
                                    const dates = periodDates(value);
                                    setFrom(dates.from);
                                    setTo(dates.to);
                                }
                                setPage(1);
                            }}
                        />
                    </div>
                </div>

                {/* Custom Date Pickers */}
                {period === 'custom' && (
                    <div className="flex flex-wrap gap-3 items-center text-xs p-3 rounded-xl bg-slate-50 dark:bg-[#1c2128] border border-slate-200/60 dark:border-[#30363d]">
                        <label className="flex items-center gap-2 font-bold text-slate-700 dark:text-slate-300">
                            <span>From Date:</span>
                            <input
                                aria-label="From request date"
                                type="date"
                                className="pc-input rounded-xl"
                                style={{ height: 34, marginTop: 0 }}
                                value={from}
                                onChange={e => pick(setFrom)(e.target.value)}
                            />
                        </label>
                        <label className="flex items-center gap-2 font-bold text-slate-700 dark:text-slate-300">
                            <span>To Date:</span>
                            <input
                                aria-label="To request date"
                                type="date"
                                className="pc-input rounded-xl"
                                style={{ height: 34, marginTop: 0 }}
                                value={to}
                                onChange={e => pick(setTo)(e.target.value)}
                            />
                        </label>
                        {dateError && (
                            <p role="alert" className="text-rose-600 font-bold ml-2">
                                From date must be before or equal to To date.
                            </p>
                        )}
                    </div>
                )}

                {/* Dedicated Dropdown Selectors with Full Organization Options */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-1">
                    {/* Department Filter */}
                    <div className="min-w-0">
                        <SearchableSelect
                            label="Department"
                            value={department}
                            options={[
                                { value: '', label: departmentsOn ? `All departments (${allDepartments.length})` : 'All departments (not switched on yet)' },
                                ...(departmentsOn ? allDepartments.map(name => ({ value: name, label: name })) : [])
                            ]}
                            onChange={pick(setDepartment)}
                            disabled={!departmentsOn}
                        />
                    </div>

                    {/* Property Filter */}
                    <div className="min-w-0">
                        <SearchableSelect
                            label="Property"
                            value={property}
                            options={[
                                { value: '', label: `All properties (${allProperties.length})` },
                                ...allProperties
                            ]}
                            onChange={pick(setProperty)}
                        />
                    </div>

                    {/* Requester Filter */}
                    <div className="min-w-0">
                        <SearchableSelect
                            label="Requester"
                            value={requester}
                            options={[
                                { value: '', label: `All requesters (${allRequesters.length})` },
                                ...allRequesters
                            ]}
                            onChange={pick(setRequester)}
                        />
                    </div>

                    {/* Status Filter */}
                    <div className="min-w-0">
                        <SearchableSelect
                            label="Status"
                            value={status}
                            options={[
                                { value: '', label: 'All statuses' },
                                ...Object.entries(PC_STATUS_META).map(([value, item]) => ({
                                    value,
                                    label: item.label
                                }))
                            ]}
                            onChange={pick(setStatus)}
                        />
                    </div>

                    {/* Assigned Actor Filter */}
                    <div className="min-w-0">
                        <SearchableSelect
                            label="Assigned actor"
                            value={actor}
                            options={[
                                { value: '', label: allActors.length ? `All actors (${allActors.length})` : 'All assigned actors' },
                                ...allActors
                            ]}
                            onChange={pick(setActor)}
                        />
                    </div>
                </div>

                {/* Active Filter Chips */}
                {hasActiveFilters && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-[#30363d]/60">
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                            Active Filters:
                        </span>

                        {search && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-primary/10 text-primary">
                                Search: &quot;{search}&quot;
                                <button onClick={() => pick(setSearch)('')} className="hover:opacity-75">
                                    <X size={12} />
                                </button>
                            </span>
                        )}

                        {department && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-teal-500/10 text-teal-700 dark:text-teal-400">
                                Department: {department}
                                <button onClick={() => pick(setDepartment)('')} className="hover:opacity-75">
                                    <X size={12} />
                                </button>
                            </span>
                        )}

                        {property && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-indigo-500/10 text-indigo-600 dark:text-indigo-400">
                                Property: {allProperties.find(p => p.value === property)?.label || property}
                                <button onClick={() => pick(setProperty)('')} className="hover:opacity-75">
                                    <X size={12} />
                                </button>
                            </span>
                        )}

                        {requester && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-purple-500/10 text-purple-600 dark:text-purple-400">
                                Requester: {allRequesters.find(u => u.value === requester)?.label || requester}
                                <button onClick={() => pick(setRequester)('')} className="hover:opacity-75">
                                    <X size={12} />
                                </button>
                            </span>
                        )}

                        {status && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400">
                                Status: {PC_STATUS_META[status]?.label || status}
                                <button onClick={() => setStatus('')} className="hover:opacity-75">
                                    <X size={12} />
                                </button>
                            </span>
                        )}

                        {actor && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-sky-500/10 text-sky-600 dark:text-sky-400">
                                Actor: {allActors.find(a => a.value === actor)?.label || actor}
                                <button onClick={() => setActor('')} className="hover:opacity-75">
                                    <X size={12} />
                                </button>
                            </span>
                        )}

                        {period !== 'all' && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                Date: {period}
                                <button onClick={() => { setPeriod('all'); setFrom(''); setTo(''); }} className="hover:opacity-75">
                                    <X size={12} />
                                </button>
                            </span>
                        )}

                        {money && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-sky-500/10 text-sky-700 dark:text-sky-300">
                                Treasury: {MONEY_CARDS.find(c => c.key === money)?.label}
                                <button onClick={() => setMoney(null)} className="hover:opacity-75" aria-label="Clear Treasury filter">
                                    <X size={12} />
                                </button>
                            </span>
                        )}

                        {attention && (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-500/10 text-rose-600">
                                Alert: {attention}
                                <button onClick={() => setAttention(null)} className="hover:opacity-75">
                                    <X size={12} />
                                </button>
                            </span>
                        )}
                    </div>
                )}
            </div>

            {/* Comparative & Target Analysis: By Property or By Person */}
            <div id="pc-cash-breakdown" className="scroll-mt-4 p-6 rounded-3xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d] shadow-sm space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div>
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                            Comparative & Targeted Breakdown
                        </span>
                        <h3 className="text-base font-black text-slate-900 dark:text-white mt-0.5">
                            {breakdownTab === 'requester' ? 'Cash with each person' : 'Float & Spend Distribution'}
                        </h3>
                    </div>

                    {/* View Switcher + Direct Entity Selectors */}
                    <div className="flex flex-wrap items-center gap-2.5">
                        <div className="flex rounded-xl bg-slate-100 dark:bg-[#1c2128] p-1 border border-slate-200/60 dark:border-[#30363d]">
                            <button
                                type="button"
                                onClick={() => {
                                    setBreakdownTab('property');
                                    setAnalyzedRequester('');
                                }}
                                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                    breakdownTab === 'property'
                                        ? 'bg-white dark:bg-[#21262d] text-slate-900 dark:text-white shadow-sm'
                                        : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                                }`}
                            >
                                <Building2 size={13} />
                                <span>Property Wise</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setBreakdownTab('requester');
                                    setAnalyzedProperty('');
                                }}
                                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                    breakdownTab === 'requester'
                                        ? 'bg-white dark:bg-[#21262d] text-slate-900 dark:text-white shadow-sm'
                                        : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                                }`}
                            >
                                <User size={13} />
                                <span>Person Wise</span>
                            </button>
                        </div>

                        {/* Interactive Dropdown to pick the exact Property or Person to analyze */}
                        <div className="w-56 sm:w-64">
                            {breakdownTab === 'property' ? (
                                <SearchableSelect
                                    compact
                                    label="Select Property"
                                    value={analyzedProperty}
                                    options={[
                                        { value: '', label: `All Properties (${allProperties.length})` },
                                        ...allProperties
                                    ]}
                                    onChange={setAnalyzedProperty}
                                />
                            ) : (
                                <SearchableSelect
                                    compact
                                    label="Select Person"
                                    value={analyzedRequester}
                                    options={[
                                        { value: '', label: `All Requesters (${allRequesters.length})` },
                                        ...allRequesters
                                    ]}
                                    onChange={setAnalyzedRequester}
                                />
                            )}
                        </div>
                    </div>
                </div>

                {/* Breakdown Display */}
                {breakdownTab === 'property' ? (
                    analyzedProperty ? (
                        /* Dedicated Single Property Deep Dive */
                        (() => {
                            const grp = properties.find(p => p.id === analyzedProperty);
                            const propLabel = allProperties.find(p => p.value === analyzedProperty)?.label || 'Selected Property';
                            const spentRatio = grp && grp.paid > 0 ? Math.min(100, Math.round((grp.spent / grp.paid) * 100)) : 0;

                            if (!grp) {
                                return (
                                    <div className="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-[#30363d] text-center space-y-2">
                                        <Building2 size={32} className="text-slate-400 mx-auto" />
                                        <h4 className="font-bold text-slate-800 dark:text-white">{propLabel}</h4>
                                        <p className="text-xs text-slate-500 max-w-sm mx-auto">
                                            No petty cash requests exist for this property in the currently selected date range or status filters.
                                        </p>
                                        <Button
                                            variant="solid"
                                            size="sm"
                                            onClick={() => setAnalyzedProperty('')}
                                            className="mt-2 rounded-xl font-bold text-xs"
                                        >
                                            View all properties
                                        </Button>
                                    </div>
                                );
                            }

                            return (
                                <div className="p-5 rounded-2xl bg-indigo-50/40 dark:bg-indigo-950/20 border border-indigo-200/80 dark:border-indigo-900/50 space-y-4">
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                        <div className="flex items-center gap-3">
                                            <div className="w-11 h-11 rounded-2xl bg-indigo-500/10 flex items-center justify-center text-indigo-500 shrink-0">
                                                <Building2 size={22} />
                                            </div>
                                            <div>
                                                <span className="text-[10px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                                                    Property Deep-Dive
                                                </span>
                                                <h4 className="text-lg font-black text-slate-900 dark:text-white">
                                                    {grp.name}
                                                </h4>
                                            </div>
                                        </div>

                                        <div className="flex items-center gap-2">
                                            <Button
                                                variant="solid"
                                                size="sm"
                                                onClick={() => pick(setProperty)(grp.id)}
                                                className="rounded-xl font-bold text-xs"
                                            >
                                                Filter Table Below
                                            </Button>
                                            <Button
                                                variant="solid"
                                                size="sm"
                                                onClick={() => setAnalyzedProperty('')}
                                                className="rounded-xl font-bold text-xs bg-white dark:bg-[#161b22] border border-slate-200 dark:border-[#30363d] text-slate-700 dark:text-slate-300"
                                            >
                                                View All
                                            </Button>
                                        </div>
                                    </div>

                                    {/* 4 Financial KPIs for this Property */}
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                        <div className="p-3.5 rounded-xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d]">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Total Requests</span>
                                            <div className="text-lg font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                                                {grp.requests}
                                                <span className="text-xs font-normal text-slate-400 ml-1">({grp.pending} pending)</span>
                                            </div>
                                        </div>
                                        <div className="p-3.5 rounded-xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d]">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Received Float</span>
                                            <div className="text-lg font-black text-slate-900 dark:text-white tabular-nums mt-0.5">{inr(grp.paid)}</div>
                                        </div>
                                        <div className="p-3.5 rounded-xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d]">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-emerald-600 block">Verified Spent</span>
                                            <div className="text-lg font-black text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">{inr(grp.spent)}</div>
                                        </div>
                                        <div className="p-3.5 rounded-xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d]">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-sky-600 block">Remaining Balance</span>
                                            <div className="text-lg font-black text-sky-700 dark:text-sky-400 tabular-nums mt-0.5">{inr(grp.balance)}</div>
                                        </div>
                                    </div>

                                    {/* Utilization bar */}
                                    <div className="space-y-1">
                                        <div className="flex justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
                                            <span>Spend Utilization</span>
                                            <span>{spentRatio}% spent</span>
                                        </div>
                                        <div className="h-2.5 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden flex">
                                            <div style={{ width: `${spentRatio}%` }} className="h-full bg-[#2F6F73] dark:bg-emerald-500" />
                                            <div style={{ width: `${100 - spentRatio}%` }} className="h-full bg-[#A7C8CA] dark:bg-sky-500" />
                                        </div>
                                    </div>
                                </div>
                            );
                        })()
                    ) : (
                        /* Side-by-side Comparative Cards for all Properties */
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                            {properties.map(grp => {
                                const isSelected = property === grp.id;
                                const spentRatio = grp.paid > 0 ? Math.min(100, Math.round((grp.spent / grp.paid) * 100)) : 0;
                                const cleanName = grp.name.replace(/\s*\.\s*$/, '');

                                return (
                                    <div
                                        key={grp.id}
                                        className={`p-4 rounded-2xl border transition-all ${
                                            isSelected
                                                ? 'bg-primary/5 border-primary/40 ring-1 ring-primary/20'
                                                : 'bg-slate-50/60 dark:bg-[#1c2128]/60 border-slate-200/60 dark:border-[#30363d] hover:border-slate-300'
                                        }`}
                                    >
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="flex items-center gap-2.5 min-w-0">
                                                <div className="w-9 h-9 rounded-xl bg-indigo-500/10 flex items-center justify-center text-indigo-500 shrink-0">
                                                    <Building2 size={18} />
                                                </div>
                                                <div className="min-w-0">
                                                    <button
                                                        onClick={() => pick(setProperty)(isSelected ? '' : grp.id)}
                                                        className="font-black text-slate-900 dark:text-white hover:text-primary transition-colors text-left text-sm truncate block"
                                                        title={cleanName}
                                                    >
                                                        {cleanName}
                                                    </button>
                                                    <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                                                        <span>{grp.requests} requests</span>
                                                        <span>·</span>
                                                        <span>{grp.pending} pending</span>
                                                        {grp.proofs > 0 && (
                                                            <span className="text-rose-500 font-bold">· {grp.proofs} proof issues</span>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>

                                            <button
                                                type="button"
                                                onClick={() => pick(setProperty)(isSelected ? '' : grp.id)}
                                                className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all shrink-0 ${
                                                    isSelected
                                                        ? 'bg-primary text-white'
                                                        : 'bg-white dark:bg-[#21262d] border border-slate-200 dark:border-[#30363d] text-slate-600 dark:text-slate-300 hover:border-primary/50'
                                                }`}
                                            >
                                                {isSelected ? 'Filtered' : 'Filter'}
                                            </button>
                                        </div>

                                        {/* Mini Financial Summary */}
                                        <div className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-slate-200/60 dark:border-[#30363d]">
                                            <div>
                                                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Received</span>
                                                <span className="text-xs font-black text-slate-900 dark:text-white tabular-nums">{inr(grp.paid)}</span>
                                            </div>
                                            <div>
                                                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Spent</span>
                                                <span className="text-xs font-bold text-emerald-600 tabular-nums">{inr(grp.spent)}</span>
                                            </div>
                                            <div>
                                                <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Balance</span>
                                                <span className="text-xs font-black text-sky-600 tabular-nums">{inr(grp.balance)}</span>
                                            </div>
                                        </div>

                                        {/* Mini Progress Bar */}
                                        <div className="mt-2.5 h-1.5 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden flex">
                                            <div style={{ width: `${spentRatio}%` }} className="h-full bg-[#2F6F73] dark:bg-emerald-500" />
                                            <div style={{ width: `${100 - spentRatio}%` }} className="h-full bg-[#A7C8CA] dark:bg-sky-500" />
                                        </div>
                                    </div>
                                );
                            })}
                            {!properties.length && (
                                <p className="p-6 text-xs text-slate-400 text-center col-span-2">No matching properties for this filter.</p>
                            )}
                        </div>
                    )
                ) : (
                    analyzedRequester ? (
                        /* Dedicated Single Person Deep Dive */
                        (() => {
                            const grp = requesters.find(r => r.id === analyzedRequester);
                            const userLabel = allRequesters.find(u => u.value === analyzedRequester)?.label || 'Selected Person';
                            const spentRatio = grp && grp.paid > 0 ? Math.min(100, Math.round((grp.spent / grp.paid) * 100)) : 0;

                            if (!grp) {
                                return (
                                    <div className="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-[#30363d] text-center space-y-2">
                                        <User size={32} className="text-slate-400 mx-auto" />
                                        <h4 className="font-bold text-slate-800 dark:text-white">{userLabel}</h4>
                                        <p className="text-xs text-slate-500 max-w-sm mx-auto">
                                            No petty cash requests have been filed by this user in the currently selected date range or status filters.
                                        </p>
                                        <Button
                                            variant="solid"
                                            size="sm"
                                            onClick={() => setAnalyzedRequester('')}
                                            className="mt-2 rounded-xl font-bold text-xs"
                                        >
                                            View all requesters
                                        </Button>
                                    </div>
                                );
                            }

                            return (
                                <div className="p-5 rounded-2xl bg-purple-50/40 dark:bg-purple-950/20 border border-purple-200/80 dark:border-purple-900/50 space-y-4">
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                        <div className="flex items-center gap-3">
                                            <div className="w-11 h-11 rounded-2xl bg-purple-500/10 flex items-center justify-center text-purple-500 shrink-0">
                                                <User size={22} />
                                            </div>
                                            <div>
                                                <span className="text-[10px] font-black uppercase tracking-wider text-purple-600 dark:text-purple-400">
                                                    Person Deep-Dive
                                                </span>
                                                <h4 className="text-lg font-black text-slate-900 dark:text-white">
                                                    {grp.name}
                                                </h4>
                                            </div>
                                        </div>

                                        <div className="flex items-center gap-2">
                                            <Button
                                                variant="solid"
                                                size="sm"
                                                onClick={() => pick(setRequester)(grp.id)}
                                                className="rounded-xl font-bold text-xs"
                                            >
                                                Filter Table Below
                                            </Button>
                                            <Button
                                                variant="solid"
                                                size="sm"
                                                onClick={() => setAnalyzedRequester('')}
                                                className="rounded-xl font-bold text-xs bg-white dark:bg-[#161b22] border border-slate-200 dark:border-[#30363d] text-slate-700 dark:text-slate-300"
                                            >
                                                View All
                                            </Button>
                                        </div>
                                    </div>

                                    {/* 4 Financial KPIs for this Person */}
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                        <div className="p-3.5 rounded-xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d]">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Total Requests</span>
                                            <div className="text-lg font-black text-slate-900 dark:text-white tabular-nums mt-0.5">
                                                {grp.requests}
                                                <span className="text-xs font-normal text-slate-400 ml-1">({grp.pending} pending)</span>
                                            </div>
                                        </div>
                                        <div className="p-3.5 rounded-xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d]">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">Received Float</span>
                                            <div className="text-lg font-black text-slate-900 dark:text-white tabular-nums mt-0.5">{inr(grp.paid)}</div>
                                        </div>
                                        <div className="p-3.5 rounded-xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d]">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-emerald-600 block">Verified Spent</span>
                                            <div className="text-lg font-black text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">{inr(grp.spent)}</div>
                                        </div>
                                        <div className="p-3.5 rounded-xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d]">
                                            <span className="text-[10px] font-black uppercase tracking-wider text-sky-600 block">Remaining Balance</span>
                                            <div className="text-lg font-black text-sky-700 dark:text-sky-400 tabular-nums mt-0.5">{inr(grp.balance)}</div>
                                        </div>
                                    </div>

                                    {/* Utilization bar */}
                                    <div className="space-y-1">
                                        <div className="flex justify-between text-xs font-semibold text-slate-600 dark:text-slate-300">
                                            <span>Spend Utilization</span>
                                            <span>{spentRatio}% spent</span>
                                        </div>
                                        <div className="h-2.5 w-full bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden flex">
                                            <div style={{ width: `${spentRatio}%` }} className="h-full bg-[#2F6F73] dark:bg-emerald-500" />
                                            <div style={{ width: `${100 - spentRatio}%` }} className="h-full bg-[#A7C8CA] dark:bg-sky-500" />
                                        </div>
                                    </div>
                                </div>
                            );
                        })()
                    ) : (
                        /* One table for everyone: total received, spent and still held, across all their requests */
                        <div className="space-y-2">
                            {hasActiveFilters && (
                                <p role="status" className="text-xs text-amber-700 dark:text-amber-400">
                                    Filters are on, so these totals cover only the matching requests.{' '}
                                    <button type="button" onClick={clearFilters} className="font-bold underline">Clear filters</button>
                                </p>
                            )}
                            <div className="overflow-x-auto rounded-2xl border border-slate-200/80 dark:border-[#30363d]">
                                <table className="w-full text-sm min-w-[640px] tabular-nums">
                                    <thead>
                                        <tr className="bg-slate-50/70 dark:bg-[#1c2128] text-xs text-slate-500 dark:text-slate-400">
                                            <th scope="col" className="px-4 py-2.5 text-left font-semibold">Person</th>
                                            <th scope="col" className="px-4 py-2.5 text-right font-semibold">Requests</th>
                                            <th scope="col" className="px-4 py-2.5 text-right font-semibold">Total received</th>
                                            <th scope="col" className="px-4 py-2.5 text-right font-semibold">Total spent</th>
                                            {showReturned && <th scope="col" className="px-4 py-2.5 text-right font-semibold">Returned</th>}
                                            <th scope="col" className="px-4 py-2.5 text-right font-semibold">Remaining</th>
                                            <th scope="col" className="px-4 py-2.5"><span className="sr-only">Actions</span></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {people.rows.map(person => (
                                            <tr key={person.id} className="border-t border-slate-100 dark:border-[#30363d]">
                                                <td className="px-4 py-2.5 font-semibold text-slate-900 dark:text-white">
                                                    {person.name}
                                                    {person.proofs > 0 && <span className="block text-xs font-semibold text-rose-500">{person.proofs} proof issues</span>}
                                                </td>
                                                <td className="px-4 py-2.5 text-right">{person.requests}</td>
                                                <td className="px-4 py-2.5 text-right">{inr(person.paid)}</td>
                                                <td className="px-4 py-2.5 text-right">{inr(person.spent)}</td>
                                                {showReturned && <td className="px-4 py-2.5 text-right">{inr(person.returned)}</td>}
                                                <td className="px-4 py-2.5 text-right font-bold text-sky-700 dark:text-sky-400">{inr(person.balance)}</td>
                                                <td className="px-4 py-2.5 text-right">
                                                    <button
                                                        type="button"
                                                        aria-label={`See requests of ${person.name}`}
                                                        onClick={() => {
                                                            pick(setRequester)(person.id);
                                                            document.getElementById('pc-requests-ledger')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                                                        }}
                                                        className="text-xs font-bold text-primary hover:underline whitespace-nowrap"
                                                    >
                                                        See requests
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                        {!people.rows.length && (
                                            <tr><td colSpan={showReturned ? 7 : 6} className="p-6 text-xs text-slate-400 text-center">No matching requesters for this filter.</td></tr>
                                        )}
                                    </tbody>
                                    {people.rows.length > 0 && (
                                        <tfoot>
                                            <tr className="border-t-2 border-slate-200 dark:border-[#30363d] bg-slate-50/70 dark:bg-[#1c2128] font-bold text-slate-900 dark:text-white">
                                                <th scope="row" className="px-4 py-3 text-left">Total ({people.rows.length} people)</th>
                                                <td className="px-4 py-3 text-right">{people.total.requests}</td>
                                                <td className="px-4 py-3 text-right">{inr(people.total.paid)}</td>
                                                <td className="px-4 py-3 text-right">{inr(people.total.spent)}</td>
                                                {showReturned && <td className="px-4 py-3 text-right">{inr(people.total.returned)}</td>}
                                                <td className="px-4 py-3 text-right text-sky-700 dark:text-sky-400">{inr(people.total.balance)}</td>
                                                <td />
                                            </tr>
                                        </tfoot>
                                    )}
                                </table>
                            </div>
                        </div>
                    )
                )}
            </div>

            {/* Main Interactive Requests Table */}
            <div id="pc-requests-ledger" className="space-y-3 scroll-mt-4">
                <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                    <div className="flex items-center gap-2">
                        <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 dark:text-slate-500">
                            Requests Ledger
                        </span>
                        <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                            Showing {(currentPage - 1) * 50 + 1}–{Math.min(currentPage * 50, filtered.length)} of {filtered.length} requests
                        </span>
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                        <Button
                            variant="solid"
                            size="sm"
                            className="rounded-xl font-bold h-8 text-xs gap-1"
                            disabled={loading || currentPage === 1}
                            onClick={() => setPage(p => Math.max(1, p - 1))}
                        >
                            <ChevronLeft size={13} /> Prev
                        </Button>
                        <span className="text-slate-500 px-1 font-medium">
                            {currentPage} / {pages}
                        </span>
                        <Button
                            variant="solid"
                            size="sm"
                            className="rounded-xl font-bold h-8 text-xs gap-1"
                            disabled={loading || currentPage === pages}
                            onClick={() => setPage(p => Math.min(pages, p + 1))}
                        >
                            Next <ChevronRight size={13} />
                        </Button>
                    </div>
                </div>

                <div className="pc-table-wrap rounded-2xl border border-slate-200/80 dark:border-[#30363d] bg-white dark:bg-[#161b22] shadow-sm overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm min-w-[850px]">
                            <thead>
                                <tr className="bg-slate-50/70 dark:bg-[#1c2128] border-b border-slate-100 dark:border-[#30363d]">
                                    {[
                                        'Request No',
                                        'Date',
                                        'Requester',
                                        'Property',
                                        'Status',
                                        'Disbursed',
                                        'Spent',
                                        'Remaining',
                                        'Proof Issues',
                                        'Action'
                                    ].map(h => (
                                        <th
                                            key={h}
                                            className="text-left p-3.5 text-[10px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500 whitespace-nowrap"
                                        >
                                            {h}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {filtered
                                    .slice((currentPage - 1) * 50, currentPage * 50)
                                    .map(r => (
                                        <tr
                                            key={r.id}
                                            className="border-t border-slate-100 dark:border-[#30363d]/60 hover:bg-slate-50/60 dark:hover:bg-[#21262d]/50 transition-colors"
                                        >
                                            <td className="p-3.5 whitespace-nowrap">
                                                <button
                                                    className="font-black text-primary hover:underline flex items-center gap-1 group"
                                                    onClick={() => onOpen(r.id)}
                                                >
                                                    <span>{r.request_no}</span>
                                                    <ArrowUpRight size={12} className="opacity-0 group-hover:opacity-100 transition-opacity" />
                                                </button>
                                            </td>
                                            <td className="p-3.5 whitespace-nowrap text-xs text-slate-500 dark:text-slate-400">
                                                {new Date(r.created_at).toLocaleDateString('en-IN', {
                                                    day: 'numeric',
                                                    month: 'short',
                                                    year: 'numeric'
                                                })}
                                            </td>
                                            <td className="p-3.5 font-bold text-slate-800 dark:text-slate-200">
                                                {r.requester_name}
                                            </td>
                                            <td className="p-3.5 text-slate-600 dark:text-slate-300">
                                                {r.property_name}
                                            </td>
                                            <td className="p-3.5 whitespace-nowrap">
                                                <span className="pc-status" data-status={r.status}>
                                                    {PC_STATUS_META[r.status]?.label || r.status}
                                                </span>
                                            </td>
                                            <td className="p-3.5 tabular-nums font-semibold text-slate-900 dark:text-white">
                                                {inr(r.paid)}
                                            </td>
                                            <td className="p-3.5 tabular-nums text-emerald-600 font-medium">
                                                {inr(r.spent)}
                                            </td>
                                            <td className="p-3.5 font-black text-slate-900 dark:text-white tabular-nums">
                                                {inr(r.balance)}
                                            </td>
                                            <td className="p-3.5">
                                                {r.unresolved_proofs > 0 ? (
                                                    <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-rose-500/10 text-rose-600">
                                                        {r.unresolved_proofs} issue{r.unresolved_proofs > 1 ? 's' : ''}
                                                    </span>
                                                ) : (
                                                    <span className="text-xs text-slate-400">—</span>
                                                )}
                                            </td>
                                            <td className="p-3.5">
                                                <Button
                                                    variant="solid"
                                                    size="sm"
                                                    className="rounded-xl font-bold text-xs h-7 px-3"
                                                    onClick={() => onOpen(r.id)}
                                                >
                                                    View
                                                </Button>
                                            </td>
                                        </tr>
                                    ))}
                            </tbody>
                        </table>
                    </div>

                    {!loading && !error && !filtered.length && (
                        <div className="pc-empty p-8 text-center space-y-2">
                            <Inbox size={36} className="text-slate-400 mx-auto" />
                            <h3 className="font-bold text-slate-800 dark:text-white">No matching requests found</h3>
                            <p className="text-xs text-slate-500 max-w-sm mx-auto">
                                No requests match your currently selected filters. Clear the filters or search term to see records.
                            </p>
                            {hasActiveFilters && (
                                <Button
                                    variant="solid"
                                    size="sm"
                                    onClick={clearFilters}
                                    className="mt-3 rounded-xl font-bold text-xs"
                                >
                                    Clear all filters
                                </Button>
                            )}
                        </div>
                    )}
                </div>
            </div>
            </div>
        </div>
    );
}
