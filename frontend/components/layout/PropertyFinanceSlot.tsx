'use client';

import { Suspense, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useParams, useSearchParams } from 'next/navigation';
import { useAuth } from '@/frontend/context/AuthContext';
import { pettyCashCaps } from '@/frontend/lib/pettyCash/roles';
import { DashboardContentContext } from './DashboardContentSlot';

const PettyCashDashboard = dynamic(() => import('@/frontend/components/pettyCash/PettyCashDashboard'), {
    loading: () => <p role="status" className="p-4 sm:p-6 lg:p-8">Loading petty cash…</p>,
});
const ReimbursementsDashboard = dynamic(() => import('@/frontend/components/reimbursements/ReimbursementsDashboard'), {
    loading: () => <p role="status" className="p-4 sm:p-6 lg:p-8">Loading reimbursements…</p>,
});
const HiringRequestsPanel = dynamic(() => import('@/frontend/components/recruitment/HiringRequestsPanel'), {
    loading: () => <p role="status" className="p-4 sm:p-6 lg:p-8">Loading hiring requests…</p>,
});

/**
 * Petty Cash, Reimbursements and Hiring requests inside the property consoles (owner 2026-12-17: "when I move from one module to
 * another from the sidebar, like Petty Cash, the whole app reloads; it should be instant").
 *
 * The Staff, Maintenance, Security and Soft Service consoles live under /property/<id>/…, but Petty Cash and
 * Reimbursements were only routes under /<org>/…, so opening them (and coming back) left this route tree and rebuilt
 * the whole console, access check and loaders included. Now `?tab=petty-cash` / `?tab=reimbursements` on a property
 * page fills the same content slot the /<org>/petty-cash route uses (DashboardContentContext): the console stays
 * mounted and only its main area changes, both ways.
 *
 * Master Admin (/master) and Procurement (/procurement) are outside the /<org>/… layout too and use this the same way
 * (owner 2026-12-18); there the organisation is the login's own.
 */
export default function PropertyFinanceSlot({ children }: { children: ReactNode }) {
    const params = useParams();
    const searchParams = useSearchParams();
    const { membership } = useAuth();
    const tab = searchParams?.get('tab');
    if (tab !== 'petty-cash' && tab !== 'reimbursements' && tab !== 'hiring-requests') return <>{children}</>;

    const propertyId = typeof params?.propertyId === 'string' ? params.propertyId : '';
    const orgId = membership?.properties?.find(p => p.id === propertyId)?.organization_id || membership?.org_id || undefined;
    if (tab === 'hiring-requests' && !orgId) return <>{children}</>;
    // Hiring requests make their own access check (HiringRequestsPanel); Petty Cash and Reimbursements use petty cash's.
    const content = tab === 'hiring-requests' && orgId
        ? <HiringRequestsPanel orgId={orgId} />
        : !pettyCashCaps(membership, orgId).canSee
        ? <div role="alert" className="p-10">This workspace is restricted to internal members of this organization.</div>
        : tab === 'reimbursements'
            ? <ReimbursementsDashboard organizationId={orgId} />
            : (
                <div className="p-4 sm:p-6 lg:p-8">
                    <Suspense fallback={<p role="status">Loading petty cash…</p>}><PettyCashDashboard orgId={orgId} /></Suspense>
                </div>
            );
    return <DashboardContentContext.Provider value={content}>{children}</DashboardContentContext.Provider>;
}
