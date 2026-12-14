'use client';

import type { ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useParams, useSearchParams } from 'next/navigation';
import { useAuth } from '@/frontend/context/AuthContext';
import { pettyCashCaps } from '@/frontend/lib/pettyCash/roles';
import UnifiedDashboard from '@/frontend/components/dashboard/UnifiedDashboard';
import { DashboardContentContext } from './DashboardContentSlot';

const ReimbursementsDashboard = dynamic(() => import('@/frontend/components/reimbursements/ReimbursementsDashboard'), {
    loading: () => <p role="status">Loading reimbursements…</p>,
});

/** Keep the role shell mounted when changing the content in its main area. */
export default function PettyCashShell({ children }: { children?: ReactNode }) {
    const { membership } = useAuth();
    const params = useParams();
    const searchParams = useSearchParams();
    const orgId = typeof params?.orgId === 'string' ? params.orgId
        : membership?.properties?.find(p => p.id === params?.propertyId)?.organization_id || membership?.org_id;
    const reimbursementsTab = children === undefined && searchParams?.get('tab') === 'reimbursements';
    if ((reimbursementsTab || children !== undefined) && !pettyCashCaps(membership, orgId || undefined).canSee) {
        return <div role="alert" className="p-10">This workspace is restricted to internal members of this organization.</div>;
    }
    const content = reimbursementsTab ? <ReimbursementsDashboard organizationId={orgId || undefined} /> : children;
    return <DashboardContentContext.Provider value={content}><UnifiedDashboard /></DashboardContentContext.Provider>;
}
