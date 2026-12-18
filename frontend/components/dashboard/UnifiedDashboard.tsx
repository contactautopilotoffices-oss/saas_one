'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useDashboardContent } from '@/frontend/components/layout/DashboardContentSlot';
import AccountsWorkspace from '@/frontend/components/layout/AccountsWorkspace';
import DashboardSidebar, { MobileHeader } from '@/frontend/components/layout/DashboardSidebar';
import { ContextBar } from '@/frontend/components/layout/ContextBar';
import Loader from '@/frontend/components/ui/Loader';
import { useAppSession } from '@/frontend/hooks/useAppSession';
import { AlertCircle, TrendingUp, ArrowRight, IndianRupee } from 'lucide-react';
import Link from 'next/link';
import { TextShimmer } from '@/frontend/components/ui/text-shimmer';
import BorderGlow from '@/frontend/components/ui/BorderGlow';
import dynamic from 'next/dynamic';
import { prefetchWidgetData } from '@/frontend/lib/dashboard/useWidgetData';
import { commandCenterPrefetchUrls } from './command-center/prefetchUrls';

// Each role's dashboard is downloaded only for that role, not all eleven for everyone (performance plan Phase 1).
// While it downloads — once, right after login — the same screen as the session loader is shown. Sidebar tabs have their
// OWN waiting spot inside the content area (TabLoading), so clicking a tab never brings this screen back (owner, 2026-10-13).
function RoleLoading() {
    return (
        <div className="h-screen w-full flex flex-col items-center justify-center bg-background gap-3">
            <Loader size="lg" />
            <TextShimmer duration={1.2} className="text-sm font-medium" baseColor="#64748b" gradientColor="#cbd5e1">
                Loading your dashboard…
            </TextShimmer>
        </div>
    );
}
const StaffDashboard = dynamic(() => import('./StaffDashboard'), { loading: RoleLoading });
const MstDashboard = dynamic(() => import('./MstDashboard'), { loading: RoleLoading });
const SecurityDashboard = dynamic(() => import('./SecurityDashboard'), { loading: RoleLoading });
const PropertyAdminDashboard = dynamic(() => import('./PropertyAdminDashboard'), { loading: RoleLoading });
const OrgAdminDashboard = dynamic(() => import('./OrgAdminDashboard'), { loading: RoleLoading });
const TechDashboard = dynamic(() => import('./TechDashboard'), { loading: RoleLoading });
const DepartmentConsole = dynamic(() => import('./DepartmentConsole'), { loading: RoleLoading });
const MasterAdminDashboard = dynamic(() => import('./MasterAdminDashboard'), { loading: RoleLoading });
const SoftServiceManagerDashboard = dynamic(() => import('./SoftServiceManagerDashboard'), { loading: RoleLoading });
const SuperTenantDashboard = dynamic(() => import('./SuperTenantDashboard'), { loading: RoleLoading });
const TenantDashboard = dynamic(() => import('./TenantDashboard'), { loading: RoleLoading });
const VendorDashboard = dynamic(() => import('@/frontend/components/vendors/VendorDashboard'), { loading: RoleLoading });
const ProcurementDashboard = dynamic(() => import('./ProcurementDashboard'), { loading: RoleLoading });

interface BDQuickStatsData {
    total_leads: number;
    lead_source_analytics?: { source_name: string; count: number }[];
    status_breakdown?: { status_id: string; status_name: string; color: string; count: number }[];
}

// Accounts users are siloed into the Finance workspace and have no FMS dashboard.
// Mirrors the CRM redirect shimmer below so the transition reads the same.
function AccountsWorkspaceRedirect({ orgId }: { orgId?: string | null }) {
    const router = useRouter();
    useEffect(() => {
        if (orgId) router.replace('/accounts');
    }, [orgId, router]);

    return (
        <div className="h-screen w-full flex flex-col items-center justify-center bg-slate-50">
            <div className="w-16 h-16 bg-primary/10 text-primary rounded-2xl flex items-center justify-center mb-4 animate-pulse">
                <IndianRupee className="w-8 h-8" />
            </div>
            <TextShimmer duration={1} className="text-xl font-black" baseColor="#1e293b" gradientColor="#94a3b8">
                Opening Finance…
            </TextShimmer>
            <p className="text-slate-500 mt-2 text-sm">Taking you to your workspace</p>
        </div>
    );
}

