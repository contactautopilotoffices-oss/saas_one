import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildPilotReview, completePilotReview, mailEvidence, SS_PLAZA_PILOT, type PilotTicket } from '@/backend/lib/agents/pratikshaPilot';

const at = '2026-11-30T05:00:00.000Z';
const openedAt = '2026-11-01T05:00:00.000Z';
const pilot = SS_PLAZA_PILOT;
const ticket: PilotTicket = {
    id: 'ticket', ticket_number: pilot.doorTicket, title: 'Door closer', status: 'assigned', internal: false,
    priority: 'medium', created_at: openedAt, raised_by: null, assigned_to: 'site', sla_hours: null,
    sla_started: false, sla_deadline: null, sla_paused: true, sla_pause_reason: 'Vendor needed', sla_breached: false,
    work_paused: false, work_pause_reason: null, needs_vendor_procurement: true,
    vendor_procurement_status: 'vendor_requested', vendor_procurement_note: null, vendor_tagged_at: openedAt,
    assigned_procurement_user_id: 'buyer', material_requests: [], ticket_comments: [], ticket_activity_log: [],
};
const names = new Map([['buyer', 'Vidya'], ['site', 'Shivaraj']]);

test('Pratiksha gives the door safety draft to the current assignee and preserves Ira’s handoff across rechecks', () => {
    const first = buildPilotReview(ticket, names, at);
    assert.equal(first.siteDraft?.recipient, 'Shivaraj');
    const result = mailEvidence({ messageId: '1', receivedAt: at, subject: pilot.doorTicket, text: 'The vendor visit is confirmed.' }, pilot.doorTicket, 'vendor');
    assert.equal(result?.report, 'Visit reported arranged');
    first.handoffs[0].mail = { status: 'checked', checkedAt: at, evidence: [result!] };
    first.handoffs[0].nextCheckAt = '2026-11-30T05:15:00.000Z';
    const next = completePilotReview(buildPilotReview(ticket, names, '2026-11-30T05:01:00.000Z', first));
    assert.equal(next.handoffs.length, 1);
    assert.equal(next.nextCheckAt, first.handoffs[0].nextCheckAt);
    assert.equal(next.handoffs[0].draft?.recipient, 'Vidya');
    assert.match(next.handoffs[0].draft?.text ?? '', /mark .* as Vendor Arranged in FMS if confirmed/);
    assert.equal(next.slaDraft, null);
    const runningClock = buildPilotReview({ ...ticket, sla_paused: false, sla_started: true, sla_deadline: '2026-11-30T05:20:00.000Z' }, names, at);
    assert.match(runningClock.slaDraft?.text ?? '', /approaching its recorded SLA deadline/);
    assert.equal(buildPilotReview({ ...ticket, status: 'resolved' }, names, at, next).handoffs.length, 0);
});

test('ticket-only mail cannot imply material delivery, and clearing materials keeps the vendor handoff', () => {
    const request = { id: '00000000-0000-4000-8000-000000000002', status: 'ordered', assignee_uid: 'buyer', created_at: openedAt };
    const materialTicket = { ...ticket, ticket_number: pilot.materialTicket, status: 'pending_validation', material_requests: [request] };
    const review = buildPilotReview(materialTicket, names, at);
    assert.equal(review.handoffs.length, 2);
    assert.match(review.reason, /procurement dependency is still open/);
    const other = { messageId: '2', receivedAt: at, subject: pilot.materialTicket, text: 'The materials were delivered.' };
    assert.equal(mailEvidence(other, request.id, 'material'), null);
    assert.equal(mailEvidence({ ...other, subject: `${request.id}-other` }, request.id, 'material'), null);
    const pending = mailEvidence({ ...other, subject: request.id, text: 'The materials were not delivered.' }, request.id, 'material');
    assert.equal(pending?.report, 'Matched correspondence');
    review.handoffs[1].mail = { status: 'checked', checkedAt: at, evidence: [mailEvidence(other, pilot.materialTicket, 'material')!] };
    assert.doesNotMatch(completePilotReview(review).handoffs[1].draft?.text ?? '', /update .* to Delivered/);
    assert.deepEqual(buildPilotReview({ ...materialTicket, material_requests: [{ ...request, status: 'delivered' }] }, names, at)
        .handoffs.map(item => item.kind), ['vendor']);
    assert.equal(completePilotReview(buildPilotReview(ticket, new Map(), at)).handoffs[0].draft, null);
});

test('the migration is idempotent and restricts saved drafts to the service role', async () => {
    const db = new PGlite();
    try {
        await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
            CREATE TABLE public.tickets (id uuid PRIMARY KEY);
            CREATE TABLE public.organizations (id uuid PRIMARY KEY);
            CREATE TABLE public.properties (id uuid PRIMARY KEY);`);
        const migration = await readFile('supabase/migrations/20261130120001_pratiksha_ticket_reviews.sql', 'utf8');
        await db.exec(migration);
        await db.exec(migration);
        const id = '00000000-0000-4000-8000-000000000001';
        await db.exec(`INSERT INTO public.tickets VALUES ('${id}'); INSERT INTO public.organizations VALUES ('${id}');
            INSERT INTO public.properties VALUES ('${id}'); SET ROLE service_role;`);
        await db.query('INSERT INTO public.pratiksha_ticket_reviews VALUES ($1,$1,$1,$2,$3)', [id, at, { handoffs: [] }]);
        await db.query('UPDATE public.pratiksha_ticket_reviews SET review = $1 WHERE ticket_id = $2', [{ handoffs: ['vendor'] }, id]);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_ticket_reviews')).rows.length, 1);
        await db.exec('RESET ROLE; SET ROLE authenticated;');
        await assert.rejects(db.query('SELECT * FROM public.pratiksha_ticket_reviews'), /permission denied/);
    } finally { await db.close(); }
});
