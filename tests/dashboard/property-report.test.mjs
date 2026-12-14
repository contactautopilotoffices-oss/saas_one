import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { loadTs } from '../petty-cash/load-ts.mjs';

function fixture() {
    const properties = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(id => ({
        id, name: id, organization_id: id === 'D' ? 'other' : 'org',
        is_active: id !== 'F', deleted_at: id === 'G' ? '2026-11-01' : null,
    }));
    const db = {
        properties,
        organizations: [{ id: 'org', name: 'Organisation' }],
        organization_memberships: [
            { user_id: 'manager', organization_id: 'org', role: 'org_admin' },
            { user_id: 'sher', organization_id: 'org', role: 'property_admin' },
        ],
        property_memberships: properties.map(({ id }) => ({
            user_id: 'sher', property_id: id, role: id === 'C' ? 'tenant' : 'property_admin', is_active: id !== 'E',
        })),
        tickets: properties.map(({ id }) => ({ id: 'ticket-' + id, property_id: id, created_at: '2026-12-01T12:00:00Z', status: 'open' })),
    };
    let userId = 'sher';
    const client = createClient('https://fixture.invalid', 'fixture-key', { global: {
        fetch: async (input, init) => {
            const url = new URL(input);
            let rows = db[url.pathname.split('/').at(-1)] || [];
            for (const [key, value] of url.searchParams) {
                if (value.startsWith('eq.')) rows = rows.filter(r => r[key] === value.slice(3));
                if (value.startsWith('in.(')) rows = rows.filter(r => value.slice(4, -1).split(',').includes(r[key]));
                if (value === 'is.null') rows = rows.filter(r => r[key] == null);
            }
            return init.method === 'HEAD' ? new Response(null, { headers: { 'content-range': '*/' + rows.length } }) : Response.json(rows);
        },
    } });
    const mocks = {
        '@/backend/lib/supabase/admin': { supabaseAdmin: client },
        '@/frontend/utils/supabase/server': { createClient: () => ({
            auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null } }) },
        }) },
    };
    const report = loadTs('app/api/reports/property-overview/route.ts', mocks).GET;
    const records = loadTs('app/api/reports/property-overview/records/route.ts', mocks).GET;
    const request = query => new Request('https://fixture.invalid/?from=2026-12-01&to=2026-12-01&' + query);
    return {
        db, signIn: id => { userId = id; },
        report: (query = 'propertyId=all') => report(request(query)),
        records: (query = 'propertyId=all') => records(request('module=tickets&' + query)),
    };
}

test('All Properties totals, comparison and ticket records use the same active assignments across organisations', async () => {
    const f = fixture();
    const report = await (await f.report()).json();
    assert.deepEqual(report.properties.map(p => p.id), ['A', 'B', 'D']);
    assert.equal(report.sections.tickets.total, 3);
    assert.deepEqual(Object.keys(report.comparative.values), ['A', 'B', 'D']);
    const records = await (await f.records()).json();
    assert.equal(records.total, 3);
    assert.deepEqual(records.rows.map(row => row[records.columns.indexOf('Property')]), ['A', 'B', 'D']);
    assert.deepEqual((await (await f.records('propertyId=all&onlyProperty=B')).json()).links, ['/tickets/ticket-B']);
    assert.equal((await f.records('propertyId=all&onlyProperty=C')).status, 403);
    assert.equal((await (await f.report('propertyId=B')).json()).sections.tickets.total, 1);
});

test('org reports and warm caches respect the current caller and membership changes', async () => {
    const f = fixture();
    f.signIn('manager');
    const full = await (await f.report('orgId=org')).json();
    assert.deepEqual(full.properties.map(p => p.id), ['A', 'B', 'C', 'E']);
    f.signIn('sher');
    assert.equal((await (await f.report('orgId=org')).json()).sections.tickets.total, 2);
    await f.report();
    f.db.property_memberships.find(m => m.property_id === 'B').is_active = false;
    assert.deepEqual((await (await f.report()).json()).properties.map(p => p.id), ['A', 'D']);
    for (const endpoint of [f.report, f.records]) {
        f.signIn('unassigned');
        assert.equal((await endpoint()).status, 403);
        f.signIn(null);
        assert.equal((await endpoint()).status, 401);
    }
});
