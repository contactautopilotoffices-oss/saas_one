'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ExitRehireStatus } from './ExitRehireStatus';
import { Ban, Check, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Download, ExternalLink, FileText, Handshake, History, LayoutGrid, Mail, MapPin, MoreHorizontal, PencilLine, Phone, PhoneCall, RefreshCw, ScanText, Send, Unlink, Upload } from 'lucide-react';
import { markKeywords } from '@/backend/lib/candidates/snippet';
import {
    BLACKLIST_REASON_LABELS, BLACKLIST_REASONS, MATCH_REASON_LABELS, RECORD_STATUSES, STATUS_LABELS, TEXT_STATUS_LABELS,
    type BlacklistReason, type CandidateRecord, type Position, type PositionMember, type RecordStatus, type ResumeFile, type ResumeFilesResponse,
} from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { positionDesignation } from '@/backend/lib/candidates/position-designation';
import { Calculator } from 'lucide-react';
import { PersonalCalculator } from './PersonalCalculator';
import CallsTab from './CallsTab';
import AssignmentsTab from './AssignmentsTab';
import { ClearActivityButton, MessageLog, RemoveDataButton } from './PrivacyControls';
import AssessmentSender from './AssessmentSender';
import { formatDate, formatMonths, STATUS_DOT } from './format';
import { InterviewsList } from './InterviewScheduler';
import { StageChip, useStages } from './stage-ui';
import { useWorkflowBoard } from './PipelineWorkflows';
import { workflowInterviewRounds, workflowStages } from '@/backend/lib/candidates/pipeline-workflow';
import { findStage, unlistedStage, type StageDef } from '@/backend/lib/candidates/stage-list';
import { MoveToCallsDialog, PipelineStrip, PositionFitCard, type PipelineContext } from './PipelineContext';
import { ActivityTimeline, BlacklistedTag, CandidateRemarks, BTN_DANGER_FILLED, REMARK_MAX, statusNeedsRemark } from './Remarks';
import { JobApplicationTag, RoundAvatar } from './ResultCard';
import { DetailTile, DrawerHead } from './drawer-kit';
import SourceProfile from './SourceProfile';
import { OutreachDialog } from './OutreachPanel';
import BulkOutreachDialog from './BulkOutreachDialog';
import { CandidateApplications, CandidateOverviewDetails, CandidateScorecards } from './CandidateOverview';
import CandidateApproval from './CandidateApproval';
import ResumeDocument, { hasProfile } from './ResumeDocument';
import { RESUME_ACCEPT, updateCandidateResume } from './resume-upload';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, CARD, CopyButton, Drawer, EmptyState, INPUT, LABEL, OVERLAY, Spinner, Tag, useUi, WELL } from './ui';

type Files = { candidateId: string; files: ResumeFile[]; referralName?: string | null; error: string };
type Membership = { member: Omit<PositionMember, 'record'>; position: Pick<Position, 'id' | 'title' | 'location' | 'status'> };
type Tab = 'overview' | 'resume' | 'activity' | 'interviews' | 'approval' | 'calls' | 'work';
export type CandidateTab = Tab;
/** The inline form open under the header, if any. */
type Panel = null | 'status' | 'positions' | 'blacklist' | 'assessment';
/** The mockup's small header buttons (36 px, 13 px text). */
const BTN_SM = 'h-9 rounded-[10px] px-3.5 text-[13px]';
/** Reference layout (owner 2026-11-25): small square outline buttons in the header, and the "‹ ›" walkers. */
const BTN_OUTLINE = 'inline-flex h-9 shrink-0 items-center justify-center gap-x-1.5 rounded-[10px] border border-border bg-surface px-3 text-[13px] font-semibold text-text-primary transition-[background-color,transform] duration-200 hover:-translate-y-px hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0';
const NAV_BTN = 'inline-flex h-8 w-8 items-center justify-center rounded-[10px] border border-border bg-surface text-text-secondary transition-colors hover:bg-surface-elevated hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-40';
/** The section tabs (owner 2026-11-30 revamp): an underline under the open one, a small count pill beside the label. */
const TAB = 'inline-flex h-10 shrink-0 items-center gap-x-1.5 whitespace-nowrap border-b-2 px-3 text-[13px] transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-1';
const TAB_ON = 'border-primary font-semibold text-primary-dark dark:text-primary';
const TAB_OFF = 'border-transparent font-medium text-text-secondary hover:text-text-primary';
const TAB_COUNT = 'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary/10 px-1.5 text-[11px] font-bold tabular-nums text-primary-dark dark:text-primary';
/** The status pill's tint: green while the person is in play, red when rejected, amber on hold, grey otherwise. */
const statusPill = (s: RecordStatus) => (
    s === 'rejected' ? 'bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-200'
        : s === 'on_hold' ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200'
        : s === 'not_responding' || s === 'others' ? 'bg-muted text-text-primary'
        : 'bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-200'
);
/** The contact pills on the right panel: light green with teal text. */
const CONTACT_PILL = 'inline-flex max-w-full items-center rounded-full bg-primary/10 pl-2.5 text-[13px] font-medium text-primary-dark dark:text-primary-light';

/** Email and phone with the middle hidden, as the panel's meta line shows them. */

/**
 * One candidate's panel (owner 2026-11-15, to the mockup): the person at the top with the actions that matter
 * (status, add to position, add remark, attach a resume, blacklist), then the profile tabs.
 * A status change opens "Change status" inline: "Others" needs a remark. Nothing here changes by accident: every
 * action is a click on a named button, and every one of them is in the history.
 */
