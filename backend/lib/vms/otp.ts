/**
 * Visitor OTP: WhatsApp (AiSensy authentication template) first, email as fallback.
 *
 * Proves control of a phone number (or email) — nothing more. It is never treated as
 * identity proof or as permission to enter.
 *
 * Reuses the vms_face_otp_challenges table (generalised in the P1 migration with
 * purpose / email / visitor_ref_id). Only sha256(challengeId:code) is stored.
 * Limits are counted in the database, so they hold across serverless instances.
 *
 * Env (names only): VMS_OTP_WA_CAMPAIGN (falls back to VMS_FACE_OTP_CAMPAIGN).
 * VMS_OTP_SCREEN_TEST=true returns the code in the response — for local testing only;
 * it is refused when NODE_ENV=production.
 */
import { randomInt, timingSafeEqual } from 'crypto';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { AiSensyService } from '@/backend/services/AiSensyService';
import { EmailService } from '@/backend/services/EmailService';
import { sha256 } from './context';
import { maskEmail, maskMobile } from './phone';

export type OtpPurpose = 'walk_in' | 'invitation' | 'checkout' | 'profile' | 'face_consent';
export type OtpChannel = 'whatsapp' | 'email';

export const OTP_TTL_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 3;
const RESEND_GAP_MS = 30_000;
const MAX_PER_15_MIN = 3;
const MAX_PER_DAY = 10;
/** A verified challenge must be used within this window. */
const USE_WITHIN_MS = 30 * 60_000;

const hashOtp = (challengeId: string, code: string) => sha256(`${challengeId}:${code}`);

export function otpCampaign(): string | null {
    return process.env.VMS_OTP_WA_CAMPAIGN || process.env.VMS_FACE_OTP_CAMPAIGN || null;
}

export function screenTestAllowed(): boolean {
    return process.env.VMS_OTP_SCREEN_TEST === 'true' && process.env.NODE_ENV !== 'production';
}

export type SendOtpResult =
    | { ok: true; challengeId: string; channel: OtpChannel | 'screen_test'; sentTo: string; expiresAt: string; fellBack: boolean; testCode?: string }
    | { ok: false; error: string; status: number; code: 'rate_limited' | 'no_channel' | 'send_failed' | 'db' };

/** Count recent challenges for this mobile (database-backed limit). */
async function recentCount(mobile: string, sinceMs: number): Promise<{ n: number; last: string | null }> {
    const since = new Date(Date.now() - sinceMs).toISOString();
    const { data, count } = await supabaseAdmin
        .from('vms_face_otp_challenges')
        .select('created_at', { count: 'exact' })
        .eq('mobile', mobile)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(1);
    return { n: count ?? 0, last: (data?.[0]?.created_at as string | undefined) ?? null };
}

function emailHtml(code: string, propertyName: string) {
    return `<div style="font-family:Arial,sans-serif;font-size:15px;color:#111">
<p>Your visitor verification code for <b>${escapeHtml(propertyName)}</b> is:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px;margin:16px 0">${code}</p>
<p>This code expires in 5 minutes. For your security, do not share this code.</p>
<p style="color:#666;font-size:12px">If you did not request this, you can ignore this email.</p></div>`;
}

