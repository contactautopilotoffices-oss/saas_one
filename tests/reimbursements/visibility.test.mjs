import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { NextRequest, NextResponse } from 'next/server.js';
import { loadTs } from '../petty-cash/load-ts.mjs';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [org, viewer, owner, submitted, draft, bill] = Array.from({ length: 6 }, (_, i) => id(i + 1));
const role = (subject, scope) => ({ subject_type: 'role', subject, scope });
const employee = (subject, scope) => ({ subject_type: 'employee', subject, scope });
const access = { organizationId: org, user: { id: viewer }, roles: ['staff', 'accounts'], propertyIds: [], isAdmin: false };
const accessMock = current => ({ readOrgId: () => org, isPettyCashAccessError: value => value instanceof NextResponse, resolvePettyCashAccess: async () => current() });
const base = 'https://fixture.test/api/reimbursements';

test('employee overrides win over roles, and a restrictive role wins a role conflict', () => {
    const { resolveClaimScope } = loadTs('backend/lib/reimbursements/visibility.ts', { '@/backend/lib/supabase/admin': {} });
    assert.equal(resolveClaimScope(access, []), 'assigned');
    assert.equal(resolveClaimScope({ ...access, isAdmin: true }, []), 'all');
    assert.equal(resolveClaimScope(access, [role('staff', 'all')]), 'all');
    assert.equal(resolveClaimScope(access, [role('staff', 'all'), role('accounts', 'assigned')]), 'assigned');
    assert.equal(resolveClaimScope(access, [role('accounts', 'assigned'), employee(viewer, 'all')]), 'all');
    assert.equal(resolveClaimScope({ ...access, isAdmin: true }, [role('accounts', 'all'), employee(viewer, 'assigned')]), 'assigned');
});

test('all-claims scope grants submitted reads without exposing drafts or approval rights', async () => {
    let scope = 'all';
    const claim = { id: submitted, organization_id: org, requester_id: owner, manager_id: null, month: '2026-12-01', status: 'submitted', expenses: [{ bill_upload_id: bill }] };
    const tables = {
        reimbursement_monthly_claims: [claim, { ...claim, id: draft, status: 'draft' }],
        petty_cash_uploads: [{ id: bill, organization_id: org, uploaded_by: owner, storage_path: `${org}/${owner}/reimbursements/${bill}.pdf`, file_name: 'bill.pdf', file_type: 'application/pdf' }],
    };
    const { GET, PATCH } = loadTs('app/api/reimbursements/monthly/route.ts', {
        '@/backend/lib/pettyCash/access': accessMock(() => ({ ...access, roles: ['staff'] })),
        '@/backend/lib/supabase/admin': { supabaseAdmin: {
            from(table) {
                const rows = table === 'reimbursement_claim_visibility' ? [{ ...employee(viewer, scope), organization_id: org }] : tables[table];
                const filters = [];
                const get = () => rows.filter(row => filters.every(filter => filter(row)));
                return {
                    select() { return this; }, order() { return this; }, limit() { return this; },
                    eq(key, value) { filters.push(row => row[key] === value); return this; },
                    neq(key, value) { filters.push(row => row[key] !== value); return this; },
                    in(key, values) { filters.push(row => values.includes(row[key])); return this; },
                    like(key, prefix) { filters.push(row => row[key].startsWith(prefix.slice(0, -1))); return this; },
                    match(values) { for (const [key, value] of Object.entries(values)) this.eq(key, value); return this; },
                    async maybeSingle() { return { data: get()[0] ?? null }; },
                    then(resolve) { resolve({ data: get() }); },
                };
            },
            storage: { from: () => ({ download: async () => ({ data: new Blob(['private bill']) }) }) },
        } },
    });
    const get = query => GET(new NextRequest(`${base}/monthly?${query}`));
    const all = await (await get('tab=all')).json();
    assert.deepEqual(all.claims.map(row => row.id), [submitted]);
    assert.equal(all.claims[0].can_pay, false);
    assert.equal((await get(`claim_id=${submitted}&bill_id=${bill}`)).status, 200);
    assert.equal((await get(`claim_id=${draft}&bill_id=${bill}`)).status, 404);
    const approve = new NextRequest(`${base}/monthly`, { method: 'PATCH', body: JSON.stringify({ id: submitted, action: 'approve', revision: 1 }) });
    assert.equal((await PATCH(approve)).status, 404);
    scope = 'assigned';
    assert.equal((await get('tab=all')).status, 403);
    assert.equal((await get(`claim_id=${submitted}&bill_id=${bill}`)).status, 404);
});

