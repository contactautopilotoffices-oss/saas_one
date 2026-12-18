'use client';

import HiringRequestsNavLink from '@/frontend/components/recruitment/HiringRequestsNavLink';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import Image from 'next/image';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import {
    Boxes, Briefcase, Building2, Bug, ChevronDown, ClipboardList, DoorOpen, FolderOpen, LayoutDashboard, Mic, Plus, Settings, ShieldCheck,
    Ticket, UserCircle, Wallet,
} from 'lucide-react';
import { createClient } from '@/frontend/utils/supabase/client';
import { useAuth } from '@/frontend/context/AuthContext';
import SignOutModal from '@/frontend/components/ui/SignOutModal';
import AppSidebar from '@/frontend/components/layout/shell/AppSidebar';
import AppHeader from '@/frontend/components/layout/shell/AppHeader';
import { useDashboardContent } from '@/frontend/components/layout/DashboardContentSlot';
import PettyCashNavLink from '@/frontend/components/pettyCash/PettyCashNavLink';
import { useStoredValue } from '@/frontend/components/layout/shell/useStoredValue';
import type { ShellGroupId } from '@/frontend/components/layout/shell/shellLook';
import FeedbackModal from '@/frontend/components/ui/FeedbackModal';
import TabLoading from './TabLoading';

/**
 * IT, Design and Legal consoles (owner 2026-10-28; Legal 2026-12-18): each team's own dashboard after sign-in. One component, configured per
 * department, so the two stay identical except for the tabs each team gets (IT also has Assets). Every tab reuses the
 * screen the rest of the app already uses; nothing here is IT- or Design-specific logic.
 * The HR policy chatbot is mounted app-wide (app/layout.tsx) and already admits these roles.
 */

// Owner 2026-12-10: Petty Cash and Reimbursements, the same screens and sidebar rows as every other console
const PettyCashDashboard = dynamic(() => import('@/frontend/components/pettyCash/PettyCashDashboard'), { loading: TabLoading });
const DepartmentTasksTab = dynamic(() => import('@/frontend/components/task-manager/DepartmentTasksTab'), { loading: TabLoading });
const AssetsModule = dynamic(() => import('@/frontend/components/assets/AssetsModule'), { loading: TabLoading });
const HRTicketsContent = dynamic(() => import('@/frontend/components/hr/HRTicketsContent'), { loading: TabLoading });
const SettingsView = dynamic(() => import('./SettingsView'), { loading: TabLoading });
// The same booking screen HR and CRM open at /{orgId}/book-room (property, then room and slot; no credits).
const BookMeetingRoom = dynamic(() => import('@/app/(dashboard)/[orgId]/book-room/page'), { loading: TabLoading });
// Owner 2026-10-29: the drive Design shares with the Tech team (the Tech console has the same tab)
const FilesTab = dynamic(() => import('@/frontend/components/files/FilesTab'), { loading: TabLoading });
// Owner 2026-11-04: Design's own Meeting Assistant (IT does not have one)
const MeetingsTab = dynamic(() => import('@/frontend/components/task-manager/meetings/MeetingsTab'), { loading: TabLoading });
// Owner 2026-11-02: IT's Requests tab is the Super Admin console's Requests list (TicketsView, list view only), locked
// to the tickets assigned to the signed-in user, across all properties; Design can raise a ticket
const TicketsView = dynamic(() => import('./TicketsView'), { loading: TabLoading });
const TicketCreateModal = dynamic(() => import('@/frontend/components/tickets/TicketCreateModal'), { loading: () => null });

export type ConsoleDepartment = 'it' | 'design' | 'legal';

type ConsoleTab = 'tasks' | 'assets' | 'requests' | 'meeting_room' | 'meeting_assistant' | 'grievance' | 'files' | 'settings' | 'profile';

// Owner 2026-11-30: each tab sits in a module group of the unified app shell (the same place as in every console).
interface NavItem { id: ConsoleTab | 'feedback'; label: string; icon: React.ComponentType<{ className?: string }>; group?: ShellGroupId }

