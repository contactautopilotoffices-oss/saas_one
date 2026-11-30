import { NextRequest, NextResponse } from 'next/server';
import { resolveCommandCenterAccess, isCommandCenterAccessError, readOrgId } from '@/backend/lib/commandCenter/access';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

export async function GET(request: NextRequest, context: { params: Promise<{ ticketId: string }> }) {
    const access = await resolveCommandCenterAccess(request, readOrgId(request));
    if (isCommandCenterAccessError(access)) return access;
    if (!access.isSuperAdmin && !access.roles.some(role => ['org_admin', 'property_admin'].includes(role))) {
        return NextResponse.json({ error: 'Pratiksha notes require admin access.' }, { status: 403 });
    }
    const { ticketId } = await context.params;
    if (!/^[0-9a-f-]{36}$/i.test(ticketId)) return NextResponse.json({ error: 'Invalid ticket.' }, { status: 400 });
    const ticket = await supabaseAdmin.from('tickets').select('id,ticket_number,property_id,organization_id')
        .eq('id', ticketId).in('property_id', access.propertyIds)
        .or(`organization_id.eq.${access.organizationId},organization_id.is.null`).maybeSingle();
    if (ticket.error || !ticket.data) return NextResponse.json({ error: 'Ticket not found.' }, { status: 404 });
    const [notes, review, config, outbox] = await Promise.all([
        supabaseAdmin.from('pratiksha_ticket_notes').select('id,agent_key,kind,body,evidence,created_at')
            .eq('organization_id', access.organizationId).eq('property_id', ticket.data.property_id).eq('ticket_id', ticketId)
            .order('created_at', { ascending: false }).limit(60),
        supabaseAdmin.from('pratiksha_ticket_reviews').select('checked_at,review').eq('ticket_id', ticketId)
            .eq('organization_id', access.organizationId).eq('property_id', ticket.data.property_id).maybeSingle(),
        supabaseAdmin.from('pratiksha_property_config').select('mode').eq('organization_id', access.organizationId)
            .eq('property_id', ticket.data.property_id).maybeSingle(),
        supabaseAdmin.from('pratiksha_push_outbox').select('id,status,message,created_at').eq('organization_id', access.organizationId)
            .eq('property_id', ticket.data.property_id).eq('ticket_id', ticketId).order('created_at', { ascending: false }).limit(20),
    ]);
    if (notes.error || review.error || config.error || outbox.error) return NextResponse.json({ error: 'Could not read Pratiksha notes.' }, { status: 500 });
    const visibleNotes = access.isSuperAdmin ? notes.data ?? [] : (notes.data ?? []).map(note => ({ ...note,
        evidence: (note.evidence as { source?: string }[]).filter(item => item.source !== 'zoho_mail'),
    }));
    return NextResponse.json({ ticket: ticket.data, mode: config.data?.mode ?? 'off', current: review.data?.review ?? null,
        checkedAt: review.data?.checked_at ?? null, notes: visibleNotes, outreach: outbox.data ?? [] }, { headers: { 'Cache-Control': 'private, no-store' } });
}
