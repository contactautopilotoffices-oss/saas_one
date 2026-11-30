import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { checkedDecision, decidePratiksha, nextPratikshaCheck } from '../../backend/lib/agents/pratikshaAgent';
import type { BrainModel } from '../../backend/lib/aiLayer/brain/types';
import type { PratikshaTicketReview } from '../../backend/lib/agents/pratikshaTickets';

test('Pratiksha rejects unsupported evidence and a procurement handoff without a dependency', () => {
    const allowed = new Set(['ticket:1']);
    assert.equal(checkedDecision({ action: 'push', reason: 'risk', question: 'ETA?', sourceIds: ['made-up'] }, allowed, true, 'test'), null);
    assert.equal(checkedDecision({ action: 'ira', reason: 'check', question: 'PO?', sourceIds: ['ticket:1'] }, allowed, false, 'test'), null);
    assert.equal(checkedDecision({ action: 'push', reason: 'risk', question: 'ETA?', sourceIds: ['ticket:1'] }, allowed, false, 'test')?.action, 'push');
});

test('an at-risk recorded SLA is checked again within a minute', () => {
    const now = new Date('2026-11-30T10:00:00Z');
    assert.equal(nextPratikshaCheck(now.toISOString(), 120, now, true), '2026-11-30T10:01:00.000Z');
    assert.equal(nextPratikshaCheck(null, 120, now), '2026-11-30T12:00:00.000Z');
});

test('Pratiksha can request a past case and then choose a grounded next step', async () => {
    const calls: string[][] = [];
    const replies = [
        { blocks: [{ type: 'tool_use' as const, id: 'past', name: 'look_up_past_cases', input: {} }], raw: null, stopReason: 'tool_use', model: 'test', usage: { tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheWrite: 0, costUsd: null } },
        { blocks: [{ type: 'tool_use' as const, id: 'decision', name: 'choose_action', input: { action: 'push', reason: 'Ticket remains open.', question: 'What is the ETA?', sourceIds: ['ticket:1'] } }], raw: null, stopReason: 'tool_use', model: 'test', usage: { tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheWrite: 0, costUsd: null } },
    ];
    const model: BrainModel = { async call(request) { calls.push(request.messages.map(message => message.role)); return replies[calls.length - 1]; } };
    const review = { reason: 'Still open', owner: 'Staff', followUp: 'Ask for ETA', sla: { label: 'Recorded deadline at risk' }, blockers: [] } as unknown as PratikshaTicketReview;
    const decision = await decidePratiksha({ ticket: { number: 'AP-1', title: 'Door', status: 'assigned', categoryId: null, openHours: 4, longOpenAfterHours: 24, priorPushes: 0, lastPushAt: null },
        review, sources: [{ id: 'ticket:1', text: 'assigned' }], hasDependency: false, modelName: 'test', model,
        priorCases: async () => [{ number: 'AP-0', title: 'Earlier door', resolution: 'Closer adjusted' }] });
    assert.equal(decision.action, 'push');
    assert.deepEqual(calls, [['user'], ['user', 'assistant', 'user']]);
});

