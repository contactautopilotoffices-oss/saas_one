// VMS P1 foundation migration, run on a real Postgres (PGlite) against a minimal copy
// of the live schema it builds on. Proves: old data is untouched, the back-fill is
// right, old code keeps working, notifications are not fired, and transitions are guarded.
//   node --test --test-isolation=none tests/vms/p1-foundation.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(
    new URL('../../supabase/migrations/20261209200001_vms_p1_foundation.sql', import.meta.url), 'utf8');

const ORG = '00000000-0000-0000-0000-00000000000a';
const P1 = '00000000-0000-0000-0000-0000000000a1';
const P2 = '00000000-0000-0000-0000-0000000000a2';
const USER = '00000000-0000-0000-0000-0000000000b1';

// Only what the migration touches, shaped like production (evolution.sql + live columns).
const BASE = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE organizations (id uuid PRIMARY KEY, name text);
CREATE TABLE properties (id uuid PRIMARY KEY, organization_id uuid, code text, name text);
CREATE TABLE users (id uuid PRIMARY KEY, full_name text, email text, phone text);
CREATE TABLE visitor_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  visitor_id text UNIQUE NOT NULL, category varchar(20) NOT NULL, name text NOT NULL, mobile text,
  coming_from text, whom_to_meet text NOT NULL, photo_url text,
  checkin_time timestamptz DEFAULT now(), checkout_time timestamptz,
  status varchar(20) DEFAULT 'checked_in', created_at timestamptz DEFAULT now(),
  approval_status varchar(20) DEFAULT 'pending', host_id uuid, whom_to_meet_uid uuid,
  purpose text, created_by uuid, face_profile_id uuid);
CREATE TABLE visitor_id_counters (property_id uuid PRIMARY KEY, last_number integer DEFAULT 0);
CREATE TABLE vms_face_profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid);
CREATE TABLE vms_face_settings (organization_id uuid PRIMARY KEY, match_threshold numeric DEFAULT 0.6);
CREATE TABLE vms_face_otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, property_id uuid, mobile text NOT NULL,
  otp_hash text NOT NULL, delivery text NOT NULL CHECK (delivery IN ('screen_test','whatsapp')),
  attempts int DEFAULT 0, expires_at timestamptz NOT NULL);
CREATE TABLE event_outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_type text, entity_id uuid, payload jsonb, created_at timestamptz DEFAULT now());
-- The live notification trigger, same event rules as fn_vms_visitors_outbox.
CREATE FUNCTION fn_vms_visitors_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_app text := COALESCE(NEW.approval_status,'approved'); v_old text; v_ev text;
BEGIN
  v_old := CASE WHEN TG_OP='UPDATE' THEN OLD.approval_status END;
  IF TG_OP='INSERT' THEN v_ev := 'VISITOR_APPROVAL_REQUESTED';
  ELSIF v_app='approved' AND (v_old IS NULL OR v_old<>'approved') THEN v_ev := 'VISITOR_APPROVED';
  ELSIF v_app='rejected' AND (v_old IS NULL OR v_old<>'rejected') THEN v_ev := 'VISITOR_REJECTED'; END IF;
  IF v_ev IS NOT NULL THEN INSERT INTO event_outbox(event_type, entity_id) VALUES (v_ev, NEW.id); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_vms_visitors_outbox AFTER INSERT OR UPDATE ON visitor_logs FOR EACH ROW EXECUTE FUNCTION fn_vms_visitors_outbox();
