'use client';

import { useEffect, useState } from 'react';
import { Clipboard, Copy, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/frontend/components/ui/button';
import { pcJson, pettyCashToday } from '@/frontend/components/pettyCash/workflowTypes';
import { amountInPaise, categories, type Claim, type Expense, type PropertyOption } from '@/frontend/lib/reimbursements/monthly';
import { copyExpenses, expenseColumns, pasteExpenses } from '@/frontend/lib/reimbursements/clipboard';

type ListedClaim = Claim & { can_pay?: boolean };
type DraftRow = Expense & { key: string };
type Tab = 'mine' | 'team';
const endpoint = '/api/reimbursements/monthly';
const cell = 'w-full rounded-md border border-border bg-surface px-2 py-1.5 text-sm';
const withKey = (expense: Expense): DraftRow => ({ ...expense, key: crypto.randomUUID() });
const total = (rows: Expense[]) => rows.reduce((sum, row) => sum + amountInPaise(row.amount), 0) / 100;
const inr = (amount: number) => `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const monthFormat = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });

async function api<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, init);
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Could not update the reimbursement claim.');
    return data;
}

function ExpenseTable({ rows, properties, update, remove }: {
    rows: DraftRow[]; properties: PropertyOption[];
    update?: <K extends keyof Expense>(key: string, field: K, value: Expense[K]) => void;
    remove?: (key: string) => void;
}) {
    return <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full min-w-[940px] text-left text-sm">
            <thead className="bg-surface-elevated text-text-secondary"><tr>
                {expenseColumns.map(label => <th key={label} scope="col" className="px-3 py-2 font-semibold">{label}</th>)}
                {remove && <th scope="col" className="sr-only">Remove</th>}
            </tr></thead>
            <tbody className="divide-y divide-border">
                {rows.map((row, index) => {
                    const label = (name: string) => `${name}, row ${index + 1}`;
                    return update ? <tr key={row.key} className="[&>td]:p-1.5">
                        <td className="w-36"><input aria-label={label('Date')} className={cell} type="date" value={row.expense_date} onChange={event => update(row.key, 'expense_date', event.target.value)} /></td>
                        <td className="min-w-40"><input aria-label={label('Expense')} className={cell} value={row.title} onChange={event => update(row.key, 'title', event.target.value)} /></td>
                        <td className="w-36"><select aria-label={label('Category')} className={cell} value={row.category} onChange={event => update(row.key, 'category', event.target.value as Expense['category'])}>
                            {Object.entries(categories).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                        </select></td>
                        <td className="w-28"><input aria-label={label('Amount')} className={`${cell} tabular-nums`} inputMode="decimal" value={row.amount} onChange={event => update(row.key, 'amount', event.target.value)} /></td>
                        <td className="w-40"><select aria-label={label('Property')} className={cell} value={row.property_id || ''} onChange={event => update(row.key, 'property_id', event.target.value || null)}>
                            <option value="">None</option>
                            {row.property_id && !properties.some(p => p.id === row.property_id) && <option value={row.property_id}>Unavailable property</option>}
                            {properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
                        </select></td>
                        <td><input aria-label={label('Notes')} className={cell} value={row.description} onChange={event => update(row.key, 'description', event.target.value)} /></td>
                        <td><input aria-label={label('Receipt URL')} className={cell} type="url" placeholder="https://" value={row.receipt_url} onChange={event => update(row.key, 'receipt_url', event.target.value)} /></td>
                        {remove && <td><Button variant="ghost" size="sm" type="button" aria-label={label('Remove expense')} onClick={() => remove(row.key)}><Trash2 className="size-4" /></Button></td>}
                    </tr> : <tr key={row.key} className="[&>td]:px-3 [&>td]:py-2">
                        <td>{row.expense_date}</td><td>{row.title}</td><td>{categories[row.category]}</td><td className="tabular-nums">{inr(Number(row.amount))}</td>
                        <td>{properties.find(property => property.id === row.property_id)?.name || (row.property_id ? 'Unavailable property' : '—')}</td>
                        <td className="whitespace-pre-wrap">{row.description}</td>
                        <td>{row.receipt_url && <a className="text-primary underline" href={row.receipt_url} target="_blank" rel="noreferrer">View receipt</a>}</td>
                    </tr>;
                })}
                {rows.length === 0 && <tr><td className="p-5 text-text-secondary" colSpan={remove ? 8 : 7}>No expenses for this month yet.</td></tr>}
            </tbody>
        </table>
    </div>;
}

export default function MonthlyReimbursements({ orgId }: { orgId: string }) {
    const [tab, setTab] = useState<Tab>('mine');
    const [month, setMonth] = useState(() => pettyCashToday().slice(0, 7));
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
    const loadKey = `${orgId}:${month}:${tab}:${reload}`;
    const ready = loadedKey === loadKey;
    const claim = tab === 'mine' ? claims[0] : undefined;
    const draft = !claim || claim.status === 'draft';

    useEffect(() => {
        if (!orgId || !month) return;
        const controller = new AbortController();
        const query = new URLSearchParams({ org_id: orgId, month, tab });
        void api<{ claims: ListedClaim[]; properties: PropertyOption[] }>(`${endpoint}?${query}`, { signal: controller.signal })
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
        setDirty(false);
        change();
    }

    function save(action: 'save' | 'submit') {
        if (action === 'submit' && !window.confirm(`Submit all ${rows.length} expenses (${inr(total(rows))}) to your reporting manager?`)) return;
        void run(async () => {
            const data = await api<{ claim: ListedClaim }>(endpoint, pcJson({ organization_id: orgId, month, action, revision: claim?.revision ?? null, expenses: rows }));
            setClaims([data.claim]);
            setRows(data.claim.expenses.map(withKey));
            setShowPaste(false);
            setDirty(false);
            setMessage(action === 'submit' ? 'Monthly claim submitted to your reporting manager.' : 'Draft expenses saved.');
        });
    }

    function decide(selected: ListedClaim, action: 'approve' | 'reject' | 'mark_paid') {
        const reason = action === 'reject' ? window.prompt('Reason for rejecting this monthly claim') : undefined;
        if (reason === null) return;
        void run(async () => {
            await api(endpoint, pcJson({ organization_id: orgId, id: selected.id, revision: selected.revision, action, rejection_reason: reason }, 'PATCH'));
            setMessage(action === 'approve' ? 'Claim approved.' : action === 'reject' ? 'Claim rejected.' : 'Claim marked paid.');
            setReload(value => value + 1);
        });
    }

    async function run(action: () => Promise<void>) {
        setBusy(true);
        setError('');
        setMessage('');
        try { await action(); }
        catch (err) { setError(err instanceof Error ? err.message : 'Could not save the claim.'); }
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
                <input className={cell} type="month" value={month} disabled={busy} onChange={event => { if (event.target.value) navigate(() => setMonth(event.target.value)); }} />
            </label>}
        </div>
        {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error} <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => navigate(() => setReload(value => value + 1))}>Reload claim</Button></p>}
        {message && <p role="status" className="text-sm text-text-secondary">{message}</p>}
        {!ready ? (!error && <p role="status" className="text-sm text-text-secondary">{orgId ? 'Loading claims…' : 'Select an organization to see claims.'}</p>) : tab === 'mine' ? (
            <fieldset disabled={busy} className="min-w-0 space-y-4 rounded-2xl border border-border bg-surface p-4">
                <legend className="px-2 font-semibold">{draft ? 'Monthly expense draft' : `Monthly claim · ${claim.status}`}</legend>
                {draft ? <p className="text-sm text-text-secondary">Log expenses as you go. Save your draft, then submit the entire month once for manager approval.</p>
                    : claim.manager && <p className="text-sm text-text-secondary">Reporting manager {claim.manager.full_name}</p>}
                {claim?.rejection_reason && <p className="text-sm text-rose-600">{claim.rejection_reason}</p>}
                <div className="flex flex-wrap items-center gap-2">
                    {draft && <><Button type="button" variant="solid" onClick={() => {
                        const today = pettyCashToday();
                        setRows(current => [...current, withKey({ expense_date: today.startsWith(month) ? today : '', title: '', category: 'travel', amount: '', property_id: null, description: '', receipt_url: '' })]);
                        setDirty(true);
                    }} disabled={rows.length >= 500}><Plus className="mr-1 size-4" /> Add expense</Button>
                    <Button type="button" variant="solid" aria-expanded={showPaste} onClick={() => setShowPaste(current => !current)}><Clipboard className="mr-1 size-4" /> Paste from Excel</Button></>}
                    <Button type="button" variant="solid" disabled={rows.length === 0} onClick={() => copy(rows)}><Copy className="mr-1 size-4" /> Copy for Excel</Button>
                </div>
                {showPaste && draft && <label className="grid gap-2 text-sm">Paste cells in the displayed column order. Use YYYY-MM-DD or DD/MM/YYYY for dates.
                    <textarea rows={2} className={cell} placeholder="Paste copied Excel cells here" onPaste={event => {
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
                <ExpenseTable rows={rows} properties={properties} update={draft ? (key, field, value) => {
                    setRows(current => current.map(row => row.key === key ? { ...row, [field]: value } : row));
                    setDirty(true);
                } : undefined} remove={draft ? key => { setRows(current => current.filter(row => row.key !== key)); setDirty(true); } : undefined} />
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm font-semibold tabular-nums">{rows.length} {rows.length === 1 ? 'expense' : 'expenses'} · Total {inr(total(rows))}{dirty && <span className="ml-2 text-text-secondary">Unsaved edits</span>}</p>
                    {draft && <div className="flex flex-wrap gap-2">
                        <Button type="button" variant="solid" disabled={!dirty} onClick={() => save('save')}>Save draft</Button>
                        <Button type="button" disabled={rows.length === 0} onClick={() => save('submit')}>Submit monthly claim</Button>
                    </div>}
                </div>
            </fieldset>
        ) : (
            <div className="space-y-3">
                {claims.length === 0 && <p className="rounded-xl border border-border bg-surface p-5 text-sm text-text-secondary">No team claims yet.</p>}
                {claims.map(item => <details key={item.id} className="space-y-3 rounded-xl border border-border bg-surface p-4">
                    <summary className="cursor-pointer font-semibold">{item.requester?.full_name || 'Employee'} · {monthFormat.format(new Date(item.month))} · {item.expenses.length} {item.expenses.length === 1 ? 'expense' : 'expenses'} · {inr(total(item.expenses))} · <span className="capitalize">{item.status}</span></summary>
                    <ExpenseTable rows={item.expenses.map((expense, index) => ({ ...expense, key: `${item.id}-${index}` }))} properties={properties} />
                    {item.rejection_reason && <p className="text-sm text-rose-600">{item.rejection_reason}</p>}
                    <div className="flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="solid" disabled={busy} onClick={() => copy(item.expenses)}>Copy for Excel</Button>
                        {item.status === 'submitted' && <>
                            <Button type="button" size="sm" disabled={busy} onClick={() => decide(item, 'approve')}>Approve claim</Button>
                            <Button type="button" size="sm" variant="solid" disabled={busy} onClick={() => decide(item, 'reject')}>Reject claim</Button>
                        </>}
                        {item.status === 'approved' && item.can_pay && <Button type="button" size="sm" disabled={busy} onClick={() => decide(item, 'mark_paid')}>Mark paid</Button>}
                    </div>
                </details>)}
            </div>
        )}
    </section>;
}
