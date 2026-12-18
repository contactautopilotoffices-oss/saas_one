import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolvePettyCashAccess, isPettyCashAccessError, readOrgId } from '@/backend/lib/pettyCash/access';
import { pcError } from '@/backend/lib/pettyCash/api';
import { activeDepartments, departmentRoutes, hrDepartmentOf, matchHrDepartment } from '@/backend/lib/pettyCash/departments';
export async function GET(request: NextRequest) {
    const access = await resolvePettyCashAccess(request, readOrgId(request));
    if (isPettyCashAccessError(access)) return access;
    // select('*') so petty_cash_allow_bill_pending is read when present without failing before its migration runs.
    let query = supabaseAdmin.from('properties').select('*').eq('organization_id', access.organizationId).is('deleted_at', null).eq('is_active', true);
    if (access.propertyIds.length) query = query.in('id', access.propertyIds);
    else query = query.in('id', []);
    const [properties, wallet, routes, configurationProperties, counts, departments, departmentRouting, hrProfile] = await Promise.all([
        query.order('name'),
        access.isMasterAdmin && !access.roles.length ? Promise.resolve({ data: { balance: 0, received: 0, spent: 0, returned: 0, can_request: true, blocker: null }, error: null }) : supabaseAdmin.rpc('pc_wallet', { actor: access.user.id, org: access.organizationId }),
        supabaseAdmin.from('petty_cash_property_assignments').select('property_id,user_id,kind,user:users!user_id(id,full_name,email)').eq('organization_id', access.organizationId).eq('is_active', true).eq('is_primary', true).in('property_id', access.propertyIds),
        access.canManageRouting ? supabaseAdmin.from('properties').select('*').eq('organization_id', access.organizationId).is('deleted_at', null).eq('is_active', true).order('name') : Promise.resolve({ data: [], error: null }),
        Promise.resolve(supabaseAdmin.rpc('pc_pending_counts', { actor: access.user.id, org: access.organizationId })).catch(()=>({data:null,error:{message:'Counts unavailable'}})),
        activeDepartments(),
        departmentRoutes(access.organizationId),
        // Only pre-fills the request form, so a failed read leaves the field empty instead of failing the screen.
        Promise.resolve(hrDepartmentOf(access.user.id)).catch(() => ({ data: null, error: null })),
    ]);
    const error = properties.error || wallet.error || routes.error || configurationProperties.error || departmentRouting.error;
    if (error) return pcError(error);
    const ids = new Set((properties.data || []).map(p => p.id));
    return NextResponse.json({ organization_id: access.organizationId, user_id: access.user.id, properties: properties.data, configuration_properties: configurationProperties.data, wallet: wallet.data, counts: counts.error ? null : counts.data, counts_error: counts.error ? 'Pending counts are unavailable. Try Refresh.' : null, routes: (routes.data || []).filter(r => ids.has(r.property_id)), departments: departments.data || [], requester_department: matchHrDepartment(hrProfile.data, departments.data), department_routing_ready: departmentRouting.ready, department_routes: (departmentRouting.data || []).filter(r => !r.property_id || ids.has(r.property_id)), caps: { isAdmin: access.isAdmin, canManageRouting: access.canManageRouting, canAllocate: access.canAllocate, canApprove: access.canApprove, canDisburse: access.canDisburse, allocatesAndApproves: access.allocatesAndApproves } });
}
