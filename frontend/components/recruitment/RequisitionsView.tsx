'use client';

import { requisitionProgress, hrDirectorFallback, directorDecisionOverdue } from '@/backend/lib/candidates/requisition-progress';
import { ApprovalRoutePreview } from './ApprovalRoutePreview';

import { defaultForm, missingFields, sections, sectionKeys, type FieldKey, type FormContext } from '@/backend/lib/candidates/request-form';
import LastChanged from '@/frontend/components/candidates/LastChanged';
import RequestMatches from './RequestMatches';
import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Briefcase, Check, CircleCheck, ClipboardList, FileText, Hourglass, Plus, Send, ThumbsUp, X } from 'lucide-react';
import {
    APPROVAL_LEVEL_LABELS, REQUISITION_STATUS_LABELS, experienceText,
    type Requisition, type RequisitionApproval, type RequisitionAccess, type RequisitionDecision, type RequisitionListResponse, type RequisitionResponse, type RequisitionStatus,
} from '@/backend/lib/candidates/types';
import { api, qs } from '@/frontend/components/candidates/api';
import { MAX_REQUISITION_JD_BYTES } from '@/backend/lib/candidates/config';
import { formatDate } from '@/frontend/components/candidates/format';
import { Dialog, Drawer, Spinner, useUi } from '@/frontend/components/candidates/ui';
import { DetailTile, DrawerHead, IconTile, Timeline, TimelineItem, type TimelineTone } from '@/frontend/components/candidates/drawer-kit';
import {
    EmptyBlock, FormGroup, K_AREA, K_BTN, K_BTN_DANGER, K_BTN_GHOST, K_BTN_GHOST_DANGER, K_BTN_PRIMARY, K_CARD, K_CARD_BASE, K_FIELD, K_FORM_LABEL, K_LABEL, K_SECTION_TITLE, K_TABLE, K_TABLE_WRAP, K_TD, K_TH, K_TH_R, K_TR, K_WELL,
    Loading, type PillTone, SearchBox, Segmented, SelectPill, StatusPill,
} from '@/frontend/components/candidates/page-kit';

/*
 * Hiring requests (owner 2026-11-17): Stages 1 and 2 of the Recruitment Module spec. One screen in two homes: the
 * manager's "Hiring requests" (their own requests and the ones waiting on them) and HR's "Requisitions" tracker inside
 * Recruitment (every request: status, age in days, who it waits on). The form is Stage 1; the drawer is Stage 2 for an
 * approver (approve with the in-plan tick, reject with reason, send back for change, put on hold) and the request's
 * history for everyone else. Nothing here decides anything by itself.
 * Owner 2026-11-20: "it is for the HR team to see who raised a requisition" / "it must be only for the logins": HR's
 * standalone tracker has no form; the recruitment workspace embeds request creation for logins the Tech team picked
 * (access.canRaise).
 * Owner 2026-11-21 ("go ahead with all"): the tracker filters by department, location and status and shows the
 * candidates in each approved role's pipeline; the form keeps what was typed through a page refresh (spec: "unsaved
 * form data survives a page refresh"); a department head sees their departments' requests here and may endorse them;
 * the raiser of a request on hold may confirm it is still needed (spec A24).
 */

const STATUS_TONE: Record<RequisitionStatus, PillTone> = { draft: 'grey', submitted: 'amber', on_hold: 'amber', sent_back: 'blue', approved: 'green', rejected: 'red', withdrawn: 'grey' };
const INPUT = `${K_FIELD} w-full`;
const lpa = (v: number | null) => (v === null ? '—' : `₹${(v / 100_000).toLocaleString('en-IN', { maximumFractionDigits: 1 })} LPA`);
/** The form keeps rupees per year as lakhs typed by the user ("6" = ₹6 LPA). */
const toLakhs = (v: number | null) => (v === null ? '' : String(v / 100_000));
const fromLakhs = (s: string): number | null => { const t = s.trim(); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? Math.round(n * 100_000) : null; };
const num = (s: string): number | null => { const t = s.trim(); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; };
/** Stage 2's SLA: 3 working days end to end. Over it, the row turns red. */
const SLA_DAYS = 3;
/** What the form had typed, kept in this browser until it is saved or cancelled. */
const draftKey = (orgId: string, id: string | null) => `hiring-request-form:${orgId}:${id ?? 'new'}`;
function readDraft(key: string): FormState | null {
    try {
        const raw = window.localStorage.getItem(key);
        const saved = raw ? (JSON.parse(raw) as { f?: Partial<FormState> }) : null;
        return saved?.f ? { ...EMPTY_FORM, ...saved.f } : null;
    } catch { return null; }
}
function writeDraft(key: string, f: FormState | null) {
    try {
        if (f) window.localStorage.setItem(key, JSON.stringify({ f, at: Date.now() }));
        else window.localStorage.removeItem(key);
    } catch { /* private window or storage blocked: the form still works, it just is not kept */ }
}

interface FormState {
    propertyId:string; managerId:string; industry:string | string[]; nomineeIds:string[];
    roleTitle: string; location: string; positions: string; requestType: 'new' | 'replacement'; replacingName: string;
    budgetMin: string; budgetMax: string; requiredSkills: string; goodToHaveSkills: string; jdText: string; minExperience: string; maxExperience: string; qualification: string | string[]; targetJoiningDate: string; justification: string; reportingManager: string;
    roleIsNew: boolean; internalMobility: '' | 'yes' | 'no'; requestedInPlan: '' | 'yes' | 'no'; removeJd: boolean;
}
const EMPTY_FORM: FormState = { propertyId:'',managerId:'',industry:'',nomineeIds:[], roleTitle: '', location: '', positions: '1', requestType: 'new', replacingName: '', budgetMin: '', budgetMax: '', requiredSkills: '', goodToHaveSkills: '', jdText: '', minExperience: '', maxExperience: '', qualification: '', targetJoiningDate: '', justification: '', reportingManager: '', roleIsNew: false, internalMobility: '', requestedInPlan: '', removeJd: false };
const toForm = (r: Requisition): FormState => ({
    propertyId:r.formDetails?.property?.id ?? '', managerId:r.formDetails?.manager?.id ?? '', industry:r.formDetails?.industries ?? r.formDetails?.industry ?? '',
    nomineeIds:r.formDetails?.nominees.map(p=>p.id) ?? [],
    roleTitle: r.roleTitle, location: r.location ?? '', positions: String(r.positions), requestType: r.requestType, replacingName: r.replacingName ?? '',
    budgetMin: toLakhs(r.budgetMinCtc), budgetMax: toLakhs(r.budgetMaxCtc), requiredSkills: r.requiredSkills.join(', '), minExperience: r.minExperienceYears === null ? '' : String(r.minExperienceYears),
    goodToHaveSkills: r.goodToHaveSkills?.join(', ') ?? '', jdText: r.jdText ?? '',
    maxExperience: r.maxExperienceYears == null ? '' : String(r.maxExperienceYears),
    qualification: r.formDetails?.qualifications ?? r.qualification ?? '', targetJoiningDate: r.targetJoiningDate ?? '', justification: r.justification ?? '', reportingManager: r.reportingManager ?? '',
    roleIsNew: r.roleIsNew, internalMobility: r.internalMobility === true ? 'yes' : r.internalMobility === false ? 'no' : '',
    requestedInPlan: r.requestedInPlan === true ? 'yes' : r.requestedInPlan === false ? 'no' : '', removeJd: false,
});
const selections = (value: string | string[]) => Array.isArray(value) ? value : value ? [value] : [];
const toBody = (f: FormState) => ({
    propertyId:f.propertyId || null, managerId:f.managerId || null, industries: selections(f.industry), nomineeIds:f.internalMobility==='yes' ? f.nomineeIds : [],
    roleTitle: f.roleTitle.trim(), location: f.location.trim() || null, positions: num(f.positions) ?? 1, requestType: f.requestType,
    replacingName: f.replacingName.trim() || null, budgetMinCtc: fromLakhs(f.budgetMin), budgetMaxCtc: fromLakhs(f.budgetMax),
    requiredSkills: f.requiredSkills.split(/[,\n]/).map(s => s.trim()).filter(Boolean), minExperienceYears: num(f.minExperience), maxExperienceYears: num(f.maxExperience), qualifications: selections(f.qualification),
    goodToHaveSkills: f.goodToHaveSkills.split(/[,\n]/).map(s => s.trim()).filter(Boolean),
    targetJoiningDate: f.targetJoiningDate || null, justification: f.justification.trim() || null, reportingManager: f.reportingManager.trim() || null,
    roleIsNew: f.roleIsNew, internalMobility: f.internalMobility === 'yes' ? true : f.internalMobility === 'no' ? false : null,
    requestedInPlan: f.requestedInPlan === '' ? null : f.requestedInPlan === 'yes', removeJd: f.removeJd,
});
/** The select's value for a role typed under "Others". */
const OTHER_ROLE = '__other__';

