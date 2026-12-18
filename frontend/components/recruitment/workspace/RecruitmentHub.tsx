'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowRight, BadgeIndianRupee, CalendarDays, Check, ClipboardList, FolderKanban, Lock, RefreshCw, Users } from 'lucide-react';
import { RequisitionDrawer } from '@/frontend/components/recruitment/RequisitionsView';
import HubBars from './HubBars';
import DashboardScorecards from './DashboardScorecards';
import HubCandidates from './HubCandidates';
import { hrDirectorFallback } from '@/backend/lib/candidates/requisition-progress';
import ApplicationFollowups from './ApplicationFollowups';
import { INTERVIEW_STATUS_LABELS, OFFER_STATUS_LABELS, STATUS_LABELS, type CandidateRecord, type CandidateListResponse, type RecruitmentDashboard, type RequisitionListResponse } from '@/backend/lib/candidates/types';
import { api, NO_ACCESS_MESSAGE, qs } from '@/frontend/components/candidates/api';
import CandidateDetails from '@/frontend/components/candidates/CandidateDetails';
import RecordForm from '@/frontend/components/candidates/RecordForm';
import { formatDate, formatNotice } from '@/frontend/components/candidates/format';
import { EASE_PATIENT, Spinner, UiProvider } from '@/frontend/components/candidates/ui';
import type { RecruitmentView } from '@/frontend/components/candidates/CandidateSearchTab';
import { BTN, BTN_PRI, EYEBROW, GLASS, H2, initials, INK2, INK3, plural, ROTATE, TONE, type Tone } from './hub-ui';
import HubPipeline from './HubPipeline';
import HubInsights from './HubInsights';
import HubInterviews from './HubInterviews';
import { onInterviewUpdate } from '@/frontend/components/candidates/interview-updates';

// Owner 2026-11-30: the daily briefing moved to ECHO's strip above this (EchoAssistant.tsx). Candidate actions reuse the existing profile and edit workflows.
// Revamp (owner 2026-11-30, after the reference reels): the same hub on white cards with a hairline, the tabs and
// the scope switch as segmented controls whose white pill slides, the totals as stat cards with a dot-matrix week, and
// the smaller numbers as tiles. Every number, list and action is the one that was there before.

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

/** A segmented control whose white pill slides to the chosen option. */
function Segments<T extends string>({ value, options, onChange, label, layoutId, role = 'group', size = 'md' }: {
    value: T; options: ReadonlyArray<{ id: T; label: string }>; onChange: (v: T) => void; label: string; layoutId: string; role?: 'group' | 'tablist'; size?: 'sm' | 'md';
}) {
    return (
        <div role={role} aria-label={label} className={`inline-flex max-w-full gap-0.5 overflow-x-auto rounded-xl bg-muted ${size === 'sm' ? 'p-0.5' : 'p-1'}`}>
            {options.map(o => {
                const on = o.id === value;
                return (
                    <button
                        key={o.id}
                        type="button"
                        role={role === 'tablist' ? 'tab' : undefined}
                        id={role === 'tablist' ? `hub-tab-${o.id}` : undefined}
                        aria-selected={role === 'tablist' ? on : undefined}
                        aria-pressed={role === 'group' ? on : undefined}
                        aria-controls={role === 'tablist' ? `hub-panel-${o.id}` : undefined}
                        tabIndex={role === 'tablist' ? (on ? 0 : -1) : undefined}
                        onKeyDown={role === 'tablist' ? event => {
                            const index = options.findIndex(item => item.id === value);
                            const next = event.key === 'ArrowRight' ? (index + 1) % options.length
                                : event.key === 'ArrowLeft' ? (index + options.length - 1) % options.length
                                : event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : -1;
                            if (next < 0) return;
                            event.preventDefault();
                            onChange(options[next].id);
                            document.getElementById(`hub-tab-${options[next].id}`)?.focus();
                        } : undefined}
                        onClick={() => onChange(o.id)}
                        className={`relative inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-[9px] px-3 text-[13px] font-semibold transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary ${size === 'sm' ? 'h-8' : 'h-9 sm:px-3.5 sm:text-sm'} ${on ? 'text-primary-dark dark:text-primary' : 'text-text-secondary hover:text-text-primary'}`}
                    >
                        {on && <motion.span layoutId={layoutId} transition={{ duration: 0.38, ease: EASE_PATIENT }} className="absolute inset-0 rounded-[9px] bg-surface shadow-[0_1px_3px_rgba(16,24,40,.1)]" aria-hidden />}
                        <span className="relative">{o.label}</span>
                    </button>
                );
            })}
        </div>
    );
}

