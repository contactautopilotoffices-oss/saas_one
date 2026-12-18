import type { Expense } from '@/frontend/components/pettyCash/workflowTypes';

export interface ExpenseFilterState { search: string; payee: string; category: string; bill: '' | 'attached' | 'pending' | 'none'; status: string }
export const NO_EXPENSE_FILTERS: ExpenseFilterState = { search: '', payee: '', category: '', bill: '', status: '' };

const payeeKey = (expense: Expense) => (expense.vendor || '').trim().toLowerCase();

/** The payees, categories and review statuses present on this request, with how many expenses each has. */
export function expenseFilterOptions(expenses: Expense[]) {
    const payees = new Map<string, { value: string; label: string; count: number }>();
    const categories = new Map<string, number>();
    const statuses = new Map<string, number>();
    for (const expense of expenses) {
        const key = payeeKey(expense);
        if (key) {
            const payee = payees.get(key) || { value: key, label: expense.vendor.trim(), count: 0 };
            payee.count++;
            payees.set(key, payee);
        }
        if (expense.category) categories.set(expense.category, (categories.get(expense.category) || 0) + 1);
        statuses.set(expense.review_status, (statuses.get(expense.review_status) || 0) + 1);
    }
    const listed = (counts: Map<string, number>) => [...counts].map(([value, count]) => ({ value, label: value.replaceAll('_', ' '), count })).sort((a, b) => a.label.localeCompare(b.label));
    return { payees: [...payees.values()].sort((a, b) => a.label.localeCompare(b.label)), categories: listed(categories), statuses: listed(statuses) };
}

export function expenseBillState(expense: Expense): 'attached' | 'pending' | 'none' {
    if (expense.bill_pending) return 'pending';
    return expense.documents?.length ? 'attached' : 'none';
}

/** Every search word must appear somewhere in the expense; the dropdowns narrow it further. */
export function filterExpenses<T extends Expense>(expenses: T[], filters: ExpenseFilterState): T[] {
    const words = filters.search.toLowerCase().replaceAll(',', '').split(/\s+/).filter(Boolean);
    return expenses.filter(expense => {
        if (filters.payee && payeeKey(expense) !== filters.payee) return false;
        if (filters.category && expense.category !== filters.category) return false;
        if (filters.bill && expenseBillState(expense) !== filters.bill) return false;
        if (filters.status && expense.review_status !== filters.status) return false;
        if (!words.length) return true;
        const text = `${expense.vendor} ${expense.description} ${expense.category} ${expense.amount} ${expense.payment_mode} ${expense.payment_ref || ''}`.toLowerCase();
        return words.every(word => text.includes(word));
    });
}
