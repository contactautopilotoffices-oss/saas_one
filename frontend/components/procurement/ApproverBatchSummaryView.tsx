'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
    FileSpreadsheet, Download, CheckCircle2, XCircle, ChevronDown, ChevronUp,
    Building2, Eye, Loader2, Calendar, MessageSquare
} from 'lucide-react';
import { siteEstimatedAmount, siteVendorQuotation, quoteBatchId, requisitionNotes } from '@/backend/lib/procurement/requisition-approval.mjs';
import { maskStorageUrl } from '@/frontend/utils/storageUrl';
import type { CumulativeSummaryRow } from '@/backend/lib/procurement/cumulativeSummary';

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

const fmt = (n: number) => (n ? Math.round(n).toLocaleString('en-IN') : '0');

interface ApproverBatchSummaryViewProps {
    requisitions: any[];
    organizationId: string;
    onOpenRequisition: (req: any) => void;
    onBatchActioned: () => void;
}

export default function ApproverBatchSummaryView({
    requisitions,
    organizationId,
    onOpenRequisition,
    onBatchActioned,
}: ApproverBatchSummaryViewProps) {
    const [expandedKey, setExpandedKey] = useState<string | null>(null);
    const [commentsByBatch, setCommentsByBatch] = useState<Record<string, string>>({});
    const [busyBatchKey, setBusyBatchKey] = useState<string | null>(null);
    const [fetchedRowsByBatch, setFetchedRowsByBatch] = useState<Record<string, CumulativeSummaryRow[]>>({});
    const [loadingBatchKey, setLoadingBatchKey] = useState<string | null>(null);
    const [selectedMonth, setSelectedMonth] = useState<string>('all');
    const [selectedYear, setSelectedYear] = useState<string>('all');

    const batches = useMemo(() => {
        const pending = requisitions.filter(r => {
            if (r.status !== 'pending_approval') return false;
            if (selectedMonth !== 'all' && String(r.requisition_month) !== selectedMonth) return false;
            if (selectedYear !== 'all' && String(r.requisition_year) !== selectedYear) return false;
            return true;
        });
        const map = new Map<string, {
            key: string;
            month: number;
            year: number;
            fileUrl: string | null;
            fileName: string | null;
            vendorNotes: string;
            savedRows: CumulativeSummaryRow[] | null;
            items: any[];
            totalAmount: number;
        }>();

        for (const req of pending) {
            const bId = quoteBatchId(req);
            const key = bId || `period_${req.requisition_year}_${req.requisition_month}`;
            const vq = siteVendorQuotation(req);
            const notesObj = requisitionNotes(req);
            if (!map.has(key)) {
                map.set(key, {
                    key,
                    month: req.requisition_month,
                    year: req.requisition_year,
                    fileUrl: vq?.file_url || null,
                    fileName: vq?.file_name || null,
                    vendorNotes: vq?.notes || '',
                    savedRows: Array.isArray(notesObj?.cumulative_summary_rows) ? notesObj.cumulative_summary_rows : null,
                    items: [],
                    totalAmount: 0,
                });
            }
            const grp = map.get(key)!;
            grp.items.push(req);
            grp.totalAmount += siteEstimatedAmount(req);
            if (!grp.fileUrl && vq?.file_url) {
                grp.fileUrl = vq.file_url;
                grp.fileName = vq.file_name || null;
            }
            if (!grp.savedRows && Array.isArray(notesObj?.cumulative_summary_rows)) {
                grp.savedRows = notesObj.cumulative_summary_rows;
            }
        }

        return Array.from(map.values());
    }, [requisitions, selectedMonth, selectedYear]);

    // Fetch live cumulative summary rows for any batch that doesn't have savedRows embedded
    useEffect(() => {
        if (!organizationId) return;
        for (const batch of batches) {
            if (batch.savedRows || fetchedRowsByBatch[batch.key]) continue;
            const ids = batch.items.map(r => r.id).join(',');
            setLoadingBatchKey(batch.key);
            fetch(`/api/procurement/requisitions/cumulative-summary?organization_id=${organizationId}&month=${batch.month}&year=${batch.year}&requisition_ids=${encodeURIComponent(ids)}`)
                .then(r => r.json())
                .then(d => {
                    if (Array.isArray(d?.rows)) {
                        setFetchedRowsByBatch(prev => ({ ...prev, [batch.key]: d.rows }));
                    }
                })
                .catch(err => console.error('Failed to load batch cumulative sheet:', err))
                .finally(() => setLoadingBatchKey(prev => (prev === batch.key ? null : prev)));
        }
    }, [batches, organizationId, fetchedRowsByBatch]);

    const handleBatchAction = async (batch: (typeof batches)[number], action: 'approve' | 'reject') => {
        const remarks = (commentsByBatch[batch.key] || '').trim();
        if (action === 'reject' && !remarks) {
            alert('Please add a comment explaining the rejection reason.');
            return;
        }
        setBusyBatchKey(batch.key);
        try {
            const res = await fetch('/api/procurement/requisitions/bulk-approve-action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    requisition_ids: batch.items.map(r => r.id),
                    action,
                    remarks,
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Action failed');
            onBatchActioned();
        } catch (err: any) {
            alert(err.message || 'Failed to update batch');
        } finally {
            setBusyBatchKey(null);
        }
    };

    const filterBar = (
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 p-3 rounded-2xl border border-slate-200 dark:border-slate-700">
            <span className="text-xs font-bold text-slate-600 dark:text-slate-300">Filter Pending Approvals by Period:</span>
            <div className="flex items-center gap-2">
                <select
                    value={selectedMonth}
                    onChange={e => setSelectedMonth(e.target.value)}
                    className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                    <option value="all">All Months</option>
                    {MONTH_NAMES.map((m, idx) => (
                        <option key={m} value={String(idx + 1)}>{m}</option>
                    ))}
                </select>
                <select
                    value={selectedYear}
                    onChange={e => setSelectedYear(e.target.value)}
                    className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                    <option value="all">All Years</option>
                    {[2025, 2026, 2027, 2028].map(y => (
                        <option key={y} value={String(y)}>{y}</option>
                    ))}
                </select>
            </div>
        </div>
    );

    if (batches.length === 0) {
        return (
            <div className="space-y-4">
                {filterBar}
                <div className="bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 p-10 text-center text-xs text-slate-500 dark:text-slate-400">
                    No pending approval batches for the selected period.
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-5">
            {filterBar}
            <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                <span className="font-bold">
                    Approval Required: {batches.length} monthly requisition batch{batches.length === 1 ? '' : 'es'} awaiting your review.
                </span>
            </div>
            {batches.map(batch => {
                const monthLabel = `${MONTH_NAMES[(batch.month || 1) - 1] || 'Month'} ${batch.year}`;
                const isExpanded = expandedKey === batch.key;
                const isBusy = busyBatchKey === batch.key;
                const sheetRows = batch.savedRows || fetchedRowsByBatch[batch.key] || [];
                const totals = sheetRows.reduce(
                    (acc, r) => ({
                        beverage_pi: acc.beverage_pi + (Number(r.beverage_pi) || 0),
                        beverage_variance: acc.beverage_variance + (Number(r.beverage_variance) || 0),
                        beverage_budget: acc.beverage_budget + (Number(r.beverage_budget) || 0),
                        hk_tissue_pi: acc.hk_tissue_pi + (Number(r.hk_tissue_pi) || 0),
                        hk_tissue_variance: acc.hk_tissue_variance + (Number(r.hk_tissue_variance) || 0),
                        hk_tissue_budget: acc.hk_tissue_budget + (Number(r.hk_tissue_budget) || 0),
                    }),
                    { beverage_pi: 0, beverage_variance: 0, beverage_budget: 0, hk_tissue_pi: 0, hk_tissue_variance: 0, hk_tissue_budget: 0 }
                );
                const excelHref = batch.fileUrl
                    ? (maskStorageUrl(batch.fileUrl) || batch.fileUrl)
                    : `/api/procurement/requisitions/cumulative-summary?organization_id=${organizationId}&month=${batch.month}&year=${batch.year}&format=xlsx`;

                return (
                    <div
                        key={batch.key}
                        className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-xs overflow-hidden"
                    >
                        {/* Batch Header Row */}
                        <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-700">
                            <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2.5">
                                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200 text-xs font-black">
                                        <Calendar className="w-3.5 h-3.5" />
                                        {monthLabel} Monthly Requisition
                                    </span>
                                    <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold">
                                        {batch.items.length} Site{batch.items.length === 1 ? '' : 's'}
                                    </span>
                                    <span className="text-sm font-black text-emerald-700 dark:text-emerald-400">
                                        ₹{Math.round(batch.totalAmount).toLocaleString('en-IN')}
                                    </span>
                                </div>
                                {batch.vendorNotes && (
                                    <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                                        <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                                        <span>Procurement Note: {batch.vendorNotes}</span>
                                    </p>
                                )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                <a
                                    href={excelHref}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-bold"
                                >
                                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                                    <span>Excel</span>
                                    <Download className="w-3 h-3" />
                                </a>

                                <button
                                    type="button"
                                    onClick={() => setExpandedKey(isExpanded ? null : batch.key)}
                                    className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold cursor-pointer"
                                >
                                    {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                    <span>{isExpanded ? 'Hide Individual Sites' : `View Sites (${batch.items.length})`}</span>
                                </button>
                            </div>
                        </div>

                        {/* Inline Cumulative Sheet Table (no download needed) */}
                        {loadingBatchKey === batch.key && sheetRows.length === 0 ? (
                            <div className="p-6 flex items-center justify-center gap-2 text-xs text-slate-500">
                                <Loader2 className="w-4 h-4 animate-spin" /> Loading cumulative sheet...
                            </div>
                        ) : sheetRows.length > 0 && (
                            <div className="overflow-x-auto">
                                <table className="w-full text-xs border-collapse">
                                    <thead>
                                        <tr className="bg-yellow-300 text-slate-950 font-bold border-b border-slate-400">
                                            <th className="py-2 px-3 text-left border-r border-slate-400">Site</th>
                                            <th className="py-2 px-3 text-right border-r border-slate-400">Beverage (Pi)</th>
                                            <th className="py-2 px-3 text-right border-r border-slate-400">Variance</th>
                                            <th className="py-2 px-3 text-right border-r border-slate-400">Beverage Bud</th>
                                            <th className="py-2 px-3 text-center border-r border-slate-400">Remark</th>
                                            <th className="py-2 px-3 text-right border-r border-slate-400">Hk+Tissue (PI)</th>
                                            <th className="py-2 px-3 text-right border-r border-slate-400">Variance</th>
                                            <th className="py-2 px-3 text-right border-r border-slate-400">HK &amp; Tissue Budget</th>
                                            <th className="py-2 px-3 text-center">Remark</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                                        {sheetRows.map((r, idx) => (
                                            <tr key={r.requisition_id || idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                                                <td className="py-2 px-3 font-semibold text-slate-900 dark:text-white border-r border-slate-200 dark:border-slate-700">{r.site_name}</td>
                                                <td className="py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700">{fmt(r.beverage_pi)}</td>
                                                <td className={`py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700 ${r.beverage_variance < 0 ? 'text-rose-600 font-semibold' : ''}`}>{fmt(r.beverage_variance)}</td>
                                                <td className="py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700">{fmt(r.beverage_budget)}</td>
                                                <td className={`py-2 px-3 text-center border-r border-slate-200 dark:border-slate-700 ${r.beverage_remark === 'Overbudget' ? 'text-rose-600 font-bold' : 'text-slate-700 dark:text-slate-300'}`}>{r.beverage_remark}</td>
                                                <td className="py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700">{fmt(r.hk_tissue_pi)}</td>
                                                <td className={`py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700 ${r.hk_tissue_variance < 0 ? 'text-rose-600 font-semibold' : ''}`}>{fmt(r.hk_tissue_variance)}</td>
                                                <td className="py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700">{fmt(r.hk_tissue_budget)}</td>
                                                <td className={`py-2 px-3 text-center ${r.hk_tissue_remark === 'Overbudget' ? 'text-rose-600 font-bold' : 'text-slate-700 dark:text-slate-300'}`}>{r.hk_tissue_remark}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                    <tfoot>
                                        <tr className="bg-slate-100 dark:bg-slate-800 font-bold border-t-2 border-slate-400">
                                            <td className="py-2 px-3 border-r border-slate-300 dark:border-slate-700">Total</td>
                                            <td className="py-2 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.beverage_pi)}</td>
                                            <td className="py-2 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.beverage_variance)}</td>
                                            <td className="py-2 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.beverage_budget)}</td>
                                            <td className="py-2 px-3 border-r border-slate-300 dark:border-slate-700" />
                                            <td className="py-2 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.hk_tissue_pi)}</td>
                                            <td className="py-2 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.hk_tissue_variance)}</td>
                                            <td className="py-2 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.hk_tissue_budget)}</td>
                                            <td className="py-2 px-3" />
                                        </tr>
                                    </tfoot>
                                </table>
                            </div>
                        )}

                        {/* Comment & Batch Approve/Reject Bar */}
                        <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/60 border-t border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                            <input
                                type="text"
                                placeholder="Add approver comment / remarks (required if rejecting)..."
                                value={commentsByBatch[batch.key] || ''}
                                onChange={e => setCommentsByBatch(prev => ({ ...prev, [batch.key]: e.target.value }))}
                                className="flex-1 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100"
                            />
                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleBatchAction(batch, 'reject')}
                                    className="h-9 px-4 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                                >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>Reject All</span>
                                </button>
                                <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleBatchAction(batch, 'approve')}
                                    className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                                >
                                    {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                                    <span>Approve All</span>
                                </button>
                            </div>
                        </div>

                        {/* Expandable Per-Property List (hidden on first glance) */}
                        {isExpanded && (
                            <div className="border-t border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800">
                                {batch.items.map(req => {
                                    const est = siteEstimatedAmount(req);
                                    return (
                                        <div key={req.id} className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 text-xs">
                                            <div className="flex items-center gap-2.5 min-w-0">
                                                <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
                                                <div className="min-w-0">
                                                    <span className="font-bold text-slate-900 dark:text-white">{req.property?.name || 'Property'}</span>
                                                    {req.floor_tag && req.floor_tag !== 'All Floors' && (
                                                        <span className="ml-2 text-[11px] font-semibold text-emerald-600">({req.floor_tag})</span>
                                                    )}
                                                </div>
                                            </div>
                                            <div className="flex items-center gap-3 shrink-0">
                                                <span className="font-bold text-slate-800 dark:text-slate-200">
                                                    ₹{Math.round(est).toLocaleString('en-IN')}
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => onOpenRequisition(req)}
                                                    className="h-7 px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold inline-flex items-center gap-1 cursor-pointer"
                                                >
                                                    <Eye className="w-3 h-3" />
                                                    <span>Inspect</span>
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}