/** The Hub's tabs (owner 2026-11-25). */
const TABS = [{ id: 'overview', label: 'Overview' }, { id: 'pipeline', label: 'Pipeline' }, { id: 'candidates', label: 'Candidates' }, { id: 'interviews', label: 'Interviews' }, { id: 'insights', label: 'Insights' }] as const;
export type HubTab = (typeof TABS)[number]['id'];
export function HubTabs({ tab, setTab }: { tab: HubTab; setTab: (tab: HubTab) => void }) {
    return <div className="order-last w-full max-w-full lg:order-none lg:w-auto"><Segments role="tablist" label="Dashboard views" layoutId="hub-tabs-pill" value={tab} options={TABS} onChange={setTab} /></div>;
}
function ago(iso: string | null): string {
    if (!iso) return '';
    const h = Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000);
    if (h < 1) return 'just now';
    if (h < 24) return plural(h, 'hour ago', 'hours ago');
    const d = Math.floor(h / 24);
    return d === 1 ? 'yesterday' : `${d} days ago`;
}
const EMPTY_WORK:RecruitmentDashboard['today']={interviews:[],scorecardsPending:[],waiting:[],offersAwaiting:[]};
/** The icon on each of the four total cards, in the order of `kpis`. */
const KPI_ICONS = [FolderKanban, Users, CalendarDays, BadgeIndianRupee] as const;

interface DeckCard { key: string; tag: string; tone: Tone; title: string; text: string; cta: string; view: RecruitmentView }

