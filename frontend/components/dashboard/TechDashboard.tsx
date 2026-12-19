'use client';

import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import {
    BrainCircuit, Building2, ChevronDown, ClipboardList, DoorOpen, Droplets, FlaskConical, FolderOpen, Fuel, GitBranch, Layers, LayoutDashboard, MessageSquarePlus,
    Mic, Plus, ScanFace, Settings, ShieldCheck, SlidersHorizontal, Ticket, TrendingUp, Gauge, UserCircle, UserSearch, Users, Wallet, Wrench, Zap,
} from 'lucide-react';
import { createClient } from '@/frontend/utils/supabase/client';
import { useAuth } from '@/frontend/context/AuthContext';
import AppSidebar from '@/frontend/components/layout/shell/AppSidebar';
import AppHeader from '@/frontend/components/layout/shell/AppHeader';
import { useDashboardContent } from '@/frontend/components/layout/DashboardContentSlot';
import PettyCashNavLink from '@/frontend/components/pettyCash/PettyCashNavLink';
import type { ShellGroupId } from '@/frontend/components/layout/shell/shellLook';
import FeedbackModal from '@/frontend/components/ui/FeedbackModal';
import SignOutModal from '@/frontend/components/ui/SignOutModal';
import TabLoading from './TabLoading';
import { isRequestsView, RequestsNewButton, RequestsViewSwitcher, type RequestsView } from '@/frontend/components/tickets/RequestsWorkspace';

/**
 * Tech console (owner 2026-10-22): the Tech team's own dashboard. It is a separate copy, not the Super Admin console:
 * changing one never changes the other. It holds only the Super Admin tabs that work for a 'tech' login WITHOUT any
 * super-admin permission, plus the Task Manager Control Centre (which is Tech-only).
 */

