'use client';
import { Search, X } from 'lucide-react';
import { inr } from '@/frontend/lib/pettyCash/roles';
import { NO_EXPENSE_FILTERS, expenseFilterOptions, type ExpenseFilterState } from '@/frontend/lib/pettyCash/expenseFilters';
import type { Expense } from './workflowTypes';

/** Search and dropdowns above a request's expenses. `expenses` is the full list, `shown` what is left after every filter. */
export default function ExpenseFilters({ expenses, shown, value, narrowed, onChange, onClear }: {
    expenses: Expense[]; shown: Expense[]; value: ExpenseFilterState;
    /** True when any filter is on, including the Op / Client switch next to this bar. */
    narrowed: boolean;
    onChange: (next: ExpenseFilterState) => void; onClear: () => void;
}) {
    const options = expenseFilterOptions(expenses);
    const set = (patch: Partial<ExpenseFilterState>) => onChange({ ...NO_EXPENSE_FILTERS, ...value, ...patch });
    const total = shown.reduce((sum, expense) => sum + Math.round(Number(expense.amount || 0) * 100), 0) / 100;
    const select = (label: string, all: string, current: string, list: { value: string; label: string; count: number }[], pick: (next: string) => void) => (
        <select aria-label={label} className="pc-input !py-1.5 text-xs capitalize" value={current} onChange={event => pick(event.target.value)}>
            <option value="">{all}</option>
            {/* Keeps a chosen value visible if its last expense was just changed, so the filter never looks off while on. */}
            {current && !list.some(option => option.value === current) && <option value={current}>{current.replaceAll('_', ' ')} (0)</option>}
            {list.map(option => <option key={option.value} value={option.value}>{option.label} ({option.count})</option>)}
        </select>
    );
    return (
        <div className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                <div className="relative">
                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                    <input
                        type="search"
                        value={value.search}
                        onChange={event => set({ search: event.target.value })}
                        placeholder="Search name, purpose, amount, UTR"
                        aria-label="Search expenses"
                        className="pc-input !pl-8 !py-1.5 text-xs"
                    />
                </div>
                {select('Filter by payee', 'All payees', value.payee, options.payees, payee => set({ payee }))}
                {select('Filter by category', 'All categories', value.category, options.categories, category => set({ category }))}
                <select aria-label="Filter by bill" className="pc-input !py-1.5 text-xs" value={value.bill} onChange={event => set({ bill: event.target.value as ExpenseFilterState['bill'] })}>
                    <option value="">All bills</option>
                    <option value="attached">Bill attached</option>
                    <option value="pending">Bill pending</option>
                    <option value="none">No bill</option>
                </select>
                {select('Filter by review', 'All reviews', value.status, options.statuses, status => set({ status }))}
            </div>
            {narrowed && (
                <p role="status" className="text-xs text-slate-600 dark:text-slate-300">
                    Showing <strong>{shown.length}</strong> of {expenses.length} expenses · <strong className="tabular-nums">{inr(total)}</strong>
                    <button type="button" onClick={onClear} className="ml-2 inline-flex items-center gap-1 font-bold text-primary hover:underline">
                        <X size={11} /> Clear filters
                    </button>
                </p>
            )}
        </div>
    );
}