export default function RecruitmentHub({ orgId, onOpen, tab, setTab }: {
    orgId: string;
    tab: HubTab;
    setTab: (tab: HubTab) => void;
    onOpen: (view: RecruitmentView) => void;
}) {
    const [scope,setScope]=useState<'mine'|'team'>('mine');
    const [data, setData] = useState<RecruitmentDashboard | null>(null);
    const [reqs, setReqs] = useState<RequisitionListResponse | null>(null);
    const [error, setError] = useState('');
    const [noAccess, setNoAccess] = useState(false);
    const [nonce, setNonce] = useState(0);
    // True while the dashboard is loading, so the timer and tab-focus refreshes don't start a second, overlapping load.
    const loadingDashboard = useRef(false);
    const [asOf, setAsOf] = useState(Date.now);
    const [deckAt, setDeckAt] = useState(0);
    const [request, setRequest] = useState<{ id: string; decision: 'hold' | 'approve' | null } | null>(null);
    const [people, setPeople] = useState<CandidateRecord[]>([]);
    const [picked, setPicked] = useState<CandidateRecord | null>(null);
    const [activeMember, setActiveMember] = useState<string | null>(null);
    const [profileTab, setProfileTab] = useState<{ tab: 'interviews'; nonce: number } | null>(null);
    const [profileOpen, setProfileOpen] = useState(false);
    const [editing, setEditing] = useState(false);
    const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
    const ui = useMemo(() => ({
        notify: (text: string, type?: 'success' | 'error' | 'info') => setNotice({ text, error: type === 'error' }),
        reportError: (failure: { error: string }) => setNotice({ text: failure.error, error: true }),
    }), []);
    const person = picked;
    const openProfile = (record: CandidateRecord, tab?: 'interviews') => {
        setPicked(record);
        setActiveMember(null);
        setProfileTab(previous => tab ? { tab, nonce: (previous?.nonce ?? 0) + 1 } : null);
        setProfileOpen(true);
    };
    const openInterview = async (applicationId: string) => {
        const result = await api<{ record: CandidateRecord }>(`/api/candidates/${encodeURIComponent(applicationId)}${qs({ orgId })}`);
        if (result.ok) openProfile(result.data.record, 'interviews');
        else setNotice({ text: result.error, error: true });
    };

    useEffect(() => {
        const ctrl = new AbortController();
        const options = { signal: ctrl.signal, timeoutMs: 15_000 };
        loadingDashboard.current = true;
        void api<RecruitmentDashboard>(`/api/candidates/dashboard${qs({ orgId, hub: 1 })}`, options).then(dash => {
            if (ctrl.signal.aborted) return;
            loadingDashboard.current = false;
            if (!dash.ok) {
                if (dash.aborted) return;
                if (dash.noAccess) { setNoAccess(true); return; }
                setError(dash.error);
                return;
            }
            setError('');
            setNoAccess(false);
            setData(dash.data);
            setAsOf(Date.now());
        });
        void api<RequisitionListResponse>(`/api/recruitment/requisitions${qs({ orgId })}`, options).then(list => {
            if (!ctrl.signal.aborted) setReqs(list.ok ? list.data : null);
        });
        void api<CandidateListResponse>(`/api/candidates${qs({ orgId, pageSize: 4 })}`, options).then(candidates => {
            if (!ctrl.signal.aborted) setPeople(candidates.ok ? candidates.data.records : []);
        });
        return () => ctrl.abort();
    }, [orgId, nonce]);

    useEffect(() => onInterviewUpdate(orgId, ({ id, status }) => {
        if(status)setData(current=>{
            if(!current)return current;
            const apply=(work:RecruitmentDashboard['today'])=>({...work,
                interviews:status==='cancelled'?work.interviews.filter(iv=>iv.id!==id):work.interviews.map(iv=>iv.id===id?{...iv,status}:iv),
                scorecardsDismissed:status==='cancelled'||status==='no_show'?work.scorecardsDismissed?.filter(card=>card.interviewId!==id):work.scorecardsDismissed,
                scorecardsPending:status==='cancelled'||status==='no_show'?work.scorecardsPending.filter(card=>card.interviewId!==id):work.scorecardsPending});
            return {...current,today:apply(current.today),...(current.myWork?{myWork:apply(current.myWork)}:{})};
        });
        setNonce(n => n + 1);
    }), [orgId]);

    useEffect(()=>{
        const refresh=()=>{if(document.visibilityState==='visible'&&!loadingDashboard.current)setNonce(n=>n+1);};
        const timer=setInterval(refresh,60_000);
        window.addEventListener('focus',refresh);window.addEventListener('pageshow',refresh);document.addEventListener('visibilitychange',refresh);
        return()=>{clearInterval(timer);window.removeEventListener('focus',refresh);window.removeEventListener('pageshow',refresh);document.removeEventListener('visibilitychange',refresh);};
    },[]);
    const onDismiss = (id: string, dismissed: boolean) => setData(current => {
        if (!current) return current;
        const apply = (work: RecruitmentDashboard['today']) => {
            const cards = [...work.scorecardsPending, ...(work.scorecardsDismissed ?? [])];
            const hidden = new Set(work.scorecardsDismissed?.map(card => card.id));
            if (dismissed) hidden.add(id); else hidden.delete(id);
            return { ...work, scorecardsPending: cards.filter(card => !hidden.has(card.id)), scorecardsDismissed: cards.filter(card => hidden.has(card.id)) };
        };
        return { ...current, today: apply(current.today), myWork: current.myWork && apply(current.myWork) };
    });
    const work=data?(scope==='mine'?data.myWork??EMPTY_WORK:data.today):EMPTY_WORK;

    const waitingOnMe = useMemo(
        () => (reqs?.requisitions ?? []).filter(r => r.status === 'submitted' && r.canDecide === true),
        [reqs],
    );

    const deck = useMemo<DeckCard[]>(() => {
        if (!data) return [];
        const cards: DeckCard[] = [];
        const t = work;
        const scopedRoles=scope==='mine'?data.roles.filter(r=>data.myRoleIds?.includes(r.id)):data.roles;
        const late = scopedRoles.filter(r => r.ageing);
        if (late[0]) cards.push({ key: `role-${late[0].id}`, tag: 'Role past target', tone: 'c', title: late[0].title, text: `Open ${late[0].daysOpen} days against a target of ${late[0].targetDays}. ${plural(late[0].inPipeline, 'person', 'people')} in the pipeline.`, cta: late[0].nextAction.startsWith('Assign') ? 'Open positions' : 'Open the pipeline', view: late[0].nextAction.startsWith('Assign') ? 'positions' : 'pipeline' });
        if (t.scorecardsPending.length) cards.push({ key: 'cards', tag: 'Scorecards overdue', tone: 'a', title: plural(t.scorecardsPending.length, 'scorecard is still empty', 'scorecards are still empty'), text: t.scorecardsPending.slice(0, 3).map(s => `${s.panelName ?? 'An interviewer'} for ${s.candidateName}`).join(', ') + (t.scorecardsPending.length > 3 ? ', and more.' : '.'), cta: 'Review scorecards', view: 'pipeline' });
        if (t.waiting.length) cards.push({ key: 'waiting', tag: 'Waiting over 2 days', tone: 'b', title: plural(t.waiting.length, 'person is waiting', 'people are waiting'), text: t.waiting.slice(0, 3).map(w => `${w.candidateName} (${w.days} days, ${w.stageName})`).join(', ') + (t.waiting.length > 3 ? ', and more.' : '.'), cta: 'Move them on', view: 'pipeline' });
        if (t.offersAwaiting.length) cards.push({ key: 'offers', tag: 'Offers out', tone: 'p', title: plural(t.offersAwaiting.length, 'offer is waiting', 'offers are waiting'), text: t.offersAwaiting.slice(0, 3).map(o => `${o.candidateName}: ${OFFER_STATUS_LABELS[o.status]}, ${o.days} days`).join('; ') + '.', cta: 'Open offers', view: 'offers' });
        const unassigned = scope==='team'?data.roles.filter(r => !r.recruiterName):[];
        if (unassigned.length) cards.push({ key: 'unassigned', tag: 'No recruiter', tone: 'v', title: plural(unassigned.length, 'role has no recruiter', 'roles have no recruiter'), text: unassigned.slice(0, 3).map(r => r.title).join(', ') + (unassigned.length > 3 ? ', and more.' : '.'), cta: 'Open positions', view: 'positions' });
        return cards.slice(0, 5);
    }, [data,work,scope]);

    if (noAccess) {
        return (
            <div className={`${GLASS} mx-auto mt-8 flex max-w-lg flex-col items-center gap-2 p-8 text-center`}>
                <Lock className={`h-6 w-6 ${INK3}`} aria-hidden />
                <p className="m-0 font-bold">{NO_ACCESS_MESSAGE}</p>
                <p className={`m-0 text-sm ${INK2}`}>Ask an administrator if you need it.</p>
            </div>
        );
    }
    if (error) {
        return (
            <div className={`${GLASS} flex flex-wrap items-center gap-3 p-5`} role="alert">
                <p className="m-0 grow text-sm font-semibold">{error}</p>
                <button type="button" onClick={() => setNonce(n => n + 1)} className={BTN}><RefreshCw className="h-4 w-4" aria-hidden />Try again</button>
            </div>
        );
    }
    if (!data) return (
        <div className="flex flex-col gap-4" aria-busy aria-label="Loading the dashboard">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map(i => <div key={i} className={`${GLASS} flex flex-col gap-3 p-4`}><div className="recruitment-shimmer h-8 w-8 rounded-[10px]" /><div className="recruitment-shimmer h-8 w-16" /><div className="recruitment-shimmer h-3 w-2/3" /></div>)}</div>
            <div className="grid gap-3 lg:grid-cols-3">{[0, 1, 2].map(i => <div key={i} className={`${GLASS} flex flex-col gap-3 p-5`}><div className="recruitment-shimmer h-4 w-1/2" /><div className="recruitment-shimmer h-3 w-full" /><div className="recruitment-shimmer h-3 w-4/5" /><div className="recruitment-shimmer h-10 w-full" /></div>)}</div>
            <p className={`flex items-center gap-2 text-sm ${INK3}`}><Spinner className="h-3.5 w-3.5" />Loading the dashboard</p>
        </div>
    );

    const t = work;
    const late = data.roles.filter(r => r.ageing);
    const worst = late[0];
    const interviewCount = data.interviewWeek.reduce((n, day) => n + day.count, 0);
    const m = data.metrics;

    const remaining=t.interviews.filter(iv=>iv.status==='scheduled'&&Date.parse(iv.at)>=asOf).length;
    const completed=t.interviews.filter(iv=>iv.status==='done').length;
    const emails=t.emails??[];
    const hasEmails=emails.length>0;

    const kpis: Array<{ value: number; label: string; note: string; view: RecruitmentView }> = [
        { value: data.roles.length, label: 'Open roles', note: late.length ? `Team · ${late.length} past target` : 'Team · All on target', view: 'positions' },
        { value: data.activeCandidates, label: 'Active candidates', note: 'Team · Across open roles', view: 'candidates' },
        { value: interviewCount, label: 'Interviews this week', note: `Team · ${data.today.interviews.filter(iv=>iv.status==='scheduled'&&Date.parse(iv.at)>=asOf).length} remaining today`, view: 'pipeline' },
        { value: data.today.offersAwaiting.length, label: 'Offers out', note: 'Team · Waiting for an answer or approval', view: 'offers' },
    ];
    const charts = [
        { values: data.activity?.openings, label: 'Current open roles created per day over the last seven days' },
        { values: data.activity?.candidateMoves, label: 'Current active applications by day of last stage change', color: '#f87214' },
        { values: data.interviewWeek.map(day => day.count), label: 'Interviews per day this week', color: '#8055e8' },
        { values: data.activity?.offers, label: 'Current outstanding offers created per day over the last seven days', color: '#f5b81e' },
    ];
    const dateInIndia = (ms: number) => new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const today = dateInIndia(asOf);
    const inSevenDays = dateInIndia(asOf + 7 * 86_400_000);
    const joining = (data.offersInPlay ?? []).flatMap(o => o.status === 'accepted' && o.joiningDate && o.joiningDate >= today && o.joiningDate <= inSevenDays ? [o.joiningDate] : []).sort();
    const strip: Array<{ value: string; label: string; note: string; tone: Tone }> = [
        { value: m?.timeToHire?.days == null ? '—' : String(m.timeToHire.days), label: 'Days to hire', note: m ? `Average, last ${m.periodDays} days` : 'Not enough data yet', tone: 'v' },
        { value: String(data.today.waiting.length), label: 'Waiting over 2 days', note: 'In the early rounds', tone: 'b' },
        { value: String(joining.length), label: 'Joining soon', note: joining[0] ? `Next on ${formatDate(joining[0])}` : 'Next seven days', tone: 'p' },
        { value: String(late.length), label: 'Roles past target', note: worst?.title ?? 'All roles on track', tone: 'c' },
    ];

    const card = deck[deckAt];
    const moving = data.spotlight?.find(p => p.member.id === activeMember);
    const pipeline = moving ? {
        position: moving.position, member: { ...moving.member, record: moving.record }, index: 1, total: 1, scopeLabel: moving.column,
        onPrev: null, onNext: null, onMoved: () => setNonce(n => n + 1),
        onRemoved: () => { setProfileOpen(false); setNonce(n => n + 1); },
    } : null;

    return (
        <UiProvider value={ui}>
        <div className="flex flex-col gap-4">
            {(tab==='overview'||tab==='interviews')&&<div className="flex flex-wrap items-center justify-between gap-3"><Segments label="Work scope" layoutId="hub-scope-pill" size="sm" value={scope} options={[{ id: 'mine', label: 'My work' }, { id: 'team', label: 'Team activity' }] as const} onChange={next=>{setScope(next);setDeckAt(0);}} /><span className={`text-xs ${INK3}`}>Updated {time(new Date(asOf).toISOString())} · refreshes automatically</span></div>}
            {notice && <p role={notice.error ? 'alert' : 'status'} className={`${GLASS} px-4 py-3 text-sm ${notice.error ? 'text-error' : ''}`}>{notice.text}<button type="button" className="ml-3 underline" onClick={() => setNotice(null)}>Dismiss</button></p>}


            {waitingOnMe.length > 0 && (
                <section aria-label="Hiring request waiting for you" aria-live="polite" className={`${GLASS} flex flex-wrap items-center gap-3 py-3 pl-4 pr-3.5`}>
                    <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary-dark dark:text-primary">
                        <span aria-hidden className="absolute -inset-1 rounded-[14px] border-2 border-primary/50 motion-safe:animate-pulse" />
                        <ClipboardList className="h-[18px] w-[18px]" aria-hidden />
                    </span>
                    <div className="min-w-0 flex-[1_1_320px]">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[15px] font-bold">Hiring request: {waitingOnMe[0].roleTitle}{waitingOnMe[0].positions > 1 ? `, ${waitingOnMe[0].positions} seats` : ''}</span>
                            <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE.a}`}>{waitingOnMe.length > 1 ? `1 of ${waitingOnMe.length} waiting for you` : 'Waiting for you'}</span>
                        </div>
                        <div className={`text-[13px] ${INK2}`}>{[waitingOnMe[0].department, waitingOnMe[0].raisedByName ? `raised by ${waitingOnMe[0].raisedByName}` : null, ago(waitingOnMe[0].submittedAt), waitingOnMe[0].justification].filter(Boolean).join(' · ')}</div>
                    </div>
                    <button type="button" onClick={() => setRequest({ id: waitingOnMe[0].id, decision: null })} className={BTN}>View request</button>
                    <button type="button" onClick={() => setRequest({ id: waitingOnMe[0].id, decision: 'hold' })} className={BTN}>Hold</button>
                    <button type="button" onClick={() => setRequest({ id: waitingOnMe[0].id, decision: 'approve' })} className={BTN_PRI}><Check className="size-4" aria-hidden />Approve</button>
                </section>
            )}

            {tab === 'pipeline' && <div role="tabpanel" id="hub-panel-pipeline" aria-labelledby="hub-tab-pipeline"><HubPipeline data={data} onOpen={onOpen} /></div>}
            {tab === 'candidates' && <div role="tabpanel" id="hub-panel-candidates" aria-labelledby="hub-tab-candidates"><HubCandidates data={data} onOpen={onOpen} onProfile={openProfile} onMove={p => { openProfile(p.record); setActiveMember(p.member.id); }} /></div>}
            {tab === 'interviews' && <div role="tabpanel" id="hub-panel-interviews" aria-labelledby="hub-tab-interviews"><HubInterviews onDismiss={onDismiss} key={scope} orgId={orgId} data={{...data,today:t,interviewWeek:scope==='mine'?data.myInterviewWeek??[]:data.interviewWeek}} scope={scope} onOpen={onOpen} onInterview={openInterview} /></div>}
            {tab === 'insights' && <div role="tabpanel" id="hub-panel-insights" aria-labelledby="hub-tab-insights"><HubInsights data={data} /></div>}

            {tab === 'overview' && <div role="tabpanel" id="hub-panel-overview" aria-labelledby="hub-tab-overview" className="flex flex-col gap-4">
            <ApplicationFollowups key={orgId} orgId={orgId} />
            <div className={hasEmails?'halo-top':undefined}>
                {hasEmails && (
                    <section aria-label="Important recruitment emails" className={`${GLASS} flex h-96 min-w-0 flex-col gap-2 p-5`}>
                        <h2 className={H2}>Emails needing attention · {emails.length}</h2>
                        <div role="group" aria-label="Email alerts" tabIndex={0} className="min-h-0 flex-1 space-y-2 overflow-y-auto">
                            {emails.map(m => (
                                <a key={m.id} href={`?view=email&mailId=${encodeURIComponent(m.id)}`} className="block rounded-xl bg-surface-elevated p-3 text-sm transition-colors hover:bg-muted">
                                    <strong>{m.priority} · {m.subject}</strong>
                                    <span className="mt-1 block text-text-secondary">{m.summary}</span>
                                    <span className="mt-1 block text-xs font-semibold text-primary-dark dark:text-primary">{scope === 'team' ? `Owner: ${m.ownerName ?? 'Unassigned'} · ` : ''}{m.profiles ? `${m.profiles} profile(s) to review · ` : ''}Open email →</span>
                                </a>
                            ))}
                        </div>
                    </section>
                )}

                {/* The totals as stat cards: a tinted icon, the number, and the week as a dot matrix. */}
                <div role="group" aria-label="Team totals" className={`grid min-w-0 grid-cols-2 gap-3 ${hasEmails?'':'lg:grid-cols-4'}`}>
                    {kpis.map((k, i) => { const Icon = KPI_ICONS[i]; return <button key={k.label} type="button" onClick={() => {
                        if (k.label === 'Interviews this week') setTab('interviews');
                        else if (k.view === 'candidates') setTab('candidates');
                        else onOpen(k.view);
                    }} className={`${GLASS} hub-tile group flex flex-col gap-2.5 p-4 text-left hover:-translate-y-0.5`}>
                        <span className="flex items-center gap-2.5"><span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px]" style={{ background: `${charts[i].color ?? '#20b7d6'}1f`, color: charts[i].color ?? '#0e6278' }}><Icon className="h-4 w-4" aria-hidden /></span><span className={`text-[13px] ${INK2}`}>{k.label}</span></span>
                        <span className="flex flex-wrap items-end justify-between gap-2"><strong className="font-display text-[30px] font-bold leading-none tracking-[-0.02em] tabular-nums">{k.value}</strong><HubBars {...charts[i]} /></span>
                        <span className={`flex items-center justify-between gap-1 text-xs ${INK2}`}>{k.note}<ArrowRight className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" aria-hidden /></span>
                    </button>; })}
                </div>
            </div>

            <div role="group" aria-label="More numbers" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><p className={`${EYEBROW} m-0 sm:col-span-2 lg:col-span-4`}>Team performance</p>
                {strip.map(k => (
                    <div key={k.label} className={`${GLASS} flex items-center gap-3 py-2.5 pl-2.5 pr-4`}>
                        <span className={`flex h-11 min-w-14 items-center justify-center rounded-xl px-3 font-display text-lg font-bold tabular-nums ${TONE[k.tone]}`}>{k.value}</span>
                        <span className="min-w-0 leading-tight"><span className="block text-sm font-semibold">{k.label}</span><span className={`block truncate text-xs ${INK3}`}>{k.note}</span></span>
                    </div>
                ))}
            </div>

            <div className="grid gap-3 lg:grid-cols-[1.15fr_1fr_1fr]">
                <section aria-label="Things that need you" className={`${GLASS} flex min-w-0 flex-[1.25_1_380px] flex-col gap-3.5 p-5`}>
                    <div className="flex flex-wrap items-baseline gap-2.5">
                        <h2 className={`${H2} grow`}>{scope==='mine'?'Things that need you':'Team follow-ups'}</h2>
                        <span className={`text-[13px] ${INK3}`}>{deck.length ? `${Math.min(deckAt, deck.length)} of ${deck.length} looked at` : 'Nothing waiting'}</span>
                    </div>
                    {deck.length > 0 && (
                        <div aria-hidden className="flex gap-1.5">
                            {deck.map((c, i) => <span key={c.key} className={`h-1.5 flex-1 rounded-[3px] transition-colors duration-300 ${i < deckAt ? 'bg-primary' : i === deckAt ? 'bg-primary/40' : 'bg-border-subtle'}`} />)}
                        </div>
                    )}
                    {card ? (
                        <div key={card.key} className="recruitment-rise flex grow flex-col gap-3">
                            <div className="flex items-center gap-2"><span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE[card.tone]}`}>{card.tag}</span><span className="grow" /><span className={`text-[13px] ${INK3}`}>{deckAt + 1} of {deck.length}</span></div>
                            <div className="font-display text-[22px] font-bold leading-[1.2] tracking-[-0.02em]">{card.title}</div>
                            <div className={`text-sm leading-relaxed ${INK2}`}>{card.text}</div>
                            <div className="grow" />
                            <div className="flex flex-wrap gap-2.5">
                                <button type="button" onClick={() => {if(card.key==='cards'){document.getElementById('dashboard-scorecards')?.focus();document.getElementById('dashboard-scorecards')?.scrollIntoView({block:'center',behavior:'smooth'});}else onOpen(card.view);}} className={BTN_PRI}>{card.cta}</button>
                                <button type="button" onClick={() => setDeckAt(i => i + 1)} className={BTN}>Next</button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex grow flex-col items-start justify-center gap-2.5 py-3">
                            <span className="flex h-12 w-12 items-center justify-center rounded-[14px] bg-green-50 text-green-700 dark:bg-green-400/15 dark:text-green-200"><Check className="h-6 w-6" aria-hidden /></span>
                            <div className="font-display text-[20px] font-bold">All caught up</div>
                            <div className={`text-sm ${INK2}`}>{deck.length ? 'You have looked at everything that needs you.' : 'Nothing is overdue right now.'}</div>
                            {deck.length > 0 && <button type="button" onClick={() => setDeckAt(0)} className={BTN}>Go through them again</button>}
                        </div>
                    )}
                </section>

                <section aria-label="Today's line-up" className={`${GLASS} flex min-w-0 flex-[1_1_300px] flex-col gap-1 p-4`}>
                    <div className="mx-1.5 mb-1.5 flex items-baseline gap-2"><h2 className={`${H2} grow`}>Today&apos;s line-up</h2><span className={`text-[13px] ${INK3}`}>{remaining} remaining · {completed} completed</span></div>
                    {t.interviews.length === 0 && <p className={`mx-1.5 text-sm ${INK3}`}>No interviews today.</p>}
                    {t.interviews.slice(0, 6).map((i, k) => (
                        <div key={i.id} className="flex items-center gap-3 rounded-xl p-2 transition-colors hover:bg-surface-elevated">
                            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[13px] font-bold ${TONE[ROTATE[k % ROTATE.length]]}`}>{initials(i.candidateName)}</span>
                            <div className="min-w-0 flex-1"><div className="text-sm font-semibold">{i.candidateName}</div><div className={`truncate text-xs ${INK3}`}>{[scope==='team'?`Interviewer: ${i.panel?.join(', ')||'Not assigned'}`:null,i.round ?? 'Interview', i.positionTitle, i.status==='scheduled'&&Date.parse(i.at)<asOf?'Awaiting attendance update':INTERVIEW_STATUS_LABELS[i.status]].filter(Boolean).join(' · ')}</div></div>
                            <span className="text-sm font-semibold tabular-nums">{time(i.at)}</span>
                        </div>
                    ))}
                    <div className="grow" />
                    <button type="button" onClick={() => setTab('interviews')} className={`${BTN} mt-2`}>See the whole week<ArrowRight className="h-[15px] w-[15px]" aria-hidden /></button>
                </section>

                <section id="dashboard-scorecards" tabIndex={-1} aria-label="Just in" className={`${GLASS} flex min-w-0 flex-[1_1_300px] flex-col gap-1 p-4`}>
                    <div className="mx-1.5 mb-1.5 flex items-baseline gap-2"><h2 className={`${H2} grow`}>Just in</h2><span className={`text-[13px] ${INK3}`}>{plural(t.offersAwaiting.length, 'offer', 'offers')}</span></div>
                    {!t.offersAwaiting.length && !t.scorecardsPending.length && !t.scorecardsDismissed?.length && <p className={`mx-1.5 text-sm ${INK3}`}>No offers or scorecards to follow up.</p>}
                    {t.scorecardsPending.length > 0 && <h3 className={`mx-1.5 my-2 ${EYEBROW}`}>{plural(t.scorecardsPending.length, 'scorecard pending', 'scorecards pending')}</h3>}
                    {(t.scorecardsPending.length > 0 || !!t.scorecardsDismissed?.length || t.offersAwaiting.length > 0) && (
                        <div role="region" aria-label="Pending scorecards and offers" tabIndex={0}
                            className="grid max-h-[min(22rem,55dvh)] content-start gap-1 overflow-y-auto rounded-xl focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary">
                            {(t.scorecardsPending.length > 0 || !!t.scorecardsDismissed?.length) && <DashboardScorecards orgId={orgId} work={t} onDismiss={onDismiss} />}
                            {t.offersAwaiting.slice(0, 6).map(o => (
                                <button key={o.id} type="button" onClick={() => onOpen('offers')} className="flex items-start gap-3 rounded-xl p-2 text-left transition-colors hover:bg-surface-elevated">
                                    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[13px] font-bold ${o.status === 'pending' ? TONE.a : TONE.p}`}>{initials(o.candidateName)}</span>
                                    <span className="block min-w-0 flex-1"><span className="block text-sm font-semibold">{o.candidateName}</span><span className={`block truncate text-xs ${INK3}`}>{[o.positionTitle, OFFER_STATUS_LABELS[o.status]].filter(Boolean).join(' · ')}</span></span>
                                    <span className={`shrink-0 text-xs ${INK3}`}>{plural(o.days, 'day', 'days')}</span>
                                </button>
                            ))}
                        </div>
                    )}
                </section>
            </div>

            {scope==='team'&&people.length > 0 && <section aria-label="Candidates in your talent pool">
                <div className="mb-3 flex items-center justify-between gap-3"><h2 className={H2}>Recently updated candidates</h2><button type="button" className="text-sm font-semibold text-primary-dark underline-offset-2 hover:underline dark:text-primary" onClick={() => onOpen('candidates')}>All candidates</button></div>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{people.slice(0, 4).map(candidate => <button type="button" key={candidate.id} aria-pressed={candidate.id === person?.id} onClick={() => openProfile(candidate)} className={`${GLASS} hub-tile px-4 py-4 text-left hover:-translate-y-0.5 ${candidate.id === person?.id ? 'shadow-[0_0_0_2px_var(--primary)]' : ''}`}>
                    <span className="flex items-center gap-3"><span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full font-bold ${TONE.b}`}>{initials(candidate.fullName)}</span><span className="min-w-0"><span className="block truncate text-sm font-semibold">{candidate.fullName}</span><span className={`block truncate text-[13px] ${INK2}`}>{candidate.currentDesignation || candidate.role || 'Candidate'}</span></span></span>
                    <span className="mt-4 flex flex-wrap items-center gap-2"><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${TONE.v}`}>{STATUS_LABELS[candidate.status]}</span><span className={`text-xs ${INK3}`}>{formatNotice(candidate.noticePeriodDays)}</span></span>
                </button>)}</div>
            </section>}

            </div>}
        </div>
        {request && <RequisitionDrawer orgId={orgId} id={request.id} initialDecision={request.decision} onClose={() => setRequest(null)} onChanged={() => setNonce(n => n + 1)} />}
        {person && <CandidateDetails key={person.id} record={person} showTab={profileTab} pipeline={pipeline} open={profileOpen} onClose={() => setProfileOpen(false)} onEdit={() => { setProfileOpen(false); setEditing(true); }} orgId={orgId} onChanged={() => setNonce(n => n + 1)} />}
        {person && <RecordForm orgId={orgId} record={person} open={editing} onClose={() => { setEditing(false); setProfileOpen(true); }} onSaved={saved => { setPicked(saved); setPeople(items => items.map(item => item.id === saved.id ? saved : item)); setEditing(false); setProfileOpen(true); setNonce(n => n + 1); }} />}
        </UiProvider>
    );
}
