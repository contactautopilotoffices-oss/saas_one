'use client';

import MasterAdminDashboard from '@/frontend/components/dashboard/MasterAdminDashboard';
import { useAuth } from '@/frontend/context/AuthContext';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import Loader from '@/frontend/components/ui/Loader';
import AppZoom from '@/frontend/components/layout/AppZoom';
import PropertyFinanceSlot from '@/frontend/components/layout/PropertyFinanceSlot';
import { useMasterAdminCheck } from '@/frontend/hooks/useMasterAdminCheck';

export default function MasterPage() {
    const { user, isLoading: authLoading } = useAuth();
    const { isMasterAdmin, isLoading: checkingRole } = useMasterAdminCheck();
    const router = useRouter();

    const isLoading = authLoading || checkingRole;

    useEffect(() => {
        if (!isLoading && !user) {
            router.push('/login');
        }

        if (!isLoading && user && !isMasterAdmin) {
            router.push('/login');
        }
    }, [user, isMasterAdmin, isLoading, router]);

    if (isLoading) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-[#fafbfc]">
                <Loader size="lg" />
            </div>
        );
    }

    if (!user || !isMasterAdmin) return null;

    // Petty Cash, Reimbursements and Hiring requests open in place here (?tab=…), not on /<org>/… routes.
    return <><AppZoom /><PropertyFinanceSlot><MasterAdminDashboard /></PropertyFinanceSlot></>;
}
