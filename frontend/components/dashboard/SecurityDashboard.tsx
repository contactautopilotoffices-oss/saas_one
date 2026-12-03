'use client';
import { useDashboardContent } from '@/frontend/components/layout/DashboardContentSlot';
import PettyCashNavLink from '@/frontend/components/pettyCash/PettyCashNavLink';
import ReimbursementsNavLink from '@/frontend/components/reimbursements/ReimbursementsNavLink';
import HiringRequestsNavLink from '@/frontend/components/recruitment/HiringRequestsNavLink';
import HRTicketsContent from '@/frontend/components/hr/HRTicketsContent';

import React, { useState, useEffect } from 'react';
import {
    LayoutDashboard, Ticket, Settings, Plus,
    Clock, UsersRound, UserCircle, Fuel, LogIn, X, AlertCircle, ClipboardCheck,
    MessageSquarePlus, CalendarDays, ShieldCheck, Wallet, Briefcase
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { createClient } from '@/frontend/utils/supabase/client';
import { useAuth } from '@/frontend/context/AuthContext';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import SignOutModal from '@/frontend/components/ui/SignOutModal';
import Image from 'next/image';
import DieselStaffDashboard from '@/frontend/components/diesel/DieselStaffDashboard';
import VMSAdminDashboard from '@/frontend/components/vms/VMSAdminDashboard';
import VMSKiosk from '@/frontend/components/vms/VMSKiosk';
import TenantTicketingDashboard from '@/frontend/components/tickets/TenantTicketingDashboard';
import TicketsView from '@/frontend/components/dashboard/TicketsView';
import SettingsView from './SettingsView';
import SOPDashboard from '@/frontend/components/sop/SOPDashboard';
import TenantRoomBooking from '@/frontend/components/meeting-rooms/TenantRoomBooking';
import { useDataCache } from '@/frontend/context/DataCacheContext';
import FeedbackModal from '@/frontend/components/ui/FeedbackModal';
import AppSidebar from '@/frontend/components/layout/shell/AppSidebar';
import AppHeader from '@/frontend/components/layout/shell/AppHeader';
import type { ShellGroupId } from '@/frontend/components/layout/shell/shellLook';
import { useStoredValue } from '@/frontend/components/layout/shell/useStoredValue';

// Types
type Tab = 'overview' | 'requests' | 'checkinout' | 'visitors' | 'diesel' | 'checklist' | 'meeting_rooms' | 'settings' | 'profile' | 'grievance';

const VALID_SECURITY_TABS: readonly Tab[] = [
    'overview', 'requests', 'checkinout', 'visitors', 'diesel',
    'checklist', 'meeting_rooms', 'settings', 'profile', 'grievance'
] as const;

interface Property {
    id: string;
    name: string;
    code: string;
    address: string;
    organization_id: string;
}

const SecurityDashboard = () => {
    const { dashboardContent, dashboardPropertyId, navigateDashboard } = useDashboardContent();
    const { user, signOut, membership } = useAuth();
    const params = useParams();
    const router = useRouter();
    const propertyId = (params?.propertyId as string) || dashboardPropertyId;

    // State
    const { getCachedData, setCachedData } = useDataCache();
    const cacheKeyPrefix = `security-${propertyId}`;
    
    const searchParams = useSearchParams();
    const tabFromUrl = searchParams?.get('tab') as Tab;
    
    const [dashboardTab, setActiveTab] = useState<Tab>(() => {
        if (tabFromUrl && VALID_SECURITY_TABS.includes(tabFromUrl)) return tabFromUrl;
        return 'overview';
    });
    const activeTab = dashboardContent !== undefined ? 'petty-cash' as Tab : dashboardTab;
    const [property, setProperty] = useState<Property | null>(() => getCachedData(`${cacheKeyPrefix}-details`));
    const [isLoading, setIsLoading] = useState(!property);
    const [errorMsg, setErrorMsg] = useState('');
    const [showSignOutModal, setShowSignOutModal] = useState(false);
    const [showFeedbackModal, setShowFeedbackModal] = useState(false);
    const [userRole, setUserRole] = useState('Security Officer');
    const [kpiStats, setKpiStats] = useState(() => getCachedData(`${cacheKeyPrefix}-kpis`) || {
        activeVisitors: 0,
        pendingClearances: 0,
        incidentsToday: 0,
        securityAlerts: 0
    });
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [sidebarCollapsedRaw, setSidebarCollapsedRaw] = useStoredValue('security-sidebar-collapsed', '0');
    const sidebarCollapsed = sidebarCollapsedRaw === '1';
    const [showCreateForm, setShowCreateForm] = useState(false);

    const supabase = createClient();

    useEffect(() => {
        if (propertyId) {
            fetchPropertyDetails();
            fetchUserRole();
            fetchKPIStats();
        }
    }, [propertyId, user?.id]);

    // Restore tab from URL and handle back navigation
    useEffect(() => {
        const tab = searchParams.get('tab');
        if (tab && VALID_SECURITY_TABS.includes(tab as Tab)) {
            setActiveTab(tab as Tab);
        }
    }, [searchParams]);

    // Robust Scroll Restoration (User Implementation)
    useEffect(() => {
        // We restore scroll when the tab is 'requests' and we're not loading
        if (activeTab === 'requests' && !isLoading) {
            const ticketId = sessionStorage.getItem("lastTicketId");
            const savedScrollY = sessionStorage.getItem("scrollY");

            if (ticketId || savedScrollY) {
                const scrollContainer = document.getElementById('main-scroll-container');
                let retryCount = 0;
                const maxRetries = 10; // Keeping robust retry logic for reliability

                const attemptRestoration = () => {
                    const container = scrollContainer || window;
                    
                    if (container instanceof HTMLElement) {
                        container.style.setProperty('scroll-behavior', 'auto', 'important');
                    }

                    // Priority 1: Restore using ticketId (as requested)
                    if (ticketId) {
                        const el = document.getElementById(`ticket-${ticketId}`);
                        if (el) {
                            el.scrollIntoView({
                                behavior: "auto",
                                block: "center"
                            });
                            
                            // Successful restoration
                            sessionStorage.removeItem("lastTicketId");
                            sessionStorage.removeItem("scrollY");
                            
                            if (container instanceof HTMLElement) {
                                setTimeout(() => { container.style.scrollBehavior = ''; }, 100);
                            }
                            return;
                        }
                    }

                    // Priority 2: Fallback to exact pixel offset (scrollY)
                    if (savedScrollY) {
                        const targetY = parseInt(savedScrollY, 10);
                        const currentHeight = container instanceof HTMLElement ? container.scrollHeight : document.body.scrollHeight;
                        
                        if (currentHeight < targetY && retryCount < maxRetries) {
                            // Still growing...
                        } else {
                            container.scrollTo({ top: targetY, behavior: 'auto' });
                            sessionStorage.removeItem("scrollY");
                            sessionStorage.removeItem("lastTicketId");
                            
                            if (container instanceof HTMLElement) {
                                setTimeout(() => { container.style.scrollBehavior = ''; }, 100);
                            }
                            return;
                        }
                    }

                    // Retry logic
                    if (retryCount < maxRetries) {
                        retryCount++;
                        setTimeout(attemptRestoration, 50);
                    }
                };

                setTimeout(attemptRestoration, 60);
            }
        }
    }, [isLoading, activeTab, propertyId]);

    // Helper to change tab with URL persistence
    const handleTabChange = (tab: Tab) => {
        if (dashboardContent !== undefined) { navigateDashboard(tab); setSidebarOpen(false); return; }
        setActiveTab(tab);
        setSidebarOpen(false);
        const params = new URLSearchParams(window.location.search);
        params.set('tab', tab);
        router.replace(`${window.location.pathname}?${params.toString()}`, { scroll: false });
    };

    const fetchKPIStats = async () => {
        try {
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            // 1. Fetch Active Visitors (today + checked_in)
            const { count: activeCount } = await supabase
                .from('visitor_logs')
                .select('*', { count: 'exact', head: true })
                .eq('property_id', propertyId)
                .eq('status', 'checked_in')
                .gte('checkin_time', today.toISOString());

            // 2. Fetch Incidents Today (vms_tickets or tickets categorised as security)
            const { count: incidentCount } = await supabase
                .from('vms_tickets')
                .select('*', { count: 'exact', head: true })
                .eq('property_id', propertyId)
                .gte('created_at', today.toISOString());

            // 3. Fetch Security Alerts/Tickets from tickets table
            const { count: securityAlertsCount } = await supabase
                .from('tickets')
                .select('*', { count: 'exact', head: true })
                .eq('property_id', propertyId)
                .eq('category', 'security_incident') // Using specific category from issueDictionary
                .gte('created_at', today.toISOString());

            const stats = {
                activeVisitors: activeCount || 0,
                pendingClearances: 0, // Keep as 0 until clearance logic is implemented
                incidentsToday: incidentCount || 0,
                securityAlerts: securityAlertsCount || 0
            };
            setKpiStats(stats);
            setCachedData(`${cacheKeyPrefix}-kpis`, stats);
        } catch (err) {
            console.error('Error fetching KPI stats:', err);
        }
    };

    const fetchPropertyDetails = async () => {
        if (!property) {
            setIsLoading(true);
        }
        setErrorMsg('');
        
        try {
            const { data, error } = await supabase
                .from('properties')
                .select('*')
                .eq('id', propertyId)
                .maybeSingle();

            if (error || !data) {
                setErrorMsg('Property not found.');
            } else {
                setProperty(data);
                setCachedData(`${cacheKeyPrefix}-details`, data);
            }
        } catch (err) {
            setErrorMsg('Network error.');
        } finally {
            setIsLoading(false);
        }
    };

    const fetchUserRole = async () => {
        if (!user) return;
        const { data: member } = await supabase
            .from('property_memberships')
            .select('role')
            .eq('user_id', user.id)
            .eq('property_id', propertyId)
            .single();

        if (member) {
            setUserRole(member.role.replace('_', ' '));
        } else {
            // Check org membership if property not found
            const { data: orgMember } = await supabase
                .from('organization_memberships')
                .select('role')
                .eq('user_id', user.id)
                .single();
            if (orgMember) setUserRole(orgMember.role.replace('_', ' '));
        }
    };

    if (isLoading) return (
        <div className="min-h-screen flex items-center justify-center bg-background">
            <div className="flex flex-col items-center gap-4">
                <div className="w-12 h-12 border-4 border-muted border-t-foreground rounded-full animate-spin" />
                <p className="text-muted-foreground font-bold">Loading security dashboard...</p>
            </div>
        </div>
    );

    if (!property) return (
        <div className="p-10 text-center">
            <h2 className="text-xl font-bold text-red-600">Error Loading Dashboard</h2>
            <p className="text-muted-foreground mt-2">{errorMsg || 'Property not found.'}</p>
            <button onClick={() => router.back()} className="mt-4 text-foreground font-bold hover:underline">Go Back</button>
        </div>
    );

    // Header title, as before: the tab name, with Meeting Rooms and HR & Grievances spelled out.
    const TAB_TITLES: Record<Tab, string> = {
        overview: 'Overview', requests: 'Requests', checkinout: 'Check In / Out', visitors: 'Visitors', diesel: 'Diesel',
        checklist: 'Checklist', meeting_rooms: 'Meeting Rooms', settings: 'Settings', profile: 'Profile', grievance: 'HR & Grievances',
    };
    const tab = (id: Tab, label: string, group: ShellGroupId, icon: React.ComponentType<{ className?: string }>) =>
        ({ id, label, group, icon, active: activeTab === id, onSelect: () => handleTabChange(id) });

    return (
        <div className="min-h-screen bg-white flex font-inter text-text-primary">
            {/* Sidebar: the unified app shell (owner 2026-11-30). The old "Actions Guide" SOS button only showed an
                alert() and broadcast nothing, so it is not carried over. */}
            <AppSidebar
                caption="Security Portal"
                ariaLabel="Security portal"
                quickActions={[
                    { id: 'report', label: 'Report', icon: Plus, title: 'New Request', onSelect: () => handleTabChange('requests') },
                    { id: 'gate', label: 'Gate', icon: LogIn, title: 'Check In/Out', onSelect: () => handleTabChange('checkinout') },
                    { id: 'vms', label: 'VMS', icon: UsersRound, title: 'View Visitors', onSelect: () => handleTabChange('visitors') },
                ]}
                items={[
                    tab('overview', 'Dashboard', 'home', LayoutDashboard),
                    tab('requests', 'Requests', 'work', Ticket),
                    tab('checkinout', 'Check In / Out', 'ops', LogIn),
                    tab('visitors', 'Visitor Registry', 'ops', UsersRound),
                    tab('checklist', 'Checklists', 'ops', ClipboardCheck),
                    tab('meeting_rooms', 'Meeting Rooms', 'ops', CalendarDays),
                    tab('diesel', 'Diesel Logger', 'util', Fuel),
                    { id: 'petty-cash', label: 'Petty Cash', group: 'fin', icon: Wallet, render: ({ rail, onNavigate }: { rail: boolean; onNavigate: () => void }) => <PettyCashNavLink shell rail={rail} onNavigate={onNavigate} /> },
                    { id: 'reimbursements', label: 'Reimbursements', group: 'fin', icon: Wallet, render: ({ rail, onNavigate }: { rail: boolean; onNavigate: () => void }) => <ReimbursementsNavLink shell rail={rail} onNavigate={onNavigate} /> },
                    { id: 'hiring-requests', label: 'Hiring requests', group: 'people', icon: Briefcase, render: ({ rail, onNavigate }: { rail: boolean; onNavigate: () => void }) => <HiringRequestsNavLink shell rail={rail} onNavigate={onNavigate} /> },
                    tab('grievance', 'My Grievances', 'people', ShieldCheck),
                ]}
                accountItems={[
                    { id: 'settings', label: 'Settings', icon: Settings, active: activeTab === 'settings', onSelect: () => handleTabChange('settings') },
                    { id: 'profile', label: 'Profile', icon: UserCircle, active: activeTab === 'profile', onSelect: () => handleTabChange('profile') },
                    { id: 'feedback', label: 'Feedback / Bug', icon: MessageSquarePlus, onSelect: () => setShowFeedbackModal(true) },
                ]}
                user={{ name: user?.user_metadata?.full_name || 'Security Officer', detail: user?.email }}
                onSignOut={() => setShowSignOutModal(true)}
                collapsed={sidebarCollapsed}
                onToggleCollapsed={() => setSidebarCollapsedRaw(sidebarCollapsed ? '0' : '1')}
                mobileOpen={sidebarOpen}
                onMobileClose={() => setSidebarOpen(false)}
            />

            {/* Main Content */}
            <main id="main-scroll-container" className={`flex-1 min-w-0 flex flex-col bg-white relative overflow-y-auto transition-[margin] duration-300 ${sidebarCollapsed ? 'lg:ml-20' : 'lg:ml-72'}`}>

                {/* Header: the unified app shell's top bar (owner 2026-11-30) */}
                <AppHeader
                    title={TAB_TITLES[activeTab] ?? 'Security Portal'}
                    subtitle={activeTab === 'overview' ? 'Security Monitoring Hub' : undefined}
                    onOpenMenu={() => setSidebarOpen(true)}
                    actions={
                        <button
                            type="button"
                            onClick={() => handleTabChange('grievance')}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all border shadow-xs ${activeTab === 'grievance'
                                ? 'bg-primary text-text-inverse border-primary'
                                : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border-emerald-200'
                            }`}
                            title="Raise HR Request / Grievance"
                        >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>Raise Grievance</span>
                        </button>
                    }
                    user={{ name: user?.user_metadata?.full_name || user?.email || 'Security Officer' }}
                    onProfile={() => handleTabChange('profile')}
                    onSettings={() => handleTabChange('settings')}
                    onFeedback={() => setShowFeedbackModal(true)}
                    onSignOut={() => setShowSignOutModal(true)}
                />
                {dashboardContent ?? (<>


                <div className="flex-1 p-2 sm:p-4 md:p-8 lg:p-12 pt-6">
                    <AnimatePresence mode="wait">
                        <motion.div
                            key={activeTab}
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                        >
                            {activeTab === 'overview' && <OverviewTab stats={kpiStats} />}
                            {activeTab === 'requests' && property && user && (
                                <>
                                    <TicketsView
                                        propertyId={property.id}
                                        onNewRequest={() => setShowCreateForm(true)}
                                    />
                                    {showCreateForm && (
                                        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                                            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto relative">
                                                <button
                                                    onClick={() => setShowCreateForm(false)}
                                                    className="absolute top-4 right-4 p-2 rounded-lg hover:bg-slate-100 transition-colors z-10"
                                                >
                                                    <X className="w-5 h-5 text-slate-500" />
                                                </button>
                                                <TenantTicketingDashboard
                                                    propertyId={property.id}
                                                    organizationId={property.organization_id || ''}
                                                    user={{ id: user.id, full_name: user.user_metadata?.full_name || 'Security' }}
                                                    propertyName={property.name}
                                                    isStaff={true}
                                                />
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                            {activeTab === 'checkinout' && property && (
                                <div className="flex-1 w-full flex flex-col items-center">
                                    <VMSKiosk propertyId={propertyId} propertyName={property.name} />
                                </div>
                            )}
                            {activeTab === 'visitors' && <VMSAdminDashboard propertyId={propertyId} />}
                            {activeTab === 'diesel' && <DieselStaffDashboard />}
                            {activeTab === 'checklist' && property && (
                                <SOPDashboard propertyId={property.id} />
                            )}
                            {activeTab === 'meeting_rooms' && property && user && (
                                <div className="bg-white rounded-3xl border border-border p-6 shadow-sm">
                                    <TenantRoomBooking propertyId={property.id} user={user} hideHeader={true} />
                                </div>
                            )}
                            {activeTab === 'grievance' && (
                                <HRTicketsContent orgId={property?.organization_id || membership?.org_id || membership?.organization_id || (user as any)?.organization_id || user?.user_metadata?.organization_id || '211e1330-ad83-446d-941f-dcea48396798'} />
                            )}
                            {activeTab === 'settings' && <SettingsView />}
                            {activeTab === 'profile' && (
                                <div className="flex justify-center items-start py-8">
                                    <div className="bg-white border border-slate-100 rounded-3xl shadow-lg w-full max-w-md overflow-hidden">
                                        {/* Card Header with Autopilot Logo */}
                                        <div className="bg-gradient-to-br from-slate-900 to-slate-800 p-8 flex flex-col items-center">
                                            {/* Autopilot Logo */}
                                            <div className="flex items-center justify-center mb-6">
                                                <img
                                                    src="/autopilot-logo-new.png"
                                                    alt="Autopilot Logo"
                                                    className="h-10 w-auto object-contain invert mix-blend-screen"
                                                />
                                            </div>

                                            {/* User Avatar */}
                                            <div className="w-24 h-24 bg-white/10 rounded-full flex items-center justify-center border-4 border-white/20 mb-4 overflow-hidden">
                                                {user?.user_metadata?.user_photo_url || user?.user_metadata?.avatar_url ? (
                                                    <Image
                                                        src={user.user_metadata.user_photo_url || user.user_metadata.avatar_url}
                                                        alt="Profile"
                                                        width={96}
                                                        height={96}
                                                        className="w-full h-full object-cover"
                                                    />
                                                ) : (
                                                    <span className="text-4xl font-black text-white">
                                                        {user?.user_metadata?.full_name?.[0]?.toUpperCase() || user?.email?.[0]?.toUpperCase() || 'U'}
                                                    </span>
                                                )}
                                            </div>

                                            {/* Role Badge */}
                                            <span className="px-4 py-1.5 bg-primary text-text-inverse rounded-full text-xs font-black uppercase tracking-wider">
                                                {userRole}
                                            </span>
                                        </div>

                                        {/* Card Body with User Info */}
                                        <div className="p-8 space-y-6">
                                            <div className="space-y-4">
                                                <div className="flex justify-between items-center py-3 border-b border-slate-100">
                                                    <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Full Name</span>
                                                    <span className="text-sm font-bold text-slate-900">
                                                        {user?.user_metadata?.full_name || 'Not Set'}
                                                    </span>
                                                </div>

                                                <div className="flex justify-between items-center py-3 border-b border-slate-100">
                                                    <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Phone</span>
                                                    <span className="text-sm font-bold text-slate-900">
                                                        {user?.user_metadata?.phone || 'Not Set'}
                                                    </span>
                                                </div>

                                                <div className="flex justify-between items-center py-3 border-b border-slate-100">
                                                    <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Email</span>
                                                    <span className="text-sm font-medium text-slate-700">
                                                        {user?.email || 'Not Set'}
                                                    </span>
                                                </div>

                                                <div className="flex justify-between items-center py-3 border-b border-slate-100">
                                                    <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Property</span>
                                                    <span className="text-sm font-bold text-slate-900">
                                                        {property?.name || 'Not Assigned'}
                                                    </span>
                                                </div>

                                                <div className="flex justify-between items-center py-3">
                                                    <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Work Email</span>
                                                    <span className="text-xs font-medium text-primary">
                                                        {user?.email}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </motion.div>
                    </AnimatePresence>
                </div>

                </>)}
</main>

            <SignOutModal
                isOpen={showSignOutModal}
                onClose={() => setShowSignOutModal(false)}
                onConfirm={signOut}
            />
            <FeedbackModal isOpen={showFeedbackModal} onClose={() => setShowFeedbackModal(false)} />
        </div>
    );
};

const OverviewTab = ({ stats }: { stats: any }) => (
    <div className="space-y-8">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {[
                { label: 'Active Visitors', value: stats.activeVisitors.toString(), icon: UsersRound, color: 'text-primary', bg: 'bg-primary/10' },
                { label: 'Pending Clearances', value: stats.pendingClearances.toString(), icon: Clock, color: 'text-secondary', bg: 'bg-secondary/10' },
                { label: 'Incidents Today', value: stats.incidentsToday.toString(), icon: AlertCircle, color: 'text-emerald-600', bg: 'bg-emerald-50' },
                { label: 'Security Alerts', value: stats.securityAlerts.toString(), icon: AlertCircle, color: 'text-rose-600', bg: 'bg-rose-50' },
            ].map((stat, i) => (
                <div key={i} className="bg-card p-6 rounded-3xl border border-border shadow-sm">
                    <div className={`w-12 h-12 ${stat.bg} ${stat.color} rounded-2xl flex items-center justify-center mb-4 transition-transform hover:scale-110`}>
                        <stat.icon className="w-6 h-6" />
                    </div>
                    <p className="text-text-secondary text-sm font-bold uppercase tracking-widest text-[10px] opacity-60 mb-1">{stat.label}</p>
                    <h3 className="text-3xl font-black text-text-primary">{stat.value}</h3>
                </div>
            ))}
        </div>
    </div>
);

export default SecurityDashboard;
