import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createClient } from '@supabase/supabase-js';
import next from 'next/server.js';
import ts from 'typescript';

const source = readFileSync(new URL('../../app/api/admin/organizations/[orgId]/route.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const orgId = '00000000-0000-4000-8000-000000000001';
const userId = '00000000-0000-4000-8000-000000000002';
const templates = { petty_cash_submitted: { campaign_name: 'pc_action_required_v1', params: ['user_name'], confirmed_live: true } };

async function save({ master = false, role, activeOrg = orgId } = {}) {
    const writes = [];
    const supabaseAdmin = createClient('https://example.test', 'unused', {
        global: { fetch: async (input, init) => {
            const url = new URL(input);
            if (url.pathname.endsWith('/users')) {
                if (url.searchParams.get('select').includes('is_super_admin')) {
                    return Response.json({ code: '42703', message: 'column users.is_super_admin does not exist' }, { status: 400 });
                }
                assert.equal(url.searchParams.get('id'), `eq.${userId}`);
                return Response.json([{ is_master_admin: master }]);
            }
            if (url.pathname.endsWith('/organization_memberships')) {
                assert.equal(url.searchParams.get('user_id'), `eq.${userId}`);
                return Response.json(role && url.searchParams.get('organization_id') === `eq.${activeOrg}` ? [{ role }] : []);
            }
            assert.equal(url.pathname, '/rest/v1/organization_settings');
            assert.equal(init.method, 'POST');
            assert.equal(url.searchParams.get('on_conflict'), 'organization_id');
            const body = JSON.parse(init.body);
            writes.push(body);
            return Response.json(body);
        } },
    });
    const imports = {
        'next/server': next,
        '@/backend/lib/supabase/admin': { supabaseAdmin },
        '@/frontend/utils/supabase/server': { createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: userId } } }) } }) },
    };
    const exports = {};
    runInNewContext(outputText, { exports, require: name => imports[name] });
    const request = new next.NextRequest(`https://example.test/api/admin/organizations/${orgId}`, {
        method: 'PATCH',
        body: JSON.stringify({ whatsapp_templates: templates }),
    });
    const response = await exports.PATCH(request, { params: Promise.resolve({ orgId }) });
    return { response, writes };
}

for (const [name, caller] of [['master admin without a membership', { master: true }], ['organization super admin', { role: 'org_super_admin' }]]) {
    test(`${name} can save campaign mappings on the live profile schema`, async () => {
        const { response, writes } = await save(caller);
        assert.equal(response.status, 200);
        assert.equal(writes.length, 1);
        assert.equal(writes[0].organization_id, orgId);
        assert.deepEqual(writes[0].whatsapp_templates, templates);
    });
}

test('an admin from another organization cannot update campaign mappings', async () => {
    const { response, writes } = await save({ role: 'org_super_admin', activeOrg: '00000000-0000-4000-8000-000000000003' });
    assert.equal(response.status, 403);
    assert.deepEqual(writes, []);
});
