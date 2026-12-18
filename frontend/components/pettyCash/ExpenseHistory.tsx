'use client';
import { SkeletonList } from '@/frontend/components/ui/Skeleton';
import { useEffect, useState, useMemo } from 'react';
import { ChevronLeft, ChevronRight, ReceiptText, Building2, Users, Download, FileSpreadsheet, Pencil, Search, X } from 'lucide-react';
import { Button } from '@/frontend/components/ui/button';
import ExpenseTable from './ExpenseTable';
import { clearPettyCashCache, pcCached, pcFetch, pcJson, pcLoad, type Expense } from './workflowTypes';
type ExpensesPage = { expenses: Expense[]; total_pages: number };
const expensesUrl = (org: string, page: number, mode: string) => `/api/petty-cash/expenses?org_id=${org}&page=${page}${mode !== 'all' ? `&spend_mode=${mode}` : ''}`;
import { inr, PC_CATEGORIES } from '@/frontend/lib/pettyCash/roles';
import { exportExpensesToCsv, exportExpensesToExcel } from '@/frontend/lib/pettyCash/exportExpenses';

export default function ExpenseHistory({ org, onOpen }: { org: string; onOpen: (id: string) => void }) {
    // A visit already loaded this tab: show the kept rows at once (cleared after any petty cash change or Refresh).
    const [initial] = useState(() => pcCached<ExpensesPage>(expensesUrl(org, 1, 'all')));
    const [rows, setRows] = useState<Expense[]>(initial?.expenses ?? []);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(!initial);
    const [page, setPage] = useState(1);
    const [pages, setPages] = useState(Math.max(1, initial?.total_pages ?? 1));
    const [retry, setRetry] = useState(0);
    const [modeFilter, setModeFilter] = useState<'all' | 'Operation' | 'Client'>('all');
    const [searchQuery, setSearchQuery] = useState('');
    const filteredRows = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        if (!q) return rows;
        return rows.filter(e =>
            `${e.description || ''} ${e.vendor || ''} ${e.category || ''} ${e.request?.request_no || ''} ${e.property?.name || ''} ${e.payment_mode || ''} ${e.payment_ref || ''}`.toLowerCase().includes(q)
        );
    }, [rows, searchQuery]);
    const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
    const [editCategory, setEditCategory] = useState('');
    const [editCustomCategory, setEditCustomCategory] = useState('');
    const [editDescription, setEditDescription] = useState('');
    const [editSaving, setEditSaving] = useState(false);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        let active = true;
        setError('');
        const url = expensesUrl(org, page, modeFilter);
        const cached = pcCached<ExpensesPage>(url);
        if (cached) {
            setRows(cached.expenses);
            setPages(Math.max(1, cached.total_pages));
            setLoading(false);
            return;
        }
        setLoading(true);
        pcLoad<ExpensesPage>(url)
            .then(data => {
                if (active) {
                    setRows(data.expenses);
                    setPages(Math.max(1, data.total_pages));
                }
            })
            .catch(reason => {
                if (active) setError(reason instanceof Error ? reason.message : 'Could not load expenses');
            })
            .finally(() => {
                if (active) setLoading(false);
            });
        return () => { active = false; };
    }, [org, page, modeFilter, retry]);

    const stats = useMemo(() => {
        let total = 0;
        let operation = 0;
        let client = 0;
        for (const row of rows) {
            const amt = Number(row.amount || 0);
            total += amt;
            if (row.spend_mode === 'Client') client += amt;
            else operation += amt;
        }
        return { total, operation, client };
    }, [rows]);

    return (
        <div className="space-y-4">
            {/* KPI Cards for Spends by Mode */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="pc-panel pc-tile">
                    <p className="pc-tile-l">Operation Spends</p>
                    <p className="pc-tile-v">{inr(stats.operation)}</p>
                    <p className="pc-tile-s">Maintenance, travel & assets</p>
                </div>
                <div className="pc-panel pc-tile">
                    <p className="pc-tile-l">Client Spends</p>
                    <p className="pc-tile-v">{inr(stats.client)}</p>
                    <p className="pc-tile-s">Client hospitality & meetings</p>
                </div>
                <div className="pc-panel pc-tile pc-tile-hero">
                    <p className="pc-tile-l">Total Spent</p>
                    <p className="pc-tile-v">{inr(stats.total)}</p>
                    <p className="pc-tile-s">Across visible records</p>
                </div>
            </div>

            <div className="pc-panel rounded-3xl bg-white dark:bg-[#161b22] border border-slate-100 dark:border-[#30363d] shadow-sm overflow-hidden">
                <div className="pc-list-head">
                    <div>
                        <h2 className="!text-[17px] text-slate-900 dark:text-white">My Expenses</h2>
                        <p className="text-xs text-text-secondary mt-0.5">Dated spending for each request, classified by spend mode.</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        <div className="relative min-w-[200px] sm:w-64">
                            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                            <input
                                type="search"
                                value={searchQuery}
                                onChange={e => setSearchQuery(e.target.value)}
                                placeholder="Search vendor, item, property, PC-#..."
                                aria-label="Search expenses"
                                className="pc-input !pl-8 !pr-7 !py-1.5 text-xs"
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    aria-label="Clear expense search"
                                    onClick={() => setSearchQuery('')}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                                >
                                    <X size={13} />
                                </button>
                            )}
                        </div>
                        {/* Spend Mode Filter Pills */}
                        <div className="pc-tabs">
                            <button
                                type="button"
                                onClick={() => { setModeFilter('all'); setPage(1); }}
                                aria-pressed={modeFilter === 'all'}
                                className="pc-tab !py-1 !px-3 !text-[13px]"
                            >
                                All Modes
                            </button>
                            <button
                                type="button"
                                onClick={() => { setModeFilter('Operation'); setPage(1); }}
                                aria-pressed={modeFilter === 'Operation'}
                                className="pc-tab !py-1 !px-3 !text-[13px]"
                            >
                                <Building2 size={12} /> Operation
                            </button>
                            <button
                                type="button"
                                onClick={() => { setModeFilter('Client'); setPage(1); }}
                                aria-pressed={modeFilter === 'Client'}
                                className="pc-tab !py-1 !px-3 !text-[13px]"
                            >
                                <Users size={12} /> Client
                            </button>
                        </div>

                        {/* Export Buttons */}
                        {rows.length > 0 && (
                            <div className="flex items-center gap-1.5">
                                <Button
                                    variant="solid"
                                    size="sm"
                                    onClick={() => exportExpensesToCsv(rows)}
                                    title="Export clean UTF-8 CSV with BOM"
                                    className="gap-1.5 rounded-xl border border-slate-200 dark:border-[#30363d] text-xs font-bold"
                                >
                                    <Download size={13} /> Export CSV
                                </Button>
                                <Button
                                    variant="solid"
                                    size="sm"
                                    onClick={() => exportExpensesToExcel(rows)}
                                    title="Export formatted Excel (.xls) with bold headers"
                                    className="gap-1.5 rounded-xl border border-slate-200 dark:border-[#30363d] text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:text-emerald-700"
                                >
                                    <FileSpreadsheet size={13} /> Export Excel (.xls)
                                </Button>
                            </div>
                        )}
                    </div>
                </div>

                {error ? (
                    <div role="alert" className="pc-alert m-4 flex flex-wrap justify-between items-center">
                        <span>{error}</span>
                        <Button variant="solid" size="sm" onClick={() => setRetry(value => value + 1)}>Retry</Button>
                    </div>
                ) : loading ? (
                    <SkeletonList rows={6} columns={7} label="Loading expenses…" />
                ) : !filteredRows.length ? (
                    <div className="pc-empty p-12 text-center">
                        <ReceiptText size={28} className="mx-auto text-slate-400 mb-2" />
                        <h3 className="font-bold text-slate-800 dark:text-slate-200">No expenses found</h3>
                        <p className="text-xs text-text-secondary mt-1">
                            {searchQuery ? 'Try clearing or changing your search query.' : modeFilter !== 'all' ? `No ${modeFilter.toLowerCase()} expenses match your filter.` : 'Open a paid request to record a spend.'}
                        </p>
                    </div>
                ) : (
                    <ExpenseTable
                        expenses={filteredRows}
                        org={org}
                        onOpen={onOpen}
                        busy={busy}
                        onEdit={entry => {
                            setEditingExpense(entry);
                            setEditCategory(entry.category);
                            setEditCustomCategory(!PC_CATEGORIES.includes(entry.category) ? entry.category : '');
                            setEditDescription(entry.description);
                        }}
                        onWithdraw={async entry => {
                            const isPending = entry.review_status === 'pending';
                            const confirmText = isPending
                                ? `Revert this ₹${entry.amount} expense ("${entry.description}")?\n\nThis will remove the transaction and restore ₹${entry.amount} back to your available petty cash float.\n\nReason for reverting:`
                                : `Withdraw the ₹${entry.amount} rejected expense ("${entry.description}")?\n\nReason:`;
                            const remark = window.prompt(confirmText, isPending ? 'Uploaded wrong transaction by mistake' : '');
                            if (!remark?.trim()) return;
                            setBusy(true);
                            setError('');
                            try {
                                await pcFetch(`/api/petty-cash/expenses/${entry.id}`, pcJson({
                                    organization_id: org,
                                    action: 'withdraw',
                                    remark: remark.trim()
                                }, 'PATCH'));
                                clearPettyCashCache();
                                setRetry(v => v + 1);
                            } catch (reason) {
                                setError(reason instanceof Error ? reason.message : 'Withdraw failed');
                            } finally {
                                setBusy(false);
                            }
                        }}
                    />
                )}
            </div>

            <div className="flex items-center justify-end gap-2">
                <Button variant="solid" size="sm" className="gap-1" disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)}>
                    <ChevronLeft size={14} />Previous
                </Button>
                <p className="text-xs text-text-secondary px-2">Page {page} of {pages}</p>
                <Button variant="solid" size="sm" className="gap-1" disabled={loading || page >= pages} onClick={() => setPage(value => value + 1)}>
                    Next<ChevronRight size={14} />
                </Button>
            </div>

            {/* Edit Description & Category Modal */}
            {editingExpense && (
                <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
                    <div className="bg-white dark:bg-[#161b22] border border-slate-200 dark:border-[#30363d] rounded-2xl max-w-lg w-full p-5 shadow-2xl space-y-4">
                        <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
                            <div className="flex items-center gap-2 text-slate-900 dark:text-white font-bold">
                                <Pencil size={18} className="text-primary" />
                                <span>Edit Expense Details</span>
                            </div>
                            <button
                                type="button"
                                disabled={editSaving}
                                onClick={() => setEditingExpense(null)}
                                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 rounded-lg"
                            >
                                <X size={18} />
                            </button>
                        </div>

                        <div className="space-y-3">
                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                                    Expense Category
                                </label>
                                <select
                                    value={editCategory}
                                    onChange={e => setEditCategory(e.target.value)}
                                    className="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary/20"
                                >
                                    {PC_CATEGORIES.map(cat => (
                                        <option key={cat} value={cat}>{cat}</option>
                                    ))}
                                    {!PC_CATEGORIES.includes(editCategory) && editCategory !== 'Other' && (
                                        <option value={editCategory}>{editCategory}</option>
                                    )}
                                    <option value="Other">Other (Custom)</option>
                                </select>
                                {editCategory === 'Other' && (
                                    <input
                                        type="text"
                                        placeholder="Enter custom category"
                                        value={editCustomCategory}
                                        onChange={e => setEditCustomCategory(e.target.value)}
                                        className="mt-2 w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary/20"
                                    />
                                )}
                            </div>

                            <div>
                                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1.5">
                                    Description / Purpose
                                </label>
                                <textarea
                                    rows={3}
                                    value={editDescription}
                                    onChange={e => setEditDescription(e.target.value)}
                                    placeholder="Explain the expense purpose..."
                                    className="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary/20"
                                />
                            </div>
                        </div>

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={editSaving}
                                onClick={() => setEditingExpense(null)}
                            >
                                Cancel
                            </Button>
                            <Button
                                variant="solid"
                                size="sm"
                                disabled={editSaving || !editDescription.trim()}
                                onClick={async () => {
                                    const finalCat = editCategory === 'Other' && editCustomCategory.trim() ? editCustomCategory.trim() : editCategory;
                                    if (!finalCat || !editDescription.trim()) return;
                                    setEditSaving(true);
                                    setError('');
                                    try {
                                        await pcFetch(`/api/petty-cash/expenses/${editingExpense.id}`, pcJson({
                                            organization_id: org,
                                            action: 'update',
                                            category: finalCat,
                                            description: editDescription.trim()
                                        }, 'PATCH'));
                                        setEditingExpense(null);
                                        clearPettyCashCache();
                                        setRetry(v => v + 1);
                                    } catch (err) {
                                        setError(err instanceof Error ? err.message : 'Failed to update expense');
                                    } finally {
                                        setEditSaving(false);
                                    }
                                }}
                            >
                                {editSaving ? 'Saving...' : 'Save Changes'}
                            </Button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
