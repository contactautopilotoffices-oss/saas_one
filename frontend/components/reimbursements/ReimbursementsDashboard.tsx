'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Plus, CheckCircle2, XCircle, Banknote, Trash2, ExternalLink, Receipt } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';

interface ReimbursementRow {
    id: string;
    title: string;
    category: string;
    amount: number;
    expense_date: string;
    description?: string | null;
    receipt_url?: string | null;
    status: 'submitted' | 'approved' | 'rejected' | 'paid';
    rejection_reason?: string | null;
    created_at: string;
    requester_id: string;
    requester?: { id: string; full_name?: string | null; email?: string | null } | null;
    property?: { id: string; name?: string | null; code?: string | null } | null;
}

interface PropertyOption {
    id: string;
    name: string;
    code?: string | null;
}

const STATUS_STYLE: Record<string, string> = {
    submitted: 'bg-amber-50 text-amber-700 border-amber-200',
    approved: 'bg-sky-50 text-sky-700 border-sky-200',
    rejected: 'bg-rose-50 text-rose-700 border-rose-200',
    paid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
};

const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export default function ReimbursementsDashboard() {
    const params = useParams();
    const { membership, user } = useAuth();
    const orgId = (typeof params?.orgId === 'string' ? params.orgId : '') || membership?.org_id || '';

    const [tab, setTab] = useState<'mine' | 'team'>('mine');
    const [rows, setRows] = useState<ReimbursementRow[]>([]);
    const [properties, setProperties] = useState<PropertyOption[]>([]);
    const [caps, setCaps] = useState({ canReview: false, canDisburse: false });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [busyId, setBusyId] = useState<string | null>(null);

    const [showNew, setShowNew] = useState(false);
    const [title, setTitle] = useState('');
    const [category, setCategory] = useState('travel');
    const [amount, setAmount] = useState('');
    const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
    const [propertyId, setPropertyId] = useState('');
    const [description, setDescription] = useState('');
    const [receiptUrl, setReceiptUrl] = useState('');
    const [submitting, setSubmitting] = useState(false);

    const load = useCallback(async () => {
        if (!orgId) return;
        setLoading(true);
        setError('');
        try {
            const res = await fetch(`/api/reimbursements?org_id=${encodeURIComponent(orgId)}&tab=${tab}`);
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to load reimbursements');
            setRows(data.reimbursements || []);
            setProperties(data.properties || []);
            setCaps(data.capabilities || { canReview: false, canDisburse: false });
        } catch (err: any) {
            setError(err.message || 'Failed to load reimbursements');
        } finally {
            setLoading(false);
        }
    }, [orgId, tab]);

    useEffect(() => {
        load();
    }, [load]);

    const handleCreate = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!orgId) return;
        setSubmitting(true);
        setError('');
        try {
            const res = await fetch('/api/reimbursements', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    organization_id: orgId,
                    title: title.trim(),
                    category,
                    amount: Number(amount),
                    expense_date: expenseDate,
                    property_id: propertyId || null,
                    description: description.trim() || null,
                    receipt_url: receiptUrl.trim() || null,
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to submit claim');
            setShowNew(false);
            setTitle('');
            setAmount('');
            setDescription('');
            setReceiptUrl('');
            await load();
        } catch (err: any) {
            setError(err.message || 'Failed to submit claim');
        } finally {
            setSubmitting(false);
        }
    };

    const handleAction = async (id: string, action: 'approve' | 'reject' | 'mark_paid') => {
        let rejection_reason: string | undefined;
        if (action === 'reject') {
            const input = window.prompt('Reason for rejection:');
            if (input === null) return;
            rejection_reason = input.trim() || 'Rejected';
        }
        setBusyId(id);
        setError('');
        try {
            const res = await fetch(`/api/reimbursements/${id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ organization_id: orgId, action, rejection_reason }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Action failed');
            await load();
        } catch (err: any) {
            setError(err.message || 'Action failed');
        } finally {
            setBusyId(null);
        }
    };

    const handleDelete = async (id: string) => {
        if (!window.confirm('Delete this reimbursement claim?')) return;
        setBusyId(id);
        setError('');
        try {
            const res = await fetch(`/api/reimbursements/${id}?org_id=${encodeURIComponent(orgId)}`, {
                method: 'DELETE',
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Delete failed');
            await load();
        } catch (err: any) {
            setError(err.message || 'Delete failed');
        } finally {
            setBusyId(null);
        }
    };

    const totalClaimed = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const pendingAmt = rows.filter(r => r.status === 'submitted').reduce((s, r) => s + Number(r.amount || 0), 0);
    const settledAmt = rows.filter(r => r.status === 'paid' || r.status === 'approved').reduce((s, r) => s + Number(r.amount || 0), 0);

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                    <p className="text-[11px] font-black uppercase tracking-widest text-slate-400">Finance & Claims</p>
                    <h1 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight leading-none mt-1 flex items-center gap-2">
                        <Receipt className="w-6 h-6 text-primary" />
                        Reimbursements
                    </h1>
                </div>
                <button
                    type="button"
                    onClick={() => setShowNew(true)}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm bg-primary text-white shadow-sm hover:bg-primary/90 transition-all"
                >
                    <Plus className="w-4 h-4" />
                    Submit Reimbursement
                </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="rounded-2xl border border-border bg-surface p-4">
                    <p className="text-xs font-bold text-text-secondary">Total Claimed</p>
                    <p className="text-xl font-black text-text-primary mt-1 tabular-nums">{inr(totalClaimed)}</p>
                </div>
                <div className="rounded-2xl border border-border bg-surface p-4">
                    <p className="text-xs font-bold text-text-secondary">Pending Approval</p>
                    <p className="text-xl font-black text-amber-600 mt-1 tabular-nums">{inr(pendingAmt)}</p>
                </div>
                <div className="rounded-2xl border border-border bg-surface p-4">
                    <p className="text-xs font-bold text-text-secondary">Approved / Paid</p>
                    <p className="text-xl font-black text-emerald-600 mt-1 tabular-nums">{inr(settledAmt)}</p>
                </div>
            </div>

            {(caps.canReview || caps.canDisburse) && (
                <div className="flex gap-2">
                    <button
                        type="button"
                        onClick={() => setTab('mine')}
                        className={`px-4 py-2 rounded-xl text-xs font-bold border ${tab === 'mine' ? 'bg-primary text-white border-primary' : 'bg-surface text-text-secondary border-border'}`}
                    >
                        My Claims
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab('team')}
                        className={`px-4 py-2 rounded-xl text-xs font-bold border ${tab === 'team' ? 'bg-primary text-white border-primary' : 'bg-surface text-text-secondary border-border'}`}
                    >
                        Team Claims
                    </button>
                </div>
            )}

            {error && (
                <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 font-medium">
                    {error}
                </div>
            )}

            <div className="rounded-2xl border border-border bg-surface overflow-hidden">
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                        <thead className="bg-surface-elevated border-b border-border text-xs uppercase text-text-secondary">
                            <tr>
                                <th className="p-3.5 font-bold">Claim</th>
                                <th className="p-3.5 font-bold">Property</th>
                                <th className="p-3.5 font-bold">Requester</th>
                                <th className="p-3.5 font-bold">Date</th>
                                <th className="p-3.5 font-bold">Amount</th>
                                <th className="p-3.5 font-bold">Status</th>
                                <th className="p-3.5 font-bold text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {loading ? (
                                <tr><td colSpan={7} className="p-8 text-center text-text-secondary">Loading reimbursements…</td></tr>
                            ) : rows.length === 0 ? (
                                <tr><td colSpan={7} className="p-8 text-center text-text-secondary">No reimbursement claims yet.</td></tr>
                            ) : rows.map(r => (
                                <tr key={r.id} className="hover:bg-surface-elevated/50">
                                    <td className="p-3.5">
                                        <div className="font-bold text-text-primary">{r.title}</div>
                                        <div className="text-xs text-text-secondary capitalize">{r.category}{r.description ? ` · ${r.description}` : ''}</div>
                                        {r.receipt_url && (
                                            <a href={r.receipt_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary font-semibold mt-1 hover:underline">
                                                Receipt <ExternalLink className="w-3 h-3" />
                                            </a>
                                        )}
                                    </td>
                                    <td className="p-3.5 text-xs text-text-secondary">{r.property?.name || '—'}</td>
                                    <td className="p-3.5 text-xs font-medium text-text-primary">{r.requester?.full_name || r.requester?.email || '—'}</td>
                                    <td className="p-3.5 text-xs text-text-secondary whitespace-nowrap">{r.expense_date}</td>
                                    <td className="p-3.5 font-bold tabular-nums whitespace-nowrap">{inr(r.amount)}</td>
                                    <td className="p-3.5">
                                        <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-bold border capitalize ${STATUS_STYLE[r.status] || ''}`}>
                                            {r.status}
                                        </span>
                                        {r.rejection_reason && <div className="text-[11px] text-rose-600 mt-1">{r.rejection_reason}</div>}
                                    </td>
                                    <td className="p-3.5 text-right whitespace-nowrap space-x-1.5">
                                        {caps.canReview && r.status === 'submitted' && (
                                            <>
                                                <button type="button" disabled={busyId === r.id} onClick={() => handleAction(r.id, 'approve')} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50">
                                                    <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                                                </button>
                                                <button type="button" disabled={busyId === r.id} onClick={() => handleAction(r.id, 'reject')} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-50">
                                                    <XCircle className="w-3.5 h-3.5" /> Reject
                                                </button>
                                            </>
                                        )}
                                        {caps.canDisburse && r.status === 'approved' && (
                                            <button type="button" disabled={busyId === r.id} onClick={() => handleAction(r.id, 'mark_paid')} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-white text-xs font-bold hover:bg-primary/90 disabled:opacity-50">
                                                <Banknote className="w-3.5 h-3.5" /> Mark Paid
                                            </button>
                                        )}
                                        {r.status === 'submitted' && r.requester_id === user?.id && (
                                            <button type="button" disabled={busyId === r.id} onClick={() => handleDelete(r.id)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-border text-xs font-bold text-text-secondary hover:text-rose-600 disabled:opacity-50" title="Delete claim">
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </div>

            {showNew && (
                <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
                    <form onSubmit={handleCreate} className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-border p-6 space-y-4 shadow-xl">
                        <div className="flex items-center justify-between">
                            <h2 className="text-lg font-black text-text-primary">Submit Reimbursement</h2>
                            <button type="button" onClick={() => setShowNew(false)} className="text-sm font-bold text-text-secondary hover:text-text-primary">Close</button>
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-text-secondary mb-1">Title *</label>
                            <input required value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Client site cab fare" className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-transparent" />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs font-bold text-text-secondary mb-1">Amount (₹) *</label>
                                <input required type="number" min="1" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} placeholder="500" className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-transparent" />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-text-secondary mb-1">Expense Date *</label>
                                <input required type="date" value={expenseDate} onChange={e => setExpenseDate(e.target.value)} className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-transparent" />
                            </div>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs font-bold text-text-secondary mb-1">Category</label>
                                <select value={category} onChange={e => setCategory(e.target.value)} className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-transparent">
                                    <option value="travel">Travel</option>
                                    <option value="food">Food & Refreshments</option>
                                    <option value="supplies">Supplies</option>
                                    <option value="utilities">Utilities</option>
                                    <option value="other">Other</option>
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-text-secondary mb-1">Property</label>
                                <select value={propertyId} onChange={e => setPropertyId(e.target.value)} className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-transparent">
                                    <option value="">Org-wide / None</option>
                                    {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                                </select>
                            </div>
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-text-secondary mb-1">Description</label>
                            <textarea rows={2} value={description} onChange={e => setDescription(e.target.value)} placeholder="Optional details" className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-transparent" />
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-text-secondary mb-1">Receipt URL</label>
                            <input type="url" value={receiptUrl} onChange={e => setReceiptUrl(e.target.value)} placeholder="https://..." className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-transparent" />
                        </div>
                        <div className="flex justify-end gap-2 pt-2">
                            <button type="button" onClick={() => setShowNew(false)} className="px-4 py-2 rounded-xl border border-border text-sm font-bold">Cancel</button>
                            <button type="submit" disabled={submitting} className="px-4 py-2 rounded-xl bg-primary text-white text-sm font-bold disabled:opacity-50">
                                {submitting ? 'Submitting…' : 'Submit Claim'}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
}
