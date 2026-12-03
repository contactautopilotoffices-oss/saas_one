'use client';

import { useDashboardContent } from '@/frontend/components/layout/DashboardContentSlot';
import PettyCashNavLink from '@/frontend/components/pettyCash/PettyCashNavLink';
import ReimbursementsNavLink from '@/frontend/components/reimbursements/ReimbursementsNavLink';
import HiringRequestsNavLink from '@/frontend/components/recruitment/HiringRequestsNavLink';
import HRTicketsContent from '@/frontend/components/hr/HRTicketsContent';
import React, { useState, useEffect, useMemo } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import {
    Package, ClipboardCheck, Settings, UserCircle, ScanLine, Smartphone,
    MessageSquarePlus, ShieldCheck, Plus, Ticket, Wallet, Briefcase
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import dynamic from 'next/dynamic';
import { createClient } from '@/frontend/utils/supabase/client';
import { useAuth } from '@/frontend/context/AuthContext';
import Skeleton from '@/frontend/components/ui/Skeleton';
import SignOutModal from '@/frontend/components/ui/SignOutModal';
import AppSidebar from '@/frontend/components/layout/shell/AppSidebar';
import AppHeader from '@/frontend/components/layout/shell/AppHeader';
import { useStoredValue } from '@/frontend/components/layout/shell/useStoredValue';

const StockDashboard = dynamic(
    () => import('@/frontend/components/stock/StockDashboard'),
    { ssr: false, loading: () => <div className="p-8"><Skeleton className="h-96" /></div> }
);

const SOPDashboard = dynamic(
    () => import('@/frontend/components/sop/SOPDashboard'),
    { ssr: false, loading: () => <div className="p-8"><Skeleton className="h-96" /></div> }
);

// Owner 2026-11-16: the Requests tab — the same ticket list and "raise a request" form the other property
// consoles use (SecurityDashboard, TechDashboard), so a supervisor raises and tracks requests here.
const TicketsView = dynamic(
    () => import('@/frontend/components/dashboard/TicketsView'),
    { ssr: false, loading: () => <div className="p-8"><Skeleton className="h-96" /></div> }
);

const TicketCreateModal = dynamic(
    () => import('@/frontend/components/tickets/TicketCreateModal'),
    { ssr: false, loading: () => null }
);

import GuestExperienceDashboard from '@/frontend/components/guest-experience/GuestExperienceDashboard';

const StockMovementModal = dynamic(
    () => import('@/frontend/components/stock/StockMovementModal'),
    { ssr: false }
);

import FeedbackModal from '@/frontend/components/ui/FeedbackModal';
const UniversalQRScannerModal = dynamic(
    () => import('@/frontend/components/shared/UniversalQRScannerModal'),
    { ssr: false }
);
import type { QRScanResult } from '@/frontend/components/shared/UniversalQRScannerModal';
type Tab = 'stock' | 'scanner' | 'requests' | 'checklist' | 'guest_experience' | 'settings' | 'profile' | 'grievance';

const TABS: Tab[] = ['stock', 'scanner', 'requests', 'checklist', 'guest_experience', 'settings', 'profile', 'grievance'];

interface SoftServiceManagerDashboardProps {
    propertyId: string;
    userRole?: string;
}

const SoftServiceManagerDashboard: React.FC<SoftServiceManagerDashboardProps> = ({ propertyId, userRole = '' }) => {
    const { dashboardContent, navigateDashboard } = useDashboardContent();
    const searchParams = useSearchParams();
    const router = useRouter();
    const { user, signOut, membership } = useAuth();
    const supabase = useMemo(() => createClient(), []);

    const isManager = userRole === 'soft_service_manager' || userRole === 'soft_service_supervisor';
    const [dashboardTab, setActiveTab] = useState<Tab>(() => {
        const tab = searchParams?.get('tab') as Tab;
        if (tab && TABS.includes(tab)) return tab;
        return isManager ? 'stock' : 'checklist';
    });
    const activeTab = dashboardContent !== undefined ? 'petty-cash' as Tab : dashboardTab;
    const [property, setProperty] = useState<any>(null);
    const [sidebarOpen, setSidebarOpen] = useState(false);
    const [sidebarCollapsedRaw, setSidebarCollapsedRaw] = useStoredValue('soft-service-sidebar-collapsed', '0');
    const sidebarCollapsed = sidebarCollapsedRaw === '1';
    const [showSignOutModal, setShowSignOutModal] = useState(false);
    const [showFeedbackModal, setShowFeedbackModal] = useState(false);
    const [showScannerModal, setShowScannerModal] = useState(false);
    const [showUniversalScanner, setShowUniversalScanner] = useState(false);
    const [preSelectedStockItemId, setPreSelectedStockItemId] = useState<string | undefined>();
    // `?tab=requests&action=create` opens the raise-a-request form straight away. Read once at mount, like the
    // tab above, rather than in an effect (react-hooks/set-state-in-effect).
    const [showTicketCreateModal, setShowTicketCreateModal] = useState<boolean>(
        () => searchParams?.get('tab') === 'requests' && searchParams?.get('action') === 'create'
    );

    // The organisation the property belongs to — TicketCreateModal needs it to raise a request.
    const organizationId: string = property?.organization_id
        || membership?.org_id
        || membership?.organization_id
        || user?.user_metadata?.organization_id
        || '';

    // Sync tab with URL
    useEffect(() => {
        const tab = searchParams?.get('tab') as Tab;
        if (tab && tab !== activeTab && TABS.includes(tab)) {
            setActiveTab(tab);
        }
    }, [searchParams]);

    useEffect(() => {
        const fetchProperty = async () => {
            const { data } = await supabase
                .from('properties')
                .select('*')
                .eq('id', propertyId)
                .maybeSingle();
            setProperty(data);
        };
        fetchProperty();
    }, [propertyId, supabase]);

    const handleTabChange = (tab: Tab) => {
        if (dashboardContent !== undefined) { navigateDashboard(tab); setSidebarOpen(false); return; }
        setActiveTab(tab);
        setSidebarOpen(false);
        const url = new URL(window.location.href);
        url.searchParams.set('tab', tab);
        window.history.pushState({}, '', url.toString());
    };

    const TAB_LABELS: Partial<Record<Tab, string>> = {
        stock: 'Stock Management', scanner: 'Scanner', requests: 'Requests', checklist: 'Checklists',
        guest_experience: 'Client Support', grievance: 'My Grievances', settings: 'Settings', profile: 'Profile',
    };
    const userName = user?.user_metadata?.full_name || user?.email || 'User';

    return (
        <div className="min-h-screen w-screen max-w-full overflow-x-hidden bg-white flex font-inter text-text-primary">
            {/* Sidebar: the unified app shell (owner 2026-11-30) */}
            <AppSidebar
                caption={isManager ? 'Soft Service Supervisor' : 'Staff Soft Service'}
                ariaLabel="Soft service console"
                quickActions={isManager ? [
                    { id: 'new-request', label: 'New Request', icon: Plus, onSelect: () => { handleTabChange('requests'); setShowTicketCreateModal(true); } },
                    { id: 'scanner', label: 'Scanner', icon: ScanLine, onSelect: () => setShowUniversalScanner(true) },
                ] : []}
                items={[
                    // Owner 2026-11-16: Requests — the property's support tickets, and the button that raises one
                    // (quick action above). Supervisors and managers only, like Stock and Scanner.
                    ...(isManager ? [
                        { id: 'stock', label: 'Stock Management', group: 'ops' as const, icon: Package, active: activeTab === 'stock', onSelect: () => handleTabChange('stock') },
                        { id: 'requests', label: 'Requests', group: 'work' as const, icon: Ticket, active: activeTab === 'requests', onSelect: () => handleTabChange('requests') },
                    ] : []),
                    { id: 'checklist', label: 'Checklists', group: 'ops', icon: ClipboardCheck, active: activeTab === 'checklist', onSelect: () => handleTabChange('checklist') },
                    { id: 'guest_experience', label: 'Client Support', group: 'work', icon: Smartphone, active: activeTab === 'guest_experience', onSelect: () => handleTabChange('guest_experience') },
                    { id: 'petty-cash', label: 'Petty Cash', group: 'fin', icon: Wallet, render: ({ rail, onNavigate }: { rail: boolean; onNavigate: () => void }) => <PettyCashNavLink shell rail={rail} onNavigate={onNavigate} /> },
                    { id: 'reimbursements', label: 'Reimbursements', group: 'fin', icon: Wallet, render: ({ rail, onNavigate }: { rail: boolean; onNavigate: () => void }) => <ReimbursementsNavLink shell rail={rail} onNavigate={onNavigate} /> },
                    { id: 'hiring-requests', label: 'Hiring requests', group: 'people', icon: Briefcase, render: ({ rail, onNavigate }: { rail: boolean; onNavigate: () => void }) => <HiringRequestsNavLink shell rail={rail} onNavigate={onNavigate} /> },
                    { id: 'grievance', label: 'My Grievances', group: 'people', icon: ShieldCheck, active: activeTab === 'grievance', onSelect: () => handleTabChange('grievance') },
                ]}
                accountItems={[
                    { id: 'settings', label: 'Settings', icon: Settings, active: activeTab === 'settings', onSelect: () => handleTabChange('settings') },
                    { id: 'profile', label: 'Profile', icon: UserCircle, active: activeTab === 'profile', onSelect: () => handleTabChange('profile') },
                    { id: 'feedback', label: 'Feedback / Bug', icon: MessageSquarePlus, onSelect: () => setShowFeedbackModal(true) },
                ]}
                user={{ name: userName, detail: property?.name }}
                onSignOut={() => setShowSignOutModal(true)}
                collapsed={sidebarCollapsed}
                onToggleCollapsed={() => setSidebarCollapsedRaw(sidebarCollapsed ? '0' : '1')}
                mobileOpen={sidebarOpen}
                onMobileClose={() => setSidebarOpen(false)}
            />

            <FeedbackModal isOpen={showFeedbackModal} onClose={() => setShowFeedbackModal(false)} />

            <SignOutModal
                isOpen={showSignOutModal}
                onClose={() => setShowSignOutModal(false)}
                onConfirm={signOut}
            />

            {/* Raise a request. `showInternalToggle` matches the other internal consoles (not a tenant/client form).
                No `onSuccess`: the modal shows its own confirmation and then closes, and TicketsView refreshes
                itself from the `ticket-created` event the modal dispatches. */}
            <TicketCreateModal
                isOpen={showTicketCreateModal}
                onClose={() => setShowTicketCreateModal(false)}
                propertyId={propertyId}
                organizationId={organizationId}
                showInternalToggle={true}
            />

            <StockMovementModal
                isOpen={showScannerModal}
                onClose={() => { setShowScannerModal(false); setPreSelectedStockItemId(undefined); }}
                propertyId={propertyId}
                preSelectedItemId={preSelectedStockItemId}
                autoOpenScanner={!preSelectedStockItemId}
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
                            router.push(`/property/${propertyId}/soft-service-manager?tab=stock&scanItem=${result.itemId}`);
                        } else if (result.type === 'barcode') {
                            router.push(`/property/${propertyId}/soft-service-manager?tab=stock&scanItem=${result.value}`);
                        }
                    }}
                />
            )}

            {/* Main Content */}
            <main className={`flex-1 min-w-0 flex flex-col bg-background relative min-h-screen overflow-x-hidden transition-[margin] duration-300 ${sidebarCollapsed ? 'lg:ml-20' : 'lg:ml-72'}`}>

                {/* Header: the unified app shell's top bar (owner 2026-11-30) */}
                <AppHeader
                    title={TAB_LABELS[activeTab] ?? 'Service Hub'}
                    subtitle={property?.name || 'Property Dashboard'}
                    onOpenMenu={() => setSidebarOpen(true)}
                    showPendingBell
                    user={{ name: userName }}
                    onProfile={() => handleTabChange('profile')}
                    onSettings={() => handleTabChange('settings')}
                    onFeedback={() => setShowFeedbackModal(true)}
                    onSignOut={() => setShowSignOutModal(true)}
                />
                {dashboardContent ?? (<>


                <div className={`flex-1 overflow-y-auto ${activeTab === 'checklist' ? 'p-0' : 'p-2 md:p-5 lg:p-8'}`} key={activeTab}>

                    <AnimatePresence mode="wait">
                        <motion.div
                            key={activeTab}
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -10 }}
                            transition={{ duration: 0.2 }}
                            className="h-full"
                        >
                            {activeTab === 'stock' && (
                                <StockDashboard propertyId={propertyId} hideReports={true} initialItemId={searchParams?.get('scanItem') ?? undefined} />
                            )}

                            {activeTab === 'scanner' && (
                                <StockDashboard propertyId={propertyId} hideReports={true} hideInventory={true} />
                            )}

                            {activeTab === 'requests' && (
                                <TicketsView
                                    propertyId={propertyId}
                                    onNewRequest={() => setShowTicketCreateModal(true)}
                                />
                            )}

                            {activeTab === 'checklist' && (
                                <SOPDashboard propertyId={propertyId} />
                            )}

                            {activeTab === 'guest_experience' && (
                                <GuestExperienceDashboard propertyId={propertyId} />
                            )}

                            {activeTab === 'grievance' && (
                                <HRTicketsContent orgId={property?.organization_id || membership?.org_id || membership?.organization_id || (user as any)?.organization_id || user?.user_metadata?.organization_id || '211e1330-ad83-446d-941f-dcea48396798'} />
                            )}

                            {activeTab === 'settings' && (
                                <div className="p-12 text-center text-slate-400 font-bold italic bg-white rounded-3xl border border-slate-100 shadow-sm">
                                    <Settings className="w-16 h-16 text-slate-300 mx-auto mb-4" />
                                    <h3 className="text-xl font-bold text-slate-900 mb-2 font-inter not-italic">Settings</h3>
                                    <p className="text-slate-500 font-inter not-italic font-medium">Settings management loading...</p>
                                </div>
                            )}

                            {activeTab === 'profile' && (
                                <div className="p-12 text-center text-slate-400 font-bold italic bg-white rounded-3xl border border-slate-100 shadow-sm">
                                    <UserCircle className="w-16 h-16 text-slate-300 mx-auto mb-4" />
                                    <h3 className="text-xl font-bold text-slate-900 mb-2 font-inter not-italic">Profile</h3>
                                    <p className="text-slate-500 font-inter not-italic font-medium">User profile loading...</p>
                                </div>
                            )}
                        </motion.div>
                    </AnimatePresence>
                </div>

                </>)}
</main>
        </div>
    );
};
export default SoftServiceManagerDashboard;
