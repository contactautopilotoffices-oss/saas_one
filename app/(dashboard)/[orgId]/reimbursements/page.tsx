import { Suspense } from 'react';
import type { Metadata } from 'next';
import ReimbursementsDashboard from '@/frontend/components/reimbursements/ReimbursementsDashboard';

export const metadata: Metadata = {
    title: 'Reimbursements | Autopilot',
    description: 'Submit and review employee expense reimbursement claims.',
};

export default function ReimbursementsPage() {
    return (
        <div className="p-4 sm:p-6 lg:p-8">
            <Suspense fallback={<p role="status">Loading reimbursements…</p>}>
                <ReimbursementsDashboard />
            </Suspense>
        </div>
    );
}
