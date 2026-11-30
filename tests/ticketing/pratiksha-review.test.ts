import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { reviewTicket, type TicketReviewInput } from '@/backend/lib/agents/pratikshaTickets';

const now = Date.parse('2026-11-28T09:00:00Z');
const ticket: TicketReviewInput = {
    id: 'ticket', ticket_number: 'AP-1', title: 'AC repair', status: 'in_progress', internal: false,
    priority: 'high', created_at: '2026-11-28T08:00:00Z', raised_by: 'tenant', assigned_to: 'mst',
    sla_hours: 2, sla_started: true, sla_deadline: '2026-11-28T10:00:00Z', sla_paused: false,
    sla_pause_reason: null, sla_breached: false, work_paused: false, work_pause_reason: null,
    needs_vendor_procurement: false, vendor_procurement_status: null, vendor_procurement_note: null,
    assigned_procurement_user_id: null, material_requests: [], ticket_comments: [], ticket_activity_log: [],
};
const names = new Map([['mst', 'Technician'], ['vendor-owner', 'Procurement lead'], ['material-owner', 'Material buyer']]);

test('classifies recorded clocks without guessing applicability or a missing deadline', () => {
    const review = (fields: Partial<TicketReviewInput>) => reviewTicket({ ...ticket, ...fields }, names, now);
    assert.equal(review({}).followUpAt, '2026-11-28T09:30:00.000Z');
    assert.equal(review({ sla_deadline: '2026-11-28T09:30:00Z' }).sla.label, 'Recorded deadline at risk');
    assert.equal(review({ sla_deadline: '2026-11-28T08:59:00Z' }).sla.label, 'Past recorded deadline');
    assert.equal(review({ sla_breached: true }).sla.label, 'SLA record needs review');
    assert.equal(review({ sla_deadline: null }).sla.label, 'Deadline missing or invalid');
    assert.equal(review({ sla_deadline: null, sla_started: false }).sla.label, 'No running deadline recorded');
    assert.equal(review({ internal: true }).sla.label, 'SLA applicability unverified');
    assert.equal(review({ status: 'paused', work_paused: true, work_pause_reason: 'Access needed' }).sla.label, 'Within recorded deadline');
});

test('keeps vendor and materials owners visible and ignores cleared material requests', () => {
    const outcome = reviewTicket({
        ...ticket,
        sla_paused: true,
        needs_vendor_procurement: true,
        vendor_procurement_status: 'vendor_requested',
        assigned_procurement_user_id: 'vendor-owner',
        material_requests: [
            { id: '1', status: 'ordered', assignee_uid: 'material-owner' },
            { id: '2', status: 'cancelled', assignee_uid: 'material-owner' },
        ],
    }, names, now);
    assert.equal(outcome.sla.label, 'Clock paused');
    assert.deepEqual(outcome.blockers, [
        { label: 'Vendor arrangement pending', owner: 'Procurement lead' },
        { label: 'Materials · ordered', owner: 'Material buyer' },
    ]);
    assert.match(outcome.followUp, /blocker owner/);
});

test('shows validation as a next step and does not turn an old deadline into a new warning', () => {
    const outcome = reviewTicket({
        ...ticket, status: 'pending_validation', sla_deadline: '2026-11-27T09:00:00Z', sla_breached: true,
    }, names, now, 'Verified requester');
    assert.equal(outcome.owner, 'Verified requester');
    assert.equal(outcome.sla.label, 'Awaiting validation');
    assert.equal(outcome.followUpAt, null);
    assert.equal(outcome.breachRecorded, true);
});
