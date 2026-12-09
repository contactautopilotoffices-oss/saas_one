/**
 * Public visitor registration (no login; the link token is the only key).
 *
 * GET  /api/visitor/register/[token]
 *      What the visitor needs to see: property, host, date, their name, masked phone.
 * POST /api/visitor/register/[token]
 *      { action: 'send_otp', prefer?: 'email' }
 *      { action: 'submit', challenge_id?, code?, full_name, email?, company?, consent: true }
 *
 * OTP is asked when the property's OTP rule says so (or always for registration when
 * OTP is on at all). Submitting NEVER checks anyone in: it moves the invitation to
 * READY_FOR_ARRIVAL (pass issued) or PENDING_APPROVAL (host must approve first).
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { checkRateLimit } from '@/frontend/utils/rate-limiter';
import { clientIp, getProperty, loadSettings, jsonError, isUuid } from '@/backend/lib/vms/context';
import { tokenHash, hostName, issuePass, type InvitationRow } from '@/backend/lib/vms/invitations';
import { sendVisitorOtp, verifyVisitorOtp, consumeVerifiedOtp } from '@/backend/lib/vms/otp';
import { maskMobile, normalizeEmail } from '@/backend/lib/vms/phone';
import { upsertVisitor } from '@/backend/lib/vms/identity';
import { askHostToApprove } from '@/backend/lib/vms/notify';
import { readJson, text, handleError, todayIST } from '@/backend/lib/vms/http';

type Params = { params: Promise<{ token: string }> };
const NOTICE_VERSION = 'vms-register-v1';

async function load(token: string): Promise<InvitationRow | null> {
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
    const { data } = await supabaseAdmin.from('vms_invitations').select('*').eq('token_hash', tokenHash(token)).maybeSingle();
    return data as InvitationRow | null;
}

function closedReason(inv: InvitationRow): string | null {
    if (['CANCELLED', 'REJECTED', 'EXPIRED', 'ARRIVED'].includes(inv.state)) return inv.state.toLowerCase();
    if (new Date(inv.token_expires_at).getTime() < Date.now() || inv.visit_date < todayIST()) return 'expired';
    return null;
}

function limited(request: Request, bucket: string, max: number) {
    return !checkRateLimit(`vms:reg:${bucket}:${clientIp(request)}`, { maxRequests: max, windowMs: 60_000 }).allowed;
}

export async function GET(request: Request, { params }: Params) {
    if (limited(request, 'get', 30)) return jsonError('Too many requests. Wait a minute.', 429);
    const { token } = await params;
    const inv = await load(token);
    if (!inv) return jsonError('This link is not valid. Ask your host to send a new one.', 404);
    const property = await getProperty(inv.property_id);
    const { settings } = property ? await loadSettings(property) : { settings: null };
    return NextResponse.json({
        state: inv.state,
        closed: closedReason(inv),
        property_name: property?.name ?? '',
        host_name: await hostName(inv.host_user_id),
        visitor_name: inv.visitor_name,
        company: inv.company,
        purpose: inv.purpose,
        visit_date: inv.visit_date,
        expected_arrival_at: inv.expected_arrival_at,
        mobile_masked: maskMobile(inv.mobile_e164),
        has_email: !!inv.email,
        otp_required: !!settings && settings.otp.when !== 'never',
        registered: !!inv.registered_at,
    });
}

export async function POST(request: Request, { params }: Params) {
    if (limited(request, 'post', 10)) return jsonError('Too many requests. Wait a minute.', 429);
    const { token } = await params;
    const inv = await load(token);
    if (!inv) return jsonError('This link is not valid. Ask your host to send a new one.', 404);
    const closed = closedReason(inv);
    if (closed) return jsonError(`This invitation is ${closed}.`, 410, { code: closed });
    const property = await getProperty(inv.property_id);
    if (!property) return jsonError('Property not found', 404);
    const body = await readJson(request);

    try {
        const { settings } = await loadSettings(property);
        const otpNeeded = settings.otp.when !== 'never';

        if (body.action === 'send_otp') {
            if (!otpNeeded) return jsonError('No code is needed for this visit.', 400);
            const email = normalizeEmail(body.email) || inv.email;
            const res = await sendVisitorOtp({
                organizationId: inv.organization_id, propertyId: inv.property_id, propertyName: property.name || 'the property',
                mobile: inv.mobile_e164, email, purpose: 'invitation', channels: settings.otp.channels,
                prefer: body.prefer === 'email' ? 'email' : undefined, visitorRefId: inv.visitor_ref_id,
            });
            if (!res.ok) return jsonError(res.error, res.status, { code: res.code });
            return NextResponse.json({ challenge_id: res.challengeId, sent_to: res.sentTo, expires_at: res.expiresAt, ...(res.testCode ? { test_code: res.testCode } : {}) });
        }

        if (body.action !== 'submit') return jsonError('Unknown action.', 400);
        if (!['INVITED', 'REGISTRATION_COMPLETED'].includes(inv.state)) {
            return NextResponse.json({ ok: true, state: inv.state, already: true });
        }
        if (body.consent !== true) return jsonError('Please agree to the privacy notice to continue.', 400, { code: 'consent_required' });
        const fullName = text(body.full_name, 100) || inv.visitor_name;
        const email = normalizeEmail(body.email) || inv.email;

        let otpAt: string | null = null;
        if (otpNeeded) {
            if (!isUuid(body.challenge_id)) return jsonError('Enter the code we sent you.', 400, { code: 'otp_required' });
            const v = await verifyVisitorOtp({ challengeId: body.challenge_id, propertyId: inv.property_id, mobile: inv.mobile_e164, purpose: 'invitation', code: String(body.code ?? '') });
            if (!v.ok) return jsonError(v.error, 400, { attempts_left: v.attemptsLeft });
            const spent = await consumeVerifiedOtp({ challengeId: body.challenge_id, propertyId: inv.property_id, mobile: inv.mobile_e164, purpose: 'invitation' });
            if (!spent) return jsonError('That code was already used. Send a new one.', 400);
            otpAt = spent.verified_at;
        }

        const profile = await upsertVisitor({
            organizationId: inv.organization_id, propertyId: inv.property_id, mobileE164: inv.mobile_e164, name: fullName,
            company: text(body.company, 100) || inv.company, email, mobileVerified: !!otpAt,
        });
        await supabaseAdmin.from('vms_visitor_consents').insert({
            organization_id: inv.organization_id, property_id: inv.property_id, visitor_ref_id: profile.id,
            purpose: 'data_processing', notice_version: NOTICE_VERSION, method: otpAt ? 'otp' : 'tap', otp_challenge_id: otpAt ? body.challenge_id : null,
        });

        const needsHost = settings.approval.pre_registration === 'host' && !!inv.host_user_id;
        const now = new Date().toISOString();
        const { data: moved } = await supabaseAdmin.from('vms_invitations').update({
            visitor_ref_id: profile.id,
            visitor_name: fullName,
            email,
            company: text(body.company, 100) || inv.company,
            registered_at: now,
            otp_verified_at: otpAt,
            consent_at: now,
            consent_version: NOTICE_VERSION,
            state: needsHost ? 'PENDING_APPROVAL' : 'REGISTRATION_COMPLETED',
            approval_status: needsHost ? 'pending' : 'not_required',
            updated_at: now,
        }).eq('id', inv.id).in('state', ['INVITED', 'REGISTRATION_COMPLETED']).select('*').maybeSingle();
        if (!moved) return NextResponse.json({ ok: true, state: inv.state, already: true });

        if (needsHost) {
            void askHostToApprove({
                hostId: inv.host_user_id, invitationId: inv.id, visitorName: fullName, propertyName: property.name || 'the property',
                visitDate: inv.visit_date, organizationId: inv.organization_id, propertyId: inv.property_id,
            }).catch(() => undefined);
            return NextResponse.json({ ok: true, state: 'PENDING_APPROVAL' });
        }
        const pass = await issuePass(moved as InvitationRow, ['REGISTRATION_COMPLETED'], property.name || 'the property');
        return NextResponse.json({ ok: true, state: 'READY_FOR_ARRIVAL', pass_path: pass ? `/visitor/pass/${pass}` : null });
    } catch (e) {
        return handleError(e, 'register');
    }
}
