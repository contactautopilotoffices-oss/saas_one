// Expense rules changed on 2026-12-18 (owner): a UPI expense can be saved without its UTR (Bank Transfer, Company Card
// and Other still need a reference), and a bill dated before the request can be recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, id, paid, call } from './database.mjs';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const BEFORE = [
    '20261007000001_petty_cash_omnichannel.sql', '20261007000002_petty_cash_push_notifications.sql',
    '20261013000001_petty_cash_duplicate_utr_prevention.sql', '20261013000002_petty_cash_disbursement_no_proof_required.sql',
    '20261029000001_petty_cash_enhancements.sql', '20261030000001_petty_cash_audit_fixes.sql',
    '20261030000002_petty_cash_cancel_after_payout.sql', '20261113000005_petty_cash_chat_proof_no_bill.sql',
    '20261116000001_petty_cash_edit_and_withdraw_pending.sql', '20261217000002_petty_cash_bill_pending.sql',
];
const read = file => readFile(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8');
async function database(extra = []) {
    const db = await setup();
    await db.exec(`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone text;
     CREATE TABLE IF NOT EXISTS event_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_type text,entity_id uuid,payload jsonb,status text DEFAULT 'pending',retry_count int DEFAULT 0,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());`);
    for (const file of [...BEFORE, ...extra]) await db.exec(await read(file));
    return db;
}
// What production runs (its guard must accept the previous version), then the migration again: both are safe to repeat.
const SCRIPT = '../../sql/petty_cash_expense_rules.sql';
const NOW = [SCRIPT, '20261218000002_petty_cash_upi_reference_optional.sql', '20261218000003_petty_cash_bill_date_before_request.sql', SCRIPT];
const day = offset => new Date(Date.now() + 5.5 * 3600e3 + offset * 86400e3).toISOString().slice(0, 10); // India date
const expense = (db, r, extra = {}) => call(db, 'pc_expense', [id(11), r.id, {
    idempotency_key: randomUUID(), amount: 20, description: 'Courier to client', category: 'Courier', vendor: 'Speedy Couriers',
    expense_date: new Date().toISOString().slice(0, 10), payment_mode: 'UPI', payment_ref: '', no_bill_reason: 'Paid by UPI, no printed bill given', ...extra,
}]);

test('before the change a UPI expense without a UTR, and a bill dated before the request, are refused', async () => {
    const db = await database();
    const r = await paid(db);
    await assert.rejects(expense(db, r), /Payment details required/);
    await assert.rejects(expense(db, r, { payment_mode: 'Cash', expense_date: day(-3) }), /Bill date cannot be before the request date/);
    await db.close();
});

test('a UPI expense saves without a UTR; other non-cash modes still need a reference', async () => {
    const db = await database(NOW);
    const r = await paid(db);
    const saved = await expense(db, r);
    assert.equal(saved.payment_mode, 'UPI');
    assert.ok(!saved.payment_ref);
    await expense(db, r, { payment_ref: '   ' });
    await expense(db, r, { payment_mode: 'Cash' });
    for (const payment_mode of ['Bank Transfer', 'Company Card', 'Other']) await assert.rejects(expense(db, r, { payment_mode }), /Payment details required/, payment_mode);
    await expense(db, r, { payment_mode: 'Bank Transfer', payment_ref: 'NEFT778899' });
    await db.close();
});

test('a UTR that is entered is still checked for duplicates', async () => {
    const db = await database(NOW);
    const r = await paid(db);
    await expense(db, r, { payment_ref: '634918275530' });
    await assert.rejects(expense(db, r, { payment_ref: ' 634918275530 ' }), /Duplicate payment reference/);
    await db.close();
});

test('a bill dated before the request is recorded; a bill dated after today is still refused', async () => {
    const db = await database(NOW);
    const r = await paid(db);
    const saved = await expense(db, r, { payment_mode: 'Cash', expense_date: day(-3) });
    assert.equal(String(saved.expense_date).slice(0, 10), day(-3));
    await expense(db, r, { payment_mode: 'Cash', expense_date: '2019-01-01' });
    await expense(db, r, { payment_mode: 'Cash', expense_date: day(0) });
    await assert.rejects(expense(db, r, { payment_mode: 'Cash', expense_date: day(1) }), /valid date/);
    await db.close();
});

test('the script also works on a database where only the UTR change was made earlier', async () => {
    const db = await database(['20261218000002_petty_cash_upi_reference_optional.sql', SCRIPT]);
    const r = await paid(db);
    await expense(db, r, { expense_date: day(-3) });
    const check = (await db.query((await read(SCRIPT)).split('-- Check (read-only).')[1].replace(/^[^\n]*\n/, ''))).rows[0];
    assert.deepEqual(check, { upi_reference_optional: true, bill_before_request_allowed: true });
    await db.close();
});

test('the script stops, changing nothing, when the live function is not the version it was built from', async () => {
    const db = await database();
    await db.exec(`CREATE OR REPLACE FUNCTION public.pc_expense(actor uuid, rid uuid, body jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$ BEGIN RETURN '{"changed":"elsewhere"}'::jsonb; END; $$;`);
    await assert.rejects(db.exec(await read(SCRIPT)), /STOPPED, nothing changed/);
    await db.exec('ROLLBACK');
    assert.deepEqual(await call(db, 'pc_expense', [id(11), id(1), {}]), { changed: 'elsewhere' });
    await db.close();
});
