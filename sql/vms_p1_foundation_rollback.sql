-- ============================================================================
-- ROLLBACK for supabase/migrations/20261209200001_vms_p1_foundation.sql
-- Removes ONLY what P1 added. visitor_logs rows and every original column are
-- untouched. The backup tables vms_backup_*_20261209 are KEPT on purpose;
-- drop them yourself once you are sure.
-- ============================================================================
BEGIN;

DROP TRIGGER IF EXISTS trg_vms_visit_before_insert ON public.visitor_logs;
DROP TRIGGER IF EXISTS trg_vms_visit_after_insert  ON public.visitor_logs;
DROP TRIGGER IF EXISTS trg_vms_visit_before_update ON public.visitor_logs;
DROP TRIGGER IF EXISTS trg_vms_visit_after_update  ON public.visitor_logs;

DROP FUNCTION IF EXISTS public.vms_transition_visit(UUID, TEXT, UUID, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.fn_vms_visit_before_insert();
DROP FUNCTION IF EXISTS public.fn_vms_visit_after_insert();
DROP FUNCTION IF EXISTS public.fn_vms_visit_before_update();
DROP FUNCTION IF EXISTS public.fn_vms_visit_after_update();
DROP FUNCTION IF EXISTS public.vms_resolve_visitor(UUID, UUID, TEXT, TEXT, TEXT, UUID);
DROP FUNCTION IF EXISTS public.vms_transition_allowed(TEXT, TEXT);

DROP INDEX IF EXISTS public.uq_visitor_logs_idempotency;
DROP INDEX IF EXISTS public.uq_visitor_logs_checkout_token;
DROP INDEX IF EXISTS public.idx_visitor_logs_visitor_ref;
DROP INDEX IF EXISTS public.idx_visitor_logs_property_state;
ALTER TABLE public.visitor_logs DROP CONSTRAINT IF EXISTS visitor_logs_visit_state_check;
ALTER TABLE public.visitor_logs DROP CONSTRAINT IF EXISTS visitor_logs_source_check;

-- vms_visit_events must go before visitor_logs columns it does not depend on;
-- drop its immutability trigger first so the DROP TABLE is clean.
DROP TRIGGER IF EXISTS trg_vms_visit_events_immutable ON public.vms_visit_events;
DROP TABLE IF EXISTS public.vms_visit_events;
DROP FUNCTION IF EXISTS public.fn_vms_visit_events_immutable();

ALTER TABLE public.visitor_logs DROP COLUMN IF EXISTS id_verification_id;
ALTER TABLE public.visitor_logs DROP COLUMN IF EXISTS otp_verified_at;
ALTER TABLE public.visitor_logs DROP COLUMN IF EXISTS expected_departure_at;
ALTER TABLE public.visitor_logs DROP COLUMN IF EXISTS expected_arrival_at;
ALTER TABLE public.visitor_logs DROP COLUMN IF EXISTS checkout_token_hash;
ALTER TABLE public.visitor_logs DROP COLUMN IF EXISTS idempotency_key;
ALTER TABLE public.visitor_logs DROP COLUMN IF EXISTS source;
ALTER TABLE public.visitor_logs DROP COLUMN IF EXISTS visit_state;
ALTER TABLE public.visitor_logs DROP COLUMN IF EXISTS visitor_ref_id;

ALTER TABLE public.vms_face_otp_challenges DROP CONSTRAINT IF EXISTS vms_otp_purpose_check;
ALTER TABLE public.vms_face_otp_challenges DROP COLUMN IF EXISTS fallback_sent_at;
ALTER TABLE public.vms_face_otp_challenges DROP COLUMN IF EXISTS visitor_ref_id;
ALTER TABLE public.vms_face_otp_challenges DROP COLUMN IF EXISTS email;
ALTER TABLE public.vms_face_otp_challenges DROP COLUMN IF EXISTS purpose;
-- Restore the original delivery rule. Fails (and rolls back) if any email OTP
-- rows exist; delete those challenge rows first if you really want to go back.
ALTER TABLE public.vms_face_otp_challenges DROP CONSTRAINT IF EXISTS vms_otp_delivery_check;
ALTER TABLE public.vms_face_otp_challenges ADD CONSTRAINT vms_face_otp_challenges_delivery_check
    CHECK (delivery IN ('screen_test', 'whatsapp'));

ALTER TABLE public.vms_face_settings DROP COLUMN IF EXISTS vms_policy;

DROP TABLE IF EXISTS public.vms_kiosk_devices;
DROP TABLE IF EXISTS public.vms_id_verifications;
DROP TABLE IF EXISTS public.vms_visitor_consents;
DROP TABLE IF EXISTS public.vms_visitors;
DROP SEQUENCE IF EXISTS public.vms_visitor_code_seq;

DROP FUNCTION IF EXISTS public.vms_actor_kind();
DROP FUNCTION IF EXISTS public.vms_actor_id();
DROP FUNCTION IF EXISTS public.vms_name_key(TEXT);
DROP FUNCTION IF EXISTS public.vms_normalize_mobile(TEXT);

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Check: visit count unchanged and equal to the backup
--   SELECT (SELECT count(*) FROM public.visitor_logs), (SELECT count(*) FROM public.vms_backup_visitor_logs_20261209);
