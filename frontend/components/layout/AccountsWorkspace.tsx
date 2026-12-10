'use client';

import HiringRequestsNavLink from '@/frontend/components/recruitment/HiringRequestsNavLink';
import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import { usePathname, useParams, useSearchParams } from 'next/navigation';
import { Wallet, Receipt, IndianRupee, ArrowLeft, Lock, Target, Siren, Crosshair, ShieldCheck, Briefcase } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import { accountsCaps } from '@/frontend/lib/accounts/roles';
import { canSeeAop } from '@/frontend/lib/aop/access';
import { pettyCashCaps } from '@/frontend/lib/pettyCash/roles';
import { FMS_ROLES } from '@/frontend/lib/auth/silos';
import { pushDashboardTab } from '@/frontend/lib/dashboard/orgTabs';
import AppSidebar, { type ShellNavItem } from '@/frontend/components/layout/shell/AppSidebar';
import AppHeader from '@/frontend/components/layout/shell/AppHeader';
import { useStoredValue } from '@/frontend/components/layout/shell/useStoredValue';
import SignOutModal from '@/frontend/components/ui/SignOutModal';

const ReimbursementsDashboard = dynamic(() => import('@/frontend/components/reimbursements/ReimbursementsDashboard'), {
    loading: () => <p role="status">Loading reimbursements…</p>,
});

/**
 * Accounts (Finance) workspace chrome.
 *
 * The Finance module now has its OWN sidebar instead of being injected into the
 * FMS / CRM chromes — the parent (dashboard) layout skips the shared sidebar for
 * /accounts and /petty-cash so this provides the whole shell. Same "own chrome"
 * pattern the FMS dashboard already uses.
 *
 * Owner 2026-11-30: drawn by the unified app shell (AppSidebar + AppHeader). Who sees which item is unchanged.
 */