export default function CandidateDetails({ record, open, onClose, onEdit, orgId, onChanged, keywords = [], pipeline: boardPipeline, showTab = null, preferredPositionId }: {
    record: CandidateRecord; open: boolean; onClose: () => void; onEdit: () => void;
    orgId: string;
    /**
     * Opened from the Pipeline tab (owner 2026-11-17): the position and the person's place in it. Adds the strip with
     * the stage and the quick actions, the fit for the position, and that position's history first.
     */
    pipeline?: PipelineContext | null;
    /** Something changed (status, resume, blacklist, position): the lists behind the panel refetch. */
    onChanged?: () => void;
    preferredPositionId?: string;
    /** The search's keywords, marked in the resume's text. */
    keywords?: string[];
    /** Owner 2026-11-25: open on this tab (a new nonce asks again, e.g. "Send assessment" from a pipeline card). */
    showTab?: { tab: Tab; nonce: number } | null;
}) {
    const { notify, reportError } = useUi();

    // The lists hand over a record without the resume fields or the blacklist entry: fetch the full record once per opening.
    const [full, setFull] = useState<{ id: string; record: CandidateRecord } | null>(null);
    const [removalAccess, setRemovalAccess] = useState<{ orgId: string; recordId: string } | null>(null);
    const [refreshNonce, setRefreshNonce] = useState(0);
    const [refreshed, setRefreshed] = useState(0);
    useEffect(() => {
        if (!open) return;
        const ctrl = new AbortController();
        void api<{ record: CandidateRecord; canRemoveData?: boolean }>(`/api/candidates/${encodeURIComponent(record.id)}${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            setRefreshed(refreshNonce);
            if (res.ok) {
                setFull({ id: record.id, record: res.data.record });
                setRemovalAccess(res.data.canRemoveData ? { orgId, recordId: record.id } : null);
            }
            else if (res.noAccess) reportError(res);
            else if (refreshNonce) notify(res.error, 'error');
        });
        return () => ctrl.abort();
    }, [open, record.id, orgId, refreshNonce, notify, reportError]);
    const r: CandidateRecord = full?.id === record.id
        ? { ...record, ...full.record, keywordHits: record.keywordHits ?? full.record.keywordHits, resumeSnippet: record.resumeSnippet ?? full.record.resumeSnippet }
        : record;
    const replace = (saved: CandidateRecord) => { setFull({ id: record.id, record: saved }); onChanged?.(); };

    const [tab, setTab] = useState<Tab>('overview');
    const [callsRequest, setCallsRequest] = useState<string | null>(null);
    const [historyNonce, setHistoryNonce] = useState(0);
    const [focusRemark, setFocusRemark] = useState(0);
    // Owner 2026-11-16: the Calls tab (a recorded screening call, transcribed and read); the count beside the tab.
    const [calculator, setCalculator] = useState(false);
    const [callsNonce, setCallsNonce] = useState(0);

    // Owner 2026-11-16: one inline form open at a time (Change status, Add to position, Blacklist, the resume picker).
    // Opening one closes the others, and moving to another tab, closing the panel or opening another candidate closes
    // it: a form never stays open behind the user's back, and the next one opens with its defaults.
    const [panel, setPanel] = useState<Panel>(null);
    const [stageMessage, setStageMessage] = useState<string | null>(null);
    const [sendApplication, setSendApplication] = useState<{ positionId?: string } | null>(null);
    // Owner 2026-12-17: "Update resume" from the "…" menu asks the Resume tab to open the file picker (a new number each time).
    const [uploadAsk, setUploadAsk] = useState(0);
    const closeForms = () => { setPanel(null); };
    const goTo = (next: Tab) => { closeForms(); setTab(next); };
    const tabRequest = showTab?.nonce ?? null;
    const [seenTabRequest, setSeenTabRequest] = useState<number | null>(null);
    const profileKey = `${record.id}:${open}`;
    const [seenProfile, setSeenProfile] = useState(profileKey);
    if (profileKey !== seenProfile || (open && showTab && tabRequest !== seenTabRequest)) {
        setSeenProfile(profileKey);
        const request = open && showTab && tabRequest !== seenTabRequest ? showTab.tab : 'overview';
        const prompt = request === 'calls' && boardPipeline?.member.stage === 'sourced';
        setCallsRequest(prompt ? boardPipeline.member.id : null);
        closeForms();
        setSendApplication(null);
        setStageMessage(null);
        setTab(prompt ? 'overview' : request);
        setSeenTabRequest(tabRequest);
    }

    // The candidate's resume files.
    const [nonce, setNonce] = useState(0);
    const filesKey = JSON.stringify([orgId, r.candidateId, nonce]);
    const [loaded, setLoaded] = useState<Files | null>(null);
    useEffect(() => {
        if (!open) return;
        const ctrl = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        async function loadFiles(polling = false) {
            if (polling && document.visibilityState === 'hidden') { timer = setTimeout(() => void loadFiles(true), 15_000); return; }
            const res = await api<ResumeFilesResponse>(`/api/candidates/resumes${qs({ orgId, candidateId: r.candidateId, pageSize: 20 })}`, { signal: ctrl.signal });
            if (ctrl.signal.aborted) return;
            if (!res.ok) {
                if (res.noAccess) reportError(res);
                else if (polling) { timer = setTimeout(() => void loadFiles(true), 15_000); return; }
                setLoaded({ candidateId: r.candidateId, files: [], error: res.error });
                return;
            }
            setLoaded({ candidateId: r.candidateId, files: res.data.files, referralName: res.data.referralName, error: '' });
            if (res.data.files.some(applicationResumePending)) timer = setTimeout(() => void loadFiles(true), 15_000);
            else if (polling) setRefreshNonce(n => n + 1);
        }
        void loadFiles();
        return () => { ctrl.abort(); clearTimeout(timer); };
    }, [open, filesKey, orgId, r.candidateId, reportError]);
    const mine = loaded?.candidateId === r.candidateId ? loaded : null;
    const files = mine?.files ?? [];
    const filesReady = mine !== null;
    const [viewId, setViewId] = useState<string | null>(null);
    const viewing = files.find(f => f.id === viewId) ?? files[0] ?? null;

    // Status: the pill opens "Change status"; Others needs a remark.
    const statusOpen = panel === 'status';
    const [nextStatus, setNextStatus] = useState<RecordStatus>(r.status);
    const [statusRemark, setStatusRemark] = useState('');
    const [busy, setBusy] = useState(false);
    const openStatus = () => {
        if (statusOpen) { setPanel(null); return; }
        setNextStatus(r.status); setStatusRemark(''); setPanel('status');
    };
    const saveStatus = async () => {
        if (busy) return;
        const remark = statusRemark.trim();
        if (statusNeedsRemark(nextStatus) && !remark) return;
        setBusy(true);
        const res = await api<{ record: CandidateRecord }>(`/api/candidates/${encodeURIComponent(r.id)}`, { method: 'PATCH', json: { orgId, status: nextStatus, ...(remark ? { actionRemark: remark } : {}) } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        replace(res.data.record);
        setPanel(null);
        setHistoryNonce(n => n + 1);
        notify(`${r.fullName}: ${STATUS_LABELS[nextStatus]}`, 'success');
    };

    // Add to position: the open positions, picked inline.
    const positionsOpen = panel === 'positions';
    const togglePositions = () => { setPanel(positionsOpen ? null : 'positions'); };
    const [positions, setPositions] = useState<Position[] | null>(null);
    useEffect(() => {
        if (!positionsOpen || positions) return;
        const ctrl = new AbortController();
        void api<{ positions: Position[] }>(`/api/candidates/positions${qs({ orgId })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted) setPositions(res.ok ? res.data.positions : []); });
        return () => ctrl.abort();
    }, [positionsOpen, positions, orgId]);
    const [membershipNonce, setMembershipNonce] = useState(0);
    const membershipKey = `${orgId}:${r.id}`;
    const [memberships, setMemberships] = useState<{ key: string; rows: Membership[]; error: string } | null>(null);
    const [selection, setSelection] = useState<{ key: string; positionId: string } | null>(null);
    const [positionDetails, setPositionDetails] = useState<{ orgId: string; position: Position } | null>(null);
    const rows = memberships?.key === membershipKey ? memberships.rows : null;
    const membershipError = memberships?.key === membershipKey ? memberships.error : '';
    const activeRoles = rows?.filter(row => row.position.status === 'open') ?? [];
    const positionTrigger = useRef<HTMLButtonElement>(null);
    const selectionKey = [membershipKey, preferredPositionId, boardPipeline?.member.id].join(':');
    const selectedId = selection?.key === selectionKey ? selection.positionId : preferredPositionId;
    const alternate = selectedId && activeRoles.find(row => row.position.id === selectedId);
    const pinned = alternate && alternate.position.id !== boardPipeline?.position.id ? undefined : boardPipeline;
    const activeRole = !pinned ? alternate || (boardPipeline === undefined && !selectedId ? activeRoles[0] : undefined) : undefined;
    const activeRoleId = activeRole?.position.id;
    const stages = useStages(orgId)?.stages ?? [];
    const workflow = useWorkflowBoard(orgId, activeRoleId, membershipNonce, 0);
    const applied = workflow?.data?.applied;

    useEffect(() => {
        if (!open) return;
        const ctrl = new AbortController();
        void api<{ memberships: Membership[] }>(`/api/candidates/${encodeURIComponent(r.id)}/positions${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok && res.noAccess) reportError(res);
            setMemberships({ key: membershipKey, rows: res.ok ? res.data.memberships : [], error: res.ok ? '' : res.error });
        });
        return () => ctrl.abort();
    }, [open, r.id, orgId, membershipKey, membershipNonce, reportError]);

    useEffect(() => {
        if (!open || !activeRoleId) return;
        const ctrl = new AbortController();
        void api<{ position: Position }>(`/api/candidates/positions/${encodeURIComponent(activeRoleId)}${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (res.ok) setPositionDetails({ orgId, position: res.data.position });
            else { setPositionDetails(null); reportError(res); }
        });
        return () => ctrl.abort();
    }, [open, activeRoleId, orgId, membershipNonce, reportError]);

    const position = positionDetails?.orgId === orgId && positionDetails.position.id === activeRoleId
        && positionDetails.position.status === 'open' ? positionDetails.position : null;
    const refreshMemberships = () => { setMembershipNonce(n => n + 1); onChanged?.(); };
    const refreshProfile = () => {
        setRefreshNonce(n => n + 1);
        setNonce(n => n + 1);
        setHistoryNonce(n => n + 1);
        setCallsNonce(n => n + 1);
        refreshMemberships();
    };
    const pipeline: PipelineContext | null = pinned ?? (activeRole && position ? {
        stages: applied ? workflowStages(applied.steps, stages) : undefined,
        workflowRounds: applied ? workflowInterviewRounds(applied.steps) : undefined,
        position, member: { ...activeRole.member, record: r }, index: 1, total: 1, scopeLabel: position.title,
        onPrev: null, onNext: null, onMoved: refreshMemberships,
        onRemoved: () => {
            setSelection({ key: selectionKey, positionId: '' });
            setMemberships(current => current?.key === membershipKey
                ? { ...current, rows: current.rows.filter(row => row.member.id !== activeRole.member.id) } : current);
            refreshMemberships();
        },
    } : null);
    const currentMember = pinned?.member ?? activeRole?.member;
    const selectPosition = (positionId: string) => {
        setSelection({ key: selectionKey, positionId });
        setCallsRequest(null);
        setStageMessage(null);
        closeForms();
        if (tab === 'calls' || tab === 'approval') setTab('overview');
    };
    const askForCalls = currentMember?.stage === 'sourced' && callsRequest === currentMember.id;
    const selectSection = (next: Tab) => {
        if (next === 'calls' && currentMember?.stage === 'sourced') {
            if (!pipeline) { notify('Position details are still loading. Please try again.', 'info'); return; }
            setCallsRequest(currentMember.id);
            return;
        }
        goTo(next);
    };
    const addTo = async (p: Position) => {
        setBusy(true);
        const res = await api<{ added: number; skipped: number }>(`/api/candidates/positions/${encodeURIComponent(p.id)}/members`, { json: { orgId, applicationIds: [r.id] } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        setPanel(null);
        setHistoryNonce(n => n + 1);
        if (boardPipeline === undefined) {
            setSelection({ key: selectionKey, positionId: p.id });
            setRefreshNonce(n => n + 1);
        }
        notify(res.data.added ? `${r.fullName} added to ${p.title}` : `${r.fullName} is already in ${p.title}`, res.data.added ? 'success' : 'info');
        refreshMemberships();
    };

    // Blacklist, inline.
    const blacklistOpen = panel === 'blacklist';
    const [reason, setReason] = useState<BlacklistReason>('did_not_join');
    const [blRemark, setBlRemark] = useState('');
    const toggleBlacklist = () => {
        if (blacklistOpen) { setPanel(null); return; }
        setReason('did_not_join'); setBlRemark(''); setPanel('blacklist');
    };
    const applyBlacklist = async (method: 'POST' | 'DELETE', json: Record<string, unknown>) => {
        setBusy(true);
        const res = await api<{ record: CandidateRecord }>(`/api/candidates/${encodeURIComponent(r.id)}/blacklist`, { method, json: { orgId, ...json } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        replace(res.data.record);
        setPanel(null);
        setHistoryNonce(n => n + 1);
        notify(method === 'POST' ? `${r.fullName} is blacklisted and hidden from searches` : `${r.fullName} is back in the searches`, 'success');
    };

    const headline = [[r.currentDesignation, r.currentOrganization].filter(Boolean).join(' @ '), [r.totalExpMonths !== null && `${formatMonths(r.totalExpMonths)} total`, r.relevantExpMonths !== null && `${formatMonths(r.relevantExpMonths)} relevant`].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    const hits = r.keywordHits ?? [];
    // Owner 2026-11-25 (reference layout): the small label/value pairs under the name, only the ones on record.
    const facts: [string, string][] = [
        ['Added on', formatDate(r.createdAt)],
        ...(pipeline ? [['Position', positionDesignation(pipeline.position) ?? pipeline.position.title] as [string, string]] : []),
    ];
    if (mine?.referralName) facts.push(['Source', `Referral · Referred by ${mine.referralName}`]);
    const addRemark = () => { goTo('activity'); setFocusRemark(n => n + 1); };
    const canSendApplication = !r.blacklisted && r.fullName !== 'Removed on request';
    const stageKey = pipeline && canSendApplication ? pipeline.member.id + ':' + pipeline.member.stage : null;
    const stageMessageOpen = !!stageKey && stageMessage === stageKey;
    const openJobApplication = (positionId = pipeline?.position.id) => setSendApplication({ positionId });
    const MENU_ITEM = 'flex h-9 w-full items-center rounded-lg px-3 text-left text-[13px] font-semibold text-text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40';

    // Phase 4 (owner 2026-11-30): the header is the shared DrawerHead, the same block the hiring request drawer and ECHO use.
    const header = (
        <DrawerHead pad="px-5 pb-0 pt-4 sm:px-6" reserveClose={!boardPipeline}
            /* Previous / next among the people the panel was opened among (from the Pipeline tab): "‹ ›  1 out of 56". */
            top={boardPipeline && (
                <div className="mb-3 flex min-h-8 items-center gap-x-1.5 pr-10">
                    <button type="button" onClick={() => boardPipeline.onPrev?.()} disabled={!boardPipeline.onPrev} aria-label="Previous candidate" title="Previous candidate" className={NAV_BTN}><ChevronLeft className="h-4 w-4" /></button>
                    <button type="button" onClick={() => boardPipeline.onNext?.()} disabled={!boardPipeline.onNext} aria-label="Next candidate" title="Next candidate" className={NAV_BTN}><ChevronRight className="h-4 w-4" /></button>
                    <span className="ml-1.5 text-xs tabular-nums text-text-secondary" aria-live="polite">
                        <span className="font-semibold text-text-primary">{boardPipeline.index}</span> out of {boardPipeline.total}<span className="text-text-tertiary"> · {pinned ? boardPipeline.scopeLabel : activeRole?.position.title}</span>
                    </span>
                </div>
            )}
            /* The avatar, drawn large (72 px) and round for the profile, tinted like the cards. */
            visual={<span className="shrink-0 [&>span]:h-[72px] [&>span]:w-[72px] [&>span]:text-2xl"><RoundAvatar name={r.fullName} size="xl" /></span>}
            title={r.fullName}
            pills={<>
                        {open && orgId && <ExitRehireStatus org={orgId} candidate={r.candidateId} />}
                        <button type="button" onClick={openStatus} aria-expanded={statusOpen} aria-label={`Status: ${STATUS_LABELS[r.status]}. Change status`} title="Change status"
                            className={`inline-flex h-7 items-center gap-x-1.5 rounded-full px-2.5 text-xs font-semibold transition-[filter] hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-1 ${statusPill(r.status)}`}>
                            <span className={`h-2 w-2 rounded-full ${STATUS_DOT[r.status]}`} aria-hidden />{STATUS_LABELS[r.status]}<ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden />
                        </button>
                        {r.hasResume === true && <Tag tone="success" icon={FileText}>Resume{files.length > 1 ? ` · ${files.length}` : ''}</Tag>}
                        {r.hasResume === false && <Tag>No resume</Tag>}
                        {r.hasJobApplication && <JobApplicationTag />}
                        {files.some(applicationResumePending) && <Tag tone="info"><Spinner className="h-3 w-3" />Reading résumé</Tag>}
                        <PositionPicker key={membershipKey} trigger={positionTrigger} rows={rows} error={membershipError}
                            activeId={currentMember?.positionId ?? pinned?.position.id ?? activeRoleId} stages={stages} onSelect={selectPosition} />
                        {r.blacklisted && <BlacklistedTag entry={r.blacklist} />}
            </>}
            meta={headline}
            /* Small grey labels over bold values, each on a light tile, side by side. */
            tiles={facts.map(([label, value]) => <DetailTile key={label} label={label} value={value} />)}
            actions={<>
                    <button type="button" onClick={refreshProfile}
                        disabled={refreshed !== refreshNonce} aria-label="Refresh profile" title="Refresh profile" className={BTN_OUTLINE}>
                        <RefreshCw className={`h-4 w-4 ${refreshed !== refreshNonce ? 'animate-spin' : ''}`} aria-hidden />
                    </button>
                    <button type="button" onClick={() => { closeForms(); onEdit(); }} className={BTN_OUTLINE} aria-label="Edit details" title="Edit details"><PencilLine className="h-4 w-4" /></button>
                    <button type="button" onClick={() => setCalculator(true)} className={BTN_OUTLINE} aria-label="CTC calculator" title="CTC calculator"><Calculator className="size-4" /></button>
                    {canSendApplication && (
                        <button type="button" onClick={() => openJobApplication()} className={BTN_OUTLINE}><Send className="h-4 w-4" aria-hidden />Send job application</button>
                    )}
                    {/* Owner 2026-11-25: the less frequent actions in a "…" menu, each still one named button. */}
                    <OverflowMenu label="More actions">
                        {close => (
                            <>
                                <button type="button" onClick={() => { close(); setCalculator(true); }} className={MENU_ITEM}>CTC calculator</button>
                                <button type="button" onClick={() => { close(); addRemark(); }} className={MENU_ITEM}>Add remark</button>
                                <button type="button" onClick={() => { close(); goTo('resume'); setUploadAsk(n => n + 1); }} className={MENU_ITEM}>Update resume</button>
                                {stageKey && <button type="button" onClick={() => { close(); setStageMessage(stageKey); }} className={MENU_ITEM}>Send stage message</button>}
                                {canSendApplication && <button type="button" onClick={() => { close(); openJobApplication(); }} className={MENU_ITEM}>Send job application</button>}
                                {!r.blacklisted && <button type="button" onClick={() => { close(); setPanel(panel === 'assessment' ? null : 'assessment'); }} aria-expanded={panel === 'assessment'} className={MENU_ITEM}>Send assessment</button>}
                                {r.blacklist !== undefined && !r.blacklisted && (
                                    <button type="button" onClick={() => { close(); toggleBlacklist(); }} aria-expanded={blacklistOpen} className={`${MENU_ITEM} text-error hover:bg-error/[.08]`}>Blacklist…</button>
                                )}
                                {/* Owner 2026-11-24: on the person's request, their details are wiped and nothing is sent to them again. */}
                                {r.fullName !== 'Removed on request' && (
                                    <div className="[&>button]:w-full [&>button]:justify-start [&>button]:rounded-lg" onClickCapture={close}>
                                        {removalAccess?.orgId === orgId && removalAccess.recordId === r.id && <>
                                            {!r.blacklisted && r.status !== 'joined' && <ClearActivityButton key={r.id} orgId={orgId} record={r} onCleared={() => {
                                                setMemberships({ key: membershipKey, rows: [], error: '' });
                                                setSelection(null);
                                                goTo('overview');
                                                refreshProfile();
                                                if (boardPipeline) onClose();
                                            }} />}
                                            <RemoveDataButton orgId={orgId} record={r} onRemoved={() => { onClose(); onChanged?.(); }} />
                                        </>}
                                    </div>
                                )}
                            </>
                        )}
                    </OverflowMenu>
                    <button type="button" onClick={togglePositions} aria-expanded={positionsOpen} className={`${BTN_PRIMARY} ${BTN_SM} rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2`}>Add to position</button>
            </>}
        >
            {/* Section tabs with an icon, an underline under the open one, a count pill where there is one to show. */}
            <div role="tablist" aria-label="Candidate sections" className="mt-4 flex gap-x-1 overflow-x-auto">
                {([['overview', 'Overview', null, LayoutGrid], ['resume', 'Resume', files.length || null, FileText], ['calls', 'Calls', null, PhoneCall], ['interviews', 'Interviews', null, CalendarDays], ['work', 'Assignments', null, ClipboardList], ['approval', 'Approval & Offer', null, Handshake], ['activity', 'Activity', null, History]] as const).map(([id, label, n, Icon]) => (
                    <button key={id} type="button" role="tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onKeyDown={event => { const tabs = Array.from(event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)')); const index = tabs.indexOf(event.currentTarget); const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : -1; if (next >= 0) { event.preventDefault(); tabs[next].focus(); tabs[next].click(); } }} onClick={() => selectSection(id)}
                        className={`${TAB} ${tab === id ? TAB_ON : TAB_OFF}`}>
                        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        {label}{n ? <span className={TAB_COUNT}>{n}</span> : null}
                        {id === 'activity' && <ActivityCount orgId={orgId} record={r} nonce={historyNonce} />}
                        {id === 'calls' && <CallsCount orgId={orgId} record={r} nonce={callsNonce} />}
                    </button>
                ))}
            </div>
        </DrawerHead>
    );
    return (
        <Drawer open={open} onClose={onClose} closeOnEscape={!sendApplication && !calculator && !askForCalls && !stageMessageOpen} labelId="candidate-details-title" title={r.fullName} header={header}
            resize={{ storeKey: 'candidate-details-width', initial: 980, min: 520 }}
        >
            {/* Owner 2026-11-25 (reference layout): the section on the left, the person on the right; one column below ~770 px. */}
            <div className="@container -mx-4 -my-5 min-h-[calc(100%+2.5rem)] bg-background px-4 py-4 sm:-mx-6 sm:px-5">
            <div className="grid items-start gap-x-5 gap-y-5 @3xl:grid-cols-[minmax(0,1fr)_minmax(260px,300px)]">
            {/* The left column: the section's cards, white on the grey ground. */}
            <div className="@container min-w-0 space-y-3.5">
                {pipeline && <PipelineStrip key={`${r.id}:${pipeline.member.id}`} orgId={orgId} record={r} ctx={pipeline} tab={tab} onHistory={() => { setHistoryNonce(n => n + 1); setMembershipNonce(n => n + 1); }} />}

                {/* Change status */}
                {statusOpen && (
                    <section className={`${CARD} px-4 py-4`} aria-label="Change status">
                        <div className="flex items-center justify-between"><span className="font-semibold text-text-primary">Change status</span><span className="text-xs text-text-secondary">Rejected and Others require a reason</span></div>
                        <div className="mt-3 grid grid-cols-2 gap-x-2 gap-y-1">
                            {RECORD_STATUSES.map(s => (
                                <button key={s} type="button" onClick={() => setNextStatus(s)} aria-pressed={nextStatus === s}
                                    className={`flex h-10 items-center gap-x-3 rounded-lg px-3 text-left text-sm font-medium text-text-primary ${s === 'others' ? 'col-span-2' : ''} ${nextStatus === s ? 'bg-surface-elevated ring-1 ring-inset ring-primary' : 'hover:bg-surface-elevated'}`}>
                                    <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[s]}`} aria-hidden />{STATUS_LABELS[s]}
                                    {statusNeedsRemark(s) && <span className="ml-auto text-xs text-text-secondary">remark required</span>}
                                </button>
                            ))}
                        </div>
                        <label htmlFor="cand-status-remark" className="mt-3 block text-xs font-medium text-text-secondary">Remark {statusNeedsRemark(nextStatus) ? <span className="text-error">*</span> : <span>(optional)</span>}</label>
                        <textarea id="cand-status-remark" rows={2} maxLength={REMARK_MAX} value={statusRemark} onChange={e => setStatusRemark(e.target.value)} placeholder={statusNeedsRemark(nextStatus) ? 'Give the reason for this status change.' : 'Why, if it helps the next person'} className={`${INPUT} mt-1.5 h-auto min-h-[72px] resize-y py-2.5 leading-relaxed`} />
                        <div className="mt-3 flex justify-end gap-x-2">
                            <button type="button" onClick={() => setPanel(null)} disabled={busy} className={BTN_GHOST}>Cancel</button>
                            <button type="button" onClick={() => void saveStatus()} disabled={busy || nextStatus === r.status || (statusNeedsRemark(nextStatus) && !statusRemark.trim())} className={BTN_PRIMARY}>{busy && <Spinner />}Save status</button>
                        </div>
                    </section>
                )}

                {/* Add to position */}
                {positionsOpen && (
                    <section className={`${WELL} px-4 py-3`} aria-label="Add to position">
                        <p className="text-sm font-semibold text-text-primary">Add to position</p>
                        {positions === null ? <p className="mt-2 text-sm text-text-tertiary"><Spinner className="mr-1.5 inline h-3.5 w-3.5" />Loading</p>
                            : positions.length === 0 ? <p className="mt-2 text-sm text-text-tertiary">No open positions. Save a job description as a position first.</p>
                            : <ul className="mt-2 flex flex-wrap gap-1.5">{positions.map(p => <li key={p.id}><button type="button" onClick={() => void addTo(p)} disabled={busy} className={`${BTN_SECONDARY} h-8 px-3 text-xs`}>{p.title}{p.location ? ` · ${p.location}` : ''}</button></li>)}</ul>}
                    </section>
                )}

                {panel === 'assessment' && !r.blacklisted && <AssessmentSender key={r.id} orgId={orgId} record={r} onClose={() => setPanel(null)} onSent={() => { setHistoryNonce(n => n + 1); onChanged?.(); }} />}


                {/* Blacklist */}
                {r.blacklist && (
                    <section role="status" className="rounded-xl bg-error/[.06] px-4 py-3 ring-1 ring-inset ring-error/30">
                        <p className="text-sm font-semibold text-red-800">Blacklisted · {BLACKLIST_REASON_LABELS[r.blacklist.reason]}</p>
                        <p className="mt-0.5 text-xs text-text-secondary">{formatDate(r.blacklist.at)}{r.blacklist.byName ? ` by ${r.blacklist.byName}` : ''}. Hidden from every search until removed.</p>
                        {r.blacklist.remark && <p className="mt-1 text-sm text-text-primary">“{r.blacklist.remark}”</p>}
                        <button type="button" onClick={() => void applyBlacklist('DELETE', {})} disabled={busy} className={`${BTN_GHOST} mt-1.5 -ml-2.5 text-primary-dark`}>{busy ? <Spinner className="h-4 w-4" /> : <Ban className="h-4 w-4" />}Remove from blacklist</button>
                    </section>
                )}
                {blacklistOpen && !r.blacklisted && (
                    <section className={`${CARD} px-4 py-4 ring-1 ring-inset ring-error/30`} aria-label="Blacklist">
                        <div className="flex flex-wrap items-baseline gap-x-2"><span className="font-semibold text-error">Blacklist {r.fullName}</span><span className="text-xs text-text-secondary">hidden from every search and ranking · any HR user can undo it, and it stays in Activity</span></div>
                        <label htmlFor="cand-bl-reason" className="mt-3 block text-xs font-medium text-text-secondary">Reason</label>
                        <select id="cand-bl-reason" value={reason} onChange={e => setReason(e.target.value as BlacklistReason)} className={`${INPUT} mt-1.5`}>{BLACKLIST_REASONS.map(k => <option key={k} value={k}>{BLACKLIST_REASON_LABELS[k]}</option>)}</select>
                        <label htmlFor="cand-bl-remark" className="mt-3 block text-xs font-medium text-text-secondary">Remark <span className="text-text-tertiary">· optional, keep it factual</span></label>
                        <textarea rows={4} id="cand-bl-remark" value={blRemark} onChange={e => setBlRemark(e.target.value)} maxLength={REMARK_MAX} placeholder="What happened, in one line" className={`${INPUT} mt-1.5`} />
                        <div className="mt-3 flex justify-end gap-x-2">
                            <button type="button" onClick={() => setPanel(null)} disabled={busy} className={BTN_GHOST}>Cancel</button>
                            <button type="button" onClick={() => void applyBlacklist('POST', { reason, remark: blRemark.trim() })} disabled={busy} className={BTN_DANGER_FILLED}>{busy && <Spinner />}<Ban className="h-4 w-4" />Blacklist</button>
                        </div>
                    </section>
                )}

                {calculator && open && <PersonalCalculator key={r.candidateId} orgId={orgId} candidateId={r.candidateId} onClose={() => setCalculator(false)} />}
                {tab === 'overview' && (
                    <>
                        {open && <CandidateScorecards key={`scorecards:${r.candidateId}:${pipeline?.position.id ?? ''}`} orgId={orgId} candidateId={r.candidateId}
                            position={pipeline?.position} nonce={refreshNonce + historyNonce} />}
                        {pipeline && <PositionFitCard record={r} position={pipeline.position} />}
                        {(hits.length > 0 || r.resumeSnippet) && (
                            <section className={`${CARD} px-4 py-3`} aria-label="Match">
                                <p className={LABEL}>Match to the search</p>
                                <ul className="mt-2 space-y-1.5">
                                    {hits.map(h => <li key={h.text}><Tag tone={h.required ? 'success' : 'neutral'}>✓ {h.text} · {h.where === 'both' ? 'record + resume' : h.where}</Tag></li>)}
                                    {hits.length === 0 && <li className="text-sm text-text-tertiary">No keyword matched on record.</li>}
                                </ul>
                            </section>
                        )}
                        <CandidateOverviewDetails key={`overview:${r.id}`} record={r} onViewPositions={() => { positionTrigger.current?.focus(); positionTrigger.current?.click(); }} />
                        {open && <SourceProfile key={r.id} orgId={orgId} id={r.id} section="profile" />}
                        {open && <CandidateApplications key={`applications:${r.candidateId}`} orgId={orgId} candidateId={r.candidateId} nonce={refreshNonce} />}
                    </>
                )}
                {tab === 'resume' && (
                    <>
                        <ResumeSection
                            orgId={orgId} candidateId={r.candidateId}
                            files={files} ready={filesReady} error={mine?.error ?? ''} viewingId={viewing?.id ?? null} onView={setViewId}
                            onChanged={() => { setNonce(n => n + 1); setHistoryNonce(n => n + 1); onChanged?.(); }}
                            onUploaded={id => { setViewId(id); setNonce(n => n + 1); setHistoryNonce(n => n + 1); setRefreshNonce(n => n + 1); onChanged?.(); }}
                            uploadAsk={uploadAsk}
                        />
                        <ResumeReader orgId={orgId} record={r} file={viewing} ready={filesReady} keywords={keywords} />
                        {open && <SourceProfile orgId={orgId} id={r.id} section="resume" />}
                    </>
                )}

                {tab === 'activity' && open && <ActivityTimeline orgId={orgId} record={r} nonce={historyNonce} focusNonce={focusRemark} position={pipeline ? { id: pipeline.position.id, title: pipeline.position.title, stage: pipeline.stages?.find(s => s.key === pipeline.member.stage)?.name } : null} onAdded={() => setHistoryNonce(n => n + 1)} />}
                {/* Owner 2026-11-24: the one message log */}
                {tab === 'activity' && open && <MessageLog key={`${r.id}:${refreshNonce}:${historyNonce}`} orgId={orgId} record={r} />}

                {/* Owner 2026-11-19: the interviews scheduled, their links and, after the call, the notes */}
                {tab === 'interviews' && open && <InterviewsList orgId={orgId} record={r} nonce={historyNonce} onRecord={saved => { replace(saved); setHistoryNonce(n => n + 1); setCallsNonce(n => n + 1); }} />}
                {tab === 'approval' && open && <CandidateApproval key={r.candidateId} orgId={orgId} record={r} nonce={refreshNonce + membershipNonce}
                    activePosition={pipeline?.position.id} activeStage={pipeline?.member.stage} onChanged={() => { pipeline?.onMoved(); setHistoryNonce(n => n + 1); }} />}

                {/* Owner 2026-11-24: the assignment (with the AI score, HR only) and the documents after selection */}
                {tab === 'work' && open && <AssignmentsTab key={`${r.id}:${refreshNonce}`} orgId={orgId} record={r} onChanged={() => setHistoryNonce(n => n + 1)} />}

                {tab === 'calls' && open && currentMember?.stage === 'sourced' && <p role="status" className="text-sm text-text-secondary">Waiting for the updated stage. If the candidate is still in Sourced, select Calls again.</p>}
                {tab === 'calls' && open && currentMember?.stage !== 'sourced' && (
                    <CallsTab key={`${r.id}:${refreshNonce}`} orgId={orgId} record={r}
                        currentPositionId={pipeline?.position.id} onSendApplication={canSendApplication ? openJobApplication : undefined}
                        onMoved={() => { setMembershipNonce(n => n + 1); if (pinned) pinned.onMoved(); else onChanged?.(); }}
                        onLogged={() => { setHistoryNonce(n => n + 1); setCallsNonce(n => n + 1); }}
                        onRecord={saved => replace(saved)} />
                )}
            </div>

            {/* The person, on every tab (owner 2026-11-25, the reference layout's right panel). */}
            <aside aria-label={`About ${r.fullName}`} className="min-w-0 divide-y divide-border-subtle rounded-[20px] border border-border-subtle bg-surface px-4 shadow-[var(--w-shadow)] @3xl:sticky @3xl:top-0">
                {open && <CandidateRemarks key={r.id} orgId={orgId} record={r} nonce={historyNonce} onAdd={addRemark} />}
                <section aria-labelledby="cand-personal-title" className="py-4">
                    <h3 id="cand-personal-title" className="text-sm font-semibold text-text-primary">Personal Information</h3>
                    {r.email || r.phone || r.location ? (
                        <dl className="mt-3 space-y-3">
                            {r.email && (
                                <InfoRow icon={Mail} label="Email">
                                    <span className={CONTACT_PILL}><span className="min-w-0 break-all">{r.email}</span><CopyButton value={r.email} label="email address" /></span>
                                </InfoRow>
                            )}
                            {r.phone && (
                                <InfoRow icon={Phone} label="Phone">
                                    <span className={`${CONTACT_PILL} tabular-nums`}><span className="min-w-0 break-all">{r.phone}</span><CopyButton value={r.phone} label="phone number" /></span>
                                </InfoRow>
                            )}
                            {r.location && <InfoRow icon={MapPin} label="Location">{r.location}</InfoRow>}
                        </dl>
                    ) : <p className="mt-2 text-sm text-text-tertiary">No contact details on record.</p>}
                </section>
            </aside>
            </div>
            </div>
            {open && stageMessageOpen && pipeline && <OutreachDialog orgId={orgId} record={r} positionId={pipeline.position.id}
                positionTitle={pipeline.position.title} stage={findStage(pipeline.stages ?? [], pipeline.member.stage) ?? pipeline.member.stage}
                remark={null} onClose={() => setStageMessage(null)} onSent={() => { setStageMessage(null); setHistoryNonce(n => n + 1); }} />}
            {open && askForCalls && pipeline && <MoveToCallsDialog orgId={orgId} ctx={pipeline} name={r.fullName}
                onCancel={() => setCallsRequest(null)} onMoved={() => {
                    setCallsRequest(null);
                    setHistoryNonce(n => n + 1);
                    if (pinned) setMembershipNonce(n => n + 1);
                    pipeline.onMoved();
                    goTo('calls');
                }} />}
            {open && sendApplication && <BulkOutreachDialog orgId={orgId} applicationIds={[r.id]} open
                candidate={{ name: r.fullName, positionId: sendApplication.positionId }} onClose={() => { setSendApplication(null); setHistoryNonce(n => n + 1); }} />}
        </Drawer>
    );
}

const applicationResumePending = (file: ResumeFile) => file.deviceLabel === 'Job application' &&
    (['pending', 'working', 'scan', 'scanning'].includes(file.textStatus) || ['pending', 'working'].includes(file.extractStatus));

/** One line of the right-hand panel (reference layout): a small grey icon and label on the left, the value on the right. */
function InfoRow({ icon: Icon, label, children }: { icon: React.ComponentType<{ className?: string }>; label: string; children: React.ReactNode }) {
    return (
        <div className="flex min-h-7 items-center justify-between gap-x-3">
            <dt className="flex shrink-0 items-center gap-x-2 text-[13px] text-text-secondary">
                <Icon className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />{label}
            </dt>
            <dd className="min-w-0 break-words text-right text-[13px] font-semibold text-text-primary">{children}</dd>
        </div>
    );
}

/**
 * The header's "…" menu: a disclosure (button + panel), closed by a click outside, Escape or picking an item. The panel
 * stays mounted while hidden, so an item that opens its own dialog (Remove data) keeps it open.
 */
function OverflowMenu({ label, children }: { label: string; children: (close: () => void) => React.ReactNode }) {
    const [open, setOpen] = useState(false);
    const wrap = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const id = useId();
    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
    }, [open]);
    const close = () => setOpen(false);
    return (
        <div ref={wrap} className="relative" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
            <button ref={trigger} type="button" onClick={() => setOpen(o => !o)} aria-label={label} title={label} aria-expanded={open} aria-controls={id}
                className={`${BTN_OUTLINE} w-9 px-0`}><MoreHorizontal className="h-4 w-4" /></button>
            <div id={id} className={`${open ? '' : 'hidden'} absolute right-0 top-full z-30 mt-1.5 w-56 rounded-xl p-1.5 ${OVERLAY}`}>{children(close)}</div>
        </div>
    );
}

/** The number beside the Calls tab. */
function CallsCount({ orgId, record, nonce }: { orgId: string; record: CandidateRecord; nonce: number }) {
    const [n, setN] = useState<{ id: string; n: number } | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ calls: unknown[] }>(`/api/candidates/calls${qs({ orgId, candidateId: record.candidateId })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted && res.ok) setN({ id: record.id, n: res.data.calls.length }); });
        return () => ctrl.abort();
    }, [orgId, record.id, record.candidateId, nonce]);
    if (!n || n.id !== record.id || n.n === 0) return null;
    return <span className={TAB_COUNT}>{n.n}</span>;
}

/** The number beside the Activity tab. */
function ActivityCount({ orgId, record, nonce }: { orgId: string; record: CandidateRecord; nonce: number }) {
    const [n, setN] = useState<{ id: string; n: number } | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ actions: unknown[] }>(`/api/candidates/${encodeURIComponent(record.id)}/actions${qs({ orgId })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted && res.ok) setN({ id: record.id, n: res.data.actions.length }); });
        return () => ctrl.abort();
    }, [orgId, record.id, nonce]);
    if (!n || n.id !== record.id || n.n === 0) return null;
    return <span className={TAB_COUNT}>{n.n}</span>;
}

/** The positions this person is in, with the stage in each. */
function PositionPicker({ rows, error, activeId, stages, trigger, onSelect }: {
    rows: Membership[] | null; error: string; activeId?: string; stages: StageDef[];
    trigger: React.RefObject<HTMLButtonElement | null>; onSelect: (id: string) => void;
}) {
    const menu = useRef<HTMLDivElement>(null);
    const id = useId();
    const count = rows?.length ?? 0;
    const align = () => {
        const box = trigger.current?.getBoundingClientRect();
        if (!box || !menu.current) return;
        const width = Math.min(360, window.innerWidth - 24);
        Object.assign(menu.current.style, {
            width: width + 'px', top: box.bottom + 8 + 'px', maxHeight: Math.min(420, window.innerHeight - box.bottom - 20) + 'px',
            left: Math.max(12, Math.min(box.left, window.innerWidth - width - 12)) + 'px',
        });
    };
    useEffect(() => {
        window.addEventListener('resize', align);
        return () => window.removeEventListener('resize', align);
    }, []);
    return <div onKeyDown={event => {
        if (event.key === 'Escape' && menu.current?.matches(':popover-open')) event.stopPropagation();
    }}>
        <button ref={trigger} type="button" popoverTarget={id} onClick={align}
            className="inline-flex min-h-7 items-center gap-1 rounded-full bg-primary/10 px-2.5 text-xs font-semibold text-primary-dark hover:bg-primary/20 dark:text-primary">
            {count ? 'In '+count+(count===1?' position':' positions') : 'Positions'}<ChevronDown size={14} aria-hidden />
        </button>
        <div ref={menu} id={id} popover="auto" role="region" aria-label="Assigned positions"
            className={`${OVERLAY} fixed inset-auto m-0 overflow-y-auto overscroll-contain rounded-2xl border border-border p-1.5 text-left text-text-primary`}>
            <p className="px-3 py-2 text-sm font-semibold">Assigned positions</p>
            {error ? <p className="p-3 text-sm text-error" role="alert">{error}</p>
                : !rows ? <p className="p-3 text-sm">Loading positions…</p>
                : !count ? <p className="p-3 text-sm text-text-secondary">No positions yet. Use Add to position to assign one.</p>
                : rows.map(({ member, position }) => {
                    const active = activeId === position.id;
                    const closed = position.status !== 'open';
                    return <button type="button" key={member.id} disabled={closed} aria-pressed={active}
                        onClick={() => { menu.current?.hidePopover(); trigger.current?.focus(); if (!active) onSelect(position.id); }}
                        className={`block w-full rounded-xl px-3 py-3 text-left ${active ? 'bg-primary/10' : 'enabled:hover:bg-muted'}`}>
                        <span className="flex items-center gap-2">
                            {active && <Check className="size-4 shrink-0 text-primary" aria-hidden />}
                            <span className="min-w-0 flex-1 break-words text-sm font-semibold">{positionDesignation(position)}</span>
                            <Tag tone={closed ? 'neutral' : 'success'}>{closed ? 'Closed' : 'Open'}</Tag>
                        </span>
                        <span className="mt-1 block text-xs text-text-secondary">{[position.location, member.addedAt && 'Added '+formatDate(member.addedAt)].filter(Boolean).join(' · ')}</span>
                        <span className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-text-secondary"><StageChip stage={findStage(stages, member.stage) ?? unlistedStage(member.stage)} />since {formatDate(member.stageChangedAt)}</span>
                        {member.remark && <span className="mt-1 block break-words text-xs italic text-text-secondary">{member.remark}</span>}
                    </button>;
                })}
        </div>
    </div>;
}

const openUrl = (orgId: string, file: ResumeFile, inline: boolean) => {
    window.open(`/api/candidates/resumes/${encodeURIComponent(file.id)}${qs({ orgId, inline })}`, '_blank', 'noopener');
};

/** The resume being read, under the file list: a structured page built from the details on record and the file's own text. */
function ResumeReader({ orgId, record, file, ready, keywords }: { orgId: string; record: CandidateRecord; file: ResumeFile | null; ready: boolean; keywords: string[] }) {
    const [text, setText] = useState<{ id: string; text: string; fromScan: boolean; error: string } | null>(null);
    const fileId = file?.id ?? null;
    useEffect(() => {
        if (!fileId) return;
        const ctrl = new AbortController();
        void api<{ fileName: string; text: string; fromScan: boolean }>(`/api/candidates/resumes/${encodeURIComponent(fileId)}${qs({ orgId, text: true })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            setText(res.ok ? { id: fileId, text: res.data.text, fromScan: res.data.fromScan, error: '' } : { id: fileId, text: '', fromScan: false, error: res.error });
        });
        return () => ctrl.abort();
    }, [fileId, orgId]);
    const current = text?.id === fileId ? text : null;
    const body = current?.text ?? '';
    const keywordKey = keywords.join('\n');
    const words = useMemo(() => (keywordKey ? keywordKey.split('\n') : []), [keywordKey]);
    const hits = useMemo(() => (body && words.length ? markKeywords(body, words).filter(p => p.hit).length : 0), [body, words]);
    const profile = hasProfile(record);
    return (
        <section aria-label="Resume text" className={`${WELL} px-4 py-4`}>
            {file && (
                <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="min-w-0 flex-1 truncate text-sm font-semibold text-text-primary" title={file.fileName}>{file.fileName}</span>
                    {current?.fromScan && <Tag tone="info" icon={ScanText} title="This file is a scan: its text was typed out by AI and may have small mistakes.">Typed from a scan</Tag>}
                    {hits > 0 && <Tag tone="neutral">{hits} keyword {hits === 1 ? 'match' : 'matches'}</Tag>}
                    <button type="button" onClick={() => openUrl(orgId, file, true)} className={`${BTN_GHOST} h-8`}><ExternalLink className="h-4 w-4" />Open original</button>
                </div>
            )}
            {!ready ? <p className="flex items-center gap-x-2 text-sm text-text-tertiary"><Spinner className="h-3.5 w-3.5" />Loading the resume</p>
                : file && !current ? <p className="flex items-center gap-x-2 text-sm text-text-tertiary"><Spinner className="h-3.5 w-3.5" />Reading the resume</p>
                : current?.error ? <p role="alert" className="text-sm text-error">{current.error}</p>
                : !file && !profile ? <EmptyState icon={FileText} title="No resume on file">A resume with {record.fullName}&rsquo;s email or phone is linked by itself once it is uploaded, or use Update resume below.</EmptyState>
                : file && !body && !profile ? <EmptyState icon={FileText} title="This file's text could not be read">{file.textError ?? TEXT_STATUS_LABELS[file.textStatus]}. Use Open original to see the file itself.</EmptyState>
                : <ResumeDocument record={record} text={body} keywords={words} />}
        </section>
    );
}

/** "5 Dec 2026, 4:32 PM": when a file was uploaded, so the newest CV is easy to tell apart. */
const uploadedAt = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });

