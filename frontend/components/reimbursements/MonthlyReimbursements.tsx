'use client';

import { SkeletonList, SkeletonTiles } from '@/frontend/components/ui/Skeleton';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { AlertCircle, Banknote, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clipboard, Clock, Copy, Inbox, Paperclip, Plus, Send, Trash2, Upload as UploadIcon, X, XCircle } from 'lucide-react';
import { cn } from '@/backend/lib/utils';
import { Button } from '@/frontend/components/ui/button';
import { Input, inputClassName } from '@/frontend/components/ui/input';
import { pcJson, pettyCashToday, type Upload } from '@/frontend/components/pettyCash/workflowTypes';
import { amountInPaise, categories, MAX_BILL_BYTES, monthSchema, type Claim, type EvidenceChange, type Expense, type ManagerOption, type PropertyOption, type RoutePreview } from '@/frontend/lib/reimbursements/monthly';
import { copyExpenses, expenseColumns, pasteExpenses } from '@/frontend/lib/reimbursements/clipboard';
import { claimRef } from '@/frontend/lib/notifications/reimbursementTemplates';
import PersonIdentity from '@/frontend/components/shared/PersonIdentity';
import { ApprovalTracker, BackLink, claimMonthLabel, claimTotal, day, DecisionPanel, FilterChips, inr, MyClaimsTable, People, routeSourceText, StatusChip, TeamClaimsTable, whereNow, type ListedClaim } from './ClaimProgress';
import ReimbursementApprovalSetup from './ReimbursementApprovalSetup';
import ReimbursementClaimVisibility from './ReimbursementClaimVisibility';
import ExpenseEvidence from './ExpenseEvidence';
import styles from './reimbursements.module.css';

// documents: files uploaded for this expense when an approver asked for supporting documents (owner 2026-12-11).
type DraftRow = Expense & { key: string; documents?: { id: string; name: string }[] };
type Tab = 'mine' | 'team' | 'all' | 'setup' | 'visibility';
const endpoint = '/api/reimbursements/monthly';
const compactField = 'h-8 px-2 py-1';
const billTypes = 'application/pdf,image/png,image/jpeg,image/webp';
const withKey = (expense: Expense): DraftRow => ({ ...expense, key: crypto.randomUUID() });
const total = (rows: Expense[]) => rows.reduce((sum, row) => sum + amountInPaise(row.amount), 0) / 100;
const longMonthFormat = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' });
const monthLabel = (month: string) => longMonthFormat.format(new Date(`${month}-01T00:00:00Z`));
const dayLabel = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) ? dayFormat.format(new Date(`${date}T00:00:00Z`)) : date || '—';
const thClass = 'px-3 py-2.5 text-[11px] font-bold uppercase tracking-wide text-text-secondary';

