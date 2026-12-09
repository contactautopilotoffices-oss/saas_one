/**
 * Who is calling a VMS route, for which property, and that property's effective settings.
 *
 * Levels (highest first):
 *   admin      master admin, org admin of the property's org, or property_admin of the property.
 *              Can change settings, pair kiosks, override.
 *   reception  any internal member of the property or its org (security, staff, mst, ...).
 *              Runs check-in, checkout, QR scan, ID checks.
 *   host       an outside member (tenant, vendor) of the property or org. Can invite and
 *              approve only their own visitors.
 *   kiosk      no login, but a paired kiosk tablet (x-vms-kiosk-token header).
 *   none
 */
import { NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { checkRateLimit } from '@/frontend/utils/rate-limiter';
import {
    resolveCaller, isCallerError, canUseProperty, isOrgAdmin, type CallerAccess,
} from '@/backend/lib/auth/callerAccess';
import {
    FEATURE_KEY, readSettings, readPolicy, applyPolicy, type PropertyVmsSettings, type OrgVmsPolicy,
} from './settings';

export type VmsLevel = 'admin' | 'reception' | 'host' | 'none';

export interface VmsProperty {
    id: string;
    organization_id: string;
    name: string | null;
    code: string | null;
}

export const KIOSK_HEADER = 'x-vms-kiosk-token';

export const sha256 = (raw: string) => createHash('sha256').update(raw).digest('hex');

export const isUuid = (v: unknown): v is string =>
    typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export async function getProperty(propertyId: string): Promise<VmsProperty | null> {
    if (!isUuid(propertyId)) return null;
    const { data } = await supabaseAdmin
        .from('properties')
        .select('id, organization_id, name, code')
        .eq('id', propertyId)
        .maybeSingle();
    return (data as VmsProperty | null) ?? null;
}

export function levelFor(caller: CallerAccess, property: VmsProperty): VmsLevel {
    if (caller.isMasterAdmin || isOrgAdmin(caller, property.organization_id)) return 'admin';
    if (caller.propertyMemberships.some(m => m.property_id === property.id && m.role === 'property_admin')) return 'admin';
    if (canUseProperty(caller, property.id, property.organization_id)) return 'reception';
    const member = caller.propertyMemberships.some(m => m.property_id === property.id)
        || caller.orgMemberships.some(m => m.organization_id === property.organization_id);
    return member ? 'host' : 'none';
}

const RANK: Record<VmsLevel, number> = { none: 0, host: 1, reception: 2, admin: 3 };
export const atLeast = (level: VmsLevel, need: VmsLevel) => RANK[level] >= RANK[need];

export function jsonError(message: string, status: number, extra: Record<string, unknown> = {}) {
    return NextResponse.json({ error: message, ...extra }, { status });
}

export interface VmsContext {
    caller: CallerAccess;
    property: VmsProperty;
    level: VmsLevel;
}

/** Signed-in caller with at least `need` on this property, or the response to send. */
export async function requireVms(request: Request, propertyId: string, need: VmsLevel): Promise<VmsContext | NextResponse> {
    const property = await getProperty(propertyId);
    if (!property) return jsonError('Property not found', 404);
    const caller = await resolveCaller(request);
    if (isCallerError(caller)) return caller;
    const level = levelFor(caller, property);
    if (!atLeast(level, need)) return jsonError('You do not have access to visitor management at this property.', 403);
    return { caller, property, level };
}

export const isResponse = (x: unknown): x is NextResponse => x instanceof NextResponse;

/** A paired, unrevoked kiosk for this property, from the request header. Updates last_seen_at. */
export async function kioskDevice(request: Request, propertyId: string): Promise<{ id: string; label: string } | null> {
    const raw = request.headers.get(KIOSK_HEADER) || '';
    if (raw.length < 20) return null;
    const { data } = await supabaseAdmin
        .from('vms_kiosk_devices')
        .select('id, label, property_id, revoked_at')
        .eq('token_hash', sha256(raw))
        .maybeSingle();
    if (!data || data.revoked_at || data.property_id !== propertyId) return null;
    void supabaseAdmin.from('vms_kiosk_devices').update({ last_seen_at: new Date().toISOString() }).eq('id', data.id);
    return { id: data.id as string, label: data.label as string };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function loadPolicy(organizationId: string): Promise<OrgVmsPolicy> {
    const { data, error } = await supabaseAdmin
        .from('vms_face_settings')
        .select('*')
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) console.warn('[vms] org policy read failed, using defaults:', error.message);
    return readPolicy((data as { vms_policy?: unknown } | null)?.vms_policy);
}

export async function loadRawSettings(propertyId: string): Promise<{ settings: PropertyVmsSettings; enabled: boolean; stored: boolean }> {
    const { data } = await supabaseAdmin
        .from('property_features')
        .select('is_enabled, settings')
        .eq('property_id', propertyId)
        .eq('feature_key', FEATURE_KEY)
        .maybeSingle();
    return {
        settings: readSettings(data?.settings),
        enabled: data ? data.is_enabled !== false : true,
        stored: !!data,
    };
}

/** Effective settings for a property (stored settings limited by the org floor). */
export async function loadSettings(property: VmsProperty) {
    const [raw, policy] = await Promise.all([loadRawSettings(property.id), loadPolicy(property.organization_id)]);
    const { settings, limited } = applyPolicy(raw.settings, policy);
    return { settings, policy, limited, stored: raw.stored, enabled: raw.enabled };
}

/** Client IP for rate limiting and audit. */
export function clientIp(request: Request): string {
    return (request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
        || request.headers.get('x-real-ip') || 'unknown';
}

// ---------------------------------------------------------------------------
// Public (kiosk / visitor) access
// ---------------------------------------------------------------------------

/**
 * Gate for routes a no-login kiosk can call. Order:
 *  1. per-IP rate limit (in-memory, per instance: a speed bump, not the only control);
 *  2. a paired kiosk token or a signed-in staff member of the property always passes;
 *  3. otherwise allowed only while the property has not switched on "require paired kiosk".
 * Returns null when allowed, or the response to send.
 */
export async function publicKioskGate(request: Request, propertyId: string, bucket: string, maxPerMinute = 30): Promise<NextResponse | null> {
    const rl = checkRateLimit(`vms:${bucket}:${propertyId}:${clientIp(request)}`, { maxRequests: maxPerMinute, windowMs: 60_000 });
    if (!rl.allowed) return jsonError('Too many requests. Please wait a minute.', 429);

    if (await kioskDevice(request, propertyId)) return null;
    const property = await getProperty(propertyId);
    if (!property) return jsonError('Property not found', 404);

    const raw = await loadRawSettings(propertyId);
    if (!raw.settings.kiosk.require_pairing) return null;

    const caller = await resolveCaller(request);
    if (!isCallerError(caller) && atLeast(levelFor(caller, property), 'reception')) return null;
    return jsonError('This kiosk is not paired. Ask reception to pair this tablet.', 401, { code: 'kiosk_not_paired' });
}

/** Strip characters that would change a PostgREST or() filter. */
export function safeSearch(raw: string | null | undefined, max = 60): string {
    return String(raw ?? '').replace(/[,()*%\\:"']/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
