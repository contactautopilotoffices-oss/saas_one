'use client';

import { useDraftState } from './useDraftState';
import LastChanged from './LastChanged';
import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, FileUp, Plus, Search, Sparkles, X } from 'lucide-react';
import type { SearchFilters } from '@/backend/lib/candidates/filters';
import { approvedPositionFilters, approvedPositionPreferences, draftFromPosition, emptyDraft, filtersFromDraft, preferFromDraft } from '@/backend/lib/candidates/position-draft';
import type { Preferences } from '@/backend/lib/candidates/query-spec';
import { REQUIRED_INTERVIEW_ROUNDS } from '@/backend/lib/candidates/stage-list';
import {
    EMPLOYMENT_TYPE_LABELS, EMPLOYMENT_TYPES, POSITION_PRIORITIES, PRIORITY_LABELS,
    type EmploymentType, type JdDetail, type JdSummary, type Position, type PositionDraft, type PositionPriority, type PositionReadResponse,
} from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, Dialog, INPUT, Spinner, useUi } from './ui';
import { FormGroup, K_FORM_LABEL } from './page-kit';

/*
 * Create / Edit position (owner 2026-11-16: "a job record, not only a saved search; no approvals for now"). The form
 * in four parts: the job description (paste or upload, then "Fill in from the JD"), the basics, the requirements,
 * and the summary. Everything the AI fills is editable; the search the position runs with is built from the
 * requirements on save (position-draft.ts), so Search, Rank with AI and the call reading all use the same must-haves.
 */

/** What Search hands over when it saves the current search as a position. */
export interface PositionSeed {
    title?: string;
    location?: string;
    jdText?: string;
    jdFileName?: string;
    filters?: SearchFilters;
    prefer?: Preferences;
}

const JD_FILE_TYPES = '.pdf,.docx,.txt,.md';

/**
 * The library JD a position is opened from (owner 2026-11-17): which JD, which version, and its text then, so the
 * form can tell when the text was changed (and offer to save the change as the JD's next version).
 */
export interface PositionJdLink { jdId: string; version: number; title: string; content: string }
const SPLIT = /\s*\/\s*/;

/** The draft as the form edits it: lists as text, numbers as strings, so typing never fights the state. */
interface FormState {
    title: string; department: string; designation: string; location: string;
    employmentType: '' | EmploymentType; openings: string; hiringManager: string; priority: PositionPriority; targetDays: string;
    education: string; budgetMin: string; budgetMax: string; summary: string;
    expMin: string; expMax: string; noticeMax: string;
    /** One line per must-have: "MEP / HVAC / VRF". */
    mustHaves: string[];
    /** Comma-separated. */
    niceToHaves: string; tools: string;
    prefer: Preferences; jdText: string; jdFileName: string | null;
}

const str = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : String(v));
const num = (s: string): number | null => { const t = s.trim(); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : null; };
const list = (s: string): string[] => s.split(/[,\n]/).map(t => t.trim()).filter(Boolean);

function toForm(d: PositionDraft): FormState {
    return {
        title: d.title, department: str(d.department), designation: str(d.designation), location: str(d.location),
        employmentType: d.employmentType ?? '', openings: str(d.openings ?? 1), hiringManager: str(d.hiringManager), priority: d.priority, targetDays: str(d.targetDays ?? 21),
        education: str(d.education), budgetMin: str(d.budgetMinInhand), budgetMax: str(d.budgetMaxInhand), summary: str(d.summary),
        expMin: str(d.expMinYears), expMax: str(d.expMaxYears), noticeMax: str(d.noticeMaxDays),
        mustHaves: d.mustHaves.map(g => [g.text, ...g.alts].join(' / ')),
        niceToHaves: d.niceToHaves.join(', '), tools: d.tools.join(', '),
        prefer: d.prefer, jdText: d.jdText, jdFileName: d.jdFileName,
    };
}