export default function RequisitionsView({ orgId, mode, refreshVersion = 0, allowCreate = false }: { orgId: string; mode: 'hr' | 'manager'; refreshVersion?: number; allowCreate?: boolean }) {
    const { notify, reportError } = useUi();
    const [state, setState] = useState<RequisitionListResponse | null>(null);
    const [nonce, setNonce] = useState(0);
    const [filter, setFilter] = useState<'open' | 'all' | 'mine'>('open');
    const [dept, setDept] = useState('');
    const [loc, setLoc] = useState('');
    const [status, setStatus] = useState<RequisitionStatus | ''>('');
    const [query, setQuery] = useState('');
    const [form, setForm] = useState<{ open: boolean; requisition: Requisition | null; editor?:RequisitionResponse["departmentEditor"] }>({ open: false, requisition: null });
    const [openId, setOpenId] = useState<string | null>(null);
    useEffect(() => {
        const id = new URLSearchParams(window.location.search).get('request');
        if (id) setOpenId(id);
    }, [orgId]);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<RequisitionListResponse>(`/api/recruitment/requisitions${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { if (res.noAccess) reportError(res); else notify(res.error, 'error'); setState({ requisitions: [], access: { seesAll: false, approverLevels: [], configured: false } }); return; }
            setState(res.data);
        });
        return () => ctrl.abort();
    }, [orgId, nonce, refreshVersion, notify, reportError]);
    const refresh = () => setNonce(n => n + 1);
    const access = state?.access;
    const all = state?.requisitions ?? [];
    // Owner 2026-11-24: a department head's requests are the ones waiting on them by name.
    const waitingOnMe = (r: Requisition) => (r.status === 'submitted' || r.status === 'on_hold') && !!access && r.raisedBy !== access.userId && r.currentLevel !== null
        && ((r.currentLevel === 'hod' || r.currentLevel === 'manager') ? r.currentApproverId === access.userId : (access.approverLevels.includes(r.currentLevel) || hrDirectorFallback(r,access.userId,access)));
    const norm = (v: string | null) => (v ?? '').trim().toLowerCase();
    const shown = all
        .filter(r => filter === 'all' ? true : filter === 'mine' ? waitingOnMe(r) : ['draft', 'submitted', 'on_hold', 'sent_back'].includes(r.status))
        .filter(r => (!dept || norm(r.department) === dept) && (!loc || norm(r.location) === loc) && (!status || r.status === status))
        .filter(r => !query.trim() || [r.roleTitle, r.requisitionNo, r.raisedByName, r.department, r.location].some(v => norm(v).includes(query.trim().toLowerCase())));
    const forMe = all.filter(waitingOnMe).length;
    const openCount = all.filter(r => ['draft', 'submitted', 'on_hold', 'sent_back'].includes(r.status)).length;
    const approvedCount = all.filter(r => r.status === 'approved').length;
    // The spec's tracker filters: department, location, status (the values the requests hold).
    const choices = (pick: (r: Requisition) => string | null) => {
        const seen = new Map<string, string>();
        for (const r of all) { const v = pick(r)?.trim(); if (v && !seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v); }
        return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    };
    const deptChoices = choices(r => r.department);
    const locChoices = choices(r => r.location);
    const statusChoices = [...new Set(all.map(r => r.status))];
    const headOf = access?.headOf ?? [];
    const priorities = [
        { label: 'Waiting on you', count: forMe, icon: ClipboardList, color: 'bg-amber-500/15 text-amber-800 dark:text-amber-300', selected: filter === 'mine', run: () => { setFilter('mine'); setStatus(''); } },
        { label: 'Requests in progress', count: openCount, icon: Hourglass, color: 'bg-primary/10 text-primary-dark', selected: filter === 'open', run: () => { setFilter('open'); setStatus(''); } },
        { label: 'Approved for hiring', count: approvedCount, icon: CircleCheck, color: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300', selected: status === 'approved', run: () => { setFilter('all'); setStatus('approved'); } },
    ];

    return (
        <div className="space-y-5">
            <RequisitionForm preview={state?.routePreview} routeIssue={state?.routeIssue} departmentEdit={!!form.editor} context={form.editor?.context ?? state?.formContext} planAutomatic={!!access?.headcountPlanEnabled} orgId={orgId} open={form.open} requisition={form.requisition} department={form.editor ? form.requisition?.department ?? null : state?.requesterDepartment ?? null} hierarchy={form.editor?.hierarchy.departments ?? state?.hierarchy?.departments ?? []} onClose={() => setForm(f => ({ ...f, open: false }))}
                onSaved={r => {
                    setForm({ open: false, requisition: null });
                    setState(current => current && ({ ...current, requisitions: [r, ...current.requisitions.filter(item => item.id !== r.id)] }));
                    window.dispatchEvent(new Event('hiring-permissions-changed'));
                    if (r.status === 'draft' || form.editor) setOpenId(r.id);
                    if (form.editor) refresh();
                }} />
            <RequisitionDrawer orgId={orgId} id={openId} onClose={() => setOpenId(null)} onChanged={saved => {
                if (saved) setState(current => current && ({ ...current, requisitions: current.requisitions.flatMap(item =>
                    item.id !== saved.requisition.id ? [item] : saved.visible ? [saved.requisition] : []) }));
                refresh();
            }}
                onEdit={(r,editor) => { setOpenId(null); setForm({ open: true, requisition: r,editor }); }} />

            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-medium text-text-secondary">{state ? `${all.length} ${all.length === 1 ? 'request' : 'requests'} · ${openCount} open · ${approvedCount} approved${forMe ? ` · ${forMe} waiting on you` : ''}` : 'Loading requests…'}</p>
                {(mode === 'manager' || allowCreate) && access?.canRaise && <button type="button" onClick={() => setForm({ open: true, requisition: null })} className={K_BTN_PRIMARY}><Plus className="h-4 w-4" aria-hidden />Raise a request</button>}
            </div>

            <div className="grid gap-3 sm:grid-cols-3" role="group" aria-label="Request priorities">
                {priorities.map(({ label, count, icon: Icon, color, selected, run }) => (
                    <button key={label} type="button" aria-pressed={selected} onClick={run} className={`${K_CARD} grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-3 px-4 py-3.5 text-left transition-colors hover:border-primary/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${selected ? 'border-primary/50 ring-1 ring-primary/25' : ''}`}>
                        <span className={`grid size-10 place-items-center rounded-xl ${color}`}><Icon className="size-5" aria-hidden /></span>
                        <span className="min-w-0"><strong className="block text-2xl leading-none tabular-nums text-text-primary">{state ? count : '—'}</strong><span className="mt-1 block text-sm leading-snug text-text-secondary">{label}</span></span>
                    </button>
                ))}
            </div>
            {forMe > 0 && <section className="recruitment-hero" aria-label="Approval inbox"><h2 className="text-lg font-semibold">Your approval inbox</h2><div className="mt-3 divide-y divide-border">{all.filter(waitingOnMe).slice(0, 4).map(r => <button type="button" key={r.id} onClick={() => setOpenId(r.id)} className="flex w-full flex-wrap items-center justify-between gap-2 py-3 text-left"><span><span className="block font-semibold">{r.roleTitle}</span><span className="text-sm text-text-secondary">{r.department} · {r.positions} seats · {r.ageDays} days waiting</span></span><span className="text-sm font-semibold text-primary">Review request</span></button>)}</div></section>}
            <details className={`${K_CARD} px-4 py-3`}><summary className="cursor-pointer text-sm font-semibold">Approval process & access</summary>
            <div className="mt-3 flex gap-x-3" aria-label="How hiring requests work">
                <Briefcase className="mt-0.5 hidden h-4 w-4 shrink-0 text-primary sm:block" aria-hidden />
                <div className="min-w-0 space-y-1 text-sm text-text-secondary">
                    <p>{mode === 'hr' ? 'Every request raised from the “Hiring requests” page in people’s sidebars: who raised it, where it stands and who it waits on. ' : ''}A request to hire goes to the requester’s reporting manager, then through the department’s configured reviews to the HR Head, and to the Director when the role is out of plan or above the CTC level. Approved, it becomes an open position. Nothing is approved by the system.</p>
                    {access && !access.configured && <p className="flex items-center gap-x-1.5 text-xs font-medium text-amber-800 dark:text-amber-300"><AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />The approvers are not set yet: ask the Tech team to set them in the Tech dashboard → HR Configs. Requests can be drafted but not submitted.</p>}
                    {mode === 'manager' && access && !access.canRaise && <p className="text-xs text-text-tertiary">{headOf.length ? 'You see the requests raised for the departments you head, and can endorse them. ' : 'You can follow your earlier requests here. '}Raising a new one is not switched on for your login: the Tech team decides who can.</p>}
                    {mode === 'manager' && access?.canRaise && headOf.length > 0 && <p className="text-xs text-text-tertiary">You also see the requests raised for the departments you head, and can endorse them.</p>}
                </div>
            </div>

            </details>
            <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Filter the requests">
                <SearchBox value={query} onChange={setQuery} placeholder="Search role, number or person" label="Search the requests" className="w-full sm:w-64" maxLength={80} />
                <Segmented label="Which requests" value={filter} onChange={setFilter}
                    options={[{ value: 'open', label: 'Open' }, { value: 'mine', label: forMe ? `Waiting on me · ${forMe}` : 'Waiting on me' }, { value: 'all', label: 'All' }]} />
                {all.length > 0 && <>
                    <SelectPill label="Department" value={dept} onChange={setDept} className="min-w-[150px]">
                        <option value="">All departments</option>
                        {deptChoices.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </SelectPill>
                    <SelectPill label="Location" value={loc} onChange={setLoc} className="min-w-[140px]">
                        <option value="">All locations</option>
                        {locChoices.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </SelectPill>
                    <SelectPill label="Status" value={status} onChange={v => setStatus(v as RequisitionStatus | '')} className="min-w-[130px]">
                        <option value="">Any status</option>
                        {statusChoices.map(st => <option key={st} value={st}>{REQUISITION_STATUS_LABELS[st]}</option>)}
                    </SelectPill>
                </>}
                {(dept || loc || status || query) && <button type="button" onClick={() => { setDept(''); setLoc(''); setStatus(''); setQuery(''); }} className={K_BTN_GHOST}>Clear</button>}
            </div>

            <section className={`${K_CARD} overflow-hidden`} aria-label={mode === 'hr' ? 'Requisition tracker' : 'My requests'}>
                {!state ? (
                    <div className="px-4"><Loading /></div>
                ) : shown.length === 0 ? (
                    <EmptyBlock icon={ClipboardList} title={all.length ? 'Nothing here' : 'No hiring requests yet'}>{all.length ? 'Try another filter.' : 'Submitted hiring requests appear here.'}</EmptyBlock>
                ) : (
                    <>
                    <ul className="divide-y divide-border md:hidden" aria-label="Hiring requests">
                        {shown.map(r => <li key={r.id} className="px-4 py-4">
                            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{r.roleTitle}</h3><StatusPill tone={STATUS_TONE[r.status]}>{REQUISITION_STATUS_LABELS[r.status]}</StatusPill></div>
                            <p className="mt-2 text-sm text-text-secondary">{r.department} · {r.location} · {r.positions} seats</p>
                            <p className="mt-2 text-sm text-text-secondary">{r.currentLevel ? `Waiting on ${r.currentApproverName ?? APPROVAL_LEVEL_LABELS[r.currentLevel]}` : r.status === 'sent_back' ? 'Pending with '+(r.raisedByName ?? 'requester') : 'No pending approval'} · {r.ageDays} days</p>
                            <button type="button" className={`${waitingOnMe(r) ? K_BTN_PRIMARY : K_BTN} mt-3`} onClick={() => setOpenId(r.id)}>{waitingOnMe(r) ? 'Review request' : 'Open request'}</button>
                        </li>)}
                    </ul>
                    <div className={`hidden md:block ${K_TABLE_WRAP}`}>
                        <table className={`${K_TABLE} min-w-[820px]`}>
                            <thead>
                                <tr>
                                    <th scope="col" className={K_TH}>Role</th>
                                    <th scope="col" className={K_TH}>Status</th>
                                    <th scope="col" className={K_TH}>Waiting on</th>
                                    <th scope="col" className={K_TH_R}>In pipeline</th>
                                    <th scope="col" className={K_TH_R}>Working days</th>
                                    <th scope="col" className={K_TH}><span className="sr-only">Action</span></th>
                                </tr>
                            </thead>
                            <tbody>
                                {shown.map(r => {
                                    const late = r.approvalOverdue ?? (r.status === 'submitted' && r.ageDays >= (r.approvalSlaDays ?? SLA_DAYS));
                                    const mine = waitingOnMe(r);
                                    return (
                                        <tr key={r.id} className={K_TR}>
                                            <td className={`${K_TD} max-w-[360px]`}>
                                                <button type="button" onClick={() => setOpenId(r.id)} className="block max-w-full rounded text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                                                    <span className="flex flex-wrap items-center gap-x-2">
                                                        <span className="font-semibold text-text-primary hover:underline">{r.roleTitle}</span>
                                                        {r.requisitionNo && <span className="text-xs tabular-nums text-text-tertiary">{r.requisitionNo}</span>}
                                                    </span>
                                                    <span className="mt-0.5 block truncate text-xs text-text-tertiary">
                                                        {[r.department, r.location, `${r.positions} ${r.positions === 1 ? 'position' : 'positions'}`, r.budgetMaxCtc !== null ? `${lpa(r.budgetMinCtc)} to ${lpa(r.budgetMaxCtc)}` : null, mode === 'hr' ? `by ${r.raisedByName ?? '—'}` : null].filter(Boolean).join(' · ')}
                                                    </span>
                                                </button>
                                            </td>
                                            <td className={K_TD}>
                                                <span className="flex flex-wrap items-center gap-1.5">
                                                    <StatusPill tone={STATUS_TONE[r.status]}>{REQUISITION_STATUS_LABELS[r.status]}</StatusPill>
                                                    {r.status === 'approved' && r.fulfilmentStatus === 'filled' && <StatusPill tone="green">Filled</StatusPill>}
                                                    {r.status === 'approved' && r.fulfilmentStatus === 'reopened' && <StatusPill tone="amber">Reopened</StatusPill>}
                                                    {mine && <StatusPill tone="teal">Your decision</StatusPill>}
                                                    {(r.endorsedBy?.length ?? 0) > 0 && <StatusPill tone="green">Endorsed</StatusPill>}
                                                </span>
                                            </td>
                                            <td className={`${K_TD} max-w-[200px]`}>
                                                <p className="truncate font-medium text-text-primary">{r.currentLevel ? `${r.currentApproverName ?? APPROVAL_LEVEL_LABELS[r.currentLevel]}` : <span className="font-normal text-text-tertiary">{r.status === 'sent_back' ? r.raisedByName ?? 'Requester' : '—'}</span>}</p>
                                                {r.currentLevel && <p className="truncate text-xs text-text-tertiary" title={r.needsDirector ? 'Out of plan or above the CTC level' : undefined}>{APPROVAL_LEVEL_LABELS[r.currentLevel]}{r.needsDirector ? ' · out of plan or above the CTC level' : ''}</p>}
                                            </td>
                                            <td className={`${K_TD} text-right font-medium tabular-nums text-text-primary`} title={r.positionId ? 'Candidates in the position opened from this request' : 'Counted once the request is approved and its position opens'}>{r.pipelineCount ?? <span className="font-normal text-text-tertiary">—</span>}</td>
                                            <td className={`${K_TD} whitespace-nowrap text-right font-medium tabular-nums ${late ? 'text-red-700 dark:text-red-400' : 'text-text-primary'}`}>
                                                {r.submittedAt ? <>{r.ageDays} <span className="text-xs font-normal text-text-tertiary">{r.ageDays === 1 ? 'day' : 'days'}{r.status === 'submitted' || r.status === 'on_hold' ? '' : ' taken'}</span></> : <span className="font-normal text-text-tertiary">{r.status === 'sent_back' ? r.raisedByName ?? 'Requester' : '—'}</span>}
                                            </td>
                                            <td className={`${K_TD} text-right`}>
                                                <button type="button" onClick={() => setOpenId(r.id)} className={mine ? K_BTN_PRIMARY : K_BTN} aria-label={`${mine ? 'Decide on' : 'Open'} ${r.roleTitle}`}>{mine ? 'Decide' : 'Open'}</button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    </>
                )}
            </section>
        </div>
    );
}

/** Stage 1: the requisition form. Save as draft, or submit for approval. */
function RequisitionForm({ preview, routeIssue, departmentEdit, context, planAutomatic, orgId, open, requisition, department, hierarchy, onClose, onSaved }: { preview?: import("@/backend/lib/candidates/types").ApprovalRoute; routeIssue?: string | null; departmentEdit:boolean; context?: FormContext; planAutomatic: boolean; orgId: string; open: boolean; requisition: Requisition | null; department: string | null; hierarchy: { department: string; designations: string[] }[]; onClose: () => void; onSaved: (r: Requisition) => void }) {
    const { notify, reportError } = useUi();
    const [f, setF] = useState<FormState>(EMPTY_FORM);
    const [jd, setJd] = useState<File | null>(null);
    const pdfRequest = useRef<AbortController | null>(null);
    const [readingPdf, setReadingPdf] = useState(false);
    useEffect(() => { if (!open) { pdfRequest.current?.abort(); setReadingPdf(false); } return () => pdfRequest.current?.abort(); }, [open]);
    async function attachPdf(file: File) {
        pdfRequest.current?.abort();
        setReadingPdf(false);
        setJd(file);
        set('removeJd', false);
        if (f.jdText.trim()) return;
        const controller = new AbortController();
        pdfRequest.current = controller;
        setReadingPdf(true);
        const payload = new FormData();
        payload.set('jd', file);
        const res = await api<{text:string}>('/api/recruitment/requisitions/read-jd' + qs({orgId, id:requisition?.id}), {method:'POST',form:payload,signal:controller.signal});
        if (controller.signal.aborted) return;
        setReadingPdf(false);
        if (res.ok && res.data.text) setF(current => current.jdText.trim() ? current : {...current,jdText:res.data.text});
        else notify(res.ok ? 'No readable text in this PDF. Paste the job description before submitting.' : res.error, 'error');
    }
    const [busy, setBusy] = useState<'draft' | 'submit' | null>(null);
    const [restored, setRestored] = useState(false);
    const [seenOpen, setSeenOpen] = useState(open);
    const key = draftKey(orgId, requisition?.id ? requisition.id + (departmentEdit ? '-review-'+requisition.updatedAt : '') : null);
    const base = requisition ? toForm(requisition) : EMPTY_FORM;
    if (open !== seenOpen) {
        setSeenOpen(open);
        setJd(null);
        if (open) {
            // Owner 2026-11-21 (spec): what was typed before a refresh, or before the form was closed without Cancel, comes back.
            const kept = readDraft(key);
            const differs = !!kept && JSON.stringify(kept) !== JSON.stringify(base);
            setF(differs && kept ? kept : base);
            setRestored(differs);
        }
    }
    useEffect(() => {
        if (!open) return;
        writeDraft(key, JSON.stringify(f) === JSON.stringify(base) ? null : f);
        // base is derived from requisition, which the key already names.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, f, key]);
    const discardTyped = () => { writeDraft(key, null); setRestored(false); setF(base); setJd(null); };
    const cancel = () => { if (busy) return; writeDraft(key, null); setRestored(false); onClose(); };
    const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF(s => ({ ...s, [k]: v }));
    const editing = !!requisition;
    // Owner 2026-11-24: department and role come from the company hierarchy; a new role goes under "Others".
    const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    const deptEntry = department ? hierarchy.find(d => sameText(d.department, department)) ?? null : null;
    const designations = deptEntry?.designations ?? [];
    // A role saved before the list existed (or not in it) shows as "Others", with its title kept.
    const roleIsOther = f.roleIsNew || (!!f.roleTitle.trim() && designations.length > 0 && !designations.some(d => sameText(d, f.roleTitle)));
    const pickRole = (value: string) => setF(s => (value === OTHER_ROLE ? { ...s, roleIsNew: true, roleTitle: s.roleIsNew ? s.roleTitle : '' } : { ...s, roleIsNew: false, roleTitle: value }));
    const settings = context?.settings ?? defaultForm;
    const options = new Map(settings.fields.map(rule=>[rule.key,rule]));
    const sites = context?.sites ?? [];
    const citySites = sites.filter(site=>site.city===f.location);
    const visible = (key:FieldKey) => options.get(key)?.visible;
    const bodyValues = toBody(f);
    const missing = missingFields(settings, {
        ...f, department, location:citySites.length ? f.location : null, property:citySites.find(p=>p.id===f.propertyId), reportingManager:context?.managers.find(p=>p.id===f.managerId),
        experience:f.minExperience.trim() && f.maxExperience.trim(), jd:jd || f.jdText.trim() || (!f.removeJd && requisition?.jdFileName) || null,
        requestedInPlan:f.requestedInPlan || null, internalMobility:f.internalMobility ? f.internalMobility === 'yes' : null,
        nominees:(context?.nominees ?? []).filter(p=>f.nomineeIds.includes(p.id)), requiredSkills:bodyValues.requiredSkills, goodToHaveSkills:bodyValues.goodToHaveSkills,
        qualification:selections(f.qualification).filter(v => settings.qualification.includes(v)), industry:selections(f.industry).filter(v => settings.industry.includes(v)),
    },planAutomatic);
    if (routeIssue) missing.push(routeIssue);
    const canSubmit = !!context && missing.length === 0 && (!jd || !!f.jdText.trim());

    const save = async (submit: boolean) => {
        if (!department || !f.roleTitle.trim() || busy) return;
        const body = { ...toBody(f), qualification: selections(f.qualification).join(', '), orgId, department, roleIsNew: roleIsOther, submit:departmentEdit ? false : submit, ...(departmentEdit && {action:"department_edit", expectedUpdatedAt:requisition?.updatedAt}),
            jdText: jd || f.removeJd || f.jdText !== (requisition?.jdText ?? '') ? f.jdText.trim() || null : undefined };
        if (body.budgetMinCtc !== null && body.budgetMaxCtc !== null && body.budgetMinCtc > body.budgetMaxCtc) { notify("The budget band's minimum is above its maximum.", 'error'); return; }
        if (body.minExperienceYears !== null && body.maxExperienceYears !== null && body.minExperienceYears > body.maxExperienceYears) { notify('Maximum experience must be at least the minimum.', 'error'); return; }
        const payload = jd ? new FormData() : null;
        payload?.set('fields', JSON.stringify(body));
        if (jd) payload?.set('jd', jd);
        setBusy(submit ? 'submit' : 'draft');
        const path = requisition ? `/api/recruitment/requisitions/${encodeURIComponent(requisition.id)}` : '/api/recruitment/requisitions';
        const res = await api<{ requisition: Requisition }>(path, { method: editing ? 'PATCH' : 'POST', ...(payload ? { form: payload } : { json: body }) });
        setBusy(null);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        writeDraft(key, null);
        setRestored(false);
        notify(departmentEdit ? 'Department changes saved' : submit ? `${res.data.requisition.requisitionNo} submitted to the ${res.data.requisition.currentLevel ? APPROVAL_LEVEL_LABELS[res.data.requisition.currentLevel] : 'approvers'}` : 'Saved as a draft', 'success');
        onSaved(res.data.requisition);
    };

    const [generating, setGenerating] = useState(false);
    async function generateJd() {
        if (generating || !f.roleTitle.trim()) return;
        setGenerating(true);
        const draft = f.jdText;
        const res = await api<{ jdText: string }>('/api/recruitment/requisitions/generate-jd', { json: { ...toBody(f), qualification: selections(f.qualification).join(', '), orgId, department } });
        setGenerating(false);
        if (res.ok) {
            setF(s => s.jdText === draft ? { ...s, jdText: res.data.jdText } : s);
            notify('JD draft generated. Review it before submitting.', 'success');
        } else if (res.noAccess) reportError(res);
        else notify(res.error, 'error');
    }

    if (!open) return null;
    // Revamp (owner 2026-11-30): small uppercase labels over 10 px fields, the requirement block on a light well.
    const field = (label: string, id: string, input: React.ReactNode, hint?: string) => (
        <div className="min-w-0">
            <label htmlFor={id} className={K_FORM_LABEL}>{label}{hint ? <span className="font-medium normal-case tracking-normal text-text-tertiary"> · {hint}</span> : null}</label>
            <div className="mt-1.5">{input}</div>
        </div>
    );
    const label = (key:FieldKey) => (options.get(key)?.label ?? key) + (options.get(key)?.required ? ' *' : '');
    const checkboxes = (key: 'qualification' | 'industry', id: string) => {
        const selected = selections(f[key]);
        return field(label(key), id, <details className="relative">
            <summary id={id} className={`${INPUT} cursor-pointer h-auto`} aria-label={label(key)}>
                {selected.join(', ') || `Select ${options.get(key)?.label.toLowerCase()}…`}
            </summary>
            <div role="group" aria-label={label(key)} className="max-h-52 overflow-y-auto rounded-lg border border-border bg-surface p-2">
                {[...new Set([...settings[key], ...selected])].map(value => <label key={value} className="flex cursor-pointer items-center gap-2 p-2 text-sm">
                    <input type="checkbox" checked={selected.includes(value)} onChange={e =>
                        set(key, e.target.checked ? [...selected, value] : selected.filter(v => v !== value))} />
                    {value}{!settings[key].includes(value) && ' (no longer available)'}
                </label>)}
            </div>
        </details>);
    };
    const select = (key:FieldKey, id:string, value:string, choices:{id:string;name:string}[], change:(value:string)=>void, disabled=false) =>
        field(label(key),id,<select id={id} className={INPUT} value={value} disabled={disabled} onChange={e=>change(e.target.value)}>
            <option value="">Select {options.get(key)?.label.toLowerCase()}…</option>
            {choices.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select>);
    const strings = (list:string[]) => list.map(name=>({id:name,name}));

    const controls: Record<FieldKey,React.ReactNode> = {
        department:field(label('department'), 'req-dept', <input id="req-dept" value={department ?? ''} placeholder="No department assigned" readOnly className={`${INPUT} bg-surface-elevated`} />, 'from your employee profile'),
        roleTitle:<>{field(label('roleTitle'), 'req-role', designations.length ? (
                        <select id="req-role" value={roleIsOther ? OTHER_ROLE : (designations.find(d => sameText(d, f.roleTitle)) ?? '')} onChange={e => pickRole(e.target.value)} className={INPUT} autoFocus>
                            <option value="">Pick the role…</option>
                            {designations.map(d => <option key={d} value={d}>{d}</option>)}
                            <option value={OTHER_ROLE}>Others (a new designation)…</option>
                        </select>
                    ) : <input id="req-role" value={f.roleTitle} onChange={e => setF(s => ({ ...s, roleTitle: e.target.value, roleIsNew: true }))} maxLength={120} disabled={!department} placeholder="Type the role" className={INPUT} autoFocus />)}
                    {designations.length > 0 && roleIsOther && field('New designation', 'req-role-new', <input id="req-role-new" value={f.roleTitle} onChange={e => set('roleTitle', e.target.value)} maxLength={120} placeholder="e.g. Community Lead" className={INPUT} />, 'HR reviews this title')}</>,
        location:select('location','req-loc',f.location,strings([...new Set(sites.map(p=>p.city))].sort()),city=>setF(prev=>({...prev,location:city,propertyId:''}))),
        property:visible('location') && select('property','req-property',f.propertyId,citySites,id=>set('propertyId',id),!f.location),
        reportingManager:select('reportingManager','req-rm',f.managerId,context?.managers ?? [],id=>set('managerId',id)),
        qualification:checkboxes('qualification','req-qual'),
        industry:checkboxes('industry','req-industry'),
        positions:field(label('positions'), 'req-n', <input id="req-n" type="number" min={1} max={500} value={f.positions} onChange={e => set('positions', e.target.value)} className={INPUT} />),
        requestType:field(label('requestType'), 'req-type', (
                        <select id="req-type" value={f.requestType} onChange={e => set('requestType', e.target.value as 'new' | 'replacement')} className={INPUT}>
                            <option value="new">New position</option>
                            <option value="replacement">Replacement</option>
                        </select>
                    )),
        replacingName:visible('requestType') && f.requestType === 'replacement' && field(label('replacingName'), 'req-rep', <input id="req-rep" value={f.replacingName} onChange={e => set('replacingName', e.target.value)} maxLength={120} className={INPUT} />),
        budgetMin:field(label('budgetMin'), 'req-bmin', <input id="req-bmin" type="number" min={0} step={0.5} value={f.budgetMin} onChange={e => set('budgetMin', e.target.value)} placeholder="e.g. 4" className={INPUT} />, 'LPA, CTC'),
        budgetMax:field(label('budgetMax'), 'req-bmax', <input id="req-bmax" type="number" min={0} step={0.5} value={f.budgetMax} onChange={e => set('budgetMax', e.target.value)} placeholder="e.g. 6" className={INPUT} />, 'LPA, CTC'),
        requiredSkills:field(label('requiredSkills'), 'req-skills', <input id="req-skills" value={f.requiredSkills} onChange={e => set('requiredSkills', e.target.value)} placeholder="MEP, BMS, HVAC" className={INPUT} />, 'comma-separated'),
        goodToHaveSkills:field(label('goodToHaveSkills'), 'req-preferred-skills', <input id="req-preferred-skills" value={f.goodToHaveSkills} onChange={e => set('goodToHaveSkills', e.target.value)} placeholder="Excel, vendor management" className={INPUT} />, 'comma-separated'),
        targetJoiningDate:field(label('targetJoiningDate'), 'req-date', <input id="req-date" type="date" value={f.targetJoiningDate} onChange={e => set('targetJoiningDate', e.target.value)} className={INPUT} />),
        justification:field(label('justification'), 'req-why', <textarea id="req-why" rows={4} value={f.justification} onChange={e => set('justification', e.target.value)} maxLength={4000} placeholder="Why the role is needed now: the work, the site, what happens without it" className={`${K_AREA} min-h-[100px]`} />),
        requestedInPlan:planAutomatic ? <p className="text-sm text-text-secondary">Plan status is calculated from the headcount plan.</p> : field(label('requestedInPlan'), 'req-plan', <select id="req-plan" value={f.requestedInPlan} onChange={e => set('requestedInPlan', e.target.value as FormState['requestedInPlan'])} className={INPUT}><option value="">Choose plan status…</option><option value="yes">In plan</option><option value="no">Out of plan</option></select>),
        internalMobility:field(label('internalMobility'), 'req-mobility', (
                    <select id="req-mobility" value={f.internalMobility} onChange={e => set('internalMobility', e.target.value as FormState['internalMobility'])} className={`${INPUT} sm:max-w-md`}>
                        <option value="">Could someone already in the company fill it?</option>
                        <option value="yes">Yes: someone internal may be eligible</option>
                        <option value="no">No: hire from outside</option>
                    </select>
                )),
        experience:<fieldset className="grid min-w-0 grid-cols-2 gap-2"><legend className={K_LABEL}>{label('experience')}</legend>
                        {field('Minimum', 'req-exp', <input id="req-exp" type="number" min={0} max={50} step={0.5} value={f.minExperience} onChange={e => set('minExperience', e.target.value)} placeholder="0" className={INPUT} />)}
                        {field('Maximum', 'req-exp-max', <input id="req-exp-max" type="number" min={0} max={50} step={0.5} value={f.maxExperience} onChange={e => set('maxExperience', e.target.value)} placeholder="1" className={INPUT} />)}
                    </fieldset>,
        jd:<div className="space-y-3">{field(label('jd'), 'req-jd-text', <textarea id="req-jd-text" value={f.jdText} onChange={e => set('jdText', e.target.value)} placeholder="Paste a job description here" maxLength={20000} rows={8} className={K_AREA} />)}
                    <button type="button" className={K_BTN} disabled={!!busy || readingPdf || generating || !f.roleTitle.trim()} onClick={() => void generateJd()}>{generating ? 'Generating JD…' : 'Generate JD with AI'}</button>
                    <div className="rounded-2xl border border-dashed border-primary/40 bg-surface px-4 py-3.5">
                    <label htmlFor="req-jd" className="flex items-center gap-2 text-sm font-semibold"><FileText className="size-4 text-primary" aria-hidden />Job description PDF</label>
                    <p className="mt-1 text-xs text-text-secondary">Candidates are matched using the JD text above. Attaching a PDF fills an empty text box. You can edit it before submitting.</p>
                    <input id="req-jd" type="file" accept=".pdf,application/pdf" disabled={!!busy} className="mt-2 block w-full min-w-0 text-sm file:mr-3 file:rounded-[10px] file:border file:border-border file:bg-surface file:px-3 file:py-2 file:font-semibold file:text-text-primary" onChange={e => {
                        const selected = e.target.files?.[0];
                        e.target.value = '';
                        if (!selected) return;
                        if (selected.size > MAX_REQUISITION_JD_BYTES || !/\.pdf$/i.test(selected.name)) { notify('Choose a PDF up to 4 MB.', 'error'); return; }
                        void attachPdf(selected);
                    }} />
                    {readingPdf && <p role="status">Reading the PDF…</p>}
                    {(jd || (!f.removeJd && requisition?.jdFileName)) && <div className="mt-2 flex flex-wrap items-center gap-2"><span className="min-w-0 break-all text-sm">{jd?.name ?? requisition?.jdFileName}</span><button type="button" className={K_BTN_GHOST} disabled={!!busy} onClick={() => { pdfRequest.current?.abort(); setReadingPdf(false); setJd(null); set('removeJd', true); }}>Remove PDF</button></div>}
                </div></div>,
        nominees:visible('internalMobility') && f.internalMobility==='yes' && <fieldset className="rounded-xl border border-border p-3"><legend className={K_FORM_LABEL}>{label('nominees')}</legend>
            <div className="grid max-h-48 gap-1 overflow-auto sm:grid-cols-2">{context?.nominees.map(p=><label key={p.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-elevated">
                <input type="checkbox" checked={f.nomineeIds.includes(p.id)} onChange={e=>set('nomineeIds',e.target.checked?[...f.nomineeIds,p.id]:f.nomineeIds.filter(id=>id!==p.id))}/>{p.name}</label>)}</div>
            {!context?.nominees.length && <p className="text-sm">No active employees in this department.</p>}</fieldset>,
    };
    return (
        <Dialog open={open} onClose={() => { if (!busy && !generating) onClose(); }} labelId="req-form-title" size="xl"
            title={editing ? `Edit request${requisition.requisitionNo ? ` · ${requisition.requisitionNo}` : ''}` : 'Raise a hiring request'}
            description="Reviewed by your reporting manager, then HR. The Director reviews budget exceptions."
            footer={<>
                {!canSubmit && <p role="status" className="self-center text-xs leading-snug text-text-secondary sm:mr-auto sm:max-w-[24rem]">To submit, still needed: {missing.join(', ')}.</p>}
                <button type="button" onClick={cancel} disabled={!!busy || readingPdf || generating} className={K_BTN_GHOST}>Cancel</button>
                {!departmentEdit && <button type="button" onClick={() => void save(false)} disabled={!!busy || readingPdf || generating || !department || !f.roleTitle.trim()} className={K_BTN}>{busy === 'draft' && <Spinner />}Save as draft</button>}
                <button type="button" onClick={() => void save(true)} disabled={!!busy || readingPdf || generating || !canSubmit} className={K_BTN_PRIMARY} title={canSubmit ? undefined : `Still needed: ${missing.join(', ')}`}>{busy === 'submit' ? <Spinner /> : <Send className="h-4 w-4" />}{departmentEdit ? "Save changes" : "Submit for approval"}</button>
            </>}
        >
            <div className="space-y-5">
                {preview && <ApprovalRoutePreview route={preview} />}
                {!department && <p role="alert" className="rounded-xl bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">Your employee profile needs an assigned department. Ask the Tech team or HR to update it.</p>}
                {restored && (
                    <p role="status" className="flex flex-wrap items-center gap-x-2 rounded-xl bg-primary/[.06] px-3 py-2 text-sm text-text-primary ring-1 ring-inset ring-primary/20">
                        Brought back what you typed before. Nothing is sent until you save or submit.
                        <button type="button" onClick={discardTyped} className="rounded font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">Start over</button>
                    </p>
                )}
                {editing && !requisition?.formDetails && (requisition?.location || requisition?.reportingManager) && <p className={K_WELL + ' p-3 text-sm'}>Previously saved location: {requisition?.location || '—'} · Reporting manager: {requisition?.reportingManager || '—'}. Select the current directory entries below.</p>}
                {sections.map((title,i) => {
                    const fields = settings.fields.filter(rule => rule.visible && sectionKeys[i].includes(rule.key) && controls[rule.key]);
                    return fields.length > 0 && <FormGroup key={title} step={i+1} title={title}><div className="grid gap-4 sm:grid-cols-2">
                        {fields.map(rule => <div key={rule.key} className={['jd','nominees','justification'].includes(rule.key) ? 'sm:col-span-2' : 'min-w-0'}>{controls[rule.key]}</div>)}
                    </div></FormGroup>;
                })}
            </div>
        </Dialog>
    );
}

function ApprovalProgress({ request, approvals }: { request: Requisition; approvals: RequisitionResponse['approvals'] }) {
    const steps = requisitionProgress(request, approvals);
    const stopped = ['rejected', 'sent_back', 'withdrawn'].includes(request.status);
    return <section className={`${K_CARD_BASE} p-4`} aria-label="Approval progress">
        <h3 className="mb-3 font-semibold">Approval progress</h3>
        <ol className="flex flex-wrap gap-2">
            <li className="rounded-lg border p-2 text-sm"><strong>{request.raisedByName}</strong><br />Requester · {request.status === 'draft' ? 'Draft' : 'Submitted'}</li>
            {steps.map(step => <li key={step.level} aria-current={step.current ? 'step' : undefined}
                className={`flex-1 min-w-32 rounded-lg border-t-4 p-2 text-sm ${step.current ? 'border-primary bg-primary/10' : step.status === 'Approved' ? 'border-green-600 bg-surface-elevated' : 'border-border bg-surface-elevated'}`}>
                <strong>{step.name}</strong><br />{APPROVAL_LEVEL_LABELS[step.level]} · {step.status}
            </li>)}
        </ol>
        {request.currentLevel==='director' && request.status==='submitted' && <p className="mt-2 text-sm text-text-secondary">
            Either configured Director can approve. {directorDecisionOverdue(request.status,request.currentLevel,request.levelEnteredAt) ? 'The HR Head or backup can also approve now.' : 'The HR Head or backup can approve after 48 hours.'}</p>}
        {request.status === 'sent_back' && <p>Returned to {request.raisedByName} for changes.</p>}
        {(stopped || request.status === 'on_hold') && <p>{request.holdReason && request.status === 'on_hold' ? request.holdReason : request.decisionReason}</p>}
    </section>;
}

/** One request: the details, the history, and (for its approver) the decision. */
type SavedDecision = { requisition: Requisition; visible: boolean };
export function RequisitionDrawer({ orgId, id, onClose, onChanged, onEdit, initialDecision = null }: { orgId: string; id: string | null; onClose: () => void; onChanged: (saved?: SavedDecision) => void; onEdit?: (r: Requisition, editor?: RequisitionResponse["departmentEditor"]) => void; initialDecision?: RequisitionDecision | null }) {
    const { notify, reportError } = useUi();
    const [state, setState] = useState<RequisitionResponse | null>(null);
    const activeId = useRef(id);
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        activeId.current = id;
        if (!id) return;
        const ctrl = new AbortController();
        void api<RequisitionResponse>(`/api/recruitment/requisitions/${encodeURIComponent(id)}${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
            setState(res.data);
        });
        return () => ctrl.abort();
    }, [id, orgId, nonce, notify, reportError]);
    const s = state && state.requisition.id === id ? state : null;
    const r = s?.requisition ?? null;
    useEffect(() => {
        if (r?.currentLevel !== 'director' || r.status !== 'submitted' || !r.levelEnteredAt || s?.canDecide || !s?.access.approverLevels.includes('hr_head')) return;
        const remaining = Date.parse(r.levelEnteredAt) + 48 * 3_600_000 - Date.now();
        if (remaining <= 0) return;
        const timer = setTimeout(() => setNonce(n => n + 1), remaining + 100);
        return () => clearTimeout(timer);
    }, [r,s]);
    const [busy, setBusy] = useState(false);
    const [decision, setDecision] = useState<RequisitionDecision | null>(initialDecision);
    const [reason, setReason] = useState('');
    const [reviewedInPlan, setInPlan] = useState<boolean | null>(null);
    const inPlan = r?.headcountCheck?.inPlan ?? reviewedInPlan ?? r?.requestedInPlan ?? null;
    const [confirmWithdraw, setConfirmWithdraw] = useState(false);
    const [endorseNote, setEndorseNote] = useState('');
    const [seenId, setSeenId] = useState(id);
    if (seenId !== id) { setSeenId(id); setDecision(null); setReason(''); setInPlan(null); setConfirmWithdraw(false); setEndorseNote(''); }

    const act = async (path: string, json: Record<string, unknown>, done: string) => {
        if (!r) return;
        setBusy(true);
        const deciding = path.endsWith('/decide');
        const res = await api<SavedDecision>(path, { method: deciding ? 'POST' : 'PATCH', json: { orgId, ...json } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        const next = res.data.requisition;
        notify(deciding && json.decision === 'approve' && next.currentLevel
            ? `Approved. Waiting on ${next.currentApproverName || APPROVAL_LEVEL_LABELS[next.currentLevel]}.` : done, 'success');
        if (activeId.current === r.id) {
            setDecision(null); setReason(''); setInPlan(null); setConfirmWithdraw(false); setEndorseNote('');
            if (deciding) { setState(null); onClose(); }
            else setNonce(n => n + 1);
        }
        window.dispatchEvent(new Event('hiring-permissions-changed'));
        onChanged(deciding ? res.data : undefined);
    };
    // Takes the decision directly when given (Resume sends at once; reading it back from state in the same click would
    // still see the previous render's null and do nothing).
    // Owner 2026-11-24: the HR Head deciding at the department head's level (after 48 h) decides as the HR Head.
    const lateDirectorApproval = !!(r && s && hrDirectorFallback(r,s.access.userId,s.access));
    const actingLevel = r?.currentLevel === 'hod' && s && r.currentApproverId !== s.access.userId ? 'hr_head' : r?.currentLevel ?? null;
    const decide = (chosen: RequisitionDecision | null = decision) => {
        if (!r || !chosen) return;
        const needsReason = chosen === 'reject' || chosen === 'send_back' || chosen === 'hold';
        if (needsReason && !reason.trim()) { notify(chosen === 'reject' ? 'Give the reason for rejecting.' : chosen === 'hold' ? 'Give the reason for putting it on hold.' : 'Say what needs to change.', 'error'); return; }
        if (chosen === 'approve' && actingLevel === 'hr_head' && inPlan === null) { notify('Tick whether the role is in the approved plan.', 'error'); return; }
        const label = { approve: 'Approved', reject: 'Rejected', send_back: 'Sent back for changes', hold: 'Put on hold', resume: 'Resumed' }[chosen];
        void act(`/api/recruitment/requisitions/${encodeURIComponent(r.id)}/decide`, { decision: chosen, expectedLevel:r.currentLevel, expectedUpdatedAt:r.updatedAt, reason: reason.trim() || undefined, ...(chosen === 'approve' && actingLevel === 'hr_head' ? { inPlan } : {}) }, label);
    };

    // Revamp (owner 2026-11-30): the four facts everyone looks for first sit as tiles under the title; the rest list below.
    const tiles: [string, string][] = r ? ([
        ['Department', r.department],
        ['Positions', `${r.positions} · ${r.requestType === 'replacement' ? `replacement for ${r.replacingName ?? '—'}` : 'new'}`],
        ['Budget (CTC)', r.budgetMaxCtc !== null || r.budgetMinCtc !== null ? `${lpa(r.budgetMinCtc)} to ${lpa(r.budgetMaxCtc)}` : null],
        ['Raised by', `${r.raisedByName ?? '—'}${r.submittedAt ? `, ${formatDate(r.submittedAt)}` : ''}`],
    ] as [string, string | null][]).filter((t): t is [string, string] => !!t[1]) : [];
    const rows: [string, React.ReactNode][] = r ? [
        ['Location', r.location],
        ['Required skills', r.requiredSkills.join(', ')], ['Experience', experienceText(r.minExperienceYears, r.maxExperienceYears)],
        ['Job description PDF', r.jdFileName && <a className="break-all font-semibold text-primary underline" href={`/api/recruitment/requisitions/${r.id}${qs({ orgId, jd: true })}`}>{r.jdFileName}</a>],
        ['Job description', r.jdText && <details><summary className="cursor-pointer font-semibold text-primary">Read job description</summary><p className="mt-2 whitespace-pre-wrap break-words">{r.jdText}</p></details>],
        ['Good-to-have skills', r.goodToHaveSkills?.join(', ')],
        ['Property', r.formDetails?.property?.name], ['Industry experience', r.formDetails?.industry], ['Internal nominees', r.formDetails?.nominees.map(p=>p.name).join(', ')], ['Qualification', r.qualification], ['Target joining', r.targetJoiningDate ? formatDate(r.targetJoiningDate) : null], ['Reporting manager', r.reportingManager],
        ['Internal mobility', r.internalMobility === true ? 'Yes: someone internal may be eligible' : r.internalMobility === false ? 'No: hire from outside' : null],
        ...(r.roleIsNew ? [['New designation', <StatusPill key="new" tone="amber">Raised under “Others”</StatusPill>] as [string, React.ReactNode]] : []),
        ['Requester’s plan status', r.requestedInPlan == null ? null : r.requestedInPlan ? 'In plan' : 'Out of plan'],
        ['In the approved plan', r.inPlan === null ? <span className="text-text-tertiary">To be reviewed</span> : r.inPlan ? 'Yes' : 'Out of plan'],
        ...((r.endorsedBy?.length ?? 0) > 0 ? [['Endorsed by', r.endorsedBy!.join(', ')] as [string, React.ReactNode]] : []),
        ...(r.positionId ? [['Candidates in pipeline', String(r.pipelineCount ?? 0)] as [string, React.ReactNode]] : []),
    ] : [];

    return (
        <Drawer open={!!id} onClose={onClose} labelId="req-drawer-title" title={r ? `${r.roleTitle}${r.requisitionNo ? ` · ${r.requisitionNo}` : ''}` : 'Hiring request'}
            header={(
                <DrawerHead
                    eyebrow={`Hiring request${r?.requisitionNo ? ` · ${r.requisitionNo}` : ''}`}
                    visual={<IconTile icon={ClipboardList} />}
                    title={r ? r.roleTitle : 'Hiring request'}
                    pills={r && <>
                        <StatusPill tone={STATUS_TONE[r.status]}>{REQUISITION_STATUS_LABELS[r.status]}</StatusPill>
                        {r.currentLevel && <span className="inline-flex min-h-7 items-center rounded-full bg-surface-elevated px-2.5 text-xs font-medium text-text-secondary">waiting on {r.currentApproverName ?? APPROVAL_LEVEL_LABELS[r.currentLevel]} ({APPROVAL_LEVEL_LABELS[r.currentLevel]}) · {r.ageDays} {r.ageDays === 1 ? 'day' : 'days'}</span>}
                        {r.approvalOverdue && <span className="inline-flex min-h-7 items-center rounded-full bg-red-50 px-2.5 text-xs font-semibold text-red-700 ring-1 ring-inset ring-red-200 dark:bg-red-500/15 dark:text-red-300 dark:ring-red-500/30">Overdue</span>}
                    </>}
                    tiles={tiles.length ? tiles.map(([label, value]) => <DetailTile key={label} label={label} value={value} />) : undefined}
                />
            )}
            footer={r && s ? <>
                {s.departmentEditor && onEdit && <button type="button" onClick={()=>onEdit(r,s.departmentEditor)} disabled={busy} className={K_BTN}>Edit requisition details</button>}
                {s.canEdit && onEdit && <button type="button" onClick={() => onEdit?.(r)} disabled={busy} className={K_BTN}>Edit</button>}
                {s.canEdit && onEdit && r.status === 'draft' && (s.access.headcountPlanEnabled || r.requestedInPlan != null) && r.department && <button type="button" onClick={() => void act(`/api/recruitment/requisitions/${encodeURIComponent(r.id)}`, { action: 'submit' }, 'Submitted for approval')} disabled={busy} className={K_BTN_PRIMARY}><Send className="h-4 w-4" />Submit for approval</button>}
                {s.canEdit && onEdit && r.status === 'sent_back' && <button type="button" onClick={() => onEdit?.(r)} disabled={busy} className={K_BTN_PRIMARY}>Change and resubmit</button>}
                {/* Spec A24: the raiser tells the approver a request on hold is still needed */}
                {s.canConfirmNeeded && !confirmWithdraw && <button type="button" onClick={() => void act(`/api/recruitment/requisitions/${encodeURIComponent(r.id)}`, { action: 'still_needed' }, 'The approver is told the role is still needed')} disabled={busy} className={K_BTN_PRIMARY}><Check className="h-4 w-4" />Still needed</button>}
                {/* Owner 2026-11-20: only the person who raised it sees Withdraw (the server refuses anyone else) */}
                {s.canWithdraw && !s.canDecide && (
                    confirmWithdraw
                        ? <><span className="mr-auto text-sm text-text-secondary">Withdraw this request?</span><button type="button" onClick={() => setConfirmWithdraw(false)} className={K_BTN_GHOST}>Keep</button><button type="button" onClick={() => void act(`/api/recruitment/requisitions/${encodeURIComponent(r.id)}`, { action: 'withdraw', reason: reason.trim() || undefined }, 'Withdrawn')} disabled={busy} className={K_BTN_DANGER}>Withdraw</button></>
                        : <button type="button" onClick={() => setConfirmWithdraw(true)} disabled={busy} className={`${K_BTN_GHOST_DANGER} mr-auto`}>Withdraw</button>
                )}
            </> : undefined}
        >
            {!r || !s ? <Loading /> : (
                <div className="space-y-4">
                    <ApprovalProgress request={r} approvals={s.approvals} />
                    {s.canDecide && (
                        <section className={`${K_CARD_BASE} border-primary/40 px-4 py-4`} aria-label="Your decision">
                            <p className="text-sm font-semibold text-text-primary">{lateDirectorApproval ? "HR approval after 48 hours" : "Your decision as "+APPROVAL_LEVEL_LABELS[actingLevel!]}</p>
                            <p className="mt-0.5 text-xs text-text-secondary">
                                {r.currentLevel === 'hod' && actingLevel === 'hr_head' ? 'The department head has not decided in 48 hours, so you can decide in their place. ' : ''}
                                {r.status === 'on_hold' ? 'This request is on hold. Resume it to decide.' : actingLevel === 'manager' ? 'Your approval passes the request to the next reviewer shown above.' : actingLevel === 'hod' ? 'Your approval passes it to the HR Head.' : actingLevel === 'hr_head' ? 'In plan and within the CTC level, your approval opens the role and the Director is informed. Out of plan, or above the level, it goes to the Director.' : 'Your approval opens the role.'}
                            </p>
                            {r.status === 'on_hold' ? (
                                <div className="mt-3 flex justify-end"><button type="button" onClick={() => { setDecision('resume'); decide('resume'); }} disabled={busy} className={K_BTN_PRIMARY}>Resume</button></div>
                            ) : (
                                <>
                                    <div className="mt-3 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                                        {([['approve', 'Approve'], ['send_back', 'Send back'], ['hold', 'Put on hold'], ['reject', 'Reject']] as const).filter(([d])=>r.status !== "sent_back" || d==="send_back").map(([d, label]) => (
                                            <button key={d} type="button" disabled={busy} onClick={() => setDecision(d)} aria-pressed={decision === d}
                                                className={`h-10 rounded-lg px-3 text-sm font-semibold ring-1 ring-inset focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${decision === d ? (d === 'reject' ? 'bg-red-50 text-red-800 ring-red-600 dark:bg-red-500/15 dark:text-red-300' : 'bg-primary/10 text-primary-dark ring-primary dark:text-primary-light') : 'bg-surface text-text-primary ring-border hover:bg-surface-elevated'}`}>{label}</button>
                                        ))}
                                    </div>
                                    {decision === 'approve' && actingLevel === 'hr_head' && (
                                        <div className={`${K_WELL} mt-3 px-3 py-3`}>
                                            <p className="text-sm font-semibold text-text-primary">Is this role in the approved headcount plan?</p>
                                            <div className="mt-2 flex gap-x-2">
                                                {r.headcountCheck ? <p className="text-sm text-text-secondary">Automatically checked: {r.headcountCheck.inPlan ? 'in plan' : 'out of plan'} · {r.headcountCheck.used} already approved + {r.headcountCheck.requested} requested / {r.headcountCheck.openings} planned openings. Rechecked when you approve.</p> : <>
                                                <button type="button" onClick={() => setInPlan(true)} aria-pressed={inPlan === true} className={`${K_BTN} ${inPlan === true ? 'ring-[1.5px] ring-inset ring-primary' : ''}`}><Check className="h-4 w-4" />In plan</button>
                                                <button type="button" onClick={() => setInPlan(false)} aria-pressed={inPlan === false} className={`${K_BTN} ${inPlan === false ? 'ring-[1.5px] ring-inset ring-primary' : ''}`}><X className="h-4 w-4" />Out of plan</button>
                                                </>}
                                            </div>
                                            <p className="mt-1.5 text-xs text-text-secondary">{inPlan === false ? 'Out of plan: the Director approves after you.' : inPlan === true ? 'In plan: approved by you (unless above the CTC level, when the Director approves too).' : ''}</p>
                                        </div>
                                    )}
                                    {decision && (
                                        <>
                                            <label htmlFor="req-reason" className="mt-3 block text-xs font-medium text-text-secondary">{decision === 'reject' || decision === 'hold' ? 'Reason' : decision === 'send_back' ? 'What needs to change' : 'Note'} {decision === 'reject' || decision === 'send_back' || decision === 'hold' ? <span className="text-error">*</span> : '(optional)'}</label>
                                            <textarea id="req-reason" rows={2} value={reason} onChange={e => setReason(e.target.value)} maxLength={2000} className={`${K_AREA} mt-1 min-h-[64px]`} />
                                            <div className="mt-3 flex justify-end gap-x-2">
                                                <button type="button" onClick={() => { setDecision(null); setReason(''); }} disabled={busy} className={K_BTN_GHOST}>Cancel</button>
                                                <button type="button" onClick={() => decide()} disabled={busy} className={decision === 'reject' ? K_BTN_DANGER : K_BTN_PRIMARY}>{busy ? <><Spinner />Saving decision…</> : { approve: 'Approve', reject: 'Reject', send_back: 'Send back', hold: 'Put on hold', resume: 'Resume' }[decision]}</button>
                                            </div>
                                        </>
                                    )}
                                </>
                            )}
                        </section>
                    )}
                    {s.canEndorse && (
                        <section className={`${K_CARD_BASE} border-green-300 px-4 py-4 dark:border-green-500/40`} aria-label="Endorse as department head">
                            <p className="text-sm font-semibold text-text-primary">Endorse as head of {r.department}</p>
                            <p className="mt-0.5 text-xs text-text-secondary">Tells the approvers you support this request. It does not approve it, and the HR Head and Director still decide.</p>
                            <label htmlFor="req-endorse-note" className="mt-3 block text-xs font-medium text-text-secondary">Note (optional)</label>
                            <textarea id="req-endorse-note" rows={2} value={endorseNote} onChange={e => setEndorseNote(e.target.value)} maxLength={1000} className={`${K_AREA} mt-1 min-h-[56px]`} />
                            <div className="mt-3 flex justify-end">
                                <button type="button" onClick={() => void act(`/api/recruitment/requisitions/${encodeURIComponent(r.id)}`, { action: 'endorse', note: endorseNote.trim() || undefined }, 'Endorsed')} disabled={busy} className={K_BTN_PRIMARY}>{busy ? <Spinner /> : <ThumbsUp className="h-4 w-4" />}Endorse</button>
                            </div>
                        </section>
                    )}
                    {r.status === 'sent_back' && r.decisionReason && <div role="status" className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-inset ring-amber-200 dark:bg-amber-500/15 dark:text-amber-100 dark:ring-amber-500/30"><span className="font-semibold">Sent back:</span> {r.decisionReason}</div>}
                    {r.status === 'rejected' && r.decisionReason && <div role="status" className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-900 ring-1 ring-inset ring-red-200 dark:bg-red-500/15 dark:text-red-100 dark:ring-red-500/30"><span className="font-semibold">Rejected:</span> {r.decisionReason}</div>}
                    {r.status === 'on_hold' && <div role="status" className={`${K_WELL} px-4 py-3 text-sm text-text-primary`}><span className="font-semibold">On hold</span>{r.holdSince ? ` since ${formatDate(r.holdSince)}` : ''}{r.holdReason ? `: ${r.holdReason}` : ''}</div>}
                    {r.status === 'approved' && <div role="status" className="rounded-xl bg-green-50 px-4 py-3 text-sm text-green-900 ring-1 ring-inset ring-green-200 dark:bg-green-500/15 dark:text-green-100 dark:ring-green-500/30"><span className="font-semibold">Approved</span>{r.decidedAt ? ` on ${formatDate(r.decidedAt)}` : ''}. {r.positionId ? 'The role is open under Recruitment → Positions.' : 'The position is being opened automatically.'}</div>}
                    {r.submittedAt && <p role={r.approvalOverdue ? 'alert' : undefined} className={`text-sm ${r.approvalOverdue ? 'text-error' : 'text-text-secondary'}`}>
                        Overall approval target: {r.approvalSlaDays ?? 3} working days from submission, across all approvers.{r.approvalOverdue ? ' This request is overdue.' : ''}
                    </p>}
                    {r.status==='approved' && s.access.canContactMatches && <RequestMatches key={r.id} org={orgId} id={r.id}/>}
                    {r.status === 'approved' && !r.positionId && s.access.canOpenPosition && <button type="button" disabled={busy} className={K_BTN_PRIMARY} onClick={async () => {
                        setBusy(true);
                        const result = await api('/api/candidates/positions', { json: { orgId, requisitionId: r.id } });
                        setBusy(false);
                        if (!result.ok) { reportError(result); return; }
                        notify('Approved position opened', 'success'); setNonce(n => n + 1); onChanged();
                    }}>Retry opening approved position</button>}
                    <LastChanged orgId={orgId} table="recruitment_requisitions" id={r.id} version={r.updatedAt}/>
                    {r.previous && <p className="text-xs text-text-secondary">Last request for this role: <span className="font-semibold text-text-primary">{r.previous.requisitionNo ?? 'draft'}</span>, {REQUISITION_STATUS_LABELS[r.previous.status].toLowerCase()}, {formatDate(r.previous.createdAt)}.</p>}

                    {/* Revamp (owner 2026-11-30): the details as one card of label/value lines; the reasoning and the history as cards of their own. */}
                    <section className={`${K_CARD} px-4 py-3`} aria-label="Details">
                        <h3 className={`${K_SECTION_TITLE} py-1`}>Details</h3>
                        <dl className="divide-y divide-border-subtle text-sm">
                            {rows.map(([k, v]) => <div key={k} className="grid min-w-0 gap-x-4 gap-y-0.5 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]"><dt className={K_LABEL}>{k}</dt><dd className="break-words font-medium text-text-primary">{v || <span className="font-normal text-text-tertiary">—</span>}</dd></div>)}
                        </dl>
                    </section>
                    <section className={`${K_CARD} px-4 py-4`} aria-label="Why this role">
                        <h3 className={K_SECTION_TITLE}>Why this role</h3>
                        <p className="mt-2 whitespace-pre-wrap break-words text-sm text-text-primary">{r.justification || <span className="text-text-tertiary">—</span>}</p>
                        {r.structureNote && <>
                            <p className={`${K_LABEL} mt-3`}>Where it sits in the current structure</p>
                            <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-text-primary">{r.structureNote}</p>
                        </>}
                    </section>
                    <section className={`${K_CARD} px-4 py-4`} aria-label="History">
                        <h3 className={K_SECTION_TITLE}>History <span className="text-xs font-normal text-text-tertiary">· nothing here is ever edited</span></h3>
                        {s.approvals.length === 0 ? <p className="mt-1 text-sm text-text-tertiary">Not submitted yet.</p> : (
                            <Timeline className="mt-3">
                                {s.approvals.map(a => <ApprovalLine key={a.id} a={a} />)}
                            </Timeline>
                        )}
                    </section>
                </div>
            )}
        </Drawer>
    );
}

