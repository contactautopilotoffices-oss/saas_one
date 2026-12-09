/**
 * Pre-registration (invitations).
 *
 *   INVITED -> REGISTRATION_COMPLETED -> (PENDING_APPROVAL ->) READY_FOR_ARRIVAL -> ARRIVED
 *   any open state -> CANCELLED / EXPIRED / REJECTED
 *
 * Completing registration NEVER checks the visitor in. Only reception scanning the
 * pass on the day (and then any security approval) creates a CHECKED_IN visit.
 * Registration and pass links carry a random token; only its sha256 is stored.
 */
import { randomBytes } from 'crypto';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { sha256 } from './context';
import { appBaseUrl, sendPass, type InviteMessage } from './notify';
import type { PropertyVmsSettings } from './settings';

export const OPEN_STATES = ['INVITED', 'REGISTRATION_COMPLETED', 'PENDING_APPROVAL', 'READY_FOR_ARRIVAL'] as const;
export const PASS_PREFIX = 'VMSPASS:';

export const newToken = () => randomBytes(32).toString('base64url');
export const tokenHash = (t: string) => sha256(`vms-invite:${t}`);
export const passHash = (t: string) => sha256(`vms-pass:${t}`);

export const registerUrl = (token: string) => `${appBaseUrl()}/visitor/register/${token}`;
export const passUrl = (token: string) => `${appBaseUrl()}/visitor/pass/${token}`;

/** Pull the pass token out of whatever the scanner read (bare token, VMSPASS:..., or the pass URL). */
export function passTokenFrom(scanned: string): string | null {
    const s = String(scanned || '').trim();
    const m = /(?:VMSPASS:|\/visitor\/pass\/)([A-Za-z0-9_-]{40,60})/.exec(s) || /^([A-Za-z0-9_-]{40,60})$/.exec(s);
    return m ? m[1] : null;
}

export interface InvitationRow {
    id: string;
    organization_id: string;
    property_id: string;
    host_user_id: string | null;
    visitor_ref_id: string | null;
    visitor_name: string;
    mobile_e164: string;
    email: string | null;
    company: string | null;
    purpose: string | null;
    category: string;
    visit_date: string;
    expected_arrival_at: string | null;
    expected_departure_at: string | null;
    guest_count: number;
    state: string;
    approval_status: string;
    token_expires_at: string;
    pass_issued_at: string | null;
    registered_at: string | null;
    otp_verified_at: string | null;
    id_verification_id: string | null;
    visit_id: string | null;
    send_count: number;
    created_at: string;
}

/** Is the visit day/time window open for arrival right now? */
export function arrivalWindow(inv: Pick<InvitationRow, 'visit_date' | 'expected_arrival_at'>, s: PropertyVmsSettings, now = new Date()) {
    const dayStart = new Date(`${inv.visit_date}T00:00:00+05:30`);
    const dayEnd = new Date(dayStart.getTime() + 24 * 3600_000);
    let from = dayStart;
    let to = dayEnd;
    if (inv.expected_arrival_at) {
        const at = new Date(inv.expected_arrival_at);
        from = new Date(Math.max(dayStart.getTime(), at.getTime() - s.timing.early_minutes * 60_000));
        to = new Date(Math.min(dayEnd.getTime(), at.getTime() + s.timing.late_minutes * 60_000));
    }
    if (now < from) return { ok: false as const, reason: 'early', from, to };
    if (now > to) return { ok: false as const, reason: 'late', from, to };
    return { ok: true as const, from, to };
}

export function messageFor(inv: InvitationRow, propertyName: string, hostName: string): InviteMessage {
    return {
        invitationId: inv.id,
        organizationId: inv.organization_id,
        propertyId: inv.property_id,
        propertyName,
        visitorName: inv.visitor_name,
        mobile: inv.mobile_e164,
        email: inv.email,
        hostName,
        visitDate: inv.visit_date,
        expectedArrivalAt: inv.expected_arrival_at,
    };
}

export async function hostName(userId: string | null): Promise<string> {
    if (!userId) return 'Your host';
    const { data } = await supabaseAdmin.from('users').select('full_name').eq('id', userId).maybeSingle();
    return (data?.full_name as string | undefined) || 'Your host';
}

/**
 * Issue (or re-issue) the QR pass: new random token, hash stored, state READY_FOR_ARRIVAL.
 * Conditional on the current state so two parallel calls cannot both issue a pass.
 */
export async function issuePass(inv: InvitationRow, fromStates: string[], propertyName: string) {
    const token = newToken();
    const { data, error } = await supabaseAdmin.from('vms_invitations')
        .update({ pass_token_hash: passHash(token), pass_issued_at: new Date().toISOString(), state: 'READY_FOR_ARRIVAL', updated_at: new Date().toISOString() })
        .eq('id', inv.id)
        .in('state', fromStates)
        .select('id')
        .maybeSingle();
    if (error || !data) return null;
    const msg = messageFor(inv, propertyName, await hostName(inv.host_user_id));
    await sendPass({ ...msg, passUrl: passUrl(token) }).catch(() => undefined);
    return token;
}

export async function getInvitation(propertyId: string, id: string) {
    const { data } = await supabaseAdmin.from('vms_invitations').select('*').eq('id', id).eq('property_id', propertyId).maybeSingle();
    return data as InvitationRow | null;
}
