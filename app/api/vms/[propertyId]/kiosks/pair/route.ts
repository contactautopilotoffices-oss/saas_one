/**
 * POST /api/vms/[propertyId]/kiosks/pair  { code }   (public: the tablet has no login)
 * Swaps a valid 6-digit pairing code for a long device token, returned once.
 * The tablet keeps it and sends it as the x-vms-kiosk-token header.
 * 5 tries per minute per IP; a code works once and only within 10 minutes.
 */
import { NextResponse } from 'next/server';
import { randomBytes } from 'crypto';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { checkRateLimit } from '@/frontend/utils/rate-limiter';
import { sha256, clientIp, jsonError, getProperty } from '@/backend/lib/vms/context';
import { readJson, type PropertyParams } from '@/backend/lib/vms/http';

export async function POST(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const rl = checkRateLimit(`vms:pair:${clientIp(request)}`, { maxRequests: 5, windowMs: 60_000 });
    if (!rl.allowed) return jsonError('Too many tries. Wait a minute.', 429);

    const property = await getProperty(propertyId);
    if (!property) return jsonError('Property not found', 404);
    const body = await readJson(request);
    const code = String(body.code ?? '').replace(/\D/g, '');
    if (code.length !== 6) return jsonError('Enter the 6-digit code from Visitor settings.', 400);

    const token = randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    // One atomic update: only an unexpired, unused, unrevoked code for this property matches.
    const { data, error } = await supabaseAdmin
        .from('vms_kiosk_devices')
        .update({ token_hash: sha256(token), pairing_code_hash: null, pairing_expires_at: null, paired_at: now, last_seen_at: now })
        .eq('property_id', propertyId)
        .eq('pairing_code_hash', sha256(`pair:${propertyId}:${code}`))
        .gt('pairing_expires_at', now)
        .is('revoked_at', null)
        .select('id, label')
        .maybeSingle();
    if (error || !data) return jsonError('That code is wrong or has expired. Make a new one in Visitor settings.', 400);

    return NextResponse.json({ token, kiosk: data, property: { id: property.id, name: property.name } });
}
