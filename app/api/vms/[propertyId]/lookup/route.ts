/**
 * GET /api/vms/[propertyId]/lookup?mobile=   (reception only)
 * Returning visitor: the profile (masked), whether an OTP / ID / photo is needed now,
 * and any visit of theirs that is still open at this property.
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse, loadSettings, jsonError } from '@/backend/lib/vms/context';
import { findVisitorByMobile, receptionView, visitHistory } from '@/backend/lib/vms/identity';
import { normalizeMobile } from '@/backend/lib/vms/phone';
import { otpRequired } from '@/backend/lib/vms/settings';
import { handleError, type PropertyParams } from '@/backend/lib/vms/http';

export async function GET(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'reception');
    if (isResponse(ctx)) return ctx;
    const mobile = normalizeMobile(new URL(request.url).searchParams.get('mobile'));
    if (!mobile) return jsonError('Enter a valid mobile number.', 400);

    try {
        const { settings } = await loadSettings(ctx.property);
        const profile = settings.journeys.returning_lookup
            ? await findVisitorByMobile(ctx.property.organization_id, mobile)
            : null;
        const [history, open] = profile
            ? await Promise.all([
                visitHistory(profile.id, propertyId, settings.data.cross_property_lookup, 5),
                supabaseAdmin.from('visitor_logs')
                    .select('id, visitor_id, visit_state, checkin_time, whom_to_meet')
                    .eq('property_id', propertyId)
                    .eq('visitor_ref_id', profile.id)
                    .in('visit_state', ['ARRIVED', 'PENDING_VERIFICATION', 'PENDING_APPROVAL', 'CHECKED_IN'])
                    .limit(1)
                    .maybeSingle(),
            ])
            : [[], { data: null }];

        return NextResponse.json({
            mobile,
            profile: profile ? receptionView(profile) : null,
            full_name: profile?.full_name ?? null,
            company: profile?.company ?? null,
            history,
            open_visit: (open as { data: unknown }).data ?? null,
            otp_required: otpRequired(settings, !profile?.mobile_verified_at),
        });
    } catch (e) {
        return handleError(e, 'lookup');
    }
}
