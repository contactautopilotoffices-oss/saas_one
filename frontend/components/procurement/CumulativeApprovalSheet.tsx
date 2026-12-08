'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Download, Send, Loader2, RefreshCw, FileSpreadsheet, X, Plus, Trash2, CheckCircle2, Clock } from 'lucide-react';
import type { CumulativeSummaryRow, CumulativeSummaryTotals } from '@/backend/lib/procurement/cumulativeSummary';

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

interface ReqSummaryItem {
    id: string;
    status: string;
    requisition_month: number;
    requisition_year: number;
    approver_info?: { name?: string | null } | null;
}

interface CumulativeApprovalSheetProps {
    organizationId: string;
    month?: number;
    year?: number;
    requisitions?: ReqSummaryItem[];
    onSendForApproval?: (editedRows: CumulativeSummaryRow[]) => void;
    onClose?: () => void;
}

const fmt = (n: number) => (n ? n.toLocaleString('en-IN') : '0');

export default function CumulativeApprovalSheet({
    organizationId,
    month: initialMonth,
    year: initialYear,
    requisitions = [],
    onSendForApproval,
    onClose,
}: CumulativeApprovalSheetProps) {
    const now = new Date();
    const [month, setMonth] = useState<number>(initialMonth || now.getMonth() + 1);
    const [year, setYear] = useState<number>(initialYear || now.getFullYear());
    const [rows, setRows] = useState<CumulativeSummaryRow[]>([]);
    const [loading, setLoading] = useState<boolean>(true);
    const [downloading, setDownloading] = useState<boolean>(false);

    const periodStatus = useMemo(() => {
        const list = requisitions.filter(
            (r) => Number(r.requisition_month) === month && Number(r.requisition_year) === year,
        );
        const byReqId = new Map<string, ReqSummaryItem>();
        const approvers = new Set<string>();
        let pending = 0;
        let approved = 0;
        let submitted = 0;
        let rejected = 0;

        for (const r of list) {
            byReqId.set(r.id, r);
            if (r.status === 'pending_approval') {
                pending++;
                if (r.approver_info?.name) approvers.add(r.approver_info.name);
            } else if (r.status === 'approved' || r.status === 'ordered') {
                approved++;
            } else if (r.status === 'submitted') {
                submitted++;
            } else if (r.status === 'rejected') {
                rejected++;
            }
        }
        return {
            total: list.length,
            pending,
            approved,
            submitted,
            rejected,
            approvers: [...approvers],
            byReqId,
            alreadySentAll: list.length > 0 && submitted === 0 && (pending > 0 || approved > 0),
        };
    }, [requisitions, month, year]);

    const fetchSummary = useCallback(async () => {
        if (!organizationId) return;
        setLoading(true);
        try {
            const res = await fetch(
                `/api/procurement/requisitions/cumulative-summary?organization_id=${organizationId}&month=${month}&year=${year}`
            );
            const data = await res.json();
            if (res.ok) {
                setRows(data.rows || []);
            }
        } catch (err) {
            console.error('Failed to load cumulative summary:', err);
        } finally {
            setLoading(false);
        }
    }, [organizationId, month, year]);

    useEffect(() => {
        fetchSummary();
    }, [fetchSummary]);

    const updateRow = (
        idx: number,
        field: 'site_name' | 'beverage_pi' | 'beverage_budget' | 'hk_tissue_pi' | 'hk_tissue_budget',
        rawValue: string
    ) => {
        setRows(prev => {
            const next = [...prev];
            const cur = { ...next[idx] };
            if (field === 'site_name') {
                cur.site_name = rawValue;
            } else {
                cur[field] = Math.max(0, Math.round(Number(rawValue) || 0));
            }
            cur.beverage_variance = cur.beverage_budget - cur.beverage_pi;
            cur.beverage_remark = (cur.beverage_budget > 0 || cur.beverage_pi > 0)
                ? (cur.beverage_variance >= 0 ? 'Underbudget' : 'Overbudget')
                : '';
            cur.hk_tissue_variance = cur.hk_tissue_budget - cur.hk_tissue_pi;
            cur.hk_tissue_remark = (cur.hk_tissue_budget > 0 || cur.hk_tissue_pi > 0)
                ? (cur.hk_tissue_variance >= 0 ? 'Underbudget' : 'Overbudget')
                : '';
            next[idx] = cur;
            return next;
        });
    };

    const addRow = () => {
        setRows(prev => [
            ...prev,
            {
                requisition_id: '',
                property_id: '',
                site_name: '',
                floor_tag: '',
                beverage_pi: 0,
                beverage_budget: 0,
                beverage_variance: 0,
                beverage_remark: '',
                hk_tissue_pi: 0,
                hk_tissue_budget: 0,
                hk_tissue_variance: 0,
                hk_tissue_remark: '',
                status: 'submitted',
            },
        ]);
    };

    const deleteRow = (idx: number) => {
        setRows(prev => prev.filter((_, i) => i !== idx));
    };

    const totals = useMemo<CumulativeSummaryTotals | null>(() => {
        if (rows.length === 0) return null;
        return rows.reduce<CumulativeSummaryTotals>(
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
    }, [rows]);

    const handleDownloadExcel = async () => {
        setDownloading(true);
        try {
            const res = await fetch('/api/procurement/requisitions/cumulative-summary', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ organization_id: organizationId, rows, month, year }),
            });
            if (!res.ok) throw new Error('Download failed');
            const blob = await res.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `Cumulative_Approval_Sheet_${MONTH_NAMES[month - 1]}_${year}.xlsx`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.URL.revokeObjectURL(url);
        } catch (err) {
            console.error(err);
        } finally {
            setDownloading(false);
        }
    };

    return (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/60">
                <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-xl bg-amber-100 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300">
                        <FileSpreadsheet className="w-4 h-4" />
                    </div>
                    <div>
                        <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                            Cumulative Budget vs PI Approval Sheet
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Edit site labels, PI amounts, or budgets inline before downloading or sending for approval.
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <select
                        value={month}
                        onChange={e => setMonth(Number(e.target.value))}
                        className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200"
                    >
                        {MONTH_NAMES.map((name, i) => (
                            <option key={name} value={i + 1}>{name}</option>
                        ))}
                    </select>
                    <select
                        value={year}
                        onChange={e => setYear(Number(e.target.value))}
                        className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-200"
                    >
                        {[2026, 2027, 2028].map(y => (
                            <option key={y} value={y}>{y}</option>
                        ))}
                    </select>

                    <button
                        onClick={fetchSummary}
                        className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        title="Reset / Refresh from DB"
                    >
                        <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                    </button>

                    <button
                        onClick={addRow}
                        className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-bold cursor-pointer"
                        title="Add a new row to this cumulative sheet"
                    >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Add Row</span>
                    </button>

                    <button
                        onClick={handleDownloadExcel}
                        disabled={downloading || rows.length === 0}
                        className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                    >
                        {downloading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                        <span>Download Excel</span>
                    </button>

                    {onSendForApproval && (
                        <button
                            onClick={() => onSendForApproval(rows)}
                            disabled={rows.length === 0}
                            className={`h-8 px-3 inline-flex items-center gap-1.5 rounded-lg text-xs font-bold disabled:opacity-50 cursor-pointer ${
                                periodStatus.alreadySentAll
                                    ? 'border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-800 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200'
                                    : 'bg-sky-600 hover:bg-sky-700 text-white'
                            }`}
                            title={periodStatus.alreadySentAll ? 'All requisitions for this month are already sent — click only if you need to re-send' : 'Send requisitions for approval'}
                        >
                            <Send className="w-3.5 h-3.5" />
                            <span>{periodStatus.alreadySentAll ? 'Resend for Approval' : 'Send for Approval'}</span>
                        </button>
                    )}

                    {onClose && (
                        <button
                            onClick={onClose}
                            className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
                            title="Close"
                        >
                            <X className="w-4 h-4" />
                        </button>
                    )}
                </div>
            </div>

            {/* Clear Approval Status Banner so users don't re-upload or re-send */}
            {periodStatus.total > 0 && (periodStatus.pending > 0 || periodStatus.approved > 0) && (
                <div className={`px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs ${
                    periodStatus.submitted === 0 && periodStatus.pending === 0 && periodStatus.approved > 0
                        ? 'bg-emerald-50/80 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                        : 'bg-amber-50/80 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200'
                }`}>
                    <div className="flex flex-wrap items-center gap-2 font-semibold">
                        {periodStatus.submitted === 0 && periodStatus.pending === 0 && periodStatus.approved > 0 ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                            <Clock className="w-4 h-4 text-amber-600 shrink-0" />
                        )}
                        <span>
                            {periodStatus.alreadySentAll
                                ? `Already Sent for Approval (${MONTH_NAMES[month - 1]} ${year}):`
                                : `Approval Status (${MONTH_NAMES[month - 1]} ${year}):`}
                        </span>
                        {periodStatus.pending > 0 && (
                            <span className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/60 border border-amber-300/70 font-bold">
                                {periodStatus.pending} Pending Approval
                            </span>
                        )}
                        {periodStatus.approved > 0 && (
                            <span className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/60 border border-emerald-300/70 text-emerald-800 dark:text-emerald-300 font-bold">
                                {periodStatus.approved} Approved
                            </span>
                        )}
                        {periodStatus.submitted > 0 && (
                            <span className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-slate-900/60 border border-slate-300/70 text-slate-700 dark:text-slate-300 font-bold">
                                {periodStatus.submitted} Not Sent Yet
                            </span>
                        )}
                        {periodStatus.approvers.length > 0 && (
                            <span className="text-[11px] opacity-85">
                                · Approver: <strong>{periodStatus.approvers.join(', ')}</strong>
                            </span>
                        )}
                    </div>
                    {onClose && (
                        <button
                            type="button"
                            onClick={onClose}
                            className="text-[11px] font-bold underline underline-offset-2 hover:opacity-80 cursor-pointer"
                        >
                            View Site Requisitions
                        </button>
                    )}
                </div>
            )}

            {loading ? (
                <div className="p-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Building cumulative summary...</span>
                </div>
            ) : rows.length === 0 ? (
                <div className="p-10 text-center text-xs text-slate-500 dark:text-slate-400">
                    No monthly requisitions found for {MONTH_NAMES[month - 1]} {year}.
                </div>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                        <thead>
                            <tr className="bg-yellow-300 text-slate-950 font-bold border-b border-slate-400">
                                <th className="py-2.5 px-3 text-left border-r border-slate-400">Site</th>
                                <th className="py-2.5 px-3 text-right border-r border-slate-400">Beverage (Pi)</th>
                                <th className="py-2.5 px-3 text-right border-r border-slate-400">Variance</th>
                                <th className="py-2.5 px-3 text-right border-r border-slate-400">Beverage Bud</th>
                                <th className="py-2.5 px-3 text-center border-r border-slate-400">Remark</th>
                                <th className="py-2.5 px-3 text-right border-r border-slate-400">Hk+Tissue (PI)</th>
                                <th className="py-2.5 px-3 text-right border-r border-slate-400">Variance</th>
                                <th className="py-2.5 px-3 text-right border-r border-slate-400">HK &amp; Tissue Budget</th>
                                <th className="py-2.5 px-3 text-center border-r border-slate-400">Remark</th>
                                <th className="py-2.5 px-2 text-center w-10" aria-label="Delete row" />
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                            {rows.map((r, idx) => (
                                <tr key={`${r.requisition_id || 'custom'}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                                    <td className="py-1.5 px-2 font-semibold text-slate-900 dark:text-white border-r border-slate-200 dark:border-slate-700">
                                        <input
                                            type="text"
                                            value={r.site_name}
                                            onChange={e => updateRow(idx, 'site_name', e.target.value)}
                                            className="w-full min-w-[140px] px-1.5 py-1 rounded bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 focus:bg-white dark:focus:bg-slate-900 border border-transparent focus:border-sky-400 text-xs font-semibold"
                                        />
                                    </td>
                                    <td className="py-1.5 px-2 text-right border-r border-slate-200 dark:border-slate-700">
                                        <input
                                            type="number"
                                            min="0"
                                            value={r.beverage_pi}
                                            onChange={e => updateRow(idx, 'beverage_pi', e.target.value)}
                                            className="w-24 px-1.5 py-1 text-right tabular-nums rounded bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 focus:bg-white dark:focus:bg-slate-900 border border-transparent focus:border-sky-400 text-xs"
                                        />
                                    </td>
                                    <td className={`py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700 ${r.beverage_variance < 0 ? 'text-rose-600 font-semibold' : ''}`}>
                                        {fmt(r.beverage_variance)}
                                    </td>
                                    <td className="py-1.5 px-2 text-right border-r border-slate-200 dark:border-slate-700">
                                        <input
                                            type="number"
                                            min="0"
                                            value={r.beverage_budget}
                                            onChange={e => updateRow(idx, 'beverage_budget', e.target.value)}
                                            className="w-24 px-1.5 py-1 text-right tabular-nums rounded bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 focus:bg-white dark:focus:bg-slate-900 border border-transparent focus:border-sky-400 text-xs"
                                        />
                                    </td>
                                    <td className={`py-2 px-3 text-center border-r border-slate-200 dark:border-slate-700 ${r.beverage_remark === 'Overbudget' ? 'text-rose-600 font-bold' : 'text-slate-700 dark:text-slate-300'}`}>
                                        {r.beverage_remark}
                                    </td>
                                    <td className="py-1.5 px-2 text-right border-r border-slate-200 dark:border-slate-700">
                                        <input
                                            type="number"
                                            min="0"
                                            value={r.hk_tissue_pi}
                                            onChange={e => updateRow(idx, 'hk_tissue_pi', e.target.value)}
                                            className="w-24 px-1.5 py-1 text-right tabular-nums rounded bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 focus:bg-white dark:focus:bg-slate-900 border border-transparent focus:border-sky-400 text-xs"
                                        />
                                    </td>
                                    <td className={`py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700 ${r.hk_tissue_variance < 0 ? 'text-rose-600 font-semibold' : ''}`}>
                                        {fmt(r.hk_tissue_variance)}
                                    </td>
                                    <td className="py-1.5 px-2 text-right border-r border-slate-200 dark:border-slate-700">
                                        <input
                                            type="number"
                                            min="0"
                                            value={r.hk_tissue_budget}
                                            onChange={e => updateRow(idx, 'hk_tissue_budget', e.target.value)}
                                            className="w-24 px-1.5 py-1 text-right tabular-nums rounded bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 focus:bg-white dark:focus:bg-slate-900 border border-transparent focus:border-sky-400 text-xs"
                                        />
                                    </td>
                                    <td className={`py-2 px-3 text-center border-r border-slate-200 dark:border-slate-700 ${r.hk_tissue_remark === 'Overbudget' ? 'text-rose-600 font-bold' : 'text-slate-700 dark:text-slate-300'}`}>
                                        {r.hk_tissue_remark}
                                    </td>
                                    <td className="py-1.5 px-2 text-center">
                                        <button
                                            type="button"
                                            onClick={() => deleteRow(idx)}
                                            className="inline-flex items-center justify-center w-7 h-7 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                                            title="Delete row"
                                            aria-label={`Delete ${r.site_name || 'row'}`}
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                        {totals && (
                            <tfoot>
                                <tr className="bg-slate-100 dark:bg-slate-800 font-bold border-t-2 border-slate-400">
                                    <td className="py-2.5 px-3 border-r border-slate-300 dark:border-slate-700">Total</td>
                                    <td className="py-2.5 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.beverage_pi)}</td>
                                    <td className="py-2.5 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.beverage_variance)}</td>
                                    <td className="py-2.5 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.beverage_budget)}</td>
                                    <td className="py-2.5 px-3 border-r border-slate-300 dark:border-slate-700" />
                                    <td className="py-2.5 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.hk_tissue_pi)}</td>
                                    <td className="py-2.5 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.hk_tissue_variance)}</td>
                                    <td className="py-2.5 px-3 text-right tabular-nums border-r border-slate-300 dark:border-slate-700">{fmt(totals.hk_tissue_budget)}</td>
                                    <td className="py-2.5 px-3 border-r border-slate-300 dark:border-slate-700" />
                                    <td className="py-2.5 px-2" />
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>
            )}
        </div>
    );
}
