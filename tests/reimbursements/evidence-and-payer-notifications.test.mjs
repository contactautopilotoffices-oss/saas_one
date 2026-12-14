import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from '../petty-cash/load-ts.mjs';

// Owner 2026-12-11: document requests go out on WhatsApp through reimb_action_update_v1, and a fully approved
// claim reaches whoever pays it (the flow's payers, else Accounts).

/** A tiny Supabase stand-in: tables[name] is a list of rows; eq/in filter it; maybeSingle or await reads it. */
function fakeAdmin(tables) {
    return {
        from(table) {
            const filters = [];
            const rows = () => (tables[table] ?? []).filter(row => filters.every(filter => filter(row)));
            const query = {
                select() { return query; },
                eq(key, value) { filters.push(row => row[key] === value); return query; },
                in(key, values) { filters.push(row => values.includes(row[key])); return query; },
                async maybeSingle() { return { data: rows()[0] ?? null, error: null }; },
                then(resolve) { resolve({ data: rows(), error: null }); },
            };
            return query;
        },
    };
}

/** Objects from loadTs live in another realm; compare plain copies. */
const plain = value => JSON.parse(JSON.stringify(value));
const base = { claim_id: 'claim', organization_id: 'org', month: '2026-12', status: 'submitted', requester_id: 'employee', approver_ids: ['manager'] };
const claim = {
    id: 'claim', organization_id: 'org', payer_ids: [],
    expenses: [{ title: 'Cab to site' }, { title: 'Lunch' }, { title: 'Printer ink' }],
    expense_evidence_requests: [
        { expense_index: 0, note: 'Old batch', requested_at: '2026-12-10T09:00:00Z', response: { uploaded_at: '2026-12-10T10:00:00Z' } },
        { expense_index: 1, note: 'Give proper\ndocument', requested_at: '2026-12-11T09:00:00Z' },
        { expense_index: 2, note: 'Give proper\ndocument', requested_at: '2026-12-11T09:00:00Z' },
    ],
};
const memberships = {
    organization_memberships: [
        { user_id: 'accounts-1', organization_id: 'org', role: 'accounts', is_active: true },
        { user_id: 'accounts-old', organization_id: 'org', role: 'accounts', is_active: false },
        { user_id: 'staff-1', organization_id: 'org', role: 'staff', is_active: true },
    ],
    property_memberships: [{ user_id: 'accounts-2', organization_id: 'org', role: 'accounts', is_active: true }],
};
const service = tables => loadTs('backend/services/ReimbursementNotificationService.ts', {
    '@/backend/lib/supabase/admin': { supabaseAdmin: fakeAdmin(tables) },
    '@/backend/services/EmailService': { EmailService: {} },
    '@/backend/services/EmailRecipientResolver': { EmailRecipientResolver: {} },
});

test('a document request names the latest expenses, its status and the approver note', async () => {
    const { evidenceDetails } = service({ reimbursement_monthly_claims: [claim] });
    assert.deepEqual(plain(await evidenceDetails('reimbursement_claim_evidence_requested', base)), {
        item: 'Lunch, Printer ink', status: 'Documents requested', remarks: 'Give proper\ndocument',
    });
    assert.deepEqual(plain(await evidenceDetails('reimbursement_claim_evidence_provided', base)), {
        item: 'Cab to site', status: 'Documents uploaded', remarks: 'Ready for your review',
    });
    assert.deepEqual(plain(await evidenceDetails('reimbursement_claim_approved', base)), {});
});

test('an approved claim goes to the named payers, else every active Accounts member, never the employee', async () => {
    const named = service({ reimbursement_monthly_claims: [{ ...claim, payer_ids: ['payer', 'employee'] }], ...memberships });
    assert.deepEqual(plain(await named.payerIdsFor('reimbursement_claim_approved', base)), ['payer']);
    const fallback = service({ reimbursement_monthly_claims: [claim], ...memberships });
    assert.deepEqual(plain(await fallback.payerIdsFor('reimbursement_claim_approved', base)), ['accounts-1', 'accounts-2']);
    assert.deepEqual(plain(await fallback.payerIdsFor('reimbursement_claim_submitted', base)), []);
});

