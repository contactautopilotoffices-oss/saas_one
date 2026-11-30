import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { requestWalletTotals, walletTotalsByRequester } from '../../backend/lib/pettyCash/wallet.ts';

const org = '11111111-1111-4111-8111-111111111111';
const requesterA = '22222222-2222-4222-8222-222222222222';
const requesterB = '33333333-3333-4333-8333-333333333333';
const reqNew = '44444444-4444-4444-8444-444444444444';
const reqPaid = '55555555-5555-4555-8555-555555555555';

test('walletTotalsByRequester computes current wallet balance across requests per requester', () => {
    const totals = walletTotalsByRequester([
        { requester_id: requesterA, kind: 'credit', amount: 15000 },
        { requester_id: requesterA, kind: 'debit', amount: 12511 },
        { requester_id: requesterA, kind: 'reversal', amount: 500 },
        { requester_id: requesterA, kind: 'return', amount: 489 },
        { requester_id: requesterB, kind: 'credit', amount: 10000 },
        { requester_id: requesterB, kind: 'debit', amount: 10000 },
    ]);

    assert.deepEqual(totals[requesterA], { received: 15000, spent: 12011, returned: 489, balance: 2500 });
    assert.deepEqual(totals[requesterB], { received: 10000, spent: 10000, returned: 0, balance: 0 });
});

function createDb(tables) {
    return {
        rpc(fn) {
            const rows = tables[fn] || [];
            const query = {
                select() { return query; },
                eq(k, v) { return filterRows(r => r[k] === v); },
                in(k, vals) { return filterRows(r => vals.includes(r[k])); },
                or() { return query; },
                order() { return query; },
                range() { return query; },
                then(resolve) {
                    return Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve);
                },
            };
            function filterRows(pred) {
                const filtered = rows.filter(pred);
                const q2 = { ...query, eq: (k, v) => filterArr(filtered, r => r[k] === v), order: () => q2, range: () => q2, then: res => Promise.resolve({ data: filtered, error: null, count: filtered.length }).then(res) };
                return q2;
            }
            function filterArr(arr, pred) {
                const filtered = arr.filter(pred);
                const q3 = { ...query, eq: (k, v) => filterArr(filtered, r => r[k] === v), order: () => q3, range: () => q3, then: res => Promise.resolve({ data: filtered, error: null, count: filtered.length }).then(res) };
                return q3;
            }
            return query;
        },
        from(table) {
            let rows = tables[table] || [];
            const query = {
                select() { return query; },
                eq(k, v) { rows = rows.filter(r => r[k] === v); return query; },
                in(k, vals) { rows = rows.filter(r => vals.includes(r[k])); return query; },
                or() { return query; },
                limit() { return query; },
                order() { return query; },
                maybeSingle: async () => ({ data: rows[0] || null, error: null }),
                then: resolve => Promise.resolve({ data: rows, error: null }).then(resolve),
            };
            return query;
        },
    };
}

function loadRoute(path, tables, singleReq = null) {
    const exports = {};
    const admin = createDb(tables);
    const source = readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;

    vm.runInNewContext(compiled, {
        exports,
        console,
        Response,
        require: name => {
            if (name === 'next/server') return { NextResponse: { json: Response.json } };
            if (name.endsWith('/supabase/admin')) return { supabaseAdmin: admin };
            if (name.endsWith('/pettyCash/access')) {
                return {
                    resolvePettyCashAccess: async () => ({ user: { id: 'allocator-1' }, organizationId: org, canDisburse: true }),
                    isPettyCashAccessError: () => false,
                    readOrgId: () => org,
                };
            }
            if (name.endsWith('/pettyCash/api')) {
                return {
                    PC_SELECT: '*',
                    pcError: err => Response.json({ error: err.message }, { status: 500 }),
                    isUuid: () => true,
                    pcRequest: async () => singleReq,
                };
            }
            if (name.endsWith('/pettyCash/wallet')) return { requestWalletTotals, walletTotalsByRequester };
            if (name.endsWith('/pettyCash/actions')) return { applyPettyCashAction: async () => ({ data: null, error: null }) };
            throw new Error(`Unexpected import: ${name}`);
        },
    });
    return exports;
}

