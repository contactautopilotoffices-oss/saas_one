/**
 * Central visitor identity: one profile per organisation per mobile (vms_visitors).
 * A profile found at one property never grants entry at another; it only saves typing.
 */
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { maskMobile } from './phone';
import type { Row } from './http';

export interface VisitorProfile {
    id: string;
    visitor_code: string;
    full_name: string;
    mobile_e164: string | null;
    mobile_verified_at: string | null;
    email: string | null;
    company: string | null;
    photo_path: string | null;
    face_profile_id: string | null;
    id_verification_status: string;
    identity_status: string;
    last_visit_at: string | null;
    total_visits: number;
}

const PROFILE_COLUMNS = 'id, visitor_code, full_name, mobile_e164, mobile_verified_at, email, company, photo_path, face_profile_id, id_verification_status, identity_status, last_visit_at, total_visits';

export async function findVisitorByMobile(organizationId: string, mobileE164: string): Promise<VisitorProfile | null> {
    const { data } = await supabaseAdmin
        .from('vms_visitors')
        .select(PROFILE_COLUMNS)
        .eq('organization_id', organizationId)
        .eq('mobile_e164', mobileE164)
        .in('identity_status', ['active', 'needs_review'])
        .maybeSingle();
    return (data as VisitorProfile | null) ?? null;
}

export async function getVisitor(organizationId: string, id: string): Promise<VisitorProfile | null> {
    const { data } = await supabaseAdmin
        .from('vms_visitors')
        .select(PROFILE_COLUMNS)
        .eq('organization_id', organizationId)
        .eq('id', id)
        .maybeSingle();
    return (data as VisitorProfile | null) ?? null;
}

/** Find or create the profile (same rule the database trigger uses), then fill in new details. */
export async function upsertVisitor(args: {
    organizationId: string;
    propertyId: string;
    mobileE164: string;
    name: string;
    company?: string | null;
    email?: string | null;
    mobileVerified?: boolean;
    emailVerified?: boolean;
    createdBy?: string | null;
}): Promise<VisitorProfile> {
    const { data: id, error } = await supabaseAdmin.rpc('vms_resolve_visitor', {
        p_org: args.organizationId,
        p_property: args.propertyId,
        p_mobile: args.mobileE164,
        p_name: args.name,
        p_company: args.company ?? null,
        p_created_by: args.createdBy ?? null,
    });
    if (error || !id) throw new Error(`Could not create the visitor profile${error ? `: ${error.message}` : ''}`);

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (args.company) patch.company = args.company;
    if (args.email) patch.email = args.email;
    if (args.mobileVerified) patch.mobile_verified_at = new Date().toISOString();
    if (args.emailVerified) patch.email_verified_at = new Date().toISOString();
    const { data } = await supabaseAdmin
        .from('vms_visitors')
        .update(patch)
        .eq('id', id as string)
        .select(PROFILE_COLUMNS)
        .single();
    return data as VisitorProfile;
}

export interface VisitSummary {
    id: string;
    visitor_id: string;
    property_id: string;
    property_name: string | null;
    checkin_time: string | null;
    checkout_time: string | null;
    visit_state: string | null;
    whom_to_meet: string | null;
    category: string | null;
}

/**
 * Visit history for a profile. With crossProperty=false (property setting) only this
 * property's visits are returned; other properties are counted, never shown.
 */
export async function visitHistory(visitorRefId: string, propertyId: string, crossProperty: boolean, limit = 20) {
    let q = supabaseAdmin
        .from('visitor_logs')
        .select('id, visitor_id, property_id, checkin_time, checkout_time, visit_state, whom_to_meet, category, properties(name)')
        .eq('visitor_ref_id', visitorRefId)
        .order('checkin_time', { ascending: false })
        .limit(limit);
    if (!crossProperty) q = q.eq('property_id', propertyId);
    const { data } = await q;
    const visits: VisitSummary[] = (data || []).map((v: Row) => ({
        id: v.id, visitor_id: v.visitor_id, property_id: v.property_id,
        property_name: v.properties?.name ?? null,
        checkin_time: v.checkin_time, checkout_time: v.checkout_time, visit_state: v.visit_state,
        whom_to_meet: v.whom_to_meet, category: v.category,
    }));
    return visits;
}

/** What reception may see about a profile: no email, masked phone. */
export function receptionView(p: VisitorProfile) {
    return {
        id: p.id,
        visitor_code: p.visitor_code,
        full_name: p.full_name,
        mobile_masked: maskMobile(p.mobile_e164),
        mobile_verified: !!p.mobile_verified_at,
        has_email: !!p.email,
        company: p.company,
        has_face: !!p.face_profile_id,
        id_verification_status: p.id_verification_status,
        needs_review: p.identity_status === 'needs_review',
        last_visit_at: p.last_visit_at,
        total_visits: p.total_visits,
    };
}
