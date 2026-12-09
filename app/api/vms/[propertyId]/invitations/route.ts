/**
 * GET  /api/vms/[propertyId]/invitations?date=YYYY-MM-DD&scope=mine|all
 *      Hosts (tenants) see their own invitations; reception sees all.
 * POST /api/vms/[propertyId]/invitations
 *      { visitor_name, mobile, email?, company?, purpose?, category?, visit_date,
 *        expected_arrival_at?, expected_departure_at?, guests?: [{name, mobile?}], notes?, host_id? }
 *      Creates the invitation and sends the registration link (WhatsApp + email).
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse, loadSettings, jsonError, isUuid, atLeast } from '@/backend/lib/vms/context';
import { normalizeMobile, normalizeEmail } from '@/backend/lib/vms/phone';
import { categoryRule } from '@/backend/lib/vms/settings';
import { newToken, tokenHash, registerUrl, messageFor, hostName, type InvitationRow } from '@/backend/lib/vms/invitations';
import { sendInvitation } from '@/backend/lib/vms/notify';
import { checkRateLimit } from '@/frontend/utils/rate-limiter';
import { readJson, text, handleError, todayIST, type PropertyParams, type Row } from '@/backend/lib/vms/http';

const LIST_COLS = 'id, visitor_name, mobile_e164, email, company, purpose, category, visit_date, expected_arrival_at, guest_count, state, approval_status, host_user_id, registered_at, pass_issued_at, visit_id, created_at';

export async function GET(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'host');
    if (isResponse(ctx)) return ctx;
    const url = new URL(request.url);
    const date = url.searchParams.get('date');
    const mine = url.searchParams.get('scope') === 'mine' || !atLeast(ctx.level, 'reception');

    let q = supabaseAdmin.from('vms_invitations').select(LIST_COLS).eq('property_id', propertyId)
        .order('visit_date', { ascending: false }).order('expected_arrival_at', { ascending: true }).limit(200);
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) q = q.eq('visit_date', date);
    else q = q.gte('visit_date', todayIST());
    if (mine) q = q.eq('host_user_id', ctx.caller.userId);
    const { data, error } = await q;
    if (error) return handleError(error, 'invitations GET');
    const rows = (data ?? []).map(r => ({ ...r, mobile_e164: `••••${String(r.mobile_e164).slice(-4)}` }));
    return NextResponse.json({ invitations: rows });
}

export async function POST(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'host');
    if (isResponse(ctx)) return ctx;
    const rl = checkRateLimit(`vms:invite:${ctx.caller.userId}`, { maxRequests: 30, windowMs: 3600_000 });
    if (!rl.allowed) return jsonError('Too many invitations in an hour. Try later.', 429);

    const body = await readJson(request);
    try {
        const { settings } = await loadSettings(ctx.property);
        if (!settings.journeys.pre_registration) return jsonError('Pre-registration is switched off for this property.', 403);

        const visitorName = text(body.visitor_name, 100);
        const mobile = normalizeMobile(body.mobile);
        const email = normalizeEmail(body.email);
        const visitDate = String(body.visit_date || '');
        if (!visitorName) return jsonError('Enter the visitor\'s name.', 400);
        if (!mobile) return jsonError('Enter a valid mobile number.', 400);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(visitDate) || visitDate < todayIST()) return jsonError('Pick today or a future date.', 400);
        const maxDate = new Date(Date.now() + 90 * 86400_000).toISOString().slice(0, 10);
        if (visitDate > maxDate) return jsonError('Invitations can be at most 90 days ahead.', 400);
        const category = String(body.category || settings.categories[0].key);
        if (!categoryRule(settings, category)) return jsonError('Pick a visitor type.', 400);

        const arrival = body.expected_arrival_at ? new Date(body.expected_arrival_at) : null;
        const departure = body.expected_departure_at ? new Date(body.expected_departure_at) : null;
        if (arrival && isNaN(arrival.getTime())) return jsonError('Arrival time is not valid.', 400);
        if (departure && (isNaN(departure.getTime()) || (arrival && departure <= arrival))) return jsonError('Departure must be after arrival.', 400);

        // Reception may invite on behalf of a host; a tenant always invites for themselves.
        const hostId = atLeast(ctx.level, 'reception') && isUuid(body.host_id) ? body.host_id : ctx.caller.userId;
        const guests = (Array.isArray(body.guests) ? body.guests : []).slice(0, 20)
            .map((g: Row) => ({ name: text(g?.name, 100), mobile: normalizeMobile(g?.mobile) }))
            .filter((g: { name: string | null; mobile: string | null }): g is { name: string; mobile: string | null } => !!g.name);

        const token = newToken();
        const expires = new Date(Math.min(
            Date.now() + settings.timing.invite_expiry_hours * 3600_000,
            new Date(`${visitDate}T23:59:59+05:30`).getTime(),
        )).toISOString();

        const { data: inv, error } = await supabaseAdmin.from('vms_invitations').insert({
            organization_id: ctx.property.organization_id,
            property_id: propertyId,
            host_user_id: hostId,
            created_by: ctx.caller.userId,
            visitor_name: visitorName,
            mobile_e164: mobile,
            email,
            company: text(body.company, 100),
            purpose: text(body.purpose, 200),
            category,
            visit_date: visitDate,
            expected_arrival_at: arrival?.toISOString() ?? null,
            expected_departure_at: departure?.toISOString() ?? null,
            guest_count: guests.length,
            notes: text(body.notes, 500),
            token_hash: tokenHash(token),
            token_expires_at: expires,
            last_sent_at: new Date().toISOString(),
            send_count: 1,
        }).select('*').single();
        if (error) throw error;

        if (guests.length) {
            await supabaseAdmin.from('vms_invitation_guests').insert(
                guests.map((g: { name: string; mobile: string | null }) => ({ invitation_id: inv.id, name: g.name, mobile_e164: g.mobile })),
            );
        }

        const msg = messageFor(inv as InvitationRow, ctx.property.name || 'the property', await hostName(hostId));
        const sent = await sendInvitation({ ...msg, registerUrl: registerUrl(token) });

        return NextResponse.json({
            invitation: { id: inv.id, state: inv.state, visit_date: inv.visit_date },
            sent,
            // Shown once to the inviter so they can share it by hand if WhatsApp/email are not set up.
            register_url: registerUrl(token),
        }, { status: 201 });
    } catch (e) {
        return handleError(e, 'invitations POST');
    }
}
