'use client';

import { resolveOrgDashboardTab, pushDashboardNavigation, type OrgDashboardTab } from '@/frontend/lib/dashboard/orgTabs';
import { useDashboardContent } from '@/frontend/components/layout/DashboardContentSlot';
import PettyCashNavLink from '@/frontend/components/pettyCash/PettyCashNavLink';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
    LayoutDashboard, Building2, Users, UserPlus, Ticket, Settings, UserCircle,
    Search, Plus, Filter, LogOut, ChevronRight, MapPin, Edit, Trash2, X, Check, UsersRound,
    Coffee, IndianRupee, FileDown, ChevronDown, Fuel, Menu, Upload, FileBarChart, Zap, Package, ClipboardCheck, Scan,
    Key, GitBranch, DoorOpen, MessageCircle, Send, Loader2, CalendarDays, Wrench, ShoppingCart, Sun, Moon, Droplets,
    TrendingUp, Smartphone, MessageSquarePlus, Bot, Gauge, Cpu, FolderLock, Layers, ShieldCheck, ClipboardList,
    FlaskConical, PhoneCall, AlertCircle, CheckCircle2, Clock, Calendar, Mic, BookOpen, FileCheck2, Target
} from 'lucide-react';
import SatejConsole from '@/frontend/components/satej/SatejConsole';
import { motion, AnimatePresence } from 'framer-motion';
import { createClient } from '@/frontend/utils/supabase/client';
import { useAuth } from '@/frontend/context/AuthContext';
import { useDataCache } from '@/frontend/context/DataCacheContext';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { HapticCard } from '@/frontend/components/ui/HapticCard';
import SignOutModal from '@/frontend/components/ui/SignOutModal';
import RequestsWorkspace, { RequestsNewButton, RequestsViewSwitcher, type RequestsView } from '@/frontend/components/tickets/RequestsWorkspace';
import NotificationBell from './NotificationBell';
import Image from 'next/image';
import { assetCaps } from '@/frontend/lib/assets/roles';
import type { QRScanResult } from '@/frontend/components/shared/UniversalQRScannerModal';

import CommandCenter from '@/frontend/components/dashboard/command-center/CommandCenter';
import AgentPulse from '@/frontend/components/agents/AgentPulse';
import type { ModuleKey } from '@/frontend/types/agentRuntime';
import dynamic from 'next/dynamic';
import { usePreloadTabs } from '@/frontend/lib/dashboard/preloadTabs';
import TabLoading from './TabLoading';

// Pop-ups stay mounted exactly as before (they open via isOpen); only their code moves out of this file, so the
// dashboard itself downloads sooner and they arrive right after it, before anyone clicks (performance plan Phase 8).
const InviteMemberModal = dynamic(() => import('./InviteMemberModal'), { loading: () => null });
const TicketCreateModal = dynamic(() => import('@/frontend/components/tickets/TicketCreateModal'), { loading: () => null });
const StockMovementModal = dynamic(() => import('@/frontend/components/stock/StockMovementModal'), { loading: () => null });
const HRTicketsContent = dynamic(() => import('@/frontend/components/hr/HRTicketsContent'), { loading: TabLoading });
const UserDirectory = dynamic(() => import('./UserDirectory'), { loading: TabLoading });
const SettingsView = dynamic(() => import('./SettingsView'), { loading: TabLoading });
const PettyCashDashboard = dynamic(() => import('@/frontend/components/pettyCash/PettyCashDashboard'), { loading: TabLoading });
const DieselAnalyticsDashboard = dynamic(() => import('../diesel/DieselAnalyticsDashboard'), { loading: TabLoading });
const DieselStaffDashboard = dynamic(() => import('../diesel/DieselStaffDashboard'), { loading: TabLoading });
const ElectricityAnalyticsDashboard = dynamic(() => import('../electricity/ElectricityAnalyticsDashboard'), { loading: TabLoading });
const ElectricityStaffDashboard = dynamic(() => import('../electricity/ElectricityStaffDashboard'), { loading: TabLoading });
const StockReportView = dynamic(() => import('@/frontend/components/stock/StockReportView'), { loading: TabLoading });
const SOPDashboard = dynamic(() => import('@/frontend/components/sop/SOPDashboard'), { loading: TabLoading });
const PropertyFeaturesModal = dynamic(() => import('./PropertyFeaturesModal'), { loading: () => null });
const EscalationHierarchyBuilder = dynamic(() => import('@/frontend/components/escalation/EscalationHierarchyBuilder'), { loading: TabLoading });
const AdminRoomManager = dynamic(() => import('@/frontend/components/meeting-rooms/AdminRoomManager'), { loading: TabLoading });
const PPMModule = dynamic(() => import('@/frontend/components/ppm/PPMModule'), { loading: TabLoading });
const AssetsModule = dynamic(() => import('@/frontend/components/assets/AssetsModule'), { loading: TabLoading });
const DocumentBank = dynamic(() => import('@/frontend/components/audit/DocumentBank'), { loading: TabLoading });
const MeetingsHome = dynamic(() => import('@/frontend/components/meetings/MeetingsHome'), { loading: TabLoading });
const MeetingAssistantTab = dynamic(() => import('@/frontend/components/task-manager/meetings/MeetingsTab'), { loading: TabLoading });
const WikiHome = dynamic(() => import('@/frontend/components/wiki/WikiHome'), { loading: TabLoading });
const VendorManagement = dynamic(() => import('@/frontend/components/vendors/VendorManagement'), { loading: TabLoading });
const ProcurementModule = dynamic(() => import('../procurement/ProcurementModule'), { loading: TabLoading });
const BountyInbox = dynamic(() => import('../aop/BountyInbox'), { loading: TabLoading });
const PoApprovals = dynamic(() => import('../approvals/PoApprovals'), { loading: TabLoading });
const VMSOrgVisitorDashboard = dynamic(() => import('@/frontend/components/vms/VMSOrgVisitorDashboard'), { loading: TabLoading });
const WaterAnalyticsDashboard = dynamic(() => import('@/frontend/components/water/WaterAnalyticsDashboard'), { loading: TabLoading });
const VendorManagementModal = dynamic(() => import('@/frontend/components/vendor/VendorManagementModal'), { loading: () => null });
const GuestExperienceDashboard = dynamic(() => import('@/frontend/components/guest-experience/GuestExperienceDashboard'), { loading: TabLoading });
const AITicketsDashboard = dynamic(() => import('@/frontend/components/ai-tickets/AITicketsDashboard'), { loading: TabLoading });
const TaskManagerSuperuserDashboard = dynamic(() => import('@/frontend/components/task-manager/TaskManagerSuperuserDashboard'), { loading: TabLoading });
const OrgProgressTracker = dynamic(() => import('@/frontend/components/org-efficiency/OrgProgressTracker'), { loading: TabLoading });
const OrgEfficiencyMeter = dynamic(() => import('@/frontend/components/org-efficiency/OrgEfficiencyMeter'), { loading: TabLoading });
const AgentConsole = dynamic(() => import('@/frontend/components/agents/AgentConsole'), { loading: TabLoading });
const RosterDashboard = dynamic(() => import('@/frontend/components/roster/RosterDashboard').then(m => m.RosterDashboard), { loading: TabLoading });
const WaterDashboard = dynamic(() => import('@/frontend/components/water/WaterDashboard').then(m => m.WaterDashboard), { loading: TabLoading });
const ImportReportsView = dynamic(() => import('@/frontend/components/snags').then(m => m.ImportReportsView), { loading: TabLoading });
const AppUsageReport = dynamic(() => import('@/frontend/components/dashboard/AppUsageReport'), { loading: TabLoading });
const PropertyOverviewReport = dynamic(() => import('@/frontend/components/reports/PropertyOverviewReport'), { loading: TabLoading });

// Tabs live in their own files so the dashboard opens faster; once it is on screen they are downloaded quietly in
// the background (usePreloadTabs), so opening a tab shows no extra spinner (performance plan Phase 1).
const TAB_PRELOADS = [
    () => import('@/frontend/components/hr/HRTicketsContent'),
    () => import('./UserDirectory'),
    () => import('../tickets/AdminSPOCDashboard'),
    () => import('./SettingsView'),
    () => import('../diesel/DieselAnalyticsDashboard'),
    () => import('../diesel/DieselStaffDashboard'),
    () => import('../electricity/ElectricityAnalyticsDashboard'),
    () => import('../electricity/ElectricityStaffDashboard'),
    () => import('@/frontend/components/stock/StockReportView'),
    () => import('@/frontend/components/sop/SOPDashboard'),
    () => import('./PropertyFeaturesModal'),
    () => import('@/frontend/components/escalation/EscalationHierarchyBuilder'),
    () => import('@/frontend/components/meeting-rooms/AdminRoomManager'),
    () => import('@/frontend/components/ppm/PPMModule'),
    () => import('@/frontend/components/assets/AssetsModule'),
    () => import('@/frontend/components/audit/DocumentBank'),
    () => import('@/frontend/components/vendors/VendorManagement'),
    () => import('../ops/TicketFlowMap'),
    () => import('../procurement/ProcurementModule'),
    () => import('@/frontend/components/vms/VMSOrgVisitorDashboard'),
    () => import('@/frontend/components/water/WaterAnalyticsDashboard'),
    () => import('@/frontend/components/vendor/VendorManagementModal'),
    () => import('@/frontend/components/guest-experience/GuestExperienceDashboard'),
    () => import('@/frontend/components/ai-tickets/AITicketsDashboard'),
    () => import('@/frontend/components/task-manager/TaskManagerSuperuserDashboard'),
    () => import('@/frontend/components/org-efficiency/OrgProgressTracker'),
    () => import('@/frontend/components/org-efficiency/OrgEfficiencyMeter'),
    () => import('@/frontend/components/agents/AgentConsole'),
    () => import('@/frontend/components/roster/RosterDashboard'),
    () => import('@/frontend/components/water/WaterDashboard'),
    () => import('@/frontend/components/snags'),
];

// Types
type Tab = OrgDashboardTab;

/**
 * AGENT PULSE MOUNTS — tab -> canonical module slug.
 *
 * `oem_agent_runs.module` is free text with no CHECK, so a strip mounted with a
 * slug nothing ever writes renders empty forever and reports no error. This map
 * is the only place a slug is typed in this file: `satisfies Partial<Record<Tab,
 * ModuleKey>>` makes both halves checked — an unknown tab name or a module slug
 * that is not in AGENT_MODULES (frontend/types/agentRuntime.ts, the one
 * canonical vocabulary) is a COMPILE ERROR, not a silently dead strip.
 */
const AGENT_PULSE_BY_TAB = {
    procurement: 'procurement',
    roster: 'roster',
    requests: 'tickets',
    reports: 'reports',
    diesel: 'diesel',
    electricity: 'electricity',
    checklist: 'sop',
    ppm: 'ppm',
    vendors: 'vendors',
} as const satisfies Partial<Record<Tab, ModuleKey>>;

interface Property {
    id: string;
    name: string;
    code: string;
    address: string;
    city?: string | null;
    image_url?: string;
    created_at: string;
    /** 'opex' = operational (default), 'capex' = CAPEX only. Missing until the migration is applied. */
    operation_type?: 'opex' | 'capex';
}

interface OrgUser {
    user_id: string;
    role?: string; // Org role
    is_active: boolean;
    user: {
        id: string;
        email: string;
        full_name: string;
    };
    propertyMemberships: {
        property_id: string;
        property_name?: string;
        role: string;
    }[];
}

interface Organization {
    id: string;
    name: string;
    code: string;
    logo_url?: string;
}

