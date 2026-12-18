// URL values are the authority for Organization dashboard navigation.
export const ORG_DASHBOARD_TABS = [
    'overview', 'tasks', 'properties', 'requests', 'reports', 'visitors', 'settings', 'profile',
    'revenue', 'users', 'diesel_logger', 'diesel', 'electricity_logger', 'electricity',
    'stock_reports', 'checklist', 'super_tenants', 'escalation', 'rooms', 'ppm',
    'vendors', 'procurement', 'roster', 'water_logger', 'water', 'guest_experience',
    'ai_tickets', 'org_progress', 'org_efficiency', 'agent_console', 'document_bank',
    'grievance', 'assets', 'meetings', 'meeting_assistant', 'wiki', 'bounty', 'petty-cash', 'po-approvals', 'recruitment',
] as const;
export type OrgDashboardTab = typeof ORG_DASHBOARD_TABS[number];
export function resolveOrgDashboardTab(value: string | null, isOpsSuperAdmin = false): OrgDashboardTab {
    if (!ORG_DASHBOARD_TABS.includes(value as OrgDashboardTab)) return 'overview';
    if (isOpsSuperAdmin && ['org_progress', 'org_efficiency', 'agent_console', 'wiki'].includes(value!)) return 'overview';
    return value as OrgDashboardTab;
}

/**
 * Console pages outside the /<org>/… layout that show Petty Cash, Reimbursements and Hiring requests in place through
 * PropertyFinanceSlot: the property consoles, Master Admin (/master) and Procurement (/procurement). Leaving them for
 * /<org>/petty-cash rebuilt the whole console (owner 2026-12-18: "check each sidebar link, modules should not reload").
 */
export function isSlotConsolePath(pathname: string | null | undefined): boolean {
    if (!pathname) return false;
    return /^\/property\/[^/]+\/(dashboard|staff|mst|security|soft-service-manager)\/?$/.test(pathname)
        || /^\/(master|procurement)\/?$/.test(pathname);
}

/** A console page that swaps modules in place through ?tab= (the org dashboard, a property console, Master Admin or Procurement). */
export function isInPlaceConsolePath(pathname: string | null | undefined): boolean {
    if (!pathname) return false;
    return (/^\/(?:[^/]+\/)?dashboard$/.test(pathname) && !pathname.startsWith('/property/'))
        || isSlotConsolePath(pathname);
}

/** Called by user actions only. Never restore tabs or copy framework history state. */
export function pushDashboardNavigation(href: string, history = window.history, location = window.location) {
    if (href === `${location.pathname}${location.search}${location.hash}`) return;
    history.pushState(null, '', href);
}

export function pushDashboardTab(tab: string) {
    const { pathname, search, hash } = window.location;
    const params = new URLSearchParams(search);
    params.set('tab', tab);
    pushDashboardNavigation(`${pathname}?${params}${hash}`);
}
