'use client';
import Link from 'next/link';
import { useParams, usePathname, useSearchParams } from 'next/navigation';
import { Wallet, Receipt } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import { pettyCashCaps } from '@/frontend/lib/pettyCash/roles';
import { pushDashboardNavigation, pushDashboardTab } from '@/frontend/lib/dashboard/orgTabs';
import { SHELL_ICON_CLASS, shellCountClass, shellItemClass, shellLabelClass } from '@/frontend/components/layout/shell/shellLook';

// shell / rail: drawn as a row of the unified app shell (AppSidebar), owner 2026-11-30.
// count: petty cash items waiting on this person (the shell's "needs you" number, owner 2026-12-17).
export default function PettyCashNavLink({ onNavigate, compact=false, fromCrm=false, shell=false, rail=false, count=0 }: { onNavigate?: () => void; compact?: boolean; fromCrm?: boolean; shell?: boolean; rail?: boolean; count?: number } = {}) {
    const pathname = usePathname();
    const params = useParams();
    const searchParams = useSearchParams();
    const { membership } = useAuth();
    const org = typeof params?.orgId === 'string' ? params.orgId
        : membership?.properties?.find(p => p.id === params?.propertyId)?.organization_id || membership?.org_id;
    if (!org || !pettyCashCaps(membership, org).canSee) return null;

    const isDashboard = !!pathname && (pathname.includes('/dashboard') || pathname === '/dashboard');
    // Property consoles (/property/<id>/staff, /mst, …) show Petty Cash and Reimbursements in place (PropertyFinanceSlot),
    // so the link only changes ?tab= instead of leaving for /<org>/petty-cash and rebuilding the whole console.
    const inPropertyConsole = !!pathname && /^\/property\/[^/]+\/(dashboard|staff|mst|security|soft-service-manager)\/?$/.test(pathname);
    const isTabActive = (isDashboard || inPropertyConsole) && searchParams?.get('tab') === 'petty-cash';
    const isPathActive = !!pathname && /\/petty-cash(\/|$)/.test(pathname);
    const active = isPathActive || isTabActive;

    const inCrm = fromCrm || searchParams?.get('from') === 'crm' || (!!pathname && pathname.includes('/crm'));
    const href = typeof params?.orgId === 'string'
        ? (inCrm ? `/${org}/petty-cash?from=crm` : `/${org}/petty-cash`)
        : (inCrm ? `/petty-cash?from=crm` : `/petty-cash`);

    const handleClick = (e: React.MouseEvent) => {
        onNavigate?.();
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (inPropertyConsole) {
            e.preventDefault();
            pushDashboardTab('petty-cash');
            return;
        }
        if (isDashboard && typeof window !== 'undefined') {
            e.preventDefault();
            const search = new URLSearchParams(window.location.search);
            search.set('tab', 'petty-cash');
            const target = `${pathname}?${search.toString()}`;
            pushDashboardNavigation(target);
            window.dispatchEvent(new Event('popstate'));
        }
    };

    const reimbHref = `/${org}/reimbursements${inCrm ? '?from=crm' : ''}`;
    // Only /dashboard and /<org>/dashboard swap the screen in place (app/(dashboard)/layout.tsx wraps them in PettyCashShell).
    // Consoles under /property/<id>/… have no such layout, so there the link opens /<org>/reimbursements instead.
    const reimbursementsTab = !!pathname && !inCrm && (inPropertyConsole || (/^\/(?:[^/]+\/)?dashboard$/.test(pathname) && !pathname.startsWith('/property/')));
    const reimbActive = !!pathname && (/\/reimbursements(\/|$)/.test(pathname) ||
        (reimbursementsTab && searchParams?.get('tab') === 'reimbursements'));

    return (
        <>
            <Link
                onClick={handleClick}
                aria-current={active ? 'page' : undefined}
                title="Petty Cash"
                href={href}
                className={shell ? shellItemClass(active, rail) : `flex items-center ${compact ? 'gap-2.5 px-2.5 rounded-lg' : 'gap-3 px-4 rounded-xl'} py-2.5 font-bold text-sm ${active ? 'bg-primary text-text-inverse shadow-sm' : 'text-text-secondary hover:bg-muted hover:text-text-primary'}`}
            >
                <Wallet className={shell ? SHELL_ICON_CLASS : 'w-4 h-4 shrink-0'} />
                <span className={shell ? shellLabelClass(rail) : undefined}>Petty Cash</span>
                {count > 0 && <span className={`${shellCountClass(active)} ${rail ? 'lg:hidden' : ''}`}>{count}</span>}
            </Link>
            <Link
                onClick={event => {
                    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    onNavigate?.();
                    if (reimbursementsTab) {
                        event.preventDefault();
                        pushDashboardTab('reimbursements');
                    }
                }}
                scroll={false}
                aria-current={reimbActive ? 'page' : undefined}
                title="Reimbursements"
                href={reimbHref}
                className={shell ? shellItemClass(reimbActive, rail) : `flex items-center ${compact ? 'gap-2.5 px-2.5 rounded-lg' : 'gap-3 px-4 rounded-xl'} py-2.5 font-bold text-sm ${reimbActive ? 'bg-primary text-text-inverse shadow-sm' : 'text-text-secondary hover:bg-muted hover:text-text-primary'}`}
            >
                <Receipt className={shell ? SHELL_ICON_CLASS : 'w-4 h-4 shrink-0'} />
                <span className={shell ? shellLabelClass(rail) : undefined}>Reimbursements</span>
            </Link>
        </>
    );
}

