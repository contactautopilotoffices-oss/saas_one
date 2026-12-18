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

const claimAction = z.object({
    id: z.string().uuid(),
    revision,
});
const requestEvidence = z.object({ action: z.literal('request_evidence'), expenses: z.array(z.object({
    expense_index: z.number().int().min(0).max(499), note: z.string().trim().max(1000).default(''),
})).min(1).max(500) });
const provideEvidence = z.object({ action: z.literal('provide_evidence'), uploads: z.array(z.object({
    request_id: z.string().uuid(), bill_upload_id: z.string().uuid(),
})).min(1).max(500) });
export const decisionSchema = z.discriminatedUnion('action', [
    claimAction.extend({ action: z.enum(['approve', 'reject', 'mark_paid']), rejection_reason: z.string().trim().max(1000).optional() }),
    claimAction.extend(requestEvidence.shape),
    claimAction.extend(provideEvidence.shape),
]);

export type EvidenceChange = z.infer<typeof requestEvidence> | z.infer<typeof provideEvidence>;
export type ExpenseEvidenceRequest = {
    id: string; expense_index: number; note: string; requested_by: string; requested_at: string;
    response?: { bill_upload_id: string; bill_file_name: string; uploaded_at: string };
};

export type Expense = z.infer<typeof expenseSchema> & { bill_file_name?: string };
export type PropertyOption = { id: string; name: string; code?: string | null };
export type ManagerOption = { id: string; full_name: string; is_default?: boolean };
export type Person = { id: string; full_name: string };
export type StepType = 'manager' | 'people';

/** One step of an approval flow as an admin configures it. */
export const flowStepSchema = z.object({
    id: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1, 'Give every step a name').max(60),
    type: z.enum(['manager', 'people']),
    user_ids: z.array(z.string().uuid()).max(25),
}).superRefine((step, ctx) => {
    if (step.type === 'people' && step.user_ids.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['user_ids'], message: `Add at least one person to "${step.name}"` });
    }
});
export const flowSchema = z.object({
    property_id: z.string().uuid().nullable(),
    steps: z.array(flowStepSchema).min(1, 'Add at least one approval step').max(10, 'A flow can have up to 10 steps'),
    payer_ids: z.array(z.string().uuid()).max(25),
});
export type FlowStep = z.infer<typeof flowStepSchema>;
export type Flow = z.infer<typeof flowSchema> & { updated_at?: string | null };

/** A step frozen on a claim when it is submitted, with who acted on it. */
export type ClaimStep = {
    name: string;
    type: StepType;
    approver_ids: string[];
    status: 'waiting' | 'pending' | 'approved' | 'rejected';
    acted_by?: string | null;
    acted_at?: string | null;
    remarks?: string | null;
    approvers?: Person[];
    acted_by_name?: string | null;
};

/** Where a new claim will go, shown to the employee before they submit. */
export type RoutePreview = {
    property: { id: string; name: string } | null;
    source: 'property' | 'default' | 'builtin';
    steps: { name: string; type: StepType; people: Person[] }[];
    payers: Person[];
};

export type Claim = {
    id: string;
    month: string;
    requester_id: string;
    manager_id: string | null;
    revision: number;
    status: 'draft' | 'submitted' | 'approved' | 'rejected' | 'paid';
    expenses: Expense[];
    expense_evidence_requests?: ExpenseEvidenceRequest[];
    rejection_reason: string | null;
    property_id?: string | null;
    approval_steps?: ClaimStep[];
    current_step?: number;
    payer_ids?: string[];
    submitted_at?: string | null;
    paid_at?: string | null;
    requester?: { full_name: string | null } | null;
    manager?: { full_name: string | null } | null;
    paid_by_user?: { id?: string; full_name: string | null } | null;
    property?: { name: string | null } | null;
    payers?: Person[];
};
