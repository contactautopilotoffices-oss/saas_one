import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/frontend/utils/supabase/server';
import { createAdminClient } from '@/frontend/utils/supabase/admin';
import { resolveCaller, isCallerError, canUseProperty, propertyOrgId } from '@/backend/lib/auth/callerAccess';

/**
 * GET /api/tickets/reassign?propertyId=...
 * The people the ticket screen's Reassign list offers: active members of the property. Read with the
 * admin client because property_memberships RLS only lets a non-admin read their own row, which made
 * the list show just the caller. Gated by the same staff check as the POST below.
 */
export async function GET(request: NextRequest) {
    try {
        const propertyId = request.nextUrl.searchParams.get('propertyId');
        if (!propertyId) {
            return NextResponse.json({ error: 'propertyId is required' }, { status: 400 });
        }

        const caller = await resolveCaller(request);
        if (isCallerError(caller)) return caller;
        const orgId = await propertyOrgId(propertyId);
        if (!canUseProperty(caller, propertyId, orgId)) {
            return NextResponse.json({ error: 'Only staff can reassign a ticket' }, { status: 403 });
        }

        const adminSupabase = createAdminClient();
        const { data, error } = await adminSupabase
            .from('property_memberships')
            .select('user_id, role, user:users!user_id(id, full_name, email)')
            .eq('property_id', propertyId)
            .eq('is_active', true);

        if (error) {
            console.error('[Reassign] Error fetching members:', error);
            return NextResponse.json({ error: 'Failed to load members' }, { status: 500 });
        }

        return NextResponse.json({ members: data || [] });
    } catch (error) {
        console.error('[Reassign] Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

/**
 * POST /api/tickets/reassign
 * Reassigns a ticket to a different MST via Kanban swimlane drag
 * PRD 5.3 & User Requirement: Manual ticket assignment override
 */
export async function POST(request: NextRequest) {
    try {
        const supabase = await createClient();
        const adminSupabase = createAdminClient();
        const { data: { user }, error: authError } = await supabase.auth.getUser();

        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const body = await request.json();
        const { ticketId, newAssigneeId, forceAssign } = body;

        if (!ticketId) {
            return NextResponse.json({ error: 'ticketId is required' }, { status: 400 });
        }

        // Get ticket details
        const { data: ticket, error: ticketError } = await supabase
            .from('tickets')
            .select('id, skill_group_id, skill_group_code, property_id, assigned_to')
            .eq('id', ticketId)
            .single();

        if (ticketError || !ticket) {
            return NextResponse.json({ error: 'Ticket not found' }, { status: 404 });
        }

        // Reassigning is staff work (the ticket screen shows it to staff and admins), and the ticket can
        // only go to an active member of its property or organisation who is not a tenant or client
        // (the same people the screen's list offers).
        {
            const caller = await resolveCaller(request);
            if (isCallerError(caller)) return caller;
            const orgId = await propertyOrgId(ticket.property_id);
            if (!canUseProperty(caller, ticket.property_id, orgId)) {
                return NextResponse.json({ error: 'Only staff can reassign a ticket' }, { status: 403 });
            }
            if (newAssigneeId) {
                const [{ data: pm }, { data: om }] = await Promise.all([
                    adminSupabase.from('property_memberships').select('role, is_active').eq('user_id', newAssigneeId).eq('property_id', ticket.property_id),
                    orgId ? adminSupabase.from('organization_memberships').select('role, is_active').eq('user_id', newAssigneeId).eq('organization_id', orgId) : Promise.resolve({ data: [] as { role: string; is_active: boolean | null }[] }),
                ]);
                const active = [...(pm || []), ...(om || [])].filter(m => m.is_active !== false);
                if (!active.length) return NextResponse.json({ error: 'The new assignee is not an active member of this property' }, { status: 400 });
                if (active.every(m => ['tenant', 'client'].includes(String(m.role || '').toLowerCase().trim()))) {
                    return NextResponse.json({ error: 'A ticket cannot be assigned to a tenant or client' }, { status: 400 });
                }
            }
        }

        // If assigning to a new MST, check skill match (unless forced)
        let skillMismatchWarning = null;
        if (newAssigneeId && !forceAssign && ticket.skill_group_id) {
            const { data: resolverStats } = await supabase
                .from('resolver_stats')
                .select('skill_group_id')
                .eq('user_id', newAssigneeId)
                .eq('property_id', ticket.property_id);

            const hasMatchingSkill = resolverStats?.some(
                (rs: any) => rs.skill_group_id === ticket.skill_group_id
            );

            if (!hasMatchingSkill) {
                skillMismatchWarning = 'Assignee may not have the required skill for this ticket';
            }
        }

        // Update ticket assignment
        const updateData: Record<string, any> = {
            updated_at: new Date().toISOString(),
        };

        if (newAssigneeId === null) {
            // Unassign → auto-reassign to another resolver
            updateData.assigned_to = null;
            updateData.assigned_at = null;
        } else {
            updateData.assigned_to = newAssigneeId;
            updateData.assigned_at = new Date().toISOString();
            updateData.status = 'assigned';
        }

        const { data, error } = await adminSupabase
            .from('tickets')
            .update(updateData)
            .eq('id', ticketId)
            .select('id, status, assigned_to, updated_at')
            .single();

        if (error) {
            console.error('[Reassign] Error:', error);
            return NextResponse.json({ error: 'Failed to reassign ticket' }, { status: 500 });
        }

        // Log activity
        await supabase.from('ticket_activity_log').insert({
            ticket_id: ticketId,
            user_id: user.id,
            action: 'reassigned',
            old_value: ticket.assigned_to,
            new_value: newAssigneeId,
        });

        // If unassigned, auto-reassign to another resolver
        if (newAssigneeId === null) {
            try {
                const { processIntelligentAssignment } = await import('@/backend/lib/ticketing/assignment');
                await processIntelligentAssignment(
                    supabase,
                    [{ id: ticketId, property_id: ticket.property_id, skill_group_code: ticket.skill_group_code }],
                    ticket.property_id
                );

                // Re-fetch to get updated assignment
                const { data: reAssignedTicket } = await supabase
                    .from('tickets')
                    .select('status, assigned_to')
                    .eq('id', ticketId)
                    .single();

                if (reAssignedTicket) {
                    data.status = reAssignedTicket.status;
                    data.assigned_to = reAssignedTicket.assigned_to;
                }
            } catch (assignErr) {
                // Silent fail
            }
        }

        // Notifications: the new assignee is picked up by trg_tickets_outbox, and the Omnichannel
        // matrix decides who is told and on which channel.

        return NextResponse.json({
            success: true,
            ticket: data,
            warning: skillMismatchWarning,
        });

    } catch (error) {
        console.error('[Reassign] Error:', error);
        return NextResponse.json({
            error: 'Internal server error',
            details: error instanceof Error ? error.message : 'Unknown error'
        }, { status: 500 });
    }
}