export default function AccountsWorkspace({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();
    const params = useParams();
    const searchParams = useSearchParams();
    const orgId = params?.orgId as string;
    const { membership, signOut, user } = useAuth();
    const [mobileOpen, setMobileOpen] = useState(false);
    const [showSignOut, setShowSignOut] = useState(false);
    const [collapsedFlag, writeCollapsed] = useStoredValue('accounts-sidebar-collapsed', '0');
    const collapsed = collapsedFlag === '1';

    const pettyCashWorkspace = pathname?.split('/').includes('petty-cash');
    const caps = accountsCaps(membership, orgId);
    const roles = [membership?.org_role, ...(membership?.properties?.map((p) => p.role) || [])].filter(Boolean) as string[];
    const canSeePettyCash = pettyCashCaps(membership, orgId).canSee;
    const canOpenInPlace = !!pathname && /\/(accounts|aop)(\/|$)/.test(pathname);
    const reimbursementsTab = canOpenInPlace && canSeePettyCash && searchParams?.get('tab') === 'reimbursements';

    // A siloed finance user has no FMS dashboard to go back to — offering the link would
    // bounce them into a screen they cannot access.
    const hasFmsHome = !!membership?.is_master_admin || roles.some((r) => FMS_ROLES.includes(r));

    // The AOP tracker is site-level P&L — narrower than the rest of this workspace.
    const canSeeAopTracker = canSeeAop(membership);

    // Escalation routing is org configuration, not finance data — admins only. It lives in
    // this workspace because the critical-PO path in the Payment Tracker depends on it, and
    // a matrix nobody can find is the reason workflow_spoc_rules stayed empty.
    const canEditEscalation = !!membership?.is_master_admin
        || roles.some((r) => ['org_super_admin', 'org_admin', 'master_admin'].includes(r));

    const links = [
        caps.canSee && { href: `/${orgId}/accounts`, label: 'Payment Tracker', icon: IndianRupee, group: 'fin' as const },
        // The same AOP Bounty Procurement and super admins use. Invoice Control is a Payment Tracker tab.
        caps.canSee && { href: `/${orgId}/accounts/bounty`, label: 'AOP Bounty', icon: Crosshair, group: 'fin' as const },
        canSeeAopTracker && { href: `/${orgId}/aop`, label: 'AOP Budget vs Actual', icon: Target, group: 'fin' as const },
        canEditEscalation && { href: `/${orgId}/settings/escalation`, label: 'Escalation SPOCs', icon: Siren, group: 'people' as const },
        { href: `/${orgId}/accounts/grievance`, label: 'My Grievances', icon: ShieldCheck, group: 'people' as const },
    ].filter(Boolean) as { href: string; label: string; icon: React.ComponentType<{ className?: string }>; group: ShellNavItem['group'] }[];

    // Payment Tracker owns /accounts and the PO pages under it, not its sibling pages.
    const isActive = (href: string) => href.endsWith('/accounts')
        ? (pathname === href || !!pathname?.startsWith(`${href}/po`)) && !pathname?.startsWith(`${href}/bounty`) && !pathname?.startsWith(`${href}/grievance`)
        : !!pathname?.startsWith(href);

    const items: ShellNavItem[] = [
        ...(hasFmsHome ? [{ id: 'back-to-dashboard', label: 'Back to Dashboard', group: 'home' as const, icon: ArrowLeft, href: `/${orgId}/dashboard` }] : []),
        ...links.map((l) => ({ id: l.href, label: l.label, group: l.group, icon: l.icon, href: l.href, active: !reimbursementsTab && isActive(l.href) })),
        ...(canSeePettyCash ? [
            { id: 'petty-cash', label: 'Petty Cash', group: 'fin' as const, icon: Wallet, href: `/${orgId}/petty-cash`, active: !!pettyCashWorkspace },
            { id: 'reimbursements', label: 'Reimbursements', group: 'fin' as const, icon: Receipt,
                ...(canOpenInPlace ? { onSelect: () => pushDashboardTab('reimbursements') } : { href: `/${orgId}/reimbursements` }),
                active: reimbursementsTab || (!!pathname && /\/reimbursements(\/|$)/.test(pathname)) },
        ] : []),
        // Owner 2026-11-21: shown only to the people HR Configs picks
        { id: 'hiring-requests', label: 'Hiring requests', group: 'people', icon: Briefcase, render: ({ rail, onNavigate }) => <HiringRequestsNavLink shell rail={rail} onNavigate={onNavigate} /> },
    ];

    const title = items.find((i) => i.active)?.label || 'Finance workspace';
    const fullName = (user?.user_metadata?.full_name as string | undefined) || user?.email || 'Finance';
    const photo = (user?.user_metadata?.user_photo_url || user?.user_metadata?.avatar_url) as string | undefined;

    // Nothing in the workspace is for a user with neither capability. Render a bare denial
    // instead of the chrome so the nav itself is not exposed. (The API layer enforces this
    // independently — see backend/lib/accounts/access.ts — this is the UI half.)
    if (!caps.canSee && !canSeePettyCash && !canSeeAopTracker && !canEditEscalation) {
        return (
            <div className="min-h-screen bg-background flex flex-col items-center justify-center p-10 text-center">
                <div className="w-14 h-14 rounded-2xl bg-red-50 text-red-500 flex items-center justify-center mb-4">
                    <Lock className="w-7 h-7" />
                </div>
                <h2 className="text-lg font-bold text-text-primary">Finance workspace is restricted</h2>
                <p className="text-sm text-text-secondary mt-1 max-w-sm">
                    Your role doesn’t have access to the Payment Tracker or Petty Cash. Contact your administrator if you believe this is wrong.
                </p>
            </div>
        );
    }

    return (
        <div className="flex min-h-screen bg-background">
            {/* Sidebar: the unified app shell (owner 2026-11-30) */}
            <AppSidebar
                caption="Finance workspace"
                ariaLabel="Accounts navigation"
                items={items}
                user={{ name: fullName, detail: 'Accounts', photoUrl: photo }}
                onSignOut={() => setShowSignOut(true)}
                collapsed={collapsed}
                onToggleCollapsed={() => writeCollapsed(collapsed ? '0' : '1')}
                mobileOpen={mobileOpen}
                onMobileClose={() => setMobileOpen(false)}
            />

            <SignOutModal isOpen={showSignOut} onClose={() => setShowSignOut(false)} onConfirm={() => signOut?.()} />

            {/* Main content. overflow-x-clip (not hidden) so the sticky header still sticks to the page scroll. */}
            <main className={`flex-1 min-w-0 overflow-x-clip transition-[margin] duration-300 ${collapsed ? 'lg:ml-20' : 'lg:ml-72'}`}>
                {/* Header: the unified app shell's top bar (owner 2026-11-30) */}
                <AppHeader
                    title={title}
                    onOpenMenu={() => setMobileOpen(true)}
                    user={{ name: fullName, photoUrl: photo }}
                    onSignOut={() => setShowSignOut(true)}
                />
                <div className="responsive-container py-4 lg:py-6">
                    {reimbursementsTab ? <ReimbursementsDashboard organizationId={orgId} /> : children}
                </div>
            </main>
        </div>
    );
}
