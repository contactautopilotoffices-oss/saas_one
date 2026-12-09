/**
 * Kiosk tablets for a property (admin only).
 * GET    list paired / waiting tablets
 * POST   { label } -> a 6-digit pairing code, valid 10 minutes, shown once
 * DELETE ?id=   revoke a tablet (it stops working at once)
 *
 * Only sha256 hashes of pairing codes and device tokens are stored.
 */
import { NextResponse } from 'next/server';
import { randomInt } from 'crypto';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { requireVms, isResponse, sha256, isUuid, jsonError } from '@/backend/lib/vms/context';
import { readJson, text, handleError, type PropertyParams } from '@/backend/lib/vms/http';

const PAIRING_TTL_MS = 10 * 60_000;

export async function GET(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'admin');
    if (isResponse(ctx)) return ctx;
    const { data, error } = await supabaseAdmin
        .from('vms_kiosk_devices')
        .select('id, label, paired_at, last_seen_at, revoked_at, pairing_expires_at, created_at')
        .eq('property_id', propertyId)
        .order('created_at', { ascending: false })
        .limit(50);
    if (error) return handleError(error, 'kiosks GET');
    return NextResponse.json({ kiosks: data ?? [] });
}

export async function POST(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'admin');
    if (isResponse(ctx)) return ctx;
    const body = await readJson(request);
    const label = text(body.label, 60) || 'Reception tablet';
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const expires = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
    const { data, error } = await supabaseAdmin
        .from('vms_kiosk_devices')
        .insert({
            organization_id: ctx.property.organization_id,
            property_id: propertyId,
            label,
            pairing_code_hash: sha256(`pair:${propertyId}:${code}`),
            pairing_expires_at: expires,
            created_by: ctx.caller.userId,
        })
        .select('id, label, pairing_expires_at')
        .single();
    if (error) return handleError(error, 'kiosks POST');
    return NextResponse.json({ kiosk: data, pairing_code: code, expires_at: expires });
}

export async function DELETE(request: Request, { params }: PropertyParams) {
    const { propertyId } = await params;
    const ctx = await requireVms(request, propertyId, 'admin');
    if (isResponse(ctx)) return ctx;
    const id = new URL(request.url).searchParams.get('id');
    if (!isUuid(id)) return jsonError('Kiosk id required', 400);
    const { error } = await supabaseAdmin
        .from('vms_kiosk_devices')
        .update({ revoked_at: new Date().toISOString(), revoked_by: ctx.caller.userId, token_hash: null, pairing_code_hash: null })
        .eq('id', id)
        .eq('property_id', propertyId);
    if (error) return handleError(error, 'kiosks DELETE');
    return NextResponse.json({ ok: true });
}
