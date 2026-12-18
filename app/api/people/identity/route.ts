import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCaller, isCallerError, forbidden, EXTERNAL_ROLES } from '@/backend/lib/auth/callerAccess';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Staff, not clients, tenants or vendors (any *vendor or *tenant role, e.g. pantry_vendor, counts as outside). */
const internal = (role: string | null | undefined) => {
    const r = String(role || '').toLowerCase().trim();
    return !!r && !EXTERNAL_ROLES.includes(r) && !/tenant|vendor/.test(r);
};

/** Organisations a person is an internal member of, at organisation level or through a property. */
async function internalOrgs(orgRows: { organization_id: string | null; role: string | null }[], propRows: { property_id: string | null; organization_id: string | null; role: string | null }[]) {
    const orgs = new Set(orgRows.filter(m => m.organization_id && internal(m.role)).map(m => m.organization_id as string));
    const props = propRows.filter(m => m.property_id && internal(m.role));
    props.forEach(m => { if (m.organization_id) orgs.add(m.organization_id); });
    // Older property memberships have no organization_id; find it through the property.
    const legacy = props.filter(m => !m.organization_id).map(m => m.property_id as string);
    if (legacy.length) {
        const { data } = await supabaseAdmin.from('properties').select('organization_id').in('id', legacy);
        (data || []).forEach(p => { if (p.organization_id) orgs.add(p.organization_id); });
    }
    return orgs;
}

/**
 * Who someone is (contact and HR details), shown when a person's name is clicked in reimbursements, PPM or
 * checklists. Any internal member may look up any internal member of an organisation they share (owner decision
 * 2026-12-18). Clients, tenants and vendors can neither look people up nor be looked up.
 */
export async function GET(request: NextRequest) {
    const caller = await resolveCaller(request);
    if (isCallerError(caller)) return caller;
    const userId = request.nextUrl.searchParams.get('user_id') || '';
    if (!UUID.test(userId)) return NextResponse.json({ error: 'Valid user_id required' }, { status: 400 });

    const [targetOrgRows, targetPropRows] = await Promise.all([
        supabaseAdmin.from('organization_memberships').select('organization_id, role, is_active').eq('user_id', userId),
        supabaseAdmin.from('property_memberships').select('property_id, organization_id, role, is_active').eq('user_id', userId),
    ]);
    if (targetOrgRows.error || targetPropRows.error) return NextResponse.json({ error: 'Could not check access' }, { status: 500 });
    const active = <T extends { is_active?: boolean | null }>(rows: T[] | null) => (rows || []).filter(r => r.is_active !== false);
    const targetOrgs = await internalOrgs(active(targetOrgRows.data), active(targetPropRows.data));

    if (!caller.isMasterAdmin && caller.userId !== userId) {
        const callerOrgs = await internalOrgs(caller.orgMemberships, caller.propertyMemberships);
        if (![...callerOrgs].some(org => targetOrgs.has(org))) return forbidden();
    }

    const [user, profile] = await Promise.all([
        supabaseAdmin.from('users').select('id, full_name, email, phone').eq('id', userId).maybeSingle(),
        supabaseAdmin.from('employee_profiles').select('employee_code, designation, department').eq('user_id', userId).or('is_active.eq.true,is_active.is.null').limit(1).maybeSingle(),
    ]);
    if (user.error) return NextResponse.json({ error: 'Could not load this person' }, { status: 500 });
    if (!user.data) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    // HR details are extra context: without a profile the contact details still show.
    const hr = profile.error ? null : profile.data;
    return NextResponse.json({
        person: {
            id: user.data.id, full_name: user.data.full_name, email: user.data.email, phone: user.data.phone,
            employee_code: hr?.employee_code ?? null, designation: hr?.designation ?? null, department: hr?.department ?? null,
        },
    });
}