const OrgAdminDashboard = () => {
    usePreloadTabs(TAB_PRELOADS);
    const { dashboardContent, navigateDashboard } = useDashboardContent();
    const { user, signOut, membership } = useAuth();
    const routeParams = useParams();
    const router = useRouter();
    const searchParams = useSearchParams();
    const orgSlugOrId = (routeParams?.orgId as string) || membership?.org_id || '';

    const isOpsTabScope = ['ops_super_admin', 'ops super admin'].includes((membership?.org_role || '').toLowerCase());
    const dashboardTab = resolveOrgDashboardTab(searchParams.get('tab'), isOpsTabScope);
    const activeTab = dashboardContent !== undefined ? 'petty-cash' as Tab : dashboardTab;

    const [org, setOrg] = useState<Organization | null>(null);
    const [properties, setProperties] = useState<Property[]>([]);
    const [orgUsers, setOrgUsers] = useState<OrgUser[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [showCreatePropModal, setShowCreatePropModal] = useState(false);
    const [editingProperty, setEditingProperty] = useState<Property | null>(null);
    const [showUserModal, setShowUserModal] = useState(false);
    const [editingUser, setEditingUser] = useState<OrgUser | null>(null);
    const [showAddMemberModal, setShowAddMemberModal] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');
    const [showSignOutModal, setShowSignOutModal] = useState(false);
    const [showFeedbackModal, setShowFeedbackModal] = useState(false);
    const [showTicketCreateModal, setShowTicketCreateModal] = useState(false);
    const [selectedPropertyId, setSelectedPropertyId] = useState('all');
    const [isScannerModalOpen, setIsScannerModalOpen] = useState(false);
    const [openDropdown, setOpenDropdown] = useState<'prop' | 'checklist' | 'escalation' | 'rooms' | null>(null);
    const [checklistPropertyId, setChecklistPropertyId] = useState<string>('all');
    const [escalationPropertyId, setEscalationPropertyId] = useState<string>('all');
    const [roomsPropertyId, setRoomsPropertyId] = useState<string>('all');
    const [userRole, setUserRole] = useState<string>('User');
    const rawOrgRole = (membership?.org_role || userRole || '').toLowerCase();
    const isOpsSuperAdmin = rawOrgRole.includes('ops_super_admin') || rawOrgRole.includes('ops super admin');
    // Reports → App usage is for org super admins only (the API enforces the same rule).
    const isOrgSuperAdmin = rawOrgRole.includes('org_super_admin');
    // Owner 2026-10-29: the Super Admin's own Meeting Assistant. Kept mounted once opened, so switching tabs never stops a recording.
    const [assistantOpened, setAssistantOpened] = useState(false);
    if (activeTab === 'meeting_assistant' && isOrgSuperAdmin && !assistantOpened) setAssistantOpened(true);
    // Reports tab views: the property-wide overview (default), ticket import history, and App usage (org super admins).
    type ReportsView = 'overview' | 'imports' | 'app_usage';
    const reportParam = searchParams.get('report');
    const reportsView: ReportsView = reportParam === 'app_usage' && isOrgSuperAdmin ? 'app_usage' : reportParam === 'imports' ? 'imports' : 'overview';
    const setReportsView = (next: ReportsView) => {
        const params = new URLSearchParams(window.location.search);
        if (next === 'overview') params.delete('report');
        else params.set('report', next);
        router.replace(`${window.location.pathname}?${params.toString()}`, { scroll: false });
    };
    const [isSelectorOpen, setIsSelectorOpen] = useState(false); // Global toggle state
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [pendingStatusFilter, setPendingStatusFilter] = useState('all');
    const [requestsView, setRequestsView] = useState<'list' | 'board' | 'flow'>('list');
    // List / Board / Flow Map: same as the header switcher always did (state + ?view= in the address bar). Also used by
    // the List / Board switch the Requests tab shows below `lg` (owner 2026-11-15).
    const changeRequestsView = (view: RequestsView) => {
        setRequestsView(view);
        const url = new URL(window.location.href);
        url.searchParams.set('view', view);
        window.history.pushState({}, '', url.toString());
    };
    const [showFeaturesModal, setShowFeaturesModal] = useState(false);
    const [selectedPropertyForFeatures, setSelectedPropertyForFeatures] = useState<Property | null>(null);
    
    const { getCachedData, setCachedData, invalidateCache } = useDataCache();

    // Only restore subordinate filters. The validated URL owns the active tab.
    useEffect(() => {
        setPendingStatusFilter(searchParams.get('filter') || 'all');
        setSelectedPropertyId(searchParams.get('propertyId') || 'all');
        const view = searchParams.get('view');
        setRequestsView(view === 'board' || view === 'flow' ? view : 'list');
    }, [searchParams]);

    // Robust Unified Scroll Restoration for Org Admin
    useEffect(() => {
        // We restore scroll when the tab is 'requests' and we're not loading
        if (activeTab === 'requests' && !isLoading) {
            let savedScrollY: string | null = null;
            let lastTicketId: string | null = null;
            try {
                savedScrollY = sessionStorage.getItem(`orgScrollY-${org?.id}`);
                lastTicketId = sessionStorage.getItem(`orgLastTicketId-${org?.id}`);
            } catch {}

            if (savedScrollY || lastTicketId) {
                const scrollContainer = document.getElementById('main-scroll-container');
                let retryCount = 0;
                const maxRetries = 3;

                const attemptRestoration = () => {
                    const container = scrollContainer || window;
                    
                    // Set scroll behavior to auto to avoid smooth-scroll race conditions
                    if (container instanceof HTMLElement) {
                        container.style.scrollBehavior = 'auto';
                    }

                    // Priority 1: Scroll the specific ticket into center view
                    if (lastTicketId) {
                        const targetElement = document.getElementById(`ticket-${lastTicketId}`);
                        if (targetElement) {
                            targetElement.scrollIntoView({ behavior: 'auto', block: 'center' });
                            
                            // Cleanup only after success
                            try {
                                sessionStorage.removeItem(`orgLastTicketId-${org?.id}`);
                                sessionStorage.removeItem(`orgScrollY-${org?.id}`);
                            } catch {}
                            
                            if (container instanceof HTMLElement) {
                                setTimeout(() => { container.style.scrollBehavior = ''; }, 50);
                            }
                            return;
                        }
                    }

                    // Priority 2: Fallback to exact pixel offset
                    if (savedScrollY) {
                        container.scrollTo({
                            top: parseInt(savedScrollY, 10),
                            behavior: 'auto'
                        });
                        
                        try {
                            sessionStorage.removeItem(`orgScrollY-${org?.id}`);
                            sessionStorage.removeItem(`orgLastTicketId-${org?.id}`);
                        } catch {}
                        
                        if (container instanceof HTMLElement) {
                            setTimeout(() => { container.style.scrollBehavior = ''; }, 50);
                        }
                        return;
                    }

                    // Retry if prioritized element not found yet
                    if (retryCount < maxRetries) {
                        retryCount++;
                        requestAnimationFrame(() => setTimeout(attemptRestoration, 50));
                    }
                };

                // Start restoration cycle
                requestAnimationFrame(() => setTimeout(attemptRestoration, 50));
            }
        }
    }, [activeTab, isLoading, org?.id]);

    // Derived state
    const activeProperty = selectedPropertyId === 'all'
        ? null
        : properties.find(p => p.id === selectedPropertyId);

    // Property search state for dropdown
    const [propertySearchQuery, setPropertySearchQuery] = useState('');
    const propertySearchInputRef = useRef<HTMLInputElement>(null);

    // Auto-focus search input when property selector opens, reset on close
    useEffect(() => {
        if (isSelectorOpen) {
            setTimeout(() => propertySearchInputRef.current?.focus(), 50);
        } else {
            setPropertySearchQuery('');
        }
    }, [isSelectorOpen]);

    const filteredProperties = useMemo(() => {
        if (!propertySearchQuery.trim()) return properties;
        const q = propertySearchQuery.toLowerCase().trim();
        return properties.filter(p =>
            (p.name && p.name.toLowerCase().includes(q)) ||
            (p.code && p.code.toLowerCase().includes(q))
        );
    }, [properties, propertySearchQuery]);

    const showAllOption = !propertySearchQuery.trim() || 'all properties'.includes(propertySearchQuery.toLowerCase().trim());

    // Property selector pill + dropdown — shared between the per-tab header and the
    // Dashboard/Overview header, so both scope the same way and never drift apart.
    const renderPropertySelector = () => properties.length > 0 && (
        <div className="hidden lg:block relative">
            <button
                onClick={() => setIsSelectorOpen(!isSelectorOpen)}
                className="flex items-center gap-3 bg-surface-elevated border border-border rounded-xl px-4 py-2.5 hover:border-primary transition-all group min-w-[200px]"
            >
                <div className="w-6 h-6 rounded-lg bg-background flex items-center justify-center overflow-hidden">
                    {activeProperty && activeProperty.image_url ? (
                        <img src={activeProperty.image_url} alt="" className="w-full h-full object-cover" />
                    ) : (
                        <Building2 className="w-3.5 h-3.5 text-text-tertiary" />
                    )}
                </div>
                <span className="text-sm font-body font-medium text-text-primary flex-1 text-left">
                    {selectedPropertyId === 'all' ? 'All Properties' : activeProperty?.name}
                </span>
                <ChevronDown className={`w-4 h-4 text-text-tertiary transition-transform ${isSelectorOpen ? 'rotate-180' : ''}`} />
            </button>

            <AnimatePresence>
                {isSelectorOpen && (
                    <>
                        <div
                            className="fixed inset-0 z-[60]"
                            onClick={() => setIsSelectorOpen(false)}
                        />
                        <motion.div
                            initial={{ opacity: 0, y: 10, scale: 0.95 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 10, scale: 0.95 }}
                            className="absolute right-0 mt-2 w-80 bg-surface-elevated rounded-2xl shadow-2xl border border-border z-[70] overflow-hidden"
                        >
                            {/* Search Header */}
                            <div className="p-3 bg-surface-elevated border-b border-border space-y-2">
                                <div className="flex items-center justify-between px-1">
                                    <span className="text-[10px] font-black uppercase tracking-widest text-text-tertiary">Select Property</span>
                                    <span className="text-[10px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full">
                                        {properties.length} total
                                    </span>
                                </div>
                                <div className="relative">
                                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary" />
                                    <input
                                        ref={propertySearchInputRef}
                                        type="text"
                                        placeholder={`Search ${properties.length} properties...`}
                                        value={propertySearchQuery}
                                        onChange={(e) => setPropertySearchQuery(e.target.value)}
                                        className="w-full pl-8 pr-7 py-1.5 bg-background border border-border rounded-xl text-xs font-semibold text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
                                    />
                                    {propertySearchQuery && (
                                        <button
                                            type="button"
                                            onClick={() => setPropertySearchQuery('')}
                                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-tertiary hover:text-text-primary"
                                        >
                                            <X className="w-3 h-3" />
                                        </button>
                                    )}
                                </div>
                            </div>

                            {/* All Properties Option */}
                            {showAllOption && (
                                <div className="p-2 border-b border-border">
                                    <button
                                        onClick={() => { handlePropertyChange('all'); setIsSelectorOpen(false); }}
                                        className={`w-full flex items-center justify-between gap-3 p-2 rounded-xl transition-colors ${selectedPropertyId === 'all' ? 'bg-primary text-text-inverse' : 'text-text-secondary hover:bg-background'}`}
                                    >
                                        <div className="flex items-center gap-3">
                                            <div className="w-8 h-8 rounded-lg bg-background flex items-center justify-center">
                                                <LayoutDashboard className="w-4 h-4" />
                                            </div>
                                            <div className="text-left">
                                                <p className="text-xs font-black uppercase tracking-tight">All Properties</p>
                                                <p className="text-[10px] text-text-tertiary font-body font-medium">{properties.length} Locations</p>
                                            </div>
                                        </div>
                                        {selectedPropertyId === 'all' && (
                                            <div className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center mr-1">
                                                <Check className="w-3 h-3 text-text-inverse font-bold" />
                                            </div>
                                        )}
                                    </button>
                                </div>
                            )}

                            {/* Property List */}
                            <div className="max-h-72 overflow-y-auto p-2 space-y-1 custom-scrollbar">
                                {filteredProperties.length === 0 ? (
                                    <div className="p-4 text-center text-xs font-semibold text-text-tertiary">
                                        No properties match &quot;{propertySearchQuery}&quot;
                                    </div>
                                ) : (
                                    filteredProperties.map(prop => {
                                        const isSelected = selectedPropertyId === prop.id;
                                        return (
                                            <button
                                                key={prop.id}
                                                onClick={() => { handlePropertyChange(prop.id); setIsSelectorOpen(false); }}
                                                className={`w-full flex items-center justify-between gap-3 p-2 rounded-xl transition-colors ${isSelected ? 'bg-primary text-text-inverse' : 'text-text-secondary hover:bg-background'}`}
                                            >
                                                <div className="flex items-center gap-3 min-w-0">
                                                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center overflow-hidden flex-shrink-0 ${isSelected ? 'bg-white/20' : 'bg-background'}`}>
                                                        {prop.image_url ? (
                                                            <img src={prop.image_url} alt="" className="w-full h-full object-cover" />
                                                        ) : (
                                                            <Building2 className={`w-4 h-4 ${isSelected ? 'text-text-inverse' : 'text-text-tertiary'}`} />
                                                        )}
                                                    </div>
                                                    <div className="text-left overflow-hidden min-w-0">
                                                        <p className="text-xs font-black uppercase tracking-tight truncate">{prop.name}</p>
                                                        {prop.code && (
                                                            <p className={`text-[10px] font-bold uppercase tracking-widest ${isSelected ? 'text-text-inverse/80' : 'text-text-tertiary'}`}>{prop.code}</p>
                                                        )}
                                                    </div>
                                                </div>
                                                {isSelected && (
                                                    <div className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center mr-1 flex-shrink-0">
                                                        <Check className="w-3 h-3 text-text-inverse font-bold" />
                                                    </div>
                                                )}
                                            </button>
                                        );
                                    })
                                )}
                            </div>
                        </motion.div>
                    </>
                )}
            </AnimatePresence>
        </div>
    );

    const allPropertyIds = useMemo(() => properties.map(p => p.id), [properties]);

    const supabase = useMemo(() => createClient(), []);

    // Refs to prevent duplicate fetches
    const hasFetchedOrg = useRef(false);
    const hasFetchedProperties = useRef(false);

    const fetchUserRole = useCallback(async () => {
        if (!org || !user) return;

        const { data } = await supabase
            .from('organization_memberships')
            .select('role')
            .eq('organization_id', org.id)
            .eq('user_id', user.id)
            .single();

        if (data?.role) {
            // Format role for display (e.g., 'org_admin' -> 'Org Admin')
            const formattedRole = data.role.split('_').map((word: string) =>
                word.charAt(0).toUpperCase() + word.slice(1)
            ).join(' ');
            setUserRole(formattedRole);
        }
    }, [org, user, supabase]);

    const fetchOrgDetails = useCallback(async () => {
        // 1. Check cache first
        const cacheKey = `org-details-${orgSlugOrId}`;
        const cached = getCachedData(cacheKey);
        if (cached) {
            setOrg(cached);
            setIsLoading(false);
        } else {
            setIsLoading(true);
        }

        setErrorMsg('');

        if (!orgSlugOrId) {
            setIsLoading(false);
            return;
        }

        // 2. Decode URL param
        const decoded = decodeURIComponent(orgSlugOrId);

        // 2. Sanitize ID (Remove spaces/newlines that might have crept in)
        const cleanId = decoded.trim().replace(/\s+/g, '');
        if (!cleanId) {
            setIsLoading(false);
            return;
        }

        // 3. Fetch by ID (if UUID) or by Code (if slug)
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);
        const query = supabase
            .from('organizations')
            .select('*')
            .is('deleted_at', null);

        const { data, error } = await (isUUID ? query.eq('id', cleanId) : query.eq('code', cleanId)).maybeSingle();

        if (error) {
            console.error('❌ [Dashboard] Supabase Error:', error);
            setErrorMsg(`Access Denied (403) or System Error. ID: ${cleanId}`);
        } else if (!data) {
            console.warn('⚠️ [Dashboard] Organization not found in DB.');
            setErrorMsg(`Organization not found. ID: ${cleanId}`);
        } else {
            
            setOrg(data);
            setCachedData(cacheKey, data);
        }
        setIsLoading(false);
    }, [orgSlugOrId, supabase]);

    const fetchProperties = useCallback(async () => {
        if (!org) return;

        const cacheKey = `org-properties-${org.id}`;
        const cached = getCachedData(cacheKey);
        if (cached) setProperties(cached);

        const { data: props, error: propError } = await supabase
            .from('properties')
            .select('*')
            .eq('organization_id', org.id)
            .order('created_at', { ascending: false });

        if (propError || !props) return;

        // Fetch ticket_validation feature status for all these properties
        const { data: features, error: featError } = await supabase
            .from('property_features')
            .select('property_id, is_enabled')
            .eq('feature_key', 'ticket_validation')
            .in('property_id', props.map(p => p.id));

        if (!featError && features) {
            const featureMap = new Map(features.map(f => [f.property_id, f.is_enabled]));
            const updatedProps = props.map(p => ({
                ...p,
                validation_enabled: featureMap.has(p.id) ? featureMap.get(p.id) : true
            }));
            setProperties(updatedProps);
            setCachedData(cacheKey, updatedProps);
        } else {
            setProperties(props);
            setCachedData(cacheKey, props);
        }
    }, [org, supabase]);

    useEffect(() => {
        const init = async () => {
            if (orgSlugOrId && !hasFetchedOrg.current) {
                hasFetchedOrg.current = true;
                await fetchOrgDetails();
            }
        };
        init();
    }, [orgSlugOrId, fetchOrgDetails]);

    // Fetch properties ONCE when org is loaded (not on every tab change)
    useEffect(() => {
        const init = async () => {
            if (org && !hasFetchedProperties.current) {
                hasFetchedProperties.current = true;
                await Promise.all([fetchProperties(), fetchUserRole()]);
            }
        };
        init();
    }, [org, fetchProperties, fetchUserRole]);


    const fetchOrgUsers = async () => {
        if (!org) return;

        // 🔹 Step 1: Fetch ORG-level users
        const { data: orgUsers, error: orgError } = await supabase
            .from('organization_memberships')
            .select(`
                user_id,
                role,
                is_active,
                user:users!user_id (
                    id,
                    full_name,
                    email
                )
            `)
            .eq('organization_id', org.id)
            .eq('is_active', true);

        if (orgError) console.error('Error fetching org users:', orgError);

        // 🔹 Step 2: Fetch PROPERTY-level users for same org
        // 💡 !inner ensures only properties belonging to this org are included
        const { data: propertyUsers, error: propError } = await supabase
            .from('property_memberships')
            .select(`
                user_id,
                role,
                is_active,
                property:properties!inner (
                    id,
                    organization_id,
                    name
                ),
                user:users!user_id (
                    id,
                    full_name,
                    email
                )
            `)
            .eq('property.organization_id', org.id)
            .eq('is_active', true);

        if (propError) console.error('Error fetching property users:', propError);

        // 🔹 Step 3: Merge + deduplicate users (CRITICAL)
        const userMap = new Map<string, OrgUser>();

        // Org users
        orgUsers?.forEach((row: any) => {
            userMap.set(row.user_id, {
                user_id: row.user_id,
                role: row.role,
                is_active: row.is_active,
                user: row.user,
                propertyMemberships: []
            });
        });

        // Property users
        propertyUsers?.forEach((row: any) => {
            const existing = userMap.get(row.user_id);

            if (existing) {
                existing.propertyMemberships.push({
                    property_id: row.property.id,
                    property_name: row.property.name,
                    role: row.role
                });
            } else {
                userMap.set(row.user_id, {
                    user_id: row.user_id,
                    role: undefined, // No org-level role
                    is_active: row.is_active,
                    user: row.user,
                    propertyMemberships: [{
                        property_id: row.property.id,
                        property_name: row.property.name,
                        role: row.role
                    }]
                });
            }
        });

        setOrgUsers(Array.from(userMap.values()));
    };

    useEffect(() => {
        const handleCreated = () => {
            invalidateCache('tickets-');
            invalidateCache('spoc-dashboard-');
        };
        window.addEventListener('ticket-created', handleCreated);
        window.addEventListener('request-created', handleCreated);
        return () => {
            window.removeEventListener('ticket-created', handleCreated);
            window.removeEventListener('request-created', handleCreated);
        };
    }, [invalidateCache]);

    const uploadBase64IfNeeded = async (url: string | undefined) => {
        if (!url || !url.startsWith('data:image/')) return url;
        try {
            const formData = new FormData();
            formData.append('base64', url);
            const res = await fetch('/api/properties/upload-image', {
                method: 'POST',
                body: formData,
            });
            const data = await res.json();
            if (res.ok && data.url) return data.url;
        } catch (err) {
            console.error('Failed base64 auto-upload:', err);
        }
        return url;
    };

    const handleCreateProperty = async (propData: any) => {
        if (!org) return;
        const { validation_enabled, ...rest } = propData;
        if (rest.image_url) {
            rest.image_url = await uploadBase64IfNeeded(rest.image_url);
        }
        const { data: newProp, error } = await supabase.from('properties').insert({
            ...rest,
            organization_id: org.id
        }).select().single();

        if (!error && newProp) {
            // Also set initial validation feature
            await supabase.from('property_features').insert({
                property_id: newProp.id,
                feature_key: 'ticket_validation',
                is_enabled: validation_enabled !== false
            });

            invalidateCache(`org-properties-${org.id}`);
            fetchProperties();
            setShowCreatePropModal(false);
        } else {
            alert('Failed to create property: ' + (error?.message || 'Unknown error'));
        }
    };

    const handleUpdateProperty = async (id: string, propData: any) => {
        const { validation_enabled, ...rest } = propData;
        if (rest.image_url) {
            rest.image_url = await uploadBase64IfNeeded(rest.image_url);
        }

        try {
            const res = await fetch(`/api/properties/${id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(rest),
            });
            const resData = await res.json();

            if (!res.ok) {
                throw new Error(resData.error || 'Failed to update property');
            }

            // Also update property_features
            await supabase.from('property_features').upsert({
                property_id: id,
                feature_key: 'ticket_validation',
                is_enabled: validation_enabled !== false
            }, { onConflict: 'property_id,feature_key' });

            // Invalidate cache so old image_url is cleared
            if (org?.id) {
                invalidateCache(`org-properties-${org.id}`);
            }

            // Optimistically update properties in local state
            setProperties(prev => prev.map(p => p.id === id ? { ...p, ...rest, validation_enabled: validation_enabled !== false } : p));

            fetchProperties();
            setEditingProperty(null);
        } catch (err: any) {
            console.error('Property update error:', err);
            alert('Update failed: ' + (err.message || 'Unknown error'));
        }
    };

    const handleUpdatePropertyCity = async (id: string, city: string | null) => {
        const res = await fetch(`/api/properties/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ city }),
        });
        const resData = await res.json();
        if (!res.ok) {
            alert('Failed to update city: ' + (resData.error || 'Unknown error'));
            return;
        }
        if (org?.id) invalidateCache(`org-properties-${org.id}`);
        setProperties(prev => prev.map(p => p.id === id ? { ...p, city } : p));
    };

    const handleDeleteProperty = async (id: string) => {
        if (!confirm('Are you sure you want to delete this property? This cannot be undone.')) return;
        const { error } = await supabase
            .from('properties')
            .delete()
            .eq('id', id);

        if (!error) {
            fetchProperties();
        } else {
            alert('Delete failed: ' + error.message);
        }
    };

    const handleUpdateUser = async (userId: string, data: any) => {
        // Update user profile
        const { error: profileError } = await supabase
            .from('users')
            .update({
                full_name: data.full_name,
                phone: data.phone
            })
            .eq('id', userId);

        if (profileError) {
            alert('Failed to update profile: ' + profileError.message);
            return;
        }

        // Update org role if exists
        if (data.orgRole) {
            await supabase
                .from('organization_memberships')
                .update({ role: data.orgRole })
                .eq('user_id', userId)
                .eq('organization_id', org?.id);
        }

        fetchOrgUsers();
        setEditingUser(null);
        setShowUserModal(false);
    };

    const handleDeleteUser = async (userId: string) => {
        if (!confirm('Remove this user from the organization?')) return;

        // Remove from org memberships
        await supabase
            .from('organization_memberships')
            .delete()
            .eq('user_id', userId)
            .eq('organization_id', org?.id);

        // Remove from property memberships
        await supabase
            .from('property_memberships')
            .delete()
            .eq('user_id', userId)
            .eq('organization_id', org?.id);

        fetchOrgUsers();
    };


    // Helper to change selected property with URL persistence
    const handlePropertyChange = (id: string) => {
        setSelectedPropertyId(id);
        // Synchronize specialized states
        setChecklistPropertyId(id);
        setEscalationPropertyId(id);
        setRoomsPropertyId(id);

        // `propertyId`, not `property`: that is the param the restore effect above
        // reads, so the selector survives a reload or a back-navigation.
        const pId = id;
        const params = new URLSearchParams(window.location.search);
        if (pId !== 'all') {
            params.set('propertyId', pId);
        } else {
            params.delete('propertyId');
        }
        
        router.replace(`${window.location.pathname}?${params.toString()}`, { scroll: false });
    };

    const handleTabChange = (tab: Tab, filter: string = 'all', dateFrom?: string, dateTo?: string, procurementTab?: string) => {
        const effectiveTab = (isOpsSuperAdmin && (tab === 'org_progress' || tab === 'org_efficiency' || tab === 'agent_console' || tab === 'wiki')) ? 'overview' : tab;
        setPendingStatusFilter(filter);
        setSidebarOpen(false);
        const params = new URLSearchParams(window.location.search);
        params.set('tab', effectiveTab);
        if (filter !== 'all') {
            params.set('filter', filter);
        } else {
            params.delete('filter');
        }

        // Deep-link straight into a Procurement sub-tab (e.g. Payment Urgency Tracker,
        // Payment Tracker) instead of always landing on its default "All Orders" view.
        if (tab === 'procurement' && procurementTab) {
            params.set('procurement_tab', procurementTab);
        } else {
            params.delete('procurement_tab');
        }

        if (dateFrom && dateTo) {
            params.set('dateFrom', dateFrom);
            params.set('dateTo', dateTo);
        } else if (tab === 'requests') {
            params.delete('dateFrom');
            params.delete('dateTo');
        }
        
        if (tab !== 'reports') params.delete('report');

        if (tab !== 'requests') {
            params.delete('view');
        } else {
            params.set('view', requestsView);
        }
        
        const path = dashboardContent !== undefined ? (typeof routeParams?.orgId === 'string' ? `/${orgSlugOrId}/dashboard` : '/dashboard') : window.location.pathname;
        if (dashboardContent !== undefined) router.push(`${path}?${params.toString()}`, { scroll: false });
        else pushDashboardNavigation(`${path}?${params.toString()}${window.location.hash}`);
    };

    // COMMAND CENTER — the body of the Overview tab, and nothing else. This dashboard
    // keeps its own chrome: the sidebar, the shared header, the tabs and the ?tab= URLs
    // are untouched, and only the content of <main> swaps to the board on overview.
    // NB: typed `boolean`, not a literal, so TS does not narrow `activeTab` inside the
    // branches below — narrowing would turn the dormant `activeTab === 'overview'`
    // comparisons into non-overlapping-type errors and reset control-flow analysis
    // across hundreds of lines.
    const showCommandCenter: boolean = activeTab === 'overview';

    return (
        <div className="min-h-screen bg-background flex font-inter text-foreground">
            {/* Mobile Overlay */}
            <AnimatePresence>
                {sidebarOpen && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 bg-black/50 z-40 lg:hidden"
                        onClick={() => setSidebarOpen(false)}
                    />
                )}
            </AnimatePresence>

            {/* Sidebar */}
            <aside className={`
                w-72 bg-white border-r border-border flex flex-col inset-y-0 z-50 transition-all duration-300
                fixed left-0
                ${sidebarOpen ? 'translate-x-0 opacity-100' : '-translate-x-full opacity-0 lg:translate-x-0 lg:opacity-100'}
                overflow-hidden
            `}>
                {/* Mobile Close Button */}
                <button
                    onClick={() => setSidebarOpen(false)}
                    className="absolute top-4 right-4 lg:hidden p-2 rounded-lg hover:bg-surface-elevated transition-colors"
                >
                    <X className="w-5 h-5 text-text-secondary" />
                </button>

                <div className="p-4 lg:p-5 pb-2 flex-shrink-0">
                    <div className="flex flex-col items-center gap-1 mb-3">
        <img src="/autopilot-logo-new.png" alt="Logo" className="h-10 w-auto object-contain" />
                        <p className="text-[10px] text-text-tertiary font-black uppercase tracking-[0.2em]">Super Admin Console</p>
                    </div>
                </div>

                <nav className="flex-1 px-4 overflow-y-auto min-h-0 custom-scrollbar">
                    {/* Quick Action Row */}
                    <div className="mb-8">
                        <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest px-6 mb-4 flex items-center gap-2">
                            <span className="w-1.5 h-1.5 bg-primary rounded-full animate-pulse"></span>
                            Quick Actions
                        </p>
                        <div className="px-4 grid grid-cols-3 gap-2.5">
                            {/* Primary Action: New Ticket */}
                            <button
                                type="button"
                                onClick={() => setShowTicketCreateModal(true)}
                                className="w-full flex flex-col items-center justify-center gap-1.5 p-2.5 bg-primary text-text-inverse rounded-xl hover:brightness-110 transition-all border border-primary shadow-sm min-h-[64px] cursor-pointer group"
                                title="Create New Ticket"
                            >
                                <div className="w-7 h-7 bg-white/20 rounded-lg flex items-center justify-center text-white group-hover:scale-110 transition-transform">
                                    <Plus className="w-4 h-4 font-black" />
                                </div>
                                <span className="text-[10px] font-black uppercase tracking-tight text-center">New</span>
                            </button>

                            {/* Secondary Action: Add Member */}
                            <button
                                type="button"
                                onClick={() => setShowAddMemberModal(true)}
                                className="w-full flex flex-col items-center justify-center gap-1.5 p-2.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 rounded-xl transition-all border border-emerald-300 shadow-2xs min-h-[64px] cursor-pointer group"
                                title="Add Organization Member"
                            >
                                <div className="w-7 h-7 bg-emerald-200/80 rounded-lg flex items-center justify-center text-emerald-800 group-hover:scale-110 transition-transform">
                                    <UserPlus className="w-4 h-4 font-black" />
                                </div>
                                <span className="text-[10px] font-black uppercase tracking-tight text-center">Member</span>
                            </button>

                            {/* Utility Action: Scanner */}
                            <button
                                type="button"
                                onClick={() => selectedPropertyId !== 'all' && setIsScannerModalOpen(true)}
                                disabled={selectedPropertyId === 'all'}
                                className={`w-full flex flex-col items-center justify-center gap-1.5 p-2.5 bg-slate-50 text-slate-800 rounded-xl transition-all border border-slate-200 shadow-2xs min-h-[64px] group ${
                                    selectedPropertyId === 'all' 
                                        ? 'opacity-40 cursor-not-allowed' 
                                        : 'hover:bg-slate-100 cursor-pointer'
                                }`}
                                title={selectedPropertyId === 'all' ? 'Select a property first' : 'Stock Scanner'}
                            >
                                <div className="w-7 h-7 bg-slate-200 rounded-lg flex items-center justify-center text-slate-700 group-hover:scale-110 transition-transform">
                                    <Scan className="w-4 h-4 font-black" />
                                </div>
                                <span className="text-[10px] font-bold uppercase tracking-tight text-center">Scanner</span>
                            </button>
                        </div>
                    </div>

                    {/* Core Operations */}
                    <div className="mb-6">
                        <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest px-4 mb-3 flex items-center gap-2">
                            <span className="w-0.5 h-3 bg-primary rounded-full"></span>
                            Core Operations
                        </p>
                        <div className="space-y-1">
                            <button
                                onClick={() => handleTabChange('overview')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'overview'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <LayoutDashboard className="w-4 h-4" />
                                Dashboard
                            </button>
                            {!isOpsSuperAdmin && (
                                <>
                                    <button
                                        onClick={() => handleTabChange('org_progress')}
                                        className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'org_progress'
                                            ? 'bg-primary text-text-inverse shadow-sm'
                                            : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                            }`}
                                    >
                                        <Gauge className="w-4 h-4" />
                                        Organization Progress
                                    </button>
                                    <button
                                        onClick={() => handleTabChange('org_efficiency')}
                                        className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'org_efficiency'
                                            ? 'bg-primary text-text-inverse shadow-sm'
                                            : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                            }`}
                                    >
                                        <TrendingUp className="w-4 h-4" />
                                        Org Efficiency
                                    </button>
                                    <button
                                        onClick={() => handleTabChange('agent_console')}
                                        className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'agent_console'
                                            ? 'bg-primary text-text-inverse shadow-sm'
                                            : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                            }`}
                                    >
                                        <Cpu className="w-4 h-4" />
                                        Agent Console
                                    </button>
                                    <button
                                        onClick={() => handleTabChange('wiki')}
                                        className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'wiki'
                                            ? 'bg-primary text-text-inverse shadow-sm'
                                            : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                            }`}
                                    >
                                        <BookOpen className="w-4 h-4" />
                                        Wiki
                                    </button>
                                </>
                            )}
                            <button
                                onClick={() => handleTabChange('requests')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'requests'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Ticket className="w-4 h-4" />
                                Requests
                            </button>
                            <button
                                onClick={() => handleTabChange('reports')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'reports'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <FileBarChart className="w-4 h-4" />
                                Reports
                            </button>
                            <button
                                onClick={() => handleTabChange('guest_experience')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'guest_experience'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Smartphone className="w-4 h-4" />
                                Client Support
                            </button>
                        </div>
                    </div>

                    {/* Management Hub */}
                    <div className="mb-6">
                        <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest px-4 mb-3 flex items-center gap-2">
                            <span className="w-0.5 h-3 bg-primary rounded-full"></span>
                            Management Hub
                        </p>
                        <div className="space-y-1">
                            <PettyCashNavLink onNavigate={() => setSidebarOpen(false)} />
                            <button
                                onClick={() => handleTabChange('properties')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'properties'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Building2 className="w-4 h-4" />
                                Property Management
                            </button>
                            <button
                                onClick={() => handleTabChange('users')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'users'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Users className="w-4 h-4" />
                                User Management
                            </button>
                            <button
                                onClick={() => handleTabChange('visitors')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'visitors'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <UsersRound className="w-4 h-4" />
                                Visitor Management
                            </button>
                            <button
                                onClick={() => handleTabChange('revenue')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'revenue'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Coffee className="w-4 h-4" />
                                Cafeteria Revenue
                            </button>
                            <button
                                onClick={() => handleTabChange('water_logger')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'water_logger'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Droplets className="w-4 h-4" />
                                Water Logger
                            </button>
                            <button
                                onClick={() => handleTabChange('water')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'water'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Droplets className="w-4 h-4" />
                                Water Analytics
                            </button>
                            <button
                                onClick={() => handleTabChange('diesel_logger')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'diesel_logger'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Fuel className="w-4 h-4" />
                                Diesel Logger
                            </button>
                            <button
                                onClick={() => handleTabChange('diesel')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'diesel'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Fuel className="w-4 h-4" />
                                Diesel Analytics
                            </button>
                            <button
                                onClick={() => handleTabChange('electricity_logger')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'electricity_logger'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Zap className="w-4 h-4" />
                                Electricity Logger
                            </button>
                            <button
                                onClick={() => handleTabChange('electricity')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'electricity'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Zap className="w-4 h-4" />
                                Electricity Analytics
                            </button>
                            <button
                                onClick={() => handleTabChange('roster')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'roster'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <CalendarDays className="w-4 h-4" />
                                Roster Management
                            </button>
                            <button
                                onClick={() => handleTabChange('stock_reports')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'stock_reports'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Package className="w-4 h-4" />
                                Stock Reports
                            </button>
                            <button
                                onClick={() => handleTabChange('procurement')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'procurement'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <ShoppingCart className="w-4 h-4" />
                                Procurement
                            </button>

                            <button
                                onClick={() => handleTabChange('procurement', 'all', undefined, undefined, 'payment-tracker')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'procurement' && searchParams.get('procurement_tab') === 'payment-tracker'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <IndianRupee className="w-4 h-4" />
                                Payment Tracker
                            </button>
                            <button
                                onClick={() => handleTabChange('procurement', 'all', undefined, undefined, 'invoices')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'procurement' && searchParams.get('procurement_tab') === 'invoices'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <FileCheck2 className="w-4 h-4" />
                                Invoice Control
                            </button>
                            {isOrgSuperAdmin && (
                                <button
                                    onClick={() => handleTabChange('po-approvals')}
                                    className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'po-approvals'
                                        ? 'bg-primary text-text-inverse shadow-sm'
                                        : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                        }`}
                                >
                                    <FileCheck2 className="w-4 h-4" />
                                    PO Approvals
                                </button>
                            )}
                            <button
                                onClick={() => handleTabChange('bounty')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'bounty'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Target className="w-4 h-4" />
                                AOP Bounty
                            </button>
                            <button
                                onClick={() => handleTabChange('procurement', 'all', undefined, undefined, 'vendor-discovery')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'procurement' && searchParams.get('procurement_tab') === 'vendor-discovery'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <PhoneCall className="w-4 h-4" />
                                Vendor Discovery (Meera)
                            </button>
                            {org && (
                                <button
                                    onClick={() => handleTabChange('meetings')}
                                    className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'meetings'
                                        ? 'bg-primary text-text-inverse shadow-sm'
                                        : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                        }`}
                                >
                                    <Mic className="w-4 h-4" />
                                    Meetings (Ira)
                                </button>
                            )}
                            {/* Owner 2026-10-29: Meeting Assistant — record a meeting, get notes + tasks (Super Admin's own meetings) */}
                            {isOrgSuperAdmin && (
                                <button
                                    onClick={() => handleTabChange('meeting_assistant')}
                                    className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'meeting_assistant'
                                        ? 'bg-primary text-text-inverse shadow-sm'
                                        : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                        }`}
                                >
                                    <Mic className="w-4 h-4" />
                                    Meeting Assistant
                                </button>
                            )}
                            <button
                                onClick={() => handleTabChange('checklist')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'checklist'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <ClipboardCheck className="w-4 h-4" />
                                Checklists
                            </button>
                            <button
                                onClick={() => handleTabChange('ppm')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'ppm'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <CalendarDays className="w-4 h-4" />
                                PPM
                            </button>
                            <button
                                onClick={() => handleTabChange('assets')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'assets'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Wrench className="w-4 h-4" />
                                Assets
                            </button>
                            {/* The vault is reachable at PPM > Digital Audit > Document Bank —
                                three stateful clicks with nothing on the way naming "documents".
                                This is a direct entry to the same component, not a second copy. */}
                            <button
                                onClick={() => handleTabChange('document_bank')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'document_bank'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <FolderLock className="w-4 h-4" />
                                Document Bank
                            </button>
                            <button
                                onClick={() => handleTabChange('escalation')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'escalation'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <GitBranch className="w-4 h-4" />
                                Escalation
                            </button>
                            <button
                                onClick={() => handleTabChange('rooms')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'rooms'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <DoorOpen className="w-4 h-4" />
                                Meeting Rooms
                            </button>
                            <button
                                onClick={() => router.push(`/${org?.id}/crm`)}
                                className="w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm text-text-secondary hover:bg-muted hover:text-text-primary"
                            >
                                <TrendingUp className="w-4 h-4" />
                                Business Development
                            </button>
                        </div>
                    </div>

                    {/* System & Personal */}
                    <div className="mb-6">
                        <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest px-4 mb-3 flex items-center gap-2">
                            <span className="w-0.5 h-3 bg-primary rounded-full"></span>
                            System & Personal
                        </p>
                        <div className="space-y-1">
                            <button
                                onClick={() => handleTabChange('tasks')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm group ${activeTab === 'tasks'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-primary/10 hover:text-primary'
                                    }`}
                            >
                                <ClipboardList className={`w-4 h-4 transition-transform ${activeTab === 'tasks' ? '' : 'group-hover:scale-110'}`} />
                                <span className="flex-1 text-left">Task Manager</span>
                            </button>
                            <button
                                onClick={() => handleTabChange('ai_tickets')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm group ${activeTab === 'ai_tickets'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-primary/10 hover:text-primary'
                                    }`}
                            >
                                <Bot className={`w-4 h-4 transition-transform ${activeTab === 'ai_tickets' ? '' : 'group-hover:scale-110'}`} />
                                AI Automation
                            </button>
                            <button
                                onClick={() => handleTabChange('grievance')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm group ${activeTab === 'grievance'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-primary/10 hover:text-primary'
                                    }`}
                            >
                                <ShieldCheck className="w-4 h-4 text-primary group-hover:scale-110 transition-transform" />
                                <span className="flex-1 text-left">HR & Grievances</span>
                            </button>
                            <button
                                onClick={() => setShowFeedbackModal(true)}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm text-text-secondary hover:bg-muted hover:text-text-primary`}
                            >
                                <MessageSquarePlus className="w-4 h-4" />
                                Feedback / Bug
                            </button>
                            <button
                                onClick={() => handleTabChange('settings')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'settings'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <Settings className="w-4 h-4" />
                                Settings
                            </button>
                            <button
                                onClick={() => handleTabChange('profile')}
                                className={`w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm ${activeTab === 'profile'
                                    ? 'bg-primary text-text-inverse shadow-sm'
                                    : 'text-text-secondary hover:bg-muted hover:text-text-primary'
                                    }`}
                            >
                                <UserCircle className="w-4 h-4" />
                                Profile
                            </button>
                        </div>
                    </div>
                </nav>

                <div className="pt-3 border-t border-border px-4 pb-6 flex-shrink-0 bg-white">
                    {/* User Profile Section */}
                    {user?.user_metadata?.role !== 'org_super_admin' && (
                        <div className="flex items-center gap-2 px-1 mb-2">
                            <div className="w-8 h-8 bg-primary rounded-full flex items-center justify-center text-text-inverse font-bold text-xs">
                                {user?.email?.[0].toUpperCase() || 'O'}
                            </div>
                            <div className="flex flex-col overflow-hidden">
                                <span className="font-display font-semibold text-xs text-text-primary truncate">
                                    {user?.user_metadata?.full_name || 'Super Admin'}
                                </span>
                                <span className="text-[9px] text-text-tertiary truncate font-body font-medium">
                                    {user?.email}
                                </span>
                            </div>
                        </div>
                    )}

                    <button
                        onClick={() => setShowSignOutModal(true)}
                        className="flex items-center gap-2 px-3 py-2 text-text-tertiary hover:text-red-400 hover:bg-red-500/10 rounded-lg w-full transition-smooth text-xs font-bold group"
                    >
                        <LogOut className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                        Sign Out
                    </button>
                </div>
            </aside>

            <SignOutModal
                isOpen={showSignOutModal}
                onClose={() => setShowSignOutModal(false)}
                onConfirm={signOut}
            />

            {/* Main Content */}
            {/* Owner 2026-10-26: globals.css redefines .p-4 (32px) after the utilities, so on phones it beat pt-16 and the top of
                each tab sat under the fixed 64px bar; max-md:!pt-16 gives phones the full room back (md and up unchanged). */}
            <main id="main-scroll-container" className={`flex-1 min-w-0 w-full lg:ml-72 bg-white transition-all duration-300 overflow-y-auto ${activeTab === 'overview' ? 'pt-16 px-4 pb-4 md:p-6 lg:p-8' : activeTab === 'requests' ? 'pt-16 lg:pt-0 lg:p-12' : 'pt-16 lg:pt-0 p-4 md:p-8 lg:p-12 max-md:!pt-16'}`}>
                {(showCommandCenter || dashboardContent !== undefined) && (
                    <div className="lg:hidden fixed top-0 inset-x-0 h-14 bg-white border-b border-border flex items-center gap-3 px-4 z-30">
                        <button type="button" aria-label="Open menu" onClick={() => setSidebarOpen(true)} className="p-2 text-text-secondary"><Menu className="w-6 h-6" /></button>
                        <span className="font-semibold">{dashboardContent !== undefined ? 'Petty Cash' : 'Dashboard'}</span>
                    </div>
                )}
                {dashboardContent ?? (<>


            {/* Overview IS the Command Center board — same tab, same URL, same chrome;
                only what sits inside <main> changes. It gets its own thin header (not the
                shared one below, which is skipped for this tab) so the property selector
                that scopes every other tab is available here too — the board's cards read
                the same selectedPropertyId via the propertyId prop. */}
            {showCommandCenter ? (
                <>
                    <div className="flex items-center justify-between gap-4 mb-6">
                        <div>
                            <h1 className="text-2xl md:text-3xl font-display font-semibold text-text-primary tracking-tight">Dashboard</h1>
                            <p className="hidden md:block text-text-tertiary text-xs font-body font-medium mt-1">
                                Here&apos;s what&apos;s happening across your portfolio today.
                            </p>
                        </div>
                        {renderPropertySelector()}
                    </div>
                    <CommandCenter
                        userName={user?.user_metadata?.full_name || 'Super Admin'}
                        userEmail={user?.email || ''}
                        orgId={org?.id ?? ''}
                        propertyId={selectedPropertyId === 'all' ? undefined : selectedPropertyId}
                    />
                </>
            ) : !org && !isLoading ? (
                <div className="p-10 text-center">
                    <h2 className="text-xl font-bold text-red-600">Error Loading Dashboard</h2>
                    <p className="text-slate-600 mt-2">{errorMsg || 'Organization not found.'}</p>
                </div>
            ) : (
            <>

                {/* Shared Header for all tabs except Overview (which has its own high-fidelity header) */}
                {activeTab !== 'overview' && (
                    <header className="fixed top-0 left-0 right-0 lg:static h-16 bg-white border-b border-border/10 flex justify-between items-center px-4 md:px-8 lg:px-0 mb-10 z-30">
                        <div className="flex items-center gap-4">
                            {/* Mobile Menu Toggle */}
                            <button
                                onClick={() => setSidebarOpen(true)}
                                className="p-2 -ml-2 lg:hidden text-text-tertiary hover:text-text-primary transition-colors"
                            >
                                <Menu className="w-6 h-6" />
                            </button>
                            <div>
                                <h1 className="text-2xl md:text-3xl font-display font-semibold text-text-primary tracking-tight capitalize">{activeTab === 'ppm' ? 'Planned Preventive Maintenance' : activeTab.replace(/_/g, ' ')}</h1>
                                <p className="hidden md:block text-text-tertiary text-xs font-body font-medium mt-1">Manage your organization's resources.</p>
                            </div>
                        </div>
                        <div className="flex items-center gap-4">

                            {/* Property Selector for Requests/Other tabs */}
                            {renderPropertySelector()}

                            {/* Owner 2026-11-15: New button beside the "Requests" heading on phones */}
                            {activeTab === 'requests' && (
                                <RequestsNewButton className="md:hidden" onClick={() => setShowTicketCreateModal(true)} />
                            )}

                            {/* Requests View Switcher (shared with the Tech console) */}
                            {activeTab === 'requests' && (
                                <RequestsViewSwitcher view={requestsView} onChange={changeRequestsView} />
                            )}
                            <div className={`flex flex-col items-end ${activeTab === 'requests' ? 'max-md:hidden' : ''}`}>
                                <span className="text-sm font-display font-semibold text-text-primary tracking-tight">System Status</span>
                                <span className="text-[10px] text-primary font-bold uppercase tracking-widest">Online</span>
                            </div>
                        </div>
                    </header>
                )}

                <AnimatePresence mode="wait">
                    <motion.div
                        key={activeTab}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -10 }}
                        transition={{ duration: 0.2 }}
                    >
                        {/* AGENT PROVIDENCE. Every module tab opens with one line saying which agentic
                            employees are working this module and when they last moved. AgentPulse renders
                            NOTHING when the runtime is unprovisioned or no agent claims the module, so it
                            is safe on every tab and never invents a presence. */}
                        {activeTab === 'procurement' && org && (
                            <>
                                <AgentPulse orgId={org.id} module={AGENT_PULSE_BY_TAB.procurement} consoleTab="agent_console" className="mb-3" />
                                {searchParams.get('procurement_tab') === 'vendor-discovery'
                                    ? <SatejConsole orgId={org.id} />
                                    : <ProcurementModule key="procurement-admin" orgId={org.id} isAdmin={true} properties={properties} />}
                            </>
                        )}
                        {activeTab === 'roster' && selectedPropertyId === 'all' && (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mb-4">
                                    <span className="text-3xl">📋</span>
                                </div>
                                <h3 className="text-lg font-bold text-gray-900 mb-2">Select a Property</h3>
                                <p className="text-sm text-gray-500 max-w-xs">Please select a specific property from the dropdown above to view the roster.</p>
                            </div>
                        )}
                        {activeTab === 'roster' && selectedPropertyId !== 'all' && (
                            <>
                                <AgentPulse orgId={org?.id} module={AGENT_PULSE_BY_TAB.roster} consoleTab="agent_console" className="mb-3" />
                                <RosterDashboard propertyId={selectedPropertyId} />
                            </>
                        )}
                        {activeTab === 'water_logger' && selectedPropertyId === 'all' && (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mb-4">
                                    <span className="text-3xl">💧</span>
                                </div>
                                <h3 className="text-lg font-bold text-gray-900 mb-2">Select a Property</h3>
                                <p className="text-sm text-gray-500 max-w-xs">Please select a specific property from the dropdown above to view water logs.</p>
                            </div>
                        )}
                        {activeTab === 'water_logger' && selectedPropertyId !== 'all' && <WaterDashboard propertyId={selectedPropertyId} />}
                        
                        {activeTab === 'guest_experience' && selectedPropertyId === 'all' && (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mb-4">
                                    <Smartphone className="w-8 h-8 text-blue-600" />
                                </div>
                                <h3 className="text-lg font-bold text-gray-900 mb-2">Select a Property</h3>
                                <p className="text-sm text-gray-500 max-w-xs">Please select a specific property from the dropdown above to view client support requests.</p>
                            </div>
                        )}
                        {activeTab === 'guest_experience' && selectedPropertyId !== 'all' && (
                            <div className="h-full bg-slate-50 relative min-h-[calc(100vh-12rem)]">
                                <GuestExperienceDashboard propertyId={selectedPropertyId} />
                            </div>
                        )}
                        {activeTab === 'grievance' && (
                            <HRTicketsContent orgId={org?.id || membership?.org_id || membership?.organization_id || (user as any)?.organization_id || user?.user_metadata?.organization_id || '211e1330-ad83-446d-941f-dcea48396798'} />
                        )}
                        
                        {activeTab === 'water' && (
                            <WaterAnalyticsDashboard
                                key="water-analytics-tab"
                                propertyId={selectedPropertyId === 'all' ? undefined : selectedPropertyId}
                                orgId={org?.id}
                                properties={properties}
                            />
                        )}
                        {!isOpsSuperAdmin && activeTab === 'org_progress' && <OrgProgressTracker key="org-progress-tab" />}
                        {!isOpsSuperAdmin && activeTab === 'org_efficiency' && <OrgEfficiencyMeter key="org-efficiency-tab" />}
                        {/* Agentic employee console — a TAB of this dashboard, not a route of its own.
                            Registry, sandbox, live activity, uptime, reliability profile, reinforcement
                            and credentials all live behind it. */}
                        {!isOpsSuperAdmin && activeTab === 'agent_console' && <AgentConsole key="agent-console-tab" orgId={org?.id ?? ''} />}
                        {isOrgSuperAdmin && activeTab === 'po-approvals' && org && <PoApprovals orgId={org.id} />}
                        {activeTab === 'bounty' && org && (
                            <div className="space-y-3">
                                <div>
                                    <h2 className="text-xl font-bold text-text-primary">AOP Bounty</h2>
                                    <p className="text-sm text-text-secondary">What the month&apos;s AOP still needs, who owes it, and how long it has waited.</p>
                                </div>
                                <BountyInbox orgId={org.id} />
                            </div>
                        )}
                        {!isOpsSuperAdmin && activeTab === 'wiki' && org && (
                            <div className="w-full min-h-screen bg-white">
                                <WikiHome orgId={org.id} />
                            </div>
                        )}
                        {activeTab === 'ai_tickets' && <AITicketsDashboard propertyId={selectedPropertyId === 'all' ? undefined : selectedPropertyId} />}
                        {activeTab === 'tasks' && <TaskManagerSuperuserDashboard orgId={org?.id || ''} underFixedHeader showReport={isOrgSuperAdmin} />}
                        {activeTab === 'revenue' && <RevenueTab key="revenue-tab" properties={properties} selectedPropertyId={selectedPropertyId} />}
                        {activeTab === 'properties' && (
                            <PropertiesTab
                                key="properties-tab"
                                properties={properties}
                                onCreate={() => setShowCreatePropModal(true)}
                                onEdit={(p: any) => setEditingProperty(p)}
                                onConfigure={(p: any) => {
                                    setSelectedPropertyForFeatures(p);
                                    setShowFeaturesModal(true);
                                }}
                                onDelete={handleDeleteProperty}
                                onUpdateCity={handleUpdatePropertyCity}
                            />
                        )}
                        <div className="w-full min-w-0 max-w-full overflow-x-hidden max-lg:pt-3" style={{ display: activeTab === 'requests' ? 'block' : 'none' }}>
                            {/* Gated on activeTab, not on the wrapper: this block stays mounted with
                                display:none on every other tab, and an always-mounted pulse would keep
                                polling from screens that are not showing it. */}
                            <RequestsWorkspace
                                view={requestsView}
                                organizationId={org?.id}
                                selectedPropertyId={selectedPropertyId}
                                propertyName={activeProperty?.name}
                                adminUserName={user?.user_metadata?.full_name || 'Super Admin'}
                                properties={properties}
                                onPropertyChange={handlePropertyChange}
                                initialStatusFilter={pendingStatusFilter}
                                showAgentPulse={activeTab === 'requests'}
                                agentConsoleTab="agent_console"
                                onNewRequest={() => setShowTicketCreateModal(true)}
                                onViewChange={changeRequestsView}
                            />
                        </div>

                        {activeTab === 'visitors' && org?.id && <VMSOrgVisitorDashboard key="visitors-tab" orgId={org.id} />}

                        {activeTab === 'reports' && org && (
                            <div key="reports-tab" className="space-y-6">
                                <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1" role="group" aria-label="Report">
                                    {([
                                        ['overview', 'Property report'],
                                        ['imports', 'Import reports'],
                                        ...(isOrgSuperAdmin ? [['app_usage', 'App usage']] : []),
                                    ] as [ReportsView, string][]).map(([id, label]) => (
                                        <button
                                            key={id}
                                            type="button"
                                            onClick={() => setReportsView(id)}
                                            aria-pressed={reportsView === id}
                                            className={`rounded-lg px-4 py-1.5 text-xs font-bold transition ${reportsView === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800'}`}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                                {reportsView === 'app_usage' ? (
                                    <AppUsageReport orgId={org.id} />
                                ) : reportsView === 'overview' ? (
                                    selectedPropertyId === 'all' ? (
                                        <PropertyOverviewReport orgId={org.id} propertyName="all properties" />
                                    ) : (
                                        <PropertyOverviewReport propertyId={selectedPropertyId} propertyName={activeProperty?.name} />
                                    )
                                ) : (
                                    <>
                                        <AgentPulse orgId={org.id} module={AGENT_PULSE_BY_TAB.reports} consoleTab="agent_console" />
                                        <ImportReportsView
                                            organizationId={org.id}
                                            propertyId={selectedPropertyId === 'all' ? undefined : selectedPropertyId}
                                        />
                                    </>
                                )}
                            </div>
                        )}

                        {activeTab === 'users' && (
                            <UserDirectory
                                key="users-tab"
                                orgId={org?.id}
                                orgName={org?.name}
                                properties={properties}
                                onUserUpdated={fetchOrgUsers}
                            />
                        )}

                        {activeTab === 'diesel_logger' && selectedPropertyId === 'all' && (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <div className="w-16 h-16 bg-amber-100 rounded-full flex items-center justify-center mb-4">
                                    <Fuel className="w-8 h-8 text-amber-600" />
                                </div>
                                <h3 className="text-lg font-bold text-gray-900 mb-2">Select a Property</h3>
                                <p className="text-sm text-gray-500 max-w-xs">Please select a specific property from the dropdown above to view diesel logs.</p>
                            </div>
                        )}
                        {activeTab === 'diesel_logger' && selectedPropertyId !== 'all' && (
                            <DieselStaffDashboard propertyId={selectedPropertyId} />
                        )}

                        {activeTab === 'diesel' && (
                            <>
                                <AgentPulse orgId={org?.id} module={AGENT_PULSE_BY_TAB.diesel} consoleTab="agent_console" className="mb-3" />
                                <DieselAnalyticsDashboard
                                    key="diesel-tab"
                                    propertyId={selectedPropertyId === 'all' ? undefined : selectedPropertyId}
                                    orgId={org?.id}
                                />
                            </>
                        )}

                        {activeTab === 'electricity_logger' && selectedPropertyId === 'all' && (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <div className="w-16 h-16 bg-amber-100 rounded-full flex items-center justify-center mb-4">
                                    <Zap className="w-8 h-8 text-amber-600" />
                                </div>
                                <h3 className="text-lg font-bold text-gray-900 mb-2">Select a Property</h3>
                                <p className="text-sm text-gray-500 max-w-xs">Please select a specific property from the dropdown above to view electricity logs.</p>
                            </div>
                        )}
                        {activeTab === 'electricity_logger' && selectedPropertyId !== 'all' && (
                            <ElectricityStaffDashboard propertyId={selectedPropertyId} />
                        )}

                        {activeTab === 'electricity' && (
                            <>
                                <AgentPulse orgId={org?.id} module={AGENT_PULSE_BY_TAB.electricity} consoleTab="agent_console" className="mb-3" />
                                <ElectricityAnalyticsDashboard
                                    key="electricity-tab"
                                    propertyId={selectedPropertyId === 'all' ? undefined : selectedPropertyId}
                                    orgId={org?.id}
                                    properties={properties}
                                />
                            </>
                        )}

                        {activeTab === 'stock_reports' && org && (
                            selectedPropertyId !== 'all' ? (
                                <StockReportView key="stock-report-view" propertyId={selectedPropertyId} orgId={org.id} propertyName={activeProperty?.name} />
                            ) : (
                                <div key="stock-report-empty" className="flex flex-col items-center justify-center py-20 text-center">
                                    <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center mb-4">
                                        <Package className="w-8 h-8 text-primary" />
                                    </div>
                                    <h3 className="text-lg font-black text-slate-900 mb-2">Select a Property</h3>
                                    <p className="text-sm text-slate-500 max-w-md">Please select a specific property from the property selector above to view stock reports.</p>
                                </div>
                            )
                        )}

                        {activeTab === 'checklist' && (
                            <div key="checklist-tab" className="w-full min-h-screen bg-slate-50/50">
                                <AgentPulse orgId={org?.id} module={AGENT_PULSE_BY_TAB.checklist} consoleTab="agent_console" className="mb-3" />
                                <SOPDashboard
                                    propertyId={checklistPropertyId === 'all' ? undefined : checklistPropertyId}
                                    propertyIds={checklistPropertyId === 'all' ? allPropertyIds : undefined}
                                    headerRight={<NotificationBell />}
                                    propertySelector={
                                        <PropertySelectorPill
                                            properties={properties}
                                            selectedId={checklistPropertyId}
                                            isOpen={openDropdown === 'checklist'}
                                            onToggle={() => setOpenDropdown(openDropdown === 'checklist' ? null : 'checklist')}
                                            onSelect={(id) => {
                                                setChecklistPropertyId(id);
                                                setOpenDropdown(null);
                                            }}
                                            onClose={() => setOpenDropdown(null)}
                                        />
                                    }
                                />
                            </div>
                        )}



                        {/* Urgency tab content */}
                        {activeTab === 'escalation' && org && (
                            <div className="p-4 md:p-8 lg:p-12">
                                <EscalationHierarchyBuilder
                                    organizationId={org.id}
                                    propertyId={escalationPropertyId !== 'all' ? escalationPropertyId : undefined}
                                />
                            </div>
                        )}

                        {activeTab === 'rooms' && (
                            <div className="p-4 md:p-8 lg:p-12 space-y-6">
                                <div className="flex items-center justify-between">
                                    <div>
                                        <h2 className="text-xl font-black text-slate-900 tracking-tight">Meeting Rooms</h2>
                                        <p className="text-sm text-slate-500 font-medium mt-0.5">Manage meeting rooms and bookings across your properties</p>
                                    </div>
                                    {properties.length > 0 && (
                                        <div className="flex flex-col items-end">
                                            <span className="text-[10px] text-primary font-black uppercase tracking-widest">Active Context</span>
                                            <span className="text-xs font-bold text-slate-400">{roomsPropertyId === 'all' ? 'All Properties' : properties.find(p => p.id === roomsPropertyId)?.name}</span>
                                        </div>
                                    )}
                                </div>
                                {roomsPropertyId !== 'all' ? (
                                    <AdminRoomManager propertyId={roomsPropertyId} user={user!} />
                                ) : (
                                    <div className="flex flex-col items-center justify-center py-20 text-center">
                                        <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center mb-4">
                                            <DoorOpen className="w-8 h-8 text-primary" />
                                        </div>
                                        <h3 className="text-lg font-black text-slate-900 mb-2">Select a Property</h3>
                                        <p className="text-sm text-slate-500 max-w-md">Select a property from the dropdown above to manage its meeting rooms and bookings.</p>
                                    </div>
                                )}
                            </div>
                        )}

                        {activeTab === 'ppm' && org && (
                            <div className="w-full min-h-screen bg-white">
                                <AgentPulse orgId={org.id} module={AGENT_PULSE_BY_TAB.ppm} consoleTab="agent_console" className="mb-3" />
                                <PPMModule
                                    organizationId={org.id}
                                    propertyId={selectedPropertyId !== 'all' ? selectedPropertyId : undefined}
                                    properties={properties}
                                />
                            </div>
                        )}

                        {activeTab === 'assets' && org && (
                            <div className="w-full min-h-screen bg-white">
                                <AssetsModule
                                    organizationId={org.id}
                                    propertyId={selectedPropertyId !== 'all' ? selectedPropertyId : undefined}
                                    propertyName={selectedPropertyId !== 'all' ? properties.find(p => p.id === selectedPropertyId)?.name : undefined}
                                    properties={properties}
                                    canManage={assetCaps(membership as any).canManage}
                                />
                            </div>
                        )}

                        {activeTab === 'document_bank' && org && (
                            <div className="w-full min-h-screen bg-white">
                                <DocumentBank
                                    organizationId={org.id}
                                    propertyId={selectedPropertyId !== 'all' ? selectedPropertyId : ''}
                                />
                            </div>
                        )}

                        {activeTab === 'meetings' && org && (
                            <div className="w-full min-h-screen bg-white">
                                <MeetingsHome orgId={org.id} embedded />
                            </div>
                        )}

                        {isOrgSuperAdmin && assistantOpened && (
                            <div className={activeTab === 'meeting_assistant' ? 'w-full p-4 sm:p-6' : 'hidden'}>
                                <MeetingAssistantTab space="admin" />
                            </div>
                        )}

                        {activeTab === 'vendors' && org && (
                            <div className="w-full min-h-screen bg-white">
                                <AgentPulse orgId={org.id} module={AGENT_PULSE_BY_TAB.vendors} consoleTab="agent_console" className="mb-3" />
                                <VendorManagement organizationId={org.id} />
                            </div>
                        )}

                        {activeTab === 'super_tenants' && org && (
                            <SuperTenantOrgTab orgId={org.id} properties={properties} />
                        )}

                        {activeTab === 'settings' && <SettingsView />}
                        {activeTab === 'petty-cash' && (
                            <div className="w-full">
                                <PettyCashDashboard orgId={org?.id || orgSlugOrId} />
                            </div>
                        )}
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
                                        <span className="px-4 py-1.5 bg-amber-500 text-slate-900 rounded-full text-xs font-black uppercase tracking-wider">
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
                                                <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Organization</span>
                                                <span className="text-sm font-bold text-slate-900">
                                                    {org?.name || 'Not Assigned'}
                                                </span>
                                            </div>

                                            <div className="flex justify-between items-center py-3">
                                                <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Role</span>
                                                <span className="px-3 py-1 bg-indigo-100 text-indigo-700 rounded-lg text-xs font-bold capitalize">
                                                    {userRole}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        )}
                    </motion.div>
                </AnimatePresence>
            </>
            )}

                </>)}
</main>

            {/* Modals — outside the tab branches so they stay mounted on every tab */}
            {
                (showCreatePropModal || editingProperty) && (
                    <PropertyModal
                        property={editingProperty}
                        supportsOperationType={properties.some(p => 'operation_type' in p)}
                        onClose={() => { setShowCreatePropModal(false); setEditingProperty(null); }}
                        onSave={(data: any) => editingProperty ? handleUpdateProperty(editingProperty.id, data) : handleCreateProperty(data)}
                    />
                )
            }

            {
                showUserModal && (
                    <UserModal
                        user={editingUser}
                        onClose={() => { setShowUserModal(false); setEditingUser(null); }}
                        onSave={(data: any) => editingUser && handleUpdateUser(editingUser.user_id, data)}
                        allProperties={properties}
                        orgId={org?.id || ''}
                    />
                )
            }

            <InviteMemberModal
                isOpen={showAddMemberModal}
                onClose={() => setShowAddMemberModal(false)}
                orgId={org?.id || ''}
                orgName={org?.name || 'Organization'}
                properties={properties}
                onSuccess={() => {
                    fetchOrgUsers();
                    handleTabChange('users');
                }}
            />

            {/* Ticket Create Modal */}
            {org && (
                <TicketCreateModal
                    isOpen={showTicketCreateModal}
                    onClose={() => setShowTicketCreateModal(false)}
                    organizationId={org.id}
                    propertyId={selectedPropertyId === 'all' ? undefined : selectedPropertyId}
                    isAdminMode={true}
                    showInternalToggle={true}
                    showCriticalToggle={isOrgSuperAdmin || isOpsSuperAdmin}
                    onSuccess={(ticket) => {
                        invalidateCache('tickets-');
                        invalidateCache('spoc-dashboard-');
                        if (typeof window !== 'undefined') {
                            window.dispatchEvent(new CustomEvent('ticket-created', { detail: { ticket } }));
                            window.dispatchEvent(new CustomEvent('request-created', { detail: { ticket } }));
                        }
                    }}
                    organizations={(() => {
                        const orgs = org ? [org] : [];
                        // If user is from Autopilot Offices but viewing another org, add Autopilot to the list
                        if (membership?.org_name === 'Autopilot Offices' && membership.org_id && membership.org_id !== org?.id) {
                            orgs.push({ id: membership.org_id, name: membership.org_name, code: 'autopilot' });
                        }
                        return orgs;
                    })()}
                    properties={properties}
                />
            )}

            {/* Stock Scanner Modal */}
            {selectedPropertyId !== 'all' && (
                <StockMovementModal
                    isOpen={isScannerModalOpen}
                    onClose={() => setIsScannerModalOpen(false)}
                    propertyId={selectedPropertyId}
                    autoOpenScanner={true}
                    onSuccess={() => {/* Stats will refresh on tab change or memoized components */ }}
                />
            )}

            {/* Property Features Modal */}
            {showFeaturesModal && selectedPropertyForFeatures && (
                <PropertyFeaturesModal
                    propertyId={selectedPropertyForFeatures.id}
                    propertyName={selectedPropertyForFeatures.name}
                    onClose={() => {
                        setShowFeaturesModal(false);
                        setSelectedPropertyForFeatures(null);
                        fetchProperties(); // Refresh to show updated validation status
                    }}
                />
            )}

        </div>
    );
};

const DieselSphere = ({ percentage }: { percentage: number }) => {
    return (
        <div className="relative w-full aspect-square max-w-[200px] mx-auto group">
            {/* Outer Glass Sphere */}
            <div className="absolute inset-0 rounded-full border-4 border-white/20 bg-slate-900/10 backdrop-blur-[2px] shadow-2xl overflow-hidden group-hover:scale-105 transition-transform duration-700">
                {/* 3D Inner Shadow for Depth */}
                <div className="absolute inset-0 rounded-full shadow-[inset_0_10px_40px_rgba(0,0,0,0.5)] z-20" />

                {/* Liquid Fill */}
                <motion.div
                    initial={{ height: 0 }}
                    animate={{ height: `${percentage}%` }}
                    transition={{ duration: 2, ease: "circOut" }}
                    className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-amber-600 via-amber-500 to-amber-400"
                >
                    {/* Primary Wave */}
                    <motion.div
                        animate={{
                            x: [0, -100],
                        }}
                        transition={{
                            duration: 4,
                            repeat: Infinity,
                            ease: "linear",
                        }}
                        className="absolute top-0 left-0 w-[400%] h-8 bg-amber-400/50 -translate-y-1/2 opacity-60"
                        style={{
                            borderRadius: '38% 42% 35% 45%',
                        }}
                    />

                    {/* Secondary Wave */}
                    <motion.div
                        animate={{
                            x: [-100, 0],
                        }}
                        transition={{
                            duration: 6,
                            repeat: Infinity,
                            ease: "linear",
                        }}
                        className="absolute top-1 left-0 w-[400%] h-8 bg-amber-400/30 -translate-y-1/2 opacity-40"
                        style={{
                            borderRadius: '45% 35% 42% 38%',
                        }}
                    />

                    {/* Bubbles animation */}
                    {[...Array(5)].map((_, i) => (
                        <motion.div
                            key={i}
                            animate={{
                                y: [0, -40],
                                opacity: [0, 0.6, 0],
                                x: [0, (i % 2 === 0 ? 10 : -10)],
                            }}
                            transition={{
                                duration: 2 + i,
                                repeat: Infinity,
                                delay: i * 0.5,
                            }}
                            className="absolute bottom-0 rounded-full bg-white/30 backdrop-blur-sm"
                            style={{
                                width: 4 + (i * 2),
                                height: 4 + (i * 2),
                                left: `${20 + (i * 15)}%`,
                            }}
                        />
                    ))}
                </motion.div>

                {/* Reflection/Lighting Highlights */}
                <div className="absolute inset-0 rounded-full bg-gradient-to-tr from-transparent via-white/5 to-white/20 z-30 pointer-events-none" />
                <div className="absolute top-[10%] left-[15%] w-[25%] h-[15%] bg-white/20 rounded-full blur-[4px] rotate-[-25deg] z-30 pointer-events-none" />
                <div className="absolute bottom-[15%] right-[15%] w-[10%] h-[10%] bg-amber-500/20 rounded-full blur-[2px] z-30 pointer-events-none" />
            </div>

            {/* Percentage Display */}
            <div className="absolute inset-0 flex flex-col items-center justify-center z-40 pointer-events-none">
                <motion.span
                    initial={{ opacity: 0, scale: 0.5 }}
                    animate={{ opacity: 1, scale: 1 }}
                    className="text-4xl font-black text-white drop-shadow-[0_2px_4px_rgba(0,0,0,0.5)]"
                >
                    {Math.round(percentage)}
                    <span className="text-sm ml-0.5 opacity-80">%</span>
                </motion.span>
                <span className="text-[10px] font-bold text-white/60 uppercase tracking-widest drop-shadow-md">Consumption</span>
            </div>

            {/* Bottom Glow */}
            <div className={`absolute -bottom-4 left-1/2 -translate-x-1/2 w-[60%] h-4 bg-amber-500/20 blur-xl rounded-full transition-opacity duration-300 ${percentage > 0 ? 'opacity-100' : 'opacity-0'}`} />
        </div>
    );
};

const PROPERTY_CITIES = [
    'Bangalore', 'Delhi', 'Indore', 'Kolkata', 'Mumbai', 'Navi Mumbai', 'Noida', 'Thane'
];

// Sub-components
const PropertiesTab = ({ properties, onCreate, onEdit, onConfigure, onDelete, onUpdateCity }: any) => {
    const [searchQuery, setSearchQuery] = useState('');
    const [cityFilter, setCityFilter] = useState('all');
    const [savingCityId, setSavingCityId] = useState<string | null>(null);
    const [dbCities, setDbCities] = useState<string[]>([]);
    const [showAddCityModal, setShowAddCityModal] = useState(false);
    const [addCityTargetPropId, setAddCityTargetPropId] = useState<string | null>(null);
    const [newCityName, setNewCityName] = useState('');
    const [addCityError, setAddCityError] = useState('');
    const [isAddingCity, setIsAddingCity] = useState(false);

    useEffect(() => {
        fetch('/api/cities')
            .then(r => (r.ok ? r.json() : null))
            .then(d => {
                if (Array.isArray(d?.cities)) {
                    setDbCities(d.cities.map((c: any) => c.name).filter(Boolean));
                }
            })
            .catch(() => {});
    }, []);

    const cityOptions = Array.from(new Set([
        ...PROPERTY_CITIES,
        ...dbCities,
        ...properties.map((p: any) => p.city).filter(Boolean)
    ])).sort();

    const filteredProperties = properties.filter((prop: any) => {
        const q = searchQuery.trim().toLowerCase();
        const matchesSearch = !q ||
            prop.name?.toLowerCase().includes(q) ||
            prop.code?.toLowerCase().includes(q) ||
            prop.address?.toLowerCase().includes(q) ||
            prop.city?.toLowerCase().includes(q);
        const matchesCity =
            cityFilter === 'all' ? true :
            cityFilter === 'unmapped' ? !prop.city :
            prop.city === cityFilter;
        return matchesSearch && matchesCity;
    });

    const openAddCityDialog = (propId: string | null = null) => {
        setAddCityTargetPropId(propId);
        setNewCityName('');
        setAddCityError('');
        setShowAddCityModal(true);
    };

    const handleCreateCity = async (e: React.FormEvent) => {
        e.preventDefault();
        const name = newCityName.trim();
        if (!name) {
            setAddCityError('Please enter a city name.');
            return;
        }
        setIsAddingCity(true);
        setAddCityError('');
        try {
            const res = await fetch('/api/cities', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name }),
            });
            const data = await res.json().catch(() => ({}));
            const canonical = data?.city?.name || name;
            setDbCities(prev => (prev.includes(canonical) ? prev : [...prev, canonical]));
            const targetPropId = addCityTargetPropId;
            setShowAddCityModal(false);
            setAddCityTargetPropId(null);
            if (targetPropId) {
                await handleCitySelect(targetPropId, canonical);
            }
        } catch {
            setAddCityError('Failed to add city. Please try again.');
        } finally {
            setIsAddingCity(false);
        }
    };

    const handleCitySelect = async (propId: string, value: string) => {
        if (value === '__add_new__') {
            openAddCityDialog(propId);
            return;
        }
        setSavingCityId(propId);
        try {
            await onUpdateCity(propId, value || null);
            if (value && !dbCities.includes(value)) {
                setDbCities(prev => [...prev, value]);
            }
        } finally {
            setSavingCityId(null);
        }
    };

    return (
        <div className="space-y-5">
            <div className="flex flex-wrap justify-between items-center gap-3 bg-white p-4 rounded-2xl border border-slate-100 shadow-sm">
                <div className="flex flex-wrap items-center gap-3">
                    <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="Search properties or city..."
                            className="pl-10 pr-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold focus:outline-none focus:ring-2 focus:ring-emerald-100 w-64"
                        />
                    </div>
                    <select
                        value={cityFilter}
                        onChange={(e) => setCityFilter(e.target.value)}
                        aria-label="Filter properties by city"
                        className="px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-100"
                    >
                        <option value="all">All Cities ({properties.length})</option>
                        <option value="unmapped">Unmapped ({properties.filter((p: any) => !p.city).length})</option>
                        {cityOptions.map(c => (
                            <option key={c} value={c}>{c}</option>
                        ))}
                    </select>
                    <button
                        type="button"
                        onClick={() => openAddCityDialog(null)}
                        className="px-3.5 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl text-xs font-black text-slate-700 uppercase tracking-wider transition-colors"
                    >
                        + Add City
                    </button>
                </div>
                <button
                    onClick={onCreate}
                    className="flex items-center gap-2 px-5 py-2.5 bg-slate-900 text-white font-bold text-xs rounded-xl uppercase tracking-widest hover:bg-slate-800 transition-colors shadow-lg shadow-slate-200"
                >
                    <Plus className="w-4 h-4" /> Add Property
                </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
                {filteredProperties.map((prop: any) => (
                    <div key={prop.id} className="bg-white rounded-[2.5rem] border border-slate-100 shadow-sm hover:shadow-2xl hover:-translate-y-1 transition-all duration-300 group overflow-hidden flex flex-col">
                        {/* Image Header with aspect-ratio handling */}
                        <div className="relative h-56 bg-slate-50 overflow-hidden">
                            {prop.image_url ? (
                                <img
                                    src={prop.image_url}
                                    alt={prop.name}
                                    className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-110"
                                />
                            ) : (
                                <div className="w-full h-full flex flex-col items-center justify-center text-slate-200 gap-2">
                                    <Building2 className="w-16 h-16" />
                                    <span className="text-[10px] font-black uppercase tracking-widest text-slate-300">Standard Asset View</span>
                                </div>
                            )}

                            {/* Overlay Controls */}
                            <div className="absolute top-4 right-4 flex gap-2 translate-y-2 opacity-0 group-hover:translate-y-0 group-hover:opacity-100 transition-all duration-500">
                                <button
                                    onClick={() => onEdit(prop)}
                                    className="p-3 bg-white/90 backdrop-blur-xl text-slate-600 rounded-2xl hover:bg-blue-500 hover:text-white shadow-xl shadow-black/5 transition-all"
                                >
                                    <Edit className="w-4 h-4" />
                                </button>
                                <button
                                    onClick={() => onConfigure(prop)}
                                    title="Configure Features"
                                    className="p-3 bg-white/90 backdrop-blur-xl text-slate-600 rounded-2xl hover:bg-slate-900 hover:text-white shadow-xl shadow-black/5 transition-all"
                                >
                                    <Settings className="w-4 h-4" />
                                </button>
                                <button
                                    onClick={() => onDelete(prop.id)}
                                    className="p-3 bg-white/90 backdrop-blur-xl text-slate-600 rounded-2xl hover:bg-rose-500 hover:text-white shadow-xl shadow-black/5 transition-all"
                                >
                                    <Trash2 className="w-4 h-4" />
                                </button>
                            </div>

                            {/* Property Tag */}
                            <div className="absolute bottom-4 left-4 flex items-center gap-2">
                                <span className="px-3 py-1.5 bg-slate-900/80 backdrop-blur-md text-white text-[10px] font-black rounded-xl uppercase tracking-widest border border-white/10 shadow-lg">
                                    {prop.code}
                                </span>
                                {prop.city && (
                                    <span className="px-3 py-1.5 bg-emerald-600/90 backdrop-blur-md text-white text-[10px] font-black rounded-xl uppercase tracking-widest border border-white/10 shadow-lg">
                                        {prop.city}
                                    </span>
                                )}
                            </div>
                        </div>

                        <div className="p-8 flex-1 flex flex-col">
                            <h3 className="text-xl font-black text-slate-900 leading-tight mb-2 truncate decoration-blue-500 decoration-4">{prop.name}</h3>
                            <div className="flex items-start gap-2.5 text-slate-500 text-xs font-medium mb-4">
                                <MapPin className="w-4 h-4 mt-0.5 text-slate-400 shrink-0" />
                                <span className="line-clamp-2 leading-relaxed">{prop.address || 'No physical address registered'}</span>
                            </div>

                            {/* Quick City Mapping */}
                            <div className="mb-4">
                                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1 block">
                                    City {savingCityId === prop.id ? '(Saving...)' : ''}
                                </label>
                                <select
                                    value={prop.city || ''}
                                    disabled={savingCityId === prop.id}
                                    onChange={(e) => handleCitySelect(prop.id, e.target.value)}
                                    aria-label={`Map city for ${prop.name}`}
                                    className={`w-full px-3 py-2 rounded-xl border text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-100 transition-colors ${prop.city ? 'bg-slate-50 border-slate-200 text-slate-800' : 'bg-amber-50/60 border-amber-200 text-amber-800'}`}
                                >
                                    <option value="">-- Select City --</option>
                                    {cityOptions.map(c => (
                                        <option key={c} value={c}>{c}</option>
                                    ))}
                                    <option value="__add_new__">+ Add New City...</option>
                                </select>
                            </div>

                            {/* Validation badge */}
                            <div className="mb-6 flex flex-wrap gap-x-2 gap-y-2">
                                {prop.operation_type === 'capex' && (
                                    <span className="inline-flex items-center px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest border bg-amber-50 text-amber-700 border-amber-200">
                                        CAPEX only
                                    </span>
                                )}
                                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-widest border ${prop.validation_enabled !== false ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'}`}>
                                    <span className={`w-1.5 h-1.5 rounded-full ${prop.validation_enabled !== false ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                                    {prop.validation_enabled !== false ? 'Validation On' : 'Validation Off'}
                                </span>
                            </div>

                            <button
                                onClick={() => onConfigure(prop)}
                                className="w-full py-4 bg-slate-50 border border-slate-100 text-slate-900 font-bold rounded-2xl text-[10px] hover:bg-slate-900 hover:text-white hover:border-slate-900 transition-all mt-auto uppercase tracking-[0.2em] shadow-sm flex items-center justify-center gap-2"
                            >
                                <Settings className="w-3.5 h-3.5" /> Configure Property
                            </button>
                        </div>
                    </div>
                ))}
            </div>

            {showAddCityModal && (
                <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-md flex items-center justify-center z-[9998] p-4">
                    <motion.div
                        initial={{ scale: 0.95, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        className="bg-white rounded-[2rem] p-8 max-w-md w-full shadow-2xl relative border border-slate-100"
                    >
                        <button
                            type="button"
                            onClick={() => setShowAddCityModal(false)}
                            className="absolute right-6 top-5 text-slate-300 hover:text-slate-900 transition-colors"
                        >
                            <X className="w-5 h-5" />
                        </button>
                        <div className="flex items-center gap-3 mb-6">
                            <div className="w-11 h-11 bg-emerald-50 rounded-2xl flex items-center justify-center text-emerald-600">
                                <MapPin className="w-5 h-5" />
                            </div>
                            <div>
                                <h3 className="text-xl font-black text-slate-900">Add New City</h3>
                                <p className="text-slate-400 text-xs font-medium">
                                    {addCityTargetPropId ? 'Create a city and map it to this property.' : 'Add a city to map properties.'}
                                </p>
                            </div>
                        </div>
                        <form onSubmit={handleCreateCity} className="space-y-4">
                            <div>
                                <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">City Name</label>
                                <input
                                    type="text"
                                    autoFocus
                                    value={newCityName}
                                    onChange={(e) => { setNewCityName(e.target.value); setAddCityError(''); }}
                                    placeholder="e.g. Pune"
                                    className="w-full p-4 bg-slate-50 rounded-2xl border border-slate-100 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-100 transition-all"
                                />
                                {addCityError && <p className="text-xs font-bold text-rose-600 mt-1.5">{addCityError}</p>}
                            </div>
                            <div className="flex gap-3 pt-2">
                                <button
                                    type="button"
                                    onClick={() => setShowAddCityModal(false)}
                                    className="flex-1 py-3.5 font-black text-slate-500 bg-slate-50 rounded-2xl hover:bg-slate-100 transition-colors uppercase text-xs tracking-widest"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={isAddingCity}
                                    className="flex-1 py-3.5 font-black text-white bg-slate-900 rounded-2xl hover:bg-slate-800 transition-colors uppercase text-xs tracking-widest disabled:opacity-50"
                                >
                                    {isAddingCity ? 'Adding...' : 'Add City'}
                                </button>
                            </div>
                        </form>
                    </motion.div>
                </div>
            )}
        </div>
    );
};

const UsersTab = ({ users, orgId, allProperties, onEdit, onDelete }: any) => (
    <div className="bg-white border border-slate-100 rounded-3xl shadow-sm overflow-hidden">
        <div className="p-5 border-b border-slate-50 flex justify-between items-center">
            <h3 className="font-black text-slate-900">User Directory</h3>
            <div className="flex gap-2">
                <button className="p-2 bg-slate-50 text-slate-400 rounded-lg hover:text-slate-900 transition-colors">
                    <Filter className="w-4 h-4" />
                </button>
            </div>
        </div>
        <table className="w-full text-left">
            <thead className="bg-slate-50/50 border-b border-slate-100">
                <tr>
                    <th className="px-5 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Name</th>
                    <th className="px-5 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Active Role</th>
                    <th className="px-5 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Properties</th>
                    <th className="px-5 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Actions</th>
                </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
                {users.map((u: any) => (
                    <tr key={`${u.user_id}-${orgId}`} className="hover:bg-slate-50/30 transition-colors group">
                        <td className="px-5 py-4">
                            <div className="flex items-center gap-3">
                                <div className="w-8 h-8 bg-emerald-100 rounded-full flex items-center justify-center text-emerald-700 font-bold text-xs">
                                    {u.user?.full_name?.substring(0, 1) || 'U'}
                                </div>
                                <div>
                                    <p className="font-bold text-slate-900 text-sm">{u.user?.full_name || 'Unknown'}</p>
                                    <p className="text-[10px] text-slate-400 font-medium">{u.user?.email}</p>
                                </div>
                            </div>
                        </td>
                        <td className="px-5 py-4">
                            {u.role ? (
                                <span className={`px-2 py-1 rounded-lg text-[10px] font-black uppercase tracking-wide ${u.role === 'org_super_admin' ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-900 text-white'
                                    }`}>
                                    {u.role?.replace(/_/g, ' ')}
                                </span>
                            ) : u.propertyMemberships?.[0] ? (
                                <span className="px-2 py-1 rounded-lg text-[10px] font-black uppercase tracking-wide bg-indigo-50 text-indigo-600 border border-indigo-100">
                                    {u.propertyMemberships[0].role?.replace(/_/g, ' ')}
                                </span>
                            ) : (
                                <span className="text-[10px] font-bold text-slate-400 italic uppercase tracking-wider">
                                    No Assignment
                                </span>
                            )}
                        </td>
                        <td className="px-5 py-4">
                            <div className="flex flex-wrap gap-1.5 max-w-[280px]">
                                {u.role === 'org_super_admin' ? (
                                    // Super Admins see all properties
                                    allProperties.map((p: any) => (
                                        <div key={p.id} className="bg-emerald-50 text-emerald-700 px-2 py-1 rounded-md text-[9px] font-black border border-emerald-100 flex items-center gap-1">
                                            <Building2 className="w-3 h-3" />
                                            {p.name}
                                            <span className="opacity-50 text-[8px] tracking-tighter ml-1 font-bold">ALL ACCESS</span>
                                        </div>
                                    ))
                                ) : (
                                    // Others see assigned properties with their specific roles
                                    u.propertyMemberships?.map((pm: any) => (
                                        <div key={pm.property_id} className="bg-slate-50 text-slate-600 px-2 py-1 rounded-md text-[9px] font-black border border-slate-100 flex items-center gap-1 group/chip hover:bg-white transition-colors">
                                            <Building2 className="w-3 h-3 text-slate-400" />
                                            {pm.property_name}
                                            <span className="bg-slate-200 text-slate-500 px-1 py-0.5 rounded text-[8px] ml-1 uppercase letter-spacing-tight">
                                                {pm.role?.replace(/_/g, ' ')}
                                            </span>
                                        </div>
                                    ))
                                )}
                                {u.role !== 'org_super_admin' && (!u.propertyMemberships || u.propertyMemberships.length === 0) && (
                                    <span className="text-slate-300 text-[10px] italic">No directly assigned properties</span>
                                )}
                            </div>
                        </td>
                        <td className="px-5 py-4">
                            <div className="flex items-center gap-2">
                                <button onClick={() => onEdit(u)} className="p-2 text-slate-400 hover:text-emerald-600 transition-colors">
                                    <Edit className="w-4 h-4" />
                                </button>
                                <button onClick={() => onDelete(u.user_id)} className="p-2 text-slate-400 hover:text-rose-600 transition-colors">
                                    <Trash2 className="w-4 h-4" />
                                </button>
                            </div>
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    </div>
);

const PropertyModal = ({ property, supportsOperationType, onClose, onSave }: any) => {
    const [name, setName] = useState(property?.name || '');
    const [operationType, setOperationType] = useState<'opex' | 'capex'>(property?.operation_type === 'capex' ? 'capex' : 'opex');
    const [code, setCode] = useState(property?.code || '');
    const [address, setAddress] = useState(property?.address || '');
    const [city, setCity] = useState(property?.city || '');
    const [imageUrl, setImageUrl] = useState(property?.image_url || '');
    const [validationEnabled, setValidationEnabled] = useState<boolean>(property?.validation_enabled !== false);
    const [isDragging, setIsDragging] = useState(false);
    const [isUploading, setIsUploading] = useState(false);

    const uploadFile = async (file: File) => {
        setIsUploading(true);
        try {
            const formData = new FormData();
            formData.append('file', file);
            const res = await fetch('/api/properties/upload-image', {
                method: 'POST',
                body: formData,
            });
            const data = await res.json();
            if (res.ok && data.url) {
                setImageUrl(data.url);
            } else {
                alert('Failed to upload image: ' + (data.error || 'Unknown error'));
            }
        } catch (err: any) {
            console.error('Upload error:', err);
            alert('Image upload error: ' + err.message);
        } finally {
            setIsUploading(false);
        }
    };

    const handleImageChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            uploadFile(file);
        }
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (file) {
            uploadFile(file);
        }
    };

    return (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-md flex items-center justify-center z-[9998] p-4">
            <motion.div
                initial={{ scale: 0.95, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="bg-white/90 backdrop-blur-xl rounded-[2.5rem] p-10 max-w-md w-full shadow-2xl relative overflow-hidden max-h-[85vh] overflow-y-auto custom-scrollbar border border-white/20"
            >
                <button onClick={onClose} className="absolute right-6 top-5 text-slate-300 hover:text-slate-900 transition-colors">
                    <X className="w-6 h-6" />
                </button>
                <div className="flex items-center gap-4 mb-8">
                    <div className="w-12 h-12 bg-emerald-50 rounded-2xl flex items-center justify-center text-emerald-600">
                        <Building2 className="w-6 h-6" />
                    </div>
                    <div>
                        <h3 className="text-2xl font-black text-slate-900 leading-tight">
                            {property ? 'Edit Property' : 'Add Property'}
                        </h3>
                        <p className="text-slate-400 text-sm font-medium">Define your physical asset details.</p>
                    </div>
                </div>

                <div className="space-y-5">
                    <div>
                        <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">Property Name</label>
                        <input type="text" value={name} onChange={e => setName(e.target.value)} className="w-full p-4 bg-slate-50 rounded-2xl border border-slate-100 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-100 transition-all" placeholder="e.g. Skyline Towers" />
                    </div>
                    <div>
                        <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">Property Code</label>
                        <input type="text" value={code} onChange={e => setCode(e.target.value)} className="w-full p-4 bg-slate-50 rounded-2xl border border-slate-100 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-100 transition-all" placeholder="e.g. SKY-01" />
                    </div>
                    <div>
                        <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">Address</label>
                        <input type="text" value={address} onChange={e => setAddress(e.target.value)} className="w-full p-4 bg-slate-50 rounded-2xl border border-slate-100 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-100 transition-all" placeholder="123 Main St, City" />
                    </div>
                    <div>
                        <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">City</label>
                        <input
                            type="text"
                            list="org-property-cities"
                            value={city}
                            onChange={e => setCity(e.target.value)}
                            className="w-full p-4 bg-slate-50 rounded-2xl border border-slate-100 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-100 transition-all"
                            placeholder="Select or type city (e.g. Mumbai)"
                        />
                        <datalist id="org-property-cities">
                            {PROPERTY_CITIES.map(c => <option key={c} value={c} />)}
                        </datalist>
                    </div>

                    <div>
                        <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">Property Image</label>
                        <div
                            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                            onDragLeave={() => setIsDragging(false)}
                            onDrop={handleDrop}
                            className={`relative h-40 rounded-2xl border-2 border-dashed transition-all duration-300 flex flex-col items-center justify-center overflow-hidden bg-slate-50 ${isDragging ? 'border-emerald-500 bg-emerald-50/50' : 'border-slate-200'
                                }`}
                        >
                            {isUploading ? (
                                <div className="flex flex-col items-center gap-2">
                                    <div className="w-8 h-8 border-3 border-emerald-500 border-t-transparent rounded-full animate-spin" />
                                    <p className="text-[10px] font-black text-slate-500 uppercase tracking-tight">Uploading photo...</p>
                                </div>
                            ) : imageUrl ? (
                                <>
                                    <img src={imageUrl} alt="Preview" className="w-full h-full object-cover" />
                                    <button
                                        type="button"
                                        onClick={() => setImageUrl('')}
                                        className="absolute top-2 right-2 p-1.5 bg-rose-500 text-white rounded-full shadow-lg hover:bg-rose-600 transition-colors"
                                    >
                                        <X className="w-3 h-3" />
                                    </button>
                                </>
                            ) : (
                                <div className="flex flex-col items-center gap-2 pointer-events-none">
                                    <div className="w-10 h-10 bg-white rounded-xl shadow-sm flex items-center justify-center text-slate-400">
                                        <Plus className="w-5 h-5" />
                                    </div>
                                    <div className="text-center">
                                        <p className="text-[10px] font-black text-slate-500 uppercase tracking-tight">Drop Image Here</p>
                                        <p className="text-[9px] text-slate-400 font-bold">or click to browse</p>
                                    </div>
                                </div>
                            )}
                            <input
                                type="file"
                                accept="image/*"
                                onChange={handleImageChange}
                                disabled={isUploading}
                                className="absolute inset-0 opacity-0 cursor-pointer disabled:cursor-not-allowed"
                            />
                        </div>
                    </div>

                    {/* OPEX / CAPEX only. Hidden until the operation_type column exists. */}
                    {supportsOperationType && (
                        <div>
                            <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">Property Type</label>
                            <div className="grid grid-cols-2 gap-2">
                                {([
                                    { id: 'opex', label: 'OPEX', hint: 'Operational, uses the app daily' },
                                    { id: 'capex', label: 'CAPEX only', hint: 'Project or fit-out, no operations' },
                                ] as const).map(o => (
                                    <button
                                        key={o.id}
                                        type="button"
                                        onClick={() => setOperationType(o.id)}
                                        aria-pressed={operationType === o.id}
                                        className={`text-left px-4 py-3 rounded-2xl border transition-colors ${operationType === o.id ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-100 bg-slate-50 text-slate-700 hover:bg-slate-100'}`}
                                    >
                                        <span className="block text-sm font-black">{o.label}</span>
                                        <span className={`block text-[11px] mt-0.5 ${operationType === o.id ? 'text-slate-300' : 'text-slate-400'}`}>{o.hint}</span>
                                    </button>
                                ))}
                            </div>
                            <p className="text-[11px] text-slate-400 mt-1.5">CAPEX-only properties are left out of the App usage report.</p>
                        </div>
                    )}

                    {/* Validation Flow Toggle */}
                    <div className="flex items-center justify-between p-4 bg-slate-50 rounded-2xl border border-slate-100">
                        <div>
                            <p className="text-sm font-black text-slate-800">Client Validation Flow</p>
                            <p className="text-xs text-slate-400 mt-0.5">When enabled, tenants must approve completed tickets before they close</p>
                        </div>
                        <button
                            type="button"
                            onClick={() => setValidationEnabled(v => !v)}
                            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${validationEnabled ? 'bg-emerald-500' : 'bg-slate-300'}`}
                        >
                            <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${validationEnabled ? 'translate-x-6' : 'translate-x-1'}`} />
                        </button>
                    </div>

                    <div className="flex gap-3 mt-8">
                        <button onClick={onClose} className="flex-1 py-4 font-black text-slate-400 bg-slate-50 rounded-2xl hover:bg-slate-100 transition-colors uppercase text-xs tracking-widest">Cancel</button>
                        <button onClick={() => onSave({ name, code, address, city: city.trim() || null, image_url: imageUrl, validation_enabled: validationEnabled, ...(supportsOperationType ? { operation_type: operationType } : {}) })} className="flex-1 py-4 font-black text-white bg-slate-900 rounded-2xl hover:bg-slate-800 transition-colors shadow-lg shadow-slate-200 uppercase text-xs tracking-widest flex items-center justify-center gap-2">
                            <Check className="w-4 h-4" /> {property ? 'Update' : 'Create'}
                        </button>
                    </div>
                </div>
            </motion.div>
        </div>
    );
}

const UserModal = ({ user, onClose, onSave, allProperties = [], orgId = '' }: any) => {
    const [fullName, setFullName] = useState(user?.user?.full_name || '');
    const [phone, setPhone] = useState(user?.user?.phone || '');
    const [orgRole, setOrgRole] = useState(user?.role || 'org_admin');

    // Property assignment state (only for property-level users)
    const isPropertyUser = !user?.role || user?.role === '';
    const currentPropIds: string[] = (user?.propertyMemberships || []).map((pm: any) => pm.property_id);
    const [assigningPropId, setAssigningPropId] = useState('');
    const [propAssignRole, setPropAssignRole] = useState('property_admin');
    const [assignedProps, setAssignedProps] = useState<{ property_id: string; property_name: string; role: string }[]>(
        (user?.propertyMemberships || []).map((pm: any) => ({
            property_id: pm.property_id,
            property_name: pm.property_name,
            role: pm.role,
        }))
    );
    const [propSaving, setPropSaving] = useState(false);
    const [propError, setPropError] = useState('');

    const unassignedProps = allProperties.filter((p: any) => !assignedProps.find(a => a.property_id === p.id));

    const handleAddProperty = async () => {
        if (!assigningPropId) return;
        setPropSaving(true);
        setPropError('');
        try {
            const res = await fetch('/api/users/assign-property', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    userId: user.user_id,
                    propertyId: assigningPropId,
                    role: propAssignRole,
                    organizationId: orgId,
                    action: 'add',
                }),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({ error: 'Failed' }));
                setPropError(data.error || 'Failed');
                return;
            }
            const data = await res.json();
            const prop = allProperties.find((p: any) => p.id === assigningPropId);
            setAssignedProps(prev => [...prev, { property_id: assigningPropId, property_name: prop?.name || '', role: propAssignRole }]);
            setAssigningPropId('');
        } catch {
            setPropError('Network error');
        } finally {
            setPropSaving(false);
        }
    };

    const handleRemoveProperty = async (propId: string) => {
        setPropSaving(true);
        setPropError('');
        try {
            const res = await fetch('/api/users/assign-property', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    userId: user.user_id,
                    propertyId: propId,
                    organizationId: orgId,
                    action: 'remove',
                }),
            });
            if (res.ok) {
                setAssignedProps(prev => prev.filter(p => p.property_id !== propId));
            }
        } catch {
            setPropError('Network error');
        } finally {
            setPropSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-md flex items-center justify-center z-[9998] p-4">
            <motion.div
                initial={{ scale: 0.95, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="bg-white/90 backdrop-blur-xl rounded-[2.5rem] p-10 max-w-lg w-full shadow-2xl relative border border-white/20 max-h-[90vh] overflow-y-auto"
            >
                <button onClick={onClose} className="absolute right-6 top-5 text-slate-300 hover:text-slate-900 transition-colors">
                    <X className="w-6 h-6" />
                </button>
                <div className="flex items-center gap-4 mb-8">
                    <div className="w-12 h-12 bg-indigo-50 rounded-2xl flex items-center justify-center text-indigo-600">
                        <Users className="w-6 h-6" />
                    </div>
                    <div>
                        <h3 className="text-2xl font-black text-slate-900 leading-tight">Edit User</h3>
                        <p className="text-slate-400 text-sm font-medium">{user?.user?.email}</p>
                    </div>
                </div>

                <div className="space-y-5">
                    <div>
                        <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">Full Name</label>
                        <input type="text" value={fullName} onChange={e => setFullName(e.target.value)} className="w-full p-4 bg-slate-50 rounded-2xl border border-slate-100 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-100" />
                    </div>
                    <div>
                        <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">Phone Number</label>
                        <input type="text" value={phone} onChange={e => setPhone(e.target.value)} className="w-full p-4 bg-slate-50 rounded-2xl border border-slate-100 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-100" />
                    </div>
                    {user?.role && (
                        <div>
                            <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1.5 block">Organization Role</label>
                            <select value={orgRole} onChange={e => setOrgRole(e.target.value)} className="w-full p-4 bg-slate-50 rounded-2xl border border-slate-100 font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-100 appearance-none">
                                <option value="org_super_admin">Super Admin</option>
                                <option value="org_admin">Admin</option>
                            </select>
                        </div>
                    )}

                    {/* Property Access Manager — shown for property-level users */}
                    {isPropertyUser && (
                        <div className="pt-2 border-t border-slate-100">
                            <label className="text-xs font-black text-slate-400 uppercase tracking-widest mb-3 block flex items-center gap-2">
                                <Building2 className="w-3.5 h-3.5" /> Property Access
                            </label>

                            {/* Current assignments */}
                            <div className="space-y-2 mb-3">
                                {assignedProps.length === 0 && (
                                    <p className="text-xs text-slate-400 italic">No properties assigned yet.</p>
                                )}
                                {assignedProps.map(pm => (
                                    <div key={pm.property_id} className="flex items-center justify-between px-3 py-2.5 bg-slate-50 border border-slate-100 rounded-xl">
                                        <div>
                                            <span className="text-sm font-bold text-slate-800">{pm.property_name}</span>
                                            <span className="ml-2 text-[10px] font-black uppercase text-slate-400 bg-slate-200 px-1.5 py-0.5 rounded">{pm.role?.replace(/_/g, ' ')}</span>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => handleRemoveProperty(pm.property_id)}
                                            disabled={propSaving}
                                            className="p-1.5 text-slate-300 hover:text-rose-500 transition-colors rounded-lg hover:bg-rose-50"
                                        >
                                            <X className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                                ))}
                            </div>

                            {/* Add new property */}
                            {unassignedProps.length > 0 && (
                                <div className="flex gap-2">
                                    <select
                                        value={assigningPropId}
                                        onChange={e => setAssigningPropId(e.target.value)}
                                        className="flex-1 px-3 py-2.5 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold text-slate-900 focus:outline-none appearance-none"
                                    >
                                        <option value="">+ Add property…</option>
                                        {unassignedProps.map((p: any) => (
                                            <option key={p.id} value={p.id}>{p.name}</option>
                                        ))}
                                    </select>
                                    <select
                                        value={propAssignRole}
                                        onChange={e => setPropAssignRole(e.target.value)}
                                        className="px-3 py-2.5 bg-slate-50 border border-slate-100 rounded-xl text-sm font-bold text-slate-900 focus:outline-none appearance-none"
                                    >
                                        <option value="property_admin">Admin</option>
                                        <option value="staff">Staff</option>
                                        <option value="mst">MST</option>
                                        <option value="security">Security</option>
                                        <option value="tenant">Tenant</option>
                                    </select>
                                    <button
                                        type="button"
                                        onClick={handleAddProperty}
                                        disabled={!assigningPropId || propSaving}
                                        className="px-4 py-2.5 bg-slate-900 text-white rounded-xl text-sm font-black disabled:opacity-40 hover:bg-slate-800 transition-colors"
                                    >
                                        {propSaving ? '…' : 'Add'}
                                    </button>
                                </div>
                            )}
                            {propError && <p className="text-xs text-rose-500 font-bold mt-2">{propError}</p>}
                        </div>
                    )}

                    <div className="flex gap-3 mt-8">
                        <button onClick={onClose} className="flex-1 py-4 font-black text-slate-400 bg-slate-50 rounded-2xl hover:bg-slate-100 transition-colors uppercase text-xs tracking-widest">Cancel</button>
                        <button onClick={() => onSave({ full_name: fullName, phone, orgRole })} className="flex-1 py-4 font-black text-white bg-slate-900 rounded-2xl hover:bg-slate-800 transition-colors uppercase text-xs tracking-widest">
                            Save Changes
                        </button>
                    </div>
                </div>
            </motion.div>
        </div>
    );
}

