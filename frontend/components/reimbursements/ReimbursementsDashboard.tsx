'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { CheckCircle2, XCircle, Banknote, Trash2, ExternalLink, Receipt } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import MonthlyReimbursements from './MonthlyReimbursements';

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

const STATUS_STYLE: Record<string, string> = {
    submitted: 'bg-amber-50 text-amber-700 border-amber-200',
    approved: 'bg-sky-50 text-sky-700 border-sky-200',
    rejected: 'bg-rose-50 text-rose-700 border-rose-200',
    paid: 'bg-emerald-50 text-emerald-700 border-emerald-200',
};

const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export default function ReimbursementsDashboard() {
    const params = useParams();
    const { membership } = useAuth();
    const orgId = (typeof params?.orgId === 'string' ? params.orgId : '') || membership?.org_id || '';
    return (
        <div className="space-y-6">
            <h1 className="flex items-center gap-2 text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                <Receipt className="size-6 text-primary" /> Reimbursements
            </h1>
            <MonthlyReimbursements key={orgId} orgId={orgId} />
            {orgId && <EarlierClaims key={orgId} orgId={orgId} />}
        </div>
    );
}

function EarlierClaims({ orgId }: { orgId: string }) {
    const { user } = useAuth();
    const [open, setOpen] = useState(false);
    const [tab, setTab] = useState<'mine' | 'team'>('mine');
    const [rows, setRows] = useState<ReimbursementRow[]>([]);
    const [caps, setCaps] = useState({ canReview: false, canDisburse: false });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [busyId, setBusyId] = useState<string | null>(null);

    const load = useCallback(async () => {
        if (!orgId) return;
        setLoading(true);
        setError('');
        try {
            const res = await fetch(`/api/reimbursements?org_id=${encodeURIComponent(orgId)}&tab=${tab}`);
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to load reimbursements');
            setRows(data.reimbursements || []);
            setCaps(data.capabilities || { canReview: false, canDisburse: false });
        } catch (err: any) {
            setError(err.message || 'Failed to load reimbursements');
        } finally {
            setLoading(false);
        }
    }, [orgId, tab]);

    useEffect(() => {
        if (open) void load();
    }, [load, open]);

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

    return (
        <details className="space-y-4 rounded-xl border border-border bg-surface p-4" onToggle={event => setOpen(event.currentTarget.open)}>
            <summary className="cursor-pointer font-semibold">Earlier individual claims</summary>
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
        </details>
    );
}
