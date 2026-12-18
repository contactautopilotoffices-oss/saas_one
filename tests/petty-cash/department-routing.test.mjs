// Department-wise routing on top of property routing (owner 2026-12-17). Runs every petty cash migration in order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setup, id, call } from './database.mjs';

const LATER_MIGRATIONS = [
    '20261007000001_petty_cash_omnichannel.sql', '20261007000002_petty_cash_push_notifications.sql',
    '20261013000001_petty_cash_duplicate_utr_prevention.sql', '20261013000002_petty_cash_disbursement_no_proof_required.sql',
    '20261029000001_petty_cash_enhancements.sql', '20261030000001_petty_cash_audit_fixes.sql',
    '20261030000002_petty_cash_cancel_after_payout.sql', '20261113000005_petty_cash_chat_proof_no_bill.sql',
    '20261116000001_petty_cash_edit_and_withdraw_pending.sql', '20261207000002_petty_cash_allocator_reallocate.sql',
    '20261211000001_petty_cash_org_member_properties.sql', '20261216000003_petty_cash_allow_backdated_bills.sql',
    '20261217000002_petty_cash_bill_pending.sql',
    '../../sql/petty_cash_department_routing.sql', // what production runs; its guard must accept the previous versions
    '20261217000003_petty_cash_department_routing.sql', // safe to run twice
];
const TECH = id(50), IT = id(51), OLD = id(52);
// 10 super admin, 11 requester, 12 allocator + 13 approver of Property A, 14 accounts, 15 vendor, 16 staff on A, 17 + 18 organization staff.
async function current() {
    const db = await setup();
    await db.exec(`ALTER TABLE users ADD COLUMN phone text;
     CREATE TABLE event_outbox(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),event_type text,entity_id uuid,payload jsonb,status text DEFAULT 'pending',retry_count int DEFAULT 0,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
     CREATE TABLE departments(id uuid PRIMARY KEY,name text UNIQUE NOT NULL,code text,is_active boolean NOT NULL DEFAULT true);
     INSERT INTO departments(id,name,is_active) VALUES('${TECH}','Tech',true),('${IT}','IT',true),('${OLD}','Business',false);
     INSERT INTO organization_memberships(user_id,organization_id,role) VALUES('${id(17)}','${id(1)}','staff'),('${id(18)}','${id(1)}','staff');`);
    for (const file of LATER_MIGRATIONS) await db.exec(await readFile(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8'));
    return db;
}
const run = fn => async () => { const db = await current(); try { await fn(db); } finally { await db.close(); } };
const route = (db, dept, prop, allocator, approver, actor = 10) => call(db, 'pc_set_department_routing', [id(actor), id(1), dept, prop, id(allocator), id(approver)]);
const create = (db, extra = {}, user = 11) => call(db, 'pc_create_request', [id(user), id(1), { amount_requested: 5000, purpose: 'Cables', property_id: id(3), ...extra }]);
const act = (db, user, r, kind, extra = {}) => call(db, 'pc_action', [id(user), r.id, kind, { expected_version: r.version, ...extra }]);
const people = r => [r.assigned_allocator_id, r.assigned_approver_id];
const events = async (db, r) => (await db.query('select event_type from event_outbox where payload->>\'request_id\'=$1 order by created_at', [r.id])).rows.map(row => row.event_type);

test('order is department + property, then department for all properties, then property', run(async db => {
    assert.deepEqual(people(await create(db, { department: 'Tech' })), [id(12), id(13)], 'no department setup: property routing as before');
    await route(db, TECH, null, 17, 18);
    assert.deepEqual(people(await create(db, { department: ' tech ' })), [id(17), id(18)]);
    await route(db, TECH, id(3), 16, 18);
    assert.deepEqual(people(await create(db, { department: 'Tech' })), [id(16), id(18)]);
    for (const department of ['IT', 'Projects', '', undefined]) assert.deepEqual(people(await create(db, { department })), [id(12), id(13)], `${department}`);
}));

test('a retired department falls back to property routing and cannot be configured', run(async db => {
    await route(db, TECH, null, 17, 18);
    await db.query('update departments set is_active=false where id=$1', [TECH]);
    assert.deepEqual(people(await create(db, { department: 'Tech' })), [id(12), id(13)]);
    await assert.rejects(route(db, OLD, null, 17, 18), /active department/);
}));

test('an inactive department person stops the request instead of silently using someone else', run(async db => {
    await route(db, TECH, null, 17, 18);
    await db.query('update organization_memberships set is_active=false where user_id=$1', [id(18)]);
    await assert.rejects(create(db, { department: 'Tech' }), /routing is not configured or inactive/);
}));

test('one person in both roles allocates and approves in a single step', run(async db => {
    await route(db, TECH, null, 17, 17);
    let r = await create(db, { department: 'Tech' });
    assert.equal(r.status, 'submitted');
    await assert.rejects(act(db, 12, r, 'allocate', { allocated_amount: 4000 }), /Forbidden/);
    await assert.rejects(act(db, 17, r, 'allocate', { allocated_amount: 5001 }), /Invalid allocated amount/);
    r = await act(db, 17, r, 'allocate', { allocated_amount: 4000, remark: 'ok' });
    assert.equal(r.status, 'approved');
    assert.deepEqual([Number(r.allocated_amount), Number(r.approved_amount), r.allocated_by, r.approver_id], [4000, 4000, id(17), id(17)]);
    assert.ok(r.allocated_at && r.approved_at);
    const { rows } = await db.query('select action,from_status,to_status,metadata from petty_cash_activity where request_id=$1 and action<>$2', [r.id, 'submitted']);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].action, rows[0].from_status, rows[0].to_status, rows[0].metadata.direct_approval], ['approve', 'submitted', 'approved', true]);
    assert.deepEqual(await events(db, r), ['PETTY_CASH_SUBMITTED', 'PETTY_CASH_APPROVED']);
    const paid = await act(db, 14, r, 'pay', { paid_mode: 'Cash' });
    assert.equal(paid.status, 'paid');
    assert.equal(Number(paid.paid_amount), 4000);
}));

