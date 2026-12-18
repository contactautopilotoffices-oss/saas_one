// Duplicate-bill checks that run on the server when an expense is saved (2026-12-18).
// The file fingerprint is taken from the stored file, so it no longer depends on the bill scan having worked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loadTs } from './load-ts.mjs';

// Values come back from another JS context, so compare them as plain data.
const plain = v => JSON.parse(JSON.stringify(v));
const sha = text => createHash('sha256').update(Buffer.from(text)).digest('hex');
const contains = (value, shape) => Object.entries(shape).every(([k, want]) => Array.isArray(want) ? Array.isArray(value?.[k]) && want.every(w => value[k].includes(w)) : value?.[k] === want);

// A small in-memory stand-in for the Supabase client: only what fraudDetection.ts calls.
function fake({ activity = [], expenses = [], uploads = [], files = {} }) {
    const tables = { petty_cash_activity: activity, petty_cash_expenses: expenses, petty_cash_uploads: uploads };
    const from = name => {
        let rows = [...tables[name]]; let patch = null;
        const done = () => { if (patch) for (const r of rows) Object.assign(r, patch); return { data: rows, error: null }; };
        const b = {
            select: () => b, order: () => b,
            update: p => { patch = p; return b; },
            eq: (col, v) => { rows = rows.filter(r => col === 'metadata->>expense_id' ? r.metadata?.expense_id === v : r[col] === v); return b; },
            in: (col, list) => { rows = rows.filter(r => list.includes(r[col])); return b; },
            not: (col, _op, list) => { rows = rows.filter(r => !list.replace(/[()]/g, '').split(',').includes(r[col])); return b; },
            contains: (col, shape) => { rows = rows.filter(r => contains(r[col], shape)); return b; },
            limit: n => { rows = rows.slice(0, n); return b; },
            maybeSingle: async () => ({ data: rows[0] || null, error: null }),
            then: (ok, bad) => Promise.resolve(done()).then(ok, bad),
        };
        return b;
    };
    const storage = { from: () => ({ download: async path => files[path] === undefined ? { data: null, error: { message: 'missing' } } : { data: new Blob([files[path]]), error: null } }) };
    return loadTs('backend/lib/pettyCash/fraudDetection.ts', { '@/backend/lib/supabase/admin': { supabaseAdmin: { from, storage } } });
}
const saved = (expense_id, hashes, extra = {}) => ({ id: 'a-' + expense_id, organization_id: 'o', request_id: 'r1', action: 'expense_recorded', remark: 'Tea', metadata: { expense_id, ...hashes }, request: { request_no: 'PC-7' }, ...extra });

test('the fingerprint comes from the stored file, for PDFs and unscanned proofs alike', async () => {
    const guard = fake({ uploads: [{ id: 'u1', organization_id: 'o', storage_path: 'p/1.pdf' }, { id: 'u2', organization_id: 'o', storage_path: 'p/2.jpg' }, { id: 'u3', organization_id: 'other', storage_path: 'p/3.jpg' }], files: { 'p/1.pdf': 'bill one', 'p/2.jpg': 'bill two', 'p/3.jpg': 'not ours' } });
    assert.deepEqual(plain(await guard.hashUploads('o', [{ upload_id: 'u1' }, { upload_id: 'u2' }, { upload_id: 'u3' }])).sort(), [sha('bill one'), sha('bill two')].sort());
    assert.deepEqual(plain(await guard.hashUploads('o', [])), []);
    assert.deepEqual(plain(await guard.hashUploads('o', null)), []);
});

test('a file that cannot be read from storage never stops the save', async () => {
    const guard = fake({ uploads: [{ id: 'u1', organization_id: 'o', storage_path: 'gone.jpg' }] });
    assert.deepEqual(plain(await guard.hashUploads('o', [{ upload_id: 'u1' }])), []);
    assert.equal(await guard.findClaimedReceipt('o', []), null);
});

test('the same bill file on a live expense blocks; on a rejected or withdrawn one it does not', async () => {
    const h = sha('bill');
    for (const [review_status, blocked] of [['pending', true], ['accepted', true], ['rejected', false], ['withdrawn', false]]) {
        const guard = fake({ activity: [saved('e1', { file_hashes: [h] })], expenses: [{ id: 'e1', review_status, request: { request_no: 'PC-7' } }] });
        const result = await guard.findClaimedReceipt('o', [h]);
        assert.equal(Boolean(result?.isDuplicate), blocked, review_status);
        if (blocked) assert.match(result.reason, /already claimed and saved in request PC-7/);
    }
});

