import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createClient } from '@supabase/supabase-js';
import next from 'next/server.js';
import { loadTs } from '../petty-cash/load-ts.mjs';

const { NextRequest, NextResponse } = next;
const { copyExpenses, pasteExpenses } = loadTs('frontend/lib/reimbursements/clipboard.ts');
const { sheetSchema } = loadTs('frontend/lib/reimbursements/monthly.ts');
const id = n => `00000000-0000-4000-8000-00000000000${n}`;
const [org, requester, manager, finance, unrelated, claimId, property] = [1, 2, 3, 4, 5, 6, 7].map(id);
const expenses = [
    { expense_date: '2026-12-04', title: 'Site travel', category: 'travel', amount: '100.25', property_id: property, description: 'Two sites' },
    { expense_date: '2026-12-08', title: 'Office supplies', category: 'supplies', amount: '200.75', property_id: null, description: '' },
];

test('Excel copy and paste preserve expense lines and reject invalid claims', () => {
    const properties = [{ id: property, name: 'Test Site', code: 'SITE' }];
    assert.deepEqual(JSON.parse(JSON.stringify(pasteExpenses(copyExpenses(expenses, properties), properties))), expenses);
    assert.equal(pasteExpenses('08/12/2026\tTravel\tTravel\t₹1,200.50\tTest Site', properties)[0].amount, '1200.50');
    assert.match(copyExpenses([{ ...expenses[0], title: '=SUM(A1)' }], properties), /'=SUM/);
    assert.doesNotMatch(copyExpenses([{ ...expenses[0], bill_upload_id: id(8), receipt_url: 'https://example.test/bill' }], properties), /https:\/\/|Receipt URL/);
    const submit = { action: 'submit', month: '2026-12', revision: null, expenses };
    assert.equal(sheetSchema.safeParse(submit).success, true);
    assert.equal(sheetSchema.parse({ ...submit, expenses: [{ ...expenses[0], key: 'local-row' }] }).expenses[0].key, undefined);
    for (const row of [{ expense_date: '2026-11-30' }, { expense_date: '2026-12-32' }, { amount: '0' }, { amount: '1.121' }, { receipt_url: 'javascript:alert(1)' }]) {
        assert.equal(sheetSchema.safeParse({ ...submit, expenses: [{ ...expenses[0], ...row }] }).success, false);
    }
    assert.equal(sheetSchema.safeParse({ ...submit, expenses: [] }).success, false);
});

test('monthly claim constraints preserve individual history and prevent duplicate or empty submissions', async () => {
    const db = new PGlite();
    try {
        await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
            CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
            CREATE TABLE organizations (id uuid PRIMARY KEY); CREATE TABLE users (id uuid PRIMARY KEY);
            CREATE TABLE properties (id uuid PRIMARY KEY);
            CREATE TABLE organization_memberships (organization_id uuid, user_id uuid, is_active boolean);`);
        for (const migration of ['20261207000003_reimbursements.sql', '20261208000006_monthly_reimbursement_claims.sql']) {
            await db.exec(await readFile(new URL(`../../supabase/migrations/${migration}`, import.meta.url), 'utf8'));
        }
        await db.query('INSERT INTO organizations VALUES ($1)', [org]);
        await db.query('INSERT INTO users VALUES ($1), ($2)', [requester, manager]);
        await db.query("INSERT INTO reimbursements (organization_id, requester_id, title, amount) VALUES ($1,$2,'Earlier expense',50)", [org, requester]);
        const insert = `INSERT INTO reimbursement_monthly_claims (organization_id, requester_id, month, expenses)
            VALUES ($1,$2,'2026-12-01',$3) RETURNING status`;
        assert.equal((await db.query(insert, [org, requester, JSON.stringify(expenses)])).rows[0].status, 'draft');
        await assert.rejects(db.query(insert, [org, requester, '[]']), { code: '23505' });
        await assert.rejects(db.exec("UPDATE reimbursement_monthly_claims SET expenses='[]',status='submitted',submitted_at=now()"), { code: '23514' });
        assert.equal((await db.query('SELECT title, status FROM reimbursements')).rows[0].status, 'submitted');
        await db.exec('SET ROLE authenticated');
        await assert.rejects(db.exec('SELECT * FROM reimbursement_monthly_claims'), { code: '42501' });
        await db.exec('RESET ROLE; SET ROLE service_role');
        assert.equal((await db.query('SELECT status FROM reimbursement_monthly_claims')).rows[0].status, 'draft');
    } finally { await db.close(); }
});

test('a saved draft restores its expenses and private bill, then the assigned manager reviews the whole claim', async () => {
    let stored;
    const billId = id(8);
    const billPath = `${org}/${requester}/reimbursements/${billId}.pdf`;
    const withBill = [{ ...expenses[0], bill_upload_id: billId }, expenses[1]];
    const employee = { reporting_manager_id: manager, alternate_manager_id: null };
    const { GET, POST, PATCH } = loadTs('app/api/reimbursements/monthly/route.ts', {
        '@/backend/lib/supabase/admin': { supabaseAdmin: createClient('https://db.example.test', 'unused', { global: { fetch: async (input, init) => {
            const url = new URL(input);
            if (url.pathname.endsWith('/reimbursement_claim_visibility')) return Response.json([]);
            if (url.pathname.endsWith('/employee_profiles')) return Response.json([employee]);
            if (url.pathname.endsWith('/properties')) return Response.json([{ id: property, name: 'Test Site' }]);
            if (url.pathname.endsWith('/petty_cash_uploads')) {
                assert.equal(url.searchParams.get('organization_id'), `eq.${org}`);
                assert.equal(url.searchParams.get('uploaded_by'), `eq.${requester}`);
                assert.match(url.searchParams.get('storage_path'), /\/reimbursements\//);
                return Response.json(url.searchParams.get('id').includes(billId)
                    ? [{ id: billId, storage_path: billPath, file_name: 'travel.pdf', file_type: 'application/pdf' }] : []);
            }
            if (url.pathname.includes('/storage/v1/')) {
                assert.ok(url.pathname.endsWith(billPath));
                return new Response('private bill bytes', { headers: { 'Content-Type': 'application/pdf' } });
            }
            const payload = init.body && JSON.parse(init.body);
            if (init.method === 'POST') {
                if (stored) return Response.json({ code: '23505', message: 'Duplicate claim month' }, { status: 409 });
                stored = { ...payload, id: claimId, revision: 1 };
                return Response.json(stored);
            }
            const matches = stored && [...url.searchParams].every(([key, filter]) => {
                if (filter.startsWith('eq.')) return String(stored[key]) === filter.slice(3);
                if (filter.startsWith('neq.')) return String(stored[key]) !== filter.slice(4);
                return true;
            });
            if (!matches) return Response.json([]);
            if (init.method === 'PATCH') stored = { ...stored, ...payload };
            return Response.json([stored]);
        } } }) },
        '@/backend/lib/pettyCash/access': {
            readOrgId: () => org,
            isPettyCashAccessError: value => value instanceof NextResponse,
            resolvePettyCashAccess: async request => ({ user: { id: request.headers.get('actor') }, organizationId: org,
                isAdmin: false, canDisburse: request.headers.get('actor') === finance, propertyIds: [property], roles: [] }),
            resolvePettyCashAccessForUser: async () => ({ roles: ['staff'] }),
        },
    });
    const call = (handler, method, actor, payload, query = '') => handler(new NextRequest(`https://example.test/api/reimbursements/monthly${query}`, {
        method, headers: { actor }, body: payload ? JSON.stringify(payload) : undefined,
    }));
    const save = (action, revision, rows = withBill) => call(POST, 'POST', requester, { action, month: '2026-12', revision, expenses: rows });
    const inbox = async actor => (await (await call(GET, 'GET', actor, undefined, '?tab=team')).json()).claims;
    const decide = (actor, action, revision) => call(PATCH, 'PATCH', actor, { id: claimId, action, revision });
    const openBill = actor => call(GET, 'GET', actor, undefined, `?claim_id=${claimId}&bill_id=${billId}`);

    assert.equal((await save('save', null, [{ ...expenses[0], receipt_url: 'https://example.test/new-bill' }])).status, 400);
    assert.equal((await save('save', null, [{ ...expenses[0], bill_upload_id: id(9) }])).status, 400);
    assert.equal((await save('save', null)).status, 200);
    assert.deepEqual(await inbox(manager), []);
    const restored = (await (await call(GET, 'GET', requester, undefined, '?month=2026-12')).json()).claims[0].expenses;
    assert.deepEqual(restored, [{ ...withBill[0], bill_file_name: 'travel.pdf' }, expenses[1]]);
    assert.equal((await openBill(manager)).status, 404);
    assert.equal(await (await openBill(requester)).text(), 'private bill bytes');
    employee.reporting_manager_id = null;
    assert.equal((await save('submit', 1)).status, 422);
    assert.equal(stored.status, 'draft');
    employee.reporting_manager_id = manager;
    assert.equal((await save('submit', 1)).status, 200);
    assert.equal((await save('submit', 1)).status, 409);
    assert.equal((await save('save', 2)).status, 409);
    assert.equal((await save('submit', null)).status, 409);
    assert.deepEqual(await inbox(unrelated), []);
    assert.deepEqual((await inbox(manager))[0].expenses, restored);
    assert.equal((await openBill(unrelated)).status, 404);
    assert.equal((await openBill(finance)).status, 404);
    assert.equal((await openBill(manager)).status, 200);
    assert.equal((await decide(unrelated, 'approve', 2)).status, 404);
    assert.equal((await decide(manager, 'approve', 2)).status, 200);
    assert.equal((await openBill(finance)).status, 200);
    assert.equal((await decide(manager, 'mark_paid', 3)).status, 404);
    assert.equal((await decide(finance, 'mark_paid', 3)).status, 200);
    assert.equal(stored.status, 'paid');
});