const TaskManagerSuperuserDashboard = dynamic(() => import('@/frontend/components/task-manager/TaskManagerSuperuserDashboard'), { loading: TabLoading });
const TaskManagerTestingDashboard = dynamic(() => import('@/frontend/components/task-manager/TaskManagerTestingDashboard'), { loading: TabLoading });
const MeetingsTab = dynamic(() => import('@/frontend/components/task-manager/meetings/MeetingsTab'), { loading: TabLoading });
// Owner 2026-11-17: Meeting Room = the booking screen HR, CRM, IT and Design use (property, then room and slot; no credits)
const BookMeetingRoom = dynamic(() => import('@/app/(dashboard)/[orgId]/book-room/page'), { loading: TabLoading });
const WaterDashboard = dynamic(() => import('@/frontend/components/water/WaterDashboard').then(m => m.WaterDashboard), { loading: TabLoading });
const WaterAnalyticsDashboard = dynamic(() => import('@/frontend/components/water/WaterAnalyticsDashboard'), { loading: TabLoading });
const DieselStaffDashboard = dynamic(() => import('../diesel/DieselStaffDashboard'), { loading: TabLoading });
const DieselAnalyticsDashboard = dynamic(() => import('../diesel/DieselAnalyticsDashboard'), { loading: TabLoading });
const ElectricityStaffDashboard = dynamic(() => import('../electricity/ElectricityStaffDashboard'), { loading: TabLoading });
const OrgProgressTracker = dynamic(() => import('@/frontend/components/org-efficiency/OrgProgressTracker'), { loading: TabLoading });
const OrgEfficiencyMeter = dynamic(() => import('@/frontend/components/org-efficiency/OrgEfficiencyMeter'), { loading: TabLoading });
const VMSOrgVisitorDashboard = dynamic(() => import('@/frontend/components/vms/VMSOrgVisitorDashboard'), { loading: TabLoading });
const VMSFaceDashboard = dynamic(() => import('@/frontend/components/vms-face/VMSFaceDashboard'), { loading: TabLoading });
const EscalationHierarchyBuilder = dynamic(() => import('@/frontend/components/escalation/EscalationHierarchyBuilder'), { loading: TabLoading });
const PPMModule = dynamic(() => import('@/frontend/components/ppm/PPMModule'), { loading: TabLoading });
// Owner 2026-10-29: the drive Tech shares with the Design team (the Design console has the same tab)
const FilesTab = dynamic(() => import('@/frontend/components/files/FilesTab'), { loading: TabLoading });
// Owner 2026-11-02: the Super Admin console's "New" ticket quick action
const TicketCreateModal = dynamic(() => import('@/frontend/components/tickets/TicketCreateModal'), { loading: () => null });
// Owner 2026-11-03: Requests = the Super Admin console's Requests tab (one shared component: List / Board / Flow Map,
// tickets agent strip, every ticket of the organisation) and Settings (shared Settings screen, with Change password)
const RequestsWorkspace = dynamic(() => import('@/frontend/components/tickets/RequestsWorkspace'), { loading: TabLoading });
const SettingsView = dynamic(() => import('./SettingsView'), { loading: TabLoading });
// Owner 2026-11-14: the Brain Console (Unified Brain control room), Tech only
const BrainConsole = dynamic(() => import('@/frontend/components/brain/BrainConsole'), { loading: TabLoading });
const HRTicketsContent = dynamic(() => import('@/frontend/components/hr/HRTicketsContent'), { loading: TabLoading });
// Owner 2026-11-20: "create a new sidebar tab named something like HR configs in the tech dashboard"
const HrWorkflowSettings = dynamic(() => import('@/frontend/components/admin/HrWorkflowSettings'), { loading: TabLoading });
// Owner 2026-11-20: "move this Hiring request approvals section to the tech login in HR configs tab"
const ApprovalSettings = dynamic(() => import('@/frontend/components/candidates/ApprovalSettings'), { loading: TabLoading });
// Owner 2026-12-08: a switch to move candidates from the old HR records past interview rounds held before the platform
const PipelineMigrationSetting = dynamic(() => import('@/frontend/components/candidates/PipelineMigrationSetting'), { loading: TabLoading });
// Owner 2026-12-10: Petty Cash and Reimbursements, the same screens and sidebar rows as every other console
const PettyCashDashboard = dynamic(() => import('@/frontend/components/pettyCash/PettyCashDashboard'), { loading: TabLoading });
const HrModelSettings = dynamic(() => import('@/frontend/components/brain/ModelsScreen').then(m => m.HrModelSettings), { loading: TabLoading });
// Owner 2026-11-24: the hiring request form's department → designations list
const HierarchySettings = dynamic(() => import('@/frontend/components/admin/HierarchySettings'), { loading: TabLoading });

type TechTab =
    | 'requests'
    | 'tasks' | 'control_centre' | 'brain' | 'meetings' | 'meeting_room' | 'vms_face' | 'files' | 'candidates' | 'hr_configs'
    | 'water_logger' | 'water' | 'diesel_logger' | 'diesel' | 'electricity_logger' | 'ppm'
    | 'org_progress' | 'org_efficiency' | 'visitors' | 'escalation'
    | 'profile' | 'settings' | 'grievance' | 'petty-cash';

interface NavItem { id: TechTab; label: string; icon: React.ComponentType<{ className?: string }>; group: ShellGroupId; family?: string; childLabel?: string; countKey?: string }

