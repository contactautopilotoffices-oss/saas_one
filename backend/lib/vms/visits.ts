/**
 * Creating and moving visits (rows in the existing visitor_logs table).
 *
 * Every state change goes through public.vms_transition_visit(), which is atomic,
 * refuses impossible moves (duplicate check-in/out, re-entry after checkout) and
 * writes vms_visit_events. Creation is idempotent per (property, idempotency_key).
 */
import { randomInt } from 'crypto';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { sha256 } from './context';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

export const TERMINAL_STATES = ['CHECKED_OUT', 'REJECTED', 'CANCELLED', 'MANUALLY_CLOSED'] as const;
export type VisitState =
    | 'ARRIVED' | 'PENDING_VERIFICATION' | 'PENDING_APPROVAL' | 'CHECKED_IN'
    | 'CHECKED_OUT' | 'REJECTED' | 'CANCELLED' | 'MANUALLY_CLOSED';

export type ActorKind = 'user' | 'kiosk' | 'visitor' | 'system';

export class VisitError extends Error {
    constructor(message: string, public status: number, public code: string) { super(message); }
}

/** 8 characters from an alphabet without look-alikes, shown as XXXX-XXXX. ~40 bits. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newCheckoutCode(): string {
    let s = '';
    for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
    return `${s.slice(0, 4)}-${s.slice(4)}`;
}
export const normalizeCheckoutCode = (raw: string) => String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export const hashCheckoutCode = (raw: string) => sha256(`checkout:${normalizeCheckoutCode(raw)}`);

export interface NewVisit {
    organizationId: string;
    propertyId: string;
    visitorRefId: string | null;
    name: string;
    mobileE164: string | null;
    company: string | null;
    category: string;
    purpose: string | null;
    hostId: string | null;
    whomToMeet: string;
    source: 'walk_in' | 'invitation' | 'qr' | 'face' | 'manual' | 'kiosk';
    needsApproval: boolean;
    idempotencyKey: string | null;
    createdBy: string | null;
    invitationId?: string | null;
    otpVerifiedAt?: string | null;
    idVerificationId?: string | null;
    expectedDepartureAt?: string | null;
}

export interface CreatedVisit {
    visit: Row;
    checkoutCode: string | null;
    duplicate: boolean;
}

async function generateVisitorId(propertyId: string): Promise<string> {
    const { data, error } = await supabaseAdmin.rpc('generate_visitor_id', { p_property_id: propertyId });
    if (error || !data) throw new VisitError('Could not generate a visitor ID.', 500, 'visitor_id');
    return data as string;
}

export async function findByIdempotencyKey(propertyId: string, key: string) {
    const { data } = await supabaseAdmin
        .from('visitor_logs')
        .select('*')
        .eq('property_id', propertyId)
        .eq('idempotency_key', key)
        .maybeSingle();
    return data;
}

/**
 * Insert a visit. Without approval it starts CHECKED_IN; with approval it waits in
 * PENDING_APPROVAL (the visitor stays at the desk until approved, then reception lets
 * them in). A retried request with the same idempotency key returns the first visit.
 */