export function escapeHtml(s: string) {
    return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/**
 * Send a code. Order: the first channel in `channels` that can be used; if WhatsApp
 * fails and email is allowed and known, falls back to email at once.
 * `prefer: 'email'` is the reception's "Send to email instead" button.
 */
export async function sendVisitorOtp(args: {
    organizationId: string;
    propertyId: string;
    propertyName: string;
    mobile: string;
    email?: string | null;
    purpose: OtpPurpose;
    channels: OtpChannel[];
    prefer?: OtpChannel;
    userId?: string | null;
    visitorRefId?: string | null;
}): Promise<SendOtpResult> {
    const [last15, lastDay] = await Promise.all([
        recentCount(args.mobile, 15 * 60_000),
        recentCount(args.mobile, 24 * 3600_000),
    ]);
    if (last15.last && Date.now() - new Date(last15.last).getTime() < RESEND_GAP_MS) {
        return { ok: false, error: 'Please wait 30 seconds before asking for another code.', status: 429, code: 'rate_limited' };
    }
    if (last15.n >= MAX_PER_15_MIN || lastDay.n >= MAX_PER_DAY) {
        return { ok: false, error: 'Too many codes for this number. Use manual verification or try later.', status: 429, code: 'rate_limited' };
    }

    const campaign = otpCampaign();
    let order: OtpChannel[] = args.prefer ? [args.prefer, ...args.channels.filter(c => c !== args.prefer)] : [...args.channels];
    order = order.filter(c => (c === 'whatsapp' ? !!campaign : !!args.email));
    const screenTest = !order.length && screenTestAllowed();
    if (!order.length && !screenTest) {
        return {
            ok: false, status: 503, code: 'no_channel',
            error: !campaign && !args.email
                ? 'No way to send a code: the WhatsApp OTP template is not set up and no email is known. Use manual verification.'
                : 'No allowed channel can reach this visitor. Use manual verification.',
        };
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const challengeId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();
    const firstDelivery = screenTest ? 'screen_test' : order[0];

    const { error } = await supabaseAdmin.from('vms_face_otp_challenges').insert({
        id: challengeId,
        organization_id: args.organizationId,
        property_id: args.propertyId,
        mobile: args.mobile,
        email: args.email ?? null,
        purpose: args.purpose,
        visitor_ref_id: args.visitorRefId ?? null,
        otp_hash: hashOtp(challengeId, code),
        delivery: firstDelivery,
        expires_at: expiresAt,
        created_by: args.userId ?? null,
    });
    if (error) return { ok: false, error: 'Could not create the code. Try again.', status: 500, code: 'db' };

    if (screenTest) {
        return { ok: true, challengeId, channel: 'screen_test', sentTo: 'this screen (test mode)', expiresAt, fellBack: false, testCode: code };
    }

    let fellBack = false;
    for (let i = 0; i < order.length; i++) {
        const channel = order[i];
        const sent = channel === 'whatsapp'
            ? (await AiSensyService.sendTemplate({ phone: args.mobile, campaignName: campaign!, templateParams: [code], copyCode: code })).success
            : !!(await EmailService.sendEmail({ to: args.email!, subject: 'Your visitor verification code', html: emailHtml(code, args.propertyName) }));
        if (sent) {
            if (i > 0) {
                fellBack = true;
                await supabaseAdmin.from('vms_face_otp_challenges')
                    .update({ delivery: channel, fallback_sent_at: new Date().toISOString() })
                    .eq('id', challengeId);
            }
            return {
                ok: true, challengeId, channel, expiresAt, fellBack,
                sentTo: channel === 'whatsapp' ? `WhatsApp ${maskMobile(args.mobile)}` : `email ${maskEmail(args.email)}`,
            };
        }
    }

    await supabaseAdmin.from('vms_face_otp_challenges').update({ expires_at: new Date().toISOString() }).eq('id', challengeId);
    return { ok: false, error: 'The code could not be sent. Use manual verification.', status: 502, code: 'send_failed' };
}

export type VerifyOtpResult = { ok: true } | { ok: false; error: string; attemptsLeft?: number };

/** Check a code. Bound to property, mobile and purpose, so a code for one thing cannot unlock another. */
export async function verifyVisitorOtp(args: {
    challengeId: string;
    propertyId: string;
    mobile: string;
    purpose: OtpPurpose;
    code: string;
}): Promise<VerifyOtpResult> {
    const { data: ch } = await supabaseAdmin
        .from('vms_face_otp_challenges')
        .select('id, otp_hash, attempts, expires_at, verified_at, mobile, purpose')
        .eq('id', args.challengeId)
        .eq('property_id', args.propertyId)
        .maybeSingle();

    if (!ch || ch.mobile !== args.mobile || ch.purpose !== args.purpose) return { ok: false, error: 'Code not found. Send a new one.' };
    if (ch.verified_at) return { ok: true };
    if (new Date(ch.expires_at).getTime() < Date.now()) return { ok: false, error: 'Code expired. Send a new one.' };
    if (ch.attempts >= MAX_ATTEMPTS) return { ok: false, error: 'Too many wrong attempts. Send a new code.' };

    const given = Buffer.from(hashOtp(ch.id, String(args.code || '').trim()));
    const stored = Buffer.from(String(ch.otp_hash));
    const match = given.length === stored.length && timingSafeEqual(given, stored);
    if (!match) {
        // Conditional on the attempts we read, so two parallel guesses cannot both count as one.
        const attempts = ch.attempts + 1;
        await supabaseAdmin.from('vms_face_otp_challenges').update({ attempts }).eq('id', ch.id).eq('attempts', ch.attempts);
        return { ok: false, error: 'Wrong code.', attemptsLeft: Math.max(0, MAX_ATTEMPTS - attempts) };
    }
    await supabaseAdmin.from('vms_face_otp_challenges').update({ verified_at: new Date().toISOString() }).eq('id', ch.id);
    return { ok: true };
}

/**
 * Spend a verified challenge on exactly one action (check-in, registration).
 * Atomic: a second use of the same challenge gets null.
 */
export async function consumeVerifiedOtp(args: { challengeId: string; propertyId: string; mobile: string; purpose: OtpPurpose }) {
    const { data } = await supabaseAdmin
        .from('vms_face_otp_challenges')
        .update({ consumed_at: new Date().toISOString() })
        .eq('id', args.challengeId)
        .eq('property_id', args.propertyId)
        .eq('mobile', args.mobile)
        .eq('purpose', args.purpose)
        .not('verified_at', 'is', null)
        .is('consumed_at', null)
        .gte('verified_at', new Date(Date.now() - USE_WITHIN_MS).toISOString())
        .select('id, delivery, verified_at')
        .maybeSingle();
    return data as { id: string; delivery: string; verified_at: string } | null;
}