/** The dot colour of each history entry on the timeline. */
const APPROVAL_TONE: Partial<Record<RequisitionApproval['action'], TimelineTone>> = {
    submitted: 'primary', approved: 'success', rejected: 'danger', sent_back: 'amber', on_hold: 'amber', resumed: 'primary', withdrawn: 'neutral',
    position_opened: 'success', endorsed: 'primary', still_needed: 'primary', escalated: 'amber',
};

function ApprovalLine({ a }: { a: RequisitionApproval }) {
    const what = { edited:'Department edited the request', submitted: 'Submitted', approved: 'Approved', rejected: 'Rejected', sent_back: 'Sent back for changes', on_hold: 'Put on hold', resumed: 'Resumed', withdrawn: 'Withdrawn', position_opened: 'Position opened', endorsed: 'Endorsed by the department head', still_needed: 'Confirmed still needed', escalated: 'Passed on (no decision in 48 hours)' }[a.action];
    return (
        <TimelineItem tone={APPROVAL_TONE[a.action] ?? 'neutral'} title={`${what}${a.level && a.action !== 'submitted' ? ` · ${APPROVAL_LEVEL_LABELS[a.level]}` : ''}`}
            when={`${formatDate(a.at)}${a.byName ? ` · ${a.byName}` : ''}${a.via === 'link' ? ' · from the link' : ''}`} quote={a.reason}>
            {a.action === 'approved' && a.inPlan !== null && <p className="text-xs text-text-secondary">{a.inPlan ? 'In the approved plan' : 'Out of plan'}</p>}
        </TimelineItem>
    );
}

export type { RequisitionAccess };
