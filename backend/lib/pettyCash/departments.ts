import { supabaseAdmin } from '@/backend/lib/supabase/admin';

export interface DepartmentRoute {
    department_id: string;
    property_id: string | null; // null = all properties
    allocator_id: string;
    approver_id: string;
    allocator?: { id: string; full_name: string; email: string } | null;
    approver?: { id: string; full_name: string; email: string } | null;
}
/** The department table arrives with migration 20261217000003. Until it is applied, petty cash works on property routing alone. */
const tableMissing = (error: { code?: string; message: string }) => error.code === 'PGRST205' || error.code === '42P01' || /petty_cash_department_assignments.*(does not exist|schema cache)/i.test(error.message);

export async function departmentRoutes(organizationId: string) {
    const { data, error } = await supabaseAdmin.from('petty_cash_department_assignments')
        .select('department_id,property_id,allocator_id,approver_id,allocator:users!petty_cash_department_assignments_allocator_id_fkey(id,full_name,email),approver:users!petty_cash_department_assignments_approver_id_fkey(id,full_name,email)')
        .eq('organization_id', organizationId);
    if (error) return tableMissing(error) ? { data: [] as DepartmentRoute[], error: null, ready: false } : { data: null, error, ready: true };
    return { data: (data || []) as unknown as DepartmentRoute[], error: null, ready: true };
}
/** The stages one person covers through department routing. */
export async function departmentStagesFor(organizationId: string, userId: string) {
    const { data, error } = await supabaseAdmin.from('petty_cash_department_assignments').select('allocator_id,approver_id')
        .eq('organization_id', organizationId).or(`allocator_id.eq.${userId},approver_id.eq.${userId}`);
    if (error) return tableMissing(error) ? { data: [], error: null } : { data: null, error };
    return { data: (data || []) as { allocator_id: string; approver_id: string }[], error: null };
}
/** Shown when department routing is used before its SQL has been run on this database. */
export const DEPARTMENT_ROUTING_OFF = 'Department routing is not switched on for this database yet. Run sql/petty_cash_department_routing.sql in the Supabase SQL editor, then press Refresh. Property routing keeps working.';
/** True when the database does not have the department routing functions or table (or has not reloaded them yet). */
export const departmentRoutingMissing = (error: { code?: string; message: string }) => error.code === 'PGRST202' || tableMissing(error) || /pc_(set|remove)_department_routing/.test(error.message);
/** The company department list (shared with HR and Task Manager). */
export const activeDepartments = () => supabaseAdmin.from('departments').select('id,name').eq('is_active', true).order('name');
/** The user's HR profile department fields, read to pre-fill a new petty cash request. */
export const hrDepartmentOf = (userId: string) =>
    supabaseAdmin.from('employee_profiles').select('department,department_id').eq('user_id', userId).or('is_active.eq.true,is_active.is.null').limit(5);
/**
 * The requester's own department as one of the active department names, matched by department_id and then by name.
 * Null when the user has no HR profile or it names no active department; the form then asks them to choose.
 */
export function matchHrDepartment(profiles: { department?: string | null; department_id?: string | null }[] | null, departments: { id: string; name: string }[] | null): string | null {
    const active = departments || [];
    for (const p of profiles || []) {
        const byId = p.department_id ? active.find(d => d.id === p.department_id) : undefined;
        if (byId) return byId.name;
        const text = (p.department || '').trim().toLowerCase();
        const byName = text ? active.find(d => d.name.trim().toLowerCase() === text) : undefined;
        if (byName) return byName.name;
    }
    return null;
}