test('approved push and email reach Accounts even when only the employee is ticked', async () => {
    const deliveries = [];
    const { ReimbursementNotificationService } = loadTs('backend/services/ReimbursementNotificationService.ts', {
        '@/backend/lib/supabase/admin': { supabaseAdmin: fakeAdmin({
            reimbursement_monthly_claims: [claim], ...memberships,
            organization_settings: [{ organization_id: 'org', notification_matrix: { reimbursements: { reimbursement_claim_approved: {
                channels: { push: true, email: true }, roles: [], user_ids: [], notify_requester: true, notify_approver: false } } } }],
            users: [{ id: 'employee', email: 'employee@example.test' }, { id: 'accounts-1', email: 'accounts1@example.test', full_name: 'Accounts One' },
                { id: 'accounts-2', email: 'accounts2@example.test' }],
        }) },
        '@/backend/services/NotificationService': { NotificationService: {
            async resolveMatrixRecipientIds() { return []; },
            async send(notification) { deliveries.push(['push', notification.userId]); },
        } },
        '@/backend/services/EmailRecipientResolver': { EmailRecipientResolver: {
            async resolveRecipients(options) { return { enabled: true, emails: [options.contextualRecipients.requesterEmail] }; },
        } },
        '@/backend/services/EmailService': { EmailService: { async sendEmail(email) { deliveries.push(['email', email.to]); } } },
    });
    await ReimbursementNotificationService.dispatch({ id: 'event', event_type: 'REIMBURSEMENT_CLAIM_APPROVED', payload: { ...base, status: 'approved' } });
    assert.deepEqual(deliveries.filter(([kind]) => kind === 'push').map(([, id]) => id).sort(), ['accounts-1', 'accounts-2', 'employee']);
    assert.deepEqual(deliveries.filter(([kind]) => kind === 'email').map(([, to]) => to).sort(),
        ['accounts1@example.test', 'accounts2@example.test', 'employee@example.test']);
});

test('WhatsApp sends a document request with reimb_action_update_v1 and an approval to Accounts', async () => {
    const jobs = [];
    const resolved = [];
    const tables = { reimbursement_monthly_claims: [claim], ...memberships, organization_settings: [{ organization_id: 'org', whatsapp_templates: {} }] };
    const { WhatsAppEventProcessor } = loadTs('backend/services/WhatsAppEventProcessor.ts', {
        '@/backend/lib/supabase/admin': { supabaseAdmin: fakeAdmin(tables) },
        '@/backend/services/EmailService': {},
        '@/backend/services/EmailRecipientResolver': {},
        '@/backend/services/PettyCashNotificationService': {},
        '@/backend/services/ReimbursementNotificationService': loadTs('backend/services/ReimbursementNotificationService.ts', {
            '@/backend/lib/supabase/admin': { supabaseAdmin: fakeAdmin(tables) },
            '@/backend/services/EmailService': { EmailService: {} },
            '@/backend/services/EmailRecipientResolver': { EmailRecipientResolver: {} },
        }),
        '@/backend/services/WhatsAppRecipientResolver': { WhatsAppRecipientResolver: {
            async resolveRecipients(options) {
                resolved.push(options.contextualUsers.alwaysUserIds ?? []);
                return { enabled: true, config: {}, users: [{ id: 'employee', phone: '9999999999', name: 'Harsh' }] };
            },
        } },
        '@/backend/services/WhatsAppQueueService': { WhatsAppQueueService: { async enqueue(job) { jobs.push(job); } } },
    });
    await WhatsAppEventProcessor.processEvent({ id: 'requested', event_type: 'REIMBURSEMENT_CLAIM_EVIDENCE_REQUESTED', entity_id: 'claim', payload: base });
    assert.equal(jobs[0].templateName, 'reimb_action_update_v1');
    // user_name, claim_ref, item, status, remarks (newlines flattened for WhatsApp), claim_path
    assert.deepEqual(plain(jobs[0].templateParams.slice(1, 5)), ['RC-202612-CLAIM', 'Lunch, Printer ink', 'Documents requested', 'Give proper document']);
    assert.deepEqual(plain(resolved[0]), []);

    await WhatsAppEventProcessor.processEvent({ id: 'approved', event_type: 'REIMBURSEMENT_CLAIM_APPROVED', entity_id: 'claim', payload: { ...base, status: 'approved' } });
    assert.deepEqual(plain(resolved[1]), ['accounts-1', 'accounts-2']);
});
