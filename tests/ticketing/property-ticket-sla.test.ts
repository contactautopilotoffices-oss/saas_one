import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('tickets keep the SLA setting from their property at creation', async () => {
    const db = new PGlite();
    try {
        await db.exec(`
            CREATE TABLE property_features (
                property_id uuid, feature_key text, is_enabled boolean,
                PRIMARY KEY (property_id, feature_key)
            );
            CREATE TABLE tickets (
                id int PRIMARY KEY, property_id uuid, sla_hours int,
                sla_deadline timestamptz, sla_started boolean DEFAULT false,
                sla_breached boolean DEFAULT false, sla_paused boolean DEFAULT false,
                sla_paused_at timestamptz, sla_pause_reason text, total_paused_minutes int DEFAULT 0
            );
            CREATE FUNCTION auto_assign_ticket() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                NEW.sla_deadline := now() + interval '24 hours';
                NEW.sla_started := true;
                RETURN NEW;
            END;
            $$;
            CREATE TRIGGER trigger_auto_assign_ticket BEFORE INSERT ON tickets
            FOR EACH ROW EXECUTE FUNCTION auto_assign_ticket();
            CREATE ROLE ticket_creator;
            GRANT SELECT, INSERT, UPDATE ON tickets TO ticket_creator;
            INSERT INTO tickets (id, property_id, sla_hours)
            VALUES (1, '00000000-0000-0000-0000-000000000001', 24);
        `);
        await db.exec(readFileSync('supabase/migrations/20261130000001_property_ticket_sla.sql', 'utf8'));
        await db.exec(`
            INSERT INTO property_features VALUES ('00000000-0000-0000-0000-000000000001', 'ticket_sla', false);
            SET ROLE ticket_creator;
            INSERT INTO tickets (id, property_id, sla_enabled, sla_hours, sla_paused)
            VALUES (2, '00000000-0000-0000-0000-000000000001', true, 24, true),
                   (3, '00000000-0000-0000-0000-000000000002', false, 24, false);
            RESET ROLE;
            UPDATE property_features SET is_enabled = true;
            SET ROLE ticket_creator;
            UPDATE tickets SET sla_hours = 8, sla_enabled = true, sla_started = true, sla_breached = true,
                sla_deadline = now(), sla_paused = true, sla_paused_at = now(), sla_pause_reason = 'Materials',
                total_paused_minutes = 60 WHERE id = 2;
            INSERT INTO tickets (id, property_id, sla_hours)
            VALUES (4, '00000000-0000-0000-0000-000000000001', 24);
        `);
        const { rows } = await db.query(`
            SELECT id, sla_enabled, sla_hours, sla_deadline IS NOT NULL AS has_deadline, sla_started, sla_breached,
                   sla_paused, sla_paused_at, sla_pause_reason, total_paused_minutes
            FROM tickets ORDER BY id
        `);
        const running = { sla_enabled: true, sla_hours: 24, has_deadline: true, sla_started: true,
            sla_breached: false, sla_paused: false, sla_paused_at: null, sla_pause_reason: null, total_paused_minutes: 0 };
        assert.deepEqual(rows, [
            { id: 1, ...running },
            { id: 2, ...running, sla_enabled: false, sla_hours: null, has_deadline: false, sla_started: false },
            { id: 3, ...running },
            { id: 4, ...running },
        ]);
    } finally {
        await db.close();
    }
});
