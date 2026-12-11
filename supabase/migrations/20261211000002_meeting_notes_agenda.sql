-- =================================================================================
-- Migration: 20261211000002_meeting_notes_agenda.sql
-- Description: Meeting Assistant, optional user-provided agenda used to organise transcript-supported notes.
-- Safety: ADDITIVE ONLY — one nullable column on meeting_notes. Existing meetings remain unchanged.
-- How to apply: run once in the Supabase SQL Editor.
-- Rollback: ALTER TABLE public.meeting_notes DROP CONSTRAINT IF EXISTS meeting_notes_agenda_length_check;
--           ALTER TABLE public.meeting_notes DROP COLUMN IF EXISTS agenda;
-- =================================================================================

BEGIN;

ALTER TABLE public.meeting_notes ADD COLUMN IF NOT EXISTS agenda TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.meeting_notes'::regclass
            AND conname = 'meeting_notes_agenda_length_check'
    ) THEN
        ALTER TABLE public.meeting_notes
            ADD CONSTRAINT meeting_notes_agenda_length_check
            CHECK (agenda IS NULL OR char_length(agenda) <= 4000);
    END IF;
END $$;

COMMENT ON COLUMN public.meeting_notes.agenda IS 'Meeting Assistant: optional discussion outline, maximum 4,000 characters; not evidence for generated notes or tasks';

COMMIT;
