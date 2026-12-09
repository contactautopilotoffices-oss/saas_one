/**
 * POST /api/vms/[propertyId]/otp   (reception, or a kiosk tablet)
 *   { action: 'send', mobile, email?, prefer?: 'email' }       -> { challenge_id, sent_to, channel }
 *   { action: 'verify', challenge_id, mobile, code }            -> { verified: true }
 *
 * A verified code is later spent once by /walk-in. An OTP proves the visitor holds the
 * phone (or email). It is not an ID check and never lets anyone in on its own.
 */
import { NextResponse } from 'next/server';
import { requireVms, isResponse, publicKioskGate, getProperty, loadSettings, jsonError, isUuid } from '@/backend/lib/vms/context';
import { sendVisitorOtp, verifyVisitorOtp } from '@/backend/lib/vms/otp';
import { normalizeMobile, normalizeEmail } from '@/backend/lib/vms/phone';
import { findVisitorByMobile } from '@/backend/lib/vms/identity';
import { readJson, handleError, type PropertyParams } from '@/backend/lib/vms/http';

export async function POST(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const body = await readJson(request);

    // Reception signs in; a kiosk passes the kiosk gate instead.
    let userId: string | null = null;
    const staff = await requireVms(request, propertyId, 'reception');
    if (isResponse(staff)) {
        const gate = await publicKioskGate(request, propertyId, 'otp', 10);
        if (gate) return gate;
    } else {
        userId = staff.caller.userId;
    }
    const property = isResponse(staff) ? await getProperty(propertyId) : staff.property;
    if (!property) return jsonError('Property not found', 404);

    const mobile = normalizeMobile(body.mobile);
    if (!mobile) return jsonError('Enter a valid mobile number.', 400);

    try {
        if (body.action === 'verify') {
            if (!isUuid(body.challenge_id)) return jsonError('Send a code first.', 400);
            const res = await verifyVisitorOtp({ challengeId: body.challenge_id, propertyId, mobile, purpose: 'walk_in', code: String(body.code ?? '') });
            if (!res.ok) return jsonError(res.error, 400, { attempts_left: res.attemptsLeft });
            return NextResponse.json({ verified: true });
        }

        const { settings } = await loadSettings(property);
        const known = await findVisitorByMobile(property.organization_id, mobile).catch(() => null);
        const email = normalizeEmail(body.email) || known?.email || null;
        const res = await sendVisitorOtp({
            organizationId: property.organization_id,
            propertyId,
            propertyName: property.name || 'the property',
            mobile,
            email,
            purpose: 'walk_in',
            channels: settings.otp.channels,
            prefer: body.prefer === 'email' ? 'email' : undefined,
            userId,
            visitorRefId: known?.id ?? null,
        });
        if (!res.ok) return jsonError(res.error, res.status, { code: res.code });
        return NextResponse.json({
            challenge_id: res.challengeId,
            channel: res.channel,
            sent_to: res.sentTo,
            fell_back: res.fellBack,
            expires_at: res.expiresAt,
            ...(res.testCode ? { test_code: res.testCode } : {}),
        });
    } catch (e) {
        return handleError(e, 'otp');
    }
}
