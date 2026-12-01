import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { assessmentNote, reviewTicket, type TicketReviewInput } from '@/backend/lib/agents/pratikshaTickets';

const now = Date.parse('2026-11-28T09:00:00Z');
const ticket: TicketReviewInput = {
    id: 'ticket', ticket_number: 'AP-1', title: 'AC repair', status: 'in_progress', internal: false,
    priority: 'high', created_at: '2026-11-28T08:00:00Z', raised_by: 'tenant', assigned_to: 'mst',
    sla_hours: 2, sla_started: true, sla_deadline: '2026-11-28T10:00:00Z', sla_paused: false,
    sla_pause_reason: null, sla_breached: false, work_paused: false, work_pause_reason: null,
    needs_vendor_procurement: false, vendor_procurement_status: null, vendor_procurement_note: null,
    assigned_procurement_user_id: null, material_requests: [], ticket_comments: [], ticket_activity_log: [],
};
const names = new Map([['mst', 'Technician'], ['vendor-owner', 'Vidya Pawar'], ['vendor-tagger', 'Shreedhar SP'],
    ['material-owner', 'Material buyer'], ['material-requester', 'Anil Jena']]);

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
        vendor_tagged_by: 'vendor-tagger',
        assigned_procurement_user_id: 'vendor-owner',
        material_requests: [
            { id: '1', status: 'ordered', assignee_uid: 'material-owner', requested_by: 'material-requester', items: [{ name: 'Door closer' }] },
            { id: '2', status: 'cancelled', assignee_uid: 'material-owner' },
        ],
    }, names, now);
    assert.equal(outcome.sla.label, 'Clock paused');
    assert.deepEqual(outcome.blockers, [
        { label: 'Vendor arrangement · vendor requested', owner: 'Vidya Pawar', reportedBy: 'Vendor need tagged or updated by Shreedhar SP', source: 'ticket:ticket' },
        { label: 'Material request 1 · ordered · Door closer', owner: 'Material buyer', reportedBy: 'Requested by Anil Jena', source: 'material_request:1' },
    ]);
    assert.match(outcome.reason, /vendor requested.*Shreedhar SP.*Responsible: Vidya Pawar.*Door closer.*Requested by Anil Jena.*Responsible: Material buyer/);
    assert.match(outcome.followUp, /vendor owner for visit ETA.*material owner for delivery ETA/);
    const note = assessmentNote(outcome, { reason: outcome.reason, question: outcome.followUp, sourceIds: [] });
    assert.deepEqual(note.evidence, [{ source: 'ticket:ticket' }, { source: 'material_request:1' }]);
});

test('assessment note names the recorded blocker once and cites ticket evidence', () => {
    const outcome = reviewTicket({ ...ticket, needs_vendor_procurement: true,
        vendor_procurement_status: 'pending_vendor', vendor_procurement_note: 'Painting vendor needed',
        vendor_tagged_by: 'vendor-tagger',
        assigned_procurement_user_id: 'vendor-owner',
        ticket_comments: [{ id: 'comment-1', comment: 'Painting work required', created_at: '2026-11-28T08:30:00Z', is_internal: false }],
    }, names, now);
    const result = assessmentNote(outcome, { reason: outcome.reason, question: outcome.followUp,
        sourceIds: [], error: 'Model unavailable' });
    assert.match(result.body, /pending vendor.*tagged or updated by Shreedhar SP.*Responsible: Vidya Pawar.*Painting vendor needed/);
    assert.match(result.body, /Ask Vidya Pawar whether the vendor is confirmed/);
    assert.match(result.body, /Latest ticket comment: Painting work required/);
    assert.equal(result.body.split('Open blocker:').length, 2);
    assert.deepEqual(result.evidence, [{ source: 'ticket:ticket' }, { source: 'comment:comment-1' }]);
});

test('does not guess the person who recorded a vendor need', () => {
    const outcome = reviewTicket({ ...ticket, needs_vendor_procurement: true,
        vendor_procurement_status: 'vendor_requested', vendor_tagged_by: null,
        assigned_procurement_user_id: 'vendor-owner',
    }, names, now);
    assert.match(outcome.reason, /Vendor tagger not recorded.*Responsible: Vidya Pawar/);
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