const RevenueTab = ({ properties, selectedPropertyId }: { properties: any[], selectedPropertyId: string }) => {
    const [vendors, setVendors] = useState<any[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [selectedProperty, setSelectedProperty] = useState(selectedPropertyId);
    const [isManageModalOpen, setIsManageModalOpen] = useState(false);
    const [vendorToEdit, setVendorToEdit] = useState<any | null>(null);
    const supabase = createClient();

    useEffect(() => {
        setSelectedProperty(selectedPropertyId);
    }, [selectedPropertyId]);

    useEffect(() => {
        fetchRevenueData();
    }, [selectedProperty]);

    const fetchRevenueData = async () => {
        setIsLoading(true);
        try {
            let query = supabase.from('vendors').select('*, properties(name), vendor_daily_revenue(*)');
            if (selectedProperty !== 'all') {
                query = query.eq('property_id', selectedProperty);
            }
            const { data, error } = await query;
            if (error) throw error;
            setVendors(data || []);
        } catch (err) {
            console.error('Error fetching revenue:', err);
        } finally {
            setIsLoading(false);
        }
    };

    const handleExportAll = () => {
        const headers = ['Property', 'Shop Name', 'Owner', 'Commission %', 'Revenue', 'Commission Due'];
        const rows = vendors.map(v => {
            const rev = v.vendor_daily_revenue?.reduce((sum: number, r: any) => sum + r.revenue_amount, 0) || 0;
            const comm = (rev * (v.commission_rate / 100)).toFixed(2);
            return [v.properties?.name, v.shop_name, v.owner_name, v.commission_rate + '%', rev, comm];
        });

        const csvContent = "data:text/csv;charset=utf-8,"
            + headers.join(",") + "\n"
            + rows.map(e => e.join(",")).join("\n");

        const encodedUri = encodeURI(csvContent);
        const link = document.createElement("a");
        link.setAttribute("href", encodedUri);
        link.setAttribute("download", `organization_revenue_report.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    if (isLoading) return <div className="p-12 text-center text-slate-400 font-bold italic">Gathering intelligence...</div>;

    const totalRevenue = vendors.reduce((acc, v) => acc + (v.vendor_daily_revenue?.reduce((sum: number, r: any) => sum + r.revenue_amount, 0) || 0), 0);
    const totalCommission = vendors.reduce((acc, v) => {
        const rev = v.vendor_daily_revenue?.reduce((sum: number, r: any) => sum + r.revenue_amount, 0) || 0;
        return acc + (rev * (v.commission_rate / 100));
    }, 0);

    return (
        <div className="space-y-8">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white p-5 rounded-3xl border border-slate-100 shadow-sm">
                <div>
                    <h2 className="text-xl font-black text-slate-900 leading-tight">Revenue Analytics</h2>
                    <p className="text-slate-500 text-sm font-medium">Cross-property financial oversight.</p>
                </div>
                <div className="flex items-center gap-3 w-full md:w-auto">
                    <select
                        value={selectedProperty}
                        onChange={(e) => setSelectedProperty(e.target.value)}
                        className="flex-1 md:flex-none p-3.5 bg-slate-50 border border-slate-100 rounded-2xl font-black text-slate-900 text-xs focus:ring-2 focus:ring-blue-100 outline-none"
                    >
                        <option value="all">All Properties</option>
                        {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <button
                        onClick={() => {
                            if (selectedProperty === 'all') {
                                alert('Please select a specific property from the dropdown to add a vendor.');
                                return;
                            }
                            setVendorToEdit(null);
                            setIsManageModalOpen(true);
                        }}
                        className="p-3.5 bg-indigo-600 text-white rounded-2xl font-black text-xs hover:bg-indigo-500 transition-all flex items-center gap-2"
                    >
                        <Plus className="w-4 h-4" /> Add Vendor
                    </button>
                    <button
                        onClick={handleExportAll}
                        className="p-3.5 bg-slate-900 text-white rounded-2xl font-black text-xs hover:bg-slate-800 transition-all flex items-center gap-2"
                    >
                        <FileDown className="w-4 h-4" /> Export All
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                <div className="bg-white p-8 rounded-[32px] border border-slate-100 shadow-sm relative overflow-hidden group">
                    <div className="absolute top-0 right-0 w-32 h-32 bg-blue-50/50 rounded-full -mr-16 -mt-16 group-hover:scale-110 transition-transform duration-500" />
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1 relative z-10">Total Revenue</p>
                    <p className="text-3xl font-black text-slate-900 relative z-10">₹{totalRevenue.toLocaleString()}</p>
                </div>
                <div className="bg-white p-8 rounded-[32px] border border-slate-100 shadow-sm relative overflow-hidden group">
                    <div className="absolute top-0 right-0 w-32 h-32 bg-emerald-50/50 rounded-full -mr-16 -mt-16 group-hover:scale-110 transition-transform duration-500" />
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1 relative z-10">Total Commission</p>
                    <p className="text-3xl font-black text-emerald-600 relative z-10">₹{totalCommission.toLocaleString()}</p>
                </div>
                <div className="bg-white p-8 rounded-[32px] border border-slate-100 shadow-sm relative overflow-hidden group">
                    <div className="absolute top-0 right-0 w-32 h-32 bg-amber-50/50 rounded-full -mr-16 -mt-16 group-hover:scale-110 transition-transform duration-500" />
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1 relative z-10">Total Vendors</p>
                    <p className="text-3xl font-black text-slate-900 relative z-10">{vendors.length}</p>
                </div>
            </div>

            <div className="bg-white border border-slate-100 rounded-[32px] overflow-hidden shadow-sm">
                <div className="overflow-x-auto">
                    <table className="w-full text-left">
                        <thead className="bg-slate-50/50 border-b border-slate-100">
                            <tr>
                                <th className="px-8 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest">Property / Shop</th>
                                <th className="px-8 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest">Vendor</th>
                                <th className="px-8 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">Comm %</th>
                                <th className="px-8 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest text-right">Revenue</th>
                                <th className="px-8 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">Last Entry</th>
                                <th className="px-8 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest text-right">Commission</th>
                                <th className="px-8 py-5 text-[10px] font-black text-slate-400 uppercase tracking-widest text-right">Actions</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-50">
                            {vendors.length === 0 ? (
                                <tr>
                                    <td colSpan={7} className="px-8 py-16 text-center text-slate-400 font-bold italic">No vendor data available.</td>
                                </tr>
                            ) : (
                                vendors.map((v) => {
                                    const rev = v.vendor_daily_revenue?.reduce((sum: number, r: any) => sum + r.revenue_amount, 0) || 0;
                                    const comm = rev * (v.commission_rate / 100);
                                    const lastEntry = v.vendor_daily_revenue?.reduce((latest: string | null, r: any) =>
                                        !latest || r.revenue_date > latest ? r.revenue_date : latest, null as string | null);
                                    const lastEntryDisplay = lastEntry
                                        ? new Date(lastEntry).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
                                        : '—';
                                    return (
                                        <tr key={v.id} className="hover:bg-slate-50/50 transition-colors group">
                                            <td className="px-8 py-5">
                                                <div>
                                                    <p className="font-black text-slate-900 text-sm group-hover:text-blue-600 transition-colors uppercase tracking-tight">{v.shop_name}</p>
                                                    <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-0.5">{v.properties?.name}</p>
                                                </div>
                                            </td>
                                            <td className="px-8 py-5 text-sm font-bold text-slate-600">{v.owner_name}</td>
                                            <td className="px-8 py-5 text-center">
                                                <span className="px-3 py-1 bg-slate-100 rounded-lg text-[10px] font-black text-slate-500 uppercase tracking-wider">{v.commission_rate}%</span>
                                            </td>
                                            <td className="px-8 py-5 text-right font-black text-sm text-slate-900">₹{(Number(rev) || 0).toLocaleString()}</td>
                                            <td className="px-8 py-5 text-center text-xs font-bold text-slate-500">{lastEntryDisplay}</td>
                                            <td className="px-8 py-5 text-right font-black text-sm text-emerald-600">₹{(Number(comm) || 0).toLocaleString()}</td>
                                            <td className="px-8 py-5 text-right">
                                                <div className="flex items-center justify-end gap-2">
                                                    <button
                                                        onClick={() => {
                                                            setVendorToEdit(v);
                                                            setIsManageModalOpen(true);
                                                        }}
                                                        className="p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600 rounded-lg transition-colors"
                                                    >
                                                        <Settings className="w-4 h-4" />
                                                    </button>
                                                    <button
                                                        onClick={async () => {
                                                            if (confirm('Are you sure you want to delete this vendor? This cannot be undone.')) {
                                                                try {
                                                                    const res = await fetch(`/api/properties/${v.property_id}/vendors?id=${v.id}`, { method: 'DELETE' });
                                                                    if (res.ok) fetchRevenueData();
                                                                    else alert('Failed to delete vendor');
                                                                } catch (e) {
                                                                    console.error(e);
                                                                }
                                                            }
                                                        }}
                                                        className="p-2 text-red-400 hover:bg-red-50 hover:text-red-600 rounded-lg transition-colors"
                                                    >
                                                        <X className="w-4 h-4" />
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {isManageModalOpen && (
                <VendorManagementModal
                    isOpen={isManageModalOpen}
                    onClose={() => setIsManageModalOpen(false)}
                    propertyId={vendorToEdit?.property_id || selectedProperty}
                    vendorToEdit={vendorToEdit}
                    onSuccess={() => fetchRevenueData()}
                />
            )}
        </div>
    );
};

const VisitorsTab = ({ properties, selectedPropertyId }: { properties: any[], selectedPropertyId: string }) => {
    const [visitors, setVisitors] = useState<any[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [selectedProperty, setSelectedProperty] = useState(selectedPropertyId);
    const [searchTerm, setSearchTerm] = useState('');
    const [selectedVisitor, setSelectedVisitor] = useState<any | null>(null);
    const [dateFilter, setDateFilter] = useState<'all' | 'today' | 'week' | 'month'>('all');
    const supabase = createClient();

    useEffect(() => {
        setSelectedProperty(selectedPropertyId);
    }, [selectedPropertyId]);

    useEffect(() => {
        const init = async () => {
            await fetchVisitors();
        };
        init();
    }, [selectedProperty, dateFilter]);

    const fetchVisitors = async () => {
        setIsLoading(true);
        try {
            // Use API routes (admin client) instead of direct Supabase query to avoid RLS restrictions
            const targetProperties = selectedProperty === 'all'
                ? properties.map((p: any) => p.id)
                : [selectedProperty];

            const allVisitors: any[] = [];

            for (const propId of targetProperties) {
                const params = new URLSearchParams();
                if (dateFilter !== 'all') params.set('date', dateFilter); // API uses 'date' param
                const res = await fetch(`/api/vms/${propId}?${params.toString()}`);
                if (res.ok) {
                    const data = await res.json();
                    const visitors = Array.isArray(data) ? data : (data.visitors || data.data || []);
                    // Attach property name from the properties prop
                    const prop = properties.find((p: any) => p.id === propId);
                    allVisitors.push(...visitors.map((v: any) => ({
                        ...v,
                        properties: { name: prop?.name || '' },
                    })));
                }
            }

            // Sort by checkin_time descending
            allVisitors.sort((a, b) => new Date(b.checkin_time).getTime() - new Date(a.checkin_time).getTime());
            setVisitors(allVisitors);
        } catch (err) {
            console.error('Error fetching visitors:', err);
        } finally {
            setIsLoading(false);
        }
    };

    const filteredVisitors = visitors.filter(v =>
        v.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        v.visitor_id.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (v.mobile && v.mobile.includes(searchTerm))
    );

    const getDuration = (checkin: string, checkout: string | null) => {
        const start = new Date(checkin);
        const end = checkout ? new Date(checkout) : new Date();
        const diffMs = end.getTime() - start.getTime();
        const hours = Math.floor(diffMs / (1000 * 60 * 60));
        const mins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));
        return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
    };

    const handleExport = () => {
        const headers = ['Visitor ID', 'Property', 'Name', 'Mobile', 'Category', 'Host', 'Check In', 'Status'];
        const rows = filteredVisitors.map(v => [
            v.visitor_id,
            v.properties?.name || 'Unknown',
            v.name,
            v.mobile || '-',
            v.category,
            v.whom_to_meet,
            new Date(v.checkin_time).toLocaleString(),
            v.status
        ]);

        const csvContent = "data:text/csv;charset=utf-8,"
            + headers.join(",") + "\n"
            + rows.map(e => e.join(",")).join("\n");

        const link = document.createElement("a");
        link.setAttribute("href", encodeURI(csvContent));
        link.setAttribute("download", "visitor_logs.csv");
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    };

    return (
        <div className="space-y-5">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-white p-5 rounded-3xl border border-slate-100 shadow-sm">
                <div>
                    <h2 className="text-xl font-black text-slate-900 leading-tight">Visitor Management</h2>
                    <p className="text-slate-500 text-sm font-medium">Track and manage visitors across all properties.</p>
                </div>
                <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
                    <div className="relative flex-1 md:flex-none">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                        <input
                            type="text"
                            placeholder="Search visitors..."
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                            className="w-full md:w-64 pl-10 pr-4 py-3 bg-slate-50 border border-slate-100 rounded-2xl text-sm font-bold focus:outline-none focus:ring-2 focus:ring-emerald-100"
                        />
                    </div>
                    <select
                        value={selectedProperty}
                        onChange={(e) => setSelectedProperty(e.target.value)}
                        className="p-3 bg-slate-50 border border-slate-100 rounded-2xl font-bold text-sm text-slate-700 outline-none focus:ring-2 focus:ring-emerald-100"
                    >
                        <option value="all">All Properties</option>
                        {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    <select
                        value={dateFilter}
                        onChange={(e) => setDateFilter(e.target.value as any)}
                        className="p-3 bg-slate-50 border border-slate-100 rounded-2xl font-bold text-sm text-slate-700 outline-none focus:ring-2 focus:ring-emerald-100"
                    >
                        <option value="all">All Time</option>
                        <option value="today">Today</option>
                        <option value="week">This Week</option>
                        <option value="month">This Month</option>
                    </select>
                    <button
                        onClick={handleExport}
                        className="p-3 bg-slate-900 text-white rounded-2xl hover:bg-slate-800 transition-colors"
                    >
                        <FileDown className="w-5 h-5" />
                    </button>
                </div>
            </div>

            <div className="bg-white border border-slate-100 rounded-[32px] overflow-hidden shadow-sm">
                <div className="overflow-x-auto">
                    <table className="w-full text-left">
                        <thead className="bg-slate-50/50 border-b border-slate-100">
                            <tr>
                                <th className="px-5 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Visitor Info</th>
                                <th className="px-5 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Property</th>
                                <th className="px-5 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Host / Purpose</th>
                                <th className="px-5 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Timing</th>
                                <th className="px-5 py-4 text-[10px] font-black text-slate-400 uppercase tracking-widest">Status</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-50">
                            {isLoading ? (
                                <tr><td colSpan={5} className="p-8 text-center text-slate-400">Loading visitors...</td></tr>
                            ) : filteredVisitors.length === 0 ? (
                                <tr><td colSpan={5} className="p-8 text-center text-slate-400">No visitors found matching your criteria.</td></tr>
                            ) : (
                                filteredVisitors.map((visitor) => (
                                    <tr
                                        key={visitor.id}
                                        className="hover:bg-slate-50/50 transition-colors cursor-pointer"
                                        onClick={() => setSelectedVisitor(visitor)}
                                    >
                                        <td className="px-5 py-4">
                                            <div className="flex items-center gap-3">
                                                {visitor.photo_url ? (
                                                    <img
                                                        src={visitor.photo_url}
                                                        alt={visitor.name}
                                                        className="w-10 h-10 rounded-full object-cover border-2 border-slate-100"
                                                    />
                                                ) : (
                                                    <div className="w-10 h-10 bg-slate-100 rounded-full flex items-center justify-center text-slate-500 font-bold">
                                                        {visitor.name?.[0]}
                                                    </div>
                                                )}
                                                <div>
                                                    <div className="font-bold text-slate-900 text-sm hover:text-indigo-600 transition-colors">{visitor.name}</div>
                                                    <div className="text-xs text-slate-500 font-medium">{visitor.mobile || 'No mobile'}</div>
                                                    <div className="text-[10px] text-slate-400 mt-0.5 font-mono">{visitor.visitor_id}</div>
                                                </div>
                                            </div>
                                        </td>
                                        <td className="px-5 py-4">
                                            <div className="flex items-center gap-1.5">
                                                <Building2 className="w-3.5 h-3.5 text-slate-400" />
                                                <span className="text-sm font-bold text-slate-700">{visitor.properties?.name}</span>
                                            </div>
                                        </td>
                                        <td className="px-5 py-4">
                                            <div className="text-sm font-bold text-slate-900">{visitor.whom_to_meet}</div>
                                            <div className="text-xs text-slate-500 capitalize">{visitor.category}</div>
                                            <div className="text-[10px] text-slate-400 mt-1 font-medium">
                                                Logged by: <span className="font-semibold text-slate-600">{visitor.creator?.full_name || 'Gate / Kiosk'}</span>
                                            </div>
                                        </td>
                                        <td className="px-5 py-4">
                                            <div className="text-xs font-bold text-slate-900">
                                                In: {new Date(visitor.checkin_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                            </div>
                                            {visitor.checkout_time && (
                                                <div className="text-xs text-slate-500 mt-1">
                                                    Out: {new Date(visitor.checkout_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                </div>
                                            )}
                                        </td>
                                        <td className="px-5 py-4">
                                            <span className={`px-2.5 py-1 rounded-lg text-[10px] font-black uppercase tracking-wider ${visitor.status === 'checked_in'
                                                ? 'bg-emerald-100 text-emerald-700'
                                                : 'bg-slate-100 text-slate-600'
                                                }`}>
                                                {visitor.status === 'checked_in' ? 'On Premise' : 'Checked Out'}
                                            </span>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Visitor Info Modal */}
            <AnimatePresence>
                {selectedVisitor && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4"
                        onClick={() => setSelectedVisitor(null)}
                    >
                        <motion.div
                            initial={{ scale: 0.9 }}
                            animate={{ scale: 1 }}
                            exit={{ scale: 0.9 }}
                            className="bg-white rounded-3xl w-full max-w-md overflow-hidden shadow-2xl"
                            onClick={(e) => e.stopPropagation()}
                        >
                            {/* Header with Photo */}
                            <div className="bg-gradient-to-br from-indigo-500 to-purple-600 p-6 text-white relative">
                                <button
                                    onClick={() => setSelectedVisitor(null)}
                                    className="absolute top-4 right-4 p-1 rounded-full bg-white/20 hover:bg-white/30 transition-colors"
                                >
                                    <X className="w-5 h-5" />
                                </button>
                                <div className="flex items-center gap-4">
                                    {selectedVisitor.photo_url ? (
                                        <img
                                            src={selectedVisitor.photo_url}
                                            alt={selectedVisitor.name}
                                            className="w-20 h-20 rounded-2xl object-cover border-4 border-white/30"
                                        />
                                    ) : (
                                        <div className="w-20 h-20 rounded-2xl bg-white/20 flex items-center justify-center">
                                            <UserCircle className="w-10 h-10" />
                                        </div>
                                    )}
                                    <div>
                                        <h3 className="text-2xl font-black">{selectedVisitor.name}</h3>
                                        <p className="text-white/70 font-mono text-sm">{selectedVisitor.visitor_id}</p>
                                    </div>
                                </div>
                            </div>

                            {/* Details */}
                            <div className="p-6 space-y-4">
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Category</p>
                                        <p className="text-slate-900 font-medium capitalize">{selectedVisitor.category}</p>
                                    </div>
                                    <div>
                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Mobile</p>
                                        <p className="text-slate-900 font-medium">{selectedVisitor.mobile || '-'}</p>
                                    </div>
                                    <div>
                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Coming From</p>
                                        <p className="text-slate-900 font-medium">{selectedVisitor.coming_from || '-'}</p>
                                    </div>
                                    <div>
                                        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Whom to Meet</p>
                                        <p className="text-slate-900 font-medium">{selectedVisitor.whom_to_meet}</p>
                                    </div>
                                </div>

                                <div className="border-t border-slate-100 pt-4">
                                    <div className="flex justify-between items-center mb-2">
                                        <div>
                                            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Check-in</p>
                                            <p className="text-slate-900 font-medium">
                                                {new Date(selectedVisitor.checkin_time).toLocaleString('en-IN', {
                                                    day: '2-digit',
                                                    month: '2-digit',
                                                    year: 'numeric',
                                                    hour: '2-digit',
                                                    minute: '2-digit'
                                                })}
                                            </p>
                                        </div>
                                        <div className="text-right">
                                            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Duration</p>
                                            <p className="text-slate-900 font-bold">
                                                {getDuration(selectedVisitor.checkin_time, selectedVisitor.checkout_time)}
                                            </p>
                                        </div>
                                    </div>
                                    {selectedVisitor.checkout_time && (
                                        <div>
                                            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Check-out</p>
                                            <p className="text-slate-900 font-medium">
                                                {new Date(selectedVisitor.checkout_time).toLocaleString('en-IN', {
                                                    day: '2-digit',
                                                    month: '2-digit',
                                                    year: 'numeric',
                                                    hour: '2-digit',
                                                    minute: '2-digit'
                                                })}
                                            </p>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

        </div>
    );
};

// ── SuperTenantOrgTab ─────────────────────────────────────────────────────────

interface STProperty { id: string; name: string; code: string; }

const SuperTenantOrgTab = ({ orgId, properties }: { orgId: string; properties: STProperty[] }) => {
    const supabase = createClient();
    const [superTenants, setSuperTenants] = useState<any[]>([]);
    const [orgUsers, setOrgUsers] = useState<any[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [showModal, setShowModal] = useState(false);
    const [selectedUserId, setSelectedUserId] = useState('');
    const [selectedPropertyIds, setSelectedPropertyIds] = useState<string[]>([]);
    const [isSaving, setIsSaving] = useState(false);
    const [toastMsg, setToastMsg] = useState<{ msg: string; ok: boolean } | null>(null);

    const showToast = (msg: string, ok = true) => {
        setToastMsg({ msg, ok });
        setTimeout(() => setToastMsg(null), 3000);
    };

    useEffect(() => { fetchData(); }, [orgId]);

    const fetchData = async () => {
        setIsLoading(true);
        try {
            const { data: stMems } = await supabase
                .from('organization_memberships')
                .select('user_id, users!user_id(id, full_name, email)')
                .eq('organization_id', orgId)
                .eq('role', 'super_tenant')
                .eq('is_active', true);

            const enriched = await Promise.all(
                (stMems || []).map(async (row: any) => {
                    const { data: props } = await supabase
                        .from('super_tenant_properties')
                        .select('property_id, properties(name, code)')
                        .eq('user_id', row.user_id);
                    return { ...row, assignedProperties: props || [] };
                })
            );
            setSuperTenants(enriched);

            const { data: members } = await supabase
                .from('organization_memberships')
                .select('user_id, role, users!user_id(id, full_name, email)')
                .eq('organization_id', orgId)
                .eq('is_active', true)
                .neq('role', 'super_tenant');
            setOrgUsers((members || []).map((m: any) => m.users).filter(Boolean));
        } catch (err) {
            console.error('[SuperTenantOrgTab] fetch error', err);
        } finally {
            setIsLoading(false);
        }
    };

    const handleAssign = async () => {
        if (!selectedUserId || selectedPropertyIds.length === 0) {
            showToast('Select a user and at least one property.', false);
            return;
        }
        setIsSaving(true);
        try {
            const res = await fetch('/api/super-tenant', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ user_id: selectedUserId, organization_id: orgId, property_ids: selectedPropertyIds }),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({ error: 'Request failed' }));
                throw new Error(data.error || 'Request failed');
            }
            const data = await res.json();
            showToast('Super Tenant assigned successfully.');
            setShowModal(false);
            setSelectedUserId('');
            setSelectedPropertyIds([]);
            fetchData();
        } catch (err: any) {
            showToast(err.message || 'Failed to assign', false);
        } finally {
            setIsSaving(false);
        }
    };

    const handleRemove = async (userId: string, propertyId: string) => {
        if (!confirm('Remove this property from the super tenant?')) return;
        const res = await fetch('/api/super-tenant', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ user_id: userId, property_id: propertyId }),
        });
        if (res.ok) { showToast('Property removed.'); fetchData(); }
        else showToast('Failed to remove.', false);
    };

    const toggleProp = (id: string) =>
        setSelectedPropertyIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between">
                <div>
                    <h2 className="text-2xl font-black text-slate-900">Super Tenants</h2>
                    <p className="text-sm text-slate-500 mt-0.5">Assign cross-property analytics access to tenant accounts</p>
                </div>
                <button
                    onClick={() => setShowModal(true)}
                    className="flex items-center gap-2 px-5 py-2.5 bg-violet-600 text-white font-bold text-xs rounded-xl uppercase tracking-widest hover:bg-violet-700 transition-all shadow-lg shadow-violet-200"
                >
                    <Plus className="w-4 h-4" /> Assign Super Tenant
                </button>
            </div>

            <div className="flex items-start gap-3 p-4 rounded-2xl bg-violet-50 border border-violet-200 text-violet-700">
                <Key className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <p className="text-xs font-semibold leading-relaxed">
                    Super Tenants have read-only access to view and analyze all tickets across their assigned properties. They cannot create tickets, manage users, or access admin settings.
                </p>
            </div>

            {isLoading ? (
                <div className="flex items-center justify-center py-16">
                    <div className="w-8 h-8 border-2 border-violet-500 border-t-transparent rounded-full animate-spin" />
                </div>
            ) : superTenants.length === 0 ? (
                <div className="text-center py-20 border-2 border-dashed border-slate-200 rounded-2xl">
                    <Key className="w-10 h-10 mx-auto mb-3 text-slate-300" />
                    <p className="text-sm font-semibold text-slate-500">No super tenant accounts yet.</p>
                    <p className="text-xs text-slate-400 mt-1">Click "Assign Super Tenant" to get started.</p>
                </div>
            ) : (
                <div className="space-y-3">
                    {superTenants.map((st, i) => (
                        <div key={i} className="p-5 rounded-2xl border border-slate-200 bg-white shadow-sm space-y-3">
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-9 h-9 rounded-xl bg-violet-100 flex items-center justify-center text-violet-700 font-black text-sm">
                                        {st.users?.full_name?.[0]?.toUpperCase() || 'S'}
                                    </div>
                                    <div>
                                        <p className="font-bold text-slate-900 text-sm">{st.users?.full_name || '—'}</p>
                                        <p className="text-xs text-slate-500">{st.users?.email}</p>
                                    </div>
                                </div>
                                <span className="px-3 py-1 rounded-full text-[10px] font-black uppercase bg-violet-100 text-violet-700 tracking-widest">
                                    Super Tenant
                                </span>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {st.assignedProperties.map((ap: any) => (
                                    <div key={ap.property_id} className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold border border-slate-200">
                                        <Building2 className="w-3 h-3 text-slate-400" />
                                        {ap.properties?.name || ap.property_id}
                                        <button onClick={() => handleRemove(st.user_id, ap.property_id)} className="ml-1 text-slate-400 hover:text-red-500 transition-colors">
                                            <X className="w-3 h-3" />
                                        </button>
                                    </div>
                                ))}
                                {st.assignedProperties.length === 0 && <span className="text-xs text-slate-400 italic">No properties assigned</span>}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            <AnimatePresence>
                {showModal && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                        className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
                        onClick={() => setShowModal(false)}>
                        <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
                            onClick={e => e.stopPropagation()}
                            className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md p-6 space-y-5">
                            <div className="flex items-center justify-between">
                                <h3 className="font-black text-slate-900 text-lg">Assign Super Tenant</h3>
                                <button onClick={() => setShowModal(false)} className="p-2 rounded-xl hover:bg-slate-100 text-slate-400"><X className="w-4 h-4" /></button>
                            </div>
                            <div className="space-y-1.5">
                                <label className="text-xs font-black uppercase tracking-widest text-slate-500">Select User</label>
                                <select value={selectedUserId} onChange={e => setSelectedUserId(e.target.value)}
                                    className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm font-medium focus:outline-none focus:ring-2 focus:ring-violet-500">
                                    <option value="">— Choose user —</option>
                                    {orgUsers.map((u: any) => <option key={u.id} value={u.id}>{u.full_name} ({u.email})</option>)}
                                </select>
                            </div>
                            <div className="space-y-2">
                                <label className="text-xs font-black uppercase tracking-widest text-slate-500">Assign Properties</label>
                                <div className="max-h-48 overflow-y-auto space-y-1.5 border border-slate-200 rounded-xl p-3">
                                    {properties.length === 0 && <p className="text-xs text-slate-400 text-center py-4">No properties found.</p>}
                                    {properties.map(prop => (
                                        <label key={prop.id} className="flex items-center gap-3 p-2 rounded-lg hover:bg-slate-50 cursor-pointer">
                                            <input type="checkbox" checked={selectedPropertyIds.includes(prop.id)} onChange={() => toggleProp(prop.id)} className="w-4 h-4 rounded accent-violet-600" />
                                            <div>
                                                <p className="text-sm font-bold text-slate-800">{prop.name}</p>
                                                <p className="text-[10px] font-mono text-slate-400">{prop.code}</p>
                                            </div>
                                        </label>
                                    ))}
                                </div>
                                {selectedPropertyIds.length > 0 && <p className="text-xs font-semibold text-violet-600">{selectedPropertyIds.length} propert{selectedPropertyIds.length > 1 ? 'ies' : 'y'} selected</p>}
                            </div>
                            <button onClick={handleAssign} disabled={isSaving || !selectedUserId || selectedPropertyIds.length === 0}
                                className="w-full py-3 bg-violet-600 text-white font-bold rounded-xl hover:bg-violet-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-sm">
                                {isSaving ? 'Assigning...' : 'Assign Super Tenant Role & Properties'}
                            </button>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            <AnimatePresence>
                {toastMsg && (
                    <motion.div initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }}
                        className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[100]">
                        <div className={`px-6 py-3 rounded-2xl shadow-2xl font-bold text-sm border ${toastMsg.ok ? 'bg-emerald-900 border-emerald-500/50 text-emerald-50' : 'bg-rose-900 border-rose-500/50 text-rose-50'}`}>
                            {toastMsg.msg}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    );
};

// ── Property Selector Pill (used inside SOPDashboard header slot) ──
function PropertySelectorPill({ properties, selectedId, isOpen, onToggle, onSelect, onClose }: {
    properties: { id: string; name: string; code: string; image_url?: string }[];
    selectedId: string;
    isOpen: boolean;
    onToggle: () => void;
    onSelect: (id: string) => void;
    onClose: () => void;
}) {
    const selected = properties.find(p => p.id === selectedId);
    return (
        <div className="relative">
            <button
                onClick={onToggle}
                className="flex items-center gap-1.5 px-2.5 py-1.5 bg-slate-100 border border-slate-200 rounded-xl hover:bg-slate-200 transition-all"
            >
                <div className="w-4 h-4 rounded flex items-center justify-center overflow-hidden flex-shrink-0">
                    {selectedId === 'all'
                        ? <LayoutDashboard className="w-3.5 h-3.5 text-slate-500" />
                        : selected?.image_url
                            ? <img src={selected.image_url} alt="" className="w-full h-full object-cover rounded" />
                            : <Building2 className="w-3.5 h-3.5 text-slate-500" />
                    }
                </div>
                <span className="text-[11px] font-black text-slate-700 max-w-[90px] truncate">
                    {selectedId === 'all' ? 'All Properties' : selected?.name}
                </span>
                <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform flex-shrink-0 ${isOpen ? 'rotate-180' : ''}`} />
            </button>
            <AnimatePresence>
                {isOpen && (
                    <>
                        <div className="fixed inset-0 z-[60]" onClick={onClose} />
                        <motion.div
                            initial={{ opacity: 0, y: 8, scale: 0.95 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 8, scale: 0.95 }}
                            transition={{ duration: 0.15 }}
                            className="absolute right-0 mt-2 w-64 bg-white rounded-2xl shadow-2xl border border-slate-200 z-[70] overflow-hidden"
                        >
                            <div className="p-2 border-b border-slate-100">
                                <button
                                    onClick={() => onSelect('all')}
                                    className={`w-full flex items-center gap-3 p-2 rounded-xl transition-colors ${selectedId === 'all' ? 'bg-primary text-white' : 'text-slate-600 hover:bg-slate-50'}`}
                                >
                                    <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center flex-shrink-0">
                                        <LayoutDashboard className="w-4 h-4 text-slate-500" />
                                    </div>
                                    <div className="text-left">
                                        <p className="text-xs font-black uppercase tracking-tight">All Properties</p>
                                        <p className="text-[10px] opacity-70 font-medium">{properties.length} Locations</p>
                                    </div>
                                </button>
                            </div>
                            <div className="max-h-60 overflow-y-auto p-2 space-y-1">
                                {properties.map(prop => (
                                    <button
                                        key={prop.id}
                                        onClick={() => onSelect(prop.id)}
                                        className={`w-full flex items-center gap-3 p-2 rounded-xl transition-colors ${selectedId === prop.id ? 'bg-primary text-white' : 'text-slate-600 hover:bg-slate-50'}`}
                                    >
                                        <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center overflow-hidden flex-shrink-0">
                                            {prop.image_url
                                                ? <img src={prop.image_url} alt="" className="w-full h-full object-cover" />
                                                : <Building2 className="w-4 h-4 text-slate-400" />
                                            }
                                        </div>
                                        <div className="text-left overflow-hidden">
                                            <p className="text-xs font-black uppercase tracking-tight truncate">{prop.name}</p>
                                            <p className="text-[10px] opacity-70 font-bold uppercase tracking-widest">{prop.code}</p>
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
}

// ─────────────────────────────────────────────────────────────────────────────
// WhatsApp Summary Card — shown at the top of the Reports tab
// ─────────────────────────────────────────────────────────────────────────────
function WhatsAppSummaryCard({
    organizationId,
    propertyId,
}: {
    organizationId: string;
    propertyId?: string;
}) {
    const [status, setStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
    const [info, setInfo] = useState<{ recipients: number; open_tickets: number } | null>(null);
    const [errorMsg, setErrorMsg] = useState('');

    const handleSend = async () => {
        setStatus('loading');
        setInfo(null);
        setErrorMsg('');
        try {
            const res = await fetch('/api/reports/send-whatsapp-summary', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ organizationId, propertyId }),
            });
            if (!res.ok) {
                const data = await res.json().catch(() => ({ error: 'Failed to send report' }));
                setErrorMsg(data.error || 'Failed to send report');
                setStatus('error');
            } else {
                const data = await res.json();
                setInfo({ recipients: data.recipients, open_tickets: data.open_tickets });
                setStatus('success');
                // Auto-reset after 8 seconds
                setTimeout(() => setStatus('idle'), 8000);
            }
        } catch {
            setErrorMsg('Network error. Please try again.');
            setStatus('error');
        }
    };

    return (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center gap-4">
            {/* Icon + text */}
            <div className="flex items-center gap-4 flex-1">
                <div className="w-12 h-12 rounded-xl bg-emerald-50 flex items-center justify-center flex-shrink-0">
                    <MessageCircle className="w-6 h-6 text-emerald-600" />
                </div>
                <div>
                    <p className="text-sm font-black text-slate-900">Send Ticket Report on WhatsApp</p>
                    <p className="text-xs text-slate-500 mt-0.5">
                        Sends a live open-tickets summary to all Org Super Admins via WhatsApp instantly.
                    </p>
                    {status === 'success' && info && (
                        <p className="text-xs text-emerald-600 font-bold mt-1">
                            ✅ Sent to {info.recipients} admin{info.recipients !== 1 ? 's' : ''} — {info.open_tickets} open ticket{info.open_tickets !== 1 ? 's' : ''} reported.
                        </p>
                    )}
                    {status === 'error' && (
                        <p className="text-xs text-rose-500 font-bold mt-1">❌ {errorMsg}</p>
                    )}
                </div>
            </div>

            {/* Button */}
            <button
                onClick={handleSend}
                disabled={status === 'loading'}
                className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-400 text-white text-xs font-black uppercase tracking-widest rounded-xl transition-all duration-200 flex-shrink-0"
            >
                {status === 'loading' ? (
                    <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Sending...
                    </>
                ) : (
                    <>
                        <Send className="w-4 h-4" />
                        Send Report
                    </>
                )}
            </button>
        </div>
    );
}

export default OrgAdminDashboard;