// Owner 2026-11-30: sorted into the unified app shell's module groups (same place as in every other console).
// Profile and Settings are the shell's pinned account rows, not part of this list's groups.
const NAV: NavItem[] = [
    { id: 'requests', label: 'Requests', countKey: 'tickets:mine', icon: Ticket, group: 'work' },
    { id: 'tasks', label: 'Task Manager', icon: ClipboardList, group: 'work' },
    // Owner 2026-10-29: Meeting Assistant (record a meeting, review the task list, send the tasks)
    { id: 'meetings', label: 'Meeting Assistant', family: 'Meetings', icon: Mic, group: 'work' },
    { id: 'files', label: 'Files', icon: FolderOpen, group: 'work' },
    { id: 'meeting_room', label: 'Meeting Room', icon: DoorOpen, group: 'ops' },
    { id: 'visitors', label: 'Visitors', family: 'Visitors', icon: Users, group: 'ops' },
    { id: 'vms_face', label: 'VMS Face (Testing)', family: 'Visitors', icon: ScanFace, group: 'ops' },
    { id: 'ppm', label: 'PPM', icon: Wrench, group: 'ops' },
    { id: 'water_logger', label: 'Water Logger', family: 'Water', childLabel: 'Logger', icon: Droplets, group: 'util' },
    { id: 'water', label: 'Water Analytics', family: 'Water', childLabel: 'Analytics', icon: Droplets, group: 'util' },
    { id: 'diesel_logger', label: 'Diesel Logger', family: 'Diesel', childLabel: 'Logger', icon: Fuel, group: 'util' },
    { id: 'diesel', label: 'Diesel Analytics', family: 'Diesel', childLabel: 'Analytics', icon: Fuel, group: 'util' },
    { id: 'electricity_logger', label: 'Electricity Logger', family: 'Electricity', childLabel: 'Logger', countKey: 'pa:electricity_dispute', icon: Zap, group: 'util' },
    { id: 'candidates', label: 'Recruitment', icon: UserSearch, group: 'people' },
    { id: 'escalation', label: 'Escalation', icon: GitBranch, group: 'people' },
    { id: 'grievance', label: 'My Grievances', countKey: 'hr:reply', icon: ShieldCheck, group: 'people' },
    { id: 'org_progress', label: 'Org Progress', family: 'Org performance', icon: TrendingUp, group: 'insights' },
    { id: 'org_efficiency', label: 'Org Efficiency', family: 'Org performance', icon: Gauge, group: 'insights' },
    { id: 'brain', label: 'Brain', family: 'AI & Agents', icon: BrainCircuit, group: 'insights' },
    { id: 'control_centre', label: 'Control Centre', icon: FlaskConical, group: 'admin' },
    // Owner 2026-11-20: HR settings the Tech team owns (who can raise hiring requests)
    { id: 'hr_configs', label: 'HR Configs', icon: SlidersHorizontal, group: 'admin' },
];
const ACCOUNT_NAV: Array<{ id: TechTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'settings', label: 'Settings', icon: Settings },
    { id: 'profile', label: 'Profile', icon: UserCircle },
];
const ALL_TABS: Array<{ id: TechTab; label: string }> = [...NAV, ...ACCOUNT_NAV];
const SIDEBAR_STORE = 'tech-console-sidebar-collapsed';
let sidebarNow: boolean | null = null;
const sidebarWatchers = new Set<() => void>();
function readSidebar(): boolean {
    if (sidebarNow !== null) return sidebarNow;
    try { sidebarNow = localStorage.getItem(SIDEBAR_STORE) === '1'; } catch { sidebarNow = false; }
    return sidebarNow;
}
function watchSidebar(notify: () => void) {
    sidebarWatchers.add(notify);
    return () => { sidebarWatchers.delete(notify); };
}
function writeSidebar(collapsed: boolean) {
    sidebarNow = collapsed;
    try { localStorage.setItem(SIDEBAR_STORE, collapsed ? '1' : '0'); } catch { /* remembered for this visit only */ }
    sidebarWatchers.forEach(notify => notify());
}
const DEFAULT_TAB: TechTab = 'tasks';
/** Tabs whose header shows the property picker (the others work across the organisation). */
const HEADER_PROPERTY_TABS = new Set<TechTab>(['requests', 'vms_face', 'water_logger', 'water', 'diesel_logger', 'diesel', 'electricity_logger', 'ppm', 'org_progress', 'org_efficiency', 'visitors', 'escalation']);
const isTechTab = (v: string | null): v is TechTab => !!v && ALL_TABS.some(t => t.id === v);

/** Tabs that need one property chosen first (they log readings for a building). */
const NEEDS_PROPERTY: Partial<Record<TechTab, string>> = {
    water_logger: 'water logs',
    diesel_logger: 'diesel logs',
    electricity_logger: 'electricity logs',
    vms_face: 'the face VMS',
};

interface Property { id: string; name: string; code: string; image_url?: string }
interface Organization { id: string; name: string }