export async function createVisit(v: NewVisit): Promise<CreatedVisit> {
    if (v.idempotencyKey) {
        const existing = await findByIdempotencyKey(v.propertyId, v.idempotencyKey);
        if (existing) return { visit: existing, checkoutCode: null, duplicate: true };
    }

    const checkoutCode = newCheckoutCode();
    const base = {
        property_id: v.propertyId,
        organization_id: v.organizationId,
        visitor_ref_id: v.visitorRefId,
        category: v.category.slice(0, 20),
        name: v.name,
        mobile: v.mobileE164,
        coming_from: v.company,
        purpose: v.purpose,
        whom_to_meet: v.whomToMeet || 'General Visit',
        host_id: v.hostId,
        created_by: v.createdBy,
        checkin_time: new Date().toISOString(),
        status: 'checked_in',
        approval_status: v.needsApproval ? 'pending' : 'approved',
        visit_state: v.needsApproval ? 'PENDING_APPROVAL' : 'CHECKED_IN',
        source: v.source,
        idempotency_key: v.idempotencyKey,
        checkout_token_hash: hashCheckoutCode(checkoutCode),
        // invitation_id exists only once P2 is applied: send it only for invitation visits.
        ...(v.invitationId ? { invitation_id: v.invitationId } : {}),
        otp_verified_at: v.otpVerifiedAt ?? null,
        id_verification_id: v.idVerificationId ?? null,
        expected_departure_at: v.expectedDepartureAt ?? null,
    };

    for (let attempt = 0; attempt < 3; attempt++) {
        const visitorId = await generateVisitorId(v.propertyId);
        const { data, error } = await supabaseAdmin
            .from('visitor_logs')
            .insert({ ...base, visitor_id: visitorId })
            .select('*')
            .single();
        if (!error && data) return { visit: data, checkoutCode, duplicate: false };

        if (error?.code === '23505') {
            const msg = `${error.message} ${error.details ?? ''}`;
            if (v.idempotencyKey && msg.includes('idempotency')) {
                const existing = await findByIdempotencyKey(v.propertyId, v.idempotencyKey);
                if (existing) return { visit: existing, checkoutCode: null, duplicate: true };
            }
            if (msg.includes('visitor_id')) continue; // counter out of step with a manual ID: take the next one
        }
        console.error('[vms] create visit failed:', error?.message);
        throw new VisitError('Could not save the visit. Try again.', 500, 'insert');
    }
    throw new VisitError('Could not allocate a visitor ID. Try again.', 500, 'visitor_id');
}

const ERROR_MAP: Array<[RegExp, string, number, string]> = [
    [/VMS_VISIT_NOT_FOUND/, 'Visit not found.', 404, 'not_found'],
    [/VMS_ALREADY_IN_STATE: CHECKED_IN/, 'This visitor is already checked in.', 409, 'duplicate_checkin'],
    [/VMS_ALREADY_IN_STATE: CHECKED_OUT/, 'This visitor has already checked out.', 409, 'duplicate_checkout'],
    [/VMS_ALREADY_IN_STATE/, 'The visit is already in that state.', 409, 'same_state'],
    [/VMS_INVALID_TRANSITION/, 'That step is not allowed for this visit any more.', 409, 'invalid_transition'],
];

/** The only way new code changes a visit's state. */
export async function transitionVisit(args: {
    visitId: string;
    to: VisitState;
    actorId: string | null;
    actorKind: ActorKind;
    reason?: string | null;
    details?: Record<string, unknown>;
}) {
    const { data, error } = await supabaseAdmin.rpc('vms_transition_visit', {
        p_visit_id: args.visitId,
        p_to_state: args.to,
        p_actor_id: args.actorId,
        p_actor_kind: args.actorKind,
        p_reason: args.reason ?? null,
        p_details: args.details ?? {},
    });
    if (error) {
        const hit = ERROR_MAP.find(([re]) => re.test(error.message));
        if (hit) throw new VisitError(hit[1], hit[2], hit[3]);
        console.error('[vms] transition failed:', error.message);
        throw new VisitError('Could not update the visit.', 500, 'transition');
    }
    return data as Row;
}

/** Append an event that is not a state change (OTP verified, ID checked, face match, override). */
export async function logVisitEvent(args: {
    visitId: string;
    organizationId: string;
    propertyId: string;
    type: string;
    actorId: string | null;
    actorKind: ActorKind;
    reason?: string | null;
    details?: Record<string, unknown>;
}) {
    const { error } = await supabaseAdmin.from('vms_visit_events').insert({
        visit_id: args.visitId,
        organization_id: args.organizationId,
        property_id: args.propertyId,
        event_type: args.type,
        actor_user_id: args.actorId,
        actor_kind: args.actorKind,
        reason: args.reason ?? null,
        details: args.details ?? {},
    });
    if (error) console.warn('[vms] event log failed:', error.message);
}

/** A visit at this property by row id, legacy visitor_id or the new checkout code. */
export async function findVisit(propertyId: string, ref: { id?: string; visitorId?: string; checkoutCode?: string }) {
    let q = supabaseAdmin.from('visitor_logs').select('*').eq('property_id', propertyId);
    if (ref.id) q = q.eq('id', ref.id);
    else if (ref.checkoutCode) q = q.eq('checkout_token_hash', hashCheckoutCode(ref.checkoutCode));
    else if (ref.visitorId) q = q.eq('visitor_id', ref.visitorId);
    else return null;
    const { data } = await q.maybeSingle();
    return data as Row | null;
}
