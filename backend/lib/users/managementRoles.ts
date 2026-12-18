/** Keep action-specific role grants explicit; callers must also verify active scope. */
export const HR_ROLES: readonly string[] = ['hr', 'hr_head', 'hr_manager', 'hr_ops'];

export function canApproveOrganizationAccess(role?: string | null): boolean {
    return isOrganizationUserApprover(role) || (!!role && (HR_ROLES.includes(role) || role === 'hr_admin'));
}

export function isOrganizationUserManager(role?: string | null): boolean {
    return !!role && ['org_super_admin', 'ops_super_admin', 'admin', 'owner'].includes(role);
}

export function isOrganizationUserApprover(role?: string | null): boolean {
    return isOrganizationUserManager(role) || role === 'bd_super_admin';
}

export function canAssignProperties(role?: string | null): boolean {
    return role === 'org_super_admin';
}

/** The role to show for a person. An org row holding 'staff' is the plain workspace membership, so it must not hide
 *  the role they hold at a property (e.g. a property_admin who is also an interviewer in recruitment). */
export function effectiveUserRole(orgRole?: string | null, propertyRole?: string | null): string | null {
    if (orgRole === 'staff' && propertyRole) return propertyRole;
    return orgRole || propertyRole || null;
}

export function isOrganizationWideUserRole(role: string): boolean {
    return ['org_super_admin', 'ops_super_admin', 'procurement', 'accounts', 'hr', 'hr_head', 'super_tenant', 'tech', 'it', 'design', 'legal', 'bd_rep', 'bd_admin'].includes(role);
}
