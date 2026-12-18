import { createClient } from '@/frontend/utils/supabase/client';
import { useEffect, useState } from 'react';

export interface AppSession {
    user_id: string;
    role: 'master_admin' | 'org_super_admin' | 'ops_super_admin' | 'org_admin' | 'tech' | 'it' | 'design' | 'legal' | 'property_admin' | 'staff' | 'soft_service_manager' | 'soft_service_staff' | 'tenant' | 'super_tenant' | 'maintenance_vendor' | 'bd_admin' | 'bd_super_admin' | 'bd_rep';
    org_id: string;
    property_ids: string[];
    available_modules: string[];
}

export function useAppSession() {
    const [session, setSession] = useState<AppSession | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    // Stable reference — createClient() must not be called on every render
    const supabase = useState(() => createClient())[0];

    useEffect(() => {
        async function getSessionData() {
            // ✅ CRITICAL optimization: getSession() reads from cookie (~0ms)
            // whereas getUser() makes a network request to Supabase Auth (~200ms)
            const { data: { session: currentSession } } = await supabase.auth.getSession();
            const user = currentSession?.user;

            if (!user) {
                setSession(null);
                setIsLoading(false);
                return;
            }

            // In real implementation, fetch from organization_memberships / property_memberships
            // For this implementation, we simulate based on email/metadata
            let role = user.user_metadata?.role || 'tenant';
            const org_id = user.user_metadata?.org_id || 'default-org';

            // FORCE Master Admin role for these specific emails
            if (user.email === 'ranganathanlohitaksha@gmail.com') {
                role = 'master_admin';
            }

            // ✅ Parallelize ALL database queries to prevent waterfall hangs
            const [{ data: orgMems }, { data: propMems }] = await Promise.all([
                supabase
                    .from('organization_memberships')
                    .select('role, organization_id')
                    .eq('user_id', user.id)
                    .or('is_active.is.null,is_active.eq.true'),
                supabase
                    .from('property_memberships')
                    .select('property_id, role')
                    .eq('user_id', user.id)
                    .eq('is_active', true),
            ]);

            // Sort org memberships by priority (org_super_admin > ops_super_admin > org_admin ...)
            const ORG_ROLE_PRIORITY: Record<string, number> = {
                'org_super_admin': 1,
                'ops_super_admin': 2,
                'org_admin': 3,
                'tech': 3,
                'it': 3,
                'design': 3,
                'legal': 3,
                'super_tenant': 4,
                'owner': 5,
                'admin': 6,
                'bd_super_admin': 7,
                'bd_admin': 8,
                'procurement': 9,
            };

            const sortedOrgMems = [...(orgMems || [])].sort((a, b) => {
                const aP = ORG_ROLE_PRIORITY[(a.role || '').toLowerCase()] ?? 99;
                const bP = ORG_ROLE_PRIORITY[(b.role || '').toLowerCase()] ?? 99;
                return aP - bP;
            });
            const orgMem = sortedOrgMems[0] || null;

            // Prioritize roles: Org Member > Property Member > Metadata > Default (tenant)
            const propRole = propMems?.find(p => p.role && p.role !== 'tenant')?.role || propMems?.[0]?.role;
            const membershipRole = orgMem?.role || propRole;

            // Resolve org_id from active org membership, or from property's org
            const resolvedOrgId = orgMem?.organization_id || org_id;
            const resolvedRole = (membershipRole || role) as string;

            // For super_tenant: fetch assigned properties from super_tenant_properties table
            let superTenantPropertyIds: string[] = [];
            if (resolvedRole === 'super_tenant') {
                const { data: stProps } = await supabase
                    .from('super_tenant_properties')
                    .select('property_id')
                    .eq('user_id', user.id);
                superTenantPropertyIds = stProps?.map(r => r.property_id) || [];
            }

            const finalPropertyIds = resolvedRole === 'super_tenant'
                ? superTenantPropertyIds
                : (propMems?.map(pm => pm.property_id) || []);

            setSession({
                user_id: user.id,
                role: resolvedRole as any,
                org_id: resolvedOrgId,
                property_ids: finalPropertyIds,
                available_modules: ['ticketing', 'viewer', 'analytics', 'stock', 'checklist', 'crm']
            });
            setIsLoading(false);
        }

        getSessionData();
    }, [supabase]);

    return { session, isLoading };
}
