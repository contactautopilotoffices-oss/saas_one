'use client';

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useParams } from 'next/navigation';
import { 
    Settings, List, ShoppingCart, 
    FileText, FileSpreadsheet,
    DollarSign, IndianRupee, Layers,
    Sparkles, RefreshCw, ClipboardList, FileCheck2, Boxes, Truck, ShoppingBag
} from 'lucide-react';
import ProcurementAdminSettings from './ProcurementAdminSettings';
import ProcurementRequestList from './ProcurementRequestList';
import ProcurementPOProcessor from './ProcurementPOProcessor';
import ProcurementCatalogModal from './ProcurementCatalogModal';
import MonthlyRequisitionsTab from './MonthlyRequisitionsTab';
import SitePricingAdminTab from './SitePricingAdminTab';
import PropertyBudgetsTab from './PropertyBudgetsTab';
import ProcurementFeedbackTab from './ProcurementFeedbackTab';
import ProcurementTasksTab from './ProcurementTasksTab';
import ProcurementVendorTicketsTab from './ProcurementVendorTicketsTab';
import RequisitionVendorsTab from './RequisitionVendorsTab';
import StockSettingsPanel from '../stock/StockSettingsPanel';
import { SHOW_LEGACY_PER_PROPERTY_CONTROLS } from './procurementFeatureFlags';
import FinanceOverview from '../accounts/FinanceOverview';
import InvoiceControl from '../invoices/InvoiceControl';
import AccountsDashboard from '../accounts/AccountsDashboard';
import { useAuth } from '@/frontend/context/AuthContext';

type TabType = 'orders' | 'vendor-tickets' | 'tasks' | 'payment-tracker' | 'invoices' | 'requisitions' | 'monthly-feedback' | 'site-budgets' | 'site-pricing' | 'requisition-vendors' | 'catalog' | 'stock-settings' | 'po-generator' | 'settings';

