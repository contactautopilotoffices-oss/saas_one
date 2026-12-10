import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { NextRequest, NextResponse } from 'next/server.js';
import { loadTs } from '../petty-cash/load-ts.mjs';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [org, claimId, owner, approver, other, original, firstBill, secondBill, otherBill] = Array.from({ length: 9 }, (_, i) => id(i + 1));

test('the current approver can request two bills and only the submitter can provide them', async () => {
    const claim = { id: claimId, organization_id: org, requester_id: owner, manager_id: approver,
        status: 'submitted', current_step: 0, revision: 1, expense_evidence_requests: [], expenses: [{ bill_upload_id: original }, {}] };
    const bills = [original, firstBill, secondBill, otherBill].map(bill => {
        const uploader = bill === otherBill ? other : owner;
        return { id: bill, organization_id: org, uploaded_by: uploader, file_name: `${bill}.pdf`, file_type: 'application/pdf',
            storage_path: `${org}/${uploader}/reimbursements/${bill}.pdf` };
    });
    const { PATCH, GET } = loadTs('app/api/reimbursements/monthly/route.ts', {
        '@/backend/lib/supabase/admin': { supabaseAdmin: {
            from(table) {
                const records = table === 'reimbursement_monthly_claims' ? [claim] : bills;
                const filters = [];
                let patch;
                const read = () => records.filter(row => filters.every(filter => filter(row)));
                return {
                    select() { return this; }, update(values) { patch = values; return this; },
                    eq(key, value) { filters.push(row => row[key] === value); return this; },
                    match(values) { for (const [key, value] of Object.entries(values)) this.eq(key, value); return this; },
                    like(key, pattern) { filters.push(row => row[key].startsWith(pattern.slice(0, -1))); return this; },
                    async in(key, values) { return { data: read().filter(row => values.includes(row[key])) }; },
                    async maybeSingle() {
                        const row = read()[0];
                        if (row && patch) Object.assign(row, patch);
                        return { data: row ?? null };
                    },
                };
            },
            storage: { from: () => ({ download: async () => ({ data: new Blob(['private document']) }) }) },
        } },
        '@/backend/lib/pettyCash/access': {
            readOrgId: () => org,
            isPettyCashAccessError: value => value instanceof NextResponse,
            resolvePettyCashAccess: async request => ({ organizationId: org, user: { id: request.headers.get('actor') }, roles: [] }),
        },
    });
    const base = 'https://fixture.test/api/reimbursements/monthly';
    const change = (actor, action, fields = {}) => PATCH(new NextRequest(base, {
        method: 'PATCH', headers: { actor }, body: JSON.stringify({ id: claimId, revision: claim.revision, action, ...fields }),
    }));
    const readBill = (actor, bill) => GET(new NextRequest(`${base}?claim_id=${claimId}&bill_id=${bill}`, { headers: { actor } }));
    const selection = { expenses: [{ expense_index: 0, note: 'Please upload the itemized bill.' }, { expense_index: 1, note: 'Attach proof of payment.' }] };

    assert.equal((await change(other, 'request_evidence', selection)).status, 404);
    assert.equal((await change(approver, 'request_evidence', { expenses: [{ expense_index: 2, note: '' }] })).status, 400);
    assert.equal((await change(approver, 'request_evidence', selection)).status, 200);
    assert.equal(claim.expense_evidence_requests[1].note, selection.expenses[1].note);
    assert.equal((await change(approver, 'request_evidence', selection)).status, 409);
    assert.equal((await change(approver, 'approve')).status, 409);

    const first = claim.expense_evidence_requests[0].id;
    const second = claim.expense_evidence_requests[1].id;
    const provide = (actor, request_id, bill_upload_id) => change(actor, 'provide_evidence', { uploads: [{ request_id, bill_upload_id }] });
    assert.equal((await provide(approver, first, firstBill)).status, 404);
    assert.equal((await provide(owner, first, otherBill)).status, 400);
    assert.equal((await readBill(approver, firstBill)).status, 404);
    assert.equal((await provide(owner, first, firstBill)).status, 200);
    assert.equal((await readBill(other, firstBill)).status, 404);
    const file = await readBill(approver, firstBill);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('cache-control'), 'private, no-store');
    assert.equal((await change(approver, 'approve')).status, 409);
    assert.equal((await provide(owner, second, secondBill)).status, 200);
    assert.equal((await provide(owner, first, secondBill)).status, 409);
    assert.equal(claim.expenses[0].bill_upload_id, original);
    assert.equal((await change(approver, 'approve', { revision: 1 })).status, 409);
    assert.equal((await change(approver, 'approve')).status, 200);
});

test('the evidence trigger creates one private claim alert per request or upload batch', async () => {
    const db = new PGlite();
    try {
        await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
            CREATE TABLE organizations (id uuid PRIMARY KEY); CREATE TABLE users (id uuid PRIMARY KEY, full_name text);
            CREATE TABLE properties (id uuid PRIMARY KEY); CREATE TABLE meeting_room_bookings (id uuid PRIMARY KEY);
            CREATE TABLE material_requests (id uuid PRIMARY KEY);`);
        for (const migration of ['20260721000001_event_outbox.sql', '20261208000006_monthly_reimbursement_claims.sql',
            '20261208000007_reimbursement_claims_outbox.sql', '20261209000001_reimbursement_approval_flows.sql',
            '20261210000001_reimbursement_expense_evidence.sql']) {
            await db.exec(await readFile(new URL(`../../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
        }
        await db.query('INSERT INTO organizations VALUES ($1)', [org]);
        await db.query('INSERT INTO users VALUES ($1, NULL), ($2, NULL)', [owner, approver]);
        await db.query(`INSERT INTO reimbursement_monthly_claims (id, organization_id, requester_id, manager_id, month, status, submitted_at, expenses)
            VALUES ($1,$2,$3,$4,'2026-12-01','submitted',now(),'[{},{}]')`, [claimId, org, owner, approver]);
        const requests = [{ id: id(15), expense_index: 0, note: 'Private notes' }, { id: id(16), expense_index: 1, note: 'Private notes' }];
        const setRequests = rows => db.query('UPDATE reimbursement_monthly_claims SET expense_evidence_requests=$1 WHERE id=$2', [JSON.stringify(rows), claimId]);
        await setRequests(requests);
        const answered = requests.map((row, i) => ({ ...row, response: { bill_upload_id: [firstBill, secondBill][i] } }));
        await setRequests(answered);
        await setRequests(answered);
        const { rows } = await db.query("SELECT event_type, payload FROM event_outbox WHERE event_type LIKE 'REIMBURSEMENT_CLAIM_EVIDENCE_%' ORDER BY ctid");
        assert.deepEqual(rows.map(row => [row.event_type, row.payload.expense_count]), [
            ['REIMBURSEMENT_CLAIM_EVIDENCE_REQUESTED', 2], ['REIMBURSEMENT_CLAIM_EVIDENCE_PROVIDED', 2],
        ]);
        assert.equal(rows[0].payload.requester_id, owner);
        assert.equal(rows[1].payload.manager_id, approver);
        assert.doesNotMatch(JSON.stringify(rows), /Private notes|bill_upload_id|expense_evidence_requests/);
    } finally { await db.close(); }
});
