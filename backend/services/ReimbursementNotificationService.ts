import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { EmailService } from '@/backend/services/EmailService';
import { EmailRecipientResolver } from '@/backend/services/EmailRecipientResolver';
import { claimRef, renderReimbEmail, type ReimbVariables } from '@/frontend/lib/notifications/reimbursementTemplates';

/**
 * Email and push for monthly reimbursement claims, driven by Settings -> Notifications -> Reimbursements.
 * Events come from trg_reimbursement_claim_outbox via the outbox sweeper; WhatsApp for the same events is
 * sent by WhatsAppEventProcessor. Recipients: the rule's roles and users, plus the employee (requester)
 * and the chosen manager (approver) when the rule ticks them.
 */

export type ReimbursementPayload = {
    claim_id: string; organization_id: string; month: string; status: string;
    property_id?: string | null;
    requester_id: string; requester_name?: string; manager_id?: string | null; manager_name?: string;
    expense_count?: number; total_amount?: string; rejection_reason?: string | null; occurred_at?: string;
    /** Everyone on the step the claim is waiting on (configurable approval flows). */
    approver_ids?: string[] | null; step_name?: string | null; step_number?: number | null;
};

/** Approvers to notify: every person on the waiting step, else the single manager on older events. */
export const approverIdsOf = (p: ReimbursementPayload): string[] =>
    [...new Set((Array.isArray(p.approver_ids) && p.approver_ids.length ? p.approver_ids : [p.manager_id]).filter((id): id is string => typeof id === 'string' && id.length > 0))];

type Rule = {
    enabled?: boolean; channels?: { email?: boolean; push?: boolean; whatsapp?: boolean };
    roles?: string[]; user_ids?: string[]; notify_requester?: boolean; notify_approver?: boolean;
    property_overrides?: Record<string, Rule>;
};

export const REIMBURSEMENT_FEATURES: Record<string, string> = {
    REIMBURSEMENT_CLAIM_SUBMITTED: 'reimbursement_claim_submitted',
    REIMBURSEMENT_CLAIM_APPROVED: 'reimbursement_claim_approved',
    REIMBURSEMENT_CLAIM_REJECTED: 'reimbursement_claim_rejected',
    REIMBURSEMENT_CLAIM_PAID: 'reimbursement_claim_paid',
    REIMBURSEMENT_CLAIM_EVIDENCE_REQUESTED: 'reimbursement_claim_evidence_requested',
    REIMBURSEMENT_CLAIM_EVIDENCE_PROVIDED: 'reimbursement_claim_evidence_provided',
};

/** Same defaults as the settings screen shows before an admin saves the matrix. */
const DEFAULT_RULES: Record<string, Rule> = {
    reimbursement_claim_submitted: { channels: { email: true, push: true, whatsapp: true }, notify_approver: true, notify_requester: false },
    reimbursement_claim_approved: { channels: { email: true, push: true, whatsapp: true }, notify_approver: false, notify_requester: true },
    reimbursement_claim_rejected: { channels: { email: true, push: true, whatsapp: true }, notify_approver: false, notify_requester: true },
    reimbursement_claim_paid: { channels: { email: true, push: true, whatsapp: true }, notify_approver: false, notify_requester: true },
    reimbursement_claim_evidence_requested: { channels: { email: true, push: true, whatsapp: false }, notify_approver: false, notify_requester: true },
    reimbursement_claim_evidence_provided: { channels: { email: true, push: true, whatsapp: false }, notify_approver: true, notify_requester: false },
};

const inr = (amount?: string) => `₹${Number(amount || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export function reimbursementMonthLabel(month: string) {
    return /^\d{4}-\d{2}/.test(month)
        ? new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month.slice(0, 7)}-01T00:00:00Z`))
        : month;
}

export function reimbursementText(feature: string, p: ReimbursementPayload) {
    const month = reimbursementMonthLabel(p.month);
    const total = inr(p.total_amount);
    const count = `${p.expense_count ?? 0} ${p.expense_count === 1 ? 'expense' : 'expenses'}`;
    const employee = p.requester_name || 'An employee';
    const manager = p.manager_name || 'the manager';
    const step = p.step_name && (p.step_number ?? 1) > 1 ? ` It is now at step ${p.step_number}: ${p.step_name}.` : '';
    switch (feature) {
        case 'reimbursement_claim_submitted':
            return { title: 'Reimbursement claim to review', message: `${employee} submitted a ${month} claim of ${total} (${count}) for approval${p.step_name ? ` (${p.step_name})` : ` by ${manager}`}.${step}` };
        case 'reimbursement_claim_approved':
            return { title: 'Reimbursement claim approved', message: `${manager} approved ${employee}'s ${month} claim of ${total}. It is ready for payment.` };
        case 'reimbursement_claim_rejected':
            return { title: 'Reimbursement claim rejected', message: `${manager} rejected ${employee}'s ${month} claim of ${total}. Reason: ${p.rejection_reason || 'not given'}.` };
        case 'reimbursement_claim_evidence_requested':
            return { title: 'Supporting documents requested', message: `Open claim ${reimbursementRef(p)} to see what your approver needs for ${count}.` };
        case 'reimbursement_claim_evidence_provided':
            return { title: 'Supporting documents uploaded', message: `${employee} uploaded documents for ${count} in claim ${reimbursementRef(p)}.` };
        default:
            return { title: 'Reimbursement claim paid', message: `${employee}'s ${month} claim of ${total} has been marked paid.` };
    }
}