function toDraft(f: FormState): PositionDraft {
    return {
        title: f.title.trim(), department: f.department.trim() || null, designation: f.designation.trim() || null, location: f.location.trim() || null,
        employmentType: f.employmentType || null, openings: num(f.openings), hiringManager: f.hiringManager.trim() || null, priority: f.priority, targetDays: num(f.targetDays),
        education: f.education.trim() || null, budgetMinInhand: num(f.budgetMin), budgetMaxInhand: num(f.budgetMax), summary: f.summary.trim() || null,
        expMinYears: num(f.expMin), expMaxYears: num(f.expMax), noticeMaxDays: num(f.noticeMax),
        mustHaves: f.mustHaves.map(line => line.split(SPLIT).map(t => t.trim()).filter(Boolean)).filter(g => g.length).map(([text, ...alts]) => ({ text, alts })),
        niceToHaves: list(f.niceToHaves), tools: list(f.tools),
        prefer: f.prefer, jdText: f.jdText, jdFileName: f.jdFileName,
    };
}

/** A seed from Search: the current search's filters read back as requirements. */
function fromSeed(seed: PositionSeed | undefined): FormState {
    const base = emptyDraft();
    if (!seed) return toForm(base);
    const keywords = seed.filters?.keywords ?? [];
    return toForm({
        ...base,
        title: seed.title ?? '',
        location: seed.location ?? seed.filters?.locations?.[0] ?? null,
        expMinYears: seed.filters?.expMin ?? null,
        expMaxYears: seed.filters?.expMax ?? null,
        budgetMaxInhand: seed.filters?.salaryUnit === 'month' && seed.filters.salaryMax ? seed.filters.salaryMax * 1000 : null,
        mustHaves: keywords.filter(k => k.required).map(k => ({ text: k.text, alts: k.alts ?? [] })),
        niceToHaves: keywords.filter(k => !k.required).map(k => k.text),
        prefer: seed.prefer ?? {},
        jdText: seed.jdText ?? '',
        jdFileName: seed.jdFileName ?? null,
    });
}

const field = (label: string, id: string, input: React.ReactNode, hint?: string) => (
    <div className="min-w-0">
        <label htmlFor={id} className={K_FORM_LABEL}>{label}{hint ? <span className="font-medium normal-case tracking-normal text-text-tertiary"> · {hint}</span> : null}</label>
        <div className="mt-1.5">{input}</div>
    </div>
);