// canRaiseTickets: shows the Super Admin console's "New" quick action (raise a ticket at any property of the org).
const DEPARTMENTS: Record<ConsoleDepartment, { name: string; work: NavItem[]; canRaiseTickets: boolean }> = {
    it: {
        name: 'IT',
        canRaiseTickets: false,
        work: [
            { id: 'assets', label: 'Assets', icon: Boxes, group: 'ops' },
            { id: 'requests', label: 'Requests', icon: Ticket, group: 'work' },
            { id: 'meeting_room', label: 'Meeting Room', icon: DoorOpen, group: 'ops' },
            { id: 'grievance', label: 'Grievances', icon: ShieldCheck, group: 'people' },
            { id: 'tasks', label: 'Task Manager', icon: ClipboardList, group: 'work' },
        ],
    },
    design: {
        name: 'Design',
        canRaiseTickets: true,
        work: [
            { id: 'meeting_room', label: 'Meeting Room', icon: DoorOpen, group: 'ops' },
            { id: 'grievance', label: 'Grievances', icon: ShieldCheck, group: 'people' },
            { id: 'tasks', label: 'Task Manager', icon: ClipboardList, group: 'work' },
            { id: 'meeting_assistant', label: 'Meeting Assistant', icon: Mic, group: 'work' },
            { id: 'files', label: 'Files', icon: FolderOpen, group: 'work' },
        ],
    },
    // Owner 2026-12-18: the Design console for the Legal team, without Files (that drive is shared with the Tech team).
    // Its Meeting Assistant has its own 'legal' meetings.
    legal: {
        name: 'Legal',
        canRaiseTickets: true,
        work: [
            { id: 'meeting_room', label: 'Meeting Room', icon: DoorOpen, group: 'ops' },
            { id: 'grievance', label: 'Grievances', icon: ShieldCheck, group: 'people' },
            { id: 'tasks', label: 'Task Manager', icon: ClipboardList, group: 'work' },
            { id: 'meeting_assistant', label: 'Meeting Assistant', icon: Mic, group: 'work' },
        ],
    },
};

// "Feedback / Bug" opens the app-wide feedback form (FeedbackModal) instead of a tab.
const PERSONAL: NavItem[] = [
    { id: 'feedback', label: 'Feedback / Bug', icon: Bug },
    { id: 'settings', label: 'Settings', icon: Settings },
    { id: 'profile', label: 'Profile', icon: UserCircle },
];

interface Property { id: string; name: string; code: string; image_url?: string }
interface Organization { id: string; name: string }

