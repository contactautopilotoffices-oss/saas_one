/**
 * GET /api/visitor/pass/[token]   (public; the token is the pass)
 * What the pass page shows. The QR itself encodes VMSPASS:<token>; it is useless
 * anywhere but at this property's reception on the visit day.
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { checkRateLimit } from '@/frontend/utils/rate-limiter';
import { clientIp, getProperty, jsonError } from '@/backend/lib/vms/context';
import { passHash, hostName, PASS_PREFIX, type InvitationRow } from '@/backend/lib/vms/invitations';

type Params = { params: Promise<{ token: string }> };

export async function GET(request: Request, { params }: Params) {
    if (!checkRateLimit(`vms:pass:${clientIp(request)}`, { maxRequests: 30, windowMs: 60_000 }).allowed) {
        return jsonError('Too many requests. Wait a minute.', 429);
    }
    const { token } = await params;
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return jsonError('Pass not found.', 404);
    const { data } = await supabaseAdmin.from('vms_invitations').select('*').eq('pass_token_hash', passHash(token)).maybeSingle();
    const inv = data as InvitationRow | null;
    if (!inv) return jsonError('This pass is not valid any more.', 404);
    const property = await getProperty(inv.property_id);
    return NextResponse.json({
        qr: `${PASS_PREFIX}${token}`,
        state: inv.state,
        visitor_name: inv.visitor_name,
        property_name: property?.name ?? '',
        host_name: await hostName(inv.host_user_id),
        visit_date: inv.visit_date,
        expected_arrival_at: inv.expected_arrival_at,
        guest_count: inv.guest_count,
    });
}
