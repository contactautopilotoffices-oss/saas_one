-- Reserve part of each review batch for tickets with the oldest or no review.
-- Otherwise minute-by-minute SLA rechecks can keep taking every slot indefinitely.
-- shortcut: two coverage slots per six-ticket batch, raise capacity when the open-ticket backlog outgrows this cadence.
CREATE OR REPLACE FUNCTION public.pratiksha_due_tickets(batch_limit integer DEFAULT 12)
RETURNS TABLE(ticket_id uuid, organization_id uuid, property_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    WITH settings AS (SELECT least(greatest(batch_limit, 1), 25) AS size),
    due AS MATERIALIZED (
        SELECT t.id AS ticket_id, c.organization_id, c.property_id, t.sla_deadline, r.checked_at,
               CASE
                   WHEN t.sla_deadline IS NOT NULL AND t.sla_paused IS NOT TRUE
                        AND t.sla_deadline <= now() + interval '2 hours' THEN 0
                   WHEN (r.review->>'nextCheckAt')::timestamptz <= now() THEN 1
                   ELSE 2
               END AS risk_priority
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
    ),
    ranked AS (
        SELECT due.*,
               row_number() OVER (ORDER BY risk_priority, sla_deadline ASC NULLS LAST, checked_at ASC NULLS FIRST, ticket_id) AS risk_rank,
               row_number() OVER (ORDER BY checked_at ASC NULLS FIRST, risk_priority, sla_deadline ASC NULLS LAST, ticket_id) AS coverage_rank
        FROM due
    )
    SELECT ranked.ticket_id, ranked.organization_id, ranked.property_id
    FROM ranked CROSS JOIN settings
    ORDER BY CASE
        WHEN risk_rank <= settings.size - CASE WHEN settings.size >= 3 THEN greatest(1, settings.size / 3) ELSE 0 END THEN 0
        WHEN coverage_rank <= CASE WHEN settings.size >= 3 THEN greatest(1, settings.size / 3) ELSE 0 END THEN 1
        ELSE 2
    END, risk_rank
    LIMIT least(greatest(batch_limit, 1), 25)
$$;
REVOKE ALL ON FUNCTION public.pratiksha_due_tickets(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pratiksha_due_tickets(integer) TO service_role;