export default function TechDashboard() {
    const { user, signOut, membership } = useAuth();
    const params = useParams();
    const router = useRouter();
    const searchParams = useSearchParams();
    const supabase = useMemo(() => createClient(), []);
    const orgId = decodeURIComponent((params?.orgId as string) || membership?.org_id || '').trim().replace(/\s+/g, '');

    // On /petty-cash, /reimbursements and ?tab=reimbursements the shared screen comes in as dashboardContent (PettyCashShell).
    const { dashboardContent, dashboardTitle, navigateDashboard } = useDashboardContent();
    const tabParam = searchParams.get('tab');
    const activeTab: TechTab = dashboardContent !== undefined ? 'petty-cash' : tabParam === 'petty-cash' ? 'petty-cash' : isTechTab(tabParam) ? tabParam : DEFAULT_TAB;
    // Owner 2026-10-29: the Meeting Assistant stays mounted once opened (hidden on other tabs), so switching tabs never stops a recording
    const [assistantOpened, setAssistantOpened] = useState(false);
    if (activeTab === 'meetings' && !assistantOpened) setAssistantOpened(true);
    const selectedPropertyId = searchParams.get('propertyId') || 'all';
    const viewParam = searchParams.get('view');
    const requestsView: RequestsView = isRequestsView(viewParam) ? viewParam : 'list';

    const [org, setOrg] = useState<Organization | null>(null);
    const [properties, setProperties] = useState<Property[]>([]);
    const [errorMsg, setErrorMsg] = useState('');
    const [sidebarOpen, setSidebarOpen] = useState(false);
    // Owner 2026-11-06: on desktop the sidebar can shrink to icons (remembered per browser); phones keep the slide-in menu.
    const sidebarCollapsed = useSyncExternalStore(watchSidebar, readSidebar, () => false);
    const [selectorOpen, setSelectorOpen] = useState(false);
    const [showSignOut, setShowSignOut] = useState(false);
    const [showFeedback, setShowFeedback] = useState(false);
    const [showTicketCreate, setShowTicketCreate] = useState(false);
    // Bumped when "New" creates a ticket, so the Requests list reloads.
    const [ticketsVersion, setTicketsVersion] = useState(0);

    const toggleSidebar = () => writeSidebar(!sidebarCollapsed);

    useEffect(() => {
        if (!orgId) return;
        let cancelled = false;
        (async () => {
            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orgId);
            const query = supabase.from('organizations').select('id, name').is('deleted_at', null);
            const { data, error } = await (isUUID ? query.eq('id', orgId) : query.eq('code', orgId)).maybeSingle();
            if (cancelled) return;
            if (error || !data) { setErrorMsg('Could not load your organisation.'); return; }
            setOrg(data);
            const { data: props } = await supabase.from('properties').select('id, name, code, image_url').eq('organization_id', data.id).order('name');
            if (!cancelled) setProperties(props || []);
        })();
        return () => { cancelled = true; };
    }, [orgId, supabase]);

    const setQuery = useCallback((patch: Record<string, string | null>) => {
        const next = new URLSearchParams(window.location.search);
        Object.entries(patch).forEach(([k, v]) => (v === null ? next.delete(k) : next.set(k, v)));
        router.replace(`${window.location.pathname}?${next.toString()}`, { scroll: false });
    }, [router]);

    // Owner 2026-11-25: Recruitment (formerly Candidate Search) is its own workspace now; the tab and old links open it.
    const openTab = (tab: TechTab) => {
        setSidebarOpen(false);
        if (tab === 'candidates') { router.push('/recruitment'); return; }
        if (dashboardContent !== undefined) { navigateDashboard(tab); return; }
        setQuery({ tab, view: null });
    };
    useEffect(() => {
        if (tabParam === 'candidates') router.replace('/recruitment');
    }, [tabParam, router]);
    const pickProperty = (id: string) => { setSelectorOpen(false); setQuery({ propertyId: id === 'all' ? null : id }); };

    const activeProperty = properties.find(p => p.id === selectedPropertyId) || null;
    const tabLabel = activeTab === 'petty-cash'
        ? (dashboardTitle ?? 'Petty Cash')
        : ALL_TABS.find(t => t.id === activeTab)?.label || 'Tech Console';
    const fullName = (user?.user_metadata?.full_name as string | undefined) || user?.email || 'Tech';
    const photo = (user?.user_metadata?.user_photo_url || user?.user_metadata?.avatar_url) as string | undefined;

    const propertySelector = properties.length > 0 && (
        <div className="relative">
            <button type="button" onClick={() => setSelectorOpen(o => !o)} aria-haspopup="listbox" aria-expanded={selectorOpen}
                className="flex min-w-[180px] items-center gap-2.5 rounded-xl border border-border bg-surface-elevated px-3 py-2 text-left transition-all hover:border-primary sm:min-w-[220px]">
                <Building2 className="h-4 w-4 shrink-0 text-text-tertiary" />
                <span className="flex-1 truncate text-sm font-medium text-text-primary">{activeProperty ? activeProperty.name : 'All Properties'}</span>
                <ChevronDown className={`h-4 w-4 text-text-tertiary transition-transform ${selectorOpen ? 'rotate-180' : ''}`} />
            </button>
            {selectorOpen && (
                <>
                    <button type="button" aria-label="Close" className="fixed inset-0 z-[60] cursor-default" onClick={() => setSelectorOpen(false)} />
                    <div role="listbox" aria-label="Property" className="absolute right-0 z-[70] mt-2 max-h-80 w-72 overflow-y-auto rounded-2xl border border-border bg-surface-elevated p-2 shadow-2xl">
                        <button type="button" role="option" aria-selected={selectedPropertyId === 'all'} onClick={() => pickProperty('all')}
                            className={`flex w-full items-center gap-3 rounded-xl p-2 text-left ${selectedPropertyId === 'all' ? 'bg-primary text-text-inverse' : 'text-text-secondary hover:bg-background'}`}>
                            <LayoutDashboard className="h-4 w-4" />
                            <span className="text-xs font-black uppercase tracking-tight">All Properties</span>
                        </button>
                        {properties.map(p => (
                            <button key={p.id} type="button" role="option" aria-selected={selectedPropertyId === p.id} onClick={() => pickProperty(p.id)}
                                className={`flex w-full items-center gap-3 rounded-xl p-2 text-left ${selectedPropertyId === p.id ? 'bg-primary text-text-inverse' : 'text-text-secondary hover:bg-background'}`}>
                                <Building2 className="h-4 w-4 shrink-0" />
                                <span className="min-w-0">
                                    <span className="block truncate text-xs font-black uppercase tracking-tight">{p.name}</span>
                                    <span className="block text-[10px] font-bold uppercase tracking-widest opacity-70">{p.code}</span>
                                </span>
                            </button>
                        ))}
                    </div>
                </>
            )}
        </div>
    );

    const needsProperty = NEEDS_PROPERTY[activeTab];
    const propertyFilter = selectedPropertyId === 'all' ? undefined : selectedPropertyId;

    return (
        // Owner 2026-11-07: the console scrolls inside <main> (h-dvh + overflow-hidden here), not the page. <body> has
        // overflow-x: hidden app-wide, which stops position: sticky working against the page; inside <main> it works.
        <div className="flex h-dvh overflow-hidden bg-background font-inter text-foreground">
            {/* Sidebar: the unified app shell (owner 2026-11-30) */}
            <AppSidebar
                caption="Tech Console"
                ariaLabel="Tech console"
                quickActions={[{ id: 'new', label: 'New', icon: Plus, title: 'Create New Ticket', onSelect: () => setShowTicketCreate(true) }]}
                items={[
                    ...NAV.map(item => ({ id: item.id, label: item.label, group: item.group, icon: item.icon, family: item.family, childLabel: item.childLabel, countKey: item.countKey, active: activeTab === item.id, onSelect: () => openTab(item.id) })),
                    // Draws both Petty Cash and Reimbursements, and hides itself for anyone without petty cash access
                    { id: 'petty-cash', label: 'Petty Cash', group: 'fin' as const, icon: Wallet, countKey: 'petty_cash', render: ({ rail, onNavigate, count }: { rail: boolean; onNavigate: () => void; count: number }) => <PettyCashNavLink shell rail={rail} onNavigate={onNavigate} count={count} /> },
                ]}
                accountItems={[
                    ...ACCOUNT_NAV.map(item => ({ id: item.id, label: item.label, icon: item.icon, active: activeTab === item.id, onSelect: () => openTab(item.id) })),
                    { id: 'feedback', label: 'Feedback / Bug', icon: MessageSquarePlus, onSelect: () => setShowFeedback(true) },
                ]}
                user={{ name: fullName, detail: 'Access: Tech', photoUrl: photo }}
                onSignOut={() => setShowSignOut(true)}
                collapsed={sidebarCollapsed}
                onToggleCollapsed={toggleSidebar}
                mobileOpen={sidebarOpen}
                onMobileClose={() => setSidebarOpen(false)}
            />

            <SignOutModal isOpen={showSignOut} onClose={() => setShowSignOut(false)} onConfirm={signOut} />
            <FeedbackModal isOpen={showFeedback} onClose={() => setShowFeedback(false)} />
            {org && (
                <TicketCreateModal
                    isOpen={showTicketCreate}
                    onClose={() => setShowTicketCreate(false)}
                    organizationId={org.id}
                    propertyId={propertyFilter}
                    isAdminMode={true}
                    organizations={[org]}
                    properties={properties}
                    onSuccess={() => setTicketsVersion(v => v + 1)}
                />
            )}

            {/* Main */}
            <main data-shell-content id="main-scroll-container" className={`w-full min-w-0 flex-1 overflow-y-auto bg-white ${sidebarCollapsed ? 'lg:ml-20' : 'lg:ml-72'}`}>
                {/* Header: the unified app shell's top bar (owner 2026-11-30) */}
                <AppHeader
                    title={tabLabel}
                    onOpenMenu={() => setSidebarOpen(true)}
                    property={HEADER_PROPERTY_TABS.has(activeTab)
                        ? (activeTab === 'requests' ? <div className="hidden lg:block">{propertySelector}</div> : propertySelector)
                        : undefined}
                    actions={activeTab === 'requests' ? (
                        <>
                            {/* Owner 2026-11-15: on the Requests tab the property choice moves into the page below `lg`, and the
                                header shows a New button on phones, so the "Requests" heading always has room. */}
                            <RequestsNewButton className="md:hidden" onClick={() => setShowTicketCreate(true)} />
                            {/* Requests view switcher: the Super Admin console's, shared */}
                            <RequestsViewSwitcher view={requestsView} onChange={view => setQuery({ view })} />
                        </>
                    ) : undefined}
                    user={{ name: fullName, photoUrl: photo }}
                    onProfile={() => openTab('profile')}
                    onSettings={() => openTab('settings')}
                    onFeedback={() => setShowFeedback(true)}
                    onSignOut={() => setShowSignOut(true)}
                />

                {dashboardContent ?? (
                /* Requests tab: the list sets its own 12px phone padding (RequestsWorkspace), so no side padding here below `lg`. */
                <div className={activeTab === 'requests' ? 'pt-3 pb-4 lg:p-8' : 'p-4 md:p-8'}>
                    {errorMsg &&<p role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{errorMsg}</p>}

                    {needsProperty && selectedPropertyId === 'all' ? (
                        <div className="flex flex-col items-center justify-center py-16 text-center">
                            <Layers className="mb-4 h-10 w-10 text-slate-300" />
                            <h3 className="mb-2 text-lg font-bold text-gray-900">Select a Property</h3>
                            <p className="max-w-xs text-sm text-gray-500">Please select a specific property from the dropdown above to view {needsProperty}.</p>
                        </div>
                    ) : (
                        <>
                            {activeTab === 'requests' && org && (
                                <RequestsWorkspace
                                    key={`tech-requests-${ticketsVersion}`}
                                    view={requestsView}
                                    organizationId={org.id}
                                    selectedPropertyId={selectedPropertyId}
                                    propertyName={activeProperty?.name}
                                    adminUserName={fullName}
                                    properties={properties}
                                    onPropertyChange={pickProperty}
                                    showAgentPulse={true}
                                    onNewRequest={() => setShowTicketCreate(true)}
                                    onViewChange={view => setQuery({ view })}
                                />
                            )}
                            {activeTab === 'settings' && <SettingsView tech />}
                            {activeTab === 'petty-cash' && org && <PettyCashDashboard orgId={org.id} />}
                            {activeTab === 'grievance' && org && <HRTicketsContent orgId={org.id} />}
                            {activeTab === 'tasks' && <TaskManagerSuperuserDashboard orgId={org?.id || ''} />}
                            {activeTab === 'control_centre' && <TaskManagerTestingDashboard orgId={org?.id || ''} />}
                            {activeTab === 'brain' && org && <BrainConsole orgId={org.id} />}
                            {activeTab === 'hr_configs' && org && <HrWorkflowSettings key={org.id} orgId={org.id} approvalSettings={<ApprovalSettings orgId={org.id} />} otherSettings={<><PipelineMigrationSetting orgId={org.id} /><HierarchySettings organizationId={org.id} /><HrModelSettings orgId={org.id} /></>} />}
                            {assistantOpened && <div className={activeTab === 'meetings' ? '' : 'hidden'}><MeetingsTab space="tech" /></div>}
                            {activeTab === 'meeting_room' && <BookMeetingRoom />}
                            {activeTab === 'files' && org && <FilesTab orgId={org.id} team="tech" />}
                            {activeTab === 'vms_face' && propertyFilter && org && <VMSFaceDashboard key={propertyFilter} orgId={org.id} propertyId={propertyFilter} propertyName={activeProperty?.name || ''} />}
                            {activeTab === 'water_logger' && propertyFilter && <WaterDashboard propertyId={propertyFilter} />}
                            {activeTab === 'water' && <WaterAnalyticsDashboard key="water-analytics-tab" propertyId={propertyFilter} orgId={org?.id} properties={properties} />}
                            {activeTab === 'diesel_logger' && propertyFilter && <DieselStaffDashboard propertyId={propertyFilter} />}
                            {activeTab === 'diesel' && <DieselAnalyticsDashboard key="diesel-tab" propertyId={propertyFilter} orgId={org?.id} />}
                            {activeTab === 'electricity_logger' && propertyFilter && <ElectricityStaffDashboard propertyId={propertyFilter} />}
                            {activeTab === 'ppm' && org && <PPMModule organizationId={org.id} propertyId={propertyFilter} properties={properties} />}
                            {activeTab === 'org_progress' && <OrgProgressTracker key="org-progress-tab" />}
                            {activeTab === 'org_efficiency' && <OrgEfficiencyMeter key="org-efficiency-tab" />}
                            {activeTab === 'visitors' && org && <VMSOrgVisitorDashboard key="visitors-tab" orgId={org.id} />}
                            {activeTab === 'escalation' && org && <EscalationHierarchyBuilder organizationId={org.id} propertyId={propertyFilter} />}
                            {activeTab === 'profile' && (
                                <div className="flex justify-center py-8">
                                    <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-100 bg-white shadow-lg">
                                        <div className="flex flex-col items-center bg-gradient-to-br from-slate-900 to-slate-800 p-8">
                                            <div className="mb-4 flex h-24 w-24 items-center justify-center overflow-hidden rounded-full border-4 border-white/20 bg-white/10">
                                                {photo
                                                    ? <Image src={photo} alt="Profile" width={96} height={96} className="h-full w-full object-cover" />
                                                    : <span className="text-4xl font-black text-white">{fullName[0]?.toUpperCase()}</span>}
                                            </div>
                                            <span className="rounded-full bg-amber-500 px-4 py-1.5 text-xs font-black uppercase tracking-wider text-slate-900">Tech</span>
                                        </div>
                                        <dl className="space-y-1 p-8">
                                            {([['Name', fullName], ['Email', user?.email || '—'], ['Organisation', org?.name || '—']] as const).map(([k, v]) => (
                                                <div key={k} className="flex items-center justify-between gap-4 border-b border-slate-100 py-3 last:border-0">
                                                    <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">{k}</dt>
                                                    <dd className="truncate text-sm font-semibold text-slate-900">{v}</dd>
                                                </div>
                                            ))}
                                        </dl>
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>
                )}
            </main>
        </div>
    );
}
