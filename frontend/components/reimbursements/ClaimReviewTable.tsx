'use client';

import React, { useState } from 'react';
import { Check, XCircle, FileQuestion, Paperclip, Upload, CheckCheck, IndianRupee, ArrowLeft, MessageSquare } from 'lucide-react';
import {
    ReimbClaim,
    ReimbItem,
    ReimbSettings,
    CLAIM_STATUS_META,
    ITEM_STATUS_META,
    AI_CHECK_META,
    inr,
} from './types';

interface ClaimReviewTableProps {
    orgId: string;
    claim: ReimbClaim;
    items: ReimbItem[];
    settings: ReimbSettings;
    currentUserId: string;
    canPay: boolean;
    isAdmin: boolean;
    onBack: () => void;
    onRefresh: () => Promise<void>;
}

export default function ClaimReviewTable({
    orgId,
    claim,
    items,
    settings,
    currentUserId,
    canPay,
    isAdmin,
    onBack,
    onRefresh,
}: ClaimReviewTableProps) {
    const isManager = claim.manager_id === currentUserId || isAdmin;
    const isEmployee = claim.employee_id === currentUserId;
    const isAccounts = canPay || isAdmin;

    const [busyId, setBusyId] = useState<string | null>(null);
    const [noteDraft, setNoteDraft] = useState<{ itemId: string; action: 'approved' | 'bill_requested' | 'rejected' } | null>(null);
    const [noteText, setNoteText] = useState('');
    const [utr, setUtr] = useState(claim.utr_number || '');
    const [payDate, setPayDate] = useState(claim.payment_date || new Date().toISOString().slice(0, 10));
    const [accountsNote, setAccountsNote] = useState(claim.accounts_note || '');
    const [error, setError] = useState<string | null>(null);

    const activeSystemCols = settings.columns.filter((c) => c.enabled);
    const customCols = Array.isArray(claim.custom_columns) ? claim.custom_columns : [];
    const claimMeta = CLAIM_STATUS_META[claim.status] || CLAIM_STATUS_META.draft;

    const callPatch = async (payload: Record<string, unknown>) => {
        setError(null);
        const res = await fetch(`/api/reimbursements/claims/${claim.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ organization_id: orgId, ...payload }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Action failed');
        await onRefresh();
    };

    const handleManagerAction = async (itemId: string, status: 'approved' | 'bill_requested' | 'rejected', managerNote?: string) => {
        setBusyId(itemId);
        try {
            await callPatch({ action: 'review_item', item_id: itemId, status, manager_note: managerNote || null });
            setNoteDraft(null);
            setNoteText('');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed');
        } finally {
            setBusyId(null);
        }
    };

    const handleApproveAll = async () => {
        setBusyId('all');
        try {
            await callPatch({ action: 'approve_all' });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed');
        } finally {
            setBusyId(null);
        }
    };

    const handleEmployeeResubmitBill = async (item: ReimbItem, file: File) => {
        if (!item.id) return;
        setBusyId(item.id);
        setError(null);
        try {
            const fd = new FormData();
            fd.append('file', file);
            if (item.amount) fd.append('expected_amount', String(item.amount));
            if (item.expense_date) fd.append('expected_date', item.expense_date);
            const up = await fetch(`/api/reimbursements/upload?org_id=${encodeURIComponent(orgId)}`, {
                method: 'POST',
                body: fd,
            });
            const upData = await up.json();
            if (!up.ok) throw new Error(upData.error || 'Upload failed');

            await callPatch({
                action: 'resubmit_item',
                item_id: item.id,
                bill_url: upData.file_url,
                bill_name: upData.file_name,
                bill_hash: upData.bill_hash || null,
                ai_check: upData.ai_check || null,
            });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to upload bill');
        } finally {
            setBusyId(null);
        }
    };

    const handleMarkPaid = async () => {
        if (!utr.trim()) return setError('Enter UTR number');
        setBusyId('pay');
        try {
            await callPatch({
                action: 'mark_paid',
                utr_number: utr.trim(),
                payment_date: payDate,
                accounts_note: accountsNote.trim() || null,
            });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to mark paid');
        } finally {
            setBusyId(null);
        }
    };

    const pendingCount = items.filter((i) => i.status === 'pending').length;
    const approvedTotal = items.filter((i) => i.status === 'approved' || i.status === 'paid').reduce((s, i) => s + Number(i.amount || 0), 0);
    const rejectedTotal = items.filter((i) => i.status === 'rejected').reduce((s, i) => s + Number(i.amount || 0), 0);
    const hasApprovedToPay = items.some((i) => i.status === 'approved') && claim.status !== 'paid';

    return (
        <div className="bg-surface border border-border rounded-2xl p-4 sm:p-5 space-y-4 shadow-sm">
            {/* Header */}
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <button
                        type="button"
                        onClick={onBack}
                        className="inline-flex items-center gap-1 text-xs font-bold text-text-secondary hover:text-text-primary mb-2"
                    >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        Back to list
                    </button>
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h2 className="text-lg font-extrabold text-text-primary">{claim.title}</h2>
                        <span className="text-xs font-mono text-text-tertiary">{claim.claim_number}</span>
                        <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${claimMeta.cls}`}>
                            {claimMeta.label}
                        </span>
                    </div>
                    <p className="text-xs text-text-secondary mt-1">
                        Employee: <span className="font-semibold text-text-primary">{claim.employee?.full_name || claim.employee?.email}</span>
                        {' · '}
                        Manager: <span className="font-semibold text-text-primary">{claim.manager?.full_name || claim.manager?.email}</span>
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                    <div className="text-right text-xs">
                        <div className="text-text-secondary">Claimed: <span className="font-bold text-text-primary">{inr(claim.total_claimed)}</span></div>
                        <div className="text-emerald-700">Approved: <span className="font-bold">{inr(approvedTotal)}</span></div>
                        {rejectedTotal > 0 && <div className="text-red-600">Rejected: <span className="font-bold">{inr(rejectedTotal)}</span></div>}
                    </div>
                    {isManager && pendingCount > 0 && claim.status !== 'paid' && (
                        <button
                            type="button"
                            disabled={busyId === 'all'}
                            onClick={handleApproveAll}
                            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 disabled:opacity-50"
                        >
                            <CheckCheck className="w-3.5 h-3.5" />
                            Approve All Pending ({pendingCount})
                        </button>
                    )}
                </div>
            </div>

            {error && (
                <div className="px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 text-xs font-semibold">
                    {error}
                </div>
            )}

            {/* Desktop Tabular Excel-like Review Grid */}
            <div className="hidden md:block overflow-x-auto border border-border rounded-xl">
                <table className="w-full text-xs border-collapse">
                    <thead>
                        <tr className="bg-surface-elevated border-b border-border text-left text-[11px] font-bold uppercase tracking-wider text-text-secondary">
                            <th className="px-2.5 py-2.5 border-r border-border w-9 text-center">#</th>
                            {activeSystemCols.map((col) => (
                                <th key={col.key} className="px-3 py-2.5 border-r border-border whitespace-nowrap">
                                    {col.label}
                                </th>
                            ))}
                            {customCols.map((col) => (
                                <th key={col.key} className="px-3 py-2.5 border-r border-border whitespace-nowrap bg-primary/5">
                                    {col.label}
                                </th>
                            ))}
                            <th className="px-3 py-2.5 border-r border-border whitespace-nowrap">Cost Mapping</th>
                            <th className="px-3 py-2.5 border-r border-border whitespace-nowrap">AI Bill Check</th>
                            <th className="px-3 py-2.5 border-r border-border whitespace-nowrap">Status</th>
                            <th className="px-3 py-2.5 whitespace-nowrap">Actions / Note</th>
                        </tr>
                    </thead>
                    <tbody>
                        {items.map((it, idx) => {
                            const st = ITEM_STATUS_META[it.status || 'pending'] || ITEM_STATUS_META.pending;
                            const isBusy = busyId === it.id;

                            return (
                                <tr key={it.id || idx} className="border-b border-border last:border-b-0 hover:bg-surface-elevated/40">
                                    <td className="px-2.5 py-2 border-r border-border text-center font-mono text-text-tertiary">
                                        {idx + 1}
                                    </td>
                                    {activeSystemCols.map((col) => {
                                        if (col.key === 'expense_date') return <td key={col.key} className="px-3 py-2 border-r border-border whitespace-nowrap font-mono">{it.expense_date}</td>;
                                        if (col.key === 'category') return <td key={col.key} className="px-3 py-2 border-r border-border whitespace-nowrap">{it.category}</td>;
                                        if (col.key === 'description') return <td key={col.key} className="px-3 py-2 border-r border-border min-w-[220px] max-w-[320px] whitespace-pre-wrap break-words">{it.description}</td>;
                                        if (col.key === 'property_name') return <td key={col.key} className="px-3 py-2 border-r border-border whitespace-nowrap">{it.property_name || '—'}</td>;
                                        if (col.key === 'payment_mode') return <td key={col.key} className="px-3 py-2 border-r border-border whitespace-nowrap">{it.payment_mode}</td>;
                                        if (col.key === 'amount') return <td key={col.key} className="px-3 py-2 border-r border-border whitespace-nowrap text-right font-mono font-bold">{inr(it.amount)}</td>;
                                        if (col.key === 'bill') {
                                            return (
                                                <td key={col.key} className="px-3 py-2 border-r border-border whitespace-nowrap">
                                                    {it.signed_url ? (
                                                        <a
                                                            href={it.signed_url}
                                                            target="_blank"
                                                            rel="noopener noreferrer"
                                                            className="inline-flex items-center gap-1 text-primary font-semibold hover:underline"
                                                        >
                                                            <Paperclip className="w-3 h-3" />
                                                            {it.bill_name || 'View Bill'}
                                                        </a>
                                                    ) : (
                                                        <span className="text-text-tertiary">No bill</span>
                                                    )}
                                                </td>
                                            );
                                        }
                                        return (
                                            <td key={col.key} className="px-3 py-2 border-r border-border whitespace-nowrap">
                                                {it.custom_fields?.[col.key] || '—'}
                                            </td>
                                        );
                                    })}

                                    {customCols.map((col) => (
                                        <td key={col.key} className="px-3 py-2 border-r border-border whitespace-nowrap bg-primary/[0.02]">
                                            {it.custom_fields?.[col.key] || '—'}
                                        </td>
                                    ))}

                                    <td className="px-3 py-2 border-r border-border whitespace-nowrap">
                                        {it.cost_center ? (
                                            <div>
                                                <div className="font-semibold text-text-primary">{it.cost_center}</div>
                                                {it.gl_code && <div className="text-[10px] font-mono text-text-tertiary">GL: {it.gl_code}</div>}
                                            </div>
                                        ) : (
                                            <span className="text-text-tertiary">Unmapped</span>
                                        )}
                                    </td>

                                    <td className="px-3 py-2 border-r border-border whitespace-nowrap">
                                        {it.ai_check && it.ai_check.status !== 'skipped' ? (
                                            <div className="space-y-1">
                                                <span
                                                    className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                                        (AI_CHECK_META[it.ai_check.status] || AI_CHECK_META.skipped).cls
                                                    }`}
                                                    title={[it.ai_check.summary, ...(it.ai_check.flags || [])].filter(Boolean).join('\n')}
                                                >
                                                    {(AI_CHECK_META[it.ai_check.status] || AI_CHECK_META.skipped).label}
                                                </span>
                                                {it.ai_check.extracted_amount !== null && (
                                                    <div className="text-[10px] font-mono text-text-secondary">
                                                        Bill: {inr(it.ai_check.extracted_amount)}
                                                    </div>
                                                )}
                                                {it.ai_check.flags?.length > 0 && (
                                                    <div className="text-[10px] text-red-600 max-w-[180px] whitespace-normal">
                                                        {it.ai_check.flags[0]}
                                                    </div>
                                                )}
                                            </div>
                                        ) : (
                                            <span className="text-text-tertiary">—</span>
                                        )}
                                    </td>

                                    <td className="px-3 py-2 border-r border-border whitespace-nowrap">
                                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${st.cls}`}>
                                            {st.label}
                                        </span>
                                        {it.manager_note && (
                                            <div className="text-[11px] text-text-secondary mt-1 max-w-[180px] whitespace-normal">
                                                Note: {it.manager_note}
                                            </div>
                                        )}
                                    </td>

                                    <td className="px-3 py-2 whitespace-nowrap">
                                        {isManager && it.status !== 'paid' && claim.status !== 'paid' && it.id && (
                                            <div className="flex items-center gap-1">
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => handleManagerAction(it.id!, 'approved')}
                                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-emerald-700 hover:bg-emerald-100 font-bold"
                                                    title="Approve row"
                                                >
                                                    <Check className="w-3 h-3" />
                                                    Approve
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => {
                                                        setNoteDraft({ itemId: it.id!, action: 'approved' });
                                                        setNoteText(it.manager_note || '');
                                                    }}
                                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 font-bold"
                                                    title="Approve with remark"
                                                >
                                                    <MessageSquare className="w-3 h-3" />
                                                    Remark
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => {
                                                        setNoteDraft({ itemId: it.id!, action: 'bill_requested' });
                                                        setNoteText(it.manager_note || '');
                                                    }}
                                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 font-bold"
                                                    title="Ask employee for bill"
                                                >
                                                    <FileQuestion className="w-3 h-3" />
                                                    Ask Bill
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isBusy}
                                                    onClick={() => {
                                                        setNoteDraft({ itemId: it.id!, action: 'rejected' });
                                                        setNoteText(it.manager_note || '');
                                                    }}
                                                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-red-50 text-red-700 hover:bg-red-100 font-bold"
                                                    title="Reject row"
                                                >
                                                    <XCircle className="w-3 h-3" />
                                                    Reject
                                                </button>
                                            </div>
                                        )}

                                        {isEmployee && it.status === 'bill_requested' && it.id && (
                                            <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-white font-bold cursor-pointer hover:opacity-90">
                                                <Upload className="w-3 h-3" />
                                                {isBusy ? 'Uploading...' : 'Upload Bill & Resubmit'}
                                                <input
                                                    type="file"
                                                    accept="image/*,.pdf"
                                                    className="hidden"
                                                    disabled={isBusy}
                                                    onChange={(e) => {
                                                        const f = e.target.files?.[0];
                                                        if (f) handleEmployeeResubmitBill(it, f);
                                                        e.target.value = '';
                                                    }}
                                                />
                                            </label>
                                        )}
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            {/* Mobile Review Cards */}
            <div className="md:hidden space-y-3">
                {items.map((it, idx) => {
                    const st = ITEM_STATUS_META[it.status || 'pending'] || ITEM_STATUS_META.pending;
                    const isBusy = busyId === it.id;
                    return (
                        <div key={it.id || idx} className="border border-border rounded-xl p-3 space-y-2 bg-background text-xs">
                            <div className="flex items-start justify-between gap-2">
                                <div>
                                    <span className="font-mono text-text-tertiary mr-1.5">#{idx + 1}</span>
                                    <span className="font-mono font-semibold">{it.expense_date}</span>
                                    <span className="mx-1.5 text-text-tertiary">·</span>
                                    <span className="font-semibold">{it.category}</span>
                                </div>
                                <span className="font-mono font-bold text-sm text-primary">{inr(it.amount)}</span>
                            </div>
                            <p className="text-text-primary whitespace-pre-wrap break-words">{it.description}</p>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-text-secondary">
                                <span>{it.payment_mode}</span>
                                {it.property_name && <span>· {it.property_name}</span>}
                                {it.cost_center && <span>· CC: {it.cost_center}</span>}
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${st.cls}`}>{st.label}</span>
                                {it.signed_url && (
                                    <a href={it.signed_url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary font-semibold">
                                        <Paperclip className="w-3 h-3" />
                                        {it.bill_name || 'View Bill'}
                                    </a>
                                )}
                            </div>
                            {it.manager_note && (
                                <div className="text-[11px] text-text-secondary bg-surface-elevated px-2.5 py-1.5 rounded-lg">
                                    Remark: {it.manager_note}
                                </div>
                            )}
                            {isManager && it.status !== 'paid' && claim.status !== 'paid' && it.id && (
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                    <button type="button" disabled={isBusy} onClick={() => handleManagerAction(it.id!, 'approved')} className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-bold">Approve</button>
                                    <button type="button" disabled={isBusy} onClick={() => { setNoteDraft({ itemId: it.id!, action: 'approved' }); setNoteText(it.manager_note || ''); }} className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-bold">Remark</button>
                                    <button type="button" disabled={isBusy} onClick={() => { setNoteDraft({ itemId: it.id!, action: 'bill_requested' }); setNoteText(it.manager_note || ''); }} className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700 font-bold">Ask Bill</button>
                                    <button type="button" disabled={isBusy} onClick={() => { setNoteDraft({ itemId: it.id!, action: 'rejected' }); setNoteText(it.manager_note || ''); }} className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 font-bold">Reject</button>
                                </div>
                            )}
                            {isEmployee && it.status === 'bill_requested' && it.id && (
                                <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-primary text-white font-bold cursor-pointer">
                                    <Upload className="w-3 h-3" />
                                    {isBusy ? 'Uploading...' : 'Upload Bill & Resubmit'}
                                    <input type="file" accept="image/*,.pdf" className="hidden" disabled={isBusy} onChange={(e) => { const f = e.target.files?.[0]; if (f) handleEmployeeResubmitBill(it, f); e.target.value = ''; }} />
                                </label>
                            )}
                        </div>
                    );
                })}
            </div>

            {/* Accounts Payout Box */}
            {isAccounts && hasApprovedToPay && (
                <div className="bg-surface-elevated border border-border rounded-xl p-4 flex flex-wrap items-end gap-3">
                    <div>
                        <label className="block text-[11px] font-bold uppercase text-text-secondary mb-1">UTR / Reference No.</label>
                        <input
                            type="text"
                            value={utr}
                            onChange={(e) => setUtr(e.target.value)}
                            placeholder="Enter UTR number"
                            className="px-3 py-2 text-xs bg-background border border-border rounded-xl w-52"
                        />
                    </div>
                    <div>
                        <label className="block text-[11px] font-bold uppercase text-text-secondary mb-1">Payment Date</label>
                        <input
                            type="date"
                            value={payDate}
                            onChange={(e) => setPayDate(e.target.value)}
                            className="px-3 py-2 text-xs bg-background border border-border rounded-xl"
                        />
                    </div>
                    <div className="flex-1 min-w-[180px]">
                        <label className="block text-[11px] font-bold uppercase text-text-secondary mb-1">Accounts Note (Optional)</label>
                        <input
                            type="text"
                            value={accountsNote}
                            onChange={(e) => setAccountsNote(e.target.value)}
                            placeholder="Bank / payout remarks"
                            className="w-full px-3 py-2 text-xs bg-background border border-border rounded-xl"
                        />
                    </div>
                    <button
                        type="button"
                        disabled={busyId === 'pay'}
                        onClick={handleMarkPaid}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-emerald-600 text-white rounded-xl hover:bg-emerald-700 disabled:opacity-50"
                    >
                        <IndianRupee className="w-3.5 h-3.5" />
                        {busyId === 'pay' ? 'Saving...' : `Mark Paid (${inr(approvedTotal)})`}
                    </button>
                </div>
            )}

            {claim.status === 'paid' && (
                <div className="px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">
                    Paid {inr(claim.total_approved)} on {claim.payment_date || '—'} · UTR: <span className="font-mono font-bold">{claim.utr_number}</span>
                    {claim.accounts_note ? ` · ${claim.accounts_note}` : ''}
                </div>
            )}

            {/* Manager Note Modal for Ask Bill / Reject */}
            {noteDraft && (
                <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
                    <div className="bg-surface border border-border rounded-2xl p-5 w-full max-w-md space-y-3 shadow-xl">
                        <h3 className="text-sm font-bold">
                            {noteDraft.action === 'approved'
                                ? 'Approve with Remark'
                                : noteDraft.action === 'bill_requested'
                                    ? 'Ask Employee for Bill'
                                    : 'Reject Expense Row'}
                        </h3>
                        <textarea
                            rows={3}
                            value={noteText}
                            onChange={(e) => setNoteText(e.target.value)}
                            placeholder={
                                noteDraft.action === 'approved'
                                    ? 'Optional remark for the employee (e.g. Approved as exception)'
                                    : noteDraft.action === 'bill_requested'
                                        ? 'e.g. Please upload the GST invoice / hotel bill for this amount'
                                        : 'Reason for rejecting this expense'
                            }
                            className="w-full p-3 text-xs bg-background border border-border rounded-xl"
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setNoteDraft(null)}
                                className="px-3 py-1.5 text-xs font-bold border border-border rounded-xl"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => handleManagerAction(noteDraft.itemId, noteDraft.action, noteText)}
                                className={`px-3 py-1.5 text-xs font-bold text-white rounded-xl ${
                                    noteDraft.action === 'approved'
                                        ? 'bg-emerald-600'
                                        : noteDraft.action === 'bill_requested'
                                            ? 'bg-amber-600'
                                            : 'bg-red-600'
                                }`}
                            >
                                Confirm
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
