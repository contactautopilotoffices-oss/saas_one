import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const phone = '11111111-1111-4111-8111-111111111111';
const laptop = '22222222-2222-4222-8222-222222222222';

async function load(path, imports, globals = {}) {
    const source = await readFile(new URL(path, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
    const exports = {};
    runInNewContext(outputText, { exports, require: name => imports[name], ...globals });
    return exports;
}

test('push changes follow the authenticated account and affect only the current device', async () => {
    let signedIn = 'tech';
    let failRegistration = false;
    const registrations = new Map([
        ['old-token', { user_id: 'hr', browser: phone, is_active: true }],
        ['phone-token', { user_id: 'hr', browser: phone, is_active: true }],
        ['laptop-token', { user_id: 'hr', browser: laptop, is_active: true }],
    ]);
    const route = await load('../../app/api/push-tokens/route.ts', {
        'next/server': require('next/server'),
        '@/frontend/utils/supabase/server': { createClient: async () => ({
            auth: { getUser: async () => ({ data: { user: signedIn ? { id: signedIn } : null } }) },
        }) },
        '@/backend/lib/supabase/admin': { supabaseAdmin: { from: () => ({
            update(values) {
                const matches = [];
                const query = {
                    eq(field, value) { matches.push(row => row[field] === value); return query; },
                    neq(field, value) { matches.push(row => row[field] !== value); return query; },
                    then(resolve) {
                        for (const [token, row] of registrations) {
                            if (matches.every(match => match({ ...row, token }))) Object.assign(row, values);
                        }
                        resolve({ error: null });
                    },
                };
                return query;
            },
            async upsert(row) {
                if (failRegistration) return { error: { message: 'registration unavailable' } };
                registrations.set(row.token, row);
                return { error: null };
            },
        }) } },
    });
    const request = (method, userId, token) => new Request('https://example.test/api/push-tokens', {
        method, body: JSON.stringify({ user_id: userId, browser: phone, token }),
    });
    const active = () => [...registrations].filter(([, row]) => row.is_active).map(([token, row]) => [token, row.user_id]);

    assert.equal((await route.POST(request('POST', 'hr', 'phone-token'))).status, 409);
    assert.equal((await route.POST(request('POST', 'tech', 'phone-token'))).status, 200);
    assert.deepEqual(active(), [['phone-token', 'tech'], ['laptop-token', 'hr']]);
    assert.equal((await route.POST(request('POST', 'tech', 'rotated-token'))).status, 200);
    assert.equal((await route.POST(request('POST', 'tech', null))).status, 200);
    assert.deepEqual(active(), [['phone-token', 'tech'], ['laptop-token', 'hr'], ['rotated-token', 'tech']]);
    assert.equal((await route.DELETE(request('DELETE', 'tech'))).status, 200);
    assert.deepEqual(active(), [['laptop-token', 'hr']]);

    signedIn = 'hr';
    assert.equal((await route.POST(request('POST', 'hr', 'phone-token'))).status, 200);
    signedIn = 'tech';
    assert.equal((await route.POST(request('POST', 'tech', null))).status, 200);
    assert.deepEqual(active(), [['laptop-token', 'hr']]);
    signedIn = 'hr';
    assert.equal((await route.POST(request('POST', 'hr', 'phone-token'))).status, 200);
    signedIn = 'tech';
    failRegistration = true;
    assert.equal((await route.POST(request('POST', 'tech', 'phone-token'))).status, 500);
    assert.deepEqual(active(), [['laptop-token', 'hr']]);
    signedIn = null;
    assert.equal((await route.POST(request('POST', 'hr', 'phone-token'))).status, 401);
    assert.deepEqual(active(), [['laptop-token', 'hr']]);
});

test('a token arriving after an account switch does not register the old account', async () => {
    let user = { id: 'hr' };
    let cleanup;
    let completeOldRequest;
    const updates = [];
    const { useFCM } = await load('../../frontend/hooks/useFCM.ts', {
        react: { useEffect: effect => { cleanup = effect(); } },
        '@/frontend/context/AuthContext': { useAuth: () => ({ user }) },
        '@/frontend/lib/firebase': { requestForToken: () => user.id === 'hr'
            ? new Promise(resolve => { completeOldRequest = resolve; }) : Promise.resolve('tech-token') },
        '@/frontend/lib/push-registration': {
            pushBrowserId: () => phone, withPushRegistrationLock: operation => operation(),
            updateBrowserPush: async (...args) => { updates.push(args); },
        },
    }, { document: { addEventListener() {}, removeEventListener() {} } });

    useFCM();
    cleanup();
    user = { id: 'tech' };
    useFCM();
    completeOldRequest('hr-token');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(updates, [['tech', phone, 'tech-token']]);
    cleanup();
});

test('background FCM sync waits for permission without opening a prompt', async () => {
    const permission = { permission: 'default', requestPermission: () => assert.fail('unexpected background prompt') };
    let registrations = 0;
    const { requestForToken } = await load('../../frontend/lib/firebase.ts', {
        'firebase/app': { getApps: () => [], initializeApp: () => ({}) },
        'firebase/messaging': { getMessaging: () => ({}), getToken: async () => 'token' },
    }, {
        process: { env: { NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'test', NEXT_PUBLIC_FIREBASE_API_KEY: 'test' } },
        window: {}, Notification: permission,
        navigator: { serviceWorker: { register: async () => { registrations++; }, ready: Promise.resolve({}) } },
    });
    assert.equal(await requestForToken(), null);
    permission.permission = 'denied';
    assert.equal(await requestForToken(), null);
    assert.equal(registrations, 0);
    permission.permission = 'granted';
    assert.equal(await requestForToken(), 'token');
    assert.equal(registrations, 1);
});
