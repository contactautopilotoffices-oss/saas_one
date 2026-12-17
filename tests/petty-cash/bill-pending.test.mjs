import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, id, paid, call, evidence } from './database.mjs';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const LATER_MIGRATIONS = [
    '20261007000001_petty_cash_omnichannel.sql',
    '20261007000002_petty_cash_push_notifications.sql',
    '20261013000001_petty_cash_duplicate_utr_prevention.sql',
    '20261013000002_petty_cash_disbursement_no_proof_required.sql',
    '20261029000001_petty_cash_enhancements.sql',
    '20261030000001_petty_cash_audit_fixes.sql',
    '20261030000002_petty_cash_cancel_after_payout.sql',
    '20261113000005_petty_cash_chat_proof_no_bill.sql',
    '20261116000001_petty_cash_edit_and_withdraw_pending.sql',
    '20261217000002_petty_cash_bill_pending.sql',
];

async function setupDb() {
    const db = await setup();
    await db.exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text;
     CREATE TABLE IF NOT EXISTS event_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_type text,entity_id uuid,payload jsonb,status text DEFAULT 'pending',retry_count int DEFAULT 0,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());`);
    for (const file of LATER_MIGRATIONS) {
        await db.exec(await readFile(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8'));
    }
    return db;
}

const expense = (db, r, extra = {}) => call(db, 'pc_expense', [id(11), r.id, {
    idempotency_key: randomUUID(),
    amount: 80,
    description: 'Diwali sweets',
    category: 'Food & Beverages',
    vendor: 'Ladoo Samrat',
    expense_date: new Date().toISOString().slice(0, 10),
    payment_mode: 'Cash',
    ...extra
}]);

const allowBillPending = (db, req, on = true) => db.query('UPDATE properties SET petty_cash_allow_bill_pending = $2 WHERE id = (SELECT property_id FROM petty_cash_requests WHERE id = $1)', [req.id, on]);

async function withLowLimit(db, req) {
    // Bill limit below the amount, so a bill would normally be required.
    await db.query('UPDATE properties SET petty_cash_proof_threshold = 50 WHERE id = (SELECT property_id FROM petty_cash_requests WHERE id = $1)', [req.id]);
}

test('without bill pending, an expense over the bill limit still needs a bill', async () => {
    const db = await setupDb();
    const req = await paid(db);
    await withLowLimit(db, req);
    await assert.rejects(expense(db, req, { no_bill_reason: 'Vendor will send the bill later' }), /Proof \/ bill is required/);
});

test('bill pending saves over the limit with no reason, blocks accept, then Add bill clears it', async () => {
    const db = await setupDb();
    const req = await paid(db);
    await withLowLimit(db, req);
    await allowBillPending(db, req);

    const exp = await expense(db, req, { bill_pending: true });
    assert.equal(exp.bill_pending, true);
    assert.equal(exp.review_status, 'pending');

    // Accounts cannot accept it yet
    await assert.rejects(call(db, 'pc_review_expense', [id(14), exp.id, 'accepted', '']), /Bill is still pending/);

    // Someone else cannot add the bill
    const otherUpload = await evidence(db, 16);
    await assert.rejects(call(db, 'pc_add_bill', [id(16), exp.id, { documents: [{ upload_id: otherUpload }] }]), /Forbidden/);

    // An empty bill list is refused
    await assert.rejects(call(db, 'pc_add_bill', [id(11), exp.id, { documents: [] }]), /Attach the bill first/);

    const upload = await evidence(db, 11);
    const done = await call(db, 'pc_add_bill', [id(11), exp.id, { documents: [{ upload_id: upload }] }]);
    assert.equal(done.bill_pending, false);
    assert.ok(done.bill_added_at);

    const docs = (await db.query('SELECT * FROM petty_cash_documents WHERE expense_id = $1', [exp.id])).rows;
    assert.equal(docs.length, 1);
    const act = (await db.query(`SELECT * FROM petty_cash_activity WHERE request_id = $1 AND action = 'bill_added'`, [req.id])).rows;
    assert.equal(act.length, 1);

    // Cash is not deducted twice
    const debits = (await db.query(`SELECT * FROM petty_cash_wallet_entries WHERE expense_id = $1 AND kind = 'debit'`, [exp.id])).rows;
    assert.equal(debits.length, 1);

    const accepted = await call(db, 'pc_review_expense', [id(14), exp.id, 'accepted', '']);
    assert.equal(accepted.review_status, 'accepted');

    // Adding a bill again is refused
    await assert.rejects(call(db, 'pc_add_bill', [id(11), exp.id, { documents: [{ upload_id: upload }] }]), /not waiting for a bill/);
});

test('a rejected bill-pending expense goes back to pending review when the bill is added', async () => {
    const db = await setupDb();
    const req = await paid(db);
    await allowBillPending(db, req);
    const exp = await expense(db, req, { bill_pending: true });
    const rejected = await call(db, 'pc_review_expense', [id(14), exp.id, 'rejected', 'Bill needed']);
    assert.equal(rejected.review_status, 'rejected');

    const upload = await evidence(db, 11);
    const done = await call(db, 'pc_add_bill', [id(11), exp.id, { documents: [{ upload_id: upload }] }]);
    assert.equal(done.review_status, 'pending');
    assert.equal(done.review_remarks, null);
    assert.equal(done.bill_pending, false);
});

test('bill_pending is ignored when a bill is attached at save time', async () => {
    const db = await setupDb();
    const req = await paid(db);
    const upload = await evidence(db, 11);
    const exp = await expense(db, req, { bill_pending: true, documents: [{ upload_id: upload }] });
    assert.equal(exp.bill_pending, false);
});

test('bill pending is refused when the property switch is off (the default)', async () => {
    const db = await setupDb();
    const req = await paid(db);
    await withLowLimit(db, req);
    await assert.rejects(expense(db, req, { bill_pending: true }), /not turned on for this property/);
});

test('turning the switch off later still lets an existing bill-pending expense take its bill', async () => {
    const db = await setupDb();
    const req = await paid(db);
    await allowBillPending(db, req);
    const exp = await expense(db, req, { bill_pending: true });
    await allowBillPending(db, req, false);
    const upload = await evidence(db, 11);
    const done = await call(db, 'pc_add_bill', [id(11), exp.id, { documents: [{ upload_id: upload }] }]);
    assert.equal(done.bill_pending, false);
});