test('the combined person still cannot pay what they approved, nor act on their own request', run(async db => {
    await db.query("insert into organization_memberships(user_id,organization_id,role) values($1,$2,'accounts')", [id(17), id(1)]);
    await route(db, TECH, null, 17, 17);
    const r = await act(db, 17, await create(db, { department: 'Tech' }), 'allocate', { allocated_amount: 5000 });
    await assert.rejects(act(db, 17, r, 'pay', { paid_mode: 'Cash' }), /cannot also disburse/);
    await assert.rejects(create(db, { department: 'Tech' }, 17), /Self allocation or approval/);
}));

test('property routing also accepts one person for both roles; two people still take two steps', run(async db => {
    await call(db, 'pc_set_routing', [id(10), id(3), id(12), id(12), [], [], null]);
    let r = await act(db, 12, await create(db), 'allocate', { allocated_amount: 5000 });
    assert.equal(r.status, 'approved');
    await call(db, 'pc_set_routing', [id(10), id(3), id(12), id(13), [], [], null]);
    r = await act(db, 12, await create(db), 'allocate', { allocated_amount: 5000 });
    assert.equal(r.status, 'pending_approval');
    r = await act(db, 13, r, 'approve');
    assert.equal(r.status, 'approved');
    assert.deepEqual((await events(db, r)), ['PETTY_CASH_SUBMITTED', 'PETTY_CASH_ALLOCATED', 'PETTY_CASH_APPROVED']);
}));

test('draft and sent-back requests re-route only when the department or property changes', run(async db => {
    await route(db, TECH, null, 17, 18);
    let r = await create(db, { department: 'IT', save_draft: true });
    r = await act(db, 11, r, 'save_draft', { department: 'Tech' });
    assert.equal(r.department, 'Tech');
    r = await act(db, 11, r, 'submit');
    assert.deepEqual(people(r), [id(17), id(18)]);
    r = await act(db, 17, r, 'send_back', { remark: 'fix' });
    await route(db, TECH, null, 16 + 2, 17);
    r = await act(db, 11, r, 'resubmit', { department: 'Tech' });
    assert.deepEqual(people(r), [id(17), id(18)], 'same department keeps its people');
    r = await act(db, 17, r, 'send_back', { remark: 'fix' });
    r = await act(db, 11, r, 'resubmit', { department: 'IT' });
    assert.equal((await db.query('select department from petty_cash_requests where id=$1', [r.id])).rows[0].department, 'IT');
    assert.deepEqual(people(r), [id(12), id(13)]);
}));

test('super admin reassignment uses department routing and refuses unconfigured people', run(async db => {
    // Routing saved first, so the request is not moved by the routing change itself.
    await route(db, TECH, null, 17, 17);
    await db.query('update petty_cash_department_assignments set allocator_id=$1,approver_id=$1', [id(18)]);
    const r = await create(db, { department: 'Tech' });
    await db.query('update petty_cash_department_assignments set allocator_id=$1,approver_id=$1', [id(17)]);
    await assert.rejects(act(db, 10, r, 'reassign', { reassign_allocator_id: id(18), reassign_approver_id: id(17) }), /Invalid routing/);
    const moved = await act(db, 10, r, 'reassign');
    assert.deepEqual(people(moved), [id(17), id(17)]);
    const back = await act(db, 10, moved, 'reassign', { reassign_allocator_id: id(12), reassign_approver_id: id(13) });
    assert.deepEqual(people(back), [id(12), id(13)]);
    await assert.rejects(act(db, 12, back, 'reassign'), /Forbidden/);
}));