function BDQuickStats({ orgId }: { orgId: string }) {
    const [stats, setStats] = React.useState<BDQuickStatsData | null>(null);
    const [loading, setLoading] = React.useState(true);

    useEffect(() => {
        setLoading(true);
        fetch(`/api/crm/stats?type=admin&org_id=${orgId}&period=all`)
            .then(r => r.ok ? r.json() : null)
            .then(data => { setStats(data); setLoading(false); })
            .catch(() => setLoading(false));
    }, [orgId]);

    const sources = stats?.lead_source_analytics || [];
    const statusBreakdown = stats?.status_breakdown || [];
    const total = stats?.total_leads || 0;

    return (
        <BorderGlow
            backgroundColor="#ffffff"
            glowColor="192 20 58"
            colors={['#708F96', '#0EA5E9', '#F59E0B']}
            fillOpacity={0.03}
            borderRadius={24}
            glowRadius={20}
            glowIntensity={0.6}
            coneSpread={30}
            edgeSensitivity={45}
        >
            <div>
                {/* Compact header */}
                <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100">
                    <div className="flex items-center gap-2">
                        <div className="w-7 h-7 bg-primary/10 rounded-lg flex items-center justify-center">
                            <TrendingUp className="w-3.5 h-3.5 text-primary" />
                        </div>
                        <div>
                            <h3 className="text-sm font-black text-slate-900">BD Pipeline</h3>
                            <p className="text-[10px] text-slate-400 font-bold">{total} total leads</p>
                        </div>
                    </div>
                    <Link
                        href={`/${orgId}/crm`}
                        className="flex items-center gap-1 text-[10px] font-bold text-primary hover:underline"
                    >
                        Open CRM <ArrowRight className="w-3 h-3" />
                    </Link>
                </div>

                <div className="p-4 space-y-4">
                    {/* Source-wise tiles */}
                    {loading ? (
                        <div className="flex items-center justify-center py-6">
                            <TextShimmer duration={1.2} className="text-sm font-bold" baseColor="#94a3b8" gradientColor="#cbd5e1">
                                Loading pipeline data…
                            </TextShimmer>
                        </div>
                    ) : (
                        <div className="grid grid-cols-3 gap-2">
                            {sources.slice(0, 3).map((src) => (
                                <div key={src.source_name} className="p-3 bg-slate-50 rounded-xl">
                                    <div className="text-[10px] font-black text-slate-400 uppercase tracking-widest truncate mb-1">{src.source_name}</div>
                                    <div className="text-xl font-black text-slate-900">{src.count}</div>
                                </div>
                            ))}
                            {sources.length === 0 && (
                                <div className="col-span-3 text-center text-slate-400 text-xs py-3">No source data</div>
                            )}
                        </div>
                    )}

                    {/* Leads by Status — color-coded bars */}
                    {!loading && statusBreakdown.length > 0 && (
                        <div>
                            <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Leads by Status</p>
                            <div className="space-y-1.5">
                                {statusBreakdown.map((s) => (
                                    <div key={s.status_id} className="flex items-center gap-2">
                                        <div className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: s.color }} />
                                        <span className="text-[11px] font-bold text-slate-600 flex-1 truncate">{s.status_name}</span>
                                        <div className="w-24 h-1.5 bg-slate-100 rounded-full overflow-hidden flex-shrink-0">
                                            <div
                                                className="h-full rounded-full transition-all duration-500"
                                                style={{ width: `${total > 0 ? (s.count / total) * 100 : 0}%`, backgroundColor: s.color }}
                                            />
                                        </div>
                                        <span className="text-[11px] font-black text-slate-700 w-8 text-right">{s.count}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </BorderGlow>
    );
}

const UnifiedDashboard = () => {
    const { dashboardContent, dashboardPropertyId, dashboardRole, dashboardOrgId } = useDashboardContent();
    const { session, isLoading } = useAppSession();
    const router = useRouter();

    const role = (dashboardRole || session?.role)?.toLowerCase();
    const propertyIds = dashboardPropertyId ? [dashboardPropertyId] : session?.property_ids || [];

    // Auto-redirect BD roles to CRM immediately
    useEffect(() => {
        if (dashboardContent === undefined && !isLoading && (role === 'bd_admin' || role === 'bd_super_admin' || role === 'bd_rep')) {
            const orgId = dashboardOrgId || session?.org_id;
            if (orgId) {
                router.replace('/crm');
            }
        }
    }, [isLoading, role, dashboardOrgId, session?.org_id, router, dashboardContent]);

    // Org admins open on the Command Center: start its card requests now, while "Loading your dashboard…" is still on
    // screen and the dashboard's code downloads, so the cards find their data already on its way (performance plan
    // Phase 5A). Nothing waits for these; the loading screen is not held back.
    useEffect(() => {
        if (dashboardContent !== undefined || isLoading) return;
        if (role !== 'org_super_admin' && role !== 'org_admin') return;
        const orgId = session?.org_id;
        if (!orgId || !/^[0-9a-f-]{36}$/i.test(orgId)) return;
        const tab = new URLSearchParams(window.location.search).get('tab');
        if (tab && tab !== 'overview') return; // another tab opens first: the Command Center isn't shown
        const pathOrg = window.location.pathname.split('/')[1] || '';
        if (/^[0-9a-f-]{36}$/i.test(pathOrg) && pathOrg !== orgId) return; // viewing a different organisation
        prefetchWidgetData(commandCenterPrefetchUrls(orgId));
    }, [dashboardContent, isLoading, role, session?.org_id]);

    if (isLoading && dashboardContent === undefined) {
        return (
            <div className="h-screen w-full flex flex-col items-center justify-center bg-background gap-3">
                <Loader size="lg" />
                <TextShimmer duration={1.2} className="text-sm font-medium" baseColor="#64748b" gradientColor="#cbd5e1">
                    Loading your dashboard…
                </TextShimmer>
            </div>
        );
    }

    console.log('[UnifiedDashboard] Session Data:', { role, propertyIds, userId: session?.user_id });

    // Master Admin view
    if (role === 'master_admin') {
        return <MasterAdminDashboard />;
    }

    if (role === 'org_super_admin' || role === 'org_admin') {
        const isFromCrm = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('from') === 'crm';
        if (dashboardContent !== undefined && isFromCrm) {
            return <GenericPettyCashDashboard>{dashboardContent}</GenericPettyCashDashboard>;
        }
        // OrgAdminDashboard includes BDQuickStats card — fetches its own CRM data
        return <OrgAdminDashboard />;
    }

    // Tech team console (owner 2026-10-22): its own copy of the Super Admin tabs that work without super-admin rights,
    // plus the Task Manager Control Centre
    if (role === 'tech') {
        return <TechDashboard />;
    }

    // IT, Design and Legal consoles (owner 2026-10-28; Legal 2026-12-18): Meeting Room, Grievances, Task Manager, Feedback, Settings, Profile;
    // IT also gets Assets
    if (role === 'it' || role === 'design' || role === 'legal') {
        return <DepartmentConsole department={role} />;
    }

    // Ops Super Admin — operations management dashboard with all property access & pending validation card
    if (role === 'ops_super_admin') {
        return <PropertyAdminDashboard />;
    }

    // Procurement role - global dashboard
    if (role === 'procurement') {
        return <ProcurementDashboard />;
    }

    // Accounts is a silo (see frontend/lib/auth/silos.ts) — it has no FMS dashboard of its
    // own, so send it to the Finance workspace rather than the Access Restricted fallback.
    if (role === 'accounts') {
        return dashboardContent !== undefined ? <AccountsWorkspace>{dashboardContent}</AccountsWorkspace> : <AccountsWorkspaceRedirect orgId={dashboardOrgId || session?.org_id} />;
    }

    // Super Tenant — multi-property analytics dashboard
    if (role === 'super_tenant') {
        return <SuperTenantDashboard />;
    }

    // Standard Tenant / Client / Resident — tenant portal dashboard
    if (role === 'tenant' || role === 'tenant_user' || role === 'client' || role === 'resident' || role === 'tenant_admin') {
        const activePropertyId = propertyIds[0] || '';
        return <TenantDashboard initialPropertyId={activePropertyId} assignedPropertyIds={propertyIds} />;
    }

    // Soft Service Manager/Supervisor — dedicated dashboard
    if (role === 'soft_service_manager' || role === 'soft_service_supervisor' || role === 'soft_service_staff') {
        const activePropertyId = propertyIds[0] || 'prop-1';
        return <SoftServiceManagerDashboard propertyId={activePropertyId} userRole={role} />;
    }

    if (role === 'property_admin') {
        return <PropertyAdminDashboard />;
    }

    // Maintenance Vendor — their own task dashboard
    if (role === 'maintenance_vendor') {
        return <VendorDashboard />;
    }

    // BD roles already redirected above via useEffect
    // Show brief loading state while redirecting
    if (role === 'bd_admin' || role === 'bd_super_admin' || role === 'bd_rep') {
        if (dashboardContent !== undefined) return <GenericPettyCashDashboard>{dashboardContent}</GenericPettyCashDashboard>;
        return (
            <div className="h-screen w-full flex flex-col items-center justify-center bg-slate-50">
                <div className="w-16 h-16 bg-primary/10 text-primary rounded-2xl flex items-center justify-center mb-4 animate-pulse">
                    <TrendingUp className="w-8 h-8" />
                </div>
                <TextShimmer duration={1} className="text-xl font-black" baseColor="#1e293b" gradientColor="#94a3b8">
                    Opening CRM…
                </TextShimmer>
                <p className="text-slate-500 mt-2 text-sm">Taking you to your workspace</p>
            </div>
        );
    }

    if (role === 'staff' || role === 'employee') return <StaffDashboard />;
    if (role === 'mst' || role === 'maintenance') return <MstDashboard />;
    if (role === 'security' || role === 'security_guard') return <SecurityDashboard />;

    if (dashboardContent !== undefined) return <GenericPettyCashDashboard>{dashboardContent}</GenericPettyCashDashboard>;

    // Default Fallback
    return (
        <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-10 text-center">
            <div className="w-16 h-16 bg-rose-50 text-rose-500 rounded-2xl flex items-center justify-center mb-4">
                <AlertCircle className="w-8 h-8" />
            </div>
            <h2 className="text-xl font-black text-slate-900">Access Restricted</h2>
            <p className="text-slate-500 mt-2 max-w-sm">
                You don&apos;t have an active role assigned for this property. Please contact your administrator.
            </p>
        </div>
    );
};

/**
 * Petty Cash for roles without a dashboard of their own (HR, BD, …). Same frame as every other tab of the shared
 * dashboard layout (app/(dashboard)/layout.tsx): collapsible sidebar remembered under the same key, the ContextBar on
 * desktop, and the same content padding. Previously its `lg:pl-72` was cancelled by the project's own `.p-4` rule
 * (globals.css), so the page slid under the sidebar (owner 2026-10-16).
 */
function GenericPettyCashDashboard({ children }: { children: React.ReactNode }) {
    const [mobileOpen, setMobileOpen] = React.useState(false);
    const [sidebarOpen, setSidebarOpen] = React.useState(true);
    React.useEffect(() => {
        try {
            const saved = localStorage.getItem('dashboard_sidebar_open');
            if (saved !== null) setSidebarOpen(saved === 'true');
        } catch { /* storage unavailable: keep it open */ }
    }, []);
    const toggleSidebar = (openState?: boolean) => {
        setSidebarOpen(prev => {
            const next = openState !== undefined ? openState : !prev;
            try { localStorage.setItem('dashboard_sidebar_open', String(next)); } catch { /* ignore */ }
            return next;
        });
    };
    return <div className="flex min-h-screen bg-[#fafbfc]">
        <MobileHeader onMenuToggle={() => setMobileOpen(true)} />
        <DashboardSidebar isOpen={sidebarOpen} onClose={() => toggleSidebar(false)} onOpen={() => toggleSidebar(true)} isMobileOpen={mobileOpen} onMobileClose={() => setMobileOpen(false)} />
        <div className={`flex-1 flex flex-col min-w-0 pt-[56px] lg:pt-0 ${sidebarOpen ? 'lg:pl-72' : 'lg:pl-20'} transition-[padding] duration-300 ease-in-out border-l border-slate-300 shadow-[-4px_0_12px_-4px_rgba(0,0,0,0.05)] relative z-10 bg-background`}>
            <div className="hidden lg:block">
                <ContextBar isSidebarOpen={true} onToggleSidebar={() => toggleSidebar(true)} />
            </div>
            <main className="flex-1 overflow-y-auto overflow-x-hidden max-w-full min-w-0 touch-scroll responsive-container py-4 lg:py-6">{children}</main>
        </div>
    </div>;
}

export { BDQuickStats };
export default UnifiedDashboard;