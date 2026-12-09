-- ============================================================================
-- VMS P1 — DATA FOUNDATION (additive only; no existing data is deleted or changed)
-- Plan: docs/vms/VMS_IMPLEMENTATION_PLAN.md
-- ----------------------------------------------------------------------------
-- WHAT THIS DOES
--   1. Snapshots visitor_logs + visitor_id_counters into vms_backup_*_20261209.
--   2. Adds one visitor profile per organisation (vms_visitors), consents,
--      ID-verification results (masked only), an append-only visit event log,
--      and kiosk devices (used by P0.5).
--   3. Adds NEW nullable columns to visitor_logs. Existing columns, IDs, photo
--      URLs and rows are untouched.
--   4. Back-fills profiles from existing visits (by normalised mobile) and the
--      new visit_state from the old status column.
--   5. Adds triggers so the CURRENT kiosk/dashboards keep working unchanged and
--      the new columns follow whatever the old code writes.
--
-- WHAT THIS DOES NOT DO
--   No DROP, RENAME, type change or DELETE on any existing object. The only
--   UPDATE on visitor_logs fills the new columns. The existing outbox trigger
--   only fires on INSERT or approval_status change, so no notification is sent.
--
-- ACCESS: every new table has RLS on and no policies (service role only), like
--   the vms_face_* tables. API routes enforce access via backend/lib/auth/callerAccess.
-- ROLLBACK: sql/vms_p1_foundation_rollback.sql
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Safety check + snapshot
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    -- fn_vms_visitors_outbox treats a NULL approval_status as 'approved' on UPDATE,
    -- so a back-fill UPDATE on such a row would send a VISITOR_APPROVED message.
    IF EXISTS (SELECT 1 FROM public.visitor_logs WHERE approval_status IS NULL) THEN
        RAISE EXCEPTION 'VMS P1 stopped: visitor_logs has rows with NULL approval_status. Back-filling them would fire VISITOR_APPROVED notifications. Review those rows first.';
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.vms_backup_visitor_logs_20261209 AS TABLE public.visitor_logs;
CREATE TABLE IF NOT EXISTS public.vms_backup_visitor_id_counters_20261209 AS TABLE public.visitor_id_counters;
ALTER TABLE public.vms_backup_visitor_logs_20261209 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vms_backup_visitor_id_counters_20261209 ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 1. Helpers
-- ----------------------------------------------------------------------------

-- '+91XXXXXXXXXX' for Indian mobiles, '+<digits>' for other international numbers,
-- NULL when the value cannot be a phone number (such visits simply get no profile).
CREATE OR REPLACE FUNCTION public.vms_normalize_mobile(p_raw TEXT)
RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    d TEXT;
BEGIN
    IF p_raw IS NULL THEN
        RETURN NULL;
    END IF;
    d := regexp_replace(p_raw, '\D', '', 'g');
    IF d ~ '^0[6-9][0-9]{9}$' THEN
        d := substr(d, 2);
    END IF;
    IF d ~ '^[6-9][0-9]{9}$' THEN
        RETURN '+91' || d;
    END IF;
    IF d ~ '^91[6-9][0-9]{9}$' THEN
        RETURN '+' || d;
    END IF;
    IF length(d) BETWEEN 11 AND 15 AND left(d, 1) <> '0' THEN
        RETURN '+' || d;
    END IF;
    RETURN NULL;
END $$;

