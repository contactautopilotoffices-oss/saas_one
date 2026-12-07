import { NextRequest, NextResponse } from 'next/server';
import { resolveCommandCenterAccess, isCommandCenterAccessError, readOrgId } from '@/backend/lib/commandCenter/access';
import { reviewTicket, REVIEW_WINDOW_MINUTES, type TicketReviewInput } from '@/backend/lib/agents/pratikshaTickets';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 25;
const TICKET_FIELDS = `
    id,property_id,ticket_number,title,status,internal,priority,created_at,raised_by,assigned_to,
    sla_hours,sla_started,sla_deadline,sla_paused,sla_pause_reason,sla_breached,
    work_paused,work_pause_reason,needs_vendor_procurement,vendor_procurement_status,
    vendor_procurement_note,vendor_tagged_by,assigned_procurement_user_id,
    material_requests(id,status,assignee_uid,requested_by,items),
    ticket_comments(id,comment,created_at,is_internal),
    ticket_activity_log(id,action,new_value,created_at)
`;

export async function GET(request: NextRequest) {
    const access = await resolveCommandCenterAccess(request, readOrgId(request));
    if (isCommandCenterAccessError(access)) return access;
    // This view includes private operational notes. The broader Command Center also admits Accounts.
    if (!access.isSuperAdmin && !access.roles.includes('org_admin')) {
        return NextResponse.json({ error: 'Ticket review requires organization admin access.' }, { status: 403 });
    }

    const properties = [...access.properties].sort((a, b) => a.name.localeCompare(b.name));
    const propertyId = request.nextUrl.searchParams.get('property_id') ?? 'all';
    if (propertyId !== 'all' && !access.propertyIds.includes(propertyId)) {
        return NextResponse.json({ error: 'This property is outside your ticket review access.' }, { status: 403 });
    }
    const page = Number(request.nextUrl.searchParams.get('page') ?? 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100_000) {
        return NextResponse.json({ error: 'Invalid ticket review page.' }, { status: 400 });
    }
    const queue = request.nextUrl.searchParams.get('queue') ?? 'work';
    if (queue !== 'work' && queue !== 'validation' && queue !== 'all') {
        return NextResponse.json({ error: 'Invalid ticket review queue.' }, { status: 400 });
    }
    const offset = (page - 1) * PAGE_SIZE;

    const ticketQuery = supabaseAdmin.from('tickets').select(TICKET_FIELDS, { count: 'exact' })
        .in('property_id', propertyId === 'all' ? access.propertyIds : [propertyId])
        .or(`organization_id.eq.${access.organizationId},organization_id.is.null`)
        .not('status', 'in', '(resolved,closed,completed)');
    if (queue === 'work') ticketQuery.neq('status', 'pending_validation');
    if (queue === 'validation') ticketQuery.eq('status', 'pending_validation');

    const [tickets, validation, config] = await Promise.all([
        ticketQuery
            .order('sla_deadline', { ascending: true, nullsFirst: false })
            .order('id')
            .order('created_at', { referencedTable: 'ticket_comments', ascending: false })
            .order('id', { referencedTable: 'ticket_comments', ascending: false })
            .limit(3, { referencedTable: 'ticket_comments' })
            .order('created_at', { referencedTable: 'ticket_activity_log', ascending: false })
            .order('id', { referencedTable: 'ticket_activity_log', ascending: false })
            .limit(3, { referencedTable: 'ticket_activity_log' })
            .range(offset, offset + PAGE_SIZE - 1),
        propertyId === 'all' ? null : supabaseAdmin.from('property_features').select('is_enabled')
            .eq('property_id', propertyId).eq('feature_key', 'ticket_validation').maybeSingle(),
        propertyId === 'all' ? null : supabaseAdmin.from('pratiksha_property_config').select('mode').eq('organization_id', access.organizationId)
            .eq('property_id', propertyId).maybeSingle(),
    ]);
    if (tickets.error || tickets.count === null) {
        console.error('[Pratiksha review] tickets', tickets.error?.code);
        return NextResponse.json({ error: 'Could not read active tickets and their evidence.' }, { status: 500 });
    }

    const rows = tickets.data as unknown as (TicketReviewInput & { property_id: string })[];
    const requesterIds = [...new Set(rows.flatMap(ticket => ticket.status === 'pending_validation' && ticket.raised_by ? [ticket.raised_by] : []))];
    const ownerIds = [...new Set(rows.flatMap(ticket => [
        ticket.assigned_to, ticket.assigned_procurement_user_id, ticket.vendor_tagged_by,
        ...ticket.material_requests.flatMap(request => [request.assignee_uid, request.requested_by]),
    ]).filter((id): id is string => Boolean(id)).concat(requesterIds))];
    const [people, validators] = await Promise.all([
        ownerIds.length ? supabaseAdmin.from('users').select('id,full_name').in('id', ownerIds) : null,
        requesterIds.length ? supabaseAdmin.from('property_memberships').select('user_id,property_id')
            .in('property_id', propertyId === 'all' ? access.propertyIds : [propertyId]).eq('is_active', true).eq('role', 'tenant').in('user_id', requesterIds) : null,
    ]);
    if (people?.error || validators?.error) {
        console.error('[Pratiksha review] owners', people?.error?.code ?? validators?.error?.code);
        return NextResponse.json({ error: 'Could not verify ticket owners.' }, { status: 500 });
    }
    const names = new Map<string, string>();
    for (const person of people?.data ?? []) if (person.full_name) names.set(person.id, person.full_name);
    const eligibleRequesters = new Set((validators?.data ?? []).map(validator => `${validator.property_id}:${validator.user_id}`));
    const background = rows.length ? await supabaseAdmin.from('pratiksha_ticket_reviews').select('ticket_id,checked_at,review')
        .eq('organization_id', access.organizationId).in('property_id', propertyId === 'all' ? access.propertyIds : [propertyId])
        .in('ticket_id', rows.map(ticket => ticket.id)) : null;
    if (background?.error || config?.error) return NextResponse.json({ error: 'Could not read Pratiksha background reviews.' }, { status: 500 });

    const now = Date.now();
    return NextResponse.json({
        properties, propertyId, queue, page, pageSize: PAGE_SIZE, total: tickets.count,
        validation: propertyId === 'all' || validation?.error ? 'unknown' : validation?.data?.is_enabled === false ? 'disabled' : validation?.data ? 'enabled' : 'default',
        checkedAt: new Date(now).toISOString(), reviewWindowMinutes: REVIEW_WINDOW_MINUTES,
        mode: propertyId === 'all' ? 'mixed' : config?.data?.mode ?? 'off', background: background?.data ?? [],
        tickets: rows.map(ticket => ({ ...reviewTicket(ticket, names, now,
            ticket.raised_by && eligibleRequesters.has(`${ticket.property_id}:${ticket.raised_by}`) ? names.get(ticket.raised_by) : undefined),
            propertyName: properties.find(property => property.id === ticket.property_id)?.name ?? 'Property' })),
    }, { headers: { 'Cache-Control': 'private, no-store' } });
}
