-- =================================================================================
-- Migration: 20261218000001_add_legal_role.sql
-- Description: owner 2026-12-18 — the "legal" role: the Legal team's own login and console, a copy of the Design
--   console (frontend/components/dashboard/DepartmentConsole.tsx): Meeting Room, Grievances, Task Manager,
--   Meeting Assistant, raise a ticket, Settings, Profile (with the employee's designation).
--
--   1. public.app_role gets the value 'legal' (as 20261028000001_add_it_design_roles.sql did for 'it' and 'design').
--   2. meeting_notes.workspace may also be 'legal': the Legal console's Meeting Assistant has its OWN meetings
--      (task-manager/meetings/visibility.ts), like Design's.
--   3. The WhatsApp bot's room booking admits 'legal' at every property of the organisation, the same as the app
--      (CREDIT_FREE_BOOKING_ROLES in frontend/lib/meetingRooms/creditFreeRoles.ts). Only the role list changes;
--      the rest of the function is copied from 20261120000002_whatsapp_room_wide_booking.sql.
--
-- Safety: adds one enum value, widens one CHECK constraint, replaces one read-only function. No row is changed.
--         Safe to run twice.
-- How to apply: run once in the Supabase SQL Editor BEFORE deploying the code. Until then, creating or
--         inviting a Legal user fails (the enum has no 'legal') and the Legal Meeting Assistant cannot save.
-- Note: nothing below uses 'legal' as an app_role value (step 3 compares text), so the whole script can run at once.
-- Rollback:   enum values cannot be dropped; for 2 and 3 re-run 20261104000004 and 20261120000002 (after removing
--             any meeting_notes rows with workspace = 'legal').
-- =================================================================================

-- 1. The role
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'legal';

BEGIN;

-- 2. The Legal Meeting Assistant's own meetings
ALTER TABLE public.meeting_notes DROP CONSTRAINT IF EXISTS meeting_notes_workspace_check;

ALTER TABLE public.meeting_notes
    ADD CONSTRAINT meeting_notes_workspace_check
    CHECK (workspace IN ('tech', 'hr', 'admin', 'procurement', 'design', 'operations', 'legal'));

-- 3. WhatsApp bot room booking: the same roles as CREDIT_FREE_BOOKING_ROLES. Keep the two in step.
CREATE OR REPLACE FUNCTION public.whatsapp_assistant_room_wide(p_user_id uuid, p_property_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM properties p
        JOIN users u ON u.id = p_user_id
        JOIN organization_memberships om ON om.user_id = p_user_id AND om.organization_id = p.organization_id
        WHERE p.id = p_property_id AND p.is_active = true AND p.deleted_at IS NULL
          AND (u.is_approved OR u.approval_status = 'approved')
          AND om.is_active
          AND lower(om.role::text) IN ('hr', 'hr_head', 'hr_manager', 'hr_ops',
                                       'bd_rep', 'bd_admin', 'bd_super_admin',
                                       'it', 'design', 'tech', 'legal')
    );
$$;

-- The same access as before (CREATE OR REPLACE keeps it; restated so a fresh database matches)
REVOKE ALL ON FUNCTION public.whatsapp_assistant_room_wide(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_assistant_room_wide(uuid,uuid) TO service_role;
NOTIFY pgrst, 'reload schema';

COMMIT;