function shiftMonth(month: string, delta: number) {
    const [year, mon] = month.split('-').map(Number);
    const date = new Date(Date.UTC(year, mon - 1 + delta, 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

const STATUS_STYLE: Record<string, string> = {
    draft: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800/60 dark:text-slate-300 dark:border-slate-700',
    submitted: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900',
    approved: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-900',
    rejected: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900',
    paid: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900',
};

export function StatusBadge({ status }: { status: string }) {
    return <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold capitalize', STATUS_STYLE[status] || STATUS_STYLE.draft)}>
        <span aria-hidden className="size-1.5 rounded-full bg-current opacity-70" />{status}
    </span>;
}

function Banner({ tone, children }: { tone: 'error' | 'info'; children: ReactNode }) {
    const Icon = tone === 'error' ? AlertCircle : CheckCircle2;
    return <div role={tone === 'error' ? 'alert' : 'status'} className={cn('flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] border px-4 py-2.5 text-sm',
        tone === 'error' ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
            : 'border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-300')}>
        <Icon className="size-4 shrink-0" />{children}
    </div>;
}

function EmptyState({ title, hint }: { title: string; hint?: string }) {
    return <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
        <span className="grid size-11 place-items-center rounded-full bg-surface-elevated text-text-secondary"><Inbox className="size-5" /></span>
        <p className="font-semibold text-text-primary">{title}</p>
        {hint && <p className="max-w-sm text-sm text-text-secondary">{hint}</p>}
    </div>;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not update the reimbursement claim.');
    return data;
}

function ExpenseTable({ rows, properties, orgId, claim, update, remove, attachBill, emptyHint }: {
    rows: DraftRow[]; properties: PropertyOption[]; orgId: string; claim?: Claim;
    update?: <K extends keyof Expense>(key: string, field: K, value: Expense[K]) => void;
    remove?: (key: string) => void;
    attachBill?: (key: string, file: File | null) => void;
    emptyHint?: string;
}) {
    const savedBills = new Set(claim?.expenses.map(expense => expense.bill_upload_id));
    const columns = remove ? 8 : 7;
    return <div className="overflow-hidden rounded-[var(--radius-md)] border border-border bg-surface">
        <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] text-left text-sm">
                <thead className="border-b border-border bg-surface-elevated"><tr>
                    {expenseColumns.map(label => <th key={label} scope="col" className={cn(thClass, label === 'Amount' && 'text-right')}>{label}</th>)}
                    <th scope="col" className={thClass}>Bill</th>
                    {remove && <th scope="col" className="w-10"><span className="sr-only">Remove</span></th>}
                </tr></thead>
                <tbody className="divide-y divide-border">
                    {rows.map((row, index) => {
                        const label = (name: string) => `${name}, row ${index + 1}`;
                        const billUrl = claim && row.bill_upload_id && savedBills.has(row.bill_upload_id)
                            ? `${endpoint}?${new URLSearchParams({ org_id: orgId, claim_id: claim.id, bill_id: row.bill_upload_id })}`
                            : row.receipt_url;
                        const billName = row.bill_file_name || 'View bill';
                        const hasBill = Boolean(billUrl || row.bill_upload_id);
                        const billChip = hasBill && <span className="inline-flex max-w-48 items-center gap-1.5 rounded-full border border-border bg-surface-elevated py-0.5 pl-2 pr-1 text-xs">
                            <Paperclip className="size-3.5 shrink-0 text-primary" />
                            {billUrl
                                ? <a className="truncate font-medium text-primary hover:underline" title={billName} href={billUrl} target="_blank" rel="noreferrer">{billName}</a>
                                : <span className="truncate" title={billName}>{billName}</span>}
                            {attachBill && <button type="button" aria-label={label('Remove bill')} title="Remove bill" className="grid size-5 shrink-0 place-items-center rounded-full text-text-secondary hover:bg-surface hover:text-rose-600" onClick={() => attachBill(row.key, null)}><X className="size-3" /></button>}
                        </span>;
                        return update ? <tr key={row.key} className="align-middle transition-colors hover:bg-surface-elevated/50 [&>td]:px-1.5 [&>td]:py-1.5">
                            <td className="w-36 !pl-3"><Input aria-label={label('Date')} className={compactField} type="date" value={row.expense_date} onChange={event => update(row.key, 'expense_date', event.target.value)} /></td>
                            <td className="min-w-44"><Input aria-label={label('Expense')} placeholder="e.g. Cab to site" className={compactField} value={row.title} onChange={event => update(row.key, 'title', event.target.value)} /></td>
                            <td className="w-40"><select aria-label={label('Category')} className={cn(inputClassName, compactField)} value={row.category} onChange={event => update(row.key, 'category', event.target.value as Expense['category'])}>
                                {Object.entries(categories).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                            </select></td>
                            <td className="w-32"><div className="relative">
                                <span aria-hidden className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-text-secondary">₹</span>
                                <Input aria-label={label('Amount')} placeholder="0.00" className={cn(compactField, 'pl-5 text-right tabular-nums')} inputMode="decimal" value={row.amount} onChange={event => update(row.key, 'amount', event.target.value)} />
                            </div></td>
                            <td className="w-44"><select aria-label={label('Property')} className={cn(inputClassName, compactField)} value={row.property_id || ''} onChange={event => update(row.key, 'property_id', event.target.value || null)}>
                                <option value="">None</option>
                                {row.property_id && !properties.some(p => p.id === row.property_id) && <option value={row.property_id}>Unavailable property</option>}
                                {properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
                            </select></td>
                            <td className="min-w-40"><Input aria-label={label('Notes')} placeholder="Optional" className={compactField} value={row.description} onChange={event => update(row.key, 'description', event.target.value)} /></td>
                            <td className="min-w-40">
                                {billChip || (attachBill && <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-dashed border-border px-2.5 text-xs font-medium text-text-secondary transition-colors hover:border-primary hover:text-primary focus-within:ring-2 focus-within:ring-primary">
                                    <UploadIcon className="size-3.5" /> Upload bill
                                    <input aria-label={label('Upload bill')} className="sr-only" type="file" accept={billTypes} onChange={event => {
                                        const file = event.target.files?.[0];
                                        event.target.value = '';
                                        if (file) attachBill(row.key, file);
                                    }} />
                                </label>)}
                            </td>
                            {remove && <td className="w-10 !pr-3"><Button variant="ghost" size="sm" type="button" className="px-2 hover:text-rose-600" aria-label={label('Remove expense')} title="Remove expense" onClick={() => remove(row.key)}><Trash2 className="size-4" /></Button></td>}
                        </tr> : <tr key={row.key} className="transition-colors hover:bg-surface-elevated/50 [&>td]:px-3 [&>td]:py-2.5">
                            <td className="whitespace-nowrap text-text-secondary">{dayLabel(row.expense_date)}</td>
                            <td className="font-medium text-text-primary">{row.title}</td>
                            <td><span className="rounded-full bg-surface-elevated px-2 py-0.5 text-xs text-text-secondary">{categories[row.category]}</span></td>
                            <td className="whitespace-nowrap text-right font-semibold tabular-nums">{inr(Number(row.amount))}</td>
                            <td className="text-text-secondary">{properties.find(property => property.id === row.property_id)?.name || (row.property_id ? 'Unavailable property' : '—')}</td>
                            <td className="whitespace-pre-wrap text-text-secondary">{row.description || '—'}</td>
                            <td>{(billChip || row.documents?.length) ?<div className="flex flex-col items-start gap-1">
                                {billChip}
                                {claim && row.documents?.map(document => <span key={document.id} className="inline-flex max-w-48 items-center gap-1.5 rounded-full border border-border bg-surface-elevated py-0.5 pl-2 pr-2 text-xs">
                                    <Paperclip className="size-3.5 shrink-0 text-primary" />
                                    <a className="truncate font-medium text-primary hover:underline" title={`${document.name} (uploaded on request)`} target="_blank" rel="noreferrer"
                                        href={`${endpoint}?${new URLSearchParams({ org_id: orgId, claim_id: claim.id, bill_id: document.id })}`}>{document.name}</a>
                                </span>)}
                            </div> : <span className="text-text-secondary">—</span>}</td>
                        </tr>;
                    })}
                    {rows.length === 0 && <tr><td colSpan={columns}><EmptyState title="No expenses yet" hint={emptyHint} /></td></tr>}
                </tbody>
            </table>
        </div>
    </div>;
}

type Loaded = { claims: ListedClaim[]; properties: PropertyOption[]; managers?: ManagerOption[]; route?: RoutePreview | null; can_configure?: boolean; can_view_all?: boolean; can_manage_visibility?: boolean };
type Open = { kind: 'claim'; id: string; fallback: ListedClaim } | { kind: 'edit'; month: string } | null;
type MineFilter = 'all' | 'review' | 'draft' | 'paid' | 'rejected';
type TeamFilter = 'waiting' | 'all';
const SUBTITLE: Record<Tab, string> = {
    mine: 'Your expense claims and where each one is right now.',
    team: 'Claims that reach a step you approve, or that you pay.',
    all: 'Every submitted claim in your organization.',
    setup: 'Decide who approves claims, step by step, for each property.',
    visibility: 'Manage which employee claims each role or person can open.',
};
const BACK_LABEL: Record<Tab, string> = { mine: 'My requests', team: 'To approve', all: 'All claims', setup: 'Approval setup', visibility: 'Claim visibility' };
const sum = (claims: ListedClaim[]) => claims.reduce((value, item) => value + claimTotal(item), 0);
const byMonth = (a: ListedClaim, b: ListedClaim) => b.month.localeCompare(a.month);

function SummaryTile({ label, value, note }: { label: string; value: string; note: string }) {
    return <div className={cn(styles.panel, 'px-5 py-4')}>
        <p className="text-xs font-medium text-text-secondary">{label}</p>
        <p className="mt-1.5 text-[26px] leading-tight font-bold tabular-nums text-text-primary">{value}</p>
        <p className="mt-1.5 text-xs text-[var(--reimb-quiet)]">{note}</p>
    </div>;
}

/** One-line banner at the top of an open claim saying where it is and what happens next. */
function StatusBanner({ claim, own }: { claim: ListedClaim; own: boolean }) {
    const steps = claim.approval_steps ?? [];
    const current = claim.current_step ?? 0;
    const step = steps[current];
    const after = steps.slice(current + 1).map(item => item.name);
    const tone = { submitted: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200',
        approved: 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200',
        rejected: 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200',
        paid: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200',
        draft: 'border-border bg-surface-elevated text-text-primary' }[claim.status];
    const Icon = claim.status === 'rejected' ? XCircle : claim.status === 'paid' ? CheckCircle2 : claim.status === 'approved' ? Banknote : Clock;
    let text: ReactNode;
    if (claim.status === 'submitted' && claim.expense_evidence_requests?.some(item => !item.response)) {
        text = own ? 'Your approver asked for supporting documents. Read the notes and upload the requested files below.'
            : 'This step is waiting for the submitter to upload the requested documents.';
    } else if (claim.status === 'submitted') {
        const hasApprovers = !!step?.approvers?.length;
        text = <><strong>Waiting for {hasApprovers ? <People people={step?.approvers} joiner=" or " /> : step?.name || 'approval'}</strong>{hasApprovers && step ? ` (${step.name})` : ''}, step {current + 1} of {steps.length || 1}.
            {' '}{after.length ? `After that it goes to ${after.join(', then ')}, then payment.` : 'After that it goes for payment.'}
            {own && ' You can’t edit it while it’s in review.'}</>;
    } else if (claim.status === 'approved') {
        text = <><strong>All approval steps are done.</strong> Waiting for {claim.payers?.length ? <People people={claim.payers} joiner=" or " /> : 'Accounts'} to transfer the money and mark it paid.</>;
    } else if (claim.status === 'rejected') {
        const now = whereNow(claim);
        text = <><strong>{now.main}.</strong>{claim.rejection_reason ? ` Reason: ${claim.rejection_reason}` : ''}</>;
    } else if (claim.status === 'paid') {
        text = <><strong>Paid{claim.paid_by_user?.full_name ? <> by <PersonIdentity userId={claim.paid_by_user.id} name={claim.paid_by_user.full_name} /></> : ''}</strong>{claim.paid_at ? ` on ${day(claim.paid_at)}` : ''}.</>;
    } else text = <>This claim is still a draft and has not been sent for approval.</>;
    return <div role="status" className={cn('flex items-start gap-3 rounded-[12px] border px-5 py-3.5 text-sm', tone)}>
        <Icon className="mt-0.5 size-5 shrink-0" /><p className="min-w-0 flex-1">{text}</p>
    </div>;
}

export default function MonthlyReimbursements({ orgId }: { orgId: string }) {
    const searchParams = useSearchParams();
    const [tab, setTab] = useState<Tab>('mine');
    const [open, setOpen] = useState<Open>(null);
    // A notification link (?claim_id=…) opens that claim: first among the user's own, then To approve, then All claims.
    const focusParam = searchParams?.get('claim_id') ?? null;
    const focusClaimId = focusParam && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(focusParam) ? focusParam : null;
    const focusState = useRef<'pending' | 'done'>(focusClaimId ? 'pending' : 'done');
    const [currentMonth] = useState(() => pettyCashToday().slice(0, 7));
    const editMonth = open?.kind === 'edit' ? open.month : null;

    // Lists
    const [claims, setClaims] = useState<ListedClaim[]>([]);
    const [listProperties, setListProperties] = useState<PropertyOption[]>([]);
    const [isAdmin, setIsAdmin] = useState(false);
    const [canViewAll, setCanViewAll] = useState(false);
    const [canManageVisibility, setCanManageVisibility] = useState(false);
    const [waitingOnMe, setWaitingOnMe] = useState(0);
    const [loadedKey, setLoadedKey] = useState('');
    const [mineFilter, setMineFilter] = useState<MineFilter>('all');
    const [teamFilter, setTeamFilter] = useState<TeamFilter>('waiting');
    const [allFilter, setAllFilter] = useState<MineFilter>('all');

    // Editor
    const [rows, setRows] = useState<DraftRow[]>([]);
    const [draftClaim, setDraftClaim] = useState<ListedClaim | undefined>();
    const [properties, setProperties] = useState<PropertyOption[]>([]);
    const [managers, setManagers] = useState<ManagerOption[]>([]);
    const [managerId, setManagerId] = useState('');
    const [route, setRoute] = useState<RoutePreview | null>(null);
    const [editorKey, setEditorKey] = useState('');
    const [showPaste, setShowPaste] = useState(false);

    const [reload, setReload] = useState(0);
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');

    const listKey = `${orgId}:${tab}:${reload}`;
    const listReady = loadedKey === listKey;
    const editKey = `${orgId}:${editMonth}:${reload}`;
    const editorReady = editorKey === editKey;
    const hasManagerStep = !route || route.steps.some(step => step.type === 'manager');

    useEffect(() => {
        if (!orgId || tab === 'setup' || editMonth) return;
        const controller = new AbortController();
        const query = new URLSearchParams({ org_id: orgId, tab: tab === 'mine' || tab === 'visibility' ? 'history' : tab });
        void api<Loaded>(`${endpoint}?${query}`, { signal: controller.signal, cache: 'no-store' })
            .then(data => {
                if (controller.signal.aborted) return;
                const list = [...data.claims].sort(byMonth);
                setClaims(list);
                setListProperties(data.properties);
                setIsAdmin(Boolean(data.can_configure));
                setCanViewAll(Boolean(data.can_view_all));
                setCanManageVisibility(Boolean(data.can_manage_visibility));
                if (tab === 'team') setWaitingOnMe(list.filter(item => item.my_turn || item.can_pay).length);
                setLoadedKey(listKey);
                if (focusState.current === 'pending') {
                    const found = list.find(item => item.id === focusClaimId);
                    if (found) {
                        focusState.current = 'done';
                        setOpen(tab === 'mine' && found.status === 'draft' ? { kind: 'edit', month: found.month.slice(0, 7) } : { kind: 'claim', id: found.id, fallback: found });
                    } else if (tab === 'mine') setTab('team');
                    else if (tab === 'team' && data.can_view_all) setTab('all');
                    else focusState.current = 'done';
                }
            })
            .catch(err => { if (!controller.signal.aborted) setError(err.message); });
        return () => controller.abort();
    }, [orgId, tab, editMonth, listKey, focusClaimId]);

    useEffect(() => {
        if (!orgId || !editMonth) return;
        const controller = new AbortController();
        const query = new URLSearchParams({ org_id: orgId, month: editMonth, tab: 'mine' });
        void api<Loaded>(`${endpoint}?${query}`, { signal: controller.signal, cache: 'no-store' })
            .then(data => {
                if (controller.signal.aborted) return;
                const saved = data.claims[0];
                const options = data.managers ?? [];
                setDraftClaim(saved);
                setRows((saved?.expenses ?? []).map(withKey));
                setProperties(data.properties);
                setManagers(options);
                setManagerId(saved?.manager_id || options.find(option => option.is_default)?.id || '');
                setRoute(data.route ?? null);
                setIsAdmin(Boolean(data.can_configure));
                setCanViewAll(Boolean(data.can_view_all));
                setCanManageVisibility(Boolean(data.can_manage_visibility));
                setDirty(false);
                setEditorKey(editKey);
            })
            .catch(err => { if (!controller.signal.aborted) setError(err.message); });
        return () => controller.abort();
    }, [orgId, editMonth, editKey]);

    // How many claims wait on this user, for the "To approve" badge.
    useEffect(() => {
        if (!orgId) return;
        const controller = new AbortController();
        void api<Loaded>(`${endpoint}?${new URLSearchParams({ org_id: orgId, tab: 'team' })}`, { signal: controller.signal, cache: 'no-store' })
            .then(data => { if (!controller.signal.aborted) setWaitingOnMe(data.claims.filter(item => item.my_turn || item.can_pay).length); })
            .catch(() => undefined);
        return () => controller.abort();
    }, [orgId, reload]);

    useEffect(() => {
        if (!dirty) return;
        const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);

    function navigate(change: () => void) {
        if (dirty && !window.confirm('Discard your unsaved expense edits?')) return;
        setError('');
        setMessage('');
        setShowPaste(false);
        setDirty(false);
        change();
        window.scrollTo({ top: 0 });
    }

    async function run(action: () => Promise<void>) {
        setBusy(true);
        setError('');
        setMessage('');
        try { await action(); }
        catch (err) {
            setMessage('');
            setError(err instanceof Error ? err.message : 'Could not save the claim.');
        }
        finally { setBusy(false); }
    }

    function save(action: 'save' | 'submit') {
        if (!editMonth) return;
        void run(async () => {
            const data = await api<{ claim: ListedClaim }>(endpoint, pcJson({ organization_id: orgId, month: editMonth, action, revision: draftClaim?.revision ?? null, expenses: rows, manager_id: action === 'submit' && hasManagerStep ? managerId || null : null }));
            setShowPaste(false);
            setDirty(false);
            if (action === 'submit') {
                setOpen({ kind: 'claim', id: data.claim.id, fallback: data.claim });
                setReload(value => value + 1);
                window.scrollTo({ top: 0 });
                setMessage('Claim submitted. The first approver has been notified. You can follow each step below.');
            } else {
                setDraftClaim(data.claim);
                setRows(data.claim.expenses.map(withKey));
                setMessage('Draft saved.');
            }
        });
    }

    function decide(selected: ListedClaim, action: 'approve' | 'reject' | 'mark_paid', reason?: string) {
        void run(async () => {
            const result = await api<{ status?: string }>(endpoint, pcJson({ organization_id: orgId, id: selected.id, revision: selected.revision, action, rejection_reason: reason }, 'PATCH'));
            setMessage(action === 'reject' ? 'Claim rejected. The employee will be told why.'
                : action === 'mark_paid' ? 'Claim marked paid. The employee will be notified.'
                    : result.status === 'approved' ? 'Approved. All approval steps are done, so it now goes for payment.'
                        : 'Approved. It has moved to the next approval step.');
            setReload(value => value + 1);
        });
    }

    function changeEvidence(claim: ListedClaim, change: EvidenceChange) {
        void run(async () => {
            await api(endpoint, pcJson({ organization_id: orgId, id: claim.id, revision: claim.revision, ...change }, 'PATCH'));
            setMessage(change.action === 'request_evidence' ? 'Document request sent.' : 'Documents submitted for review.');
            setReload(value => value + 1);
        });
    }

    async function uploadBill(file: File) {
        if (!file.size || file.size > MAX_BILL_BYTES) throw new Error('Choose a PDF or photo up to 4 MB.');
        const form = new FormData();
        form.append('file', file);
        const query = new URLSearchParams({ org_id: orgId, for: 'reimbursement' });
        return api<Upload>(`/api/petty-cash/upload?${query}`, { method: 'POST', body: form });
    }

    function attachBill(key: string, file: File | null) {
        const updateBill = (upload?: Upload) => {
            setRows(current => current.map(row => row.key === key ? {
                ...row, bill_upload_id: upload?.upload_id ?? null, bill_file_name: upload?.file_name, receipt_url: undefined,
            } : row));
            setDirty(true);
        };
        if (!file) { updateBill(); return; }
        void run(async () => {
            setMessage('Uploading bill…');
            updateBill(await uploadBill(file));
            setMessage('Bill attached. Save the draft to keep it with this expense.');
        });
    }

    function copy(expenses: Expense[], options: PropertyOption[]) {
        void run(async () => {
            await navigator.clipboard.writeText(copyExpenses(expenses, options));
            setMessage('Expenses copied for Excel.');
        });
    }

    const switchTab = (next: Tab) => { if (tab !== next || open) navigate(() => { setTab(next); setOpen(null); }); };
    const openClaim = (item: ListedClaim) => navigate(() => setOpen(tab === 'mine' && item.status === 'draft'
        ? { kind: 'edit', month: item.month.slice(0, 7) } : { kind: 'claim', id: item.id, fallback: item }));
    const newClaim = () => {
        const current = claims.find(item => item.month.startsWith(currentMonth));
        navigate(() => { setTab('mine'); setOpen({ kind: 'edit', month: !current || current.status === 'draft' ? currentMonth : shiftMonth(currentMonth, 1) }); });
    };
    const changeMonth = (next: string) => {
        if (next !== editMonth && monthSchema.safeParse(next).success) navigate(() => setOpen({ kind: 'edit', month: next }));
    };
    const backToList = () => navigate(() => setOpen(null));

    const mineCounts = useMemo(() => ({
        review: claims.filter(item => item.status === 'submitted'),
        approved: claims.filter(item => item.status === 'approved'),
        paid: claims.filter(item => item.status === 'paid' && (item.paid_at ?? item.month).startsWith(currentMonth.slice(0, 4))),
        action: claims.filter(item => item.status === 'draft' || item.status === 'rejected' ||
            (item.status === 'submitted' && item.expense_evidence_requests?.some(request => !request.response))),
    }), [claims, currentMonth]);

    const tabButton = (value: Tab, text: string, badge?: number) => <button type="button" role="tab" aria-selected={tab === value} disabled={busy} onClick={() => switchTab(value)}
        className={cn('inline-flex items-center gap-1.5 rounded-[9px] px-4 py-[9px] text-sm transition-colors disabled:opacity-60',
            tab === value ? 'bg-surface font-bold text-primary shadow-[0_1px_2px_rgba(15,23,42,0.08)]' : 'font-semibold text-text-secondary hover:text-text-primary')}>{text}
        {Boolean(badge) && <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-[10px] bg-[#B45309] px-1.5 text-[11px] font-bold text-white">{badge}</span>}</button>;

    const loading = orgId
        ? <div className="space-y-5"><SkeletonTiles /><div className={cn(styles.panel, 'overflow-hidden')}><SkeletonList rows={5} columns={6} label="Loading claims…" /></div></div>
        : <div role="status" className={cn(styles.panel, 'p-6 text-sm text-text-secondary')}>Select an organization to see claims.</div>;

    let body: ReactNode;
    if (tab === 'setup') body = <ReimbursementApprovalSetup orgId={orgId} />;
    else if (tab === 'visibility') body = <ReimbursementClaimVisibility key={orgId} orgId={orgId} onSaved={() => setReload(value => value + 1)} />;
    else if (open?.kind === 'edit') body = !editorReady ? (!error && loading) : renderEditor(open.month);
    else if (open?.kind === 'claim') body = renderDetail(claims.find(item => item.id === open.id) ?? open.fallback);
    else body = !listReady ? (!error && loading) : renderList();

    return <section aria-label="Monthly reimbursement claims" className="@container space-y-5">
        {!open && <>
            <header className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-[-0.02em] text-[var(--reimb-heading)]">Reimbursements</h1>
                    <p className="mt-1 text-sm text-text-secondary">{SUBTITLE[tab]}</p>
                </div>
                {tab === 'mine' && <Button type="button" className="h-11 rounded-[10px] px-[18px] font-bold" disabled={busy || !orgId} onClick={newClaim}><Plus className="mr-2 size-4" strokeWidth={2.5} /> New claim</Button>}
            </header>
            <div role="tablist" aria-label="Claim view" className="inline-flex flex-wrap gap-1 rounded-[12px] bg-[var(--reimb-tabs)] p-1">
                {tabButton('mine', 'My requests')}
                {tabButton('team', 'To approve', waitingOnMe)}
                {canViewAll && tabButton('all', 'All claims')}
                {isAdmin && tabButton('setup', 'Approval setup')}
                {canManageVisibility && tabButton('visibility', 'Claim visibility')}
            </div>
        </>}

        {error && <Banner tone="error"><span className="flex-1">{error}</span><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => navigate(() => setReload(value => value + 1))}>Reload</Button></Banner>}
        {message && <Banner tone="info">{message}</Banner>}
        {body}
    </section>;

    function renderList() {
        if (tab === 'mine') {
            const filtered = claims.filter(item => mineFilter === 'all' ? true
                : mineFilter === 'review' ? item.status === 'submitted' || item.status === 'approved' : item.status === mineFilter);
            return <>
                <div className="grid gap-4 @xl:grid-cols-2 @5xl:grid-cols-4">
                    <SummaryTile label="In review" value={inr(sum(mineCounts.review))} note={`${mineCounts.review.length} ${mineCounts.review.length === 1 ? 'claim' : 'claims'} waiting for approval`} />
                    <SummaryTile label="Approved, not paid yet" value={inr(sum(mineCounts.approved))} note={`${mineCounts.approved.length} ${mineCounts.approved.length === 1 ? 'claim' : 'claims'} waiting for payment`} />
                    <SummaryTile label={`Paid in ${currentMonth.slice(0, 4)}`} value={inr(sum(mineCounts.paid))} note={`${mineCounts.paid.length} ${mineCounts.paid.length === 1 ? 'claim' : 'claims'} paid`} />
                    <SummaryTile label="Needs your action" value={String(mineCounts.action.length)} note={mineCounts.action.length ? 'Drafts, rejected claims or requested documents' : 'Nothing pending'} />
                </div>
                <div className={cn(styles.panel, 'overflow-hidden')}>
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--reimb-divider)] px-5 py-4">
                        <h2 className="text-base font-semibold text-text-primary">All my claims</h2>
                        <FilterChips value={mineFilter} onChange={setMineFilter} options={[['all', 'All'], ['review', 'In review'], ['draft', 'Drafts'], ['paid', 'Paid'], ['rejected', 'Rejected']]} />
                    </div>
                    {filtered.length ? <MyClaimsTable claims={filtered} onOpen={openClaim} />
                        : <EmptyState title={claims.length ? 'No claims match this filter' : 'No claims yet'} hint={claims.length ? undefined : 'Click "New claim" to add this month’s expenses and send them for approval.'} />}
                    {claims.length > 0 && <p className="border-t border-[var(--reimb-divider)] px-5 py-3 text-xs text-text-secondary">One claim per month. Open a claim to see its expenses, bills and approval steps.</p>}
                </div>
            </>;
        }
        const filter = tab === 'team' ? teamFilter : allFilter;
        const filtered = claims.filter(item => tab === 'team'
            ? (teamFilter === 'all' || item.my_turn || item.can_pay)
            : allFilter === 'all' ? true : allFilter === 'review' ? item.status === 'submitted' || item.status === 'approved' : item.status === allFilter);
        return <>
            <div className={cn(styles.panel, 'overflow-hidden')}>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--reimb-divider)] px-5 py-4">
                    <h2 className="text-base font-semibold text-text-primary">{tab === 'team' ? (filter === 'waiting' ? 'Waiting on you' : 'Claims you approve or pay') : 'Every submitted claim'} <span className="font-medium text-text-secondary">· {filtered.length}</span></h2>
                    {tab === 'team'
                        ? <FilterChips value={teamFilter} onChange={setTeamFilter} options={[['waiting', 'Waiting on me'], ['all', 'All']]} />
                        : <FilterChips value={allFilter} onChange={setAllFilter} options={[['all', 'All'], ['review', 'In review'], ['paid', 'Paid'], ['rejected', 'Rejected']]} />}
                </div>
                {filtered.length ? <TeamClaimsTable claims={filtered} onOpen={openClaim} />
                    : <EmptyState title={tab === 'team' ? (filter === 'waiting' ? 'Nothing is waiting on you' : 'No claims yet') : 'No claims yet'}
                        hint={tab === 'team' ? 'Claims that reach a step you approve, or that you pay, show up here.' : undefined} />}
                {filtered.length > 0 && <p className="border-t border-[var(--reimb-divider)] px-5 py-3 text-xs text-text-secondary">{tab === 'team'
                    ? 'Open a claim to see its expenses and bills, then approve or reject your step. Approving sends it to the next step automatically.'
                    : 'Open a claim to see its expenses and approval steps.'}</p>}
            </div>
        </>;
    }

    function renderDetail(claim: ListedClaim) {
        const own = tab === 'mine';
        // Documents uploaded on request also show in the expense's Bill column, not only under Supporting documents.
        const rowsOf = claim.expenses.map((expense, index) => ({
            ...expense, key: `${claim.id}-${index}`,
            documents: (claim.expense_evidence_requests ?? []).flatMap(item => item.expense_index === index && item.response
                && item.response.bill_upload_id !== expense.bill_upload_id
                ? [{ id: item.response.bill_upload_id, name: item.response.bill_file_name }] : []),
        }));
        const decision = !own && (claim.my_turn || claim.can_pay);
        return <>
            <BackLink label={BACK_LABEL[tab]} onClick={backToList} />
            <header className="flex flex-wrap items-end justify-between gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h2 className="text-2xl font-extrabold tracking-tight text-text-primary">{own ? `${claimMonthLabel(claim.month)} claim` : <><PersonIdentity userId={claim.requester_id} name={claim.requester?.full_name || 'Employee'} /> · {claimMonthLabel(claim.month)}</>}</h2>
                        <StatusChip status={claim.status} className="px-3 py-1 text-[13px]" />
                    </div>
                    <p className="mt-1 text-sm text-text-secondary">
                        <span className="font-mono">{claimRef(claim.month, claim.id)}</span>
                        {claim.submitted_at && ` · Submitted ${day(claim.submitted_at)}`}
                        {claim.property?.name && ` · ${claim.property.name}`}
                    </p>
                </div>
                <div className="text-right">
                    <p className="text-xs font-semibold text-text-secondary">Total claimed</p>
                    <p className="text-3xl font-extrabold tabular-nums text-text-primary">{inr(claimTotal(claim))}</p>
                </div>
            </header>
            <StatusBanner claim={claim} own={own} />
            <div className="grid items-start gap-5 @6xl:grid-cols-[minmax(0,1fr)_340px]">
                <section aria-label="Expenses" className="min-w-0 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <h3 className="text-base font-bold text-text-primary">Expenses in this claim <span className="font-medium text-text-secondary">· {claim.expenses.length}</span></h3>
                        <Button type="button" size="sm" variant="solid" disabled={busy || !claim.expenses.length} onClick={() => copy(claim.expenses, listProperties)}><Copy className="mr-1 size-4" /> Copy for Excel</Button>
                    </div>
                    <ExpenseTable rows={rowsOf} properties={listProperties} orgId={orgId} claim={claim} />
                    <p className="text-right text-sm text-text-secondary">{claim.expenses.length} {claim.expenses.length === 1 ? 'expense' : 'expenses'} · <span className="text-base font-bold tabular-nums text-text-primary">{inr(claimTotal(claim))}</span></p>
                    <ExpenseEvidence key={`${claim.id}:${claim.revision}`} claim={claim} own={own} canRequest={!own && Boolean(claim.my_turn)} busy={busy} orgId={orgId}
                        onAction={change => changeEvidence(claim, change)} onUpload={(file, onUploaded) => void run(async () => onUploaded(await uploadBill(file)))} />
                </section>
                <div className="space-y-4">
                    {decision && <DecisionPanel key={`${claim.id}:${claim.revision}`} claim={claim} busy={busy} onDecide={decide} />}
                    <aside aria-label="Approval progress" className={cn(styles.panel, 'p-5')}>
                        <h3 className="mb-4 text-base font-bold text-text-primary">Approval progress</h3>
                        <ApprovalTracker claim={claim} viewerId={own ? claim.requester_id : undefined} />
                    </aside>
                </div>
            </div>
        </>;
    }

    function renderEditor(month: string) {
        const amount = total(rows);
        if (draftClaim && draftClaim.status !== 'draft') {
            const submitted = draftClaim;
            return <>
                <BackLink label="My requests" onClick={backToList} />
                <div className={cn(styles.panel, 'space-y-4 p-6')}>
                    <MonthPicker month={month} busy={busy} onChange={changeMonth} />
                    <p className="text-sm text-text-primary">You already sent your <strong>{monthLabel(month)}</strong> claim ({inr(claimTotal(submitted))}). It is <StatusChip status={submitted.status} />. Choose another month, or open it to see where it is.</p>
                    <Button type="button" onClick={() => navigate(() => setOpen({ kind: 'claim', id: submitted.id, fallback: submitted }))}>Open {monthLabel(month)} claim</Button>
                </div>
            </>;
        }
        return <fieldset disabled={busy} className="min-w-0 space-y-5">
            <legend className="sr-only">{monthLabel(month)} expense claim</legend>
            <BackLink label="My requests" onClick={backToList} />
            <header className="flex flex-wrap items-end justify-between gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h2 className="text-2xl font-extrabold tracking-tight text-text-primary">{draftClaim ? `${monthLabel(month)} claim` : 'New claim'}</h2>
                        <StatusChip status="draft" className="px-3 py-1 text-[13px]" />
                        {dirty && <span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">Unsaved edits</span>}
                    </div>
                    <p className="mt-1 text-sm text-text-secondary">Add this month’s expenses, attach bills, then submit once for approval.</p>
                </div>
                <MonthPicker month={month} busy={busy} onChange={changeMonth} />
            </header>

            <section aria-label="Expenses" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        <Button type="button" size="sm" onClick={() => {
                            const today = pettyCashToday();
                            setRows(current => [...current, withKey({ expense_date: today.startsWith(month) ? today : '', title: '', category: 'travel', amount: '', property_id: null, description: '' })]);
                            setDirty(true);
                        }} disabled={rows.length >= 500}><Plus className="mr-1 size-4" /> Add expense</Button>
                        <Button type="button" size="sm" variant="solid" aria-expanded={showPaste} onClick={() => setShowPaste(current => !current)}><Clipboard className="mr-1 size-4" /> Paste from Excel</Button>
                        <Button type="button" size="sm" variant="solid" disabled={rows.length === 0} onClick={() => copy(rows, properties)}><Copy className="mr-1 size-4" /> Copy for Excel</Button>
                    </div>
                    <p className="flex items-center gap-1 text-xs text-text-secondary"><Paperclip className="size-3.5" /> Bills: PDF or photo, up to 4 MB each</p>
                </div>
                {showPaste && <label className="grid gap-2 rounded-[var(--radius-md)] border border-dashed border-primary/40 bg-primary/5 p-3 text-sm">
                    <span><span className="font-semibold">Paste from Excel.</span> <span className="text-text-secondary">Copy the columns from Date through Notes. Dates can be YYYY-MM-DD or DD/MM/YYYY. Upload bills on their rows afterwards.</span></span>
                    <textarea rows={2} className={cn(inputClassName, 'h-auto')} placeholder="Click here and press Ctrl+V" onPaste={event => {
                        event.preventDefault();
                        setError('');
                        setMessage('');
                        try {
                            const pasted = pasteExpenses(event.clipboardData.getData('text/plain'), properties);
                            if (!pasted.length) throw new Error('No expense rows found in the clipboard.');
                            if (rows.length + pasted.length > 500) throw new Error('A claim can hold up to 500 expenses.');
                            setRows(current => [...current, ...pasted.map(withKey)]);
                            setDirty(true);
                            setShowPaste(false);
                        } catch (err) { setError(err instanceof Error ? err.message : 'Could not paste expense rows.'); }
                    }} />
                </label>}
                <ExpenseTable rows={rows} properties={properties} orgId={orgId} claim={draftClaim} attachBill={attachBill}
                    emptyHint="Add an expense or paste rows from Excel to start this month’s claim."
                    update={(key, field, value) => {
                        setRows(current => current.map(row => row.key === key ? { ...row, [field]: value } : row));
                        setDirty(true);
                    }} remove={key => { setRows(current => current.filter(row => row.key !== key)); setDirty(true); }} />
                <p className="text-right text-sm text-text-secondary">{rows.length} {rows.length === 1 ? 'expense' : 'expenses'} · <span className="text-lg font-bold tabular-nums text-text-primary">{inr(amount)}</span></p>
            </section>

            <section aria-label="Submit for approval" className={cn(styles.panel, 'space-y-4 !border-2 !border-primary p-5')}>
                <div>
                    <h3 className="text-lg font-extrabold text-text-primary">Who will approve this claim</h3>
                    {route && <p className="mt-1 text-sm text-text-secondary">{routeSourceText(route)}</p>}
                </div>
                {route && <ol className="grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3">
                    {route.steps.map((step, index) => <li key={index} className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border p-4">
                        <span className="text-xs font-bold tracking-wide text-primary">STEP {index + 1}</span>
                        <span className="text-[15px] font-bold text-text-primary">{step.name}</span>
                        {step.type === 'manager'
                            ? <label className="grid gap-1 text-xs text-text-secondary">Approver
                                <select className={cn(inputClassName, 'h-11 text-sm')} value={managerId} required onChange={event => setManagerId(event.target.value)}>
                                    <option value="" disabled>Choose a manager</option>
                                    {managers.map(option => <option key={option.id} value={option.id}>{option.full_name}{option.is_default ? ' (your manager)' : ''}</option>)}
                                </select>
                                <span>{managers.some(option => option.is_default) ? 'Your reporting manager from HR. Change it only if someone else should approve.' : 'HR hasn’t set your reporting manager, so choose who approves.'}</span>
                            </label>
                            : <span className="text-[13px] text-text-secondary">{step.people.length > 1 ? 'Any one of ' : ''}{step.people.length ? <People people={step.people} /> : 'Not assigned yet'}</span>}
                    </li>)}
                    <li className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-surface-elevated p-4">
                        <span className="text-xs font-bold tracking-wide text-text-secondary">THEN</span>
                        <span className="text-[15px] font-bold text-text-primary">Payment</span>
                        <span className="text-[13px] text-text-secondary">{route.payers.length ? <People people={route.payers} joiner=" or " /> : 'The Accounts team'} transfers the money and marks it paid</span>
                    </li>
                </ol>}
                <div className="flex flex-wrap items-center justify-end gap-2">
                    {dirty && <span className="mr-auto text-xs text-text-secondary">Unsaved edits are saved when you submit.</span>}
                    <Button type="button" variant="solid" className="h-11" disabled={!dirty} onClick={() => save('save')}>Save draft</Button>
                    <Button type="button" className="h-11 px-5" disabled={rows.length === 0 || (hasManagerStep && !managerId)} title={hasManagerStep && !managerId ? 'Choose who approves first' : undefined}
                        onClick={() => save('submit')}><Send className="mr-1.5 size-4" /> Submit {inr(amount)} for approval</Button>
                </div>
            </section>
        </fieldset>;
    }
}

function MonthPicker({ month, busy, onChange }: { month: string; busy: boolean; onChange: (month: string) => void }) {
    return <div className="flex items-center gap-1 rounded-[var(--radius-md)] border border-border bg-surface p-1">
        <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="Previous month" disabled={busy} onClick={() => onChange(shiftMonth(month, -1))}><ChevronLeft className="size-4" /></Button>
        <label className="relative flex items-center gap-2 px-1 text-sm font-semibold">
            <CalendarDays className="size-4 text-primary" />
            <span className="sr-only">Claim month</span>
            <Input type="month" value={month} disabled={busy} className="h-8 w-40 border-transparent bg-transparent px-1 font-semibold hover:border-border" onChange={event => onChange(event.target.value)} />
        </label>
        <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="Next month" disabled={busy} onClick={() => onChange(shiftMonth(month, 1))}><ChevronRight className="size-4" /></Button>
    </div>;
}
