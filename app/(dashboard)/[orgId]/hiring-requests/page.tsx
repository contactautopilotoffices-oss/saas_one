'use client';

import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAuth } from '@/frontend/context/AuthContext';

/** Owner 2026-11-20: "Hiring requests" in the sidebar of the roles and people the Tech team picked. */
export default function Page() {
    const params = useParams();
    const router = useRouter();
    const { membership } = useAuth();
    const orgId = (typeof params.orgId === 'string' ? params.orgId : '') || membership?.org_id || membership?.properties?.[0]?.organization_id || '';
    useEffect(() => { if (orgId) router.replace(`/${orgId}/recruitment?view=requisitions`); }, [orgId, router]);
    return <p className="p-5">Opening hiring requests in Recruitment…</p>;
}