/**
 * Opens this exact claim. A signed-out user is sent to /login?redirect=… by proxy.ts and returned here
 * after signing in; the page shows the employee their own claim, or switches a manager / Accounts user
 * to Team Claims with this claim expanded.
 */
export function reimbursementDeepLink(p: ReimbursementPayload) {
    return `/${p.organization_id}/reimbursements?${new URLSearchParams({ claim_month: p.month.slice(0, 7), claim_id: p.claim_id })}`;
}

/** Short human reference, e.g. RC-202612-3F9A1C. */
export const reimbursementRef = (p: Pick<ReimbursementPayload, 'month' | 'claim_id'>) => claimRef(p.month, p.claim_id || '');

export const appBaseUrl = () => (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://app.autopilotoffices.com').replace(/\/$/, '');

/** Values for the {{variables}} in the reimbursement WhatsApp and email templates. */
export function reimbursementVariables(feature: string, p: ReimbursementPayload, recipientName?: string | null): ReimbVariables {
    const occurred = p.occurred_at ? new Date(p.occurred_at) : new Date();
    return {
        user_name: recipientName || 'there',
        employee_name: p.requester_name || 'Employee',
        manager_name: p.manager_name || 'Manager',
        claim_ref: reimbursementRef(p),
        month: reimbursementMonthLabel(p.month),
        expense_count: String(p.expense_count ?? 0),
        item: `All ${p.expense_count ?? 0} ${p.expense_count === 1 ? 'expense' : 'expenses'} for ${reimbursementMonthLabel(p.month)}`,
        total_amount: inr(p.total_amount),
        status: p.status ? p.status[0].toUpperCase() + p.status.slice(1) : '',
        remarks: feature === 'reimbursement_claim_rejected' ? (p.rejection_reason || 'Not given') : 'No remarks',
        paid_date: occurred.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }),
        utr: 'Not recorded',
        link: `${appBaseUrl()}${reimbursementDeepLink(p)}`,
        claim_path: reimbursementDeepLink(p).slice(1),
    };
}

async function loadRule(organizationId: string, feature: string, propertyId?: string | null): Promise<Rule> {
    const { data, error } = await supabaseAdmin.from('organization_settings')
        .select('notification_matrix').eq('organization_id', organizationId).maybeSingle();
    if (error) throw error;
    const rule = (data?.notification_matrix as Record<string, Record<string, Rule>> | null)?.reimbursements?.[feature] ?? DEFAULT_RULES[feature];
    const override = propertyId ? rule.property_overrides?.[propertyId] : undefined;
    return override ? { ...rule, ...override, channels: { ...rule.channels, ...override.channels } } : rule;
}

export const ReimbursementNotificationService = {
    async dispatch(event: { id?: string; event_type: string; payload: ReimbursementPayload }) {
        const feature = REIMBURSEMENT_FEATURES[event.event_type];
        const p = event.payload;
        if (!feature || !p?.organization_id || !p.requester_id) return;
        const text = reimbursementText(feature, p);
        const deepLink = reimbursementDeepLink(p);

        // Push + in-app
        const rule = await loadRule(p.organization_id, feature, p.property_id);
        if (rule && rule.enabled !== false && rule.channels?.push === true) {
            const { NotificationService } = await import('@/backend/services/NotificationService');
            const ids = new Set(await NotificationService.resolveMatrixRecipientIds({
                organizationId: p.organization_id, propertyId: p.property_id, roles: rule.roles, userIds: rule.user_ids,
            }));
            if (rule.notify_requester) ids.add(p.requester_id);
            if (rule.notify_approver) approverIdsOf(p).forEach(id => ids.add(id));
            for (const userId of ids) {
                await NotificationService.send({
                    userId, organizationId: p.organization_id, propertyId: p.property_id ?? undefined, type: event.event_type,
                    title: text.title, message: text.message, deepLink,
                    priority: feature === 'reimbursement_claim_submitted' ? 'HIGH' : 'NORMAL',
                });
            }
        }

        // Email (EmailRecipientResolver applies the same rule's email channel, roles, users and ticks)
        const { data: people } = await supabaseAdmin.from('users').select('id, email')
            .in('id', [p.requester_id, ...approverIdsOf(p)]);
        const emailOf = (id?: string | null) => people?.find(person => person.id === id)?.email || null;
        const approverEmails = approverIdsOf(p).map(emailOf).filter((email): email is string => Boolean(email));
        const emails = await EmailRecipientResolver.resolveRecipients({
            organizationId: p.organization_id,
            propertyId: p.property_id ?? undefined,
            featureKey: feature,
            contextualRecipients: { requesterEmail: emailOf(p.requester_id), approverEmail: approverEmails[0] ?? null, approverEmails },
        });
        if (!emails.enabled || !emails.emails.length) return;
        const [{ data: settings }, { data: named }] = await Promise.all([
            supabaseAdmin.from('organization_settings').select('email_templates').eq('organization_id', p.organization_id).maybeSingle(),
            supabaseAdmin.from('users').select('email, full_name').in('email', emails.emails),
        ]);
        const custom = (settings?.email_templates as Record<string, { subject?: string; html?: string }> | null)?.[feature] ?? null;
        for (const email of emails.emails) {
            const name = named?.find(user => user.email?.toLowerCase() === email.toLowerCase())?.full_name;
            const { subject, html } = renderReimbEmail(feature, reimbursementVariables(feature, p, name), custom);
            await EmailService.sendEmail({ to: email, subject, html, dedupeId: event.id });
        }
    },
};
