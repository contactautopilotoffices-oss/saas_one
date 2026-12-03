'use client';
import { useDashboardContent } from '@/frontend/components/layout/DashboardContentSlot';
import PettyCashNavLink from '@/frontend/components/pettyCash/PettyCashNavLink';
import ReimbursementsNavLink from '@/frontend/components/reimbursements/ReimbursementsNavLink';
import HiringRequestsNavLink from '@/frontend/components/recruitment/HiringRequestsNavLink';

import React, { useState, useEffect } from 'react';
import {
    LayoutDashboard, Ticket, Clock, CheckCircle2, AlertCircle, Plus,
    Settings, Search, UserCircle, Coffee, Fuel, UsersRound,
    ClipboardList, FolderKanban, Moon, Sun, ChevronRight, RefreshCw, Cog, X,
    AlertOctagon, BarChart3, FileText, Camera, Pencil, Loader2, Zap, Activity, Filter, Calendar, Package, Scan, Droplets
    ,
    MessageSquarePlus, ShieldCheck, Wrench, Wallet, Briefcase
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { createClient } from '@/frontend/utils/supabase/client';
import { useAuth } from '@/frontend/context/AuthContext';
import { useDataCache } from '@/frontend/context/DataCacheContext';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import SignOutModal from '@/frontend/components/ui/SignOutModal';
import Image from 'next/image';
import { useTheme } from '@/frontend/context/ThemeContext';
import { ShiftToast } from '@/frontend/components/mst/ShiftStatus';
import { checkInResolver } from '@/frontend/utils/resolver';
import NavbarShiftStatus from '@/frontend/components/mst/NavbarShiftStatus';
import TicketCard, { TICKET_GRID_CLASS } from '@/frontend/components/shared/TicketCard';
import AppSidebar from '@/frontend/components/layout/shell/AppSidebar';
import AppHeader from '@/frontend/components/layout/shell/AppHeader';
import type { ShellGroupId } from '@/frontend/components/layout/shell/shellLook';
import { useStoredValue } from '@/frontend/components/layout/shell/useStoredValue';
import StockMovementModal from '@/frontend/components/stock/StockMovementModal';
import dynamic from 'next/dynamic';
import type { QRScanResult } from '@/frontend/components/shared/UniversalQRScannerModal';
const UniversalQRScannerModal = dynamic(() => import('@/frontend/components/shared/UniversalQRScannerModal'), { ssr: false });

import FeedbackModal from '@/frontend/components/ui/FeedbackModal';
import { usePreloadTabs } from '@/frontend/lib/dashboard/preloadTabs';
import TabLoading from './TabLoading';

const HRTicketsContent = dynamic(() => import('@/frontend/components/hr/HRTicketsContent'), { loading: TabLoading });
const DieselStaffDashboard = dynamic(() => import('@/frontend/components/diesel/DieselStaffDashboard'), { loading: TabLoading });
const ElectricityStaffDashboard = dynamic(() => import('@/frontend/components/electricity/ElectricityStaffDashboard'), { loading: TabLoading });
const VMSAdminDashboard = dynamic(() => import('@/frontend/components/vms/VMSAdminDashboard'), { loading: TabLoading });
const TenantTicketingDashboard = dynamic(() => import('@/frontend/components/tickets/TenantTicketingDashboard'), { loading: TabLoading });
const TicketCreateModal = dynamic(() => import('@/frontend/components/tickets/TicketCreateModal'), { loading: () => null });
const SettingsView = dynamic(() => import('./SettingsView'), { loading: TabLoading });
const TicketFlowMap = dynamic(() => import('@/frontend/components/ops/TicketFlowMap'), { loading: TabLoading });
const SOPDashboard = dynamic(() => import('@/frontend/components/sop/SOPDashboard'), { loading: TabLoading });
const AssetsModule = dynamic(() => import('@/frontend/components/assets/AssetsModule'), { loading: TabLoading });
const GuestExperienceDashboard = dynamic(() => import('@/frontend/components/guest-experience/GuestExperienceDashboard'), { loading: TabLoading });
const AdminRoomManager = dynamic(() => import('@/frontend/components/meeting-rooms/AdminRoomManager'), { loading: TabLoading });
const StockDashboard = dynamic(() => import('@/frontend/components/stock/StockDashboard'), { loading: TabLoading });
const WaterDashboard = dynamic(() => import('@/frontend/components/water/WaterDashboard').then(m => m.WaterDashboard), { loading: TabLoading });
const PPMCalendar = dynamic(() => import('@/frontend/components/ppm/PPMCalendar'), { loading: TabLoading });

// Tabs live in their own files so the dashboard opens faster; once it is on screen they are downloaded quietly in
// the background (usePreloadTabs), so opening a tab shows no extra spinner (performance plan Phase 1).
const TAB_PRELOADS = [
    () => import('@/frontend/components/hr/HRTicketsContent'),
    () => import('@/frontend/components/diesel/DieselStaffDashboard'),
    () => import('@/frontend/components/electricity/ElectricityStaffDashboard'),
    () => import('@/frontend/components/vms/VMSAdminDashboard'),
    () => import('@/frontend/components/tickets/TenantTicketingDashboard'),
    () => import('./SettingsView'),
    () => import('@/frontend/components/ops/TicketFlowMap'),
    () => import('@/frontend/components/sop/SOPDashboard'),
    () => import('@/frontend/components/ppm/PPMCalendar'),
    () => import('@/frontend/components/assets/AssetsModule'),
    () => import('@/frontend/components/guest-experience/GuestExperienceDashboard'),
    () => import('@/frontend/components/meeting-rooms/AdminRoomManager'),
    () => import('@/frontend/components/stock/StockDashboard'),
    () => import('@/frontend/components/water/WaterDashboard'),
];

// Types
type Tab = 'dashboard' | 'requests' | 'guest_experience' | 'create_request' | 'visitors' | 'rooms' | 'diesel' | 'electricity' | 'stock' | 'checklist' | 'settings' | 'profile' | 'flow-map' | 'water' | 'grievance' | 'assets' | 'ppm';

const VALID_STAFF_TABS: readonly Tab[] = [
    'dashboard', 'requests', 'guest_experience', 'create_request', 'visitors',
    'rooms', 'diesel', 'electricity', 'stock', 'checklist', 'settings',
    'profile', 'flow-map', 'water', 'grievance', 'assets', 'ppm'
] as const;

interface Property {
    id: string;
    name: string;
    code: string;
    address: string;
    organization_id: string;
}

interface TicketCreatorMembership {
    role: string;
    property_id: string;
}

interface Ticket {
    id: string;
    ticket_number: string;
    title: string;
    description: string;
    status: string;
    priority: string;
    created_at: string;
    assigned_to?: string | null;
    assignee?: {
        full_name: string;
        email: string;
        user_photo_url?: string | null;
    } | null;
    photo_before_url?: string;
    raised_by?: string;
    internal?: boolean;
    property_id?: string;
    creator?: { property_memberships?: TicketCreatorMembership[] };
    ticket_escalation_logs?: {
        from_level: number;
        to_level: number | null;
        escalated_at: string;
        from_employee?: { full_name: string; user_photo_url?: string | null } | null;
        to_employee?: { full_name: string; user_photo_url?: string | null } | null
    }[];
    material_requests?: { id: string }[];
}



const StaffDashboard = () => {
    usePreloadTabs(TAB_PRELOADS);
    const { dashboardContent, dashboardPropertyId, navigateDashboard } = useDashboardContent();
    const { user, signOut, membership } = useAuth();
    const params = useParams();
    const router = useRouter();
    const propertyId = (params?.propertyId as string) || dashboardPropertyId;

    const searchParams = useSearchParams();
    const tabFromUrl = searchParams?.get('tab') as Tab;

    // State
    const [dashboardTab, setActiveTab] = useState<Tab>(() => {
        if (tabFromUrl && VALID_STAFF_TABS.includes(tabFromUrl)) return tabFromUrl;
        return 'dashboard';
    });
    const activeTab = dashboardContent !== undefined ? 'petty-cash' as Tab : dashboardTab;
    const [showCreateTicketModal, setShowCreateTicketModal] = useState(false);
    const [property, setProperty] = useState<Property | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [errorMsg, setErrorMsg] = useState('');
    const [showSignOutModal, setShowSignOutModal] = useState(false);
    const [showFeedbackModal, setShowFeedbackModal] = useState(false);
    const { theme, toggleTheme } = useTheme();
    const isDarkMode = theme === 'dark';
    const [userRole, setUserRole] = useState('Staff Professional');
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [sidebarCollapsedRaw, setSidebarCollapsedRaw] = useStoredValue('staff-sidebar-collapsed', '0');
    const sidebarCollapsed = sidebarCollapsedRaw === '1';
    const [searchQuery, setSearchQuery] = useState('');
    const { getCachedData, setCachedData, invalidateCache } = useDataCache();
    const cacheKeyPrefix = `staff-${propertyId}`;

    // Edit Modal State
    const [editingTicket, setEditingTicket] = useState<Ticket | null>(null);
    const [editTitle, setEditTitle] = useState('');
    const [editDescription, setEditDescription] = useState('');
    const [isUpdating, setIsUpdating] = useState(false);

    // Ticket State
    const [incomingTickets, setIncomingTickets] = useState<Ticket[]>([]);
    const [completedTickets, setCompletedTickets] = useState<Ticket[]>([]);
    const [isFetching, setIsFetching] = useState(false);
    const [ticketStats, setTicketStats] = useState({ total: 0, open: 0, closed: 0 });

    // Shift Tracking State
    const [isCheckedIn, setIsCheckedIn] = useState(false);
    const [isShiftInitialized, setIsShiftInitialized] = useState(false);
    const [isShiftLoading, setIsShiftLoading] = useState(false);
    const [toast, setToast] = useState<{ message: string, type: 'success' | 'error', visible: boolean }>({
        message: '',
        type: 'success',
        visible: false
    });
    const [requestFilter, setRequestFilter] = useState<'all' | 'active' | 'completed' | 'assigned_to_me' | 'completed_by_me' | 'raised_by_me'>(
        (searchParams.get('filter') as any) || 'all'
    );
    const [showScannerModal, setShowScannerModal] = useState(false);
    const [showUniversalScanner, setShowUniversalScanner] = useState(false);
    const [preSelectedStockItemId, setPreSelectedStockItemId] = useState<string | undefined>();

    const supabase = createClient();

    useEffect(() => {
        if (propertyId) {
            // Restore from cache for instant navigation (0ms)
            const cachedProperty = getCachedData(`${cacheKeyPrefix}-details`);
            const cachedTickets = getCachedData(`${cacheKeyPrefix}-tickets`);
            if (cachedProperty) setProperty(cachedProperty);
            if (cachedTickets) {
                setIncomingTickets(cachedTickets.incoming);
                setCompletedTickets(cachedTickets.completed);
                setIsLoading(false);
            }
            // Restore shift status from localStorage if available
            let savedShift: string | null = null;
            try {
                savedShift = localStorage.getItem(`shift-status-${user?.id || 'unknown'}-${propertyId}`);
            } catch { }
            if (savedShift !== null && !isShiftInitialized) {
                setIsCheckedIn(savedShift === 'true');
            }
            fetchTickets();
        }
    }, [propertyId]);

    // Listen for globally raised tickets to instantly display in incomingTickets without loading delay
    useEffect(() => {
        const handleCreated = (e: any) => {
            const newTicket = e?.detail?.ticket;
            const tempId = e?.detail?.tempId;
            if (newTicket && newTicket.id) {
                if (!newTicket.property_id || !propertyId || newTicket.property_id === propertyId) {
                    setIncomingTickets(prev => {
                        if (tempId && prev.some(t => t.id === tempId)) {
                            return prev.map(t => t.id === tempId ? { ...t, ...newTicket } : t);
                        }
                        if (prev.some(t => t.id === newTicket.id)) {
                            return prev.map(t => t.id === newTicket.id ? { ...t, ...newTicket } : t);
                        }
                        return [newTicket, ...prev];
                    });
                    setTicketStats(prev => ({
                        total: prev.total + 1,
                        open: prev.open + 1,
                        closed: prev.closed,
                    }));
                }
            }
        };

        window.addEventListener('ticket-created', handleCreated);
        window.addEventListener('request-created', handleCreated);
        return () => {
            window.removeEventListener('ticket-created', handleCreated);
            window.removeEventListener('request-created', handleCreated);
        };
    }, [propertyId]);

    // Restore tab from URL
    useEffect(() => {
        const tab = searchParams.get('tab');
        if (tab && VALID_STAFF_TABS.includes(tab as Tab)) {
            setActiveTab(tab as Tab);
        }
    }, [searchParams]);

    // Helper to change tab with URL persistence
    const handleTabChange = (tab: Tab, filter?: 'all' | 'active' | 'completed') => {
        if (dashboardContent !== undefined) { navigateDashboard(tab); setSidebarOpen(false); return; }
        if (tab === 'create_request') {
            setShowCreateTicketModal(true);
            setSidebarOpen(false);
            return;
        }
        setActiveTab(tab);
        if (filter) {
            setRequestFilter(filter);
        }
        setSidebarOpen(false);
        const url = new URL(window.location.href);
        url.searchParams.set('tab', tab);
        if (filter) {
            url.searchParams.set('filter', filter);
        } else {
            // Keep existing filter if it's there
            const currentFilter = searchParams.get('filter');
            if (currentFilter && tab === 'requests') {
                url.searchParams.set('filter', currentFilter);
            } else if (tab !== 'requests') {
                url.searchParams.delete('filter');
            }
        }
        window.history.pushState({}, '', url.toString());
    };

    const fetchCheckInStatus = async () => {
        if (!propertyId || !user?.id) return;
        try {
            const res = await fetch(`/api/staff/check-in?propertyId=${propertyId}`);
            if (res.ok) {
                const data = await res.json();
                setIsCheckedIn(data.isCheckedIn);
                setIsShiftInitialized(true);
                try {
                    localStorage.setItem(`shift-status-${user.id}-${propertyId}`, String(data.isCheckedIn));
                } catch { }
            }
        } catch (error) {
            console.error('Error fetching check-in status:', error);
        }
    };

    const handleShiftToggle = async () => {
        setIsShiftLoading(true);
        try {
            const action = isCheckedIn ? 'check-out' : 'check-in';
            const res = await fetch('/api/staff/check-in', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ propertyId, action })
            });

            if (res.ok) {
                const data = await res.json();
                setIsCheckedIn(data.isCheckedIn);
                try {
                    localStorage.setItem(`shift-status-${user?.id}-${propertyId}`, String(data.isCheckedIn));
                } catch { }
                showToast(data.message, 'success');
            } else {
                const err = await res.json();
                showToast(err.error || 'Failed to update status', 'error');
            }
        } catch (error) {
            console.error('Error toggling check-in:', error);
            showToast('An error occurred', 'error');
        } finally {
            setIsShiftLoading(false);
        }
    };

    const showToast = (message: string, type: 'success' | 'error') => {
        setToast({ message, type, visible: true });
        setTimeout(() => setToast(prev => ({ ...prev, visible: false })), 3000);
    };

    useEffect(() => {
        if (propertyId) {
            fetchPropertyDetails();
            fetchUserRole();
            if (user?.id) {
                fetchCheckInStatus();
                checkInResolver(user.id, propertyId);
            }
        }
    }, [propertyId, user?.id]);

    const fetchUserRole = async () => {
        if (!user) return;
        const { data: member } = await supabase
            .from('property_memberships')
            .select('role')
            .eq('user_id', user.id)
            .eq('property_id', propertyId)
            .single();

        if (member) {
            const formattedRole = member.role === 'tenant' ? 'Client' : member.role.replace('_', ' ');
            setUserRole(formattedRole);
        } else {
            // Check org membership if property not found
            const { data: orgMember } = await supabase
                .from('organization_memberships')
                .select('role')
                .eq('user_id', user.id)
                .single();
            if (orgMember) {
                const formattedRole = orgMember.role === 'tenant' ? 'Client' : orgMember.role.replace('_', ' ');
                setUserRole(formattedRole);
            }
        }
    };

    const fetchTickets = async () => {
        if (!user || !propertyId) return;
        if (incomingTickets.length === 0 && completedTickets.length === 0) {
            setIsFetching(true);
        }

        const [ticketsResult, { count: totalCount }, { count: closedCountResult }] = await Promise.all([supabase
            .from('tickets')
            .select(`
                *,
                assignee:users!assigned_to(id, full_name, email, user_photo_url),
                creator:users!raised_by(property_memberships!property_memberships_user_id_fkey(role, property_id)),
                ticket_escalation_logs(from_level, to_level, escalated_at, from_employee:users!from_employee_id(full_name, user_photo_url), to_employee:users!to_employee_id(full_name, user_photo_url)),
                material_requests(id)
            `)
            .eq('property_id', propertyId)
            .order('created_at', { ascending: false })
            .limit(10000),
        supabase.from('tickets').select('*', { count: 'exact', head: true }).eq('property_id', propertyId),
        supabase.from('tickets').select('*', { count: 'exact', head: true }).eq('property_id', propertyId).in('status', ['resolved', 'closed', 'pending_validation'])
        ]);
        const { data, error } = ticketsResult;









        if (error) {
            console.error('Error fetching tickets:', error);
        } else {
            // Active = all except resolved, closed, pending_validation
            const active = (data || []).filter((t: Ticket) => !['resolved', 'closed', 'pending_validation'].includes(t.status));
            // Completed = resolved, closed, AND pending_validation (closed tickets awaiting validation)
            const completed = (data || []).filter((t: Ticket) => ['resolved', 'closed', 'pending_validation'].includes(t.status));
            setIncomingTickets(active);
            setCompletedTickets(completed);

            const totalExact = totalCount || data?.length || 0;
            const closedExact = closedCountResult || completed.length;
            setTicketStats({ total: totalExact, open: totalExact - closedExact, closed: closedExact });
            setCachedData(`${cacheKeyPrefix}-tickets`, { incoming: active, completed });
        }
        setIsFetching(false);
    };

    const fetchPropertyDetails = async () => {
        setIsLoading(true);
        setErrorMsg('');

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
        setIsLoading(false);
    };



    const handleEditClick = (e: React.MouseEvent, ticket: Ticket) => {
        e.stopPropagation();
        setEditingTicket(ticket);
        setEditTitle(ticket.title);
        setEditDescription(ticket.description);
    };

    const handleUpdateTicket = async () => {
        if (!editingTicket || !editTitle.trim()) return;
        const targetId = editingTicket.id;
        const newTitle = editTitle;
        const newDesc = editDescription;

        // Instant optimistic update
        setIncomingTickets(prev => prev.map(t => t.id === targetId ? { ...t, title: newTitle, description: newDesc } : t));
        setEditingTicket(null);

        try {
            const res = await fetch(`/api/tickets/${targetId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title: newTitle,
                    description: newDesc
                })
            });

            if (!res.ok) {
                const data = await res.json();
                console.error(data.error || 'Failed to update ticket');
                fetchTickets();
            }
        } catch (error) {
            console.error('Update ticket error:', error);
            fetchTickets();
        }
    };

    const handleDelete = async (e: React.MouseEvent, ticketId: string) => {
        e.stopPropagation();
        if (!window.confirm('Are you sure you want to deactivate this request?')) return;

        // Instant optimistic delete
        setIncomingTickets(prev => prev.filter(t => t.id !== ticketId));
        setTicketStats(prev => ({
            ...prev,
            total: Math.max(0, prev.total - 1),
            open: Math.max(0, prev.open - 1)
        }));

        try {
            const res = await fetch(`/api/tickets/${ticketId}`, {
                method: 'DELETE'
            });

            if (!res.ok) {
                const data = await res.json();
                alert(data.error || 'Failed to delete ticket');
                fetchTickets();
            }
        } catch (error) {
            console.error('Delete ticket error:', error);
            alert('An error occurred while deleting the ticket');
            fetchTickets();
        }
    };


    if (isLoading) return (
        <div className="min-h-screen flex items-center justify-center bg-background">
            <div className="flex flex-col items-center gap-4">
                <div className="w-12 h-12 border-4 border-muted border-t-brand-orange rounded-full animate-spin" />
                <p className="text-muted-foreground font-medium">Loading staff dashboard...</p>
            </div>
        </div>
    );

    if (!property) return (
        <div className="min-h-screen bg-background flex items-center justify-center">
            <div className="text-center">
                <h2 className="text-xl font-bold text-red-400">Error Loading Dashboard</h2>
                <p className="text-muted-foreground mt-2">{errorMsg || 'Property not found.'}</p>
                <button onClick={() => router.back()} className="mt-4 text-brand-orange font-bold hover:underline">Go Back</button>
            </div>
        </div>
    );

    const TAB_LABELS: Partial<Record<Tab, string>> = {
        dashboard: 'Dashboard', requests: 'Requests', guest_experience: 'Client Support', create_request: 'New Request',
        'flow-map': 'Live Flow Map', visitors: 'Visitors', rooms: 'Meeting Rooms', diesel: 'Diesel Logger',
        electricity: 'Electricity Logger', water: 'Water Logger', stock: 'Stock Management', checklist: 'Checklists',
        ppm: 'PPM Calendar', assets: 'Assets', grievance: 'My Grievances', settings: 'Settings', profile: 'Profile',
    };
    const tab = (id: Tab, label: string, group: ShellGroupId, icon: React.ComponentType<{ className?: string }>) =>
        ({ id, label, group, icon, active: activeTab === id, onSelect: () => handleTabChange(id) });
    const userName = user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'User';

    return (
        <div className="min-h-screen bg-background flex font-inter text-text-primary">
            <FeedbackModal isOpen={showFeedbackModal} onClose={() => setShowFeedbackModal(false)} />

            {/* Sidebar: the unified app shell (owner 2026-11-30); its phone drawer replaces the old top slide-down */}
            <AppSidebar
                caption="Staff Portal"
                ariaLabel="Staff portal"
                quickActions={[
                    { id: 'new-request', label: 'New Request', icon: Plus, onSelect: () => setShowCreateTicketModal(true) },
                    { id: 'scanner', label: 'Scanner', icon: Scan, onSelect: () => setShowUniversalScanner(true) },
                ]}
                items={[
                    tab('dashboard', 'Dashboard', 'home', LayoutDashboard),
                    tab('requests', 'Requests', 'work', Ticket),
                    tab('guest_experience', 'Client Support', 'work', Ticket),
                    tab('flow-map', 'Live Flow Map', 'work', Activity),
                    tab('visitors', 'Visitors', 'ops', UsersRound),
                    tab('rooms', 'Meeting Rooms', 'ops', Calendar),
                    tab('stock', 'Stock Management', 'ops', Package),
                    tab('checklist', 'Checklists', 'ops', ClipboardList),
                    tab('ppm', 'PPM Calendar', 'ops', Calendar),
                    tab('assets', 'Assets', 'ops', Wrench),
                    tab('diesel', 'Diesel Logger', 'util', Fuel),
                    ...(canAccessElectricityLogger(userRole) ? [tab('electricity', 'Electricity Logger', 'util', Zap)] : []),
                    tab('water', 'Water Logger', 'util', Droplets),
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
                user={{ name: userName, detail: property.name }}
                onSignOut={() => setShowSignOutModal(true)}
                collapsed={sidebarCollapsed}
                onToggleCollapsed={() => setSidebarCollapsedRaw(sidebarCollapsed ? '0' : '1')}
                mobileOpen={sidebarOpen}
                onMobileClose={() => setSidebarOpen(false)}
            />

            {/* Main Content */}
            <div className={`flex-1 min-w-0 overflow-x-hidden flex flex-col bg-background relative transition-[margin] duration-300 ${sidebarCollapsed ? 'lg:ml-20' : 'lg:ml-72'}`}>
                {/* Header: the unified app shell's top bar (owner 2026-11-30) */}
                <AppHeader
                    title={TAB_LABELS[activeTab] ?? 'Staff Portal'}
                    onOpenMenu={() => setSidebarOpen(true)}
                    showPendingBell
                    actions={
                        // Shift Status
                        <NavbarShiftStatus
                            isCheckedIn={isCheckedIn}
                            isLoading={isShiftLoading}
                            onToggle={handleShiftToggle}
                        />
                    }
                    hideTitleOnMobile
                    user={{ name: userName }}
                    onProfile={() => handleTabChange('profile')}
                    onSettings={() => handleTabChange('settings')}
                    onFeedback={() => setShowFeedbackModal(true)}
                    onSignOut={() => setShowSignOutModal(true)}
                />

                {/* Page Content */}
                <main className={`flex-1 w-full min-h-0 overflow-y-auto overflow-x-hidden ${activeTab === 'checklist' || activeTab === 'ppm' ? 'p-0' : 'p-2 sm:p-4 md:p-6'} bg-slate-50/50`}>
                {dashboardContent ?? (<>


                    <AnimatePresence mode="wait">
                        <motion.div
                            key={activeTab}
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -10 }}
                            transition={{ duration: 0.2 }}
                        >
                            {activeTab === 'dashboard' && property && user && (
                                <DashboardTab
                                    tickets={incomingTickets.filter(t =>
                                        t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                        t.ticket_number.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                        t.description?.toLowerCase().includes(searchQuery.toLowerCase())
                                    )}
                                    completedTickets={completedTickets.filter(t =>
                                        t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                        t.ticket_number.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                        t.description?.toLowerCase().includes(searchQuery.toLowerCase())
                                    )}
                                    ticketStats={ticketStats}
                                    onTicketClick={(id) => router.push(`/tickets/${id}?from=${activeTab}`)}
                                    userId={user.id}
                                    isLoading={isLoading}
                                    propertyId={propertyId}
                                    propertyName={property.name}
                                    userName={user.user_metadata?.full_name || user.email?.split('@')[0] || 'Staff'}
                                    onSettingsClick={() => handleTabChange('settings')}
                                    onEditClick={handleEditClick}
                                    userRole={userRole}
                                    onFilterClick={(filter) => handleTabChange('requests', filter)}
                                />
                            )}
                            {activeTab === 'requests' && user && (
                                <RequestsTab
                                    activeTickets={incomingTickets.filter(t =>
                                        t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                        t.ticket_number.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                        t.description?.toLowerCase().includes(searchQuery.toLowerCase())
                                    )}
                                    completedTickets={completedTickets.filter(t =>
                                        t.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                        t.ticket_number.toLowerCase().includes(searchQuery.toLowerCase()) ||
                                        t.description?.toLowerCase().includes(searchQuery.toLowerCase())
                                    )}
                                    onTicketClick={(id) => router.push(`/tickets/${id}?from=${activeTab}`)}
                                    userId={user.id}
                                    isLoading={isLoading}
                                    propertyName={property?.name}
                                    userName={user.user_metadata?.full_name || user.email?.split('@')[0] || 'Staff'}
                                    onEditClick={handleEditClick}
                                    userRole={userRole}
                                    propertyId={propertyId}
                                    onTabChange={handleTabChange}
                                    filter={requestFilter}
                                    onNewRequest={() => setShowCreateTicketModal(true)}
                                    onFilterChange={(newFilter) => {
                                        setRequestFilter(newFilter);
                                        const url = new URL(window.location.href);
                                        url.searchParams.set('filter', newFilter);
                                        window.history.pushState({}, '', url.toString());
                                    }}
                                />
                            )}
                            {activeTab === 'create_request' && (
                                <div className="flex flex-col items-center justify-center p-8 sm:p-12 text-center bg-card border border-border rounded-2xl max-w-lg mx-auto my-8 space-y-4 shadow-sm">
                                    <div className="w-14 h-14 bg-primary/10 text-primary rounded-2xl flex items-center justify-center mx-auto">
                                        <Plus className="w-7 h-7" />
                                    </div>
                                    <h3 className="text-lg font-bold text-text-primary">Create New Service Request</h3>
                                    <p className="text-xs text-text-secondary">Open the ticket creation popup to quickly raise and assign requests without full page refresh.</p>
                                    <button
                                        onClick={() => setShowCreateTicketModal(true)}
                                        className="px-6 py-3 bg-primary text-text-inverse font-bold text-xs uppercase tracking-wider rounded-xl shadow-md hover:opacity-95 transition-all flex items-center gap-2"
                                    >
                                        <Plus className="w-4 h-4" /> Open Request Form
                                    </button>
                                </div>
                            )}
                            {activeTab === 'flow-map' && (
                                <TicketFlowMap propertyId={propertyId} />
                            )}
                            {activeTab === 'guest_experience' && propertyId && (
                                <GuestExperienceDashboard propertyId={propertyId} />
                            )}
                            {activeTab === 'visitors' && <VMSAdminDashboard propertyId={propertyId} />}
                            {activeTab === 'rooms' && property && user && <AdminRoomManager propertyId={property.id} user={user} />}
                            {activeTab === 'diesel' && <DieselStaffDashboard />}
                            {activeTab === 'electricity' && canAccessElectricityLogger(userRole) && (
                                property && <ElectricityStaffDashboard propertyId={property.id} isDark={isDarkMode} />
                            )}
                            {activeTab === 'water' && property && <WaterDashboard propertyId={property.id} />}
                            {activeTab === 'stock' && property && (
                                <StockDashboard
                                    propertyId={property.id}
                                    hideReports={true}
                                    initialItemId={searchParams.get('scanItem') ?? undefined}
                                />
                            )}
                            {activeTab === 'checklist' && property && (
                                <SOPDashboard propertyId={property.id} />
                            )}
                            {activeTab === 'ppm' && property && (
                                <PPMCalendar
                                    organizationId={property.organization_id || ''}
                                    propertyId={property.id}
                                    properties={[{ id: property.id, name: property.name }]}
                                    readOnly={false}
                                    allowUpload={false}
                                />
                            )}
                            {activeTab === 'assets' && property && (
                                <AssetsModule
                                    organizationId={property.organization_id}
                                    propertyId={property.id}
                                    propertyName={property.name}
                                    canManage={false}
                                />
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
                                                    <button
                                                        onClick={() => setShowUniversalScanner(true)}
                                                        className="w-full flex items-center justify-center gap-2 px-6 py-3 bg-primary text-white font-black text-[10px] uppercase tracking-widest rounded-xl hover:opacity-95 shadow-lg shadow-primary/20 transition-all mt-6"
                                                    >
                                                        <Scan className="w-4 h-4" />
                                                        Scan Stock Item
                                                    </button>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </motion.div>
                        </AnimatePresence>

                    </>)}
                </main>

                <StockMovementModal
                    isOpen={showScannerModal}
                    onClose={() => { setShowScannerModal(false); setPreSelectedStockItemId(undefined); }}
                    propertyId={propertyId}
                    preSelectedItemId={preSelectedStockItemId}
                    autoOpenScanner={!preSelectedStockItemId}
                    onSuccess={fetchTickets}
                />

                {showUniversalScanner && (
                    <UniversalQRScannerModal
                        title="Scanner"
                        onClose={() => setShowUniversalScanner(false)}
                        onResult={(result: QRScanResult) => {
                            setShowUniversalScanner(false);
                            if (result.type === 'checklist') {
                                router.push(`/checklist/${result.templateId}`);
                            } else if (result.type === 'stock') {
                                router.push(`/property/${propertyId}/staff?tab=stock&scanItem=${result.itemId}`);
                            } else if (result.type === 'barcode') {
                                router.push(`/property/${propertyId}/staff?tab=stock&scanItem=${result.value}`);
                            }
                        }}
                    />
                )}
            </div>

            <SignOutModal
                isOpen={showSignOutModal}
                onClose={() => setShowSignOutModal(false)}
                onConfirm={signOut}
            />
            {property && (
                <TicketCreateModal
                    isOpen={showCreateTicketModal}
                    onClose={() => setShowCreateTicketModal(false)}
                    propertyId={property.id}
                    organizationId={property.organization_id || ''}
                    showInternalToggle={true}
                    showCriticalToggle={false}
                    userRole={userRole}
                    onSuccess={(ticket) => {
                        fetchTickets();
                        invalidateCache('tickets-');
                        invalidateCache('spoc-dashboard-');
                        if (typeof window !== 'undefined') {
                            window.dispatchEvent(new CustomEvent('ticket-created', { detail: { ticket } }));
                            window.dispatchEvent(new CustomEvent('request-created', { detail: { ticket } }));
                        }
                    }}
                />
            )}
            <ShiftToast
                message={toast.message}
                type={toast.type}
                visible={toast.visible}
            />

            {/* Edit Ticket Modal */}
            <AnimatePresence>
                {editingTicket && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 bg-slate-900/40 backdrop-blur-md flex items-center justify-center z-[9998] p-4"
                    >
                        <motion.div
                            initial={{ scale: 0.95, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.95, opacity: 0 }}
                            className="bg-white/90 backdrop-blur-xl rounded-[2rem] w-full max-w-lg overflow-hidden shadow-2xl border border-white/20"
                        >
                            <div className="p-8 border-b border-border">
                                <div className="flex items-center justify-between mb-2">
                                    <h2 className="text-2xl font-display font-semibold text-slate-800">Edit Maintenance Request</h2>
                                    <button
                                        onClick={() => setEditingTicket(null)}
                                        className="p-2 hover:bg-muted rounded-full transition-smooth"
                                    >
                                        <X className="w-5 h-5 text-text-tertiary" />
                                    </button>
                                </div>
                                <p className="text-text-tertiary text-sm">Update the details of your service request.</p>
                            </div>

                            <div className="p-8 space-y-6">
                                <div className="space-y-2">
                                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest pl-1">Request Title</label>
                                    <input
                                        type="text"
                                        value={editTitle}
                                        onChange={(e) => setEditTitle(e.target.value)}
                                        className="w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl focus:outline-none focus:border-primary transition-all font-bold text-slate-700"
                                        placeholder="Brief summary of the issue"
                                    />
                                </div>

                                <div className="space-y-2">
                                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest pl-1">Detailed Description</label>
                                    <textarea
                                        value={editDescription}
                                        onChange={(e) => setEditDescription(e.target.value)}
                                        rows={4}
                                        className="w-full px-4 py-3 bg-slate-50 border border-slate-100 rounded-xl focus:outline-none focus:border-primary transition-all font-medium text-slate-600 resize-none"
                                        placeholder="Please provide more details about your request..."
                                    />
                                </div>
                            </div>

                            <div className="p-8 bg-slate-50 flex gap-4">
                                <button
                                    onClick={() => setEditingTicket(null)}
                                    className="flex-1 px-6 py-3 border border-slate-200 text-slate-600 font-black text-[10px] uppercase tracking-widest rounded-xl hover:bg-white transition-all"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={handleUpdateTicket}
                                    disabled={isUpdating || !editTitle.trim()}
                                    className="flex-1 px-6 py-3 bg-primary text-white font-black text-[10px] uppercase tracking-widest rounded-xl hover:opacity-95 shadow-lg shadow-primary/20 disabled:opacity-50 flex items-center justify-center gap-2"
                                >
                                    {isUpdating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Save Changes'}
                                </button>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

// Staff technical roles that can edit any request
const STAFF_TECHNICAL_ROLES = ['mst', 'technician', 'fe', 'se', 'bms_operator'];

// Roles that can access electricity logger (MST and Technician only)
const ELECTRICITY_LOGGER_ROLES = ['mst', 'technician'];

const isStaffTechnical = (role: string): boolean => {
    const normalizedRole = role.toLowerCase().replace(/\s+/g, '_');
    return STAFF_TECHNICAL_ROLES.includes(normalizedRole) || normalizedRole.includes('technical');
};

const canAccessElectricityLogger = (role: string): boolean => {
    const normalizedRole = role.toLowerCase().replace(/\s+/g, '_');
    return ELECTRICITY_LOGGER_ROLES.includes(normalizedRole) || normalizedRole.includes('staff') || normalizedRole.includes('mst') || normalizedRole.includes('security') || normalizedRole.includes('admin');
};

// Soft service roles should not see Inventory in staff sidebar
const isSoftServiceRole = (role: string): boolean => {
    const normalizedRole = role.toLowerCase().replace(/\s+/g, '_');
    return normalizedRole.includes('soft_service');
};

// Helper Sub-component for Ticket Row - DEPRECATED - Use shared/TicketCard

// Dashboard Tab
const DashboardTab = ({ tickets, completedTickets, ticketStats, onTicketClick, userId, isLoading, propertyId, propertyName, userName, onSettingsClick, onEditClick, onDeleteClick, userRole = '', onFilterClick }: { tickets: Ticket[], completedTickets: Ticket[], ticketStats: { total: number, open: number, closed: number }, onTicketClick: (id: string) => void, userId: string, isLoading: boolean, propertyId: string, propertyName?: string, userName?: string, onSettingsClick?: () => void, onEditClick?: (e: React.MouseEvent, t: Ticket) => void, onDeleteClick?: (e: React.MouseEvent, id: string) => void, userRole?: string, onFilterClick?: (filter: 'all' | 'active' | 'completed') => void }) => {
    const total = ticketStats.total;
    const openCount = ticketStats.open;
    const closedCount = ticketStats.closed;

    return (
        <div className="space-y-6">
            {/* Header */}
            <div>
                <h1 className="text-2xl font-bold text-text-primary">Staff Overview</h1>
                <p className="text-text-tertiary text-sm mt-1">{propertyName || 'Property'} • Staff: {userName}</p>
            </div>

            {/* Dashboard Section */}
            <div className="bg-card border border-border rounded-xl p-5 shadow-sm">
                <div className="mb-5">
                    <h2 className="text-base font-bold text-text-primary">Dashboard</h2>
                </div>

                {/* Work Orders Overview - Responsive Grid */}
                <div className="grid grid-cols-3 gap-2 sm:gap-3 mt-4">
                    <button
                        onClick={() => onFilterClick?.('all')}
                        className="bg-surface-elevated border border-border rounded-xl p-2 sm:p-4 text-center hover:bg-muted transition-all group overflow-hidden"
                    >
                        <p className="text-xl sm:text-3xl font-black text-text-primary group-hover:scale-105 transition-transform truncate px-1">{total}</p>
                        <p className="text-[10px] sm:text-xs font-bold text-text-tertiary uppercase tracking-wider mt-1 sm:mt-2">Total</p>
                    </button>
                    <button
                        onClick={() => onFilterClick?.('active')}
                        className="bg-surface-elevated border border-border rounded-xl p-2 sm:p-4 text-center hover:bg-muted transition-all group overflow-hidden"
                    >
                        <p className="text-xl sm:text-3xl font-black text-info group-hover:scale-105 transition-transform truncate px-1">{openCount}</p>
                        <p className="text-[10px] sm:text-xs font-bold text-text-tertiary uppercase tracking-wider mt-1 sm:mt-2">Open</p>
                    </button>
                    <button
                        onClick={() => onFilterClick?.('completed')}
                        className="bg-surface-elevated border border-border rounded-xl p-2 sm:p-4 text-center hover:bg-muted transition-all group overflow-hidden flex flex-col items-center justify-center"
                    >
                        <p className="text-xl sm:text-3xl font-black text-success group-hover:scale-105 transition-transform truncate px-1">{closedCount}</p>
                        <p className="text-[10px] sm:text-xs font-bold text-text-tertiary uppercase tracking-wider mt-1 sm:mt-2">Closed</p>
                    </button>
                </div>
            </div>

            {/* Property Requests */}
            <div className="space-y-4">
                <div className="mb-2">
                    <h2 className="text-base font-bold text-text-primary">Property Requests</h2>
                    <p className="text-xs text-text-tertiary">All requests for this property</p>
                </div>

                <div className={`${TICKET_GRID_CLASS} gap-6`}>
                    {isLoading ? (
                        [1, 2, 3].map(i => (
                            <div key={i} className="h-48 bg-surface-elevated border border-border rounded-2xl animate-pulse" />
                        ))
                    ) : tickets.length === 0 ? (
                        <div className="col-span-full py-12 flex flex-col items-center justify-center text-text-tertiary border-2 border-dashed border-border rounded-3xl">
                            <p className="font-bold text-sm">No requests found</p>
                        </div>
                    ) : (
                        [...tickets]
                            .sort((a, b) => {
                                // Priority sorting: My assignments first
                                if (a.assigned_to === userId && b.assigned_to !== userId) return -1;
                                if (a.assigned_to !== userId && b.assigned_to === userId) return 1;
                                return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
                            })
                            .slice(0, 9) // Show only top 9 recent
                            .map((ticket) => (
                                <TicketCard
                                    key={ticket.id}
                                    id={ticket.id}
                                    title={ticket.title}
                                    priority={ticket.priority?.toUpperCase() as any || 'MEDIUM'}
                                    status={
                                        ['closed', 'resolved'].includes(ticket.status) ? 'COMPLETED' :
                                            ticket.status === 'in_progress' ? 'IN_PROGRESS' :
                                                ticket.status === 'pending_validation' ? 'PENDING_VALIDATION' :
                                                    ticket.assigned_to === userId ? 'ASSIGNED' : // Explicit check for my assignment
                                                        ticket.assigned_to ? 'ASSIGNED' : 'OPEN'
                                    }
                                    ticketNumber={ticket.ticket_number}
                                    createdAt={ticket.created_at}
                                    resolvedAt={(ticket as any).resolved_at}
                                    updatedAt={(ticket as any).updated_at}
                                    assignedTo={ticket.assignee?.full_name}
                                    assigneePhotoUrl={(ticket.assignee as any)?.user_photo_url}
                                    photoUrl={ticket.photo_before_url}
                                    escalationChain={(() => { const logs = ticket.ticket_escalation_logs; if (!logs || logs.length === 0) return undefined; const sorted = [...logs].sort((a, b) => new Date(a.escalated_at).getTime() - new Date(b.escalated_at).getTime()); const chain: { name: string; avatar?: string | null }[] = []; sorted.forEach((log, i) => { if (i === 0 && log.from_employee?.full_name) chain.push({ name: log.from_employee.full_name, avatar: log.from_employee.user_photo_url }); if (log.to_employee?.full_name) chain.push({ name: log.to_employee.full_name, avatar: log.to_employee.user_photo_url }); }); return chain.length > 0 ? chain : undefined; })()}
                                    raisedByTenant={(ticket.creator?.property_memberships || []).some((m: TicketCreatorMembership) => m.property_id === ticket.property_id && ['tenant', 'super_tenant'].includes((m.role || '').toLowerCase()))}
                                    isInternal={Boolean(ticket.internal)}
                                    onClick={() => onTicketClick?.(ticket.id)}
                                    onEdit={onEditClick ? (e) => onEditClick(e, ticket) : undefined}
                                    onDelete={onDeleteClick ? (e) => onDeleteClick(e, ticket.id) : undefined}
                                    hasMaterialRequest={Boolean((ticket.material_requests?.length ?? 0) > 0)}
                                />
                            ))
                    )}
                </div>
            </div>
        </div>
    );
};



// Projects Tab
const ProjectsTab = () => (
    <div className="space-y-6">
        <h1 className="text-2xl font-bold text-text-primary">My Project Work</h1>
        <div className="bg-card border border-border rounded-xl p-12 text-center shadow-sm">
            <FolderKanban className="w-12 h-12 text-text-tertiary/40 mx-auto mb-3" />
            <p className="text-text-tertiary text-sm">No projects assigned to you</p>
        </div>
    </div>
);

// Requests Tab
const RequestsTab = ({ activeTickets = [], completedTickets = [], onTicketClick, userId, isLoading, propertyName, userName, onEditClick, onDeleteClick, userRole = '', propertyId, onTabChange, filter = 'all', onFilterChange, onNewRequest }: { activeTickets?: any[], completedTickets?: any[], onTicketClick?: (id: string) => void, userId: string, isLoading: boolean, propertyName?: string, userName?: string, onEditClick?: (e: React.MouseEvent, t: Ticket) => void, onDeleteClick?: (e: React.MouseEvent, id: string) => void, userRole?: string, propertyId?: string, onTabChange?: (tab: Tab) => void, filter?: 'all' | 'active' | 'completed' | 'assigned_to_me' | 'completed_by_me' | 'raised_by_me', onFilterChange?: (filter: any) => void, onNewRequest?: () => void }) => {

    const getFilteredTickets = () => {
        const uId = userId || '';
        switch (filter) {
            case 'raised_by_me':
                return [...activeTickets, ...completedTickets].filter(t =>
                    String(t.raised_by) === String(uId) ||
                    (t as any).creator?.id === uId
                );
            case 'assigned_to_me':
                return activeTickets.filter(t =>
                    String(t.assigned_to) === String(uId) ||
                    (t as any).assignee?.id === uId
                );
            case 'completed_by_me':
                return completedTickets.filter(t =>
                    String(t.assigned_to) === String(uId) ||
                    (t as any).assignee?.id === uId
                );
            case 'completed':
                return completedTickets;
            case 'active':
                return activeTickets;
            case 'all':
            default:
                // Shows all activity for the property
                return [...activeTickets, ...completedTickets];
        }
    };

    const filtered = getFilteredTickets();

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-text-primary">Requests</h1>
                    <p className="text-text-tertiary text-xs mt-1">Manage and track service requests</p>
                </div>

                <div className="flex flex-col sm:flex-row shadow-sm sm:shadow-none items-stretch sm:items-center gap-2 sm:gap-3 p-1 sm:p-0 bg-white sm:bg-transparent rounded-2xl border border-gray-100 sm:border-none">
                    <div className="flex items-center gap-2 bg-surface-elevated border border-border px-3 py-2 sm:py-1.5 rounded-xl">
                        <Filter className="w-3.5 h-3.5 text-text-tertiary shrink-0" />
                        <select
                            value={filter}
                            onChange={(e) => onFilterChange?.(e.target.value as any)}
                            className="bg-transparent text-xs font-bold text-text-secondary focus:outline-none cursor-pointer w-full"
                        >
                            <option value="all">All Property Requests</option>
                            <option value="active">All Active Requests</option>
                            <option value="assigned_to_me">Assigned To Me</option>
                            <option value="raised_by_me">Raised By Me</option>
                            <option value="completed">Completed ({completedTickets.length + completedTickets.filter(t => t.status === 'pending_validation').length})</option>
                            <option value="completed_by_me">Completed By Me</option>
                        </select>
                    </div>
                    {propertyId && onTabChange && (
                        <button
                            onClick={() => onTabChange('flow-map')}
                            className="flex items-center justify-center gap-2 px-4 py-2 bg-primary/10 text-primary text-xs font-bold rounded-xl border border-primary/20 hover:bg-primary/20 transition-all active:scale-[0.98]"
                        >
                            <Activity className="w-4 h-4" /> <span>Live Flow Map</span>
                        </button>
                    )}
                    {onNewRequest && (
                        <button
                            onClick={onNewRequest}
                            className="flex items-center justify-center gap-1.5 px-4 py-2 bg-primary text-text-inverse text-xs font-bold rounded-xl shadow-sm hover:opacity-95 transition-all active:scale-[0.98]"
                        >
                            <Plus className="w-4 h-4" /> <span>New Request</span>
                        </button>
                    )}
                </div>
            </div>

            {/* Content Area */}
            <div className="bg-card border border-border rounded-xl p-3 sm:p-5 shadow-sm min-h-[400px]">
                <div className="flex items-center justify-between mb-6 px-2">
                    <h2 className="text-sm font-bold text-text-secondary uppercase tracking-wider flex items-center gap-2">
                        {filter === 'completed' || filter === 'completed_by_me' ? <CheckCircle2 className="w-4 h-4 text-success" /> :
                            filter === 'assigned_to_me' ? <ClipboardList className="w-4 h-4 text-primary" /> :
                                filter === 'raised_by_me' ? <UserCircle className="w-4 h-4 text-primary" /> :
                                    filter === 'active' ? <Clock className="w-4 h-4 text-info" /> :
                                        <FolderKanban className="w-4 h-4 text-info" />
                        }
                        {filter === 'all' ? 'All Property Activity' :
                            filter === 'active' ? 'All Active Requests' :
                                filter === 'assigned_to_me' ? 'Assigned To Me' :
                                    filter === 'raised_by_me' ? 'Raised By Me' :
                                        filter === 'completed_by_me' ? 'Completed By Me' : 'All Completed Requests'}
                        <span className="ml-2 text-[10px] bg-muted px-2 py-0.5 rounded-full text-text-tertiary">{filtered.length}</span>
                    </h2>
                </div>

                {isLoading ? (
                    <div className="flex flex-col gap-3 py-4">
                        {[1, 2, 3, 4].map(i => (
                            <div key={i} className="h-24 bg-surface-elevated border border-border rounded-xl animate-pulse" />
                        ))}
                    </div>
                ) : filtered.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 text-center bg-muted/30 rounded-[2rem] border border-dashed border-border group">
                        <div className="w-16 h-16 bg-surface-elevated rounded-2xl flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                            {filter === 'completed' ? <CheckCircle2 className="w-8 h-8 text-text-tertiary/20" /> :
                                <Ticket className="w-8 h-8 text-text-tertiary/20" />
                            }
                        </div>
                        <p className="text-text-secondary font-bold">No matching records found</p>
                        <p className="text-text-tertiary text-xs mt-1">Try switching the filter to see more data.</p>
                    </div>
                ) : (
                    <div className={`${TICKET_GRID_CLASS} gap-4 sm:gap-6`}>
                        {filtered
                            .sort((a, b) => {
                                if (a.assigned_to === userId && b.assigned_to !== userId) return -1;
                                if (a.assigned_to !== userId && b.assigned_to === userId) return 1;
                                return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
                            })
                            .map((ticket) => (
                                <TicketCard
                                    key={ticket.id}
                                    id={ticket.id}
                                    title={ticket.title}
                                    priority={ticket.priority?.toUpperCase() as any || 'MEDIUM'}
                                    status={
                                        ['closed', 'resolved'].includes(ticket.status) ? 'COMPLETED' :
                                            ticket.status === 'in_progress' ? 'IN_PROGRESS' :
                                                ticket.status === 'pending_validation' ? 'PENDING_VALIDATION' :
                                                    ticket.assigned_to ? 'ASSIGNED' : 'OPEN'
                                    }
                                    ticketNumber={ticket.ticket_number}
                                    createdAt={ticket.created_at}
                                    resolvedAt={(ticket as any).resolved_at}
                                    updatedAt={(ticket as any).updated_at}
                                    assignedTo={ticket.assignee?.full_name}
                                    assigneePhotoUrl={(ticket.assignee as any)?.user_photo_url}
                                    photoUrl={ticket.photo_before_url}
                                    escalationChain={(() => { const logs = ticket.ticket_escalation_logs; if (!logs || logs.length === 0) return undefined; const sorted = [...logs].sort((a, b) => new Date(a.escalated_at).getTime() - new Date(b.escalated_at).getTime()); const chain: { name: string; avatar?: string | null }[] = []; sorted.forEach((log, i) => { if (i === 0 && log.from_employee?.full_name) chain.push({ name: log.from_employee.full_name, avatar: log.from_employee.user_photo_url }); if (log.to_employee?.full_name) chain.push({ name: log.to_employee.full_name, avatar: log.to_employee.user_photo_url }); }); return chain.length > 0 ? chain : undefined; })()}
                                    raisedByTenant={(ticket.creator?.property_memberships || []).some((m: TicketCreatorMembership) => m.property_id === ticket.property_id && ['tenant', 'super_tenant'].includes((m.role || '').toLowerCase()))}
                                    isInternal={Boolean(ticket.internal)}
                                    onClick={() => onTicketClick?.(ticket.id)}
                                    onEdit={onEditClick ? (e) => onEditClick(e, ticket) : undefined}
                                    onDelete={onDeleteClick ? (e) => onDeleteClick(e, ticket.id) : undefined}
                                    hasMaterialRequest={Boolean((ticket.material_requests?.length ?? 0) > 0)}
                                />
                            ))}
                    </div>
                )}
            </div>
        </div>
    );
};

// Tasks Tab (My Assignments)
const TasksTab = ({ tickets = [], onTicketClick, onEditClick }: { tickets: any[], onTicketClick: (id: string) => void, onEditClick?: (e: React.MouseEvent, t: Ticket) => void }) => {
    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-bold text-text-primary">My Tasks</h1>
                    <p className="text-text-tertiary text-xs mt-1">Work orders assigned to you</p>
                </div>
            </div>

            <div className="bg-card border border-border rounded-xl p-3 sm:p-5 shadow-sm min-h-[400px]">
                <div className="flex items-center justify-between mb-6 px-2">
                    <h2 className="text-sm font-bold text-text-secondary uppercase tracking-wider flex items-center gap-2">
                        <ClipboardList className="w-4 h-4 text-primary" />
                        My Active Tasks
                        <span className="ml-2 text-[10px] bg-muted px-2 py-0.5 rounded-full text-text-tertiary">{tickets.length}</span>
                    </h2>
                </div>

                {tickets.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-20 text-center bg-muted/30 rounded-[2rem] border border-dashed border-border group">
                        <div className="w-16 h-16 bg-surface-elevated rounded-2xl flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                            <CheckCircle2 className="w-8 h-8 text-text-tertiary/20" />
                        </div>
                        <p className="text-text-secondary font-bold">No tasks assigned</p>
                        <p className="text-text-tertiary text-xs mt-1">You're all caught up!</p>
                    </div>
                ) : (
                    <div className={`${TICKET_GRID_CLASS} gap-4 sm:gap-6`}>
                        {[...tickets]
                            .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()) // Oldest first for tasks
                            .map((ticket) => (
                                <TicketCard
                                    key={ticket.id}
                                    id={ticket.id}
                                    title={ticket.title}
                                    priority={ticket.priority?.toUpperCase() as any || 'MEDIUM'}
                                    status={ticket.status === 'in_progress' ? 'IN_PROGRESS' : 'ASSIGNED'}
                                    ticketNumber={ticket.ticket_number}
                                    createdAt={ticket.created_at}
                                    resolvedAt={(ticket as any).resolved_at}
                                    updatedAt={(ticket as any).updated_at}
                                    assignedTo="You"
                                    photoUrl={ticket.photo_before_url}
                                    raisedByTenant={(ticket.creator?.property_memberships || []).some((m: TicketCreatorMembership) => m.property_id === ticket.property_id && ['tenant', 'super_tenant'].includes((m.role || '').toLowerCase()))}
                                    isInternal={Boolean(ticket.internal)}
                                    onClick={() => onTicketClick?.(ticket.id)}
                                    onEdit={onEditClick ? (e) => onEditClick(e, ticket) : undefined}
                                    hasMaterialRequest={Boolean((ticket.material_requests?.length ?? 0) > 0)}
                                />
                            ))}
                    </div>
                )}
            </div>
        </div>
    );
};

// Visitors Tab
const VisitorsTab = () => (
    <div className="space-y-6">
        <h1 className="text-2xl font-bold text-text-primary">Visitors</h1>
        <div className="bg-card border border-border rounded-xl p-12 text-center shadow-sm">
            <UsersRound className="w-12 h-12 text-text-tertiary/40 mx-auto mb-3" />
            <p className="text-text-tertiary text-sm">Check-in and verify property visitors</p>
        </div>
    </div>
);

export default StaffDashboard;
