import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/frontend/utils/supabase/server';
import { createAdminClient } from '@/frontend/utils/supabase/admin';

/**
 * GET /api/tickets/[id]/people-roles
 *
 * The app roles of the person who raised a ticket and the person it is assigned to, as held
 * in their memberships (the same rows User Management shows). The browser cannot read other
 * people's membership rows (RLS), so the ticket page used to fall back to "Client" / "MST".
 *
 * Access: the ticket is read with the caller's own session, so only someone who can already
 * open the ticket gets an answer. Only the role names are returned.
 */
export async function GET(
    _request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id: ticketId } = await params;
        const supabase = await createClient();
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { data: ticket } = await supabase
            .from('tickets')
            .select('id, property_id, organization_id, raised_by, assigned_to, property:properties(organization_id)')
            .eq('id', ticketId)
            .maybeSingle();

        if (!ticket) {
            return NextResponse.json({ error: 'Ticket not found' }, { status: 404 });
        }

        const admin = createAdminClient();
        const property = ticket.property as { organization_id?: string | null } | { organization_id?: string | null }[] | null;
        const propertyOrgId = Array.isArray(property) ? property[0]?.organization_id : property?.organization_id;
        const organizationId = ticket.organization_id || propertyOrgId || null;

        const roleOf = async (userId: string | null): Promise<string | null> => {
            if (!userId) return null;
            if (ticket.property_id) {
                const { data: propRows } = await admin
                    .from('property_memberships')
                    .select('role')
                    .eq('user_id', userId)
                    .eq('property_id', ticket.property_id)
                    .eq('is_active', true)
                    .limit(1);
                if (propRows?.[0]?.role) return propRows[0].role;
            }
            if (organizationId) {
                const { data: orgRows } = await admin
                    .from('organization_memberships')
                    .select('role')
                    .eq('user_id', userId)
                    .eq('organization_id', organizationId)
                    .eq('is_active', true)
                    .limit(1);
                if (orgRows?.[0]?.role) return orgRows[0].role;
            }
            return null;
        };

        const [creatorRole, assigneeRole] = await Promise.all([
            roleOf(ticket.raised_by),
            roleOf(ticket.assigned_to),
        ]);

        return NextResponse.json({ creatorRole, assigneeRole });
    } catch (error) {
        console.error('Ticket people-roles error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
