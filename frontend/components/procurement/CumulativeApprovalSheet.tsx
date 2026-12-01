'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Download, Send, Loader2, RefreshCw, FileSpreadsheet, X } from 'lucide-react';
import type { CumulativeSummaryRow, CumulativeSummaryTotals } from '@/backend/lib/procurement/cumulativeSummary';

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

interface CumulativeApprovalSheetProps {
    organizationId: string;
    month?: number;
    year?: number;
    onSendForApproval?: () => void;
    onClose?: () => void;
}

const fmt = (n: number) => (n ? n.toLocaleString('en-IN') : '0');

export default function CumulativeApprovalSheet({
    organizationId,
    month: initialMonth,
    year: initialYear,
    onSendForApproval,
    onClose,
}: CumulativeApprovalSheetProps) {
    const now = new Date();
    const [month, setMonth] = useState<number>(initialMonth || now.getMonth() + 1);
    const [year, setYear] = useState<number>(initialYear || now.getFullYear());
    const [rows, setRows] = useState<CumulativeSummaryRow[]>([]);
    const [totals, setTotals] = useState<CumulativeSummaryTotals | null>(null);
    const [loading, setLoading] = useState<boolean>(true);
    const [downloading, setDownloading] = useState<boolean>(false);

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
                setTotals(data.totals || null);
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

    const handleDownloadExcel = async () => {
        setDownloading(true);
        try {
            const res = await fetch(
                `/api/procurement/requisitions/cumulative-summary?organization_id=${organizationId}&month=${month}&year=${year}&format=xlsx`
            );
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
                            Site-wise Beverage &amp; HK+Tissue comparison against monthly budgets for approver review.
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
                        title="Refresh"
                    >
                        <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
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
                            onClick={onSendForApproval}
                            disabled={rows.length === 0}
                            className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                        >
                            <Send className="w-3.5 h-3.5" />
                            <span>Send for Approval</span>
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
                                <th className="py-2.5 px-3 text-center">Remark</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                            {rows.map((r, idx) => (
                                <tr key={r.requisition_id || idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                                    <td className="py-2 px-3 font-semibold text-slate-900 dark:text-white border-r border-slate-200 dark:border-slate-700">
                                        {r.site_name}
                                    </td>
                                    <td className="py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700">{fmt(r.beverage_pi)}</td>
                                    <td className={`py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700 ${r.beverage_variance < 0 ? 'text-rose-600 font-semibold' : ''}`}>
                                        {fmt(r.beverage_variance)}
                                    </td>
                                    <td className="py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700">{fmt(r.beverage_budget)}</td>
                                    <td className={`py-2 px-3 text-center border-r border-slate-200 dark:border-slate-700 ${r.beverage_remark === 'Overbudget' ? 'text-rose-600 font-bold' : 'text-slate-700 dark:text-slate-300'}`}>
                                        {r.beverage_remark}
                                    </td>
                                    <td className="py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700">{fmt(r.hk_tissue_pi)}</td>
                                    <td className={`py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700 ${r.hk_tissue_variance < 0 ? 'text-rose-600 font-semibold' : ''}`}>
                                        {fmt(r.hk_tissue_variance)}
                                    </td>
                                    <td className="py-2 px-3 text-right tabular-nums border-r border-slate-200 dark:border-slate-700">{fmt(r.hk_tissue_budget)}</td>
                                    <td className={`py-2 px-3 text-center ${r.hk_tissue_remark === 'Overbudget' ? 'text-rose-600 font-bold' : 'text-slate-700 dark:text-slate-300'}`}>
                                        {r.hk_tissue_remark}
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
                                    <td className="py-2.5 px-3" />
                                </tr>
                            </tfoot>
                        )}
                    </table>
                </div>
            )}
        </div>
    );
}
