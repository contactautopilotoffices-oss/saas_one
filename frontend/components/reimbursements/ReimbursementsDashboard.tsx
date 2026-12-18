'use client';
import { SkeletonTableRows } from '@/frontend/components/ui/Skeleton';
import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import PersonIdentity from '@/frontend/components/shared/PersonIdentity';
import { CheckCircle2, ChevronDown, XCircle, Banknote, Trash2, ExternalLink } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import { Button } from '@/frontend/components/ui/button';
import { Card } from '@/frontend/components/ui/card';
import { cn } from '@/backend/lib/utils';
import MonthlyReimbursements, { StatusBadge } from './MonthlyReimbursements';
import styles from './reimbursements.module.css';

// Owner 2026-12-11: no Google font download here; it broke `next build` (next/font error). The font stack lives in
// reimbursements.module.css.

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

const inr = (n: number) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export default function ReimbursementsDashboard({ organizationId }: { organizationId?: string }) {
    const params = useParams();
    const { membership } = useAuth();
    const orgId = organizationId || (typeof params?.orgId === 'string' ? params.orgId : '') || membership?.org_id || '';
    return (
        <div className={cn(styles.ui,'min-w-0 space-y-5')}>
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
    const [caps, setCaps] = useState({ canReview: false, canDisburse: false, canViewTeam: false });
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
            setCaps(data.capabilities || { canReview: false, canDisburse: false, canViewTeam: false });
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
        <details className={cn(styles.panel, 'group space-y-4 px-5 py-4')} onToggle={event => setOpen(event.currentTarget.open)}>
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 [&::-webkit-details-marker]:hidden">
                <span>
                    <span className="block font-semibold text-text-primary">Earlier individual claims</span>
                    <span className="mt-1 block text-xs text-text-secondary">Single-expense claims raised before monthly claims</span>
                </span>
                <ChevronDown aria-hidden className="size-4 text-text-secondary transition-transform group-open:rotate-180" />
            </summary>
            {caps.canViewTeam && (
                <div className="flex gap-2">
                    <Button
                        type="button"
                        size="sm"
                        variant={tab === 'mine' ? 'primary' : 'solid'}
                        aria-pressed={tab === 'mine'}
                        onClick={() => setTab('mine')}
                    >
                        My Claims
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant={tab === 'team' ? 'primary' : 'solid'}
                        aria-pressed={tab === 'team'}
                        onClick={() => setTab('team')}
                    >
                        Team Claims
                    </Button>
                </div>
            )}

            {error && (
                <Card role="alert" className="px-4 py-3 text-sm font-medium text-error">
                    {error}
                </Card>
            )}

            <Card className={cn(styles.panel, "overflow-hidden")}>
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                        <thead className="border-b border-[var(--reimb-divider)] bg-surface-elevated text-xs text-[var(--reimb-table-text)]">
                            <tr className="[&>th]:px-3.5 [&>th]:py-3 [&>th]:font-medium">
                                <th scope="col">Claim</th>
                                <th scope="col">Property</th>
                                <th scope="col">Requester</th>
                                <th scope="col">Date</th>
                                <th scope="col">Amount</th>
                                <th scope="col">Status</th>
                                <th scope="col" className="text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--reimb-divider)]">
                            {loading ? (
                                <SkeletonTableRows rows={5} columns={7} label="Loading reimbursements…" />
                            ) : rows.length === 0 ? (
                                <tr><td colSpan={7} className="p-8 text-center text-text-secondary">No reimbursement claims yet.</td></tr>
                            ) : rows.map(r => (
                                <tr key={r.id} className="hover:bg-surface-elevated/50 [&>td]:px-3.5 [&>td]:py-4">
                                    <td>
                                        <div className="font-bold text-text-primary">{r.title}</div>
                                        <div className="text-xs text-text-secondary capitalize">{r.category}{r.description ? ` · ${r.description}` : ''}</div>
                                        {r.receipt_url && (
                                            <a href={r.receipt_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary font-semibold mt-1 hover:underline">
                                                Receipt <ExternalLink className="w-3 h-3" />
                                            </a>
                                        )}
                                    </td>
                                    <td className="text-xs text-text-secondary">{r.property?.name || '—'}</td>
                                    <td className="text-xs font-medium text-text-primary"><PersonIdentity userId={r.requester?.id} name={r.requester?.full_name || r.requester?.email || '—'} /></td>
                                    <td className="text-xs text-text-secondary whitespace-nowrap">{r.expense_date}</td>
                                    <td className="font-semibold tabular-nums whitespace-nowrap">{inr(r.amount)}</td>
                                    <td>
                                        <StatusBadge status={r.status} />
                                        {r.rejection_reason && <div className="text-[11px] text-rose-600 mt-1">{r.rejection_reason}</div>}
                                    </td>
                                    <td className="text-right whitespace-nowrap space-x-1.5">
                                        {caps.canReview && r.status === 'submitted' && (
                                            <>
                                                <Button type="button" size="sm" variant="success" disabled={busyId === r.id} onClick={() => handleAction(r.id, 'approve')} className="gap-1">
                                                    <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                                                </Button>
                                                <Button type="button" size="sm" variant="danger" disabled={busyId === r.id} onClick={() => handleAction(r.id, 'reject')} className="gap-1">
                                                    <XCircle className="w-3.5 h-3.5" /> Reject
                                                </Button>
                                            </>
                                        )}
                                        {caps.canDisburse && r.status === 'approved' && (
                                            <Button type="button" size="sm" disabled={busyId === r.id} onClick={() => handleAction(r.id, 'mark_paid')} className="gap-1">
                                                <Banknote className="w-3.5 h-3.5" /> Mark Paid
                                            </Button>
                                        )}
                                        {r.status === 'submitted' && r.requester_id === user?.id && (
                                            <Button type="button" size="sm" variant="solid" disabled={busyId === r.id} onClick={() => handleDelete(r.id)} aria-label="Delete claim">
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </Button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </Card>
        </details>
    );
}
