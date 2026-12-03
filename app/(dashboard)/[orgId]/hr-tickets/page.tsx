'use client';

import React, { use, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/frontend/context/AuthContext';
import HRTicketsContent from '@/frontend/components/hr/HRTicketsContent';
import EchoAssistant, { echoLoginId } from '@/frontend/components/recruitment/workspace/EchoAssistant';
import { CANDIDATE_ACCESS_ROLES } from '@/backend/lib/candidates/config';

export default function HRTicketsPage({ params }: { params: Promise<{ orgId: string }> }) {
    const { orgId } = use(params);
    const router = useRouter();
    const searchParams = useSearchParams();
    const { user, session, membership } = useAuth();
    const [echoSlot, setEchoSlot] = useState<HTMLDivElement | null>(null);

    const isOrgSuperAdmin = membership?.org_role === 'org_super_admin' || user?.user_metadata?.role === 'org_super_admin';
    // Owner 2026-11-25: the old Recruitment tab moved to its own workspace; old links and bookmarks land there.
    const toRecruitment = (searchParams.get('subtab') || searchParams.get('tab')) === 'candidates';

    useEffect(() => {
        if (toRecruitment) {
            router.replace('/recruitment');
            return;
        }
        if (isOrgSuperAdmin) {
            const subtab = searchParams.get('subtab') || searchParams.get('tab');
            const action = searchParams.get('action');
            const targetParams = new URLSearchParams();
            targetParams.set('tab', 'grievance');
            if (subtab && subtab !== 'tickets' && subtab !== 'grievance') {
                targetParams.set('subtab', subtab);
            }
            if (action) {
                targetParams.set('action', action);
            }
            router.replace(`/${orgId}/dashboard?${targetParams.toString()}`);
        }
    }, [toRecruitment, isOrgSuperAdmin, orgId, router, searchParams]);

    if (toRecruitment) return null;
    const canUseEcho = membership?.all_org_memberships?.some(({ org_id, role }) =>
        org_id === orgId && (CANDIDATE_ACCESS_ROLES as readonly string[]).includes(role.toLowerCase()));
    const loginId = echoLoginId(session?.access_token);
    return (
        <div className="flex items-start gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-4">
                {user?.id && canUseEcho && !isOrgSuperAdmin && <EchoAssistant key={`${orgId}:${user.id}:${loginId}`} orgId={orgId} userId={user.id} loginId={loginId} showStrip drawerSlot={echoSlot}
                    onNavigate={nav => {
                        const query = new URLSearchParams();
                        if (nav.view === 'interviews') query.set('tab', 'interviews');
                        else if (nav.view !== 'home' && nav.view !== 'scorecards') query.set('view', nav.view);
                        if (nav.positionId) query.set('position', nav.positionId);
                        router.push(`/${orgId}/recruitment${query.size ? `?${query}` : ''}`);
                    }} />}
                <HRTicketsContent orgId={orgId} />
            </div>
            <div ref={setEchoSlot} className="contents" />
        </div>
    );
}