test('visibility settings require an Org Super Admin and reject employees outside the organization', async () => {
    let administrator = false;
    const writes = [];
    const deleted = [];
    const existing = role('ops_super_admin', 'all');
    const { PUT } = loadTs('app/api/reimbursements/visibility/route.ts', {
        '@/backend/lib/pettyCash/access': accessMock(() => ({ ...access, isAdmin: true, isOrganizationSuperAdmin: administrator })),
        '@/backend/lib/reimbursements/people': { eligibleReimbursementPeople: async () => ({ people: [{ id: owner, roles: ['staff'] }] }) },
        '@/backend/lib/supabase/admin': { supabaseAdmin: { from: () => ({
            select() { return this; }, match(key) { this.key = key; return this; },
            async maybeSingle() { return { data: this.key.subject === existing.subject ? existing : null }; },
            async upsert(value) { writes.push(value); return {}; },
            delete() { return { match: async key => { deleted.push(key); return {}; } }; },
        }) } },
    });
    const put = rule => PUT(new NextRequest(`${base}/visibility`, { method: 'PUT', body: JSON.stringify(rule) }));
    assert.equal((await put(role('staff', 'all'))).status, 403);
    administrator = true;
    assert.equal((await put(employee(viewer, 'all'))).status, 400);
    assert.equal((await put(employee(owner, 'assigned'))).status, 200);
    assert.equal((await put(role('ops_super_admin', 'assigned'))).status, 200);
    assert.equal((await put(role('ops_super_admin', null))).status, 200);
    assert.equal(writes.length, 2);
    assert.equal(writes[0].organization_id, org);
    assert.equal(writes[0].subject, owner);
    assert.equal(deleted.length, 1);
    assert.equal(deleted[0].organization_id, org);
    assert.equal(deleted[0].subject_type, 'role');
    assert.equal(deleted[0].subject, 'ops_super_admin');
});

test('legacy direct database reads are limited to the employee’s own claims', async () => {
    const db = new PGlite();
    try {
        await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
            CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT current_setting(''app.actor'')::uuid';
            CREATE TABLE organizations (id uuid PRIMARY KEY); CREATE TABLE users (id uuid PRIMARY KEY); CREATE TABLE properties (id uuid PRIMARY KEY);
            CREATE TABLE organization_memberships (organization_id uuid, user_id uuid, is_active boolean);`);
        for (const name of ['20261207000003_reimbursements.sql', '20261210000002_reimbursement_claim_visibility.sql']) {
            await db.exec(await readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8'));
        }
        await db.query('INSERT INTO organizations VALUES ($1)', [org]);
        await db.query('INSERT INTO users VALUES ($1), ($2)', [owner, viewer]);
        await db.query('INSERT INTO organization_memberships VALUES ($1, $2, true)', [org, viewer]);
        await db.query("INSERT INTO reimbursements (organization_id, requester_id, title, amount) VALUES ($1,$2,'Owners claim',1), ($1,$3,'Viewers claim',1)", [org, owner, viewer]);
        await db.exec('GRANT SELECT ON reimbursements TO authenticated; GRANT USAGE ON SCHEMA auth TO authenticated; SET ROLE authenticated;');
        await db.query("SELECT set_config('app.actor', $1, false)", [viewer]);
        assert.deepEqual((await db.query('SELECT requester_id FROM reimbursements')).rows.map(row => row.requester_id), [viewer]);
        await assert.rejects(db.exec('SELECT * FROM reimbursement_claim_visibility'), { code: '42501' });
    } finally { await db.close(); }
});
