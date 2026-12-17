'use client';

import React, { Activity, lazy, Suspense, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { motion } from 'framer-motion';
import {
    ArrowLeft, BadgeIndianRupee, BarChart3, CalendarDays, ChevronsLeft, ClipboardCheck, ClipboardList, DoorOpen, FileSpreadsheet, FileText, FolderKanban, LayoutDashboard,
    Layers, Mail, Plus, RefreshCw, Search, Send, Settings2, Users, Sun, Moon,
} from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import { EXIT_MANAGEMENT_SIDEBAR_ROLES, HR_SIDEBAR_ROLES } from '@/frontend/components/layout/DashboardSidebar';
import CandidateSearchTab, { RECRUITMENT_VIEW_IDS, type RecruitmentView } from '@/frontend/components/candidates/CandidateSearchTab';
import type { HubTab } from './RecruitmentHub';
import EchoAssistant, { echoLoginId } from './EchoAssistant';
import type { EchoNav } from '@/backend/lib/candidates/assistant-types';
import { useTheme } from '@/frontend/context/ThemeContext';
import { api, qs } from '@/frontend/components/candidates/api';
import { BTN_SECONDARY, EASE_PATIENT, Spinner } from '@/frontend/components/candidates/ui';

const RecruitmentHub = lazy(() => import('./RecruitmentHub'));
const HubTabs = lazy(() => import('./RecruitmentHub').then(m => ({ default: m.HubTabs })));
const RecruitmentDashboardView = lazy(() => import('@/frontend/components/candidates/RecruitmentDashboardView'));
const DirectorDashboard = lazy(() => import('../DirectorDashboard'));
const OffersView = lazy(() => import('@/frontend/components/candidates/OffersView'));
const AuditLog = lazy(() => import('@/frontend/components/candidates/PrivacyControls').then(m => ({ default: m.AuditLog })));
const InterviewHistory = lazy(() => import('../HiringInterviews'));
const HiringRequestsPage = lazy(() => import('../HiringRequestsPage'));
const ExitManagement = lazy(() => import('@/frontend/components/hr/ExitManagement'));
const ExitWorkspace = lazy(() => import('@/frontend/components/hr/ExitWorkspace'));
const OnboardingWorkspace = lazy(() => import('@/frontend/components/candidates/OnboardingWorkspace'));

/*
 * The Recruitment workspace (owner 2026-11-25): the base of the HRMS. The sidebar's Recruitment item opens it, the way
 * Business Development opens the CRM. It has its own chrome: a sidebar on the left with Home and every recruitment
 * screen, and "Autopilot" at the foot to go back to the app. Home is the Hub; the other sidebar items are the existing
 * Recruitment views, unchanged. The open item is kept in ?view= so a refresh or a shared link lands on the same screen.
 *
 * Revamp (owner 2026-11-30, after the reference reels): the sidebar is fixed to the left edge, grouped (Find, Hire,
 * Reach, Data, Setup), with a white pill that slides to the open item, and it collapses to an icon rail from its own
 * button (remembered in this browser). "Search people or roles" lives at its top, with Ctrl+K as a shortcut.
 */

type WorkspaceView = 'home' | 'director' | 'exit-management' | 'interviews' | RecruitmentView;
import { useHiringRequestsStatus } from '../HiringRequestsNavLink';

type Access = { hr: boolean; configure: boolean; reports: boolean; audit: boolean; requests: boolean; director?: boolean };
const CASE_ONLY: Access = { hr: false, configure: false, reports: false, audit: false, requests: false };

interface RailItem { id: WorkspaceView; label: string; icon: React.ComponentType<{ className?: string }> }
const EXIT_NAV: RailItem = { id: 'exit-management', label: 'Exit Management', icon: DoorOpen };
const ONBOARDING_NAV: RailItem = { id: 'onboarding', label: 'Onboarding', icon: ClipboardCheck };
const INTERVIEW_NAV: RailItem = { id: 'interviews', label: 'Interviews', icon: CalendarDays };
const RAIL_GROUPS: Array<{ title: string | null; items: RailItem[] }> = [
    { title: null, items: [{ id: 'home', label: 'Home', icon: LayoutDashboard }] },
    { title: 'Find', items: [
        { id: 'search', label: 'Search', icon: Search },
        { id: 'candidates', label: 'Candidates', icon: Users },
        { id: 'resumes', label: 'Resumes', icon: FileText },
    ] },
    { title: 'Hire', items: [
        { id: 'requisitions', label: 'Hiring', icon: ClipboardList },
        INTERVIEW_NAV,
        { id: 'positions', label: 'Positions', icon: FolderKanban },
        { id: 'pipeline', label: 'Pipeline', icon: Layers },
        { id: 'offers', label: 'Offers', icon: BadgeIndianRupee },
        ONBOARDING_NAV,
        EXIT_NAV,
    ] },
    { title: 'Reach', items: [
        { id: 'email', label: 'Email', icon: Mail },
        { id: 'outreach', label: 'Outreach', icon: Send },
    ] },
    { title: 'Data', items: [
        { id: 'sheets', label: 'Sheets', icon: FileSpreadsheet },
        { id: 'dashboard', label: 'Reports', icon: BarChart3 },
    ] },
    { title: 'Setup', items: [{ id: 'settings', label: 'Settings', icon: Settings2 }] },
];

const TITLES: Record<WorkspaceView, string> = {
    director: 'Overview',
    home: 'Recruitment', search: 'Search', requisitions: 'Hiring', positions: 'Positions', pipeline: 'Pipeline',
    offers: 'Offers', onboarding: 'Onboarding', 'exit-management': 'Exit Management', candidates: 'Candidates', resumes: 'Resumes', email: 'Email', outreach: 'Outreach', sheets: 'Sheets',
    dashboard: 'Reports', settings: 'Settings', interviews: 'Interviews',
};

const DESCRIPTIONS: Record<WorkspaceView, string> = {
    director: 'Hiring decisions and company-wide recruitment.',
    home: 'Your hiring day, at a glance.',
    search: 'Find the right people across your talent pool.',
    requisitions: 'Raise hiring requests and track their approvals.',
    interviews: 'Review scheduled interviews, scorecards and feedback.',
    positions: 'Every open role. One clear next step.',
    pipeline: 'Keep candidates moving, from application to offer.',
    offers: 'Manage approvals, offers and the journey to joining.',
    onboarding: 'Prepare new hires, track their checklist and activate employees.',
    'exit-management': 'Review resignations, clearances and exit letters.',
    candidates: 'Your talent pool, with every detail in reach.',
    resumes: 'Collect, review and organise your resume library.',
    email: 'Candidate conversations, with the context you need.',
    outreach: 'Build your shortlist and manage candidate outreach.',
    sheets: 'Keep recruitment trackers connected and up to date.',
    dashboard: 'Understand hiring progress and where to focus next.',
    settings: 'Shape the stages, decisions and templates your team uses.',
};

const isView = (v: string | null): v is RecruitmentView => !!v && (RECRUITMENT_VIEW_IDS as readonly string[]).includes(v);

/**
 * Whether the sidebar is collapsed to its icon rail, remembered in this browser. Read as an external store, so the
 * server renders it open and the browser takes over without a mismatch.
 */
const RAIL_STORE = 'recruitment-rail-collapsed';
const railListeners = new Set<() => void>();
const readCollapsed = () => { try { return localStorage.getItem(RAIL_STORE) === '1'; } catch { return false; } };
const subscribeRail = (listener: () => void) => { railListeners.add(listener); return () => { railListeners.delete(listener); }; };
const writeCollapsed = (on: boolean) => {
    try { localStorage.setItem(RAIL_STORE, on ? '1' : '0'); } catch { /* a remembered state is only a convenience */ }
    railListeners.forEach(listener => listener());
};

/** The sidebar's rows: the open one gets the sliding white pill and teal text; the rest are quiet. */
const RAIL_ROW = 'group relative flex h-10 shrink-0 items-center gap-3 rounded-xl px-[11px] text-left text-sm font-medium transition-colors duration-200 md:w-full';
const RAIL_ROW_OFF = 'text-text-secondary hover:bg-[#171b22]/[.05] hover:text-text-primary dark:hover:bg-white/[.07]';
const RAIL_ROW_ON = 'font-semibold text-primary-dark dark:text-primary';

export default function RecruitmentWorkspace({ orgId }: { orgId: string }) {
    const searchParams = useSearchParams();
    const { user, session, membership } = useAuth();
    const userId = user?.id;
    const loginId = echoLoginId(session?.access_token);
    const [tab, setTab] = useState<HubTab>(() => searchParams?.get('tab') === 'interviews' ? 'interviews' : 'overview');
    const { theme, toggleTheme } = useTheme();
    const [accessAttempt, setAccessAttempt] = useState(0);
    const [refreshingView, setRefreshingView] = useState<WorkspaceView | null>(null);
    const [directorRefresh, setDirectorRefresh] = useState(0);
    const [importRefreshes, setImportRefreshes] = useState({ resumes: 0, sheets: 0 });
    const [accessState, setAccessState] = useState<{ orgId: string; userId: string; access: Access | null; error: string; status: number } | null>(null);
    const collapsed = useSyncExternalStore(subscribeRail, readCollapsed, () => false);
    const toggleRail = () => writeCollapsed(!collapsed);
    useEffect(() => {
        if (!userId) return;
        const ctrl = new AbortController();
        let retryTimer: ReturnType<typeof setTimeout> | undefined;
        let recoverOnReconnect = false;
        const readAccess = async (retry: boolean) => {
            const res = await api<Access>(`/api/recruitment/access${qs({ orgId })}`, { signal: ctrl.signal, timeoutMs: 15_000 });
            if (ctrl.signal.aborted) return;
            const temporary = !res.ok && !res.aborted && (res.status === 0 || res.status >= 500);
            if (retry && temporary && navigator.onLine) {
                retryTimer = setTimeout(() => void readAccess(false), 500);
                return;
            }
            recoverOnReconnect = temporary;
            setAccessState({ orgId, userId, access: res.ok ? res.data : null, error: res.ok ? '' : res.error, status: res.status });
        };
        const reconnect = () => {
            if (!recoverOnReconnect) return;
            recoverOnReconnect = false;
            setAccessState(null);
            void readAccess(true);
        };
        window.addEventListener('online', reconnect);
        void readAccess(true);
        return () => {
            ctrl.abort();
            clearTimeout(retryTimer);
            window.removeEventListener('online', reconnect);
        };
    }, [orgId, userId, accessAttempt]);

    const viewParam = searchParams?.get('view') ?? null;
    const {canRaise,pending} = useHiringRequestsStatus(orgId,userId ?? undefined);
    const currentAccess = accessState?.orgId === orgId && accessState.userId === userId ? accessState : null;
    const hrAccess = !!currentAccess?.access?.hr;
    const [unread,setUnread] = useState(0);
    useEffect(() => {
        setUnread(0);
        if (!hrAccess) return;
        const ctrl = new AbortController();
        const refresh = async () => {
            const res = await api<{count:number}>(`/api/candidates/applications${qs({orgId,unread:1})}`, {signal:ctrl.signal});
            if (!ctrl.signal.aborted && res.ok) setUnread(res.data.count);
        };
        void refresh();
        window.addEventListener('recruitment-applications-read',refresh);
        window.addEventListener('focus',refresh);
        const timer = window.setInterval(refresh,60000);
        return () => {ctrl.abort();window.clearInterval(timer);window.removeEventListener('focus',refresh);window.removeEventListener('recruitment-applications-read',refresh);};
    },[orgId,hrAccess]);
    const exitView = viewParam === 'exit-management';
    const onboardingCases = viewParam === 'onboarding' && searchParams?.get('onboarding') === 'cases';
    // Assigned case work has its own API permissions, including for people outside Recruitment.
    const access = currentAccess?.access ?? ((exitView || onboardingCases) && currentAccess?.status === 403 ? CASE_ONLY : null);
    const interviewId = searchParams?.get('interview') ?? null;
    const view: WorkspaceView = exitView ? 'exit-management'
        : viewParam === 'interviews' || (viewParam === 'requisitions' && interviewId) ? 'interviews'
        : access?.director && (viewParam === 'director' || (!viewParam && !access.hr)) ? 'director'
        : isView(viewParam) && (viewParam !== 'settings' || access?.configure) ? viewParam : 'home';
    useEffect(() => {
        if (!refreshingView) return;
        const frame = requestAnimationFrame(() => setRefreshingView(null));
        return () => cancelAnimationFrame(frame);
    }, [refreshingView]);
    const refreshTab = () => {
        if (view === 'director') { setDirectorRefresh(n => n + 1); return; }
        if (access?.hr && (view === 'resumes' || view === 'sheets')) setImportRefreshes(current => ({ ...current, [view]: current[view] + 1 }));
        else setRefreshingView(view);
    };
    const refreshButton = <button type="button" className={BTN_SECONDARY} onClick={refreshTab} disabled={refreshingView === view} aria-label="Refresh this tab"><RefreshCw className="h-4 w-4" aria-hidden />Refresh</button>;

    const go = useCallback((next: WorkspaceView) => {
        const url = new URL(window.location.href);
        if (next !== 'interviews') url.searchParams.delete('interview');
        if (next !== 'requisitions') url.searchParams.delete('request');
        if (next !== 'onboarding' || hrAccess) url.searchParams.delete('onboarding');
        url.searchParams.delete('legacy');
        if (next !== 'exit-management' || url.searchParams.get('view') !== next) url.searchParams.delete('case');
        if (next !== 'exit-management') {
            url.searchParams.delete('exitTab');
            url.searchParams.delete('exitCase');
        }
        if (next === 'home') url.searchParams.delete('view'); else url.searchParams.set('view', next);
        if (url.href !== window.location.href) window.history.replaceState(null, '', url);
    }, [hrAccess]);

    // Ctrl+K (⌘K on a Mac) opens Search, as the sidebar's search box says.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); go('search'); document.getElementById('cand-keywords')?.focus({ preventScroll: false }); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [go]);

    // Back to the app: the HR logins' home is the HR console, everyone else's (Tech, admins) the dashboard.
    // Same role source as the shared sidebar.
    const role = (user?.user_metadata?.role || membership?.org_role || membership?.properties?.[0]?.role || 'employee').toLowerCase();
    const appHref = `/${orgId}${HR_SIDEBAR_ROLES.includes(role) ? '/hr-tickets' : '/dashboard'}`;

    // ECHO (owner 2026-11-30): its drawer sits in this row beside the page, and it opens screens through `go`.
    const [echoSlot, setEchoSlot] = useState<HTMLDivElement | null>(null);
    const [echoHeader, setEchoHeader] = useState<HTMLDivElement | null>(null);
    const [echoPosition, setEchoPosition] = useState<string | undefined>();
    const openFromEcho = useCallback((nav: EchoNav) => {
        if (nav.view === 'interviews' || nav.view === 'scorecards') { setTab(nav.view === 'interviews' ? 'interviews' : 'overview'); go('home'); }
        else go(nav.view);
        if (nav.positionId) setEchoPosition(nav.positionId);
    }, [go]);

    const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' });

    if (!currentAccess) return <div role="status" className="flex items-center gap-2 p-5"><Spinner />Checking Recruitment access…</div>;
    if (!access) return <div className="space-y-2 p-5">
        <h1 className="text-xl font-bold">Recruitment</h1>
        <p role="alert">{currentAccess.error || 'Recruitment is unavailable for this account.'}</p>
        <button type="button" className={BTN_SECONDARY} onClick={() => { setAccessState(null); setAccessAttempt(n => n + 1); }}>Try again</button>
    </div>;
    // Owner 2026-11-30 (Phase 4): managers, department heads and approvers (anyone without the HR role) get the same
    // sidebar and header as HR, with only the screens their access allows: the hiring requests, and for the people
    // who see reports, the reports and offer approvals. The screens themselves are the ones they had before.
    const restricted = !access.hr;
    const section: WorkspaceView | 'audit' = !restricted || exitView || onboardingCases || view === 'director' ? view
        : view === 'offers' && access.reports ? 'offers' : (view === 'requisitions' || view === 'interviews') && (access.requests || access.reports)
            ? view : access.reports ? 'dashboard' : access.requests ? 'requisitions' : 'audit';
    const shown: WorkspaceView = section === 'audit' ? 'home' : section;
    const hireItems: RailItem[] = [];
    const overview: RailItem = { id: 'director', label: TITLES.director, icon: LayoutDashboard };
    if (access.director) hireItems.push(overview);
    if (onboardingCases) hireItems.push(ONBOARDING_NAV);
    if (access.requests || access.reports) hireItems.push({ id: 'requisitions', label: 'Hiring', icon: ClipboardList }, INTERVIEW_NAV);
    if (exitView || EXIT_MANAGEMENT_SIDEBAR_ROLES.includes(role) || EXIT_MANAGEMENT_SIDEBAR_ROLES.includes(membership?.org_role ?? '')) hireItems.push(EXIT_NAV);
    const railGroups: typeof RAIL_GROUPS = restricted
        ? [
            ...(hireItems.length ? [{ title: 'Hire', items: hireItems }] : []),
            ...(access.reports ? [{ title: 'Insight', items: [{ id: 'dashboard' as const, label: 'Reports', icon: BarChart3 }, { id: 'offers' as const, label: 'Offer approvals', icon: BadgeIndianRupee }] }] : []),
        ]
        : RAIL_GROUPS.map(group => ({ ...group, items: !group.title && access.director
            ? [...group.items, overview]
            : group.items.filter(item => item.id !== 'settings' || access.configure) })).filter(group => group.items.length);
    if (unread) for (const group of railGroups) group.items = group.items.map(item => item.id === 'outreach' ? {...item,label:'Outreach ('+unread+')'} : item);
    if (pending) for(const group of railGroups) group.items = group.items.map(item => item.id === 'requisitions' ? {...item,label:`${item.label} (${pending})`} : item);
    const title = section === 'audit' ? 'Recruitment' : TITLES[shown];
    const description = section === 'audit' ? 'Your recruitment activity.' : shown === 'home' ? today : DESCRIPTIONS[shown];
    const exitTab = searchParams?.get('exitTab') ?? undefined;
    const exitCase = searchParams?.get('exitCase') ?? undefined;

    /** A label in the sidebar: hidden (and out of the way) once the rail is collapsed, on md and up. */
    const label = (text: React.ReactNode, extra = '') => (
        <span className={`min-w-0 truncate transition-opacity duration-200 ${collapsed ? 'md:pointer-events-none md:opacity-0' : ''} ${extra}`}>{text}</span>
    );

    return (
        // data-recruitment-workspace switches on the workspace skin in app/globals.css (neutral surface tokens, this page only).
        // On md and up the page itself does not scroll: <main> does, so the sidebar stays put and sticky panels inside
        // (Search's filters, the quick view, ECHO's drawer) rest against the top of the page, whatever <body> sets.
        <div data-recruitment-workspace="" className="relative isolate flex min-h-[calc(100dvh/var(--app-zoom,1))] flex-col bg-background text-text-primary md:h-[calc(100dvh/var(--app-zoom,1))] md:flex-row md:overflow-hidden">
            <a href="#recruitment-main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-xl focus:bg-white focus:p-3 focus:text-stone-700">Skip to recruitment content</a>

            {/* The sidebar: fixed to the left edge on md and up (sticky to the top of the window, the full height), a
                scrolling row of pills on phones. */}
            <nav
                aria-label="Recruitment sections"
                data-collapsed={collapsed ? '' : undefined}
                style={{ '--rail-w': collapsed ? '72px' : '248px' } as React.CSSProperties}
                className="relative z-20 flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-surface px-3 py-2 md:h-full md:w-[var(--rail-w)] md:flex-col md:gap-0 md:overflow-y-auto md:overflow-x-hidden md:border-b-0 md:border-r md:px-3 md:py-4 md:transition-[width] md:duration-300 md:ease-[var(--w-ease-patient)] motion-reduce:transition-none"
            >
                {/* Brand and the collapse button */}
                <div className={`relative flex shrink-0 items-center justify-center pr-2 md:mb-4 md:flex-col md:gap-1 md:pr-0 ${collapsed ? 'md:pt-10' : 'md:pt-3'}`}>
                    <img src="/autopilot-logo-new.png" alt="Autopilot" className={`h-auto w-24 object-contain dark:invert ${collapsed ? 'md:w-12' : 'md:h-10 md:w-auto'}`} />
                    {!collapsed && <span className="hidden text-[10px] font-black uppercase tracking-[0.2em] text-text-tertiary md:block">Recruitment</span>}
                    <button
                        type="button"
                        onClick={toggleRail}
                        aria-expanded={!collapsed}
                        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                        style={{ left: collapsed ? 4 : 186 }}
                        className="absolute top-0 z-10 hidden h-9 w-9 items-center justify-center rounded-[11px] border border-border bg-surface text-text-secondary transition-[left,background-color,color,box-shadow] duration-300 ease-[var(--w-ease-patient)] hover:bg-primary/10 hover:text-primary-dark hover:shadow-[var(--w-shadow-hover)] motion-reduce:transition-none md:flex dark:hover:text-primary"
                    >
                        <ChevronsLeft className={`h-[18px] w-[18px] transition-transform duration-300 ${collapsed ? 'rotate-180' : ''}`} aria-hidden />
                    </button>
                </div>

                {/* Search people or roles: opens the Search screen (HR only: the others have no Search). */}
                {!restricted && (
                <button
                    type="button"
                    onClick={() => { go('search'); document.getElementById('cand-keywords')?.focus({ preventScroll: false }); }}
                    aria-label="Search people or roles (Ctrl+K)"
                    title="Search people or roles (Ctrl+K)"
                    className={`${RAIL_ROW} ${RAIL_ROW_OFF} mb-3 hidden border border-border bg-surface-elevated hover:bg-surface md:flex`}
                >
                    <Search className="h-[17px] w-[17px] shrink-0 text-text-tertiary" aria-hidden />
                    {label('Search people or roles', 'flex-1 text-[13px] font-normal text-text-secondary')}
                    {label(<kbd className="rounded-md bg-surface px-1.5 py-0.5 font-sans text-[11px] font-semibold text-text-secondary ring-1 ring-inset ring-border">Ctrl K</kbd>, 'shrink-0')}
                </button>
                )}

                {railGroups.map(group => {
                    const items = group.items;
                    return (
                        <React.Fragment key={group.title ?? 'top'}>
                            {group.title && (
                                <div className="relative hidden h-7 shrink-0 md:block" aria-hidden>
                                    <span className={`absolute bottom-1 left-3 text-[11px] font-semibold uppercase tracking-[.06em] text-text-tertiary transition-opacity duration-200 ${collapsed ? 'opacity-0' : ''}`}>{group.title}</span>
                                    <span className={`absolute left-3 right-3 top-3 h-px bg-border transition-opacity duration-200 ${collapsed ? '' : 'opacity-0'}`} />
                                </div>
                            )}
                            {items.map(({ id, label: text, icon: Icon }) => {
                                const on = shown === id;
                                return (
                                    <button
                                        key={id}
                                        id={`recruitment-nav-${id}`}
                                        type="button"
                                        onClick={() => go(id)}
                                        aria-current={on ? 'page' : undefined}
                                        title={collapsed ? text : undefined}
                                        className={`${RAIL_ROW} ${on ? RAIL_ROW_ON : RAIL_ROW_OFF}`}
                                    >
                                        {on && (
                                            <motion.span
                                                layoutId="recruitment-rail-pill"
                                                transition={{ duration: 0.4, ease: EASE_PATIENT }}
                                                className="absolute inset-0 rounded-xl bg-surface shadow-[0_1px_2px_rgba(16,24,40,.06),0_4px_12px_rgba(16,24,40,.08)] ring-1 ring-inset ring-border-subtle dark:bg-white/[.09] dark:ring-white/10"
                                                aria-hidden
                                            />
                                        )}
                                        <Icon className="relative h-[19px] w-[19px] shrink-0" aria-hidden />
                                        {label(text, 'relative')}
                                    </button>
                                );
                            })}
                        </React.Fragment>
                    );
                })}

                <div className="hidden min-h-3 grow md:block" />
                {/* Back to the app, the way the CRM's switch goes back to the FMS. */}
                <Link
                    href={appHref}
                    title={restricted ? 'Back to the dashboard' : 'Back to the Autopilot app'}
                    className={`${RAIL_ROW} ${RAIL_ROW_OFF} md:mt-2 md:border-t md:border-border md:pt-2`}
                >
                    <ArrowLeft className="h-[19px] w-[19px] shrink-0" aria-hidden />
                    {label(restricted ? 'Back to dashboard' : 'Autopilot')}
                </Link>
            </nav>

            <main id="recruitment-main" className="relative z-0 flex min-w-0 flex-1 flex-col gap-4 px-3 pb-7 pt-3 md:min-h-0 md:overflow-y-auto md:px-6 md:py-5 md:[--panel-sticky-top:1rem]">
                <header className="recruitment-header flex flex-wrap items-center gap-2">
                    <div className={shown === 'onboarding' || exitView ? 'mr-1 min-w-0' : 'mr-1 shrink-0'}>
                        <h1 className="m-0 font-display text-2xl font-extrabold tracking-[-0.03em]">{title}</h1>
                        <p className="m-0 mt-1 text-sm text-text-secondary">{description}</p>
                    </div>
                    {!restricted && view === 'home' && <Suspense fallback={<Spinner />}><HubTabs tab={tab} setTab={setTab} /></Suspense>}
                    <div className="grow" />
                    {refreshButton}
                    {!restricted && view !== 'home' && <div ref={setEchoHeader} className="flex items-center gap-2" />}
                    <div role="group" aria-label="Color theme" className="flex rounded-xl border border-border bg-surface p-1">
                        <button type="button" onClick={() => { if (theme !== 'light') toggleTheme(); }} aria-label="Switch to light theme" aria-pressed={theme === 'light'} className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${theme === 'light' ? 'bg-[#f5b81e] text-[#262626]' : 'text-text-secondary hover:text-text-primary'}`}><Sun className="h-[18px] w-[18px]" aria-hidden /></button>
                        <button type="button" onClick={() => { if (theme !== 'dark') toggleTheme(); }} aria-label="Switch to dark theme" aria-pressed={theme === 'dark'} className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${theme === 'dark' ? 'bg-primary text-white' : 'text-text-secondary hover:text-text-primary'}`}><Moon className="h-[18px] w-[18px]" aria-hidden /></button>
                    </div>
                    {/* Not on Email (owner 2026-12-17): the mailbox has its own New email button. */}
                    {canRaise && shown !== 'requisitions' && shown !== 'onboarding' && shown !== 'email' && !exitView && (
                        <button type="button"
                            onClick={() => go('requisitions')}
                            className="recruitment-primary inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-white"
                        >
                            <Plus className="h-4 w-4" aria-hidden />Hiring request
                        </button>
                    )}
                </header>

                {onboardingCases && refreshingView !== 'onboarding' && <Suspense fallback={<Spinner />}>
                    <OnboardingWorkspace key={orgId} org={orgId} initialId={searchParams?.get('case') ?? undefined} legacyId={searchParams?.get('legacy') ?? undefined} />
                </Suspense>}
                {exitView && <Activity mode={refreshingView === view ? 'hidden' : 'visible'}>
                    <Suspense fallback={<Spinner />}>
                        {exitTab || exitCase ? <ExitManagement key={`${orgId}:${exitTab}:${exitCase}`} orgId={orgId} initialTab={exitTab} initialCase={exitCase} /> : <ExitWorkspace key={orgId} org={orgId} initialCase={searchParams?.get('case') ?? undefined} />}
                    </Suspense>
                </Activity>}
                {section === 'interviews' && <Activity mode={refreshingView === 'interviews' ? 'hidden' : 'visible'}>
                    <Suspense fallback={<Spinner />}><InterviewHistory key={orgId + (interviewId ?? '')} orgId={orgId} interviewId={interviewId} /></Suspense>
                </Activity>}
                {section === 'director' ? <Suspense fallback={<Spinner />}><DirectorDashboard key={orgId} orgId={orgId} refreshVersion={directorRefresh} /></Suspense> : restricted ? (
                    // The screens a manager, department head or approver had before, in the same shell as HR's.
                    <Activity mode={refreshingView === view ? 'hidden' : 'visible'}>
                        <Suspense fallback={<Spinner />}>
                        {section === 'dashboard' && <RecruitmentDashboardView orgId={orgId} restricted />}
                        {section === 'offers' && <OffersView orgId={orgId} />}
                        {section === 'requisitions' && <HiringRequestsPage key={orgId} orgId={orgId} mode={access.reports ? 'hr' : 'manager'} embedded />}
                        {section === 'audit' && (access.audit ? <AuditLog orgId={orgId} /> : <p className="text-sm text-text-secondary">No recruitment workspace is assigned to this account.</p>)}
                        </Suspense>
                    </Activity>
                ) : (<>
                {user?.id && <EchoAssistant key={`${orgId}:${user.id}:${loginId}`} orgId={orgId} userId={user.id} loginId={loginId} showStrip={view === 'home'} drawerSlot={echoSlot} headerSlot={echoHeader} floatingVoice onNavigate={openFromEcho} />}

                {view === 'home' && <Activity mode={refreshingView === 'home' ? 'hidden' : 'visible'}><Suspense fallback={<Spinner />}><RecruitmentHub orgId={orgId} onOpen={go} tab={tab} setTab={setTab} /></Suspense></Activity>}

                {/* Every other sidebar item is the existing Recruitment view. Kept mounted once opened, so going Home and
                    back never loses a search or an upload in progress. */}
                <div data-recruitment-views="" className="min-w-0">
                    <CandidateSearchTab
                        key={orgId}
                        orgId={orgId}
                        collapseStyle="chevron"
                        view={!onboardingCases && isView(view) ? view : null}
                        onViewChange={go}
                        initialPositionId={echoPosition ?? searchParams?.get('position') ?? undefined}
                        refreshingView={isView(refreshingView) ? refreshingView : null}
                        importRefreshes={importRefreshes}
                        hideTabs
                    />
                </div>
                </>)}
            </main>
            {/* ECHO's drawer lands here, a third column beside the page. */}
            <div ref={setEchoSlot} className="contents" />
        </div>
    );
}
