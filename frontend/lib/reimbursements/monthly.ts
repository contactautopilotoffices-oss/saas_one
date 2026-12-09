import { z } from 'zod';

export const categories = {
    travel: 'Travel',
    food: 'Food & Refreshments',
    supplies: 'Supplies',
    utilities: 'Utilities',
    other: 'Other',
};

export const MAX_BILL_BYTES = 4 * 1024 * 1024;

const amountPattern = /^\d{1,10}(\.\d{1,2})?$/;

export function amountInPaise(amount: string) {
    const value = amount.trim();
    if (!amountPattern.test(value)) return 0;
    const [whole, fraction = ''] = value.split('.');
    return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

export const monthSchema = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/, 'Choose a valid claim month');
const expenseSchema = z.object({
    expense_date: z.iso.date(),
    title: z.string().trim().min(1, 'Enter a description').max(200),
    category: z.enum(['travel', 'food', 'supplies', 'utilities', 'other']),
    amount: z.string().trim().regex(amountPattern, 'Enter an amount with up to two decimal places')
        .refine(amount => amountInPaise(amount) > 0, 'Amount must be greater than zero'),
    property_id: z.string().uuid().nullable(),
    description: z.string().trim().max(2000),
    bill_upload_id: z.string().uuid().nullish(),
    receipt_url: z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(2048)]).optional(),
});

const revision = z.number().int().positive().max(2_147_483_646);
export const sheetSchema = z.object({
    action: z.enum(['save', 'submit']),
    month: monthSchema,
    revision: revision.nullable(),
    expenses: z.array(expenseSchema).max(500),
    manager_id: z.string().uuid().nullish(),
}).superRefine(({ action, month, expenses }, ctx) => {
    if (action === 'submit' && expenses.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['expenses'], message: 'Add at least one expense before submitting' });
    }
    for (const [index, row] of expenses.entries()) {
        if (!row.expense_date.startsWith(`${month}-`)) {
            ctx.addIssue({ code: 'custom', path: ['expenses', index, 'expense_date'], message: 'Expense dates must be in the selected month' });
        }
    }
});

export const decisionSchema = z.object({
    id: z.string().uuid(),
    action: z.enum(['approve', 'reject', 'mark_paid']),
    revision,
    rejection_reason: z.string().trim().max(1000).optional(),
});

export type Expense = z.infer<typeof expenseSchema> & { bill_file_name?: string };
export type PropertyOption = { id: string; name: string; code?: string | null };
export type ManagerOption = { id: string; full_name: string; is_default?: boolean };
export type Claim = {
    id: string;
    month: string;
    requester_id: string;
    manager_id: string | null;
    revision: number;
    status: 'draft' | 'submitted' | 'approved' | 'rejected' | 'paid';
    expenses: Expense[];
    rejection_reason: string | null;
    requester?: { full_name: string | null } | null;
    manager?: { full_name: string | null } | null;
};
