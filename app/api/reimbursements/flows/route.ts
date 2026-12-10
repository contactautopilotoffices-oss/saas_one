import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { isPettyCashAccessError, readOrgId, resolvePettyCashAccess } from '@/backend/lib/pettyCash/access';
import { isUuid } from '@/backend/lib/pettyCash/api';
import { eligibleReimbursementPeople } from '@/backend/lib/reimbursements/people';
import { flowSchema, type Flow } from '@/frontend/lib/reimbursements/monthly';

// Reimbursement approval setup: the default flow and per-property overrides.
// Only org super admins, ops super admins and master admins (access.isAdmin) may read or change it.

const table = 'reimbursement_approval_flows';
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

function databaseError(error: { code?: string; message: string }) {
    if (['PGRST200', 'PGRST204', 'PGRST205', '42P01', '42703'].includes(error.code ?? '')) {
        return fail('Apply the reimbursement approval flow migration (20261209000001) before setting up approvals.', 503);
    }
    console.error('Reimbursement approval flows:', error.code, error.message);
    return fail('Could not access reimbursement approval flows.', 500);
}

async function adminAccess(request: NextRequest, body?: Record<string, unknown>) {
    const access = await resolvePettyCashAccess(request, readOrgId(request, body));
    if (isPettyCashAccessError(access)) return access;
    if (!access.isAdmin) return fail('Only org or ops super admins can set up reimbursement approvals.', 403);
    return access;
}

export async function GET(request: NextRequest) {
    const access = await adminAccess(request);
    if (access instanceof NextResponse) return access;
    const org = access.organizationId;
    const [flows, properties, people] = await Promise.all([
        supabaseAdmin.from(table).select('property_id, steps, payer_ids, updated_at').eq('organization_id', org),
        supabaseAdmin.from('properties').select('id, name, code').eq('organization_id', org).eq('is_active', true).is('deleted_at', null).order('name'),
        eligibleReimbursementPeople(org),
    ]);
    if (flows.error) return databaseError(flows.error);
    if (properties.error) return databaseError(properties.error);
    if ('error' in people && people.error) return databaseError(people.error);
    return NextResponse.json({
        flows: (flows.data ?? []) as Flow[],
        properties: properties.data ?? [],
        people: (people.people ?? []).map(person => ({ ...person, roles: person.roles.map(role => role.replace(/_/g, ' ')) })),
    });
}

export async function PUT(request: NextRequest) {
    const body = await request.json().catch(() => null);
    const access = await adminAccess(request, body ?? undefined);
    if (access instanceof NextResponse) return access;
    const parsed = flowSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message || 'Check the approval steps.', 400);
    const org = access.organizationId;
    const { property_id, steps, payer_ids } = parsed.data;

    if (property_id) {
        const { data, error } = await supabaseAdmin.from('properties').select('id').eq('organization_id', org).eq('id', property_id).maybeSingle();
        if (error) return databaseError(error);
        if (!data) return fail('That property is not in this organization.', 400);
    }
    const people = await eligibleReimbursementPeople(org);
    if ('error' in people && people.error) return databaseError(people.error);
    const allowed = new Set((people.people ?? []).map(person => person.id));
    const chosen = [...steps.flatMap(step => step.type === 'people' ? step.user_ids : []), ...payer_ids];
    if (chosen.some(id => !allowed.has(id))) return fail('Someone you chose no longer has active access to this organization. Remove them and save again.', 400);

    const row = {
        organization_id: org,
        property_id,
        steps: steps.map(step => ({ ...step, user_ids: step.type === 'people' ? [...new Set(step.user_ids)] : [] })),
        payer_ids: [...new Set(payer_ids)],
        updated_by: access.user.id,
        updated_at: new Date().toISOString(),
    };
    let existing = supabaseAdmin.from(table).select('id').eq('organization_id', org);
    existing = property_id ? existing.eq('property_id', property_id) : existing.is('property_id', null);
    const found = await existing.maybeSingle();
    if (found.error) return databaseError(found.error);
    const saved = found.data
        ? await supabaseAdmin.from(table).update(row).eq('id', found.data.id).select('property_id, steps, payer_ids, updated_at').single()
        : await supabaseAdmin.from(table).insert(row).select('property_id, steps, payer_ids, updated_at').single();
    if (saved.error?.code === '23505') return fail('Someone else saved this flow at the same time. Reload and try again.', 409);
    if (saved.error) return databaseError(saved.error);
    return NextResponse.json({ flow: saved.data });
}

/** Removes a property's own flow so it follows the default flow again. */
export async function DELETE(request: NextRequest) {
    const access = await adminAccess(request);
    if (access instanceof NextResponse) return access;
    const propertyId = request.nextUrl.searchParams.get('property_id');
    if (!isUuid(propertyId)) return fail('Choose a property.', 400);
    const { error } = await supabaseAdmin.from(table).delete().eq('organization_id', access.organizationId).eq('property_id', propertyId);
    if (error) return databaseError(error);
    return NextResponse.json({ ok: true });
}
