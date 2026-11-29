'use client';

import React, { Activity, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
    ArrowLeft, BadgeIndianRupee, BarChart3, ClipboardList, FileSpreadsheet, FileText, FolderKanban, LayoutDashboard,
    Layers, Mail, Plus, RefreshCw, Search, Send, Settings2, Sparkles, Users, Sun, Moon,
} from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import { HR_SIDEBAR_ROLES } from '@/frontend/components/layout/DashboardSidebar';
import CandidateSearchTab, { RECRUITMENT_VIEW_IDS, type RecruitmentView } from '@/frontend/components/candidates/CandidateSearchTab';
import RecruitmentHub, { HubTabs, type HubTab } from './RecruitmentHub';
import { useTheme } from '@/frontend/context/ThemeContext';
import { api, qs } from '@/frontend/components/candidates/api';
import { BTN_SECONDARY, Spinner } from '@/frontend/components/candidates/ui';
import RecruitmentPrivacyView from '@/frontend/components/candidates/RecruitmentPrivacyView';
import RecruitmentDashboardView from '@/frontend/components/candidates/RecruitmentDashboardView';
import OffersView from '@/frontend/components/candidates/OffersView';
import { AuditLog } from '@/frontend/components/candidates/PrivacyControls';
import HiringManagerCandidates from '../HiringManagerCandidates';
import RequisitionsView from '../RequisitionsView';

/*
 * The Recruitment workspace (owner 2026-11-25): the base of the HRMS. The sidebar's Recruitment item opens it, the way
 * Business Development opens the CRM. It has its own chrome (design "21 · Hub"): a glass rail on the left with Home and
 * every recruitment screen, and "Autopilot" at the foot to go back to the app. Home is the Hub; the other rail items
 * are the existing Recruitment views, unchanged. The open item is kept in ?view= so a refresh or a shared link lands
 * on the same screen.
 */

type WorkspaceView = 'home' | 'privacy' | RecruitmentView;
type Access = { hr: boolean; configure: boolean; reports: boolean; audit: boolean; privacy: boolean; requests: boolean };

const RAIL: Array<{ id: WorkspaceView; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'home', label: 'Home', icon: LayoutDashboard },
    { id: 'search', label: 'Search', icon: Search },
    { id: 'requisitions', label: 'Requests', icon: ClipboardList },
    { id: 'positions', label: 'Positions', icon: FolderKanban },
    { id: 'pipeline', label: 'Pipeline', icon: Layers },
    { id: 'offers', label: 'Offers', icon: BadgeIndianRupee },
    { id: 'candidates', label: 'People', icon: Users },
    { id: 'resumes', label: 'Resumes', icon: FileText },
    { id: 'email', label: 'Email', icon: Mail },
    { id: 'outreach', label: 'Outreach', icon: Send },
    { id: 'sheets', label: 'Sheets', icon: FileSpreadsheet },
    { id: 'dashboard', label: 'Reports', icon: BarChart3 },
    { id: 'settings', label: 'Settings', icon: Settings2 },
    { id: 'privacy', label: 'Privacy', icon: ClipboardList },
];

const TITLES: Record<WorkspaceView, string> = {
    home: 'Recruitment', search: 'Search', requisitions: 'Hiring requests', positions: 'Positions', pipeline: 'Pipeline',
    offers: 'Offers', candidates: 'People', resumes: 'Resumes', email: 'Email', outreach: 'Outreach', sheets: 'Sheets',
    dashboard: 'Reports', settings: 'Settings', privacy: 'Privacy',
};

const DESCRIPTIONS: Record<WorkspaceView, string> = {
    home: 'Your hiring day, at a glance.',
    search: 'Find the right people across your talent pool.',
    requisitions: 'Turn hiring needs into approved opportunities.',
    positions: 'Every open role. One clear next step.',
    pipeline: 'Keep candidates moving, from application to offer.',
    offers: 'Manage approvals, offers and the journey to joining.',
    candidates: 'Your talent pool, with every detail in reach.',
    resumes: 'Collect, review and organise your resume library.',
    email: 'Candidate conversations, with the context you need.',
    outreach: 'Build your shortlist and manage candidate outreach.',
    sheets: 'Keep recruitment trackers connected and up to date.',
    dashboard: 'Understand hiring progress and where to focus next.',
    settings: 'Shape the stages, decisions and templates your team uses.',
    privacy: 'Review consent and inactive candidate records.',
};

