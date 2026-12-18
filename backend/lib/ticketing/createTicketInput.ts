import { z } from 'zod';

// Body of POST /api/tickets. Callers: TicketCreateModal and TenantTicketingDashboard (camelCase), the AI layer and the
// MCP create_ticket action (camelCase, or snake_case via the MCP tool). Both spellings are still accepted.
//
// Ids must be real ids: propertyId is placed in a PostgREST .or() filter, where a crafted value could change the filter.
// z.guid() accepts any 8-4-4-4-12 hex id (z.uuid() would also check the version bits, which older rows may not have).
const id = z.guid('must be an id');
const optionalId = id.nullish();
// Validation only: no value is trimmed, re-cased or otherwise changed, so stored tickets look exactly as before.
const optionalText = (max: number) => z.string().max(max).nullish();

export const CreateTicketInput = z.object({
    description: z.string().max(20_000).refine(d => d.trim().length > 0, 'is required'),
    title: optionalText(300),
    property_id: optionalId,
    propertyId: optionalId,
    organization_id: optionalId,
    organizationId: optionalId,
    is_internal: z.boolean().nullish(),
    isInternal: z.boolean().nullish(),
    // Same values the AI layer and the priority ranking in the route use. An empty string still means "not set", as before.
    priority: z.preprocess(v => (v === '' ? undefined : v), z.enum(['low', 'medium', 'high', 'urgent', 'critical']).nullish()),
    department: optionalText(100),
    assignedTo: optionalId,
    photo_before_url: optionalText(8192),
    photoBeforeUrl: optionalText(8192),
    video_before_url: optionalText(8192),
    videoBeforeUrl: optionalText(8192),
})
    .refine(b => b.property_id || b.propertyId, { message: 'is required', path: ['propertyId'] })
    .refine(b => b.organization_id || b.organizationId, { message: 'is required', path: ['organizationId'] });

export type CreateTicketInput = z.infer<typeof CreateTicketInput>;

/** One readable line for a 400 response, e.g. "propertyId: must be an id; priority: Invalid option". */
export function describeTicketInputError(error: z.ZodError): string {
    return error.issues.map(i => (i.path.length ? i.path.join('.') + ': ' : '') + i.message).join('; ');
}
