import { Suspense } from 'react';
import type { Metadata } from 'next';
import ReimbursementsDashboard from '@/frontend/components/reimbursements/ReimbursementsDashboard';

export const metadata: Metadata = {
    title: 'Reimbursements | Autopilot',
    description: 'Submit and review employee expense reimbursement claims.',
};

export default function ReimbursementsPage() {
    return (
        <Suspense fallback={<p role="status" className="p-4 sm:px-6 lg:px-8">Loading reimbursements…</p>}>
            <ReimbursementsDashboard />
        </Suspense>
    );
}
