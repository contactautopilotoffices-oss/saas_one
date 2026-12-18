import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolvePettyCashAccess, isPettyCashAccessError, readOrgId } from '@/backend/lib/pettyCash/access';
import { pcError, isUuid } from '@/backend/lib/pettyCash/api';
import { departmentRoutes, departmentRoutingMissing, DEPARTMENT_ROUTING_OFF } from '@/backend/lib/pettyCash/departments';
export async function GET(request: NextRequest) {
    const access = await resolvePettyCashAccess(request, readOrgId(request));
    if (isPettyCashAccessError(access)) return access;
    if (!access.canManageRouting) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const [{ data, error }, departments] = await Promise.all([supabaseAdmin.from('petty_cash_property_assignments').select('*,user:users!user_id(id,full_name,email),property:properties(name,petty_cash_proof_threshold)').eq('organization_id', access.organizationId).eq('is_active', true).order('updated_at'), departmentRoutes(access.organizationId)]);
    if (error || departments.error) return pcError((error || departments.error)!);
    return NextResponse.json({ assignments: data, department_assignments: departments.data, department_routing_ready: departments.ready });
}
export async function PUT(request: NextRequest) {
    const body = await request.json().catch(() => null);
    const access = await resolvePettyCashAccess(request, readOrgId(request, body));
    if (isPettyCashAccessError(access)) return access;
    if (body?.department_id) {
        // Department routing: one property, or every property when property_id is empty.
        const propertyId = body.property_id || null;
        if (!access.canManageRouting || ![body.department_id, body.allocator_id, body.approver_id].every(isUuid) || (propertyId && !isUuid(propertyId))) return NextResponse.json({ error: 'Forbidden or invalid routing' }, { status: 403 });
        const { data, error } = await supabaseAdmin.rpc('pc_set_department_routing', { actor: access.user.id, org: access.organizationId, dept: body.department_id, prop: propertyId, allocator: body.allocator_id, approver: body.approver_id });
        if (error && departmentRoutingMissing(error)) return NextResponse.json({ error: DEPARTMENT_ROUTING_OFF }, { status: 503 });
        return error ? pcError(error) : NextResponse.json({ routing: data });
    }
    if (!access.canManageRouting || !body || ![body.property_id, body.allocator_id, body.approver_id].every(isUuid)) return NextResponse.json({ error: 'Forbidden or invalid routing' }, { status: 403 });
    const { data: property } = await supabaseAdmin.from('properties').select('id').eq('id', body.property_id).eq('organization_id', access.organizationId).maybeSingle();
    if (!property) return NextResponse.json({ error: 'Forbidden property' }, { status: 403 });
    const allocatorBackups = body.allocator_backups ?? [];
    const approverBackups = body.approver_backups ?? [];
    if (![allocatorBackups, approverBackups].every(ids => Array.isArray(ids) && ids.length <= 25 && ids.every(isUuid) && new Set(ids).size === ids.length)) {
        return NextResponse.json({ error: 'Select up to 25 distinct eligible backups per stage' }, { status: 400 });
    }
    const proofThreshold = body.proof_threshold !== undefined && body.proof_threshold !== '' && body.proof_threshold !== null
        ? Math.max(0, Number(body.proof_threshold))
        : null;
    const { data, error } = await supabaseAdmin.rpc('pc_set_routing', {
        actor: access.user.id,
        prop: body.property_id,
        allocator: body.allocator_id,
        approver: body.approver_id,
        allocator_backups: allocatorBackups,
        approver_backups: approverBackups,
        proof_threshold: proofThreshold
    });
    if (error) return pcError(error);
    // "Bill pending" switch: lets staff at this property save an expense now and add the bill later.
    if (typeof body.allow_bill_pending === 'boolean') {
        const { error: switchError } = await supabaseAdmin.from('properties')
            .update({ petty_cash_allow_bill_pending: body.allow_bill_pending })
            .eq('id', body.property_id).eq('organization_id', access.organizationId);
        if (switchError) return NextResponse.json({ error: `Routing saved, but the "add bill later" setting was not: ${switchError.message}` }, { status: /does not exist|schema cache/i.test(switchError.message) ? 503 : 400 });
    }
    return NextResponse.json({ routing: data });
}
/** Removes one department setup; new requests then use the next routing that applies. */
export async function DELETE(request: NextRequest) {
    const body = await request.json().catch(() => null);
    const access = await resolvePettyCashAccess(request, readOrgId(request, body));
    if (isPettyCashAccessError(access)) return access;
    const propertyId = body?.property_id || null;
    if (!access.canManageRouting || !isUuid(body?.department_id) || (propertyId && !isUuid(propertyId))) return NextResponse.json({ error: 'Forbidden or invalid routing' }, { status: 403 });
    const { data, error } = await supabaseAdmin.rpc('pc_remove_department_routing', { actor: access.user.id, org: access.organizationId, dept: body.department_id, prop: propertyId });
    if (error && departmentRoutingMissing(error)) return NextResponse.json({ error: DEPARTMENT_ROUTING_OFF }, { status: 503 });
    return error ? pcError(error) : NextResponse.json({ routing: data });
}
