import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest } from 'next/server.js';
import { loadTs } from '../petty-cash/load-ts.mjs';

const eventType = 'REIMBURSEMENT_CLAIM_SUBMITTED';
const feature = 'reimbursement_claim_submitted';
const payload = {
    claim_id: 'claim', organization_id: 'org', property_id: 'site', month: '2026-12', status: 'submitted',
    requester_id: 'employee', approver_ids: ['next-approver'], step_number: 2,
};
const event = { id: 'step-two', event_type: eventType, entity_id: 'claim', payload };

for (const handler of ['webhook', 'sweeper']) test(`${handler} dispatches a new approval step even if the previous step just finished`, async () => {
    const now = new Date().toISOString();
    const rows = [
        { ...event, id: 'step-one', status: 'completed', updated_at: now },
        { ...event, status: 'pending', updated_at: now, created_at: '2020-01-01T00:00:00Z' },
    ];
    const deliveries = [];
    const mocks = {
        '@/backend/services/EventProcessor': { EventProcessor: { processEvent: row => deliveries.push(['email/in-app', row.id]) } },
        '@/backend/services/WhatsAppEventProcessor': { WhatsAppEventProcessor: { processEvent: row => deliveries.push(['WhatsApp', row.id]) } },
        '@/backend/lib/supabase/admin': { supabaseAdmin: {
            from(table) {
                assert.equal(table, 'event_outbox');
                let changes;
                const filters = [];
                const run = () => {
                    const matches = rows.filter(row => filters.every(filter => filter(row)));
                    if (changes) matches.forEach(row => Object.assign(row, changes));
                    return { data: matches };
                };
                return {
                    update(patch) { changes = patch; return this; },
                    select() { return this; },
                    limit() { return this; },
                    eq(key, value) { filters.push(row => row[key] === value); return this; },
                    neq(key, value) { filters.push(row => row[key] !== value); return this; },
                    lt(key, value) { filters.push(row => row[key] < value); return this; },
                    gt(key, value) { filters.push(row => row[key] > value); return this; },
                    async maybeSingle() { return { data: run().data[0] ?? null }; },
                    then(resolve) { resolve(run()); },
                };
            },
        } },
    };
    const call = handler === 'webhook'
        ? () => loadTs('app/api/webhooks/process-event/route.ts', mocks).POST(new NextRequest('http://localhost/api/webhooks/process-event', {
            method: 'POST', headers: { 'x-webhook-secret': process.env.WEBHOOK_SECRET ?? '' }, body: JSON.stringify({ record: event }),
        }))
        : () => loadTs('app/api/cron/sweep-outbox/route.ts', mocks).GET(new NextRequest('http://localhost/api/cron/sweep-outbox', {
            headers: { authorization: `Bearer ${process.env.CRON_SECRET ?? ''}` },
        }));

    assert.equal((await call()).status, 200);
    assert.equal((await call()).status, 200);
    assert.equal(rows[1].status, 'completed');
    assert.deepEqual(deliveries, [['email/in-app', event.id], ['WhatsApp', event.id]]);
});

test('reimbursement notifications use the property rule, configured templates and individual outbox ID', async () => {
    const deliveries = [];
    const { ReimbursementNotificationService } = loadTs('backend/services/ReimbursementNotificationService.ts', {
        '@/backend/lib/supabase/admin': { supabaseAdmin: {
            from(table) {
                return { select(columns) {
                    if (table === 'users') return { in: async () => ({ data: [{ id: 'next-approver', email: 'approver@example.test', full_name: 'Approver' }] }) };
                    return { eq: () => ({ maybeSingle: async () => ({ data: columns === 'email_templates'
                        ? { email_templates: { [feature]: { subject: 'Review {{claim_ref}}' } } }
                        : { notification_matrix: { reimbursements: { [feature]: { channels: { push: true }, user_ids: ['org-user'], property_overrides: { site: { user_ids: ['site-user'] } } } } } } }) }) };
                } };
            },
        } },
        '@/backend/services/NotificationService': { NotificationService: {
            async resolveMatrixRecipientIds({ propertyId, userIds }) { assert.equal(propertyId, 'site'); return userIds; },
            async send(notification) { deliveries.push(notification); },
        } },
        '@/backend/services/EmailRecipientResolver': { EmailRecipientResolver: {
            async resolveRecipients(options) {
                assert.equal(options.propertyId, 'site');
                assert.equal(options.contextualRecipients.approverEmails.join(), 'approver@example.test');
                return { enabled: true, emails: ['approver@example.test'] };
            },
        } },
        '@/backend/services/EmailService': { EmailService: { async sendEmail(email) { deliveries.push(email); } } },
    });
    await ReimbursementNotificationService.dispatch(event);
    assert.equal(deliveries[0].userId, 'site-user');
    assert.equal(deliveries[0].propertyId, 'site');
    assert.equal(deliveries[1].subject, 'Review RC-202612-CLAIM');
    assert.equal(deliveries[1].dedupeId, event.id);

    const { WhatsAppEventProcessor } = loadTs('backend/services/WhatsAppEventProcessor.ts', {
        '@/backend/lib/supabase/admin': { supabaseAdmin: {
            from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: {
                whatsapp_templates: { [feature]: { campaign_name: 'configured_meta_campaign', params: ['claim_path'] } },
            } }) }) }) }),
        } },
        '@/backend/services/EmailService': {},
        '@/backend/services/EmailRecipientResolver': {},
        '@/backend/services/PettyCashNotificationService': {},
        '@/backend/services/WhatsAppRecipientResolver': { WhatsAppRecipientResolver: {
            async resolveRecipients(options) {
                assert.equal(options.propertyId, 'site');
                assert.equal(options.contextualUsers.approverIds.join(), 'next-approver');
                return { enabled: true, config: {}, users: [{ id: 'next-approver', phone: '9999999999' }] };
            },
        } },
        '@/backend/services/WhatsAppQueueService': { WhatsAppQueueService: { async enqueue(job) { deliveries.push(job); } } },
    });
    await WhatsAppEventProcessor.processEvent(event);
    assert.equal(deliveries[2].templateName, 'configured_meta_campaign');
    assert.equal(deliveries[2].templateParams[0], 'org/reimbursements?claim_month=2026-12&claim_id=claim');
    assert.equal(deliveries[2].entityId, event.id);
    assert.equal(deliveries[2].durableBatch, true);
});
