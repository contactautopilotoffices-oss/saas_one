CREATE TABLE IF NOT EXISTS public.pratiksha_ticket_reviews (
    ticket_id uuid PRIMARY KEY REFERENCES public.tickets(id) ON DELETE CASCADE,
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    property_id uuid NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
    checked_at timestamptz NOT NULL,
    review jsonb NOT NULL CHECK (jsonb_typeof(review) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_pratiksha_ticket_reviews_property
    ON public.pratiksha_ticket_reviews (organization_id, property_id);

ALTER TABLE public.pratiksha_ticket_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pratiksha_ticket_reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.pratiksha_ticket_reviews TO service_role;
