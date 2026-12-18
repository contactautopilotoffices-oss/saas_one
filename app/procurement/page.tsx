import type { Metadata } from 'next';
import { Suspense } from 'react';
import ProcurementDashboard from '@/frontend/components/dashboard/ProcurementDashboard';
import AppZoom from '@/frontend/components/layout/AppZoom';
import PropertyFinanceSlot from '@/frontend/components/layout/PropertyFinanceSlot';

export const metadata: Metadata = {
    title: 'Procurement Dashboard | Autopilot',
    description: 'Manage material requests across all properties',
};

export default function Page() {
    return (
        <Suspense fallback={<div className="p-8 text-center text-slate-500">Loading Procurement...</div>}>
            <AppZoom />
            {/* Petty Cash, Reimbursements and Hiring requests open in place here (?tab=…), not on /<org>/… routes. */}
            <PropertyFinanceSlot><ProcurementDashboard /></PropertyFinanceSlot>
        </Suspense>
    );
}
