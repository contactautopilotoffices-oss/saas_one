/**
 * POST /api/vms/[propertyId]/walk-in   (reception, or a paired/allowed kiosk)
 *
 * Body: name, mobile, email?, company?, category, purpose?, host_id?, whom_to_meet,
 *       otp_challenge_id?, id_verification_id?, photo_path?, override_reason?
 * Header: Idempotency-Key (a retry returns the same visit, never a second one).
 *
 * The property's rules are enforced here, not only in the screen:
 *   OTP (never / new visitors / every visit), ID check, photo, host/security approval.
 * Reception may override OTP / ID / photo with a written reason (logged); a kiosk cannot.
 * A visitor already inside this property cannot be checked in twice.
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse, publicKioskGate, getProperty, loadSettings, kioskDevice, jsonError, isUuid } from '@/backend/lib/vms/context';
import { consumeVerifiedOtp } from '@/backend/lib/vms/otp';
import { normalizeMobile, normalizeEmail } from '@/backend/lib/vms/phone';
import { findVisitorByMobile, upsertVisitor } from '@/backend/lib/vms/identity';
import { otpRequired, requirementsFor, categoryRule } from '@/backend/lib/vms/settings';
import { createVisit, logVisitEvent, findByIdempotencyKey } from '@/backend/lib/vms/visits';
import { notifyHostArrived } from '@/backend/lib/vms/notify';
import { readJson, text, idempotencyKey, handleError, startOfTodayIST, type PropertyParams } from '@/backend/lib/vms/http';

export async function POST(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const body = await readJson(request);

    let userId: string | null = null;
    let actorKind: 'user' | 'kiosk' = 'kiosk';
    const staff = await requireVms(request, propertyId, 'reception');
    if (isResponse(staff)) {
        const gate = await publicKioskGate(request, propertyId, 'walkin', 10);
        if (gate) return gate;
    } else {
        userId = staff.caller.userId;
        actorKind = 'user';
    }
    const property = isResponse(staff) ? await getProperty(propertyId) : staff.property;
    if (!property) return jsonError('Property not found', 404);

    try {
        const { settings } = await loadSettings(property);
        if (actorKind === 'kiosk' && !settings.journeys.kiosk_self_checkin) return jsonError('Self check-in is switched off here. Please see reception.', 403);
        if (actorKind === 'user' && !settings.journeys.walk_in) return jsonError('Walk-in check-in is switched off for this property.', 403);

        const key = idempotencyKey(request, body);
        if (key) {
            const prior = await findByIdempotencyKey(propertyId, key);
            if (prior) return NextResponse.json({ visit: slim(prior), duplicate: true });
        }

        const name = text(body.name, 100);
        const mobile = normalizeMobile(body.mobile);
        if (!name || name.length < 2) return jsonError('Enter the visitor\'s name.', 400);
        if (!mobile) return jsonError('Enter a valid mobile number.', 400);
        const category = String(body.category || settings.categories[0].key);
        if (!categoryRule(settings, category)) return jsonError('Pick a visitor type.', 400);
        const whom = text(body.whom_to_meet, 100);
        if (!whom) return jsonError('Who is the visitor here to meet?', 400);
        const hostId = isUuid(body.host_id) ? body.host_id : null;
        const override = actorKind === 'user' ? text(body.override_reason, 200) : null;
        const overrides: string[] = [];

        const existing = await findVisitorByMobile(property.organization_id, mobile);

        // Already inside? (Prevents duplicate check-in for the same person.)
        if (existing) {
            const { data: open } = await supabaseAdmin.from('visitor_logs')
                .select('id, visitor_id, visit_state')
                .eq('property_id', propertyId)
                .eq('visitor_ref_id', existing.id)
                .in('visit_state', ['ARRIVED', 'PENDING_VERIFICATION', 'PENDING_APPROVAL', 'CHECKED_IN'])
                .limit(1)
                .maybeSingle();
            if (open) return jsonError(`${name} is already checked in (${open.visitor_id}). Check them out first.`, 409, { code: 'already_inside', visit: open });
        }

        // OTP
        let otpVerifiedAt: string | null = null;
        if (otpRequired(settings, !existing?.mobile_verified_at)) {
            const spent = isUuid(body.otp_challenge_id)
                ? await consumeVerifiedOtp({ challengeId: body.otp_challenge_id, propertyId, mobile, purpose: 'walk_in' })
                : null;
            if (spent) otpVerifiedAt = spent.verified_at;
            else if (override) overrides.push('otp');
            else return jsonError('Verify the mobile number with a code first.', 400, { code: 'otp_required' });
        }

        // ID check / photo
        const req = requirementsFor(settings, category);
        let idVerificationId: string | null = null;
        if (isUuid(body.id_verification_id)) {
            const { data: idv } = await supabaseAdmin.from('vms_id_verifications')
                .select('id, result, visitor_ref_id, verified_at, property_id')
                .eq('id', body.id_verification_id)
                .eq('property_id', propertyId)
                .gte('verified_at', startOfTodayIST())
                .maybeSingle();
            if (idv && idv.result !== 'failed' && (!existing || idv.visitor_ref_id === existing.id)) idVerificationId = idv.id;
        }
        if (req.idRequired && !idVerificationId) {
            if (override) overrides.push('id');
            else return jsonError('This visitor type needs an ID check first.', 400, { code: 'id_required' });
        }
        const photoPath = text(body.photo_path, 300);
        if (settings.photo === 'required' && !photoPath && !body.photo_will_upload) {
            if (override) overrides.push('photo');
            else return jsonError('A photo is required at this property.', 400, { code: 'photo_required' });
        }

        const profile = await upsertVisitor({
            organizationId: property.organization_id,
            propertyId,
            mobileE164: mobile,
            name,
            company: text(body.company, 100),
            email: normalizeEmail(body.email),
            mobileVerified: !!otpVerifiedAt,
            createdBy: userId,
        });

        const kiosk = actorKind === 'kiosk' ? await kioskDevice(request, propertyId) : null;
        const needsApproval = req.hostApproval || req.securityApproval;
        const created = await createVisit({
            organizationId: property.organization_id,
            propertyId,
            visitorRefId: profile.id,
            name,
            mobileE164: mobile,
            company: text(body.company, 100),
            category,
            purpose: text(body.purpose, 200),
            hostId,
            whomToMeet: whom,
            source: actorKind === 'kiosk' ? 'kiosk' : 'walk_in',
            needsApproval,
            idempotencyKey: key,
            createdBy: userId,
            otpVerifiedAt,
            idVerificationId,
        });
        if (created.duplicate) return NextResponse.json({ visit: slim(created.visit), duplicate: true });

        const visitId = created.visit.id as string;
        if (photoPath) await supabaseAdmin.from('vms_visitors').update({ photo_path: photoPath }).eq('id', profile.id);
        if (idVerificationId) await supabaseAdmin.from('vms_id_verifications').update({ visit_id: visitId }).eq('id', idVerificationId);
        if (overrides.length) {
            await logVisitEvent({
                visitId, organizationId: property.organization_id, propertyId, type: 'OVERRIDE',
                actorId: userId, actorKind, reason: override, details: { skipped: overrides },
            });
        }
        if (kiosk) {
            await logVisitEvent({
                visitId, organizationId: property.organization_id, propertyId, type: 'KIOSK_USED',
                actorId: null, actorKind: 'kiosk', details: { kiosk_id: kiosk.id, label: kiosk.label },
            });
        }
        if (!needsApproval) {
            void notifyHostArrived({
                visitId, hostId, organizationId: property.organization_id, propertyId,
                propertyName: property.name || 'the property', visitorName: name, company: text(body.company, 100),
            }).catch(() => undefined);
        }

        return NextResponse.json({
            visit: slim(created.visit),
            checkout_code: created.checkoutCode,
            needs_approval: needsApproval,
            visitor: { id: profile.id, visitor_code: profile.visitor_code, total_visits: profile.total_visits },
        }, { status: 201 });
    } catch (e) {
        return handleError(e, 'walk-in');
    }
}

function slim(v: Record<string, any>) {
    return { id: v.id, visitor_id: v.visitor_id, name: v.name, visit_state: v.visit_state, approval_status: v.approval_status, checkin_time: v.checkin_time };
}