/**
 * The candidate's resume files (owner 2026-11-10, phase 2): matched by email / phone in the background, or uploaded by
 * HR here. Owner 2026-12-17: "Update resume" (which replaced "Attach a resume") opens the file picker; the file chosen
 * becomes the newest resume, shown first and marked Current, older ones stay below as history, and once it is read the
 * profile is refreshed from it. Open shows a PDF in the browser's viewer and a .docx as a page; Detach marks a wrong
 * match so it is never matched again by itself. The header's "…" → Update resume asks for the picker with `uploadAsk`.
 */
function ResumeSection({ orgId, candidateId, files, ready, error, viewingId, onView, onChanged, onUploaded, uploadAsk }: {
    orgId: string; candidateId: string; files: ResumeFile[]; ready: boolean; error: string;
    viewingId: string | null; onView: (id: string) => void; onChanged: () => void; onUploaded: (fileId: string) => void; uploadAsk: number;
}) {
    const { notify, reportError } = useUi();
    const picker = useRef<HTMLInputElement | null>(null);
    const [upload, setUpload] = useState<{ name: string; sent: number; size: number } | null>(null);
    const seenAsk = useRef(uploadAsk);
    useEffect(() => {
        if (uploadAsk === seenAsk.current) return;
        seenAsk.current = uploadAsk;
        if (!upload) picker.current?.click();
    }, [uploadAsk, upload]);

    const send = async (file: File) => {
        setUpload({ name: file.name, sent: 0, size: file.size });
        const res = await updateCandidateResume(orgId, candidateId, file, sent => setUpload(u => (u ? { ...u, sent } : u)));
        setUpload(null);
        if (!res.ok) {
            if (res.failure?.noAccess) reportError(res.failure);
            else notify(res.error, 'error');
            return;
        }
        notify(res.reused ? `${file.name} was already stored: it is now this person's current resume` : `${file.name} uploaded. The profile updates from it once it is read.`, 'success');
        onUploaded(res.fileId);
    };

    const [busy, setBusy] = useState<string | null>(null);
    const [confirmDetach, setConfirmDetach] = useState<string | null>(null);
    const detach = async (file: ResumeFile) => {
        setBusy(file.id);
        const res = await api<{ ok: true }>(`/api/candidates/resumes/${encodeURIComponent(file.id)}`, { method: 'PATCH', json: { orgId, candidateId: null } });
        setBusy(null);
        if (!res.ok) { reportError(res); return; }
        notify(`${file.fileName} detached`, 'success');
        setConfirmDetach(null);
        onChanged();
    };

    return (
        <section aria-labelledby="cand-resumes-heading">
            <div className="flex items-center justify-between gap-x-2 gap-y-2">
                <h3 id="cand-resumes-heading" className={LABEL}>Resume files</h3>
                <input ref={picker} type="file" accept={RESUME_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden
                    onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void send(file); }} />
                <button type="button" onClick={() => picker.current?.click()} disabled={!!upload} className={`${BTN_GHOST} -mr-2.5`}>
                    {upload ? <Spinner className="h-4 w-4" /> : <Upload className="h-4 w-4" />}{upload ? 'Uploading…' : 'Update resume'}
                </button>
            </div>
            {upload && (
                <p role="status" className="mt-1 truncate text-xs text-text-secondary">
                    Uploading {upload.name}{upload.size ? ` · ${Math.round((upload.sent / upload.size) * 100)}%` : ''}
                </p>
            )}
            {!ready ? (
                <p className="mt-1 text-sm text-text-tertiary"><Spinner className="mr-1.5 inline h-3.5 w-3.5" />Loading</p>
            ) : error ? (
                <p className="mt-1 text-sm text-error">{error}</p>
            ) : files.length === 0 ? (
                <p className="mt-1 text-sm text-text-tertiary">
                    No resume on file. A resume with this person&rsquo;s email or phone is linked by itself once it is uploaded; or use Update resume to add one.
                </p>
            ) : (
                <ul className="mt-1.5 space-y-1.5">
                    {files.map((file, index) => (
                        <li key={file.id} className={`${WELL} flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 ${files.length > 1 && file.id === viewingId ? 'ring-1 ring-inset ring-primary' : ''}`}>
                            <FileText className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />
                            <span className="min-w-0 flex-1">
                                <span className="flex min-w-0 items-center gap-x-2">
                                    <button type="button" onClick={() => (files.length > 1 ? onView(file.id) : openUrl(orgId, file, true))} className="block min-w-0 truncate text-left text-sm font-semibold text-text-primary hover:underline" title={files.length > 1 ? `Read ${file.fileName}` : `Open ${file.fileName}`}>
                                        {file.fileName}
                                    </button>
                                    {files.length > 1 && index === 0 && <Tag tone="success">Current</Tag>}
                                </span>
                                <span className="block text-xs text-text-tertiary">
                                    Uploaded {uploadedAt(file.createdAt)}
                                    {file.matchReason && <> · {file.matchReason === 'manual' ? 'added by HR' : `matched by ${MATCH_REASON_LABELS[file.matchReason].toLowerCase()}`}</>}
                                    {file.textStatus !== 'ready' && <> · {TEXT_STATUS_LABELS[file.textStatus]}</>}
                                </span>
                            </span>
                            <span className="flex items-center gap-0.5">
                                <button type="button" onClick={() => openUrl(orgId, file, true)} className={`${BTN_GHOST} h-8 px-2`} aria-label={`Open ${file.fileName}`} title="Open original"><ExternalLink className="h-4 w-4" /></button>
                                <button type="button" onClick={() => openUrl(orgId, file, false)} className={`${BTN_GHOST} h-8 px-2`} aria-label={`Download ${file.fileName}`} title="Download"><Download className="h-4 w-4" /></button>
                                {confirmDetach === file.id ? (
                                    <>
                                        <button type="button" onClick={() => void detach(file)} disabled={busy === file.id} className={`${BTN_GHOST} h-8 px-2 text-error`}>
                                            {busy === file.id ? <Spinner /> : 'Detach'}
                                        </button>
                                        <button type="button" onClick={() => setConfirmDetach(null)} className={`${BTN_GHOST} h-8 px-2`}>Keep</button>
                                    </>
                                ) : (
                                    <button type="button" onClick={() => setConfirmDetach(file.id)} className={`${BTN_GHOST} h-8 px-2`} aria-label={`Detach ${file.fileName}`} title="Not this person's resume"><Unlink className="h-4 w-4" /></button>
                                )}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
