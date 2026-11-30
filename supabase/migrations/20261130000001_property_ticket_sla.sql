ALTER TABLE public.tickets
    ADD COLUMN IF NOT EXISTS sla_enabled boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.apply_ticket_sla_setting()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.sla_enabled := NOT EXISTS (
            SELECT 1 FROM public.property_features
            WHERE property_id = NEW.property_id
              AND feature_key = 'ticket_sla'
              AND is_enabled IS FALSE
        );
    ELSE
        NEW.sla_enabled := OLD.sla_enabled;
    END IF;

    IF NOT NEW.sla_enabled THEN
        NEW.sla_hours := NULL;
        NEW.sla_deadline := NULL;
        NEW.sla_started := false;
        NEW.sla_breached := false;
        NEW.sla_paused := false;
        NEW.sla_paused_at := NULL;
        NEW.sla_pause_reason := NULL;
        NEW.total_paused_minutes := 0;
    END IF;

    RETURN NEW;
END;
$$;

-- Run after the auto-assignment trigger, which can populate the deadline on insert.
CREATE TRIGGER zz_apply_ticket_sla_setting
BEFORE INSERT OR UPDATE ON public.tickets
FOR EACH ROW EXECUTE FUNCTION public.apply_ticket_sla_setting();

REVOKE EXECUTE ON FUNCTION public.apply_ticket_sla_setting() FROM PUBLIC;
