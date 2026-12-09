/**
 * POST /api/vms/[propertyId]/scan   (reception only)
 *   { pass, action: 'check' }   -> what the pass is for, and whether it can be used now
 *   { pass, action: 'admit', override_reason? } -> creates the visit (CHECKED_IN, or
 *        PENDING_APPROVAL when security approval applies) and marks the invitation ARRIVED.
 *
 * The pass alone is not authorization: it must be for this property, for today, in the
 * arrival window, approved, and not already used. Admitting twice returns the same visit.
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse, loadSettings, jsonError } from '@/backend/lib/vms/context';
import { passTokenFrom, passHash, arrivalWindow, type InvitationRow } from '@/backend/lib/vms/invitations';
import { requirementsFor } from '@/backend/lib/vms/settings';
import { upsertVisitor } from '@/backend/lib/vms/identity';
import { createVisit, logVisitEvent } from '@/backend/lib/vms/visits';
import { notifyHostArrived } from '@/backend/lib/vms/notify';
import { readJson, text, handleError, type PropertyParams } from '@/backend/lib/vms/http';

export async function POST(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'reception');
    if (isResponse(ctx)) return ctx;
    const body = await readJson(request);
    const token = passTokenFrom(String(body.pass ?? ''));
    if (!token) return jsonError('This is not a visitor pass QR.', 400, { code: 'not_a_pass' });

    try {
        const { data } = await supabaseAdmin.from('vms_invitations').select('*').eq('pass_token_hash', passHash(token)).maybeSingle();
        const inv = data as InvitationRow | null;
        if (!inv) return jsonError('Pass not found or replaced by a newer one.', 404, { code: 'unknown_pass' });
        if (inv.property_id !== propertyId) return jsonError('This pass is for a different property.', 403, { code: 'wrong_property' });

        const { settings } = await loadSettings(ctx.property);
        const window = arrivalWindow(inv, settings);
        const { data: hostUser } = inv.host_user_id
            ? await supabaseAdmin.from('users').select('full_name').eq('id', inv.host_user_id).maybeSingle()
            : { data: null };
        const summary = {
            id: inv.id, visitor_name: inv.visitor_name, company: inv.company, purpose: inv.purpose, category: inv.category,
            visit_date: inv.visit_date, expected_arrival_at: inv.expected_arrival_at, guest_count: inv.guest_count,
            host_name: hostUser?.full_name ?? null, state: inv.state, otp_verified: !!inv.otp_verified_at, visit_id: inv.visit_id,
        };

        let problem: string | null = null;
        if (inv.state === 'ARRIVED') problem = 'already_used';
        else if (inv.state !== 'READY_FOR_ARRIVAL') problem = inv.state.toLowerCase();
        else if (!window.ok) problem = window.reason === 'early' ? 'too_early' : 'too_late';

        if (body.action !== 'admit') return NextResponse.json({ invitation: summary, can_admit: !problem, problem });

        if (inv.state === 'ARRIVED' && inv.visit_id) {
            return NextResponse.json({ duplicate: true, visit_id: inv.visit_id, invitation: summary });
        }
        const override = text(body.override_reason, 200);
        if (problem && !(override && (problem === 'too_early' || problem === 'too_late'))) {
            return jsonError(problemText(problem), 409, { code: problem });
        }

        const profile = await upsertVisitor({
            organizationId: inv.organization_id, propertyId, mobileE164: inv.mobile_e164, name: inv.visitor_name,
            company: inv.company, email: inv.email, mobileVerified: !!inv.otp_verified_at, createdBy: ctx.caller.userId,
        });
        // Host approval already happened before the pass was issued; security approval may still apply.
        const req = requirementsFor(settings, inv.category, { preApproved: true });
        const created = await createVisit({
            organizationId: inv.organization_id, propertyId, visitorRefId: profile.id, name: inv.visitor_name,
            mobileE164: inv.mobile_e164, company: inv.company, category: inv.category, purpose: inv.purpose,
            hostId: inv.host_user_id, whomToMeet: hostUser?.full_name || 'Host', source: 'qr',
            needsApproval: req.securityApproval, idempotencyKey: `inv-${inv.id}`, createdBy: ctx.caller.userId,
            invitationId: inv.id, otpVerifiedAt: inv.otp_verified_at, idVerificationId: inv.id_verification_id,
            expectedDepartureAt: inv.expected_departure_at,
        });
        const visitId = created.visit.id as string;
        await supabaseAdmin.from('vms_invitations')
            .update({ state: 'ARRIVED', visit_id: visitId, visitor_ref_id: profile.id, updated_at: new Date().toISOString() })
            .eq('id', inv.id).eq('state', 'READY_FOR_ARRIVAL');
        if (override) {
            await logVisitEvent({ visitId, organizationId: inv.organization_id, propertyId, type: 'OVERRIDE', actorId: ctx.caller.userId, actorKind: 'user', reason: override, details: { skipped: [problem] } });
        }
        if (!req.securityApproval && !created.duplicate) {
            void notifyHostArrived({
                visitId, hostId: inv.host_user_id, organizationId: inv.organization_id, propertyId,
                propertyName: ctx.property.name || 'the property', visitorName: inv.visitor_name, company: inv.company,
            }).catch(() => undefined);
        }
        return NextResponse.json({
            visit: { id: visitId, visitor_id: created.visit.visitor_id, visit_state: created.visit.visit_state },
            checkout_code: created.checkoutCode,
            needs_approval: req.securityApproval,
            duplicate: created.duplicate,
            invitation: summary,
        });
    } catch (e) {
        return handleError(e, 'scan');
    }
}

function problemText(p: string) {
    switch (p) {
        case 'already_used': return 'This pass has already been used.';
        case 'too_early': return 'Too early for this pass. Give a reason to let them in now.';
        case 'too_late': return 'This pass\'s time window has passed. Give a reason to let them in.';
        case 'invited': case 'registration_completed': return 'The visitor has not finished registering.';
        case 'pending_approval': return 'The host has not approved this visit yet.';
        default: return `This pass cannot be used (${p.replace(/_/g, ' ')}).`;
    }
}