export default function DepartmentConsole({ department }: { department: ConsoleDepartment }) {
    const { user, signOut, membership } = useAuth();
    const params = useParams();
    const router = useRouter();
    const searchParams = useSearchParams();
    const supabase = useMemo(() => createClient(), []);
    const orgId = decodeURIComponent((params?.orgId as string) || membership?.org_id || '').trim().replace(/\s+/g, '');

    const dept = DEPARTMENTS[department];
    const nav = useMemo(() => [
        { section: dept.name, items: dept.work },
        { section: 'Personal', items: PERSONAL },
    ], [dept]);
    const tabs = useMemo(() => nav.flatMap(s => s.items).filter(t => t.id !== 'feedback'), [nav]);

    // On /petty-cash, /reimbursements and ?tab=reimbursements the shared screen comes in as dashboardContent (PettyCashShell).
    const { dashboardContent, dashboardTitle, navigateDashboard } = useDashboardContent();
    const tabParam = searchParams.get('tab');
    const pettyCashOpen = dashboardContent !== undefined || tabParam === 'petty-cash';
    // Sign-in opens the first tab in the list (owner 2026-10-29): Assets for IT, Meeting Room for Design.
    const activeTab = (tabs.some(t => t.id === tabParam) ? tabParam : dept.work[0].id) as ConsoleTab;
    const selectedPropertyId = searchParams.get('propertyId') || 'all';
    // Owner 2026-11-04: the Meeting Assistant stays mounted once opened (hidden on other tabs), so switching tabs never stops a recording
    const [assistantOpened, setAssistantOpened] = useState(false);
    if (activeTab === 'meeting_assistant' && !assistantOpened) setAssistantOpened(true);

    const [org, setOrg] = useState<Organization | null>(null);
    const [properties, setProperties] = useState<Property[]>([]);
    const [errorMsg, setErrorMsg] = useState('');
    const [sidebarOpen, setSidebarOpen] = useState(false);
    // Owner 2026-11-30: the desktop sidebar can shrink to icons, like every console's (remembered per browser).
    const [collapsedFlag, writeCollapsed] = useStoredValue('department-console-sidebar-collapsed', '0');
    const sidebarCollapsed = collapsedFlag === '1';
    const toggleSidebar = () => writeCollapsed(sidebarCollapsed ? '0' : '1');
    const [selectorOpen, setSelectorOpen] = useState(false);
    const [showSignOut, setShowSignOut] = useState(false);
    const [showFeedback, setShowFeedback] = useState(false);
    const [showTicketCreate, setShowTicketCreate] = useState(false);
    // The signed-in person's designation from their employee profile (the same /api/users/profile Settings reads)
    const [designation, setDesignation] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        fetch('/api/users/profile')
            .then(res => (res.ok ? res.json() : null))
            .then(data => { if (!cancelled) setDesignation(typeof data?.designation === 'string' && data.designation.trim() ? data.designation.trim() : null); })
            .catch(() => { /* the profile card falls back to the department name */ });
        return () => { cancelled = true; };
    }, [user?.id]);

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
            // Properties feed IT's property dropdown and the "New" ticket form's property list (Design has no dropdown).
            if (department !== 'it' && !DEPARTMENTS[department].canRaiseTickets) return;
            const { data: props } = await supabase.from('properties').select('id, name, code, image_url').eq('organization_id', data.id).order('name');
            if (!cancelled) setProperties(props || []);
        })();
        return () => { cancelled = true; };
    }, [orgId, supabase, department]);

    const setQuery = useCallback((patch: Record<string, string | null>) => {
        const next = new URLSearchParams(window.location.search);
        Object.entries(patch).forEach(([k, v]) => (v === null ? next.delete(k) : next.set(k, v)));
        router.replace(`${window.location.pathname}?${next.toString()}`, { scroll: false });
    }, [router]);

    const openItem = (id: NavItem['id']) => {
        setSidebarOpen(false);
        if (id === 'feedback') { setShowFeedback(true); return; }
        if (dashboardContent !== undefined) { navigateDashboard(id); return; }
        setQuery({ tab: id });
    };
    const pickProperty = (id: string) => { setSelectorOpen(false); setQuery({ propertyId: id === 'all' ? null : id }); };

    const activeProperty = properties.find(p => p.id === selectedPropertyId) || null;
    const propertyFilter = selectedPropertyId === 'all' ? undefined : selectedPropertyId;
    const tabLabel = pettyCashOpen ? (dashboardTitle ?? 'Petty Cash') : tabs.find(t => t.id === activeTab)?.label || `${dept.name} Console`;
    const fullName = (user?.user_metadata?.full_name as string | undefined) || user?.email || dept.name;
    const photo = (user?.user_metadata?.user_photo_url || user?.user_metadata?.avatar_url) as string | undefined;

    // IT only (owner 2026-10-28): the Super Admin console's property pill (OrgAdminDashboard renderPropertySelector),
    // shown in the header on every tab. Design has no property dropdown.
    // Owner 2026-12-17: one property means nothing to switch to, so no switcher.
    const propertySelector = department === 'it' && properties.length > 1 && (
        <div className="relative">
            <button type="button" onClick={() => setSelectorOpen(o => !o)} aria-haspopup="listbox" aria-expanded={selectorOpen}
                className="group flex min-w-[200px] items-center gap-3 rounded-xl border border-border bg-surface-elevated px-4 py-2.5 transition-all hover:border-primary">
                <div className="flex h-6 w-6 items-center justify-center overflow-hidden rounded-lg bg-background">
                    {activeProperty?.image_url
                        ? <img src={activeProperty.image_url} alt="" className="h-full w-full object-cover" />
                        : <Building2 className="h-3.5 w-3.5 text-text-tertiary" />}
                </div>
                <span className="flex-1 truncate text-left font-body text-sm font-medium text-text-primary">{activeProperty ? activeProperty.name : 'All Properties'}</span>
                <ChevronDown className={`h-4 w-4 text-text-tertiary transition-transform ${selectorOpen ? 'rotate-180' : ''}`} />
            </button>

            <AnimatePresence>
                {selectorOpen && (
                    <>
                        <div className="fixed inset-0 z-[60]" onClick={() => setSelectorOpen(false)} />
                        <motion.div
                            initial={{ opacity: 0, y: 10, scale: 0.95 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 10, scale: 0.95 }}
                            role="listbox" aria-label="Property"
                            className="absolute right-0 z-[70] mt-2 w-72 overflow-hidden rounded-2xl border border-border bg-surface-elevated shadow-2xl"
                        >
                            <div className="border-b border-border p-2">
                                <button type="button" role="option" aria-selected={selectedPropertyId === 'all'} onClick={() => pickProperty('all')}
                                    className={`flex w-full items-center gap-3 rounded-xl p-2 transition-colors ${selectedPropertyId === 'all' ? 'bg-primary text-text-inverse' : 'text-text-secondary hover:bg-background'}`}>
                                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-background">
                                        <LayoutDashboard className="h-4 w-4" />
                                    </div>
                                    <div className="text-left">
                                        <p className="text-xs font-black uppercase tracking-tight">All Properties</p>
                                        <p className="font-body text-[10px] font-medium text-text-tertiary">{properties.length} Locations</p>
                                    </div>
                                </button>
                            </div>
                            <div className="max-h-64 space-y-1 overflow-y-auto p-2">
                                {properties.map(p => (
                                    <button key={p.id} type="button" role="option" aria-selected={selectedPropertyId === p.id} onClick={() => pickProperty(p.id)}
                                        className={`flex w-full items-center gap-3 rounded-xl p-2 transition-colors ${selectedPropertyId === p.id ? 'bg-primary text-text-inverse' : 'text-text-secondary hover:bg-background'}`}>
                                        <div className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-lg bg-background">
                                            {p.image_url
                                                ? <img src={p.image_url} alt="" className="h-full w-full object-cover" />
                                                : <Building2 className="h-4 w-4 text-slate-400" />}
                                        </div>
                                        <div className="overflow-hidden text-left">
                                            <p className="truncate text-xs font-black uppercase tracking-tight">{p.name}</p>
                                            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{p.code}</p>
                                        </div>
                                    </button>
                                ))}
                            </div>
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </div>
    );

    return (
        <div className="flex min-h-screen bg-background font-inter text-foreground">
            {/* Sidebar: the unified app shell (owner 2026-11-30) */}
            <AppSidebar
                caption={`${dept.name} Console`}
                ariaLabel={`${dept.name} console`}
                quickActions={dept.canRaiseTickets ? [{ id: 'new', label: 'New', icon: Plus, title: 'Create New Ticket', onSelect: () => setShowTicketCreate(true) }] : []}
                items={[
                    ...dept.work.map(item => ({ id: item.id, label: item.label, group: item.group || 'work', icon: item.icon, active: !pettyCashOpen && activeTab === item.id, onSelect: () => openItem(item.id) })),
                    // Owner 2026-11-21: shown only to the people HR Configs picks
                    { id: 'hiring-requests', label: 'Hiring requests', group: 'people' as const, icon: Briefcase, render: ({ rail, onNavigate }: { rail: boolean; onNavigate: () => void }) => <HiringRequestsNavLink shell rail={rail} onNavigate={onNavigate} /> },
                    // Draws both Petty Cash and Reimbursements, and hides itself for anyone without petty cash access
                    { id: 'petty-cash', label: 'Petty Cash', group: 'fin' as const, icon: Wallet, countKey: 'petty_cash', render: ({ rail, onNavigate, count }: { rail: boolean; onNavigate: () => void; count: number }) => <PettyCashNavLink shell rail={rail} onNavigate={onNavigate} count={count} /> },
                ]}
                accountItems={[
                    { id: 'settings', label: 'Settings', icon: Settings, active: activeTab === 'settings', onSelect: () => openItem('settings') },
                    { id: 'profile', label: 'Profile', icon: UserCircle, active: activeTab === 'profile', onSelect: () => openItem('profile') },
                    { id: 'feedback', label: 'Feedback / Bug', icon: Bug, onSelect: () => openItem('feedback') },
                ]}
                user={{ name: fullName, detail: `Access: ${dept.name}`, photoUrl: photo }}
                onSignOut={() => setShowSignOut(true)}
                collapsed={sidebarCollapsed}
                onToggleCollapsed={toggleSidebar}
                mobileOpen={sidebarOpen}
                onMobileClose={() => setSidebarOpen(false)}
            />

            <SignOutModal isOpen={showSignOut} onClose={() => setShowSignOut(false)} onConfirm={signOut} />
            <FeedbackModal isOpen={showFeedback} onClose={() => setShowFeedback(false)} />
            {dept.canRaiseTickets && org && (
                <TicketCreateModal
                    isOpen={showTicketCreate}
                    onClose={() => setShowTicketCreate(false)}
                    organizationId={org.id}
                    isAdminMode={true}
                    organizations={[org]}
                    properties={properties}
                />
            )}

            {/* Main */}
            <main data-shell-content className={`w-full min-w-0 flex-1 bg-white ${sidebarCollapsed ? 'lg:ml-20' : 'lg:ml-72'}`}>
                {/* Header: the unified app shell's top bar (owner 2026-11-30) */}
                <AppHeader
                    title={tabLabel}
                    onOpenMenu={() => setSidebarOpen(true)}
                    property={propertySelector || undefined}
                    user={{ name: fullName, photoUrl: photo }}
                    onProfile={() => openItem('profile')}
                    onSettings={() => openItem('settings')}
                    onFeedback={() => openItem('feedback')}
                    onSignOut={() => setShowSignOut(true)}
                />

                {dashboardContent ?? (pettyCashOpen && org ? <div className="p-4 md:p-8"><PettyCashDashboard orgId={org.id} /></div> : (
                <div className="p-4 md:p-8">
                    {errorMsg && <p role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">{errorMsg}</p>}

                    {activeTab === 'tasks' && <DepartmentTasksTab />}
                    {activeTab === 'requests' && org && user && (
                        <TicketsView
                            propertyId={propertyFilter}
                            organizationId={propertyFilter ? undefined : org.id}
                            lockedAssigneeId={user.id}
                        />
                    )}
                    {activeTab === 'assets' && org && (
                        <AssetsModule
                            organizationId={org.id}
                            propertyId={propertyFilter}
                            propertyName={activeProperty?.name}
                            properties={properties}
                            canManage={true}
                        />
                    )}
                    {activeTab === 'meeting_room' && <BookMeetingRoom />}
                    {assistantOpened && <div className={activeTab === 'meeting_assistant' ? '' : 'hidden'}><MeetingsTab space={department === 'legal' ? 'legal' : 'design'} /></div>}
                    {activeTab === 'grievance' && org && <HRTicketsContent orgId={org.id} />}
                    {activeTab === 'files' && org && <FilesTab orgId={org.id} team="design" />}
                    {activeTab === 'settings' && <SettingsView />}
                    {activeTab === 'profile' && (
                        <div className="flex justify-center py-8">
                            <div className="w-full max-w-md overflow-hidden rounded-3xl border border-slate-100 bg-white shadow-lg">
                                <div className="flex flex-col items-center bg-gradient-to-br from-slate-900 to-slate-800 p-8">
                                    <div className="mb-4 flex h-24 w-24 items-center justify-center overflow-hidden rounded-full border-4 border-white/20 bg-white/10">
                                        {photo
                                            ? <Image src={photo} alt="Profile" width={96} height={96} className="h-full w-full object-cover" />
                                            : <span className="text-4xl font-black text-white">{fullName[0]?.toUpperCase()}</span>}
                                    </div>
                                    <span className="rounded-full bg-amber-500 px-4 py-1.5 text-xs font-black uppercase tracking-wider text-slate-900">{dept.name}</span>
                                    {designation && <p className="mt-3 text-sm font-semibold text-white/80">{designation}</p>}
                                </div>
                                <dl className="space-y-1 p-8">
                                    {([['Name', fullName], ['Designation', designation || '—'], ['Email', user?.email || '—'], ['Organisation', org?.name || '—']] as const).map(([k, v]) => (
                                        <div key={k} className="flex items-center justify-between gap-4 border-b border-slate-100 py-3 last:border-0">
                                            <dt className="text-xs font-bold uppercase tracking-wider text-slate-500">{k}</dt>
                                            <dd className="truncate text-sm font-semibold text-slate-900">{v}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </div>
                        </div>
                    )}
                </div>
                ))}
            </main>
        </div>
    );
}