test('only super admins configure departments, with eligible people; removal restores property routing', run(async db => {
    await assert.rejects(route(db, TECH, null, 17, 18, 13), /Forbidden/);
    await assert.rejects(route(db, TECH, null, 16, 18), /organization staff/);
    await assert.rejects(route(db, TECH, id(3), 15, 18), /eligible internal users/);
    await assert.rejects(route(db, TECH, id(99), 17, 18), /Forbidden property/);
    await route(db, TECH, null, 17, 18); await route(db, TECH, null, 18, 17);
    assert.equal((await db.query('select count(*)::int n from petty_cash_department_assignments')).rows[0].n, 1);
    await assert.rejects(call(db, 'pc_remove_department_routing', [id(13), id(1), TECH, null]), /Forbidden/);
    await call(db, 'pc_remove_department_routing', [id(10), id(1), TECH, null]);
    assert.deepEqual(people(await create(db, { department: 'Tech' })), [id(12), id(13)]);
    const log = (await db.query('select removed from petty_cash_configuration_activity where department_id=$1 order by created_at', [TECH])).rows.map(r => r.removed);
    assert.deepEqual(log, [false, false, true]);
    const report = await call(db, 'pc_report', [id(10), id(1)]);
    assert.equal(report.rows[0].department, 'Tech');
}));

test('the SQL editor script matches the migration, and its guard stops on a changed live function', run(async db => {
    const script = await readFile(new URL('../../sql/petty_cash_department_routing.sql', import.meta.url), 'utf8');
    const migration = (await readFile(new URL('../../supabase/migrations/20261217000003_petty_cash_department_routing.sql', import.meta.url), 'utf8')).replace(/\r/g, '');
    assert.ok(script.replace(/\r/g, '').includes(migration.slice(migration.indexOf('CREATE TABLE')).trim()));
    await db.exec(script); // already applied: allowed to run again
    await db.exec("CREATE OR REPLACE FUNCTION public.pc_report(actor uuid,org uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$");
    await assert.rejects(db.exec(script), /STOPPED, nothing changed: live public.pc_report/);
    await db.exec('ROLLBACK');
}));

test('a routing change moves requests still waiting for allocation, and only those', run(async db => {
    const waiting = await create(db, { department: 'Tech' });
    const other = await create(db, { department: 'IT' }, 16);
    assert.deepEqual(people(waiting), [id(12), id(13)]);
    const saved = await route(db, TECH, null, 17, 18);
    assert.equal(saved.moved, 1);
    const read = async r => (await db.query('select * from petty_cash_requests where id=$1', [r.id])).rows[0];
    let now = await read(waiting);
    assert.deepEqual(people(now), [id(17), id(18)]);
    assert.equal(now.version, waiting.version + 1);
    assert.deepEqual(people(await read(other)), [id(12), id(13)], 'another department is untouched');
    const { rows } = await db.query("select actor_id,metadata from petty_cash_activity where request_id=$1 and action='reassign'", [waiting.id]);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].actor_id, rows[0].metadata.routing_change, rows[0].metadata.before.assigned_allocator_id], [id(10), true, id(12)]);
    assert.ok((await events(db, waiting)).includes('PETTY_CASH_ROUTING_REASSIGNED'), 'the new people are notified');
    assert.equal((await route(db, TECH, null, 17, 18)).moved, 0, 'saving the same people again moves nothing');
    // Once allocated, a request keeps its people.
    now = await act(db, 17, now, 'allocate', { allocated_amount: 4000 });
    assert.equal(now.status, 'pending_approval');
    assert.equal((await route(db, TECH, id(3), 16, 16)).moved, 0);
    assert.deepEqual(people(await read(now)), [id(17), id(18)]);
}));

test('a routing change never hands a request to its own requester, and removing a setup moves requests back', run(async db => {
    const own = await create(db, { department: 'Tech' }, 17);
    const waiting = await create(db, { department: 'Tech' });
    assert.equal((await route(db, TECH, null, 17, 18)).moved, 1);
    const read = async r => people((await db.query('select * from petty_cash_requests where id=$1', [r.id])).rows[0]);
    assert.deepEqual(await read(own), [id(12), id(13)], 'the requester cannot become their own allocator');
    assert.deepEqual(await read(waiting), [id(17), id(18)]);
    const removed = await call(db, 'pc_remove_department_routing', [id(10), id(1), TECH, null]);
    assert.equal(removed.moved, 1);
    assert.deepEqual(await read(waiting), [id(12), id(13)]);
}));
