-- Pratiksha is opt-in per property. Existing ticket reviews remain the current-state cache.
CREATE TABLE IF NOT EXISTS public.pratiksha_property_config (
    property_id uuid PRIMARY KEY REFERENCES public.properties(id) ON DELETE CASCADE,
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    mode text NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'review', 'live')),
    push_enabled boolean NOT NULL DEFAULT false,
    follow_up_minutes integer NOT NULL DEFAULT 120 CHECK (follow_up_minutes BETWEEN 15 AND 1440),
    stale_hours integer NOT NULL DEFAULT 24 CHECK (stale_hours BETWEEN 1 AND 720),
    max_push_per_ticket integer NOT NULL DEFAULT 3 CHECK (max_push_per_ticket BETWEEN 1 AND 10),
    updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pratiksha_property_config_enabled ON public.pratiksha_property_config (organization_id, mode) WHERE mode <> 'off';

CREATE TABLE IF NOT EXISTS public.pratiksha_ticket_notes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
    ticket_id uuid NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
    event_key text NOT NULL,
    agent_key text NOT NULL CHECK (agent_key IN ('pratiksha', 'ira')),
    kind text NOT NULL CHECK (kind IN ('assessment', 'handoff', 'draft', 'push_sent', 'push_failed', 'reply', 'system')),
    body text NOT NULL,
    evidence jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(evidence) = 'array'),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, event_key)
);
CREATE INDEX IF NOT EXISTS pratiksha_ticket_notes_ticket ON public.pratiksha_ticket_notes (ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS pratiksha_ticket_comments_watch ON public.ticket_comments (ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS pratiksha_ticket_activity_watch ON public.ticket_activity_log (ticket_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.pratiksha_push_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
    ticket_id uuid NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
    recipient_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    event_key text NOT NULL,
    title text NOT NULL,
    message text NOT NULL,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'sent', 'ambiguous', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (organization_id, event_key)
);
CREATE INDEX IF NOT EXISTS pratiksha_push_outbox_due ON public.pratiksha_push_outbox (created_at) WHERE status = 'queued';

ALTER TABLE public.pratiksha_property_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pratiksha_ticket_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pratiksha_push_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pratiksha_property_config, public.pratiksha_ticket_notes, public.pratiksha_push_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.pratiksha_property_config, public.pratiksha_ticket_notes, public.pratiksha_push_outbox TO service_role;

-- Bounded work discovery covers never-seen tickets, changed tickets, replies, and scheduled checks.
CREATE OR REPLACE FUNCTION public.pratiksha_due_tickets(batch_limit integer DEFAULT 12)
RETURNS TABLE(ticket_id uuid, organization_id uuid, property_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    SELECT t.id, c.organization_id, c.property_id
    FROM public.pratiksha_property_config c
    JOIN public.properties p ON p.id = c.property_id AND p.organization_id = c.organization_id AND p.is_active = true
    JOIN public.oem_agents a ON a.organization_id = c.organization_id AND a.agent_key = 'pratiksha'
    JOIN public.tickets t ON t.property_id = c.property_id AND (t.organization_id = c.organization_id OR t.organization_id IS NULL)
    LEFT JOIN public.pratiksha_ticket_reviews r ON r.ticket_id = t.id
    WHERE c.mode IN ('review', 'live') AND a.status IN ('shadow', 'live')
      AND t.status NOT IN ('resolved', 'closed', 'completed')
      AND (r.ticket_id IS NULL OR r.checked_at < t.updated_at
           OR r.checked_at < now() - interval '6 hours'
           OR (r.review->>'nextCheckAt')::timestamptz <= now()
           OR EXISTS (SELECT 1 FROM public.ticket_comments tc WHERE tc.ticket_id = t.id AND tc.created_at > r.checked_at)
           OR EXISTS (SELECT 1 FROM public.ticket_activity_log ta WHERE ta.ticket_id = t.id AND ta.created_at > r.checked_at))
    ORDER BY CASE
        WHEN t.sla_deadline IS NOT NULL AND t.sla_paused IS NOT TRUE
             AND t.sla_deadline <= now() + interval '2 hours' THEN 0
        WHEN (r.review->>'nextCheckAt')::timestamptz <= now() THEN 1
        ELSE 2
    END, t.sla_deadline ASC NULLS LAST, r.checked_at ASC NULLS FIRST, t.id
    LIMIT least(greatest(batch_limit, 1), 25)
$$;
REVOKE ALL ON FUNCTION public.pratiksha_due_tickets(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pratiksha_due_tickets(integer) TO service_role;

-- The property row lock makes the per-ticket contact limit atomic across cron invocations.
CREATE OR REPLACE FUNCTION public.pratiksha_queue_push(
    p_organization_id uuid, p_property_id uuid, p_ticket_id uuid, p_recipient_id uuid,
    p_event_key text, p_title text, p_message text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE policy public.pratiksha_property_config%ROWTYPE;
DECLARE contact_count integer;
BEGIN
    SELECT * INTO policy FROM public.pratiksha_property_config
    WHERE organization_id = p_organization_id AND property_id = p_property_id FOR UPDATE;
    IF NOT FOUND OR policy.mode <> 'live' OR NOT policy.push_enabled THEN RETURN false; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.oem_agents WHERE organization_id = p_organization_id AND agent_key = 'pratiksha' AND status = 'live')
       OR NOT EXISTS (SELECT 1 FROM public.properties WHERE id = p_property_id AND organization_id = p_organization_id AND is_active = true)
       OR NOT EXISTS (SELECT 1 FROM public.tickets WHERE id = p_ticket_id AND property_id = p_property_id
                      AND (organization_id = p_organization_id OR organization_id IS NULL)) THEN RETURN false; END IF;
    SELECT count(*) INTO contact_count FROM public.pratiksha_push_outbox
    WHERE organization_id = p_organization_id AND ticket_id = p_ticket_id AND status <> 'cancelled';
    IF contact_count >= policy.max_push_per_ticket THEN RETURN false; END IF;
    INSERT INTO public.pratiksha_push_outbox (organization_id, property_id, ticket_id, recipient_id, event_key, title, message)
    VALUES (p_organization_id, p_property_id, p_ticket_id, p_recipient_id, p_event_key, p_title, p_message)
    ON CONFLICT (organization_id, event_key) DO NOTHING;
    RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION public.pratiksha_queue_push(uuid,uuid,uuid,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pratiksha_queue_push(uuid,uuid,uuid,uuid,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.pratiksha_claim_push(batch_limit integer DEFAULT 12)
RETURNS SETOF public.pratiksha_push_outbox
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    -- A process that died during a provider call is never resent automatically.
    UPDATE public.pratiksha_push_outbox SET status = 'ambiguous', updated_at = now()
    WHERE status = 'processing' AND updated_at < now() - interval '2 minutes';
    RETURN QUERY
    UPDATE public.pratiksha_push_outbox p SET status = 'processing', updated_at = now()
    FROM (SELECT id FROM public.pratiksha_push_outbox WHERE status = 'queued'
          ORDER BY created_at LIMIT least(greatest(batch_limit, 1), 25) FOR UPDATE SKIP LOCKED) due
    WHERE p.id = due.id RETURNING p.*;
END
$$;
REVOKE ALL ON FUNCTION public.pratiksha_claim_push(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pratiksha_claim_push(integer) TO service_role;
