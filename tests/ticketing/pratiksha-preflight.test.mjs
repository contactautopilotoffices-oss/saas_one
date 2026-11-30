import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from '../petty-cash/load-ts.mjs';

function readiness(status, properties) {
    const supabaseAdmin = { from(table) {
        const result = table === 'oem_agents'
            ? { data: { status }, error: null }
            : { data: table === 'pratiksha_property_config' ? properties : [], error: null };
        const query = {
            select() { return query; }, eq() { return query; }, in() { return query; },
            limit() { return Promise.resolve(result); }, maybeSingle() { return Promise.resolve(result); },
            then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
        };
        return query;
    } };
    return loadTs('backend/lib/agents/preflight.ts', {
        '@/backend/lib/supabase/admin': { supabaseAdmin },
        '@/backend/lib/agents/plan': { bindTools() { return []; } },
        '@/backend/lib/ira/procurement/delivery': { resolveDelivery() { throw Error('Email delivery must not be checked for Pratiksha'); } },
    }).preflight('org', 'pratiksha');
}

test('Pratiksha readiness follows lifecycle and property controls without email prerequisites', async () => {
    const previous = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'test-secret';
    try {
        const paused = await readiness('paused', []);
        assert.equal(paused.canRun, false);
        assert.equal(paused.checks.filter(check => check.state === 'blocking').map(check => check.key).join(','), 'status,properties');

        const shadow = await readiness('shadow', [{ mode: 'review', push_enabled: false }]);
        assert.equal(shadow.canRun, true);
        assert.equal(shadow.canSend, false);
        assert.ok(shadow.checks.every(check => !['recipients', 'send_flag', 'reply'].includes(check.key)));

        const live = await readiness('live', [{ mode: 'live', push_enabled: true }]);
        assert.equal(live.canRun, true);
        assert.equal(live.canSend, true);
    } finally {
        if (previous === undefined) delete process.env.CRON_SECRET;
        else process.env.CRON_SECRET = previous;
    }
});