INSERT INTO organizations VALUES ('${ORG}','Org');
INSERT INTO properties VALUES ('${P1}','${ORG}','PROP-001','One'), ('${P2}','${ORG}','PROP-002','Two');
INSERT INTO users VALUES ('${USER}','Guard','g@example.test',NULL);
INSERT INTO visitor_id_counters VALUES ('${P1}', 3), ('${P2}', 1);
`;

const LEGACY_ROWS = `
INSERT INTO visitor_logs (visitor_id, property_id, organization_id, category, name, mobile, coming_from, whom_to_meet, photo_url, status, approval_status, checkin_time, checkout_time) VALUES
 ('PROP-001-00001','${P1}','${ORG}','visitor','Ravi Kumar','+919876543210','Acme','Host A','https://x/public/visitor-photos/a.webp','checked_out','approved', '2026-11-01 10:00+05:30','2026-11-01 12:00+05:30'),
 ('PROP-002-00001','${P2}','${ORG}','vendor','ravi  kumar','9876543210','Acme Ltd','Host B',NULL,'checked_in','pending', '2026-12-01 09:00+05:30',NULL),
 ('PROP-001-00002','${P1}','${ORG}','vendor','Sita','+91 91234 56789',NULL,'Host A',NULL,'checked_in','pending', '2026-12-02 09:00+05:30',NULL),
 ('PROP-001-00003','${P1}','${ORG}','other','Shared Phone A','8888877777',NULL,'Host C',NULL,'checked_out','approved','2026-10-01 09:00+05:30','2026-10-01 10:00+05:30'),
 ('PROP-001-00004','${P1}','${ORG}','other','Shared Phone B','08888877777',NULL,'Host C',NULL,'checked_out','pending','2026-10-05 09:00+05:30','2026-10-05 10:00+05:30'),
 ('PROP-002-00002','${P2}','${ORG}','delivery','No Phone',NULL,NULL,'Reception',NULL,'checked_in','pending','2026-12-03 09:00+05:30',NULL),
 ('PROP-002-00003','${P2}','${ORG}','delivery','Bad Phone','12345',NULL,'Reception',NULL,'checked_in','approved','2026-12-03 09:30+05:30',NULL);
