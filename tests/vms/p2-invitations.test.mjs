// VMS P2 migration (invitations, private bucket, notification guard) on PGlite.
// Run: npm run test:vms
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ORG, P1, USER, freshDb, one } from './_db.mjs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const P1_SQL = read('../../supabase/migrations/20261209200001_vms_p1_foundation.sql');
const P2_SQL = read('../../supabase/migrations/20261209200002_vms_p2_invitations.sql');
const P2_ROLLBACK = read('../../sql/vms_p2_invitations_rollback.sql');

const STORAGE = `
CREATE SCHEMA IF NOT EXISTS storage;
CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
`;

async function migrated() {
    const db = await freshDb();
    await db.exec(STORAGE);
    await db.exec(P1_SQL);
    await db.exec(P2_SQL);
    await db.exec('DELETE FROM event_outbox');
    return db;
}

const outbox = async (db, type) => (await one(db, 'SELECT count(*)::int AS n FROM event_outbox WHERE event_type = $1', [type])).n;

test('P2 adds its tables and a private bucket, and keeps every visit', async () => {
    const db = await migrated();
    assert.equal((await one(db, 'SELECT count(*)::int AS n FROM visitor_logs')).n, 7);
    assert.equal((await one(db, "SELECT public FROM storage.buckets WHERE id = 'vms-private'")).public, false);
    assert.equal((await one(db, 'SELECT count(*)::int AS n FROM vms_invitations')).n, 0);
    // Runs twice without error.
    await db.exec(P2_SQL);
});

test('legacy check-ins still send the approval request; new no-approval visits do not', async () => {
    const db = await migrated();
    // Exactly what the old kiosk route writes (source defaults to legacy).
    await db.query(`INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name, mobile, whom_to_meet, approval_status)
        VALUES ($1,$2,'PROP-001-00010','visitor','Old Path','7000000010','Host A','approved')`, [P1, ORG]);
    assert.equal(await outbox(db, 'VISITOR_APPROVAL_REQUESTED'), 1, 'legacy behaviour unchanged');

    // New walk-in with no approval needed: the app notifies the host itself.
    await db.query(`INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name, mobile, whom_to_meet, approval_status, visit_state, source)
        VALUES ($1,$2,'PROP-001-00011','visitor','New Path','7000000011','Host A','approved','CHECKED_IN','walk_in')`, [P1, ORG]);
    assert.equal(await outbox(db, 'VISITOR_APPROVAL_REQUESTED'), 1, 'no misleading approval request');

    // New walk-in that does need approval still asks the host.
    await db.query(`INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name, mobile, whom_to_meet, approval_status, visit_state, source)
        VALUES ($1,$2,'PROP-001-00012','vendor','Needs Ok','7000000012','Host A','pending','PENDING_APPROVAL','walk_in')`, [P1, ORG]);
    assert.equal(await outbox(db, 'VISITOR_APPROVAL_REQUESTED'), 2);

    // Approving it fires VISITOR_APPROVED but does not let them in.
    await db.query(`UPDATE visitor_logs SET approval_status='approved' WHERE visitor_id='PROP-001-00012'`);
    assert.equal(await outbox(db, 'VISITOR_APPROVED'), 1);
    assert.equal((await one(db, `SELECT visit_state FROM visitor_logs WHERE visitor_id='PROP-001-00012'`)).visit_state, 'PENDING_APPROVAL');
});

test('invitation rules: guest limit, known states, unique token hashes, visit link', async () => {
    const db = await migrated();
    const ins = (state, tok, guests = 0) => db.query(`INSERT INTO vms_invitations
        (organization_id, property_id, host_user_id, visitor_name, mobile_e164, visit_date, token_hash, token_expires_at, state, guest_count)
        VALUES ($1,$2,$3,'Guest','+917000000020', CURRENT_DATE, $4, now() + interval '1 day', $5, $6) RETURNING id`, [ORG, P1, USER, tok, state, guests]);
    const { rows } = await ins('INVITED', 'h1');
    await assert.rejects(ins('INVITED', 'h1'), /unique|duplicate/i);
    await assert.rejects(ins('CHECKED_IN', 'h2'), /check/i, 'an invitation can never be "checked in"');
    await assert.rejects(ins('INVITED', 'h3', 21), /check/i);

    const visit = await one(db, `INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name, whom_to_meet, invitation_id, source)
        VALUES ($1,$2,'PROP-001-00013','visitor','Guest','Host A',$3,'qr') RETURNING id, invitation_id`, [P1, ORG, rows[0].id]);
    assert.equal(visit.invitation_id, rows[0].id);
});

test('P2 rollback removes only P2 and restores the original notification function', async () => {
    const db = await migrated();
    await db.exec(P2_ROLLBACK);
    assert.equal((await one(db, `SELECT to_regclass('public.vms_invitations') AS t`)).t, null);
    assert.equal((await one(db, `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name='visitor_logs' AND column_name='invitation_id'`)).n, 0);
    assert.equal((await one(db, 'SELECT count(*)::int AS n FROM visitor_logs')).n, 7);
    // P1 is still in place, and a new-path insert fires the request again (original behaviour).
    assert.ok((await one(db, `SELECT to_regclass('public.vms_visitors') AS t`)).t);
    await db.query(`INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name, whom_to_meet, approval_status, source)
        VALUES ($1,$2,'PROP-001-00014','visitor','After Rollback','Host A','approved','walk_in')`, [P1, ORG]);
    assert.equal(await outbox(db, 'VISITOR_APPROVAL_REQUESTED'), 1);
});
