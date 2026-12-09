'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { AlertCircle, CalendarDays, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clipboard, Copy, FileText, IndianRupee, Inbox, Paperclip, Plus, Send, Trash2, Upload as UploadIcon, UserRound, X } from 'lucide-react';
import { cn } from '@/backend/lib/utils';
import { Button } from '@/frontend/components/ui/button';
import { Input, inputClassName } from '@/frontend/components/ui/input';
import { pcJson, pettyCashToday, type Upload } from '@/frontend/components/pettyCash/workflowTypes';
import { amountInPaise, categories, MAX_BILL_BYTES, monthSchema, type Claim, type Expense, type ManagerOption, type PropertyOption } from '@/frontend/lib/reimbursements/monthly';
import { copyExpenses, expenseColumns, pasteExpenses } from '@/frontend/lib/reimbursements/clipboard';
import { claimRef } from '@/frontend/lib/notifications/reimbursementTemplates';

type ListedClaim = Claim & { can_pay?: boolean };
type DraftRow = Expense & { key: string };
type Tab = 'mine' | 'team';
const endpoint = '/api/reimbursements/monthly';
const compactField = 'h-8 px-2 py-1';
const billTypes = 'application/pdf,image/png,image/jpeg,image/webp';
const withKey = (expense: Expense): DraftRow => ({ ...expense, key: crypto.randomUUID() });
const total = (rows: Expense[]) => rows.reduce((sum, row) => sum + amountInPaise(row.amount), 0) / 100;
const inr = (amount: number) => `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const monthFormat = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const longMonthFormat = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', timeZone: 'UTC' });
const monthLabel = (month: string) => longMonthFormat.format(new Date(`${month}-01T00:00:00Z`));
const dayLabel = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) ? dayFormat.format(new Date(`${date}T00:00:00Z`)) : date || '—';
const initials = (name?: string | null) => (name || 'Employee').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]?.toUpperCase()).join('');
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

function Stat({ icon: Icon, label, children }: { icon: typeof CalendarDays; label: string; children: ReactNode }) {
    return <div className="flex min-w-0 items-center gap-3 rounded-[var(--radius-md)] border border-border bg-surface px-4 py-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary/10 text-primary"><Icon className="size-4" /></span>
        <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-text-secondary">{label}</p>
            <div className="truncate text-base font-bold text-text-primary tabular-nums">{children}</div>
        </div>
    </div>;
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

function rememberClaimMonth(month: string) {
    const url = new URL(window.location.href);
    if (url.searchParams.get('claim_month') === month) return;
    url.searchParams.set('claim_month', month);
    window.history.replaceState(null, '', url);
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
                            <td>{billChip || <span className="text-text-secondary">—</span>}</td>
                        </tr>;
                    })}
                    {rows.length === 0 && <tr><td colSpan={columns}><EmptyState title="No expenses yet" hint={emptyHint} /></td></tr>}
                </tbody>
            </table>
        </div>
    </div>;
}

export default function MonthlyReimbursements({ orgId }: { orgId: string }) {
    const searchParams = useSearchParams();
    const [tab, setTab] = useState<Tab>('mine');
    // A notification link (?claim_id=…) opens that claim: the employee's own month, or Team Claims for a reviewer.
    const focusParam = searchParams?.get('claim_id') ?? null;
    const focusClaimId = focusParam && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(focusParam) ? focusParam : null;
    const focusState = useRef<'pending' | 'team' | 'done'>(focusClaimId ? 'pending' : 'done');
    const [defaultMonth] = useState(() => pettyCashToday().slice(0, 7));
    const selectedMonth = monthSchema.safeParse(searchParams?.get('claim_month'));
    const month = selectedMonth.success ? selectedMonth.data : defaultMonth;
    const [rows, setRows] = useState<DraftRow[]>([]);
    const [claims, setClaims] = useState<ListedClaim[]>([]);
    const [properties, setProperties] = useState<PropertyOption[]>([]);
    const [managers, setManagers] = useState<ManagerOption[]>([]);
    const [managerId, setManagerId] = useState('');
    const [loadedKey, setLoadedKey] = useState('');
    const [reload, setReload] = useState(0);
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [message, setMessage] = useState('');
    const [showPaste, setShowPaste] = useState(false);
    const [showSubmit, setShowSubmit] = useState(false);
    const [rejection, setRejection] = useState<{ id: string; reason: string } | null>(null);
    const loadKey = `${orgId}:${month}:${tab}:${reload}`;
    const ready = loadedKey === loadKey;
    const claim = tab === 'mine' ? claims[0] : undefined;
    const draft = !claim || claim.status === 'draft';

    useEffect(() => {
        if (!orgId || !month) return;
        const controller = new AbortController();
        const query = new URLSearchParams({ org_id: orgId, month, tab });
        void api<{ claims: ListedClaim[]; properties: PropertyOption[]; managers?: ManagerOption[] }>(`${endpoint}?${query}`, { signal: controller.signal, cache: 'no-store' })
            .then(data => {
                if (controller.signal.aborted) return;
                setClaims(data.claims);
                setProperties(data.properties);
                if (tab === 'mine') {
                    const options = data.managers ?? [];
                    setManagers(options);
                    setManagerId(data.claims[0]?.manager_id || options.find(option => option.is_default)?.id || '');
                }
                setRows(tab === 'mine' ? (data.claims[0]?.expenses ?? []).map(withKey) : []);
                setDirty(false);
                setLoadedKey(loadKey);
                if (focusState.current === 'pending' && tab === 'mine') {
                    if (data.claims[0]?.id === focusClaimId) focusState.current = 'done';
                    else { focusState.current = 'team'; setTab('team'); }
                }
            })
            .catch(err => { if (!controller.signal.aborted) setError(err.message); });
        return () => controller.abort();
    }, [orgId, month, tab, loadKey, focusClaimId]);

    useEffect(() => {
        if (!ready || tab !== 'team' || focusState.current !== 'team' || !focusClaimId) return;
        focusState.current = 'done';
        const card = document.getElementById(`claim-${focusClaimId}`);
        if (card instanceof HTMLDetailsElement) {
            card.open = true;
            card.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }
    }, [ready, tab, focusClaimId]);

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
        setShowSubmit(false);
        setRejection(null);
        setDirty(false);
        change();
    }

    function save(action: 'save' | 'submit') {
        rememberClaimMonth(month);
        void run(async () => {
            const data = await api<{ claim: ListedClaim }>(endpoint, pcJson({ organization_id: orgId, month, action, revision: claim?.revision ?? null, expenses: rows, manager_id: action === 'submit' ? managerId || null : null }));
            setClaims([data.claim]);
            setRows(data.claim.expenses.map(withKey));
            setShowPaste(false);
            setDirty(false);
            setMessage(action === 'submit' ? `Monthly claim submitted to ${data.claim.manager?.full_name || 'your manager'}. They will be notified shortly.` : 'Draft expenses saved.');
        });
    }

    function decide(selected: ListedClaim, action: 'approve' | 'reject' | 'mark_paid', reason?: string) {
        void run(async () => {
            await api(endpoint, pcJson({ organization_id: orgId, id: selected.id, revision: selected.revision, action, rejection_reason: reason }, 'PATCH'));
            setRejection(null);
            setMessage(action === 'approve' ? 'Claim approved.' : action === 'reject' ? 'Claim rejected.' : 'Claim marked paid.');
            setReload(value => value + 1);
        });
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
            if (!file.size || file.size > MAX_BILL_BYTES) throw new Error('Choose a PDF or photo up to 4 MB.');
            const form = new FormData();
            form.append('file', file);
            const query = new URLSearchParams({ org_id: orgId, for: 'reimbursement' });
            setMessage('Uploading bill…');
            updateBill(await api<Upload>(`/api/petty-cash/upload?${query}`, { method: 'POST', body: form }));
            setMessage('Bill attached. Save the draft to keep it with this expense.');
        });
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

    function copy(expenses: Expense[]) {
        void run(async () => {
            await navigator.clipboard.writeText(copyExpenses(expenses, properties));
            setMessage('Expenses copied for Excel.');
        });
    }

    const changeMonth = (nextMonth: string) => {
        if (nextMonth !== month && monthSchema.safeParse(nextMonth).success) navigate(() => rememberClaimMonth(nextMonth));
    };
    const switchTab = (next: Tab) => { if (tab !== next) navigate(() => setTab(next)); };
    const claimTotal = total(rows);
    const status = claim?.status ?? 'draft';
    const tabButton = (value: Tab, text: string) => <button type="button" role="tab" aria-selected={tab === value} disabled={busy} onClick={() => switchTab(value)}
        className={cn('rounded-[var(--radius-sm)] px-4 py-1.5 text-sm font-semibold transition-colors disabled:opacity-60',
            tab === value ? 'bg-surface text-primary shadow-sm' : 'text-text-secondary hover:text-text-primary')}>{text}</button>;

    return <section aria-label="Monthly reimbursement claims" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="tablist" aria-label="Claim view" className="inline-flex rounded-[var(--radius-md)] border border-border bg-surface-elevated p-1">
                {tabButton('mine', 'My Expenses')}
                {tabButton('team', 'Team Claims')}
            </div>
            {tab === 'mine' && <div className="flex items-center gap-1 rounded-[var(--radius-md)] border border-border bg-surface p-1">
                <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="Previous month" disabled={busy} onClick={() => changeMonth(shiftMonth(month, -1))}><ChevronLeft className="size-4" /></Button>
                <label className="relative flex items-center gap-2 px-1 text-sm font-semibold">
                    <CalendarDays className="size-4 text-primary" />
                    <span className="sr-only">Claim month</span>
                    <Input type="month" value={month} disabled={busy} className="h-8 w-40 border-transparent bg-transparent px-1 font-semibold hover:border-border" onChange={event => changeMonth(event.target.value)} />
                </label>
                <Button type="button" size="sm" variant="ghost" className="px-2" aria-label="Next month" disabled={busy} onClick={() => changeMonth(shiftMonth(month, 1))}><ChevronRight className="size-4" /></Button>
            </div>}
        </div>

        {error && <Banner tone="error"><span className="flex-1">{error}</span><Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => navigate(() => setReload(value => value + 1))}>Reload claim</Button></Banner>}
        {message && <Banner tone="info">{message}</Banner>}

        {!ready ? (!error && <div role="status" className="enterprise-card rounded-[var(--radius-lg)] p-6 text-sm text-text-secondary">
            {orgId ? <span className="flex items-center gap-2"><span className="size-4 animate-spin rounded-full border-2 border-primary border-t-transparent" /> Loading claims…</span> : 'Select an organization to see claims.'}
        </div>) : tab === 'mine' ? (
            <fieldset disabled={busy} className="enterprise-card min-w-0 space-y-4 rounded-[var(--radius-lg)] p-4 sm:p-5">
                <legend className="sr-only">{claim && claim.status !== 'draft' ? `Monthly claim · ${claim.status}` : 'Monthly expense draft'}</legend>
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 className="flex flex-wrap items-center gap-2 text-lg font-bold text-text-primary">{monthLabel(month)} claim <StatusBadge status={status} />
                            {claim && <span className="font-mono text-xs font-medium text-text-secondary">{claimRef(claim.month, claim.id)}</span>}
                            {dirty && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">Unsaved edits</span>}
                        </h2>
                        <p className="mt-0.5 text-sm text-text-secondary">{draft
                            ? 'Log expenses as you go. Save your draft, then submit the whole month once for manager approval.'
                            : 'This claim has been sent for review and can no longer be edited.'}</p>
                    </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                    <Stat icon={FileText} label="Expenses">{rows.length}</Stat>
                    <Stat icon={IndianRupee} label="Total">{inr(claimTotal)}</Stat>
                    <Stat icon={UserRound} label={draft ? 'Approving manager' : 'Sent to'}>{(draft ? managers.find(option => option.id === managerId)?.full_name : claim?.manager?.full_name) || <span className="font-medium text-text-secondary">Choose on submit</span>}</Stat>
                </div>

                {claim?.rejection_reason && <Banner tone="error"><span><span className="font-semibold">Rejected:</span> {claim.rejection_reason}</span></Banner>}

                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                        {draft && <><Button type="button" size="sm" onClick={() => {
                            const today = pettyCashToday();
                            setRows(current => [...current, withKey({ expense_date: today.startsWith(month) ? today : '', title: '', category: 'travel', amount: '', property_id: null, description: '' })]);
                            setDirty(true);
                        }} disabled={rows.length >= 500}><Plus className="mr-1 size-4" /> Add expense</Button>
                        <Button type="button" size="sm" variant="solid" aria-expanded={showPaste} onClick={() => setShowPaste(current => !current)}><Clipboard className="mr-1 size-4" /> Paste from Excel</Button></>}
                        <Button type="button" size="sm" variant="solid" disabled={rows.length === 0} onClick={() => copy(rows)}><Copy className="mr-1 size-4" /> Copy for Excel</Button>
                    </div>
                    {draft && <p className="flex items-center gap-1 text-xs text-text-secondary"><Paperclip className="size-3.5" /> Bills: PDF, JPEG, PNG or WebP, up to 4 MB each</p>}
                </div>

                {showPaste && draft && <label className="grid gap-2 rounded-[var(--radius-md)] border border-dashed border-primary/40 bg-primary/5 p-3 text-sm">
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

                <ExpenseTable rows={rows} properties={properties} orgId={orgId} claim={claim} attachBill={draft ? attachBill : undefined}
                    emptyHint={draft ? 'Add an expense or paste rows from Excel to start this month\u2019s claim.' : undefined}
                    update={draft ? (key, field, value) => {
                        setRows(current => current.map(row => row.key === key ? { ...row, [field]: value } : row));
                        setDirty(true);
                    } : undefined} remove={draft ? key => { setRows(current => current.filter(row => row.key !== key)); setDirty(true); } : undefined} />

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                    <p className="text-sm text-text-secondary">{rows.length} {rows.length === 1 ? 'expense' : 'expenses'} · <span className="text-base font-bold text-text-primary tabular-nums">{inr(claimTotal)}</span></p>
                    {draft && <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="solid" disabled={!dirty} onClick={() => save('save')}>Save draft</Button>
                        <Button type="button" disabled={rows.length === 0} aria-expanded={showSubmit} onClick={() => setShowSubmit(value => !value)}><Send className="mr-1.5 size-4" /> Submit monthly claim</Button>
                    </div>}
                </div>
                {draft && showSubmit && <div className="space-y-3 rounded-[var(--radius-md)] border border-primary/30 bg-primary/5 p-4">
                    <p className="text-sm">Send <strong>{rows.length} {rows.length === 1 ? 'expense' : 'expenses'}</strong> totalling <strong className="tabular-nums">{inr(claimTotal)}</strong> for {monthLabel(month)} for approval.{dirty && ' Unsaved edits will be saved with it.'}</p>
                    <div className="flex flex-wrap items-end justify-between gap-3">
                        <label className="grid min-w-64 flex-1 gap-1 text-sm font-medium sm:max-w-sm">Approving manager
                            <select className={inputClassName} value={managerId} required onChange={event => setManagerId(event.target.value)}>
                                <option value="" disabled>Choose a manager</option>
                                {managers.map(option => <option key={option.id} value={option.id}>{option.full_name}{option.is_default ? ' (your reporting manager)' : ''}</option>)}
                            </select>
                            {managers.length > 0 && !managers.some(option => option.is_default) && <span className="text-xs font-normal text-text-secondary">HR hasn&apos;t set a reporting manager for you, so choose who should approve this.</span>}
                        </label>
                        <div className="flex gap-2">
                            <Button type="button" variant="solid" onClick={() => setShowSubmit(false)}>Cancel</Button>
                            <Button type="button" disabled={rows.length === 0 || !managerId} onClick={() => { setShowSubmit(false); save('submit'); }}><Send className="mr-1.5 size-4" /> Confirm submission</Button>
                        </div>
                    </div>
                </div>}
            </fieldset>
        ) : (
            <div className="space-y-3">
                <p className="text-sm text-text-secondary">Reporting managers review the monthly claims submitted by employees assigned to them. Accounts can mark approved claims paid.</p>
                {claims.length === 0 && <div className="enterprise-card rounded-[var(--radius-lg)]"><EmptyState title="No team claims" hint="Claims submitted by people who report to you will show up here." /></div>}
                {claims.map(item => <details key={item.id} id={`claim-${item.id}`} className={cn('enterprise-card group overflow-hidden rounded-[var(--radius-lg)]', item.id === focusClaimId && 'ring-2 ring-primary')}>
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-3 p-4 hover:bg-surface-elevated/50 [&::-webkit-details-marker]:hidden">
                        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-sm font-bold text-primary">{initials(item.requester?.full_name)}</span>
                        <div className="min-w-0 flex-1">
                            <p className="truncate font-semibold text-text-primary">{item.requester?.full_name || 'Employee'}</p>
                            <p className="text-xs text-text-secondary"><span className="font-mono">{claimRef(item.month, item.id)}</span> · {monthFormat.format(new Date(item.month))} · {item.expenses.length} {item.expenses.length === 1 ? 'expense' : 'expenses'}</p>
                        </div>
                        <span className="text-base font-bold tabular-nums text-text-primary">{inr(total(item.expenses))}</span>
                        <StatusBadge status={item.status} />
                        <ChevronDown aria-hidden className="size-4 text-text-secondary transition-transform group-open:rotate-180" />
                    </summary>
                    <div className="space-y-3 border-t border-border p-4">
                        <ExpenseTable rows={item.expenses.map((expense, index) => ({ ...expense, key: `${item.id}-${index}` }))} properties={properties} orgId={orgId} claim={item} />
                        {item.rejection_reason && <Banner tone="error"><span><span className="font-semibold">Rejected:</span> {item.rejection_reason}</span></Banner>}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <Button type="button" size="sm" variant="solid" disabled={busy} onClick={() => copy(item.expenses)}><Copy className="mr-1 size-4" /> Copy for Excel</Button>
                            <div className="flex flex-wrap gap-2">
                                {item.status === 'submitted' && <>
                                    <Button type="button" size="sm" variant="solid" className="hover:border-rose-400 hover:text-rose-600" disabled={busy} onClick={() => setRejection({ id: item.id, reason: '' })}>Reject claim</Button>
                                    <Button type="button" size="sm" variant="success" disabled={busy} onClick={() => decide(item, 'approve')}><CheckCircle2 className="mr-1 size-4" /> Approve claim</Button>
                                </>}
                                {item.status === 'approved' && item.can_pay && <Button type="button" size="sm" disabled={busy} onClick={() => decide(item, 'mark_paid')}><IndianRupee className="mr-1 size-4" /> Mark paid</Button>}
                            </div>
                        </div>
                        {item.status === 'submitted' && rejection?.id === item.id && <form className="flex flex-wrap items-end gap-2 rounded-[var(--radius-md)] border border-rose-200 bg-rose-50/60 p-3 dark:border-rose-900 dark:bg-rose-950/30" onSubmit={event => {
                            event.preventDefault();
                            if (rejection.reason.trim()) decide(item, 'reject', rejection.reason);
                        }}>
                            <label className="grid min-w-60 flex-1 gap-1 text-sm font-medium">Reason for rejection
                                <Input value={rejection.reason} disabled={busy} maxLength={1000} required autoFocus placeholder="Tell the employee what to fix" onChange={event => setRejection({ id: item.id, reason: event.target.value })} />
                            </label>
                            <Button type="button" variant="solid" disabled={busy} onClick={() => setRejection(null)}>Cancel</Button>
                            <Button type="submit" variant="danger" disabled={busy || !rejection.reason.trim()}>Confirm rejection</Button>
                        </form>}
                    </div>
                </details>)}
            </div>
        )}
    </section>;
}
