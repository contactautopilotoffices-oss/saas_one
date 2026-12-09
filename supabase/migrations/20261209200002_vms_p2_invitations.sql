-- ============================================================================
-- VMS P2 — PRE-REGISTRATION, QR PASSES, PRIVATE PHOTOS (additive only)
-- Requires: 20261209200001_vms_p1_foundation.sql
-- Plan: docs/vms/VMS_IMPLEMENTATION_PLAN.md
-- ----------------------------------------------------------------------------
--   * vms_invitations / vms_invitation_guests: an employee or tenant invites a
--     visitor; the visitor registers on /visitor/register/<token>; a QR pass is
--     issued once policy is met; reception scans it on arrival.
--     Only sha256 hashes of the registration and pass tokens are stored.
--   * visitor_logs.invitation_id links the arrival visit back to its invitation.
--   * Private storage bucket vms-private for new visitor photos (signed URLs).
--     The existing public bucket visitor-photos is NOT touched.
--   * fn_vms_visitors_outbox: unchanged for every existing (legacy) path. Visits
--     created by the new VMS screens that need no approval no longer send a
--     misleading "approve this visitor" message; the new code sends "arrived".
-- ACCESS: RLS on, no policies (service role only).
-- ROLLBACK: sql/vms_p2_invitations_rollback.sql
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.vms_invitations (
    id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id       UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    property_id           UUID NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
    host_user_id          UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_by            UUID REFERENCES public.users(id) ON DELETE SET NULL,
    visitor_ref_id        UUID REFERENCES public.vms_visitors(id) ON DELETE SET NULL,
    visitor_name          TEXT NOT NULL,
    mobile_e164           TEXT NOT NULL,
    email                 TEXT,
    company               TEXT,
    purpose               TEXT,
    category              TEXT NOT NULL DEFAULT 'visitor',
    visit_date            DATE NOT NULL,
    expected_arrival_at   TIMESTAMPTZ,
    expected_departure_at TIMESTAMPTZ,
    guest_count           INTEGER NOT NULL DEFAULT 0 CHECK (guest_count BETWEEN 0 AND 20),
    notes                 TEXT,
    state                 TEXT NOT NULL DEFAULT 'INVITED' CHECK (state IN (
                              'INVITED', 'REGISTRATION_COMPLETED', 'PENDING_APPROVAL', 'READY_FOR_ARRIVAL',
                              'ARRIVED', 'REJECTED', 'CANCELLED', 'EXPIRED')),
    approval_status       TEXT NOT NULL DEFAULT 'not_required'
                          CHECK (approval_status IN ('not_required', 'pending', 'approved', 'rejected')),
    approved_by           UUID REFERENCES public.users(id) ON DELETE SET NULL,
    approved_at           TIMESTAMPTZ,
    rejection_reason      TEXT,
    token_hash            TEXT NOT NULL UNIQUE,
    token_expires_at      TIMESTAMPTZ NOT NULL,
    pass_token_hash       TEXT UNIQUE,
    pass_issued_at        TIMESTAMPTZ,
    registered_at         TIMESTAMPTZ,
    otp_verified_at       TIMESTAMPTZ,
    id_verification_id    UUID REFERENCES public.vms_id_verifications(id) ON DELETE SET NULL,
    photo_path            TEXT,
    consent_at            TIMESTAMPTZ,
    consent_version       TEXT,
    visit_id              UUID REFERENCES public.visitor_logs(id) ON DELETE SET NULL,
    cancelled_by          UUID REFERENCES public.users(id) ON DELETE SET NULL,
    cancelled_at          TIMESTAMPTZ,
    cancel_reason         TEXT,
    last_sent_at          TIMESTAMPTZ,
    send_count            INTEGER NOT NULL DEFAULT 0,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vms_invitations_property_date
    ON public.vms_invitations (property_id, visit_date, state);
CREATE INDEX IF NOT EXISTS idx_vms_invitations_host
    ON public.vms_invitations (host_user_id, visit_date DESC);
CREATE INDEX IF NOT EXISTS idx_vms_invitations_mobile
    ON public.vms_invitations (organization_id, mobile_e164, visit_date DESC);

CREATE TABLE IF NOT EXISTS public.vms_invitation_guests (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    invitation_id  UUID NOT NULL REFERENCES public.vms_invitations(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    mobile_e164    TEXT,
    visit_id       UUID REFERENCES public.visitor_logs(id) ON DELETE SET NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vms_invitation_guests_invitation
    ON public.vms_invitation_guests (invitation_id);

ALTER TABLE public.visitor_logs ADD COLUMN IF NOT EXISTS invitation_id UUID REFERENCES public.vms_invitations(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_visitor_logs_invitation
    ON public.visitor_logs (invitation_id) WHERE invitation_id IS NOT NULL;

ALTER TABLE public.vms_invitations       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vms_invitation_guests ENABLE ROW LEVEL SECURITY;

-- Private bucket for new visitor photos. Served only through signed URLs.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('vms-private', 'vms-private', false, 512000, ARRAY['image/webp', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO NOTHING;

-- Same function as 20260910000004, plus one early return for new-VMS visits that
-- need no approval. Legacy rows (source 'legacy' or NULL) behave exactly as before.
CREATE OR REPLACE FUNCTION public.fn_vms_visitors_outbox()
RETURNS TRIGGER AS $$
DECLARE
    v_event_type TEXT;
    v_payload JSONB;
    v_org_id UUID;
    v_property_name TEXT;
    v_host_id UUID;
    v_host_name TEXT;
    v_host_email TEXT;
    v_host_phone TEXT;
    v_app_status TEXT;
    v_old_app_status TEXT;
BEGIN
    v_app_status := COALESCE(NEW.approval_status, 'approved');
    v_old_app_status := CASE WHEN TG_OP = 'UPDATE' THEN OLD.approval_status ELSE NULL END;
    v_host_id := COALESCE(NEW.host_id, NEW.whom_to_meet_uid);

    -- Determine Event Type
    IF TG_OP = 'INSERT' THEN
        v_event_type := 'VISITOR_APPROVAL_REQUESTED';
    ELSIF TG_OP = 'UPDATE' THEN
        IF v_app_status = 'approved' AND (v_old_app_status IS NULL OR v_old_app_status != 'approved') THEN
            v_event_type := 'VISITOR_APPROVED';
        ELSIF v_app_status = 'rejected' AND (v_old_app_status IS NULL OR v_old_app_status != 'rejected') THEN
            v_event_type := 'VISITOR_REJECTED';
        END IF;
    END IF;

    -- New VMS screens notify the host themselves when no approval is needed.
    IF TG_OP = 'INSERT' AND v_app_status = 'approved' AND coalesce(NEW.source, 'legacy') <> 'legacy' THEN
        RETURN NEW;
    END IF;

    IF v_event_type IS NULL THEN
        RETURN NEW;
    END IF;

    -- Resolve property & organization_id
    IF NEW.property_id IS NOT NULL THEN
        SELECT organization_id, name
        INTO v_org_id, v_property_name
        FROM public.properties
        WHERE id = NEW.property_id;
    END IF;

    IF v_org_id IS NULL AND NEW.organization_id IS NOT NULL THEN
        v_org_id := NEW.organization_id;
    END IF;

    -- Resolve host user details
    IF v_host_id IS NOT NULL THEN
        SELECT full_name, email, phone
        INTO v_host_name, v_host_email, v_host_phone
        FROM public.users
        WHERE id = v_host_id;
    END IF;

    -- Assemble payload
    v_payload := jsonb_build_object(
        'visitor_id', NEW.id,
        'id', NEW.id,
        'name', NEW.name,
        'phone', NEW.mobile,
        'email', NULL,
        'coming_from', NEW.coming_from,
        'purpose', NEW.category,
        'status', NEW.status,
        'approval_status', v_app_status,
        'property_id', NEW.property_id,
        'property_name', COALESCE(v_property_name, 'Property'),
        'organization_id', v_org_id,
        'host_user_id', v_host_id,
        'host_id', v_host_id,
        'host_name', COALESCE(v_host_name, NEW.whom_to_meet, 'Host'),
        'host_email', v_host_email,
        'host_phone', v_host_phone,
        'whom_to_meet', COALESCE(NEW.whom_to_meet, v_host_name, 'Host'),
        'checkin_time', COALESCE(NEW.checkin_time, NEW.created_at, NOW())
    );

    -- Insert into event_outbox
    INSERT INTO public.event_outbox (event_type, entity_id, payload)
    VALUES (v_event_type, NEW.id, v_payload);

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- VERIFY (run after COMMIT)
--   SELECT count(*) FROM public.vms_invitations;                              -- 0
--   SELECT id, public FROM storage.buckets WHERE id = 'vms-private';          -- public = false
--   SELECT count(*) FROM public.visitor_logs;                                 -- unchanged