test('the older single-hash record still blocks, another company or another file does not', async () => {
    const h = sha('bill');
    const data = { activity: [saved('e1', { file_hash: h })], expenses: [{ id: 'e1', review_status: 'pending', request: { request_no: 'PC-7' } }] };
    assert.equal((await fake(data).findClaimedReceipt('o', [h])).isDuplicate, true);
    assert.equal(await fake(data).findClaimedReceipt('another-org', [h]), null);
    assert.equal(await fake(data).findClaimedReceipt('o', [sha('a different bill')]), null);
});

test('a scan that was never saved as an expense is not a claim', async () => {
    const h = sha('bill');
    const guard = fake({ activity: [{ organization_id: 'o', request_id: 'r1', action: 'vision_ocr_scan', metadata: { file_hash: h } }] });
    assert.equal(await guard.findClaimedReceipt('o', [h]), null);
});

test('correcting or adding a bill to an expense does not block against that same expense', async () => {
    const h = sha('bill');
    const data = { activity: [saved('e1', { file_hashes: [h] })], expenses: [{ id: 'e1', review_status: 'pending', request: { request_no: 'PC-7' } }] };
    assert.equal(await fake(data).findClaimedReceipt('o', [h], 'e1'), null);
    assert.equal((await fake(data).findClaimedReceipt('o', [h], 'e2')).isDuplicate, true);
});

test('detectDuplicateExpense still blocks on a file hash (what the scan route calls)', async () => {
    const h = sha('bill');
    const guard = fake({ activity: [saved('e1', { file_hashes: [h] })], expenses: [{ id: 'e1', organization_id: 'o', review_status: 'pending', request: { request_no: 'PC-7' } }] });
    assert.equal((await guard.detectDuplicateExpense({ organizationId: 'o', fileHash: h })).isDuplicate, true);
});

test('what the scan read is matched to the attached file, newest scan first', async () => {
    const h = sha('bill');
    const scan = (file_hash, extra) => ({ request_id: 'r1', action: 'vision_ocr_scan', metadata: { file_hash, ...extra } });
    const guard = fake({ activity: [
        scan(h, { extracted_ref: '634918275530', extracted_amount: 1250, extracted_status: 'SUCCESS' }),
        scan(h, { extracted_ref: 'OLDER', extracted_amount: 1, extracted_status: 'FAILED' }),
        scan(sha('a bill that was removed'), { extracted_ref: '999999999999', extracted_amount: 5 }),
        { request_id: 'another-request', action: 'vision_ocr_scan', metadata: { file_hash: h, extracted_ref: 'ELSEWHERE' } },
    ] });
    assert.deepEqual(plain(await guard.scansOfFiles('r1', [h])), [{ ref: '634918275530', amount: 1250, status: 'SUCCESS' }]);
    assert.deepEqual(plain(await guard.scansOfFiles('r1', [])), []);
});

test('hashes and the note for Accounts are recorded on the expense, keeping what was there', async () => {
    const activity = [saved('e1', { file_hashes: ['old'], bill_pending: false })];
    const guard = fake({ activity });
    await guard.recordReceiptHashes('r1', 'e1', ['new', 'old'], 'Claimed ₹500, but the attached bill shows ₹50.');
    assert.deepEqual(plain(activity[0].metadata.file_hashes), ['old', 'new']);
    assert.equal(activity[0].metadata.bill_pending, false);
    assert.equal(activity[0].metadata.expense_id, 'e1');
    assert.equal(activity[0].metadata.fraud_warning, 'Claimed ₹500, but the attached bill shows ₹50.');
    assert.equal(activity[0].remark, 'Tea [Fraud Guard: Claimed ₹500, but the attached bill shows ₹50.]');
    const untouched = [saved('e2', {})];
    await fake({ activity: untouched }).recordReceiptHashes('r1', 'e2', [], null);
    assert.equal(untouched[0].remark, 'Tea');
});