test('property opt-in, ticket notes and push claims are durable', async () => {
    const db = new PGlite();
    try {
        await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
        await db.exec(`CREATE SCHEMA IF NOT EXISTS public;
            CREATE TABLE public.organizations(id uuid PRIMARY KEY);
            CREATE TABLE public.properties(id uuid PRIMARY KEY, organization_id uuid, is_active boolean DEFAULT true);
            CREATE TABLE public.users(id uuid PRIMARY KEY);
            CREATE TABLE public.tickets(id uuid PRIMARY KEY, organization_id uuid, property_id uuid, status text, updated_at timestamptz,
                sla_deadline timestamptz, sla_paused boolean);
            CREATE TABLE public.ticket_comments(id uuid PRIMARY KEY, ticket_id uuid, created_at timestamptz);
            CREATE TABLE public.ticket_activity_log(id uuid PRIMARY KEY, ticket_id uuid, created_at timestamptz);
            CREATE TABLE public.oem_agents(organization_id uuid, agent_key text, status text);
            CREATE TABLE public.pratiksha_ticket_reviews(ticket_id uuid PRIMARY KEY, checked_at timestamptz, review jsonb);`);
        await db.exec(await readFile('supabase/migrations/20261130120002_pratiksha_property_agent.sql', 'utf8'));
        await db.exec(await readFile('supabase/migrations/20261130120003_pratiksha_due_ticket_coverage.sql', 'utf8'));
        const [org, property, ticket, user] = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002',
            '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000004'];
        await db.query('INSERT INTO public.organizations VALUES ($1)', [org]);
        await db.query('INSERT INTO public.properties(id,organization_id) VALUES ($1,$2)', [property, org]);
        await db.query('INSERT INTO public.users VALUES ($1)', [user]);
        await db.query('INSERT INTO public.tickets(id,organization_id,property_id,status,updated_at) VALUES ($1,$2,$3,$4,$5)', [ticket, org, property, 'assigned', new Date().toISOString()]);
        await db.query('INSERT INTO public.oem_agents VALUES ($1,$2,$3)', [org, 'pratiksha', 'live']);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_due_tickets()')).rows.length, 0);
        await db.query('INSERT INTO public.pratiksha_property_config(property_id,organization_id,mode) VALUES ($1,$2,$3)', [property, org, 'review']);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_due_tickets()')).rows.length, 1);
        const checkedAt = new Date(Date.now() + 10_000).toISOString();
        await db.query('INSERT INTO public.pratiksha_ticket_reviews VALUES ($1,$2,$3)', [ticket, checkedAt, { nextCheckAt: new Date(Date.now() + 3_600_000).toISOString() }]);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_due_tickets()')).rows.length, 0);
        await db.query('INSERT INTO public.ticket_comments VALUES ($1,$2,$3)', ['00000000-0000-4000-8000-000000000005', ticket, new Date(Date.now() + 20_000).toISOString()]);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_due_tickets()')).rows.length, 1);
        await db.query('UPDATE public.pratiksha_property_config SET mode = $1 WHERE property_id = $2', ['off', property]);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_due_tickets()')).rows.length, 0);
        const legacy = '00000000-0000-4000-8000-000000000006';
        await db.query('INSERT INTO public.tickets(id,organization_id,property_id,status,updated_at,sla_deadline) VALUES ($1,$2,$3,$4,$5,$6)',
            [legacy, null, property, 'assigned', new Date().toISOString(), new Date(Date.now() + 30 * 60_000).toISOString()]);
        await db.query('UPDATE public.pratiksha_property_config SET mode = $1 WHERE property_id = $2', ['review', property]);
        assert.ok((await db.query<{ ticket_id: string }>('SELECT ticket_id FROM public.pratiksha_due_tickets()')).rows.some(row => row.ticket_id === legacy));
        assert.equal((await db.query<{ ticket_id: string }>('SELECT ticket_id FROM public.pratiksha_due_tickets(1)')).rows[0].ticket_id, legacy);
        const neverReviewed = '00000000-0000-4000-8000-000000000007';
        await db.query('INSERT INTO public.tickets(id,organization_id,property_id,status,updated_at) VALUES ($1,$2,$3,$4,$5)',
            [neverReviewed, org, property, 'assigned', new Date().toISOString()]);
        for (let i = 8; i < 14; i++) {
            const urgent = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
            await db.query('INSERT INTO public.tickets(id,organization_id,property_id,status,updated_at,sla_deadline) VALUES ($1,$2,$3,$4,$5,$6)',
                [urgent, org, property, 'assigned', new Date().toISOString(), new Date(Date.now() - 60_000).toISOString()]);
            await db.query('INSERT INTO public.pratiksha_ticket_reviews VALUES ($1,$2,$3)',
                [urgent, new Date(Date.now() - 120_000).toISOString(), { nextCheckAt: new Date(Date.now() - 60_000).toISOString() }]);
        }
        const batch = await db.query<{ ticket_id: string }>('SELECT ticket_id FROM public.pratiksha_due_tickets(6)');
        assert.equal(batch.rows.length, 6);
        assert.ok(batch.rows.some(row => row.ticket_id === neverReviewed), 'never-reviewed tickets get a slot despite recurring urgent reviews');
        await db.query('INSERT INTO public.pratiksha_ticket_notes(organization_id,property_id,ticket_id,event_key,agent_key,kind,body) VALUES ($1,$2,$3,$4,$5,$6,$7)',
            [org, property, ticket, 'first', 'pratiksha', 'assessment', 'Open']);
        await assert.rejects(db.query('INSERT INTO public.pratiksha_ticket_notes(organization_id,property_id,ticket_id,event_key,agent_key,kind,body) VALUES ($1,$2,$3,$4,$5,$6,$7)',
            [org, property, ticket, 'first', 'pratiksha', 'assessment', 'Duplicate']), /unique|duplicate/i);
        await db.query('INSERT INTO public.pratiksha_push_outbox(organization_id,property_id,ticket_id,recipient_id,event_key,title,message) VALUES ($1,$2,$3,$4,$5,$6,$7)',
            [org, property, ticket, user, 'push-one', 'Ticket', 'Update']);
        await db.query('UPDATE public.pratiksha_property_config SET mode = $1, push_enabled = true, max_push_per_ticket = 1 WHERE property_id = $2', ['live', property]);
        const queued = await db.query<{ accepted: boolean }>('SELECT public.pratiksha_queue_push($1,$2,$3,$4,$5,$6,$7) AS accepted', [org, property, ticket, user, 'push-two', 'Ticket', 'Update']);
        assert.equal(queued.rows[0].accepted, false);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_claim_push()')).rows.length, 1);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_claim_push()')).rows.length, 0);
        await db.query("UPDATE public.pratiksha_push_outbox SET updated_at = now() - interval '3 minutes' WHERE event_key = $1", ['push-one']);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_claim_push()')).rows.length, 0);
        assert.equal((await db.query<{ status: string }>('SELECT status FROM public.pratiksha_push_outbox WHERE event_key = $1', ['push-one'])).rows[0].status, 'ambiguous');
        const accepted = await db.query<{ accepted: boolean }>('SELECT public.pratiksha_queue_push($1,$2,$3,$4,$5,$6,$7) AS accepted',
            [org, property, legacy, user, 'push-legacy', 'Legacy ticket', 'Update']);
        assert.equal(accepted.rows[0].accepted, true);
        assert.equal((await db.query('SELECT * FROM public.pratiksha_claim_push()')).rows.length, 1);
        await db.exec('SET ROLE anon;');
        await assert.rejects(db.query('SELECT * FROM public.pratiksha_ticket_notes'), /permission denied/i);
        await assert.rejects(db.query('SELECT * FROM public.pratiksha_due_tickets()'), /permission denied/i);
        await db.exec('RESET ROLE;');
    } finally { await db.close(); }
});
