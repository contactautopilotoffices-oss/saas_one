-- Migration: Remove test-lead/test-campaign filtering from fn_crm_leads_outbox()
-- Ensures every CRM lead from any campaign queues LEAD_CREATED / LEAD_ASSIGNED to event_outbox.

CREATE OR REPLACE FUNCTION public.fn_crm_leads_outbox()
RETURNS TRIGGER AS $$
DECLARE
    v_payload JSONB;
BEGIN
    -- Build comprehensive payload containing all row fields plus lead_id alias
    v_payload := to_jsonb(NEW) || jsonb_build_object('lead_id', NEW.id);

    IF TG_OP = 'INSERT' THEN
        -- Always queue LEAD_CREATED for general sales intake & admin notifications
        INSERT INTO public.event_outbox (event_type, entity_id, payload)
        VALUES ('LEAD_CREATED', NEW.id, v_payload);

        -- If lead is created with an assigned agent, also queue LEAD_ASSIGNED
        IF NEW.assigned_to IS NOT NULL THEN
            INSERT INTO public.event_outbox (event_type, entity_id, payload)
            VALUES ('LEAD_ASSIGNED', NEW.id, v_payload);
        END IF;

    ELSIF TG_OP = 'UPDATE' AND (NEW.assigned_to IS DISTINCT FROM OLD.assigned_to AND NEW.assigned_to IS NOT NULL) THEN
        -- When assigned agent changes on update
        INSERT INTO public.event_outbox (event_type, entity_id, payload)
        VALUES ('LEAD_ASSIGNED', NEW.id, v_payload);
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