function ProcurementModuleSkeleton() {
    return (
        <div className="space-y-6 animate-pulse">
            {/* Header / Tabs skeleton */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {[120, 160, 150, 130, 140, 150].map((w, i) => (
                    <div key={i} className="h-10 bg-slate-200 dark:bg-slate-800 rounded-xl shrink-0" style={{ width: `${w}px` }} />
                ))}
            </div>

            {/* Content Skeleton */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2 space-y-4">
                    <div className="h-14 bg-slate-200 dark:bg-slate-800 rounded-2xl w-full" />
                    {[1, 2, 3, 4].map((i) => (
                        <div key={i} className="h-28 bg-slate-100 dark:bg-slate-800/60 rounded-3xl p-4 space-y-3 border border-slate-200/50">
                            <div className="flex justify-between items-center">
                                <div className="h-4 bg-slate-200 dark:bg-slate-700 rounded-md w-28" />
                                <div className="h-4 bg-slate-200 dark:bg-slate-700 rounded-md w-20" />
                            </div>
                            <div className="h-5 bg-slate-200 dark:bg-slate-700 rounded-md w-3/4" />
                            <div className="h-3 bg-slate-200 dark:bg-slate-700 rounded-md w-1/2" />
                        </div>
                    ))}
                </div>
                <div className="hidden lg:block lg:col-span-1">
                    <div className="h-[420px] bg-slate-100 dark:bg-slate-800/60 rounded-3xl border border-slate-200/50 p-6 space-y-4">
                        <div className="h-5 bg-slate-200 dark:bg-slate-700 rounded-md w-1/3" />
                        <div className="h-20 bg-slate-200 dark:bg-slate-700 rounded-2xl" />
                        <div className="h-20 bg-slate-200 dark:bg-slate-700 rounded-2xl" />
                        <div className="h-10 bg-slate-200 dark:bg-slate-700 rounded-xl" />
                    </div>
                </div>
            </div>
        </div>
    );
}

export default function ProcurementModule({ 
    orgId: propOrgId, 
    isAdmin: propIsAdmin, 
    properties: propProperties 
}: { 
    orgId?: string; 
    isAdmin?: boolean; 
    properties?: any[];
}) {
    const params = useParams();
    const { user, membership } = useAuth();
    const orgId = propOrgId || (params?.orgId as string) || membership?.org_id || '';
    const propertyId = (params?.propertyId as string) || '';
    
    const [activeTab, setActiveTab] = useState<TabType>(() => {
        if (typeof window !== 'undefined') {
            const urlParams = new URLSearchParams(window.location.search);
            let tabParam = urlParams.get('procurement_tab') || urlParams.get('subtab') || urlParams.get('tab');
            if (tabParam === 'monthly-requisitions') tabParam = 'requisitions';
            if (tabParam === 'urgency-tracker') tabParam = 'payment-tracker';
            const linkableTabs = ['orders', 'tasks', 'payment-tracker', 'invoices', 'requisitions', 'monthly-feedback', 'catalog', 'stock-settings', 'po-generator', 'settings', 'site-budgets', 'site-pricing'];
            if (tabParam && linkableTabs.includes(tabParam)) return tabParam as TabType;
        }
        return 'orders';
    });
    const [properties, setProperties] = useState<any[]>(propProperties || []);
    const [isInitialLoading, setIsInitialLoading] = useState(!propProperties || propProperties.length === 0);
    const [counts, setCounts] = useState({ orders: 0, pending_quotation: 0, pending_requisitions: 0 });
    const isMountedRef = useRef(false);

    // Robust Role Hierarchy - check both organization role and property memberships
    const hasPropertyAdminMembership = Boolean(
        membership?.properties?.some((p: any) => p.role === 'property_admin' || p.role === 'property_manager')
    );
    const userRole = (membership?.org_role || (user?.user_metadata?.role as string) || (hasPropertyAdminMembership ? 'property_admin' : '')).toLowerCase();
    const isMasterAdmin = Boolean(membership?.is_master_admin || userRole === 'master_admin');
    const isSuperAdmin = isMasterAdmin || userRole === 'org_super_admin' || userRole === 'owner' || propIsAdmin === true;
    const isProcurementUser = isSuperAdmin || userRole.includes('procurement') || userRole === 'org_admin';
    const canManageCatalogAndPricing = isSuperAdmin || isProcurementUser;
    // The unified Payment Tracker (POs, alignment, payment status) — accounts + procurement
    // already see it via isProcurementUser; ops_super_admin is added here view-only, mirroring
    // the same allowance in backend/lib/accounts/access.ts and frontend/lib/accounts/roles.ts.
    // FinanceOverviewInner enforces the real access/action boundary server-side regardless.
    const canViewPaymentTracker = isProcurementUser || userRole === 'ops_super_admin' || userRole === 'accounts';

    const fetchProperties = useCallback(async () => {
        if (!orgId) return;
        try {
            const res = await fetch(`/api/properties?organization_id=${orgId}`);
            if (res.ok) {
                const data = await res.json();
                if (Array.isArray(data)) {
                    setProperties(data);
                }
            }
        } catch (err) {
            console.error('Failed to fetch properties:', err);
        }
    }, [orgId]);

    const fetchCounts = useCallback(async () => {
        if (!orgId) return;
        try {
            let ordersUrl = `/api/procurement/requests?organizationId=${orgId}`;
            if (propertyId) ordersUrl += `&propertyId=${propertyId}`;
            const [ordersRes, reqRes] = await Promise.all([
                fetch(ordersUrl),
                fetch(`/api/procurement/requisitions?organization_id=${orgId}&status=pending_approval`),
            ]);
            let ordersCount = 0;
            let pendingQuoteCount = 0;
            let pendingReqCount = 0;
            if (ordersRes.ok) {
                const ordersData = await ordersRes.json();
                const allOrders = Array.isArray(ordersData) ? ordersData : [];
                ordersCount = allOrders.length;
                pendingQuoteCount = allOrders.filter((r: any) => r.status === 'pending_quotation').length;
            }
            if (reqRes.ok) {
                const reqData = await reqRes.json();
                if (Array.isArray(reqData?.requisitions)) {
                    pendingReqCount = reqData.requisitions.length;
                }
            }
            setCounts({
                orders: ordersCount,
                pending_quotation: pendingQuoteCount,
                pending_requisitions: pendingReqCount,
            });
        } catch (err) {
            console.error('Failed to fetch counts:', err);
        }
    }, [orgId, propertyId]);

    // Initial Load - runs only once on mount or when orgId changes
    useEffect(() => {
        let isCurrent = true;
        const loadInitialData = async () => {
            if (!propProperties || propProperties.length === 0) {
                await fetchProperties();
            } else {
                setProperties(propProperties);
            }
            await fetchCounts();
            if (isCurrent) {
                setIsInitialLoading(false);
            }
        };

        loadInitialData();
        return () => {
            isCurrent = false;
        };
    }, [orgId, fetchProperties, fetchCounts]);

    // Sync properties when passed from parent without full reload
    useEffect(() => {
        if (propProperties && propProperties.length > 0) {
            setProperties(propProperties);
        }
    }, [propProperties]);

    // Tab URL sync
    useEffect(() => {
        if (typeof window !== 'undefined') {
            const urlParams = new URLSearchParams(window.location.search);
            let tabParam = urlParams.get('procurement_tab') || urlParams.get('subtab') || urlParams.get('tab');
            if (tabParam === 'monthly-requisitions') tabParam = 'requisitions';
            if (tabParam === 'urgency-tracker') tabParam = 'payment-tracker';
            if (tabParam === 'vendor_tickets') tabParam = 'vendor-tickets';
            const linkableTabs = ['orders', 'vendor-tickets', 'tasks', 'payment-tracker', 'invoices', 'requisitions', 'monthly-feedback', 'site-budgets', 'requisition-vendors', 'catalog', 'stock-settings', 'po-generator', 'settings'];
            if (SHOW_LEGACY_PER_PROPERTY_CONTROLS) linkableTabs.push('site-pricing');
            if (tabParam && linkableTabs.includes(tabParam)) {
                setActiveTab(tabParam as TabType);
            }
        }
    }, []);

    const TABS = useMemo(() => [
        { id: 'orders', label: 'All Orders', icon: List, show: true, count: counts.orders },
        { id: 'vendor-tickets', label: 'Vendor Tagged Tickets', icon: ShoppingBag, show: true, count: 0 },
        { id: 'tasks', label: 'Tasks', icon: ClipboardList, show: true, count: 0 },
        { id: 'payment-tracker', label: 'Payment Tracker', icon: IndianRupee, show: canViewPaymentTracker, count: 0 },
        { id: 'invoices', label: 'Invoice Control', icon: FileCheck2, show: canViewPaymentTracker, count: 0 },
        { id: 'requisitions', label: 'Monthly Requisitions', icon: FileSpreadsheet, show: true, count: counts.pending_requisitions },
        { id: 'monthly-feedback', label: 'Monthly Feedback', icon: FileText, show: true, count: 0 },
        // Per-property budgets & rates — superseded by the standard item master (see procurementFeatureFlags)
        { id: 'site-budgets', label: 'Property Budgets', icon: IndianRupee, show: canManageCatalogAndPricing, count: 0 },
        { id: 'site-pricing', label: 'Site Pricing & Aliases', icon: DollarSign, show: SHOW_LEGACY_PER_PROPERTY_CONTROLS && canManageCatalogAndPricing, count: 0 },
        { id: 'requisition-vendors', label: 'Requisition Vendors', icon: Truck, show: canManageCatalogAndPricing, count: 0 },
        { id: 'catalog', label: 'Manage Items Master', icon: ShoppingCart, show: canManageCatalogAndPricing, count: 0 },
        { id: 'stock-settings', label: 'Stock Settings', icon: Boxes, show: canManageCatalogAndPricing, count: 0 },
        { id: 'po-generator', label: 'PO Generator', icon: FileText, show: canManageCatalogAndPricing || userRole === 'org_admin', count: 0 },
        { id: 'settings', label: 'Settings', icon: Settings, show: isSuperAdmin, count: 0 },
    ], [counts.orders, canViewPaymentTracker, canManageCatalogAndPricing, userRole, isSuperAdmin]);

    if (isInitialLoading) {
        return <ProcurementModuleSkeleton />;
    }

    return (
        <div className="space-y-6">
            {/* Unified SaaS One Tab Bar */}
            <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 p-1.5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-x-auto scrollbar-hide max-w-full">
                {TABS.filter(t => t.show).map(tab => {
                    const isActive = activeTab === tab.id;
                    const Icon = tab.icon;
                    return (
                        <button
                            key={`tab-${tab.id}`}
                            onClick={() => setActiveTab(tab.id as TabType)}
                            className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition-all whitespace-nowrap cursor-pointer select-none
                                ${isActive 
                                    ? 'bg-primary text-white shadow-md shadow-primary/20 scale-[1.01]' 
                                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60'}`}
                        >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span>{tab.label}</span>
                            
                            {tab.id === 'po-generator' && (
                                <span className={`ml-1 px-1.5 py-0.5 rounded-md text-[8px] font-black uppercase tracking-wider ${isActive ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400'}`}>
                                    Beta
                                </span>
                            )}
                            
                            {tab.count > 0 && (
                                <span className={`ml-1 px-2 py-0.5 rounded-full text-[9px] font-black
                                    ${isActive 
                                        ? 'bg-white/20 text-white' 
                                        : (tab.id === 'orders' && counts.pending_quotation > 0) || (tab.id === 'requisitions' && counts.pending_requisitions > 0)
                                            ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300 animate-pulse' 
                                            : 'bg-primary/10 text-primary dark:bg-primary/20'}`}>
                                    {tab.count}
                                </span>
                            )}
                        </button>
                    );
                })}
            </div>

            {/* Tab Body */}
            <div className="min-h-[55vh] transition-opacity duration-200">
                {activeTab === 'settings' && isSuperAdmin && (
                    <ProcurementAdminSettings organizationId={orgId} properties={properties} />
                )}

                {activeTab === 'vendor-tickets' && (
                    <ProcurementVendorTicketsTab />
                )}

                {activeTab === 'tasks' && (
                    <ProcurementTasksTab departmentName="Procurement" />
                )}

                {activeTab === 'orders' && (
                    <ProcurementRequestList organizationId={orgId} propertyId={propertyId} onAction={fetchCounts} />
                )}


                {activeTab === 'payment-tracker' && canViewPaymentTracker && (
                    <div className="space-y-8">
                        <FinanceOverview organizationId={orgId} />
                        <div id="payment-tracker" className="scroll-mt-24">
                            <AccountsDashboard organizationId={orgId} />
                        </div>
                    </div>
                )}

                {activeTab === 'invoices' && canViewPaymentTracker && orgId && (
                    <InvoiceControl orgId={orgId} mode="procurement" />
                )}

                {activeTab === 'requisitions' && (
                    <MonthlyRequisitionsTab 
                        user={user} 
                        organizationId={orgId} 
                        propertyId={propertyId || (hasPropertyAdminMembership ? membership?.properties?.[0]?.id : undefined)} 
                        userRole={hasPropertyAdminMembership ? 'property_admin' : (userRole || 'property_admin')}
                        onNavigateToBudgets={() => setActiveTab('site-budgets')}
                    />
                )}

                {activeTab === 'monthly-feedback' && (
                    <ProcurementFeedbackTab 
                        organizationId={orgId}
                        properties={properties} 
                        currentPropertyId={propertyId} 
                        isPropertyAdmin={!canManageCatalogAndPricing} 
                    />
                )}

                {activeTab === 'site-budgets' && canManageCatalogAndPricing && (
                    <PropertyBudgetsTab user={user} organizationId={orgId || ''} properties={properties} />
                )}

                {activeTab === 'requisition-vendors' && canManageCatalogAndPricing && orgId && (
                    <RequisitionVendorsTab organizationId={orgId} />
                )}

                {activeTab === 'site-pricing' && SHOW_LEGACY_PER_PROPERTY_CONTROLS && canManageCatalogAndPricing && (
                    <SitePricingAdminTab user={user} organizationId={orgId || ''} properties={properties} />
                )}

                {activeTab === 'stock-settings' && canManageCatalogAndPricing && (
                    <StockSettingsPanel organizationId={orgId || ''} />
                )}

                {activeTab === 'catalog' && canManageCatalogAndPricing && (
                    <ProcurementCatalogModal 
                        isOpen={true}
                        inline={true}
                        onClose={() => setActiveTab('orders')}
                        ticketId="dashboard_catalog_management"
                        propertyId={propertyId || ''}
                        organizationId={orgId || ''}
                        isProcurementUser={true}
                    />
                )}

                {activeTab === 'po-generator' && (canManageCatalogAndPricing || userRole === 'org_admin') && (
                    <ProcurementPOProcessor organizationId={orgId} />
                )}
            </div>
        </div>
    );
}