export default function PositionForm({ open, orgId, seed, position, draft, jdLink = null, onClose, onSaved }: {
    open: boolean; orgId: string;
    /** New position, from Search ("Save as a position"): the search as it stands. */
    seed?: PositionSeed;
    /** Edit this position (with its jdText). Wins over `seed` and `draft`. */
    position?: Position | null;
    /** New position from a JD already read by PositionsView: every field the readers filled. Wins over `seed`. */
    draft?: PositionDraft | null;
    /** New position opened from the JD library (owner 2026-11-17). */
    jdLink?: PositionJdLink | null;
    onClose: () => void; onSaved: (position: Position) => void;
}) {
    const { notify, reportError } = useUi();
    const initial = () => (position ? toForm(draftFromPosition(position)) : draft ? toForm(draft) : fromSeed(seed));
    const [f,setF,clearDraft]=useDraftState<FormState>(`${orgId}:position:${position?.id??'new'}`,initial);
    const [roundPlan,setRoundPlan,clearRounds]=useDraftState(`${orgId}:position:${position?.id??'new'}:rounds`,(position?.interviewRounds ?? []).join('\n'));
    const [busy, setBusy] = useState(false);
    const [reading, setReading] = useState(false);
    const [jdOpen, setJdOpen] = useState(false);
    const [notice, setNotice] = useState('');
    const fileRef = useRef<HTMLInputElement | null>(null);
    // Owner 2026-11-17: the JD library. The JD this form's text came from (if any), and whether to save the text there.
    const initialLink = (): PositionJdLink | null =>
        jdLink ?? (position?.jd ? { jdId: position.jd.id, version: position.jd.version, title: position.jd.title, content: position.jdText ?? '' } : null);
    const [link, setLink] = useState<PositionJdLink | null>(initialLink);
    const [saveToLibrary, setSaveToLibrary] = useState(false);
    const [picking, setPicking] = useState(false);
    // The department dropdown: the same list as the hiring request form and the department heads in HR Configs, so the
    // department HOD is always found for the candidate approval.
    const [departments, setDepartments] = useState<string[] | null>(null);
    useEffect(() => {
        if (!open || departments) return;
        let cancelled = false;
        void fetch(`/api/recruitment/hierarchy?orgId=${encodeURIComponent(orgId)}`, { cache: 'no-store' })
            .then(res => res.json().catch(() => null))
            .then(data => { if (!cancelled) setDepartments(Array.isArray(data?.formDepartments) ? data.formDepartments : []); })
            .catch(() => { if (!cancelled) setDepartments([]); });
        return () => { cancelled = true; };
    }, [open, orgId, departments]);
    // A fresh form each time it opens (the render-time reset the other dialogs in this folder use).
    const [seenOpen, setSeenOpen] = useState(open);
    if (open !== seenOpen) {
        setSeenOpen(open);
        if (open) {
            try{if(!sessionStorage.getItem(`recruitment-draft:${orgId}:position:${position?.id??'new'}`))setF(initial());}catch{}


            setNotice(draft ? 'Filled in from the JD. Check every field before saving.' : ''); setJdOpen(!position && !draft && !seed?.jdText);
            setLink(initialLink()); setSaveToLibrary(false); setPicking(false);
        }
    }
    const textChanged = !!link && f.jdText.trim() !== link.content.trim();
    const linkChanged = (link?.jdId ?? null) !== (position?.jd?.id ?? null) || (link?.version ?? null) !== (position?.jd?.version ?? null);
    const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setF(s => ({ ...s, [key]: value }));
    const editing = !!position;
    const approval = position?.approvedRequest;
    const approved = approval?.scope ?? position;
    const approvedScope = position && approval ? {
        title: approved?.title ?? position.title, department: str(approved?.department), location: str(approved?.location),
    } : null;
    const title = approvedScope?.title ?? f.title;

    /** The AI fills the form from the JD; a field it did not find keeps what is typed. */
    const fillFrom = async (job: string | File) => {
        setReading(true);
        let res;
        if (typeof job === 'string') res = await api<PositionReadResponse>('/api/candidates/positions/read', { json: { orgId, text: job } });
        else { const form = new FormData(); form.set('orgId', orgId); form.set('file', job, job.name); res = await api<PositionReadResponse>('/api/candidates/positions/read', { form }); }
        setReading(false);
        if (fileRef.current) fileRef.current.value = '';
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        const d = res.data.draft;
        const filled = toForm(d);
        const hasExperience = d.expMinYears !== null || d.expMaxYears !== null;
        setF(s => ({
            ...s,
            title: approvedScope?.title ?? (filled.title || s.title),
            department: approvedScope?.department ?? (filled.department || s.department),
            location: approvedScope?.location ?? (filled.location || s.location),
            designation: filled.designation || s.designation, employmentType: filled.employmentType || s.employmentType,
            openings: approval ? (Number(s.openings) >= 1 && Number(s.openings) <= approval.openings ? s.openings : str(position?.openings)) : d.openings ? filled.openings : s.openings,
            education: approval?.hasEducation ? str(approval.education ?? position?.education) : filled.education || s.education,
            budgetMin: approval?.hasBudget ? s.budgetMin : filled.budgetMin || s.budgetMin,
            budgetMax: approval?.hasBudget ? s.budgetMax : filled.budgetMax || s.budgetMax,
            summary: filled.summary || s.summary,
            expMin: approval?.hasExperience && approval.expMinYears !== undefined ? str(approval.expMinYears) : hasExperience && !approval?.hasExperience ? filled.expMin : s.expMin,
            expMax: approval?.hasExperience && approval.expMaxYears !== undefined ? str(approval.expMaxYears) : hasExperience && !approval?.hasExperience ? filled.expMax : s.expMax,
            noticeMax: filled.noticeMax || s.noticeMax,
            mustHaves: approval?.hasSkills && approval.requiredSkills?.length ? approval.requiredSkills : !approval?.hasSkills && filled.mustHaves.length ? filled.mustHaves : s.mustHaves,
            niceToHaves: approval ? [...new Set([...(approval.goodToHaveSkills ?? []), ...list(s.niceToHaves), ...d.niceToHaves])].join(', ') : filled.niceToHaves || s.niceToHaves,
            tools: filled.tools || s.tools,
            prefer: approval ? approvedPositionPreferences(d.prefer, approval) : d.prefer,
            jdText: d.jdText, jdFileName: d.jdFileName ?? s.jdFileName,
        }));
        const notices = res.data.notices.filter(note => !approval?.hasExperience || !note.includes('Check the experience range.'));
        setNotice(notices.join(' ') || (res.data.aiParsed ? approval ? 'Filled in from the JD. Approved requisition details were kept.' : 'Filled in from the JD. Check every field before saving.' : ''));
        setJdOpen(false);
        if (res.data.aiParsed) notify('Filled in from the JD. Check every field.', 'success');
    };

    const save = async () => {
        if (!title.trim() || busy) return;
        const d = toDraft({ ...f, ...approvedScope });
        if (approval && (d.openings ?? 1) > approval.openings) { notify(`This hiring request approved up to ${approval.openings} openings.`, 'error'); return; }
        if (d.budgetMinInhand !== null && d.budgetMaxInhand !== null && d.budgetMinInhand > d.budgetMaxInhand) { notify("The budget's minimum is above its maximum.", 'error'); return; }
        if (d.expMinYears !== null && d.expMaxYears !== null && d.expMinYears > d.expMaxYears) { notify('The experience minimum is above its maximum.', 'error'); return; }
        setBusy(true);
        const filters = filtersFromDraft(d);
        filters.includeUnknownNotice = position?.filters?.includeUnknownNotice ?? seed?.filters?.includeUnknownNotice ?? true;
        const body = {
            interviewRounds: roundPlan.split('\n').map(s => s.trim()).filter(Boolean),
            orgId, ...(!approvedScope ? { title: d.title, department: d.department, location: d.location } : {}), designation: d.designation, employmentType: d.employmentType,
            ...(!approval || (d.openings ?? 1) !== position?.openings ? { openings: d.openings ?? 1 } : {}), hiringManager: d.hiringManager, priority: d.priority, targetDays: d.targetDays ?? 21,
            education: d.education, budgetMinInhand: d.budgetMinInhand, budgetMaxInhand: d.budgetMaxInhand, summary: d.summary,
            jdText: d.jdText || undefined, jdFileName: d.jdFileName, filters: approval ? approvedPositionFilters(filters) : filters, prefer: preferFromDraft(d),
        };
        // Owner 2026-11-17: the library link. Sent when there is something to record: a new link, or a text to save.
        const jdLibrary = link
            ? (linkChanged || (textChanged && saveToLibrary) ? { jdId: link.jdId, version: link.version, save: textChanged && saveToLibrary } : undefined)
            : saveToLibrary && f.jdText.trim() ? { save: true } : editing && position?.jd ? { jdId: null } : undefined;
        const withLink = jdLibrary ? { ...body, jdLibrary } : body;
        const res = editing
            ? await api<{ position: Position; notice?: string | null }>(`/api/candidates/positions/${encodeURIComponent(position.id)}`, { method: 'PATCH', json: withLink })
            : await api<{ position: Position; notice?: string | null }>('/api/candidates/positions', { json: withLink });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        notify(editing ? `Position updated: ${res.data.position.title}` : `Position saved: ${res.data.position.title}`, 'success');
        if (res.data.notice) notify(res.data.notice, 'info');
        else if (res.data.position.jd && (saveToLibrary || textChanged)) notify(`JD saved in the library: ${res.data.position.jd.title} v${res.data.position.jd.version}`, 'success');
        clearDraft();clearRounds();
        onSaved(res.data.position);
    };

    const mustCount = f.mustHaves.filter(l => l.trim()).length;
    return (
        <Dialog
            open={open} onClose={() => { if (!busy) onClose(); }} labelId="cand-position-title" size="xl"
            title={editing ? `Edit position · ${position.title}` : 'New position'}
            description={editing ? 'Change what you need; the search this position runs with is rebuilt from the requirements.' : 'Paste or upload the JD and let the AI fill the form, or type it in. Candidates are added to a position from the search results.'}
            footer={<>
                <button type="button" onClick={onClose} disabled={busy} className={BTN_SECONDARY}>Cancel</button>
                <button type="button" onClick={() => void save()} disabled={busy || reading || !title.trim()} className={BTN_PRIMARY}>{busy && <Spinner />}{editing ? 'Save changes' : 'Save position'}</button>
            </>}
        >
            <div className="space-y-5">
                {position && <LastChanged orgId={orgId} table="candidate_positions" id={position.id}/>}
                {/* 1. The job description */}
                {/* Phase 4 (owner 2026-11-30): the four parts of the form as numbered groups on light wells, like the hiring request. */}
                <FormGroup step={1} title="Job description" hint={f.jdText ? `${f.jdFileName ?? 'Pasted text'} · ${f.jdText.length.toLocaleString('en-IN')} characters` : 'none yet: paste or upload it and the AI fills the form'}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
                            <input ref={fileRef} type="file" accept={JD_FILE_TYPES} className="sr-only" aria-label="Upload a job description" onChange={e => { const file = e.target.files?.[0]; if (file) { setLink(null); void fillFrom(file); } }} />
                            <button type="button" onClick={() => setPicking(p => !p)} aria-expanded={picking} disabled={reading || busy} className={BTN_SECONDARY}><BookOpen className="h-4 w-4" />From the library</button>
                            <button type="button" onClick={() => fileRef.current?.click()} disabled={reading || busy} className={BTN_SECONDARY}>{reading ? <Spinner /> : <FileUp className="h-4 w-4" />}Upload a JD</button>
                            <button type="button" onClick={() => setJdOpen(o => !o)} disabled={reading || busy} className={BTN_GHOST}>{jdOpen ? 'Hide the text' : f.jdText ? 'Show the text' : 'Paste a JD'}</button>
                    </div>
                    {jdOpen && (
                        <div className="mt-3 space-y-2">
                            <textarea value={f.jdText} onChange={e => set('jdText', e.target.value)} rows={8} maxLength={20000} placeholder="Paste the job description here" aria-label="Job description text" className={`${INPUT} h-auto min-h-[120px] resize-y py-2.5 leading-relaxed`} disabled={reading} />
                            <button type="button" onClick={() => void fillFrom(f.jdText)} disabled={reading || busy || !f.jdText.trim()} className={BTN_PRIMARY}>{reading ? <Spinner /> : <Sparkles className="h-4 w-4" />}{reading ? 'Reading…' : 'Fill in from the JD'}</button>
                        </div>
                    )}
                    {picking && (
                        <LibraryPicker orgId={orgId} onCancel={() => setPicking(false)} onPick={pick => {
                            setPicking(false);
                            setLink(pick);
                            setF(s => ({ ...s, jdText: pick.content }));
                            void fillFrom(pick.content);
                        }} />
                    )}
                    {/* Owner 2026-11-17: where this JD sits in the library. */}
                    {link ? (
                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-secondary">
                            <span><BookOpen className="mr-1 inline h-3 w-3 align-[-2px]" aria-hidden />From the library: <span className="font-semibold text-text-primary">{link.title} v{link.version}</span></span>
                            {textChanged && (
                                <label className="flex items-center gap-x-1.5 text-text-primary">
                                    <input type="checkbox" checked={saveToLibrary} onChange={e => setSaveToLibrary(e.target.checked)} className="h-3.5 w-3.5 accent-primary" />
                                    You changed the text: save it as a new version of {link.title}
                                </label>
                            )}
                            <button type="button" onClick={() => { setLink(null); setSaveToLibrary(false); }} className="font-semibold text-primary-dark hover:underline">Unlink</button>
                        </div>
                    ) : f.jdText.trim() ? (
                        <label className="mt-2 flex items-center gap-x-1.5 text-xs text-text-primary">
                            <input type="checkbox" checked={saveToLibrary} onChange={e => setSaveToLibrary(e.target.checked)} className="h-3.5 w-3.5 accent-primary" />
                                    Save this JD to the library{title.trim() ? ` as "${title.trim()}"` : ''}, so it can be picked for the next opening
                        </label>
                    ) : null}
                    {position && <LastChanged orgId={orgId} table="candidate_positions" id={position.id}/>}
                    {notice && <p role="status" className="mt-2 text-xs text-text-secondary">{notice}</p>}
                </FormGroup>

                {/* 2. Basics */}
                <FormGroup step={2} title="Basics"><div className="space-y-3">
                    {field('Title', 'pos-title', <input id="pos-title" value={title} readOnly={!!approvedScope} onChange={e => set('title', e.target.value)} placeholder="e.g. Assistant Manager – Business Development" className={INPUT} autoFocus={!title} />, approvedScope ? 'approved hiring request' : 'required')}
                    <div className="grid gap-x-3 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
                        {field('Department', 'pos-department', approvedScope || (departments && !departments.length)
                            ? <input id="pos-department" value={approvedScope?.department ?? f.department} readOnly={!!approvedScope} onChange={e => set('department', e.target.value)} placeholder="e.g. Business Development" className={INPUT} />
                            : (
                                <select id="pos-department" value={f.department} onChange={e => set('department', e.target.value)} className={INPUT} disabled={!departments}>
                                    <option value="">{departments ? 'Pick the department…' : 'Loading departments…'}</option>
                                    {f.department && departments && !departments.some(d => d.trim().toLowerCase() === f.department.trim().toLowerCase()) && (
                                        <option value={f.department}>{f.department} (not in HR Configs departments — pick again)</option>
                                    )}
                                    {(departments ?? []).map(d => <option key={d} value={d}>{d}</option>)}
                                </select>
                            ))}
                        {field('Designation / grade', 'pos-designation', <input id="pos-designation" value={f.designation} onChange={e => set('designation', e.target.value)} placeholder="e.g. Manager, M2" className={INPUT} />)}
                        {field('Location', 'pos-location', <input id="pos-location" value={approvedScope?.location ?? f.location} readOnly={!!approvedScope} onChange={e => set('location', e.target.value)} placeholder="e.g. Noida" className={INPUT} />, 'the search filters on it')}
                        {field('Employment type', 'pos-type', (
                            <select id="pos-type" value={f.employmentType} onChange={e => set('employmentType', e.target.value as '' | EmploymentType)} className={INPUT}>
                                <option value="">Not said</option>
                                {EMPLOYMENT_TYPES.map(t => <option key={t} value={t}>{EMPLOYMENT_TYPE_LABELS[t]}</option>)}
                            </select>
                        ))}
                        {field('Openings', 'pos-openings', <input id="pos-openings" type="number" min={1} max={approval?.openings ?? 500} value={f.openings} onChange={e => set('openings', e.target.value)} className={INPUT} />, approval ? `up to ${approval.openings} approved` : undefined)}
                        {field('Hiring manager', 'pos-hm', <input id="pos-hm" value={f.hiringManager} onChange={e => set('hiringManager', e.target.value)} placeholder="Who the hire reports to" className={INPUT} />)}
                        {field('Priority', 'pos-priority', (
                            <select id="pos-priority" value={f.priority} onChange={e => set('priority', e.target.value as PositionPriority)} className={INPUT}>
                                {POSITION_PRIORITIES.map(p => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}
                            </select>
                        ))}
                        {field('Target to fill', 'pos-target', <input id="pos-target" type="number" min={1} max={365} value={f.targetDays} onChange={e => set('targetDays', e.target.value)} className={INPUT} />, 'days')}
                    </div>
                </div></FormGroup>

                {/* 3. Requirements */}
                <FormGroup step={3} title="Requirements" hint="these become the search: must-haves are starred, the rest are nice-to-haves"><div className="space-y-3">
                    <div className="grid gap-x-3 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
                        {field('Experience from', 'pos-exp-min', <input id="pos-exp-min" type="number" min={0} max={50} step={0.5} value={f.expMin} onChange={e => set('expMin', e.target.value)} className={INPUT} />, 'years')}
                        {field('to', 'pos-exp-max', <input id="pos-exp-max" type="number" min={0} max={50} step={0.5} value={f.expMax} onChange={e => set('expMax', e.target.value)} className={INPUT} />, 'years')}
                        {field('Notice period up to', 'pos-notice', <input id="pos-notice" type="number" min={0} max={365} value={f.noticeMax} onChange={e => set('noticeMax', e.target.value)} className={INPUT} />, 'days')}
                        {field('Education', 'pos-education', <input id="pos-education" value={f.education} onChange={e => set('education', e.target.value)} placeholder="e.g. MBA preferred" className={INPUT} />)}
                        {field('Budget in hand from', 'pos-budget-min', <input id="pos-budget-min" type="number" min={0} step={1000} value={f.budgetMin} onChange={e => set('budgetMin', e.target.value)} placeholder="₹ / month" className={INPUT} />, '₹ per month')}
                        {field('to', 'pos-budget-max', <input id="pos-budget-max" type="number" min={0} step={1000} value={f.budgetMax} onChange={e => set('budgetMax', e.target.value)} placeholder="₹ / month" className={INPUT} />, '₹ per month · the search filters on it')}
                    </div>

                    <div>
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                            <p className={K_FORM_LABEL}>Must-have skills <span className="font-medium normal-case tracking-normal text-text-tertiary">· {mustCount} {mustCount === 1 ? 'group' : 'groups'}</span></p>
                            <p className="text-xs text-text-tertiary">One line per requirement; put the other spellings after a slash: <span className="font-medium text-text-secondary">MEP / HVAC / VRF</span></p>
                        </div>
                        <ul className="mt-1.5 space-y-1.5">
                            {f.mustHaves.map((line, i) => (
                                <li key={i} className="flex items-center gap-x-2">
                                    <input value={line} onChange={e => set('mustHaves', f.mustHaves.map((l, j) => (j === i ? e.target.value : l)))} aria-label={`Must-have ${i + 1}`} placeholder="Business development / B2B sales / Enterprise sales" className={INPUT} />
                                    <button type="button" onClick={() => set('mustHaves', f.mustHaves.filter((_, j) => j !== i))} className={`${BTN_GHOST} h-9 w-9 shrink-0 px-0`} aria-label={`Remove must-have ${i + 1}`}><X className="h-4 w-4" /></button>
                                </li>
                            ))}
                        </ul>
                        <button type="button" onClick={() => set('mustHaves', [...f.mustHaves, ''])} className={`${BTN_GHOST} mt-1.5 -ml-2.5 text-primary-dark`}><Plus className="h-4 w-4" />Add a must-have</button>
                    </div>
                    <div className="grid gap-x-3 gap-y-3 sm:grid-cols-2">
                        {field('Nice-to-have skills', 'pos-nice', <textarea id="pos-nice" rows={2} value={f.niceToHaves} onChange={e => set('niceToHaves', e.target.value)} placeholder="Comma-separated: negotiation, proposals, channel partners" className={`${INPUT} h-auto min-h-[60px] resize-y py-2`} />, 'comma-separated')}
                        {field('Tools & software', 'pos-tools', <textarea id="pos-tools" rows={2} value={f.tools} onChange={e => set('tools', e.target.value)} placeholder="Comma-separated: CRM, Excel, PowerPoint" className={`${INPUT} h-auto min-h-[60px] resize-y py-2`} />, 'comma-separated')}
                    </div>
                </div></FormGroup>

                {/* 4. Summary */}
                <FormGroup step={4} title="Interview plan and summary"><div className="space-y-3">
                    <p className="text-sm text-text-secondary">Every position requires {REQUIRED_INTERVIEW_ROUNDS.join(' → ')}. A scorecard is required before moving forward only when it was sent to the interviewer.</p>
                    {field('Additional required interview rounds (one per line)', 'pos-rounds', <textarea id="pos-rounds" rows={3} value={roundPlan} onChange={e => setRoundPlan(e.target.value)} placeholder={'Functional\nHR'} className={`${INPUT} h-auto`} />)}
                    {field('Summary', 'pos-summary', <textarea id="pos-summary" rows={3} value={f.summary} onChange={e => set('summary', e.target.value)} maxLength={2000} placeholder="The role in two or three sentences, for the recruiter and the hiring manager" className={`${INPUT} h-auto min-h-[80px] resize-y py-2.5 leading-relaxed`} />, 'shown on the position')}
                </div></FormGroup>
            </div>
        </Dialog>
    );
}

/** The JD library, inline in the form: pick one and its current version fills the form (owner 2026-11-17). */
function LibraryPicker({ orgId, onPick, onCancel }: { orgId: string; onPick: (link: PositionJdLink) => void; onCancel: () => void }) {
    const { notify, reportError } = useUi();
    const [jds, setJds] = useState<JdSummary[] | null>(null);
    const [q, setQ] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ jds: JdSummary[] }>(`/api/candidates/jds${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); setJds([]); return; }
            setJds(res.data.jds);
        });
        return () => ctrl.abort();
    }, [orgId, notify, reportError]);
    const pick = async (j: JdSummary) => {
        setBusy(j.id);
        const res = await api<{ jd: JdDetail }>(`/api/candidates/jds/${encodeURIComponent(j.id)}${qs({ orgId })}`);
        setBusy(null);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        const v = res.data.jd.versions.find(x => x.version === res.data.jd.currentVersion) ?? res.data.jd.versions[0];
        if (!v) { notify('That JD has no text yet.', 'error'); return; }
        onPick({ jdId: j.id, version: v.version, title: res.data.jd.title, content: v.content });
    };
    const needle = q.trim().toLowerCase();
    const shown = (jds ?? []).filter(j => !needle || `${j.title} ${j.department ?? ''}`.toLowerCase().includes(needle)).slice(0, 30);
    return (
        <div className="mt-3 space-y-2 rounded-lg bg-surface px-3 py-3 ring-1 ring-inset ring-border-subtle">
            <div className="flex items-center gap-x-2">
                <label className="relative flex flex-1 items-center">
                    <span className="sr-only">Find a JD in the library</span>
                    <Search className="pointer-events-none absolute left-3 h-4 w-4 text-text-tertiary" aria-hidden />
                    <input value={q} onChange={e => setQ(e.target.value)} autoFocus placeholder="Find a JD by role or department" className={`${INPUT} h-9 pl-9 text-sm`} />
                </label>
                <button type="button" onClick={onCancel} className={BTN_GHOST}>Cancel</button>
            </div>
            {jds === null ? <p className="flex items-center gap-x-2 text-sm text-text-tertiary"><Spinner className="h-3.5 w-3.5" />Loading the library</p>
                : shown.length === 0 ? <p className="text-sm text-text-tertiary">{jds.length ? 'No JD matches that.' : 'The library is empty. Save a JD to it from here or from the JD library tab.'}</p>
                : (
                    <ul className="max-h-60 divide-y divide-border-subtle overflow-y-auto">
                        {shown.map(j => (
                            <li key={j.id}>
                                <button type="button" onClick={() => void pick(j)} disabled={busy !== null} className="flex w-full items-center gap-x-3 px-1 py-2 text-left hover:bg-surface-elevated disabled:opacity-60">
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-sm font-semibold text-text-primary">{j.title} <span className="font-normal text-text-secondary">· v{j.currentVersion}{j.department ? ` · ${j.department}` : ''}</span></span>
                                        <span className="block truncate text-xs text-text-tertiary">{j.preview}</span>
                                    </span>
                                    {busy === j.id && <Spinner className="h-3.5 w-3.5" />}
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
        </div>
    );
}
