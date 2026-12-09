/** Shared PGlite stub of the production tables the VMS migrations touch. */
import { PGlite } from '@electric-sql/pglite';

export const ORG = '00000000-0000-0000-0000-00000000000a';
export const P1 = '00000000-0000-0000-0000-0000000000a1';
export const P2 = '00000000-0000-0000-0000-0000000000a2';
export const USER = '00000000-0000-0000-0000-0000000000b1';

// Only what the migration touches, shaped like production (evolution.sql + live columns).
export const BASE = `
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

export const LEGACY_ROWS = `
INSERT INTO visitor_logs (visitor_id, property_id, organization_id, category, name, mobile, coming_from, whom_to_meet, photo_url, status, approval_status, checkin_time, checkout_time) VALUES
 ('PROP-001-00001','${P1}','${ORG}','visitor','Ravi Kumar','+919876543210','Acme','Host A','https://x/public/visitor-photos/a.webp','checked_out','approved', '2026-11-01 10:00+05:30','2026-11-01 12:00+05:30'),
 ('PROP-002-00001','${P2}','${ORG}','vendor','ravi  kumar','9876543210','Acme Ltd','Host B',NULL,'checked_in','pending', '2026-12-01 09:00+05:30',NULL),
 ('PROP-001-00002','${P1}','${ORG}','vendor','Sita','+91 91234 56789',NULL,'Host A',NULL,'checked_in','pending', '2026-12-02 09:00+05:30',NULL),
 ('PROP-001-00003','${P1}','${ORG}','other','Shared Phone A','8888877777',NULL,'Host C',NULL,'checked_out','approved','2026-10-01 09:00+05:30','2026-10-01 10:00+05:30'),
 ('PROP-001-00004','${P1}','${ORG}','other','Shared Phone B','08888877777',NULL,'Host C',NULL,'checked_out','pending','2026-10-05 09:00+05:30','2026-10-05 10:00+05:30'),
 ('PROP-002-00002','${P2}','${ORG}','delivery','No Phone',NULL,NULL,'Reception',NULL,'checked_in','pending','2026-12-03 09:00+05:30',NULL),
 ('PROP-002-00003','${P2}','${ORG}','delivery','Bad Phone','12345',NULL,'Reception',NULL,'checked_in','approved','2026-12-03 09:30+05:30',NULL);
`;

export async function freshDb() {
    const db = new PGlite();
    await db.exec(BASE);
    await db.exec(LEGACY_ROWS);
    await db.exec('DELETE FROM event_outbox'); // inserts above are history, not part of the test
    return db;
}

export const one = async (db, sql, params) => (await db.query(sql, params)).rows[0];
export const all = async (db, sql, params) => (await db.query(sql, params)).rows;

