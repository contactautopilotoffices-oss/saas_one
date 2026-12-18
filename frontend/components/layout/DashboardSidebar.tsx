'use client';

import React from 'react';
import { usePathname, useParams, useSearchParams } from 'next/navigation';
import {
    LayoutDashboard, Users, Ticket, Package, Settings, Menu, GitMerge, Calendar, ShoppingCart, UsersRound, BarChart3,
    FileUp, Bot, CalendarDays, Droplets, Coffee, Sparkles, ClipboardList, ListTodo, Target, TrendingUp,
    BellRing, HelpCircle, Megaphone, Radio, BookOpen, Smartphone, MessageSquarePlus,
    ShieldCheck, Zap, Gauge, UserCheck, Plus, UserCircle, FileText, DoorOpen, Mic, ClipboardCheck, UserSearch, Wallet,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { CapabilityDomain } from '@/frontend/types/rbac';
import PettyCashNavLink from '@/frontend/components/pettyCash/PettyCashNavLink';
import CapabilityWrapper from '../auth/CapabilityWrapper';
import { useAuth } from '@/frontend/context/AuthContext';
import FeedbackModal from '../ui/FeedbackModal';
import { isBdSuperAdmin as checkBdSuperAdmin } from '@/frontend/constants/bdSuperAdmins';
import SignOutModal from '../ui/SignOutModal';
import NotificationBell from '@/frontend/components/dashboard/NotificationBell';
import { isCreditFreeBookingRole } from '@/frontend/lib/meetingRooms/creditFreeRoles';
import ResumeReminderBadge from '@/frontend/components/candidates/ResumeReminderBadge';
import HiringRequestsNavLink from '@/frontend/components/recruitment/HiringRequestsNavLink';
import AppSidebar, { type ShellAction, type ShellNavItem } from './shell/AppSidebar';
import type { ShellGroupId } from './shell/shellLook';

/**
 * Owner 2026-11-09: for these logins a collapsed sidebar is an icon rail (the Tech console's pattern), not hidden.
 * Owner 2026-11-30: every login of the shared sidebar now collapses to the rail (unified app shell); the list is kept
 * because other screens (Recruitment) still read it.
 */
export const HR_SIDEBAR_ROLES = ['hr', 'hr_head', 'hr_manager', 'hr_ops'];
export const EXIT_MANAGEMENT_SIDEBAR_ROLES = ['org_super_admin', 'director', 'super_admin', 'hr_admin', 'org_admin', 'ops_super_admin', 'admin', 'owner', 'property_admin', 'manager_executive'];

interface DashboardSidebarProps {
    isOpen?: boolean;
    onClose?: () => void;
    /** Expands the sidebar again from its icon rail. */
    onOpen?: () => void;
    isMobileOpen?: boolean;
    onMobileClose?: () => void;
}

/**
 * The shared sidebar of the (dashboard) layout: HR, BD / CRM, and every role without its own console.
 * Owner 2026-11-30: drawn by the unified AppSidebar. What each role sees is unchanged; the look, the module groups,
 * and the pinned Settings / Profile / Feedback rows are the same as every other console's.
 */
export default function DashboardSidebar({
    isOpen = true,
    onClose,
    onOpen,
    isMobileOpen,
    onMobileClose
}: DashboardSidebarProps) {
    const pathname = usePathname();
    const params = useParams();
    const searchParams = useSearchParams();
    const { signOut, user, membership } = useAuth();
    const orgId = (params.orgId as string) || membership?.org_id || '';
    const currentTab = searchParams?.get('tab');
    const [showSignOutModal, setShowSignOutModal] = React.useState(false);
    const [showFeedbackModal, setShowFeedbackModal] = React.useState(false);

    const rawRole = (user?.user_metadata?.role || membership?.org_role || membership?.properties?.[0]?.role || 'employee').toLowerCase();
    const userRole = rawRole;
    // Gate the BD Super Admin nav off the SAME source as page.tsx / layout.tsx /
    // CrmOnboardingGate (email allowlist + membership.org_role) so all four
    // call sites agree. user_metadata.role is not reliably populated.
    const isBdSuperAdmin = checkBdSuperAdmin(user?.email, membership?.org_role);
    const isCrmRoute = (pathname?.split('/').includes('crm') ?? false) || (searchParams?.get('from') === 'crm');
    // Pure BD roles (bd_rep, bd_admin) belong to the CRM workspace permanently.
    // They must never lose their CRM navigation, quick actions, or branding on shared
    // personal pages like /hr-tickets or /settings.
    // BD Super Admins (CEO/Directors with dual FMS+CRM access) switch chrome based on isCrmRoute.
    const isPureBdRole = userRole === 'bd_rep' || userRole === 'bd_admin' || userRole === 'bd';
    const isBDRole = isPureBdRole || (isBdSuperAdmin && isCrmRoute);
    const showBdChrome = isBdSuperAdmin && isCrmRoute;
    // An org super admin landing on a non-CRM page was being labelled "Staff Dashboard"
    // because the label had only three branches and staff was the fallback. Their console
    // has a name; use it.
    const isOrgSuperAdmin = ['org_super_admin', 'director', 'super_admin'].includes(userRole) || ['org_super_admin', 'director', 'super_admin'].includes(membership?.org_role || '');
    // External parties (tenants, external vendors) must not see employee HR grievance options.
    const isExternalRole = Boolean(
        rawRole && (
            rawRole.includes('tenant') ||
            rawRole.includes('vendor') ||
            ['tenant', 'super_tenant', 'tenant_admin', 'client', 'resident', 'vendor', 'maintenance_vendor', 'food_vendor', 'pantry_vendor', 'cafeteria_vendor', 'external_vendor'].includes(rawRole)
        )
    );
    const isHrRole = HR_SIDEBAR_ROLES.includes(userRole);

    // Finance (Petty Cash + Payment Tracker) now lives in its own Accounts
    // workspace chrome — it is no longer injected into this shared sidebar.

    type NavItem = { label: string; href: string; icon: LucideIcon; domain: CapabilityDomain; group: ShellGroupId; beta?: boolean; badge?: 'resumes' };
    const NAV_ITEMS = React.useMemo((): NavItem[] => {
        const isAdmin = userRole === 'org_super_admin' || userRole === 'property_admin' || membership?.org_role === 'org_super_admin';

        if (isBDRole) return [];

        if (['hr', 'hr_head', 'hr_manager', 'hr_ops'].includes(userRole)) {
            return [
                { label: 'Requests & Grievances', href: '/hr-tickets?tab=tickets', icon: Ticket, domain: 'tickets' as const, group: 'work' },
                { label: 'Notes Tracker', href: '/hr-tickets?tab=notes', icon: FileText, domain: 'tickets' as const, group: 'work' },
                { label: 'Org Reporting Tree', href: '/hr-tickets?tab=tree', icon: GitMerge, domain: 'tickets' as const, group: 'people' },
                { label: 'Employee Directory', href: '/hr-tickets?tab=directory', icon: Users, domain: 'tickets' as const, group: 'people' },
                { label: 'Identity Reconciliation', href: '/hr-tickets?tab=reconciliation', icon: UserCheck, domain: 'tickets' as const, group: 'people' },
                { label: 'Admin Config', href: '/hr-tickets?tab=config', icon: Settings, domain: 'tickets' as const, group: 'admin' },
                { label: 'Analytics', href: '/hr-tickets?tab=analytics', icon: BarChart3, domain: 'tickets' as const, group: 'insights' },
                { label: 'Task Manager', href: '/hr-tickets?tab=tasks', icon: ClipboardList, domain: 'tickets' as const, group: 'work' },
                // Owner 2026-10-29: the HR team's own Meeting Assistant (separate from Tech's and the Super Admin's)
                { label: 'Meeting Assistant', href: '/hr-tickets?tab=meeting_assistant', icon: Mic, domain: 'tickets' as const, group: 'work' },
                { label: 'Forms', href: '/hr-forms', icon: ClipboardList, domain: 'tickets' as const, group: 'work' },
                { label: 'Assessments', href: '/hr-tickets?tab=assessments', icon: ClipboardCheck, domain: 'tickets' as const, group: 'people' },
                // Owner 2026-11-07: Candidate Search (sourcing sheets, filters, resumes) for every HR login, marked beta
                // The badge (phase 3) reminds this laptop when its resumes have not been uploaded for a week.
                // Owner 2026-11-15: Candidate Search grew into the Recruitment module (search, pipeline, candidates, resumes).
                // Owner 2026-11-16: marked beta while HR starts using it.
                // Owner 2026-11-25: Recruitment opens its own workspace (the base of the HRMS), like Business Development opens the CRM.
                { label: 'Recruitment', href: '/recruitment', icon: UserSearch, domain: 'tickets' as const, group: 'people', badge: 'resumes', beta: true },
            ];
        }

        const dashPath = '/dashboard';
        const items: NavItem[] = [
            { label: 'Overview', href: dashPath, icon: LayoutDashboard, domain: 'dashboards' as const, group: 'home' },
            { label: 'Tickets', href: `${dashPath}?tab=requests`, icon: Ticket, domain: 'tickets' as const, group: 'work' },
            { label: 'Flow Map', href: orgId ? `/${orgId}/flow-map` : '/flow-map', icon: GitMerge, domain: 'tickets' as const, group: 'work' },
            { label: 'Inventory', href: orgId ? `/${orgId}/procurement-management` : '/procurement-management', icon: Package, domain: 'procurement' as const, group: 'ops' },
            { label: 'Procurement', href: orgId ? `/${orgId}/procurement-management` : '/procurement-management', icon: ShoppingCart, domain: 'procurement' as const, group: 'fin' },
            { label: 'Monthly Requisitions', href: orgId ? `/${orgId}/procurement-management?tab=monthly-requisitions` : '/procurement-management?tab=monthly-requisitions', icon: FileUp, domain: 'procurement' as const, group: 'fin' },
            { label: 'HR & Grievances', href: `${dashPath}?tab=grievance`, icon: ShieldCheck, domain: 'tickets' as const, group: 'people' },
            { label: 'Staff', href: orgId ? `/${orgId}/users` : '/users', icon: Users, domain: 'users' as const, group: 'people' },
        ];

        if (isAdmin || userRole === 'org_super_admin') {
            items.push({ label: 'AI Automation', href: `${dashPath}?tab=ai_tickets`, icon: Bot, domain: 'dashboards' as const, group: 'insights' });
            items.push({ label: 'Roster Management', href: `${dashPath}?tab=roster`, icon: CalendarDays, domain: 'dashboards' as const, group: 'ops' });
            items.push({ label: 'Client Support', href: `${dashPath}?tab=guest_experience`, icon: Smartphone, domain: 'dashboards' as const, group: 'work' });
        }

        items.push({ label: 'Cafeteria', href: `${dashPath}?tab=cafeteria`, icon: Coffee, domain: 'dashboards' as const, group: 'ops' });
        items.push({ label: 'Water Level', href: `${dashPath}?tab=water_logger`, icon: Droplets, domain: 'dashboards' as const, group: 'util' });

        // Petty Cash belongs to the general FMS for every non-tenant role — the API already
        // grants them create access (backend/lib/pettyCash/access.ts) but there was no way
        // in from this sidebar, only from the admin dashboards. Visibility is gated by the
        // `petty_cash` capability, so tenant-like roles never see it.
        // The Payment Tracker deliberately stays out: it is finance-only (item 7).
        // Petty Cash is rendered once in the shared personal section for every internal role.

        if (userRole === 'org_super_admin' || isOrgSuperAdmin) {
            items.push({ label: 'Water Analytics', href: `/${orgId}/dashboard?tab=water`, icon: Droplets, domain: 'dashboards' as const, group: 'util' });
            // Both render as tabs of the super-admin console. Linking the standalone
            // /org-progress and /org-efficiency pages instead dropped the user into the
            // (dashboard) route group and its staff sidebar.
            items.push({ label: 'Org Progress Meter', href: `/${orgId}/dashboard?tab=org_progress`, icon: Gauge, domain: 'dashboards' as const, group: 'insights' });
            items.push({ label: 'Org Efficiency', href: `/${orgId}/dashboard?tab=org_efficiency`, icon: TrendingUp, domain: 'dashboards' as const, group: 'insights' });
            items.push({ label: 'Business Development', href: `/${orgId}/crm`, icon: TrendingUp, domain: 'crm' as const, group: 'work' });
        }

        // Ops Super Admin — electricity checker workspace: validation queue, disputes, reports.
        if (userRole === 'ops_super_admin') {
            items.push({ label: 'Electricity Validation', href: `/${orgId}/procurement-management?tab=electricity&view=validation`, icon: Zap, domain: 'dashboards' as const, group: 'util' });
            items.push({ label: 'Disputes', href: `/${orgId}/procurement-management?tab=electricity&view=disputes`, icon: MessageSquarePlus, domain: 'tickets' as const, group: 'work' });
            items.push({ label: 'Reports', href: `/${orgId}/procurement-management?tab=electricity&view=reports`, icon: BarChart3, domain: 'reports' as const, group: 'insights' });
        }

        return items;
    }, [orgId, userRole, isBDRole, isOrgSuperAdmin, membership?.org_role]);

    // The CRM's own Settings link (CRM admins) is the pinned Settings row now: on CRM routes it opens /crm/settings.
    const CRM_NAV_ITEMS = React.useMemo(() => {
        const items: Array<{ label: string; href: string; icon: LucideIcon; group: ShellGroupId }> = [
            { label: 'Dashboard', href: '/crm', icon: LayoutDashboard, group: 'home' },
            { label: 'My Leads', href: '/crm/leads', icon: UsersRound, group: 'work' },
            { label: 'Follow Ups', href: '/crm/followups', icon: BellRing, group: 'work' },
            { label: 'Calendar', href: '/crm/calendar', icon: Calendar, group: 'work' },
            { label: 'Tasks', href: '/crm/tasks', icon: ClipboardList, group: 'work' },
            { label: 'Task Manager', href: '/crm/task-manager', icon: ListTodo, group: 'work' },
            { label: 'Target', href: '/crm/target', icon: Target, group: 'insights' },
            { label: 'AI Copilot', href: '/crm/ai', icon: Sparkles, group: 'insights' },
            { label: 'Performance', href: '/crm/performance', icon: TrendingUp, group: 'insights' },
        ];
        return items;
    }, []);

    // BD Super Admin (CEO) portal — its Overview / Tools links, now sorted into the shared groups.
    const BD_SUPER_NAV_ITEMS = React.useMemo((): Array<{ label: string; href: string; icon: LucideIcon; group: ShellGroupId }> => [
        { label: 'CEO Dashboard', href: '/crm', icon: LayoutDashboard, group: 'home' },
        { label: 'Campaigns', href: '/crm/campaigns', icon: Megaphone, group: 'work' },
        { label: 'Leads', href: '/crm/leads', icon: UsersRound, group: 'work' },
        { label: 'ABM Tracker', href: '/crm/abm', icon: Target, group: 'work' },
        { label: 'Calendar', href: '/crm/calendar', icon: Calendar, group: 'work' },
        { label: 'Tasks', href: '/crm/tasks', icon: ClipboardList, group: 'work' },
        { label: 'Task Manager', href: '/crm/task-manager', icon: ListTodo, group: 'work' },
        { label: 'Team Performance', href: '/crm/performance', icon: TrendingUp, group: 'insights' },
        { label: 'Reports', href: '/crm/reports', icon: BarChart3, group: 'insights' },
        { label: 'AI Agent', href: '/crm/ai', icon: Bot, group: 'insights' },
        { label: 'Signals', href: '/crm/signals', icon: Radio, group: 'insights' },
        { label: 'Playbooks', href: '/crm/playbooks', icon: BookOpen, group: 'insights' },
    ], []);

    const isNavItemActive = (href: string) => {
        if (href.includes('?tab=')) {
            const [itemPath, itemQuery] = href.split('?');
            const itemTab = new URLSearchParams(itemQuery).get('tab');
            if (itemPath.endsWith('/hr-tickets')) {
                return pathname.endsWith('/hr-tickets') && (currentTab === itemTab || (!currentTab && itemTab === 'tickets'));
            }
            return pathname === itemPath && currentTab === itemTab;
        }
        if (href.includes('?')) {
            const [itemPath, itemQuery] = href.split('?');
            return pathname === itemPath && searchParams.toString().includes(itemQuery);
        }
        return pathname === href && !searchParams.get('tab');
    };
    const isCrmItemActive = (href: string) => href.endsWith('/crm') ? pathname === href : !!pathname?.startsWith(href);

    const items: ShellNavItem[] = [];
    const add = (item: ShellNavItem) => {
        // The same module listed twice (e.g. "HR & Grievances" in the main list and the personal links) shows once.
        if (items.some(i => i.group === item.group && i.label === item.label)) return;
        items.push(item);
    };

    // 1. The role's own modules (non-BD roles)
    if (!isBDRole) {
        NAV_ITEMS.forEach(item => add({
            id: `nav-${item.label}-${item.href}`,
            label: item.label,
            group: item.group,
            icon: item.icon,
            href: item.href,
            active: isNavItemActive(item.href),
            beta: item.beta,
            badge: item.badge === 'resumes' && orgId ? <ResumeReminderBadge orgId={orgId} /> : undefined,
            // HR requests and grievances assigned to this person show as a pending number (and in "Needs you").
            countKey: item.href.includes('hr-tickets?tab=tickets') || item.label === 'HR & Grievances' ? 'hr:assigned' : undefined,
            // HR and org super admins see every item of their list; other roles see the ones their capabilities allow.
            wrap: (isHrRole || isOrgSuperAdmin) ? undefined : row => (
                <CapabilityWrapper key={`${item.label}-${item.href}`} domain={item.domain} action="view">{row}</CapabilityWrapper>
            ),
        }));
    }

    // 2. BD Super Admin (CEO) on CRM routes
    if (showBdChrome) {
        BD_SUPER_NAV_ITEMS.forEach(item => add({ id: `bd-${item.href}`, label: item.label, group: item.group, icon: item.icon, href: item.href, active: isCrmItemActive(item.href) }));
    }

    // 3. CRM (BD roles, or anyone visiting CRM routes)
    const showCrm = (isCrmRoute || isBDRole) && !showBdChrome && !['hr', 'hr_head', 'property_admin', 'building_admin', 'ops_super_admin'].includes(userRole);
    if (showCrm) {
        CRM_NAV_ITEMS.forEach(item => add({ id: `crm-${item.href}`, label: item.label, group: item.group, icon: item.icon, href: item.href, active: isCrmItemActive(item.href) }));
    }

    // 4. Personal modules for internal roles
    if (!isExternalRole) {
        add({ id: 'petty-cash', label: 'Petty Cash', group: 'fin', icon: Wallet, countKey: 'petty_cash', render: ({ rail, onNavigate, count }) => <PettyCashNavLink shell rail={rail} onNavigate={onNavigate} count={count} /> });
        if (orgId && (isOrgSuperAdmin || EXIT_MANAGEMENT_SIDEBAR_ROLES.includes(userRole))) {
            const director = ['director', 'org_super_admin'].includes(membership?.org_role || userRole);
            add({ id: 'recruitment', label: 'Recruitment', group: 'people', icon: UserSearch,
                href: `/${orgId}/recruitment?view=${director ? 'director' : 'exit-management'}`, beta: director, active: !!pathname?.endsWith('/recruitment') });
        } else if (!isHrRole && userRole !== 'client' && userRole !== 'resident') {
            add({ id: 'recruitment', label: 'Recruitment', group: 'people', icon: UserSearch, render: ({ rail, onNavigate }) => <HiringRequestsNavLink shell rail={rail} onNavigate={onNavigate} /> });
        }
        // Every staff login gets Exit Management in its own menu (owner 2026-12-16): HR and admins, and also IT,
        // Accounts, managers, HODs and employees, who otherwise reached an exit case only from a notification. The
        // page lists only the cases where this person has a step, and an employee can submit a resignation from it.
        if (orgId && userRole !== 'client' && userRole !== 'resident') {
            add({ id: 'exit-management', label: 'Exit Management', group: 'people', icon: DoorOpen, href: `/${orgId}/exit-management`, active: !!pathname?.endsWith('/exit-management') });
        }

        // HR and CRM teams book meeting rooms here, without credits
        if (isCreditFreeBookingRole(userRole) || isCreditFreeBookingRole(membership?.org_role)) {
            add({ id: 'book-room', label: 'Book Meeting Room', group: 'ops', icon: DoorOpen, href: `/${orgId}/book-room`, active: !!pathname?.endsWith('/book-room') });
        }

        if (!isHrRole) {
            add({
                id: 'grievances',
                label: isOrgSuperAdmin ? 'HR & Grievances' : 'My Grievances',
                countKey: isOrgSuperAdmin ? 'hr:assigned' : 'hr:reply',
                group: 'people',
                icon: ShieldCheck,
                href: isOrgSuperAdmin ? `/${orgId}/dashboard?tab=grievance` : `/${orgId}/hr-tickets?tab=tickets`,
                active: isOrgSuperAdmin
                    ? (!!pathname?.endsWith('/dashboard') && currentTab === 'grievance')
                    : (!!pathname?.includes('/hr-tickets') && (!currentTab || currentTab === 'tickets')),
            });
        }

        if (isOrgSuperAdmin && !isCrmRoute) {
            add({
                id: 'task-manager',
                label: 'Task Manager',
                group: 'work',
                icon: ClipboardList,
                href: `/${orgId}/dashboard?tab=tasks`,
                active: !!pathname?.includes('tab=tasks'),
            });
        }

        if (userRole !== 'hr' && userRole !== 'hr_head' && (isOrgSuperAdmin || userRole === 'property_admin')) {
            add({
                id: 'ai',
                label: isCrmRoute ? 'AI Agent' : 'AI Automation',
                group: 'insights',
                icon: Bot,
                href: isCrmRoute ? `/${orgId}/crm/ai` : `/${orgId}/dashboard?tab=ai_tickets`,
                active: isCrmRoute ? !!pathname?.startsWith(`/${orgId}/crm/ai`) : !!pathname?.includes('tab=ai_tickets'),
            });
        }
    }

    // Pinned account rows: Settings and Profile for every login, Feedback for internal ones, Help on the CRM.
    const accountItems: Array<Omit<ShellNavItem, 'group'>> = [
        {
            id: 'settings',
            label: 'Settings',
            icon: Settings,
            href: isCrmRoute ? `/${orgId}/crm/settings` : `/${orgId}/settings`,
            active: isCrmRoute
                ? pathname === `/${orgId}/crm/settings` && currentTab !== 'profile'
                : !!pathname?.endsWith('/settings') && currentTab !== 'profile',
        },
        {
            id: 'profile',
            label: 'Profile',
            icon: UserCircle,
            href: isCrmRoute ? `/${orgId}/crm/settings?tab=profile` : `/${orgId}/settings?tab=profile`,
            active: isCrmRoute
                ? pathname === `/${orgId}/crm/settings` && currentTab === 'profile'
                : !!pathname?.includes('/settings') && currentTab === 'profile',
        },
    ];
    if (showCrm) {
        accountItems.push({ id: 'help', label: 'Help & Support', icon: HelpCircle, href: '/crm/help', active: !!pathname?.startsWith('/crm/help') });
    }
    if (!isExternalRole) {
        accountItems.push({ id: 'feedback', label: 'Feedback / Bug', icon: MessageSquarePlus, onSelect: () => setShowFeedbackModal(true) });
    }

    // Quick actions: unchanged per role, drawn as the shell's three tiles (the first is the main action).
    const quickActions: ShellAction[] = [];
    if (!isExternalRole) {
        quickActions.push({
            id: 'request',
            label: 'Request',
            icon: Plus,
            title: 'Raise HR Request / Grievance',
            href: isOrgSuperAdmin ? `/${orgId}/dashboard?tab=grievance&action=create` : `/${orgId}/hr-tickets?action=create`,
        });
        if (isBDRole) {
            quickActions.push(
                { id: 'grievance', label: 'Grievance', icon: ShieldCheck, title: 'My Grievances', href: `/${orgId}/hr-tickets?tab=tickets` },
                { id: 'leads', label: 'Leads', icon: UsersRound, title: 'View Leads', href: `/${orgId}/crm/leads` },
            );
        } else if (userRole === 'hr' || userRole === 'hr_head' || isOrgSuperAdmin) {
            quickActions.push(
                { id: 'member', label: 'Member', icon: Users, title: 'Add Employee Member', href: isOrgSuperAdmin ? `/${orgId}/dashboard?tab=grievance&subtab=directory&action=add` : `/${orgId}/hr-tickets?tab=directory&action=add` },
                { id: 'config', label: 'Config', icon: Settings, title: 'HR Admin Configuration', href: isOrgSuperAdmin ? `/${orgId}/dashboard?tab=grievance&subtab=config` : `/${orgId}/hr-tickets?tab=config` },
            );
        } else {
            quickActions.push(
                { id: 'tickets', label: 'Tickets', icon: Ticket, title: 'My HR Tickets', href: `/${orgId}/hr-tickets?tab=tickets` },
                { id: 'profile', label: 'Profile', icon: UserCircle, title: 'Profile Settings', href: `/${orgId}/settings?tab=profile` },
            );
        }
    }

    const caption = (() => {
        // Owner 2026-12-01: HR logins are simply "HR", the HR head's "HR Head" (under the logo and as the first section).
        if (rawRole === 'hr_head') return 'HR Head';
        if (isHrRole) return 'HR';
        if (['org_super_admin', 'director'].includes(rawRole)) return 'Super Admin Console';
        if (rawRole === 'bd_admin' || showBdChrome) return 'BD Command Center';
        if (rawRole === 'bd_rep' || isBDRole) return 'CRM Dashboard';
        if (['mst', 'mst_technician', 'technician', 'maintenance_staff'].includes(rawRole)) return 'Maintenance Portal';
        if (['security', 'security_guard', 'gatekeeper'].includes(rawRole)) return 'Security Dashboard';
        if (['property_admin', 'building_admin'].includes(rawRole)) return 'Property Admin Console';
        if (['soft_service_manager', 'soft_service_supervisor', 'manager'].includes(rawRole)) return 'Operations Console';
        if (['ops_super_admin'].includes(rawRole)) return 'Ops Super Admin Console';
        if (['procurement', 'procurement_admin', 'procurement_manager'].includes(rawRole)) return 'Procurement Console';
        if (['accounts', 'finance', 'accounts_manager'].includes(rawRole)) return 'Finance Console';
        if (['vendor', 'maintenance_vendor', 'food_vendor', 'pantry_vendor', 'cafeteria_vendor', 'external_vendor'].includes(rawRole) || rawRole.includes('vendor')) return 'Vendor Portal';
        if (['tenant', 'super_tenant', 'tenant_admin'].includes(rawRole) || rawRole.includes('tenant')) return 'Tenant Portal';
        return 'Staff Dashboard';
    })();

    const collapsed = !isOpen;

    return (
        <>
            <AppSidebar
                caption={caption}
                quickActions={quickActions}
                items={items}
                // Owner 2026-12-01: the HR logins' first section carries the same name as the console ("HR" / "HR Head")
                sectionLabels={isHrRole ? { first: caption } : undefined}
                accountItems={accountItems}
                user={{
                    name: user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'User',
                    detail: user?.email || undefined,
                    photoUrl: user?.user_metadata?.user_photo_url || user?.user_metadata?.avatar_url,
                }}
                showUser={!showBdChrome}
                onSignOut={() => setShowSignOutModal(true)}
                collapsed={collapsed}
                onToggleCollapsed={() => (collapsed ? onOpen?.() : onClose?.())}
                mobileOpen={!!isMobileOpen}
                onMobileClose={() => onMobileClose?.()}
                zClass="z-40"
            />

            <SignOutModal
                isOpen={showSignOutModal}
                onClose={() => setShowSignOutModal(false)}
                onConfirm={signOut}
            />

            <FeedbackModal
                isOpen={showFeedbackModal}
                onClose={() => setShowFeedbackModal(false)}
            />
        </>
    );
}

// Mobile Header with Menu Toggle
export function MobileHeader({ onMenuToggle }: { onMenuToggle: () => void }) {
    return (
        <div className="mobile-header lg:hidden">
            <button
                onClick={onMenuToggle}
                className="mobile-menu-toggle"
                aria-label="Open menu"
            >
                <Menu className="w-5 h-5" />
            </button>

            <div className="flex items-center">
                <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-7 w-auto object-contain" />
            </div>

            <div className="flex items-center justify-end">
                <NotificationBell align="right" />
            </div>
        </div>
    );
}