`;

async function freshDb() {
    const db = new PGlite();
    await db.exec(BASE);
    await db.exec(LEGACY_ROWS);
    await db.exec('DELETE FROM event_outbox'); // inserts above are history, not part of the test
    return db;
}

const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];
const all = async (db, sql, params) => (await db.query(sql, params)).rows;

test('migration keeps every old row and column exactly as it was', async () => {
    const db = await freshDb();
    const before = await all(db, 'SELECT * FROM visitor_logs ORDER BY visitor_id');
    await db.exec(MIGRATION);
    const after = await all(db, `SELECT id, visitor_id, name, mobile, coming_from, whom_to_meet, photo_url, status,
        approval_status, checkin_time, checkout_time, category, property_id FROM visitor_logs ORDER BY visitor_id`);
    assert.equal(after.length, before.length);
    after.forEach((row, i) => {
        for (const k of Object.keys(row)) assert.deepEqual(row[k], before[i][k], `${row.visitor_id}.${k} changed`);
    });
    const backup = await one(db, 'SELECT count(*)::int AS n FROM vms_backup_visitor_logs_20261209');
    assert.equal(backup.n, before.length);
    const counters = await one(db, 'SELECT count(*)::int AS n FROM vms_backup_visitor_id_counters_20261209');
    assert.equal(counters.n, 2);
});

test('back-fill links visits to one profile per mobile and sends no notification', async () => {
    const db = await freshDb();
    await db.exec(MIGRATION);

    const visitors = await all(db, 'SELECT full_name, mobile_e164, identity_status, total_visits, company FROM vms_visitors ORDER BY mobile_e164');
    assert.deepEqual(visitors.map(v => v.mobile_e164), ['+918888877777', '+919123456789', '+919876543210']);

    const ravi = visitors.find(v => v.mobile_e164 === '+919876543210');
    assert.equal(ravi.total_visits, 2, 'two properties, one identity');
    assert.equal(ravi.identity_status, 'active', 'case/space differences are the same name');
    assert.equal(ravi.full_name, 'ravi  kumar', 'latest name kept');
    assert.equal(ravi.company, 'Acme Ltd');

    const shared = visitors.find(v => v.mobile_e164 === '+918888877777');
    assert.equal(shared.identity_status, 'needs_review', 'different names on one phone are flagged, not split');

    const unlinked = await all(db, 'SELECT visitor_id FROM visitor_logs WHERE visitor_ref_id IS NULL ORDER BY visitor_id');
    assert.deepEqual(unlinked.map(r => r.visitor_id), ['PROP-002-00002', 'PROP-002-00003']);

    const states = await all(db, 'SELECT visitor_id, visit_state, source FROM visitor_logs ORDER BY visitor_id');
    for (const s of states) assert.equal(s.source, 'legacy');
    assert.equal(states.find(s => s.visitor_id === 'PROP-001-00001').visit_state, 'CHECKED_OUT');
    assert.equal(states.find(s => s.visitor_id === 'PROP-002-00001').visit_state, 'CHECKED_IN');

    const events = await one(db, "SELECT count(*)::int AS n FROM vms_visit_events WHERE event_type = 'LEGACY_IMPORTED'");
    assert.equal(events.n, 7);
    const outbox = await one(db, 'SELECT count(*)::int AS n FROM event_outbox');
    assert.equal(outbox.n, 0, 'migration must not queue any visitor notification');
});

test('migration refuses to run when a row would fire a false VISITOR_APPROVED', async () => {
    const db = await freshDb();
    await db.exec(`UPDATE visitor_logs SET approval_status = NULL WHERE visitor_id = 'PROP-001-00002'`);
    await assert.rejects(db.exec(MIGRATION), /NULL approval_status/);
    await db.exec('ROLLBACK'); // the SQL editor does the same when a script raises
    const tables = await one(db, "SELECT to_regclass('public.vms_visitors') AS t");
    assert.equal(tables.t, null, 'nothing was created');
});

test('migration can be run twice without duplicating anything', async () => {
    const db = await freshDb();
    await db.exec(MIGRATION);
    await db.exec(MIGRATION);
    assert.equal((await one(db, 'SELECT count(*)::int AS n FROM vms_visitors')).n, 3);
    assert.equal((await one(db, 'SELECT count(*)::int AS n FROM vms_visit_events')).n, 7);
    assert.equal((await one(db, 'SELECT total_visits FROM vms_visitors WHERE mobile_e164 = $1', ['+919876543210'])).total_visits, 2);
});

test('the current kiosk insert/checkout path keeps working and fills the new columns', async () => {
    const db = await freshDb();
    await db.exec(MIGRATION);

    // Exactly what app/api/vms/[propertyId]/route.ts POST writes today.
    const ins = await one(db, `INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name, mobile,
        coming_from, whom_to_meet, status, approval_status, created_by)
        VALUES ($1,$2,'PROP-001-00005','visitor','Ravi Kumar','+919876543210','Acme','Host A','checked_in','pending',$3)
        RETURNING id, visit_state, source, visitor_ref_id`, [P1, ORG, USER]);
    assert.equal(ins.visit_state, 'CHECKED_IN');
    assert.equal(ins.source, 'legacy');
    const ravi = await one(db, 'SELECT id, total_visits FROM vms_visitors WHERE mobile_e164 = $1', ['+919876543210']);
    assert.equal(ins.visitor_ref_id, ravi.id, 'returning visitor recognised by mobile');
    assert.equal(ravi.total_visits, 3);

    // The old notification still fires on check-in, exactly once.
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM event_outbox WHERE event_type='VISITOR_APPROVAL_REQUESTED'")).n, 1);

    // Brand-new mobile creates a profile.
    const fresh = await one(db, `INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name, mobile, whom_to_meet)
        VALUES ($1,$2,'PROP-001-00006','visitor','New Person','7000000001','Host A') RETURNING visitor_ref_id`, [P1, ORG]);
    assert.ok(fresh.visitor_ref_id);

    // Old checkout (PATCH default branch) only sets status/checkout_time.
    await db.query(`UPDATE visitor_logs SET status='checked_out', checkout_time=now() WHERE visitor_id='PROP-001-00005'`);
    const out = await one(db, `SELECT visit_state FROM visitor_logs WHERE visitor_id='PROP-001-00005'`);
    assert.equal(out.visit_state, 'CHECKED_OUT');
    const ev = await all(db, `SELECT event_type, from_state, to_state, actor_kind FROM vms_visit_events e
        JOIN visitor_logs v ON v.id = e.visit_id WHERE v.visitor_id='PROP-001-00005' ORDER BY e.id`);
    assert.deepEqual(ev.map(e => e.event_type), ['CREATED', 'STATE_CHANGED']);
    assert.equal(ev[1].actor_kind, 'legacy');

    // Old host approval still works and is recorded.
    await db.query(`UPDATE visitor_logs SET approval_status='approved' WHERE visitor_id='PROP-001-00006'`);
    assert.equal((await one(db, "SELECT count(*)::int AS n FROM event_outbox WHERE event_type='VISITOR_APPROVED'")).n, 1);
    assert.equal((await one(db, `SELECT count(*)::int AS n FROM vms_visit_events e JOIN visitor_logs v ON v.id=e.visit_id
        WHERE v.visitor_id='PROP-001-00006' AND e.event_type='APPROVAL_CHANGED'`)).n, 1);
});

test('vms_transition_visit enforces the lifecycle and keeps old columns in step', async () => {
    const db = await freshDb();
    await db.exec(MIGRATION);
    const { id } = await one(db, `INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name, mobile,
        whom_to_meet, visit_state, source) VALUES ($1,$2,'PROP-001-00007','visitor','Asha','9000000002','Host A','ARRIVED','walk_in')
        RETURNING id`, [P1, ORG]);

    const t = (to, reason = null) => db.query(
        'SELECT visit_state, status, approval_status FROM vms_transition_visit($1,$2,$3,$4,$5)', [id, to, USER, 'user', reason]);

    await assert.rejects(t('ARRIVED'), /VMS_ALREADY_IN_STATE/);
    let r = (await t('PENDING_APPROVAL')).rows[0];
    assert.equal(r.status, 'checked_in');
    r = (await t('CHECKED_IN')).rows[0];
    assert.equal(r.visit_state, 'CHECKED_IN');
    await assert.rejects(t('CHECKED_IN'), /VMS_ALREADY_IN_STATE/, 'duplicate check-in');
    await assert.rejects(t('REJECTED'), /VMS_INVALID_TRANSITION/);
    r = (await t('CHECKED_OUT', 'left building')).rows[0];
    assert.equal(r.status, 'checked_out', 'old screens see checked out');
    await assert.rejects(t('CHECKED_OUT'), /VMS_ALREADY_IN_STATE/, 'duplicate checkout');
    await assert.rejects(t('CHECKED_IN'), /VMS_INVALID_TRANSITION/, 'no re-entry on a closed visit');

    const ev = await all(db, `SELECT event_type, to_state, actor_user_id, actor_kind, reason FROM vms_visit_events
        WHERE visit_id = $1 ORDER BY id`, [id]);
    assert.deepEqual(ev.map(e => e.to_state), ['ARRIVED', 'PENDING_APPROVAL', 'CHECKED_IN', 'CHECKED_OUT']);
    assert.equal(ev[3].actor_user_id, USER);
    assert.equal(ev[3].actor_kind, 'user');
    assert.equal(ev[3].reason, 'left building');

    // Rejection at the desk keeps the legacy approval column in step.
    const { id: id2 } = await one(db, `INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name,
        whom_to_meet, visit_state, source) VALUES ($1,$2,'PROP-001-00008','visitor','Bo','Host A','PENDING_APPROVAL','walk_in')
        RETURNING id`, [P1, ORG]);
    const rej = (await db.query('SELECT status, approval_status FROM vms_transition_visit($1,$2,$3,$4)', [id2, 'REJECTED', USER, 'user'])).rows[0];
    assert.equal(rej.status, 'checked_out');
    assert.equal(rej.approval_status, 'rejected');
});

test('visit events are append-only but follow their visit on cascade delete', async () => {
    const db = await freshDb();
    await db.exec(MIGRATION);
    await assert.rejects(db.exec(`UPDATE vms_visit_events SET reason = 'x'`), /append-only/);
    await assert.rejects(db.exec(`DELETE FROM vms_visit_events`), /append-only/);
    await db.exec(`DELETE FROM visitor_logs WHERE visitor_id = 'PROP-002-00003'`);
    assert.equal((await one(db, 'SELECT count(*)::int AS n FROM vms_visit_events')).n, 6);
});

test('ID verification table cannot hold a full Aadhaar number', async () => {
    const db = await freshDb();
    await db.exec(MIGRATION);
    const { id: vid } = await one(db, 'SELECT id FROM vms_visitors LIMIT 1');
    const add = (method, masked) => db.query(`INSERT INTO vms_id_verifications (organization_id, visitor_ref_id, method, result, masked_ref)
        VALUES ($1,$2,$3,'verified',$4)`, [ORG, vid, method, masked]);
    await add('aadhaar_secure_qr', 'XXXX-XXXX-1234');
    await assert.rejects(add('aadhaar_secure_qr', '123412341234'), /vms_id_aadhaar_masked/);
    await assert.rejects(add('aadhaar_sighted', '1234 1234 1234'), /vms_id_aadhaar_masked/);
    await assert.rejects(add('other', '123412341234'), /vms_id_no_full_number/);
    await add('driving_licence', 'MH01-XXXX-5678');
});

test('OTP challenges accept email delivery and a purpose; old rows keep working', async () => {
    const db = await freshDb();
    await db.exec(`INSERT INTO vms_face_otp_challenges (organization_id, property_id, mobile, otp_hash, delivery, expires_at)
        VALUES ('${ORG}','${P1}','+919876543210','h','whatsapp', now())`);
    await db.exec(MIGRATION);
    assert.equal((await one(db, 'SELECT purpose FROM vms_face_otp_challenges')).purpose, 'face_consent');
    await db.exec(`INSERT INTO vms_face_otp_challenges (organization_id, property_id, mobile, otp_hash, delivery, expires_at, purpose, email)
        VALUES ('${ORG}','${P1}','+919876543210','h','email', now(), 'walk_in', 'v@example.test')`);
    await assert.rejects(db.exec(`INSERT INTO vms_face_otp_challenges (organization_id, property_id, mobile, otp_hash, delivery, expires_at)
        VALUES ('${ORG}','${P1}','+91','h','sms', now())`), /vms_otp_delivery_check/);
});

test('rollback removes only what P1 added and keeps every visit and the backups', async () => {
    const db = await freshDb();
    await db.exec(MIGRATION);
    const rollback = readFileSync(new URL('../../sql/vms_p1_foundation_rollback.sql', import.meta.url), 'utf8');
    await db.exec(rollback);
    assert.equal((await one(db, 'SELECT count(*)::int AS n FROM visitor_logs')).n, 7);
    assert.equal((await one(db, "SELECT to_regclass('public.vms_visitors') AS t")).t, null);
    assert.equal((await one(db, "SELECT to_regclass('public.vms_backup_visitor_logs_20261209') AS t")).t, 'vms_backup_visitor_logs_20261209');
    const cols = await all(db, `SELECT column_name FROM information_schema.columns WHERE table_name='visitor_logs'
        AND column_name IN ('visit_state','visitor_ref_id','source')`);
    assert.equal(cols.length, 0);
    // Old kiosk insert still works after rollback.
    await db.exec(`INSERT INTO visitor_logs (property_id, organization_id, visitor_id, category, name, whom_to_meet)
        VALUES ('${P1}','${ORG}','PROP-001-00009','visitor','After Rollback','Host')`);
});
