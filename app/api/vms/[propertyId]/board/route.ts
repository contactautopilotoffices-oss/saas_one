/**
 * GET /api/vms/[propertyId]/board   (reception)
 * The reception screen in one call: waiting for approval, inside now, expected today
 * (invitations), and today's counts.
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse } from '@/backend/lib/vms/context';
import { handleError, startOfTodayIST, todayIST, type PropertyParams } from '@/backend/lib/vms/http';

const VISIT_COLS = 'id, visitor_id, name, mobile, coming_from, category, whom_to_meet, host_id, checkin_time, checkout_time, visit_state, approval_status, source, photo_url, invitation_id';

export async function GET(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'reception');
    if (isResponse(ctx)) return ctx;
    try {
        const since = startOfTodayIST();
        const [open, expected, todayCount, outCount] = await Promise.all([
            supabaseAdmin.from('visitor_logs').select(VISIT_COLS)
                .eq('property_id', propertyId)
                .in('visit_state', ['ARRIVED', 'PENDING_VERIFICATION', 'PENDING_APPROVAL', 'CHECKED_IN'])
                .order('checkin_time', { ascending: false })
                .limit(200),
            supabaseAdmin.from('vms_invitations')
                .select('id, visitor_name, company, category, purpose, expected_arrival_at, state, approval_status, host_user_id, guest_count')
                .eq('property_id', propertyId)
                .eq('visit_date', todayIST())
                .in('state', ['INVITED', 'REGISTRATION_COMPLETED', 'PENDING_APPROVAL', 'READY_FOR_ARRIVAL'])
                .order('expected_arrival_at', { ascending: true, nullsFirst: false })
                .limit(200),
            supabaseAdmin.from('visitor_logs').select('id', { count: 'exact', head: true }).eq('property_id', propertyId).gte('checkin_time', since),
            supabaseAdmin.from('visitor_logs').select('id', { count: 'exact', head: true }).eq('property_id', propertyId).gte('checkin_time', since).not('checkout_time', 'is', null),
        ]);
        const visits = (open.data ?? []) as Array<Record<string, any>>;
        // Mobile numbers are masked on the board.
        for (const v of visits) v.mobile = v.mobile ? `••••${String(v.mobile).slice(-4)}` : null;
        return NextResponse.json({
            waiting: visits.filter(v => v.visit_state !== 'CHECKED_IN'),
            inside: visits.filter(v => v.visit_state === 'CHECKED_IN'),
            expected: expected.error ? [] : expected.data ?? [],
            counts: { today: todayCount.count ?? 0, checked_out: outCount.count ?? 0, inside: visits.filter(v => v.visit_state === 'CHECKED_IN').length },
            invitations_available: !expected.error,
        });
    } catch (e) {
        return handleError(e, 'board');
    }
}