const isView = (v: string | null): v is RecruitmentView => !!v && (RECRUITMENT_VIEW_IDS as readonly string[]).includes(v);

export default function RecruitmentWorkspace({ orgId }: { orgId: string }) {
    const searchParams = useSearchParams();
    const { user, membership } = useAuth();
    const [tab, setTab] = useState<HubTab>('overview');
    const { theme, toggleTheme } = useTheme();
    const [accessAttempt, setAccessAttempt] = useState(0);
    const [refreshingView, setRefreshingView] = useState<WorkspaceView | null>(null);
    const [importRefreshes, setImportRefreshes] = useState({ resumes: 0, sheets: 0 });
    const [accessState, setAccessState] = useState<{ orgId: string; access: Access | null; error: string } | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<Access>(`/api/recruitment/access${qs({ orgId })}`, { signal: ctrl.signal, timeoutMs: 15_000 }).then(res => {
            if (!ctrl.signal.aborted) setAccessState({ orgId, access: res.ok ? res.data : null, error: res.ok ? '' : res.error });
        });
        return () => ctrl.abort();
    }, [orgId, accessAttempt]);

    const viewParam = searchParams?.get('view') ?? null;
    const access = accessState?.orgId === orgId ? accessState.access : null;
    const view: WorkspaceView = viewParam === 'privacy' && access?.privacy ? 'privacy'
        : isView(viewParam) && (viewParam !== 'settings' || access?.configure) ? viewParam : 'home';
    useEffect(() => {
        if (!refreshingView) return;
        const frame = requestAnimationFrame(() => setRefreshingView(null));
        return () => cancelAnimationFrame(frame);
    }, [refreshingView]);
    const refreshTab = () => {
        if (access?.hr && (view === 'resumes' || view === 'sheets')) setImportRefreshes(current => ({ ...current, [view]: current[view] + 1 }));
        else setRefreshingView(view);
    };
    const refreshButton = <button type="button" className={BTN_SECONDARY} onClick={refreshTab} disabled={refreshingView === view} aria-label="Refresh this tab"><RefreshCw className="h-4 w-4" aria-hidden />Refresh</button>;

    const go = useCallback((next: WorkspaceView) => {
        const url = new URL(window.location.href);
        if (next === 'home') url.searchParams.delete('view'); else url.searchParams.set('view', next);
        if (url.href !== window.location.href) window.history.replaceState(null, '', url);
    }, []);

    // Back to the app: the HR logins' home is the HR console, everyone else's (Tech, admins) the dashboard.
    // Same role source as the shared sidebar.
    const role = (user?.user_metadata?.role || membership?.org_role || membership?.properties?.[0]?.role || 'employee').toLowerCase();
    const appHref = `/${orgId}${HR_SIDEBAR_ROLES.includes(role) ? '/hr-tickets' : '/dashboard'}`;

    const firstName = ((user?.user_metadata?.full_name as string | undefined) || user?.email?.split('@')[0] || '').split(' ')[0];
    const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' });

    if (accessState?.orgId !== orgId) return <div className="p-5"><Spinner /></div>;
    if (!access) return <div className="space-y-2 p-5">
        <p role="alert">{accessState.error || 'Recruitment is unavailable for this account.'}</p>
        <button type="button" className={BTN_SECONDARY} onClick={() => { setAccessState(null); setAccessAttempt(n => n + 1); }}>Try again</button>
    </div>;
    if (!access.hr) {
        const section = view === 'offers' && access.reports ? 'offers' : view === 'requisitions' && (access.requests || access.reports)
            ? 'requisitions' : access.reports ? 'dashboard' : access.requests ? 'requisitions' : 'audit';
        return <main className="mx-auto max-w-6xl space-y-4 p-5">
            <Link href={appHref} className={BTN_SECONDARY}><ArrowLeft className="h-4 w-4" />Back to dashboard</Link>
            <nav aria-label="Recruitment sections" className="flex flex-wrap gap-2">
                {access.reports && <><button type="button" className={BTN_SECONDARY} onClick={() => go('dashboard')}>Reports</button>
                    <button type="button" className={BTN_SECONDARY} onClick={() => go('offers')}>Offer approvals</button></>}
                {(access.requests || access.reports) && <button type="button" className={BTN_SECONDARY} onClick={() => go('requisitions')}>Hiring requests</button>}
                {refreshButton}
            </nav>
            <Activity mode={refreshingView === view ? 'hidden' : 'visible'}>
            {section === 'dashboard' && <RecruitmentDashboardView orgId={orgId} restricted />}
            {section === 'offers' && <OffersView orgId={orgId} />}
            {section === 'requisitions' && <><RequisitionsView orgId={orgId} mode={access.reports ? 'hr' : 'manager'} /><HiringManagerCandidates orgId={orgId} /></>}
            {section === 'audit' && (access.audit ? <AuditLog orgId={orgId} /> : <p>No recruitment workspace is assigned to this account.</p>)}
            </Activity>
        </main>;
    }

    return (
        // data-recruitment-workspace switches on the workspace skin in app/globals.css (neutral surface tokens, this page only).
        <div data-recruitment-workspace="" className="relative isolate flex min-h-[calc(100dvh/var(--app-zoom,1))] flex-col overflow-hidden bg-[#f4f5fc] text-[#17152e] md:flex-row dark:bg-[#171717] dark:text-[#fafaf9]">
            <a href="#recruitment-main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-xl focus:bg-white focus:p-3 focus:text-stone-700">Skip to recruitment content</a>
            <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_30%_0%,#a5b4fc,transparent_45%),radial-gradient(ellipse_at_100%_45%,#c4b5fd,transparent_40%)] opacity-15 dark:opacity-10" />

            <nav
                aria-label="Recruitment sections"
                className="relative z-10 m-3 flex shrink-0 gap-0.5 overflow-x-auto rounded-[26px] border border-white/95 bg-white/65 p-2 shadow-[0_14px_38px_rgba(45,45,40,.1)] backdrop-blur-[26px] md:sticky md:top-4 md:m-4 md:max-h-[calc(100dvh/var(--app-zoom,1)-2rem)] md:w-[88px] md:flex-col md:overflow-y-auto md:overflow-x-hidden md:px-2 md:py-3 dark:border-white/[.13] dark:bg-white/[.07] dark:shadow-[0_14px_38px_rgba(0,0,0,.45)]"
            >
                <div className="hidden justify-center pb-2.5 pt-0.5 md:flex">
                    <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-600 text-white"><Sparkles className="h-5 w-5" aria-hidden /></span>
                </div>
                {RAIL.filter(item => item.id === 'privacy' ? access.privacy : item.id !== 'settings' || access.configure).map(({ id, label, icon: Icon }) => {
                    const on = view === id;
                    return (
                        <button
                            key={id}
                            id={`recruitment-nav-${id}`}
                            type="button"
                            onClick={() => go(id)}
                            aria-current={on ? 'page' : undefined}
                            className={`flex min-h-[54px] min-w-[68px] shrink-0 flex-col items-center justify-center gap-[3px] rounded-[18px] px-0.5 py-2 text-[11px] font-bold transition-[background-color,color,transform] duration-200 md:min-w-0 ${on
                                ? 'bg-indigo-600 text-white shadow-[0_10px_24px_rgba(53,53,53,.25)]'
                                : 'text-[#575757] hover:-translate-y-0.5 hover:bg-[#262626]/5 hover:text-[#262626] dark:text-[#d6d3d1] dark:hover:bg-white/[.07] dark:hover:text-white'}`}
                        >
                            <Icon className="h-[19px] w-[19px]" aria-hidden />
                            <span>{label}</span>
                        </button>
                    );
                })}
                <div className="hidden min-h-3 grow md:block" />
                {/* Back to the app, the way the CRM's switch goes back to the FMS. */}
                <Link
                    href={appHref}
                    title="Back to the Autopilot app"
                    className="flex min-h-[54px] min-w-[68px] shrink-0 flex-col items-center justify-center gap-[3px] rounded-[18px] px-0.5 py-2 text-[11px] font-bold text-[#575757] transition-[background-color,color,transform] duration-200 hover:-translate-y-0.5 hover:bg-[#262626]/5 hover:text-[#262626] md:min-w-0 dark:text-[#d6d3d1] dark:hover:bg-white/[.07] dark:hover:text-white"
                >
                    <ArrowLeft className="h-[19px] w-[19px]" aria-hidden />
                    <span>Autopilot</span>
                </Link>
            </nav>

            <main id="recruitment-main" className="relative z-0 flex min-w-0 flex-1 flex-col gap-4 px-3 pb-7 md:py-[18px] md:pl-1 md:pr-6">
                <header className="recruitment-header flex flex-wrap items-center gap-2">
                    <div className="mr-1 shrink-0">
                        <h1 className="m-0 font-display text-2xl font-extrabold tracking-[-0.03em]">{TITLES[view]}</h1>
                        <p className="m-0 mt-1 text-sm text-[#575757] dark:text-[#d6d3d1]">{view === 'home' ? today : DESCRIPTIONS[view]}</p>
                    </div>
                    {view === 'home' && <HubTabs tab={tab} setTab={setTab} />}
                    <div className="grow" />
                    {refreshButton}
                    {view !== 'search' && (
                        <button
                            type="button"
                            onClick={() => go('search')}
                            aria-label="Search people or roles"
                            className="flex min-h-11 items-center gap-2.5 rounded-full border border-white/95 bg-white/65 px-4 text-left text-sm text-[#737373] backdrop-blur-[24px] transition-colors hover:text-[#262626] sm:w-[205px] dark:border-white/[.13] dark:bg-white/[.07] dark:text-[#a8a29e] dark:hover:text-white"
                        >
                            <Search className="h-[17px] w-[17px] shrink-0" aria-hidden /><span className="hidden sm:inline">Search people or roles</span>
                        </button>
                    )}
                    <div role="group" aria-label="Color theme" className="flex rounded-full border border-white/95 bg-white/65 p-1 dark:border-white/10 dark:bg-white/10">
                        <button type="button" onClick={() => { if (theme !== 'light') toggleTheme(); }} aria-label="Switch to light theme" aria-pressed={theme === 'light'} className={`inline-flex h-8 w-8 items-center justify-center rounded-full ${theme === 'light' ? 'bg-[#f59e0b] text-[#262626]' : 'text-text-secondary'}`}><Sun className="h-5 w-5" aria-hidden /></button>
                        <button type="button" onClick={() => { if (theme !== 'dark') toggleTheme(); }} aria-label="Switch to dark theme" aria-pressed={theme === 'dark'} className={`inline-flex h-8 w-8 items-center justify-center rounded-full ${theme === 'dark' ? 'bg-primary text-white' : 'text-text-secondary'}`}><Moon className="h-5 w-5" aria-hidden /></button>
                    </div>
                    {view !== 'requisitions' && (
                        <Link
                            href={`/${orgId}/hiring-requests`}
                            className="recruitment-primary inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-indigo-600 bg-[#353535] px-[18px] text-sm font-bold text-white shadow-[0_10px_24px_rgba(53,53,53,.22)] transition-transform hover:-translate-y-0.5 active:scale-[.96]"
                        >
                            <Plus className="h-4 w-4" aria-hidden />Hiring request
                        </Link>
                    )}
                </header>

                {view === 'home' && <Activity mode={refreshingView === 'home' ? 'hidden' : 'visible'}><RecruitmentHub orgId={orgId} firstName={firstName} onOpen={go} tab={tab} setTab={setTab} /></Activity>}
                {view === 'privacy' && <Activity mode={refreshingView === 'privacy' ? 'hidden' : 'visible'}><RecruitmentPrivacyView orgId={orgId} /></Activity>}

                {/* Every other rail item is the existing Recruitment view. Kept mounted once opened, so going Home and
                    back never loses a search or an upload in progress. */}
                <div data-recruitment-views="" className="min-w-0">
                    <CandidateSearchTab
                        key={orgId}
                        orgId={orgId}
                        collapseStyle="chevron"
                        view={view === 'home' || view === 'privacy' ? null : view}
                        onViewChange={go}
                        initialPositionId={searchParams?.get('position') ?? undefined}
                        refreshingView={isView(refreshingView) ? refreshingView : null}
                        importRefreshes={importRefreshes}
                        hideTabs
                    />
                </div>
            </main>
        </div>
    );
}