test('GET /api/petty-cash/[id] returns requester_wallet across org alongside request wallet', async () => {
    const tables = {
        petty_cash_documents: [],
        petty_cash_activity: [],
        petty_cash_expenses: [],
        petty_cash_settlement_status: [],
        petty_cash_wallet_entries: [
            { organization_id: org, requester_id: requesterA, request_id: reqPaid, kind: 'credit', amount: 15000 },
            { organization_id: org, requester_id: requesterA, request_id: reqPaid, kind: 'debit', amount: 12511 },
        ],
    };
    const route = loadRoute('app/api/petty-cash/[id]/route.ts', tables, {
        id: reqNew,
        organization_id: org,
        requester_id: requesterA,
        status: 'submitted',
    });

    const res = await route.GET({ nextUrl: new URL(`https://app.test/api/petty-cash/${reqNew}?org_id=${org}`) }, { params: Promise.resolve({ id: reqNew }) });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.balance, 0);
    assert.equal(body.requester_wallet.received, 15000);
    assert.equal(body.requester_wallet.spent, 12511);
    assert.equal(body.requester_wallet.balance, 2489);
});

test('GET /api/petty-cash attaches requester_wallet to each request row for allocator visibility', async () => {
    const tables = {
        pc_requests: [
            { id: reqNew, organization_id: org, requester_id: requesterA, assigned_allocator_id: 'allocator-1', status: 'submitted', amount_requested: 5000 },
        ],
        petty_cash_wallet_entries: [
            { organization_id: org, requester_id: requesterA, request_id: reqPaid, kind: 'credit', amount: 15000 },
            { organization_id: org, requester_id: requesterA, request_id: reqPaid, kind: 'debit', amount: 12511 },
        ],
    };
    const route = loadRoute('app/api/petty-cash/route.ts', tables);
    const res = await route.GET({ nextUrl: new URL(`https://app.test/api/petty-cash?tab=allocations&org_id=${org}`) });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(body.requests.length, 1);
    assert.equal(body.requests[0].requester_wallet.balance, 2489);
});

test('GET /api/petty-cash search includes requester_id and property_id matched by name', async () => {
    let capturedOr = '';
    const tables = {
        users: [{ id: requesterA, full_name: 'Irfan Mulla', email: 'irfan@example.test' }],
        properties: [{ id: 'prop-1', organization_id: org, name: 'RUPA SOLITAIRE', code: 'PROP-007' }],
        pc_requests: [{ id: reqNew, organization_id: org, requester_id: requesterA, assigned_allocator_id: 'allocator-1', status: 'submitted', amount_requested: 5000 }],
        petty_cash_wallet_entries: [],
    };
    const db = createDb(tables);
    const origRpc = db.rpc.bind(db);
    db.rpc = (fn) => {
        const q = origRpc(fn);
        const origOr = q.or.bind(q);
        q.or = (expr) => { capturedOr = expr; return origOr(expr); };
        return q;
    };
    const exports = {};
    const source = readFileSync(new URL('../../app/api/petty-cash/route.ts', import.meta.url), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(compiled, {
        exports, console, Response,
        require: name => {
            if (name === 'next/server') return { NextResponse: { json: Response.json } };
            if (name.endsWith('/supabase/admin')) return { supabaseAdmin: db };
            if (name.endsWith('/pettyCash/access')) return { resolvePettyCashAccess: async () => ({ user: { id: 'allocator-1' }, organizationId: org, canDisburse: true }), isPettyCashAccessError: () => false, readOrgId: () => org };
            if (name.endsWith('/pettyCash/api')) return { PC_SELECT: '*', pcError: err => Response.json({ error: err.message }, { status: 500 }), isUuid: () => true };
            if (name.endsWith('/pettyCash/wallet')) return { requestWalletTotals, walletTotalsByRequester };
            throw new Error(`Unexpected import: ${name}`);
        },
    });

    const res = await exports.GET({ nextUrl: new URL(`https://app.test/api/petty-cash?tab=all&search=Irfan&org_id=${org}`) });
    assert.equal(res.status, 200);
    assert.match(capturedOr, new RegExp(`requester_id\\.in\\.\\(${requesterA}\\)`));
    assert.match(capturedOr, /property_id\.in\.\(prop-1\)/);
});
