'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Clipboard, Copy, Plus, Trash2 } from 'lucide-react';
import { cn } from '@/backend/lib/utils';
import { Button } from '@/frontend/components/ui/button';
import { Card } from '@/frontend/components/ui/card';
import { Input, inputClassName } from '@/frontend/components/ui/input';
import { pcJson, pettyCashToday, type Upload } from '@/frontend/components/pettyCash/workflowTypes';
import { amountInPaise, categories, MAX_BILL_BYTES, monthSchema, type Claim, type Expense, type PropertyOption } from '@/frontend/lib/reimbursements/monthly';
import { copyExpenses, expenseColumns, pasteExpenses } from '@/frontend/lib/reimbursements/clipboard';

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

function ExpenseTable({ rows, properties, orgId, claim, update, remove, attachBill }: {
    rows: DraftRow[]; properties: PropertyOption[]; orgId: string; claim?: Claim;
    update?: <K extends keyof Expense>(key: string, field: K, value: Expense[K]) => void;
    remove?: (key: string) => void;
    attachBill?: (key: string, file: File | null) => void;
}) {
    const savedBills = new Set(claim?.expenses.map(expense => expense.bill_upload_id));
    return <Card className="overflow-x-auto">
        <table className="w-full min-w-[940px] text-left text-sm">
            <thead className="bg-surface-elevated text-text-secondary"><tr>
                {expenseColumns.map(label => <th key={label} scope="col" className="px-3 py-2 font-semibold">{label}</th>)}
                <th scope="col" className="px-3 py-2 font-semibold">Bill</th>
                {remove && <th scope="col" className="sr-only">Remove</th>}
            </tr></thead>
            <tbody className="divide-y divide-border">
                {rows.map((row, index) => {
                    const label = (name: string) => `${name}, row ${index + 1}`;
                    const billUrl = claim && row.bill_upload_id && savedBills.has(row.bill_upload_id)
                        ? `${endpoint}?${new URLSearchParams({ org_id: orgId, claim_id: claim.id, bill_id: row.bill_upload_id })}`
                        : row.receipt_url;
                    const billName = row.bill_file_name || 'View bill';
                    const bill = billUrl
                        ? <a className="block max-w-44 truncate text-primary underline" title={billName} href={billUrl} target="_blank" rel="noreferrer">{billName}</a>
                        : row.bill_upload_id && <span className="block max-w-44 truncate" title={billName}>{billName}</span>;
                    return update ? <tr key={row.key} className="[&>td]:p-1.5">
                        <td className="w-36"><Input aria-label={label('Date')} className={compactField} type="date" value={row.expense_date} onChange={event => update(row.key, 'expense_date', event.target.value)} /></td>
                        <td className="min-w-40"><Input aria-label={label('Expense')} className={compactField} value={row.title} onChange={event => update(row.key, 'title', event.target.value)} /></td>
                        <td className="w-36"><select aria-label={label('Category')} className={cn(inputClassName, compactField)} value={row.category} onChange={event => update(row.key, 'category', event.target.value as Expense['category'])}>
                            {Object.entries(categories).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                        </select></td>
                        <td className="w-28"><Input aria-label={label('Amount')} className={cn(compactField, 'tabular-nums')} inputMode="decimal" value={row.amount} onChange={event => update(row.key, 'amount', event.target.value)} /></td>
                        <td className="w-40"><select aria-label={label('Property')} className={cn(inputClassName, compactField)} value={row.property_id || ''} onChange={event => update(row.key, 'property_id', event.target.value || null)}>
                            <option value="">None</option>
                            {row.property_id && !properties.some(p => p.id === row.property_id) && <option value={row.property_id}>Unavailable property</option>}
                            {properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
                        </select></td>
                        <td><Input aria-label={label('Notes')} className={compactField} value={row.description} onChange={event => update(row.key, 'description', event.target.value)} /></td>
                        <td className="min-w-44">
                            {bill}
                            {attachBill && <div className="flex items-center gap-1">
                                <Input aria-label={label('Upload bill')} className="h-auto min-w-0 px-2 py-1 text-xs file:mr-1 file:font-semibold file:text-primary" type="file" accept={billTypes} onChange={event => {
                                    const file = event.target.files?.[0];
                                    event.target.value = '';
                                    if (file) attachBill(row.key, file);
                                }} />
                                {(row.bill_upload_id || row.receipt_url) && <Button type="button" size="sm" variant="ghost" onClick={() => attachBill(row.key, null)}>Remove bill</Button>}
                            </div>}
                        </td>
                        {remove && <td><Button variant="ghost" size="sm" type="button" aria-label={label('Remove expense')} onClick={() => remove(row.key)}><Trash2 className="size-4" /></Button></td>}
                    </tr> : <tr key={row.key} className="[&>td]:px-3 [&>td]:py-2">
                        <td>{row.expense_date}</td><td>{row.title}</td><td>{categories[row.category]}</td><td className="tabular-nums">{inr(Number(row.amount))}</td>
                        <td>{properties.find(property => property.id === row.property_id)?.name || (row.property_id ? 'Unavailable property' : '—')}</td>
                        <td className="whitespace-pre-wrap">{row.description}</td>
                        <td>{bill || '—'}</td>
                    </tr>;
                })}
                {rows.length === 0 && <tr><td className="p-5 text-text-secondary" colSpan={remove ? 8 : 7}>No expenses for this month yet.</td></tr>}
            </tbody>
        </table>
    </Card>;
}

export default function MonthlyReimbursements({ orgId }: { orgId: string }) {
    const searchParams = useSearchParams();
    const [tab, setTab] = useState<Tab>('mine');
    const [defaultMonth] = useState(() => pettyCashToday().slice(0, 7));
    const selectedMonth = monthSchema.safeParse(searchParams?.get('claim_month'));
    const month = selectedMonth.success ? selectedMonth.data : defaultMonth;
    const [rows, setRows] = useState<DraftRow[]>([]);
    const [claims, setClaims] = useState<ListedClaim[]>([]);
    const [properties, setProperties] = useState<PropertyOption[]>([]);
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
        void api<{ claims: ListedClaim[]; properties: PropertyOption[] }>(`${endpoint}?${query}`, { signal: controller.signal, cache: 'no-store' })
            .then(data => {
                if (controller.signal.aborted) return;
                setClaims(data.claims);
                setProperties(data.properties);
                setRows(tab === 'mine' ? (data.claims[0]?.expenses ?? []).map(withKey) : []);
                setDirty(false);
                setLoadedKey(loadKey);
            })
            .catch(err => { if (!controller.signal.aborted) setError(err.message); });
        return () => controller.abort();
    }, [orgId, month, tab, loadKey]);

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
            const data = await api<{ claim: ListedClaim }>(endpoint, pcJson({ organization_id: orgId, month, action, revision: claim?.revision ?? null, expenses: rows }));
            setClaims([data.claim]);
            setRows(data.claim.expenses.map(withKey));
            setShowPaste(false);
            setDirty(false);
            setMessage(action === 'submit' ? 'Monthly claim submitted to your reporting manager.' : 'Draft expenses saved.');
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

    return <section aria-label="Monthly reimbursement claims" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex gap-2">
                <Button type="button" variant={tab === 'mine' ? 'primary' : 'solid'} aria-pressed={tab === 'mine'} disabled={busy} onClick={() => { if (tab !== 'mine') navigate(() => setTab('mine')); }}>My Expenses</Button>
                <Button type="button" variant={tab === 'team' ? 'primary' : 'solid'} aria-pressed={tab === 'team'} disabled={busy} onClick={() => { if (tab !== 'team') navigate(() => setTab('team')); }}>Team Claims</Button>
            </div>
            {tab === 'mine' && <label className="grid gap-1 text-sm font-medium">Claim month
                <Input type="month" value={month} disabled={busy} onChange={event => {
                    const nextMonth = event.target.value;
                    if (nextMonth !== month && monthSchema.safeParse(nextMonth).success) navigate(() => rememberClaimMonth(nextMonth));
                }} />
            </label>}
        </div>
        {error && <Card role="alert" className="px-4 py-2 text-sm text-error">{error} <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => navigate(() => setReload(value => value + 1))}>Reload claim</Button></Card>}
        {message && <p role="status" className="text-sm text-text-secondary">{message}</p>}
        {!ready ? (!error && <p role="status" className="text-sm text-text-secondary">{orgId ? 'Loading claims…' : 'Select an organization to see claims.'}</p>) : tab === 'mine' ? (
            <fieldset disabled={busy} className="enterprise-card min-w-0 space-y-4 rounded-[var(--radius-lg)] p-4">
                <legend className="px-2 font-semibold">
                    {claim && claim.status !== 'draft' ? `Monthly claim · ${claim.status}` : claim && !dirty ? 'Saved expense draft' : 'Monthly expense draft'}
                </legend>
                {draft ? <p className="text-sm text-text-secondary">Log expenses as you go. Save your draft, then submit the entire month once for manager approval.</p>
                    : claim.manager && <p className="text-sm text-text-secondary">Reporting manager {claim.manager.full_name}</p>}
                {claim?.rejection_reason && <p className="text-sm text-rose-600">{claim.rejection_reason}</p>}
                <div className="flex flex-wrap items-center gap-2">
                    {draft && <><Button type="button" variant="solid" onClick={() => {
                        const today = pettyCashToday();
                        setRows(current => [...current, withKey({ expense_date: today.startsWith(month) ? today : '', title: '', category: 'travel', amount: '', property_id: null, description: '' })]);
                        setDirty(true);
                    }} disabled={rows.length >= 500}><Plus className="mr-1 size-4" /> Add expense</Button>
                    <Button type="button" variant="solid" aria-expanded={showPaste} onClick={() => setShowPaste(current => !current)}><Clipboard className="mr-1 size-4" /> Paste from Excel</Button></>}
                    <Button type="button" variant="solid" disabled={rows.length === 0} onClick={() => copy(rows)}><Copy className="mr-1 size-4" /> Copy for Excel</Button>
                </div>
                {showPaste && draft && <label className="grid gap-2 text-sm">Paste the columns from Date through Notes. Use YYYY-MM-DD or DD/MM/YYYY for dates, then upload bills on their rows.
                    <textarea rows={2} className={cn(inputClassName, 'h-auto')} placeholder="Paste copied Excel cells here" onPaste={event => {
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
                {draft && <p className="text-xs text-text-secondary">Bills can be PDF, JPEG, PNG or WebP up to 4 MB per expense.</p>}
                <ExpenseTable rows={rows} properties={properties} orgId={orgId} claim={claim} attachBill={draft ? attachBill : undefined} update={draft ? (key, field, value) => {
                    setRows(current => current.map(row => row.key === key ? { ...row, [field]: value } : row));
                    setDirty(true);
                } : undefined} remove={draft ? key => { setRows(current => current.filter(row => row.key !== key)); setDirty(true); } : undefined} />
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm font-semibold tabular-nums">{rows.length} {rows.length === 1 ? 'expense' : 'expenses'} · Total {inr(total(rows))}{dirty && <span className="ml-2 text-text-secondary">Unsaved edits</span>}</p>
                    {draft && <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="solid" disabled={!dirty} onClick={() => save('save')}>Save draft</Button>
                        <Button type="button" disabled={rows.length === 0} aria-expanded={showSubmit} onClick={() => setShowSubmit(value => !value)}>Submit monthly claim</Button>
                    </div>}
                </div>
                {draft && showSubmit && <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <p className="text-sm">Send {rows.length} {rows.length === 1 ? 'expense' : 'expenses'} totaling {inr(total(rows))} to your reporting manager?</p>
                    <div className="flex gap-2">
                        <Button type="button" variant="solid" onClick={() => setShowSubmit(false)}>Cancel</Button>
                        <Button type="button" disabled={rows.length === 0} onClick={() => { setShowSubmit(false); save('submit'); }}>Confirm submission</Button>
                    </div>
                </Card>}
            </fieldset>
        ) : (
            <div className="space-y-3">
                <p className="text-sm text-text-secondary">Reporting managers review the monthly claims submitted by employees assigned to them. Accounts can mark approved claims paid.</p>
                {claims.length === 0 && <Card className="p-5 text-sm text-text-secondary">No team claims available to you.</Card>}
                {claims.map(item => <details key={item.id} className="enterprise-card space-y-3 rounded-[var(--radius-lg)] p-4">
                    <summary className="cursor-pointer font-semibold">{item.requester?.full_name || 'Employee'} · {monthFormat.format(new Date(item.month))} · {item.expenses.length} {item.expenses.length === 1 ? 'expense' : 'expenses'} · {inr(total(item.expenses))} · <span className="capitalize">{item.status}</span></summary>
                    <ExpenseTable rows={item.expenses.map((expense, index) => ({ ...expense, key: `${item.id}-${index}` }))} properties={properties} orgId={orgId} claim={item} />
                    {item.rejection_reason && <p className="text-sm text-rose-600">{item.rejection_reason}</p>}
                    <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="solid" disabled={busy} onClick={() => copy(item.expenses)}>Copy for Excel</Button>
                        {item.status === 'submitted' && <>
                            <Button type="button" size="sm" variant="success" disabled={busy} onClick={() => decide(item, 'approve')}>Approve claim</Button>
                            <Button type="button" size="sm" variant="solid" disabled={busy} onClick={() => setRejection({ id: item.id, reason: '' })}>Reject claim</Button>
                        </>}
                        {item.status === 'approved' && item.can_pay && <Button type="button" size="sm" disabled={busy} onClick={() => decide(item, 'mark_paid')}>Mark paid</Button>}
                    </div>
                    {item.status === 'submitted' && rejection?.id === item.id && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
                        event.preventDefault();
                        if (rejection.reason.trim()) decide(item, 'reject', rejection.reason);
                    }}>
                        <label className="grid min-w-60 flex-1 gap-1 text-sm">Reason for rejection
                            <Input value={rejection.reason} disabled={busy} maxLength={1000} required onChange={event => setRejection({ id: item.id, reason: event.target.value })} />
                        </label>
                        <Button type="submit" variant="danger" disabled={busy || !rejection.reason.trim()}>Confirm rejection</Button>
                        <Button type="button" variant="solid" disabled={busy} onClick={() => setRejection(null)}>Cancel</Button>
                    </form>}
                </details>)}
            </div>
        )}
    </section>;
}
