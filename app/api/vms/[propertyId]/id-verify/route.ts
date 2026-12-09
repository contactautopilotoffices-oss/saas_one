/**
 * POST /api/vms/[propertyId]/id-verify   (reception only; optional per property)
 *
 *   { mobile, name, method: 'aadhaar_secure_qr', qr_text, consent: true }
 *       Offline Aadhaar Secure QR: signature checked against the UIDAI certificate,
 *       last 4 digits + name kept, everything else discarded. No Aadhaar OTP, no UIDAI call.
 *   { mobile, name, method: 'driving_licence' | 'pan' | ..., last4?, consent: true }
 *       Card sighted by the guard; only the last 4 characters may be kept.
 *
 * Returns { id_verification_id, result, name_match } to pass to /walk-in.
 * Never returns or stores the full number, photo, address or date of birth.
 */
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse, loadSettings, jsonError } from '@/backend/lib/vms/context';
import { readAadhaarQr, verificationRecord, AadhaarQrError, nameMatch } from '@/backend/lib/vms/aadhaar';
import { normalizeMobile } from '@/backend/lib/vms/phone';
import { upsertVisitor } from '@/backend/lib/vms/identity';
import { ID_METHODS } from '@/backend/lib/vms/settings';
import { readJson, text, handleError, type PropertyParams } from '@/backend/lib/vms/http';

const NOTICE_VERSION = 'vms-id-v1';

export async function POST(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'reception');
    if (isResponse(ctx)) return ctx;
    const body = await readJson(request);

    const { settings } = await loadSettings(ctx.property);
    if (settings.id_verification.mode === 'off') return jsonError('ID checks are switched off for this property.', 403);
    const method = String(body.method || '');
    if (!(ID_METHODS as readonly string[]).includes(method) || !settings.id_verification.methods.includes(method as never)) {
        return jsonError('That ID type is not allowed here.', 400);
    }
    if (body.consent !== true) return jsonError('Ask the visitor for consent before checking their ID.', 400, { code: 'consent_required' });

    const mobile = normalizeMobile(body.mobile);
    const name = text(body.name, 100);
    if (!mobile || !name) return jsonError('Enter the visitor\'s name and mobile first.', 400);

    let record: { method: string; result: string; masked_ref: string | null; verified_name: string | null; name_match: boolean | null; signature_valid: boolean | null };
    let level: string = 'not_checked';
    try {
        if (method === 'aadhaar_secure_qr') {
            const parsed = readAadhaarQr(String(body.qr_text ?? ''));
            const r = verificationRecord(parsed, name);
            level = r.name_match_level;
            record = { method: r.method, result: r.result, masked_ref: r.masked_ref, verified_name: r.verified_name, name_match: r.name_match, signature_valid: r.signature_valid };
        } else {
            const last4 = String(body.last4 ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(-4);
            const cardName = text(body.name_on_card, 100);
            if (cardName) level = nameMatch(name, cardName);
            record = {
                method, result: 'sighted',
                masked_ref: last4.length === 4 ? `••••${last4}` : null,
                verified_name: cardName, name_match: cardName ? level === 'match' : null, signature_valid: null,
            };
        }
    } catch (e) {
        if (e instanceof AadhaarQrError) return jsonError(e.message, 400, { code: 'bad_qr' });
        return handleError(e, 'id-verify parse');
    }

    try {
        const profile = await upsertVisitor({
            organizationId: ctx.property.organization_id, propertyId, mobileE164: mobile, name, createdBy: ctx.caller.userId,
        });
        const { data, error } = await supabaseAdmin.from('vms_id_verifications').insert({
            organization_id: ctx.property.organization_id,
            property_id: propertyId,
            visitor_ref_id: profile.id,
            ...record,
            failure_reason: record.result === 'failed' ? 'UIDAI signature did not match' : null,
            verified_by: ctx.caller.userId,
        }).select('id, method, result, masked_ref, name_match, signature_valid').single();
        if (error) throw error;

        await supabaseAdmin.from('vms_visitor_consents').insert({
            organization_id: ctx.property.organization_id, property_id: propertyId, visitor_ref_id: profile.id,
            purpose: 'id_verification', notice_version: NOTICE_VERSION, method: 'reception_recorded', captured_by: ctx.caller.userId,
        });
        if (record.result === 'verified' || record.result === 'sighted') {
            await supabaseAdmin.from('vms_visitors')
                .update({ id_verification_status: record.result })
                .eq('id', profile.id)
                .neq('id_verification_status', 'verified');
        }

        return NextResponse.json({
            id_verification_id: data.id,
            result: data.result,
            method: data.method,
            masked_ref: data.masked_ref,
            name_match: level,
            signature_valid: data.signature_valid,
            note: data.method === 'aadhaar_sighted'
                ? 'Recorded as sighted: the UIDAI signature could not be checked (old QR, or the certificate is not set up).'
                : data.result === 'failed' ? 'The QR signature is NOT valid. Do not accept this card as verified.' : null,
        });
    } catch (e) {
        return handleError(e, 'id-verify save');
    }
}