-- Name comparison that ignores case and repeated spaces.
CREATE OR REPLACE FUNCTION public.vms_name_key(p_name TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
    SELECT regexp_replace(lower(trim(coalesce(p_name, ''))), '\s+', ' ', 'g')
$$;

-- Who is acting, set per transaction by vms_transition_visit(). Empty for old code.
CREATE OR REPLACE FUNCTION public.vms_actor_id()
RETURNS UUID
LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('vms.actor_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION public.vms_actor_kind()
RETURNS TEXT
LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('vms.actor_kind', true), '')
$$;

-- ----------------------------------------------------------------------------
-- 2. Central visitor identity (one per organisation)
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.vms_visitor_code_seq;

CREATE TABLE IF NOT EXISTS public.vms_visitors (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id         UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    -- Display code only (VIS-000128). Never used as a credential.
    visitor_code            TEXT NOT NULL UNIQUE DEFAULT ('VIS-' || lpad(nextval('public.vms_visitor_code_seq')::text, 6, '0')),
    full_name               TEXT NOT NULL,
    mobile_e164             TEXT,
    mobile_verified_at      TIMESTAMPTZ,
    email                   TEXT,
    email_verified_at       TIMESTAMPTZ,
    company                 TEXT,
    -- Path inside the private bucket (P0.5). Never a public URL.
    photo_path              TEXT,
    face_profile_id         UUID REFERENCES public.vms_face_profiles(id) ON DELETE SET NULL,
    id_verification_status  TEXT NOT NULL DEFAULT 'none'
                            CHECK (id_verification_status IN ('none', 'sighted', 'verified', 'failed')),
    -- needs_review: visits under this mobile used different names (shared phone?).
    identity_status         TEXT NOT NULL DEFAULT 'active'
                            CHECK (identity_status IN ('active', 'needs_review', 'merged', 'anonymised')),
    merged_into_id          UUID REFERENCES public.vms_visitors(id) ON DELETE SET NULL,
    first_property_id       UUID REFERENCES public.properties(id) ON DELETE SET NULL,
    last_property_id        UUID REFERENCES public.properties(id) ON DELETE SET NULL,
    first_seen_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_visit_at           TIMESTAMPTZ,
    total_visits            INTEGER NOT NULL DEFAULT 0,
    created_by              UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One live profile per mobile per organisation. Merged/anonymised profiles drop out.
CREATE UNIQUE INDEX IF NOT EXISTS uq_vms_visitors_org_mobile
    ON public.vms_visitors (organization_id, mobile_e164)
    WHERE mobile_e164 IS NOT NULL AND identity_status IN ('active', 'needs_review');
CREATE INDEX IF NOT EXISTS idx_vms_visitors_org_name
    ON public.vms_visitors (organization_id, lower(full_name));
CREATE INDEX IF NOT EXISTS idx_vms_visitors_org_last_visit
    ON public.vms_visitors (organization_id, last_visit_at DESC);

-- ----------------------------------------------------------------------------
-- 3. Consents (OTP contact, photo, face, ID, data processing) — withdrawable
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vms_visitor_consents (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id   UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    property_id       UUID REFERENCES public.properties(id) ON DELETE SET NULL,
    visitor_ref_id    UUID NOT NULL REFERENCES public.vms_visitors(id) ON DELETE CASCADE,
    purpose           TEXT NOT NULL
                      CHECK (purpose IN ('contact_otp', 'photo', 'face', 'id_verification', 'data_processing')),
    notice_version    TEXT NOT NULL,
    method            TEXT NOT NULL CHECK (method IN ('otp', 'tap', 'reception_recorded')),
    otp_challenge_id  UUID,
    granted_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    withdrawn_at      TIMESTAMPTZ,
    withdrawn_reason  TEXT,
    captured_by       UUID REFERENCES public.users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_vms_visitor_consents_visitor
    ON public.vms_visitor_consents (visitor_ref_id, purpose, granted_at DESC);

-- ----------------------------------------------------------------------------
-- 4. ID verification results — masked reference only, never a full Aadhaar number
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vms_id_verifications (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id  UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    property_id      UUID REFERENCES public.properties(id) ON DELETE SET NULL,
    visitor_ref_id   UUID NOT NULL REFERENCES public.vms_visitors(id) ON DELETE CASCADE,
    visit_id         UUID REFERENCES public.visitor_logs(id) ON DELETE SET NULL,
    -- aadhaar_secure_qr = signed QR checked against UIDAI's certificate (offline).
    -- aadhaar_sighted   = card seen / old unsigned QR. Others are sighted by a guard.
    method           TEXT NOT NULL CHECK (method IN (
                         'aadhaar_secure_qr', 'aadhaar_sighted', 'driving_licence', 'pan',
                         'passport', 'voter_id', 'company_id', 'other')),
    result           TEXT NOT NULL CHECK (result IN ('verified', 'sighted', 'failed')),
    masked_ref       TEXT,
    verified_name    TEXT,
    name_match       BOOLEAN,
    signature_valid  BOOLEAN,
    failure_reason   TEXT,
    verified_by      UUID REFERENCES public.users(id) ON DELETE SET NULL,
    verified_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Hard guarantees: an Aadhaar row can only hold XXXX-XXXX-1234, and no row can
    -- hold a 12-digit run (a full Aadhaar number) in its reference.
    CONSTRAINT vms_id_aadhaar_masked CHECK (
        method NOT LIKE 'aadhaar%' OR masked_ref IS NULL OR masked_ref ~ '^XXXX-XXXX-[0-9]{4}$'),
    CONSTRAINT vms_id_no_full_number CHECK (
        masked_ref IS NULL OR (length(masked_ref) <= 24 AND masked_ref !~ '[0-9]{12}'))
);
CREATE INDEX IF NOT EXISTS idx_vms_id_verifications_visitor
    ON public.vms_id_verifications (visitor_ref_id, verified_at DESC);

-- ----------------------------------------------------------------------------
-- 5. Kiosk devices (pairing; enforced from P0.5)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vms_kiosk_devices (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id     UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    property_id         UUID NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
    label               TEXT NOT NULL,
    -- sha256 of the device token / short pairing code. Raw values are never stored.
    token_hash          TEXT UNIQUE,
    pairing_code_hash   TEXT,
    pairing_expires_at  TIMESTAMPTZ,
    paired_at           TIMESTAMPTZ,
    last_seen_at        TIMESTAMPTZ,
    revoked_at          TIMESTAMPTZ,
    revoked_by          UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_by          UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vms_kiosk_devices_property
    ON public.vms_kiosk_devices (property_id) WHERE revoked_at IS NULL;

-- ----------------------------------------------------------------------------
-- 6. New columns on visitor_logs (all nullable; nothing existing changes)
-- ----------------------------------------------------------------------------
ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS visitor_ref_id UUID REFERENCES public.vms_visitors(id) ON DELETE SET NULL;
ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS visit_state TEXT;
ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS source TEXT;
ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS checkout_token_hash TEXT;
ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS expected_arrival_at TIMESTAMPTZ;
ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS expected_departure_at TIMESTAMPTZ;
ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS otp_verified_at TIMESTAMPTZ;
ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS id_verification_id UUID REFERENCES public.vms_id_verifications(id) ON DELETE SET NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visitor_logs_visit_state_check') THEN
        ALTER TABLE public.visitor_logs ADD CONSTRAINT visitor_logs_visit_state_check CHECK (
            visit_state IS NULL OR visit_state IN (
                'ARRIVED', 'PENDING_VERIFICATION', 'PENDING_APPROVAL', 'CHECKED_IN',
                'CHECKED_OUT', 'REJECTED', 'CANCELLED', 'MANUALLY_CLOSED'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visitor_logs_source_check') THEN
        ALTER TABLE public.visitor_logs ADD CONSTRAINT visitor_logs_source_check CHECK (
            source IS NULL OR source IN ('legacy', 'kiosk', 'walk_in', 'invitation', 'qr', 'face', 'manual'));
    END IF;
END $$;

-- A retried check-in with the same key cannot create a second visit.
CREATE UNIQUE INDEX IF NOT EXISTS uq_visitor_logs_idempotency
    ON public.visitor_logs (property_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_visitor_logs_checkout_token
    ON public.visitor_logs (checkout_token_hash) WHERE checkout_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_visitor_logs_visitor_ref
    ON public.visitor_logs (visitor_ref_id, checkin_time DESC);
CREATE INDEX IF NOT EXISTS idx_visitor_logs_property_state
    ON public.visitor_logs (property_id, visit_state);

-- ----------------------------------------------------------------------------
-- 7. Append-only visit event history
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vms_visit_events (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    visit_id         UUID NOT NULL REFERENCES public.visitor_logs(id) ON DELETE CASCADE,
    organization_id  UUID,
    property_id      UUID,
    event_type       TEXT NOT NULL,
    from_state       TEXT,
    to_state         TEXT,
    actor_user_id    UUID,
    actor_kind       TEXT NOT NULL DEFAULT 'system'
                     CHECK (actor_kind IN ('user', 'kiosk', 'visitor', 'system', 'legacy')),
    reason           TEXT,
    details          JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vms_visit_events_visit
    ON public.vms_visit_events (visit_id, created_at);
CREATE INDEX IF NOT EXISTS idx_vms_visit_events_property
    ON public.vms_visit_events (property_id, created_at DESC);

-- Events can never be edited, and only removed when their visit row is removed
-- (cascade runs inside a foreign-key trigger, so pg_trigger_depth() > 1).
CREATE OR REPLACE FUNCTION public.fn_vms_visit_events_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' OR pg_trigger_depth() <= 1 THEN
        RAISE EXCEPTION 'vms_visit_events is append-only';
    END IF;
    RETURN OLD;
END $$;

DROP TRIGGER IF EXISTS trg_vms_visit_events_immutable ON public.vms_visit_events;
CREATE TRIGGER trg_vms_visit_events_immutable
    BEFORE UPDATE OR DELETE ON public.vms_visit_events
    FOR EACH ROW EXECUTE FUNCTION public.fn_vms_visit_events_immutable();

-- ----------------------------------------------------------------------------
-- 8. Generalised OTP + org-level VMS policy (extends existing VMS Face tables)
-- ----------------------------------------------------------------------------
ALTER TABLE public.vms_face_otp_challenges ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'face_consent';
ALTER TABLE public.vms_face_otp_challenges ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE public.vms_face_otp_challenges ADD COLUMN IF NOT EXISTS visitor_ref_id UUID REFERENCES public.vms_visitors(id) ON DELETE SET NULL;
ALTER TABLE public.vms_face_otp_challenges ADD COLUMN IF NOT EXISTS fallback_sent_at TIMESTAMPTZ;

-- Allow 'email' delivery alongside the existing 'screen_test' / 'whatsapp'.
DO $$
DECLARE
    c RECORD;
BEGIN
    FOR c IN
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'public.vms_face_otp_challenges'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%delivery%'
          AND conname <> 'vms_otp_delivery_check'
    LOOP
        EXECUTE format('ALTER TABLE public.vms_face_otp_challenges DROP CONSTRAINT %I', c.conname);
    END LOOP;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vms_otp_delivery_check') THEN
        ALTER TABLE public.vms_face_otp_challenges ADD CONSTRAINT vms_otp_delivery_check
            CHECK (delivery IN ('screen_test', 'whatsapp', 'email'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vms_otp_purpose_check') THEN
        ALTER TABLE public.vms_face_otp_challenges ADD CONSTRAINT vms_otp_purpose_check
            CHECK (purpose IN ('face_consent', 'walk_in', 'invitation', 'checkout', 'profile'));
    END IF;
END $$;

-- Org floor that properties cannot weaken (validated in backend/lib/vms/settings.ts).
ALTER TABLE public.vms_face_settings ADD COLUMN IF NOT EXISTS vms_policy JSONB NOT NULL DEFAULT '{}'::jsonb;

-- ----------------------------------------------------------------------------
-- 9. Lifecycle rules
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.vms_transition_allowed(p_from TEXT, p_to TEXT)
RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE AS $$
    SELECT (p_from, p_to) IN (
        ('ARRIVED', 'PENDING_VERIFICATION'), ('ARRIVED', 'PENDING_APPROVAL'), ('ARRIVED', 'CHECKED_IN'),
        ('ARRIVED', 'REJECTED'), ('ARRIVED', 'CANCELLED'), ('ARRIVED', 'CHECKED_OUT'),
        ('PENDING_VERIFICATION', 'PENDING_APPROVAL'), ('PENDING_VERIFICATION', 'CHECKED_IN'),
        ('PENDING_VERIFICATION', 'REJECTED'), ('PENDING_VERIFICATION', 'CANCELLED'),
        ('PENDING_VERIFICATION', 'MANUALLY_CLOSED'), ('PENDING_VERIFICATION', 'CHECKED_OUT'),
        ('PENDING_APPROVAL', 'PENDING_VERIFICATION'), ('PENDING_APPROVAL', 'CHECKED_IN'),
        ('PENDING_APPROVAL', 'REJECTED'), ('PENDING_APPROVAL', 'CANCELLED'),
        ('PENDING_APPROVAL', 'MANUALLY_CLOSED'), ('PENDING_APPROVAL', 'CHECKED_OUT'),
        ('CHECKED_IN', 'CHECKED_OUT'), ('CHECKED_IN', 'MANUALLY_CLOSED')
    )
$$;

-- Find or create the visitor profile for a visit. Never blocks a check-in.
CREATE OR REPLACE FUNCTION public.vms_resolve_visitor(
    p_org UUID, p_property UUID, p_mobile TEXT, p_name TEXT, p_company TEXT, p_created_by UUID)
RETURNS UUID
LANGUAGE plpgsql AS $$
DECLARE
    v_mobile TEXT := public.vms_normalize_mobile(p_mobile);
    v_id     UUID;
    v_name   TEXT;
BEGIN
    IF v_mobile IS NULL OR p_org IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT id, full_name INTO v_id, v_name
    FROM public.vms_visitors
    WHERE organization_id = p_org AND mobile_e164 = v_mobile
      AND identity_status IN ('active', 'needs_review')
    FOR UPDATE;

    IF v_id IS NULL THEN
        INSERT INTO public.vms_visitors (organization_id, full_name, mobile_e164, company, first_property_id, last_property_id, created_by)
        VALUES (p_org, coalesce(nullif(trim(p_name), ''), 'Unknown'), v_mobile, nullif(trim(p_company), ''), p_property, p_property, p_created_by)
        ON CONFLICT (organization_id, mobile_e164)
            WHERE mobile_e164 IS NOT NULL AND identity_status IN ('active', 'needs_review')
            DO NOTHING
        RETURNING id INTO v_id;

        IF v_id IS NULL THEN
            SELECT id INTO v_id FROM public.vms_visitors
            WHERE organization_id = p_org AND mobile_e164 = v_mobile
              AND identity_status IN ('active', 'needs_review');
        END IF;
    ELSIF public.vms_name_key(p_name) <> '' AND public.vms_name_key(p_name) <> public.vms_name_key(v_name) THEN
        -- Same phone, different name: keep the link, ask an admin to confirm.
        UPDATE public.vms_visitors SET identity_status = 'needs_review', updated_at = NOW()
        WHERE id = v_id AND identity_status = 'active';
    END IF;

    RETURN v_id;
END $$;

-- ----------------------------------------------------------------------------
-- 10. Back-fill (only new columns; idempotent — safe to re-run)
-- ----------------------------------------------------------------------------
WITH v AS (
    SELECT organization_id, property_id, public.vms_normalize_mobile(mobile) AS m,
           name, coming_from, coalesce(checkin_time, created_at) AS t
    FROM public.visitor_logs
    WHERE visitor_ref_id IS NULL
), agg AS (
    SELECT organization_id, m,
           (array_agg(name ORDER BY t DESC))[1] AS latest_name,
           (array_agg(coming_from ORDER BY t DESC) FILTER (WHERE coalesce(trim(coming_from), '') <> ''))[1] AS company,
           (array_agg(property_id ORDER BY t ASC))[1]  AS first_prop,
           (array_agg(property_id ORDER BY t DESC))[1] AS last_prop,
           min(t) AS first_t,
           max(t) AS last_t,
           count(DISTINCT public.vms_name_key(name)) AS name_count
    FROM v
    WHERE m IS NOT NULL
    GROUP BY organization_id, m
)
INSERT INTO public.vms_visitors (organization_id, full_name, mobile_e164, company, first_property_id, last_property_id,
                                 first_seen_at, last_visit_at, identity_status)
SELECT organization_id, coalesce(nullif(trim(latest_name), ''), 'Unknown'), m, company, first_prop, last_prop,
       coalesce(first_t, NOW()), last_t,
       CASE WHEN name_count > 1 THEN 'needs_review' ELSE 'active' END
FROM agg
ON CONFLICT (organization_id, mobile_e164)
    WHERE mobile_e164 IS NOT NULL AND identity_status IN ('active', 'needs_review')
    DO NOTHING;

UPDATE public.visitor_logs vl
SET visitor_ref_id = vv.id
FROM public.vms_visitors vv
WHERE vl.visitor_ref_id IS NULL
  AND vv.organization_id = vl.organization_id
  AND vv.mobile_e164 = public.vms_normalize_mobile(vl.mobile)
  AND vv.identity_status IN ('active', 'needs_review');

-- Old rows: checked_out → CHECKED_OUT, anything else → CHECKED_IN (they were let in).
UPDATE public.visitor_logs
SET visit_state = CASE WHEN status = 'checked_out' THEN 'CHECKED_OUT' ELSE 'CHECKED_IN' END,
    source      = coalesce(source, 'legacy')
WHERE visit_state IS NULL;

UPDATE public.vms_visitors vv
SET total_visits = s.n,
    last_visit_at = greatest(vv.last_visit_at, s.last_t),
    updated_at = NOW()
FROM (
    SELECT visitor_ref_id, count(*) AS n, max(coalesce(checkin_time, created_at)) AS last_t
    FROM public.visitor_logs
    WHERE visitor_ref_id IS NOT NULL
    GROUP BY visitor_ref_id
) s
WHERE s.visitor_ref_id = vv.id;

INSERT INTO public.vms_visit_events (visit_id, organization_id, property_id, event_type, to_state, actor_kind, details, created_at)
SELECT vl.id, vl.organization_id, vl.property_id, 'LEGACY_IMPORTED', vl.visit_state, 'system',
       jsonb_build_object('status', vl.status, 'approval_status', vl.approval_status),
       coalesce(vl.checkin_time, vl.created_at, NOW())
FROM public.visitor_logs vl
WHERE NOT EXISTS (SELECT 1 FROM public.vms_visit_events e WHERE e.visit_id = vl.id);

-- ----------------------------------------------------------------------------
-- 11. Triggers that keep old code and new columns in step
-- ----------------------------------------------------------------------------

-- New rows written by the CURRENT kiosk/dashboard get a state, a source and a profile.
CREATE OR REPLACE FUNCTION public.fn_vms_visit_before_insert()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.visit_state IS NULL THEN
        NEW.visit_state := CASE WHEN NEW.status = 'checked_out' THEN 'CHECKED_OUT' ELSE 'CHECKED_IN' END;
    END IF;
    IF NEW.source IS NULL THEN
        NEW.source := 'legacy';
    END IF;
    IF NEW.visitor_ref_id IS NULL THEN
        BEGIN
            NEW.visitor_ref_id := public.vms_resolve_visitor(
                NEW.organization_id, NEW.property_id, NEW.mobile, NEW.name, NEW.coming_from, NEW.created_by);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'vms_resolve_visitor failed for visit %: %', NEW.visitor_id, SQLERRM;
        END;
    END IF;
    RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.fn_vms_visit_after_insert()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    BEGIN
        IF NEW.visitor_ref_id IS NOT NULL THEN
            UPDATE public.vms_visitors
            SET total_visits = total_visits + 1,
                last_visit_at = greatest(last_visit_at, coalesce(NEW.checkin_time, NEW.created_at, NOW())),
                last_property_id = NEW.property_id,
                updated_at = NOW()
            WHERE id = NEW.visitor_ref_id;
        END IF;

        INSERT INTO public.vms_visit_events (visit_id, organization_id, property_id, event_type, to_state,
                                             actor_user_id, actor_kind, reason, details)
        VALUES (NEW.id, NEW.organization_id, NEW.property_id, 'CREATED', NEW.visit_state,
                coalesce(public.vms_actor_id(), NEW.created_by),
                coalesce(public.vms_actor_kind(), CASE WHEN NEW.source = 'legacy' THEN 'legacy' ELSE 'user' END),
                nullif(current_setting('vms.reason', true), ''),
                jsonb_build_object('source', NEW.source));
    EXCEPTION WHEN OTHERS THEN
        -- Bookkeeping must never fail a live check-in.
        RAISE WARNING 'vms after-insert bookkeeping failed for visit %: %', NEW.visitor_id, SQLERRM;
    END;
    RETURN NULL;
END $$;

-- Old code changes `status`; new code changes `visit_state`. Keep both in step and
-- refuse impossible transitions (duplicate checkout, check-in after checkout, ...).
CREATE OR REPLACE FUNCTION public.fn_vms_visit_before_update()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status
       AND NEW.visit_state IS NOT DISTINCT FROM OLD.visit_state
       AND NEW.status = 'checked_out'
       AND OLD.visit_state IS NOT NULL
       AND OLD.visit_state NOT IN ('CHECKED_OUT', 'MANUALLY_CLOSED', 'REJECTED', 'CANCELLED') THEN
        NEW.visit_state := 'CHECKED_OUT';
    END IF;

    IF NEW.visit_state IS DISTINCT FROM OLD.visit_state AND OLD.visit_state IS NOT NULL THEN
        IF NEW.visit_state IS NULL OR NOT public.vms_transition_allowed(OLD.visit_state, NEW.visit_state) THEN
            RAISE EXCEPTION 'VMS_INVALID_TRANSITION: % -> %', OLD.visit_state, coalesce(NEW.visit_state, 'NULL')
                USING ERRCODE = 'P0001';
        END IF;
        IF NEW.visit_state IN ('CHECKED_OUT', 'MANUALLY_CLOSED', 'REJECTED', 'CANCELLED') THEN
            NEW.status := 'checked_out';
            NEW.checkout_time := coalesce(NEW.checkout_time, NOW());
        END IF;
        IF NEW.visit_state = 'REJECTED' THEN
            NEW.approval_status := 'rejected';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.fn_vms_visit_after_update()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
    v_details JSONB;
BEGIN
    BEGIN
        v_details := coalesce(nullif(current_setting('vms.details', true), '')::jsonb, '{}'::jsonb);
    EXCEPTION WHEN OTHERS THEN
        v_details := '{}'::jsonb;
    END;

    IF NEW.visit_state IS DISTINCT FROM OLD.visit_state AND OLD.visit_state IS NOT NULL THEN
        INSERT INTO public.vms_visit_events (visit_id, organization_id, property_id, event_type, from_state, to_state,
                                             actor_user_id, actor_kind, reason, details)
        VALUES (NEW.id, NEW.organization_id, NEW.property_id, 'STATE_CHANGED', OLD.visit_state, NEW.visit_state,
                public.vms_actor_id(), coalesce(public.vms_actor_kind(), 'legacy'),
                nullif(current_setting('vms.reason', true), ''), v_details);
    END IF;

    IF NEW.approval_status IS DISTINCT FROM OLD.approval_status THEN
        INSERT INTO public.vms_visit_events (visit_id, organization_id, property_id, event_type, from_state, to_state,
                                             actor_user_id, actor_kind, reason, details)
        VALUES (NEW.id, NEW.organization_id, NEW.property_id, 'APPROVAL_CHANGED', OLD.visit_state, NEW.visit_state,
                public.vms_actor_id(), coalesce(public.vms_actor_kind(), 'legacy'),
                nullif(current_setting('vms.reason', true), ''),
                v_details || jsonb_build_object('from', OLD.approval_status, 'to', NEW.approval_status));
    END IF;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_vms_visit_before_insert ON public.visitor_logs;
CREATE TRIGGER trg_vms_visit_before_insert
    BEFORE INSERT ON public.visitor_logs
    FOR EACH ROW EXECUTE FUNCTION public.fn_vms_visit_before_insert();

DROP TRIGGER IF EXISTS trg_vms_visit_after_insert ON public.visitor_logs;
CREATE TRIGGER trg_vms_visit_after_insert
    AFTER INSERT ON public.visitor_logs
    FOR EACH ROW EXECUTE FUNCTION public.fn_vms_visit_after_insert();

DROP TRIGGER IF EXISTS trg_vms_visit_before_update ON public.visitor_logs;
CREATE TRIGGER trg_vms_visit_before_update
    BEFORE UPDATE ON public.visitor_logs
    FOR EACH ROW EXECUTE FUNCTION public.fn_vms_visit_before_update();

DROP TRIGGER IF EXISTS trg_vms_visit_after_update ON public.visitor_logs;
CREATE TRIGGER trg_vms_visit_after_update
    AFTER UPDATE ON public.visitor_logs
    FOR EACH ROW EXECUTE FUNCTION public.fn_vms_visit_after_update();

-- ----------------------------------------------------------------------------
-- 12. The one way new code changes a visit's state (atomic, audited)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.vms_transition_visit(
    p_visit_id   UUID,
    p_to_state   TEXT,
    p_actor_id   UUID,
    p_actor_kind TEXT,
    p_reason     TEXT DEFAULT NULL,
    p_details    JSONB DEFAULT '{}'::jsonb)
RETURNS public.visitor_logs
LANGUAGE plpgsql AS $$
DECLARE
    v_from TEXT;
    v_row  public.visitor_logs;
BEGIN
    PERFORM set_config('vms.actor_id', coalesce(p_actor_id::text, ''), true);
    PERFORM set_config('vms.actor_kind', coalesce(p_actor_kind, 'user'), true);
    PERFORM set_config('vms.reason', coalesce(p_reason, ''), true);
    PERFORM set_config('vms.details', coalesce(p_details, '{}'::jsonb)::text, true);

    SELECT visit_state INTO v_from FROM public.visitor_logs WHERE id = p_visit_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'VMS_VISIT_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;
    IF v_from IS NOT DISTINCT FROM p_to_state THEN
        RAISE EXCEPTION 'VMS_ALREADY_IN_STATE: %', p_to_state USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.visitor_logs
    SET visit_state  = p_to_state,
        checkin_time = CASE WHEN p_to_state = 'CHECKED_IN' THEN NOW() ELSE checkin_time END
    WHERE id = p_visit_id
    RETURNING * INTO v_row;

    RETURN v_row;
END $$;

-- ----------------------------------------------------------------------------
-- 13. RLS + execute rights (service role only)
-- ----------------------------------------------------------------------------
ALTER TABLE public.vms_visitors          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vms_visitor_consents  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vms_id_verifications  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vms_kiosk_devices     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vms_visit_events      ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION public.vms_resolve_visitor(UUID, UUID, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vms_transition_visit(UUID, TEXT, UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vms_resolve_visitor(UUID, UUID, TEXT, TEXT, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.vms_transition_visit(UUID, TEXT, UUID, TEXT, TEXT, JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- ----------------------------------------------------------------------------
-- VERIFY (run after COMMIT; every number should match the comment)
-- ----------------------------------------------------------------------------
-- Same number of visits as the backup (expect equal):
--   SELECT (SELECT count(*) FROM public.visitor_logs) AS visits_now,
--          (SELECT count(*) FROM public.vms_backup_visitor_logs_20261209) AS visits_backup;
-- No old column changed (expect 0):
--   SELECT count(*) FROM public.visitor_logs v
--   JOIN public.vms_backup_visitor_logs_20261209 b USING (id)
--   WHERE (v.visitor_id, v.name, v.mobile, v.status, v.approval_status, v.photo_url, v.checkin_time, v.checkout_time)
--         IS DISTINCT FROM (b.visitor_id, b.name, b.mobile, b.status, b.approval_status, b.photo_url, b.checkin_time, b.checkout_time);
-- Profiles created / visits linked / visits without a usable mobile:
--   SELECT identity_status, count(*) FROM public.vms_visitors GROUP BY 1;
--   SELECT count(*) FILTER (WHERE visitor_ref_id IS NOT NULL) AS linked,
--          count(*) FILTER (WHERE visitor_ref_id IS NULL) AS no_mobile FROM public.visitor_logs;
-- Every visit has a state and an event (expect 0 and 0):
--   SELECT count(*) FROM public.visitor_logs WHERE visit_state IS NULL;
--   SELECT count(*) FROM public.visitor_logs v WHERE NOT EXISTS (SELECT 1 FROM public.vms_visit_events e WHERE e.visit_id = v.id);
-- No notification was queued by this script (expect 0):
--   SELECT count(*) FROM public.event_outbox WHERE event_type LIKE 'VISITOR_%' AND created_at > now() - interval '10 minutes';
