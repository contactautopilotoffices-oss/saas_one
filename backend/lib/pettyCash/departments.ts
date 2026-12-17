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
    if (error) return tableMissing(error) ? { data: [] as DepartmentRoute[], error: null } : { data: null, error };
    return { data: (data || []) as unknown as DepartmentRoute[], error: null };
}
/** The stages one person covers through department routing. */
export async function departmentStagesFor(organizationId: string, userId: string) {
    const { data, error } = await supabaseAdmin.from('petty_cash_department_assignments').select('allocator_id,approver_id')
        .eq('organization_id', organizationId).or(`allocator_id.eq.${userId},approver_id.eq.${userId}`);
    if (error) return tableMissing(error) ? { data: [], error: null } : { data: null, error };
    return { data: (data || []) as { allocator_id: string; approver_id: string }[], error: null };
}
/** The company department list (shared with HR and Task Manager). */
export const activeDepartments = () => supabaseAdmin.from('departments').select('id,name').eq('is_active', true).order('name');
