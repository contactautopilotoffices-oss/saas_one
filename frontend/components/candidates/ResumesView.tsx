'use client';

import { useRecruitmentSources } from './useRecruitmentSources';
import SelectMenu, { type MenuOption } from '@/frontend/components/task-manager/assign/SelectMenu';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Archive, CircleAlert, CircleCheck, Download, FileCheck, FileText, Folder, FolderDown, FolderOpen, Link2, RefreshCw, ScanText, Square, SquareCheck, Trash2, Upload, X } from 'lucide-react';
import {
    MATCH_REASON_LABELS, TEXT_STATUS_LABELS,
    type CandidateRecord, type PreparedUpload, type ResumeConfirmResponse, type ResumeFile, type ResumeFilesResponse, type ResumeLinksResponse, type ResumeManifestResponse, type ResumeRepeat, type ResumeSummary, type SourceKind, type UploadSource,
} from '@/backend/lib/candidates/types';
import { daysSince, PICK_LABELS, pickVerdict, RESUME_BATCH, RESUME_LINK_BATCH, RESUME_REMIND_AFTER_DAYS, thisYearRange, type PickVerdict } from '@/backend/lib/candidates/resume-pick';
import { resumeSourceLabel, sourceFromResumeName } from '@/backend/lib/candidates/resume-source';
import Skeleton from '@/frontend/components/ui/Skeleton';
import { api, qs } from './api';
import CandidatePicker from './CandidatePicker';
import { useCandidateProfile } from './useCandidateProfile';
import ResumeMail from './ResumeMail';
import { canRememberFolder, ensureReadable, forgetFolder, listFolderFiles, loadFolder, pickFolder } from './folder-store';
import { formatCount, formatDate } from './format';
import { Avatar, Dialog, Spinner, Toggle, useUi } from './ui';
import {
    EmptyBlock, K_BTN, K_BTN_DANGER, K_BTN_GHOST, K_BTN_GHOST_DANGER, K_BTN_PRIMARY, K_CARD, K_FIELD, K_LABEL, K_TABLE, K_TD, K_TH, K_TR, K_WELL,
    KpiTile, PageHeader, SearchBox, Segmented, SelectPill, StatusPill,
} from './page-kit';
import { uniqueZipName, ZIP_MAX_BYTES, ZIP_MAX_ENTRIES, ZipWriter } from './zip-store';

/**
 * Resumes (owner 2026-11-07, phase 1): get every resume from the team's laptops into one place. Someone on each laptop
 * picks the Downloads folder; PDF and Word files downloaded between the dates are ticked; the browser hashes each
 * file, asks for upload links in batches of RESUME_BATCH and sends the bytes straight to storage, PARALLEL at a time,
 * retrying a dropped file. A file already stored (same bytes, any laptop) is skipped, so running it again is safe.
 * The tab has to stay open while it uploads: a web page can only read the laptop's files while it is open.
 *
 * Below that, the resumes already in the database: filters (download date, laptop, name), open / delete, the Excel,
 * and "Download all (ZIP)" built in the browser (the files come straight from storage; no server limit).
 *
 * Redesign (owner 2026-11-11): the page is a hub. Uploads are filed under the signed-in person's name (no "whose
 * laptop" list: the server takes it from the login), files can be dropped on the page, each team member's last upload
 * is listed, a strip shows how far the background reading is, and the few files that need a person are gathered in
 * one "Needs attention" list instead of being found through filters.
 */

/**
 * Files loaded into the "Needs attention" list. Owner 2026-11-11: the list scrolls inside itself (about six rows tall),
 * so a long one does not push the library down the page, and its rows can be ticked and deleted together; one delete
 * takes at most RESUME_DELETE_BATCH (200) files, which these two together stay under.
 */
const ATTENTION_ROWS = 120;
const OTHER_ROWS = 60;
const PARALLEL = 4;
const ATTEMPTS = 3;
const PAGE_SIZE = 50;
/** Rows of the picked-files list drawn at once (a Downloads folder can hold thousands). */
const PICK_ROWS = 50;
/** A ZIP part kept in memory (browsers without a save-to-disk stream) before it is handed to the user. */
const ZIP_PART_MEMORY = 500 * 1024 * 1024;
/**
 * Owner 2026-11-11: while files are still being read in the background, the page refreshes the counts and the list
 * every POLL_MS and asks the server for a short reading run every NUDGE_MS (same pattern as the Sheets page), so the
 * progress shows live, without a refresh.
 */
const POLL_MS = 4000;
const NUDGE_MS = 20_000;

type Picked = { key: string; file: File; folder: string | null };
type Failure = { key: string; name: string; reason: string };
type Run = {
    phase: 'running' | 'done' | 'stopped';
    total: number;
    done: number;
    uploaded: number;
    duplicates: number;
    /** Owner 2026-11-16: whose copies the skipped files were, so "already there" names people, not only a count. */
    known: { name: string; by: string | null }[];
    failed: Failure[];
    bytesTotal: number;
    bytesDone: number;
    current: string;
};
type Preset = 'year' | 'all' | 'custom';

type ReferrerDirectory = { options: MenuOption[]; error: string; loading: boolean; retry: () => void };

function sourceOptionLabel(key: string, name: string) {
    return key !== 'employee_referral' && name.toLowerCase() === 'referral' ? `${name} (custom)` : name;
}

function ResumeSourceFields({ value, onChange, label, disabled, automatic = false, sources, directory }: {
    directory: ReferrerDirectory;
    sources: Record<string, string>; value: UploadSource | null; onChange: (source: UploadSource | null) => void; label: string; disabled?: boolean; automatic?: boolean;
}) {
    const choice = value === null ? 'auto' : value.kind === 'portal' && value.name?.toLowerCase() === 'linkedin' ? 'linkedin' : value.kind ?? 'unknown';
    return <div className="flex flex-wrap items-center gap-2">
        <select aria-label={label} value={choice} disabled={disabled} className={`${K_FIELD} max-w-full`} onChange={e => {
            const kind = e.target.value;
            onChange(kind === 'auto' ? null : kind === 'unknown' ? { kind: null, name: null } : kind === 'linkedin' ? { kind: 'portal', name: 'LinkedIn' } : { kind: kind as SourceKind, name: kind === 'employee_referral' ? null : sources[kind] ?? null });
        }}>
            {automatic && <option value="auto">Detect from filename</option>}
            <option value="unknown">Unknown</option>
            <option value="linkedin">LinkedIn</option>
            {value?.kind && choice !== 'linkedin' && !sources[value.kind] && <option value={value.kind}>{value.name || value.kind} (retired)</option>}
            {Object.entries(sources).map(([key, text]) => <option key={key} value={key}>{sourceOptionLabel(key, text)}</option>)}
        </select>
        {choice === 'employee_referral' ? <fieldset disabled={disabled} className="min-w-0 w-64 max-w-full">
            <SelectMenu label="Referred by" value={value?.referrerId ?? ''} options={directory.options} inlineSearch
                placeholder={value?.name || 'Choose an employee'} emptyText={directory.loading ? 'Loading Employee Directory…' : 'No employees found'}
                onChange={id => {
                    const person = directory.options.find(p => p.value === id);
                    if (person) onChange({ kind: 'employee_referral', referrerId: id, name: person.label });
                }} />
            {directory.error && <p role="alert">{directory.error} <button type="button" className={K_BTN_GHOST} onClick={directory.retry}>Retry</button></p>}
        </fieldset> : value?.kind && <input aria-label={`${label} name`} placeholder={choice === 'vendor' ? 'Vendor name' : 'Portal name'}
            maxLength={120} disabled={disabled} value={value?.name ?? ''} onChange={e => onChange({ kind: value!.kind, name: e.target.value })} className={`${K_FIELD} w-40 max-w-full`} />}
    </div>;
}

type DupChoice = 'new' | 'old';
type DupFilter = 'all' | 'new' | 'old' | 'check';
const DUP_SUGGEST: Record<'new' | 'old' | 'check', { label: string; tone: 'teal' | 'grey' | 'amber'; box: string }> = {
    new: { label: 'Use new', tone: 'teal', box: 'bg-primary/10 text-primary-dark dark:text-primary-light' },
    old: { label: 'Keep old', tone: 'grey', box: 'bg-surface-elevated text-text-primary' },
    check: { label: 'Check first', tone: 'amber', box: 'bg-amber-50 text-amber-900 dark:bg-amber-400/10 dark:text-amber-100' },
};
/** How long a decision waits before it is sent, so Undo can take it back (owner 2026-12-17). */
const DUP_UNDO_MS = 6000;
const DUP_PAGE = 20;
const SEG = 'h-8 px-3 text-xs font-semibold transition-colors disabled:opacity-50';

/**
 * Resume duplicate review (owner 2026-12-17 redesign, from the mockup): two tabs (second CVs to decide, same file
 * uploaded again), a suggestion on every second CV with the reason, the old and new file side by side, "Keep old" /
 * "Use new" on each row, bulk actions on the ticked ones or the page's suggestions, a compare panel, and Undo for a
 * few seconds instead of a confirm. "Clear lists" sits behind the "more" button so it is not clicked by mistake.
 */
function DuplicatesPanel({ orgId, reloadKey, onChanged }: { orgId: string; reloadKey: number; onChanged: () => void }) {
    const { notify, reportError } = useUi();
    const [visible, setVisible] = useState(false);
    const [tab, setTab] = useState<'new' | 'repeat'>('new');
    const [filePage, setFilePage] = useState(1);
    const [repeatPage, setRepeatPage] = useState(1);
    const [confirmClear, setConfirmClear] = useState(false);
    const [confirmAll, setConfirmAll] = useState(false);
    const [moreOpen, setMoreOpen] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [state, setState] = useState<{ files: ResumeFile[]; total: number } | null>(null);
    const [nonce, setNonce] = useState(0);
    const [loadedPages, setLoadedPages] = useState({ files: 1, repeats: 1 });
    const [busy, setBusy] = useState<string | null>(null);
    const [repeats, setRepeats] = useState<{ repeats: ResumeRepeat[]; total: number }>({ repeats: [], total: 0 });
    const [picked, setPicked] = useState<Set<string>>(() => new Set());
    const [filter, setFilter] = useState<DupFilter>('all');
    const [search, setSearch] = useState('');
    const [focus, setFocus] = useState<string | null>(null);
    // Decided but not sent yet (Undo still possible): hidden from the list meanwhile.
    const [hidden, setHidden] = useState<Set<string>>(() => new Set());
    const [toast, setToast] = useState('');
    const queued = useRef<{ batches: { ids: string[]; choice: DupChoice }[]; timer: number } | null>(null);

    useEffect(() => {
        const ctrl = new AbortController();
        void Promise.all([
            api<ResumeFilesResponse>(`/api/candidates/resumes${qs({ orgId, link: 'duplicate', pageSize: DUP_PAGE, page: filePage })}`, { signal: ctrl.signal }),
            api<{ repeats: ResumeRepeat[]; total: number }>(`/api/candidates/resumes/repeats${qs({ orgId, page: repeatPage })}`, { signal: ctrl.signal }),
        ]).then(([res, rep]) => {
            if (ctrl.signal.aborted) return;
            if (!res.ok || !rep.ok) { setLoadError(!res.ok ? res.error : !rep.ok ? rep.error : ''); return; }
            setLoadError('');
            if (filePage > 1 && !res.data.files.length) setFilePage(page => Math.max(1, Math.min(page, Math.ceil(res.data.total / DUP_PAGE))));
            if (repeatPage > 1 && !rep.data.repeats.length) setRepeatPage(page => Math.max(1, Math.min(page, Math.ceil(rep.data.total / DUP_PAGE))));
            setState({ files: res.data.files, total: res.data.total });
            setPicked(prev => { const here = new Set(res.data.files.map(f => f.id)); const next = new Set([...prev].filter(id => here.has(id))); return next.size === prev.size ? prev : next; });
            setRepeats(rep.data);
            setLoadedPages({ files: filePage, repeats: repeatPage });
        });
        return () => ctrl.abort();
    }, [orgId, reloadKey, nonce, filePage, repeatPage]);

    const fail = (res: { error: string; noAccess?: boolean }) => { notify(res.error, 'error'); if (res.noAccess) reportError(res as Parameters<typeof reportError>[0]); };

    /** Sends a decision now. On failure the rows come back. */
    const send = async (batches: { ids: string[]; choice: DupChoice }[]) => {
        let changed = false;
        for (const b of batches) {
            const res = await api<{ updated?: number; deleted?: number }>('/api/candidates/resumes/duplicates', { json: { orgId, action: b.choice === 'new' ? 'update' : 'delete', ids: b.ids } });
            if (!res.ok) { fail(res); setHidden(prev => { const next = new Set(prev); b.ids.forEach(id => next.delete(id)); return next; }); continue; }
            changed = true;
        }
        setNonce(n => n + 1);
        if (changed) onChanged();
    };
    const sendRef = useRef(send);
    const flush = () => {
        const q = queued.current;
        if (!q) return;
        window.clearTimeout(q.timer);
        queued.current = null;
        setToast('');
        void sendRef.current(q.batches);
    };
    const flushRef = useRef(flush);
    // The latest handlers for the Undo timer and for closing the page mid-wait (a decision is never lost).
    useEffect(() => { sendRef.current = send; flushRef.current = flush; });
    useEffect(() => () => flushRef.current(), []);

    const decide = (batches: { ids: string[]; choice: DupChoice }[], label: string) => {
        const live = batches.map(b => ({ ...b, ids: b.ids.filter(id => !hidden.has(id)) })).filter(b => b.ids.length);
        if (!live.length) return;
        flush();
        setHidden(prev => { const next = new Set(prev); live.forEach(b => b.ids.forEach(id => next.add(id))); return next; });
        setPicked(new Set());
        setToast(label);
        queued.current = { batches: live, timer: window.setTimeout(() => flushRef.current(), DUP_UNDO_MS) };
    };
    const undo = () => {
        const q = queued.current;
        if (!q) return;
        window.clearTimeout(q.timer);
        queued.current = null;
        setHidden(prev => { const next = new Set(prev); q.batches.forEach(b => b.ids.forEach(id => next.delete(id))); return next; });
        setToast('');
    };
    const close = () => { if (busy) return; flush(); setVisible(false); setConfirmClear(false); setConfirmAll(false); setMoreOpen(false); };

    const updateAll = async () => {
        flush();
        setBusy('all');
        const res = await api<{ updated: number }>('/api/candidates/resumes/duplicates', { json: { orgId, action: 'update', all: true } });
        setBusy(null);
        setConfirmAll(false);
        if (!res.ok) { fail(res); return; }
        notify(`${formatCount(res.data.updated)} CV${res.data.updated === 1 ? '' : 's'} moved to the new file; the earlier ones are kept as older versions`, 'success');
        setFilePage(1);
        setNonce(n => n + 1);
        onChanged();
    };
    const dismiss = async (r: ResumeRepeat) => {
        setBusy(r.id);
        const res = await api<{ ok: true }>('/api/candidates/resumes/repeats', { json: { orgId, id: r.id } });
        setBusy(null);
        if (!res.ok) { fail(res); return; }
        setNonce(n => n + 1);
    };
    const dismissAll = async () => {
        setBusy('repeats');
        const res = await api<{ ok: true }>('/api/candidates/resumes/repeats', { json: { orgId, action: 'dismiss_all' } });
        setBusy(null);
        if (!res.ok) { fail(res); return; }
        setRepeatPage(1);
        setNonce(n => n + 1);
        onChanged();
    };
    const clear = async () => {
        flush();
        setBusy('clear');
        const res = await api<{ ok: true }>('/api/candidates/resumes/repeats', { json: { orgId, action: 'clear' } });
        setBusy(null);
        setConfirmClear(false);
        setFilePage(1);
        setRepeatPage(1);
        setNonce(n => n + 1);
        if (!res.ok) { fail(res); return; }
        notify('Duplicate review lists cleared', 'success');
        onChanged();
    };

    const open = (id: string) => window.open(`/api/candidates/resumes/${encodeURIComponent(id)}${qs({ orgId, inline: true })}`, '_blank', 'noopener');
    const sugOf = (f: ResumeFile) => f.alreadyKnown?.compare?.suggestion ?? 'check';
    const pageFiles = (state?.files ?? []).filter(f => !hidden.has(f.id));
    const needle = search.trim().toLowerCase();
    const shown = pageFiles.filter(f => (filter === 'all' || sugOf(f) === filter) && (!needle || `${f.candidateName ?? ''} ${f.fileName}`.toLowerCase().includes(needle)));
    const counts = { all: pageFiles.length, new: 0, old: 0, check: 0 };
    pageFiles.forEach(f => { counts[sugOf(f)]++; });
    const waiting = Math.max(0, (state?.total ?? 0) - ((state?.files ?? []).length - pageFiles.length));
    const count = waiting + repeats.total;
    const pickedIds = [...picked].filter(id => shown.some(f => f.id === id));
    const allPicked = shown.length > 0 && shown.every(f => picked.has(f.id));
    const suggestable = shown.filter(f => sugOf(f) !== 'check' && f.alreadyKnown?.compare);
    const sel = shown.find(f => f.id === focus) ?? shown[0] ?? null;
    const paging = loadedPages.files !== filePage || loadedPages.repeats !== repeatPage;
    const who = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
    const togglePick = (id: string, on: boolean) => setPicked(prev => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next; });

    const pagination = (page: number, total: number, setPage: (page: number) => void) => total > DUP_PAGE && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-1 py-2 text-xs text-text-secondary">
            <span>{(page - 1) * DUP_PAGE + 1}–{Math.min(page * DUP_PAGE, total)} of {formatCount(total)}</span>
            <div className="flex gap-1">
                <button type="button" disabled={page <= 1 || !!busy || paging} onClick={() => { flush(); setPage(page - 1); }} className={K_BTN_GHOST}>Previous</button>
                <button type="button" disabled={page * DUP_PAGE >= total || !!busy || paging} onClick={() => { flush(); setPage(page + 1); }} className={K_BTN_GHOST}>Next</button>
            </div>
        </div>
    );
    const tabBtn = (id: 'new' | 'repeat', label: string, n: number) => (
        <button type="button" onClick={() => setTab(id)} aria-pressed={tab === id}
            className={`-mb-px inline-flex h-10 items-center gap-2 border-b-2 px-3 text-sm font-semibold transition-colors ${tab === id ? 'border-primary text-text-primary' : 'border-transparent text-text-secondary hover:text-text-primary'}`}>
            {label}<span className={`rounded-full px-2 py-px text-xs ${tab === id ? 'bg-primary/10 text-primary-dark dark:text-primary-light' : 'bg-surface-elevated text-text-secondary'}`}>{formatCount(n)}</span>
        </button>
    );

    return (
        <>
            <section className={`${K_CARD} flex flex-wrap items-center justify-between gap-2 px-4 py-3`} aria-label="Resume duplicate review">
                <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-text-primary">Resume duplicate review</h2>
                    {state && <StatusPill tone={count ? 'amber' : 'grey'}>{formatCount(count)}</StatusPill>}
                </div>
                <button type="button" onClick={() => setVisible(true)} className={K_BTN}>View duplicates</button>
            </section>
            <Dialog open={visible} onClose={close} size="xxl" labelId="resume-duplicates-title" title="Resume duplicate review"
                description="Pick which CV each person keeps"
                footer={confirmClear ? <>
                    <span className="mr-auto text-sm text-text-secondary">Clear both lists without deciding? Files and history are kept.</span>
                    <button type="button" onClick={() => setConfirmClear(false)} disabled={!!busy} className={K_BTN_GHOST}>Cancel</button>
                    <button type="button" onClick={() => void clear()} disabled={!!busy} className={K_BTN_PRIMARY}>{busy === 'clear' && <Spinner />}Clear both lists</button>
                </> : <>
                    {toast && (
                        <span role="status" className="mr-auto inline-flex items-center gap-3 rounded-[10px] bg-slate-900 px-3 py-2 text-sm text-slate-50 dark:bg-slate-100 dark:text-slate-900">
                            {toast}
                            <button type="button" onClick={undo} className="font-semibold text-cyan-300 hover:underline dark:text-cyan-700">Undo</button>
                        </span>
                    )}
                    <span className="relative">
                        <button type="button" onClick={() => setMoreOpen(o => !o)} aria-expanded={moreOpen} aria-label="More actions" title="More actions" className={`${K_BTN} w-9 px-0`}><span aria-hidden className="text-lg leading-none">⋯</span></button>
                        {moreOpen && (
                            <span className="absolute bottom-11 right-0 z-10 w-56 rounded-xl border border-border bg-surface p-1 shadow-lg">
                                <button type="button" onClick={() => { setMoreOpen(false); setConfirmClear(true); }} disabled={!!busy || !count || !!loadError} className="w-full rounded-lg px-3 py-2 text-left text-sm text-text-primary hover:bg-surface-elevated disabled:opacity-50">
                                    Clear lists without deciding
                                </button>
                            </span>
                        )}
                    </span>
                    <button type="button" onClick={close} disabled={!!busy} className={K_BTN}>Done</button>
                </>}>
                <nav aria-label="Lists" className="-mt-1 mb-3 flex flex-wrap gap-1 border-b border-border">
                    {tabBtn('new', 'New CVs to review', waiting)}
                    {tabBtn('repeat', 'Uploaded again', repeats.total)}
                </nav>
                {loadError && <p role="alert" className="mb-2 text-sm text-error">{loadError} <button type="button" onClick={() => setNonce(n => n + 1)} className="underline">Retry</button></p>}

                {tab === 'new' && (!state || paging ? (
                    <div className="space-y-2">{[0, 1, 2].map(i => <Skeleton key={i} className="h-16 w-full rounded-lg" />)}</div>
                ) : state.total === 0 ? (
                    <p className="py-6 text-sm text-text-secondary">No new CVs waiting for review.</p>
                ) : (
                    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
                        <section aria-label="New CVs to review" className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                                <SearchBox value={search} onChange={setSearch} placeholder="Search name or file" label="Search name or file" className="w-full sm:w-56" />
                                {(['all', 'new', 'old', 'check'] as DupFilter[]).map(id => (
                                    <button key={id} type="button" onClick={() => setFilter(id)} aria-pressed={filter === id}
                                        className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors ${filter === id ? 'border-primary bg-primary text-white' : 'border-border bg-surface text-text-primary hover:bg-surface-elevated'}`}>
                                        {id === 'all' ? 'All' : DUP_SUGGEST[id].label}<span className="font-medium opacity-75">{counts[id]}</span>
                                    </button>
                                ))}
                            </div>

                            <div className={`${K_WELL} mt-3 flex flex-wrap items-center gap-2 px-3 py-2`}>
                                {confirmAll ? (
                                    <>
                                        <span className="text-sm text-text-primary">Use the new file as the CV for all {who(waiting)}? The earlier CVs are kept as older versions.</span>
                                        <span className="ml-auto flex gap-1">
                                            <button type="button" onClick={() => setConfirmAll(false)} disabled={!!busy} className={K_BTN_GHOST}>Cancel</button>
                                            <button type="button" onClick={() => void updateAll()} disabled={!!busy} className={K_BTN_PRIMARY}>{busy === 'all' && <Spinner />}Use new for all {formatCount(waiting)}</button>
                                        </span>
                                    </>
                                ) : (
                                    <>
                                        <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-text-primary">
                                            <input type="checkbox" checked={allPicked} disabled={!!busy || !shown.length} onChange={e => setPicked(e.target.checked ? new Set(shown.map(f => f.id)) : new Set())} className="h-4 w-4 cursor-pointer rounded accent-primary" />
                                            Select shown
                                        </label>
                                        <span className="text-xs text-text-secondary">{pickedIds.length ? `${pickedIds.length} selected` : 'None selected'}</span>
                                        <span className="ml-auto flex flex-wrap gap-1.5">
                                            <button type="button" disabled={!!busy || !pickedIds.length} onClick={() => decide([{ ids: pickedIds, choice: 'old' }], `${who(pickedIds.length)} kept the old CV`)} className={K_BTN}>Keep old CV</button>
                                            <button type="button" disabled={!!busy || !pickedIds.length} onClick={() => decide([{ ids: pickedIds, choice: 'new' }], `${who(pickedIds.length)} moved to the new CV`)} className={K_BTN}>Use new CV</button>
                                            <button type="button" disabled={!!busy || !suggestable.length} title="Take the suggestion on every row shown, except the ones marked Check first"
                                                onClick={() => decide([
                                                    { ids: suggestable.filter(f => sugOf(f) === 'new').map(f => f.id), choice: 'new' },
                                                    { ids: suggestable.filter(f => sugOf(f) === 'old').map(f => f.id), choice: 'old' },
                                                ], `${suggestable.length} suggestion${suggestable.length === 1 ? '' : 's'} accepted`)}
                                                className={K_BTN_PRIMARY}>Accept {suggestable.length} suggestion{suggestable.length === 1 ? '' : 's'}</button>
                                            <button type="button" onClick={() => setConfirmAll(true)} disabled={!!busy || waiting === 0} className={K_BTN_GHOST} title="Every second CV still waiting, on every page">Use new for all {formatCount(waiting)}</button>
                                        </span>
                                    </>
                                )}
                            </div>

                            {shown.length === 0 ? (
                                <p className="py-6 text-sm text-text-secondary">{pageFiles.length ? 'Nothing here matches the filter.' : 'All decided on this page.'}</p>
                            ) : (
                                <ul className="mt-2 space-y-1">
                                    {shown.map(f => {
                                        const k = f.alreadyKnown;
                                        const c = k?.compare ?? null;
                                        const s = sugOf(f);
                                        const on = sel?.id === f.id;
                                        const name = f.candidateName ?? 'Candidate';
                                        return (
                                            <li key={f.id} className={`flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl px-3 py-2.5 transition-colors ${on ? 'bg-primary/5 ring-1 ring-inset ring-primary' : 'hover:bg-surface-elevated'}`}>
                                                <input type="checkbox" checked={picked.has(f.id)} disabled={!!busy} onChange={e => togglePick(f.id, e.target.checked)} aria-label={`Select ${name}`} className="mt-2 h-4 w-4 shrink-0 cursor-pointer rounded accent-primary" />
                                                <button type="button" onClick={() => setFocus(f.id)} aria-pressed={on} className="flex min-w-[14rem] flex-1 flex-col gap-1.5 rounded-md text-left">
                                                    <span className="flex min-w-0 flex-wrap items-center gap-2">
                                                        <Avatar name={f.candidateName ?? f.fileName} size="sm" />
                                                        <span className="min-w-0 truncate text-sm font-semibold text-text-primary">{name}</span>
                                                        {c ? <StatusPill tone={DUP_SUGGEST[s].tone}>{DUP_SUGGEST[s].label}</StatusPill> : <StatusPill tone="grey">No CV on file to compare</StatusPill>}
                                                    </span>
                                                    <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                                                        {k?.previous && (
                                                            <>
                                                                <span className="inline-flex min-w-0 max-w-[15rem] items-center gap-1.5 rounded-md bg-surface-elevated px-2 py-0.5 text-text-secondary">
                                                                    <span className="whitespace-nowrap font-semibold">On file</span><span className="truncate" title={k.previous.fileName}>{k.previous.fileName}</span>
                                                                    {k.previous.uploadedAt && <span className="whitespace-nowrap">{formatDate(k.previous.uploadedAt)}</span>}
                                                                </span>
                                                                <span aria-hidden className="text-text-tertiary">→</span>
                                                            </>
                                                        )}
                                                        <span className="inline-flex min-w-0 max-w-[17rem] items-center gap-1.5 rounded-md bg-primary/10 px-2 py-0.5 text-primary-dark dark:text-primary-light">
                                                            <span className="whitespace-nowrap font-semibold">New</span><span className="truncate" title={f.fileName}>{f.fileName}</span>
                                                            <span className="whitespace-nowrap opacity-80">{formatDate(f.createdAt)}</span>
                                                        </span>
                                                    </span>
                                                    <span className="text-xs text-text-primary">{c?.summary ?? 'Open both files to compare'}<span className="text-text-secondary"> · by {f.deviceLabel ?? f.uploadedByEmail ?? 'someone'}</span></span>
                                                </button>
                                                <span role="group" aria-label={`Which CV ${name} keeps`} className="ml-7 mt-0.5 inline-flex shrink-0 overflow-hidden rounded-[10px] border border-border sm:ml-0">
                                                    <button type="button" disabled={!!busy} onClick={() => decide([{ ids: [f.id], choice: 'old' }], `${name} keeps the old CV`)}
                                                        className={`${SEG} ${c && s === 'old' ? 'bg-primary/10 text-primary-dark dark:text-primary-light' : 'bg-surface text-text-primary hover:bg-surface-elevated'}`}>Keep old</button>
                                                    <button type="button" disabled={!!busy} onClick={() => decide([{ ids: [f.id], choice: 'new' }], `${name} now uses the new CV`)}
                                                        className={`${SEG} border-l border-border ${c && s === 'new' ? 'bg-primary/10 text-primary-dark dark:text-primary-light' : 'bg-surface text-text-primary hover:bg-surface-elevated'}`}>Use new</button>
                                                </span>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                            {pagination(filePage, state.total, setFilePage)}
                        </section>

                        {sel && (
                            <aside aria-label="Compare CVs" className={`${K_WELL} flex flex-col gap-3 self-start px-4 py-4 lg:sticky lg:top-0`}>
                                <div className="flex items-center gap-2.5">
                                    <Avatar name={sel.candidateName ?? sel.fileName} />
                                    <div className="min-w-0">
                                        <p className="truncate text-[15px] font-semibold text-text-primary">{sel.candidateName ?? 'Candidate'}</p>
                                        {sel.alreadyKnown?.sourcedAt && <p className="text-xs text-text-secondary">First sourced {formatDate(sel.alreadyKnown.sourcedAt)}{sel.alreadyKnown.sourcedBy ? ` by ${sel.alreadyKnown.sourcedBy}` : ''}</p>}
                                    </div>
                                </div>
                                {sel.alreadyKnown?.compare ? (
                                    <>
                                        <p className={`rounded-xl px-3 py-2 text-[13px] leading-relaxed ${DUP_SUGGEST[sel.alreadyKnown.compare.suggestion].box}`}>
                                            <span className="font-semibold">Suggested: {DUP_SUGGEST[sel.alreadyKnown.compare.suggestion].label.toLowerCase()}.</span> {sel.alreadyKnown.compare.reason}
                                        </p>
                                        <table className="w-full border-collapse text-xs">
                                            <thead>
                                                <tr className="text-text-secondary"><th scope="col" className="py-1 text-left font-semibold"><span className="sr-only">Detail</span></th><th scope="col" className="px-2 py-1 text-left font-semibold">On file</th><th scope="col" className="px-2 py-1 text-left font-semibold text-primary-dark dark:text-primary-light">New</th></tr>
                                            </thead>
                                            <tbody>
                                                {sel.alreadyKnown.compare.facts.map(x => (
                                                    <tr key={x.label} className="border-t border-border-subtle align-top">
                                                        <th scope="row" className="whitespace-nowrap py-1.5 pr-1 text-left font-medium text-text-secondary">{x.label}</th>
                                                        <td className="break-words px-2 py-1.5 text-text-primary">{x.old}</td>
                                                        <td className={`break-words px-2 py-1.5 ${x.changed ? 'bg-primary/10 font-semibold text-primary-dark dark:text-primary-light' : 'text-text-primary'}`}>{x.new}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </>
                                ) : <p className="text-[13px] text-text-secondary">There is no earlier CV on file to compare with. Open the new file to check it.</p>}
                                <div className="flex gap-2">
                                    {sel.alreadyKnown?.previous && <button type="button" onClick={() => open(sel.alreadyKnown!.previous!.id)} className={`${K_BTN} flex-1`}>Open old CV</button>}
                                    <button type="button" onClick={() => open(sel.id)} className={`${K_BTN} flex-1`}>Open new CV</button>
                                </div>
                                <p className="text-xs text-text-secondary">Use new keeps the old CV as an older version on the profile. Keep old deletes the new copy.</p>
                            </aside>
                        )}
                    </div>
                ))}

                {tab === 'repeat' && (!state || paging ? (
                    <div className="space-y-2">{[0, 1].map(i => <Skeleton key={i} className="h-12 w-full rounded-lg" />)}</div>
                ) : repeats.total === 0 ? (
                    <p className="py-6 text-sm text-text-secondary">No repeated uploads waiting for review.</p>
                ) : (
                    <section aria-label="Uploaded again">
                        <div className={`${K_WELL} flex flex-wrap items-center gap-2 px-3 py-2 text-sm text-text-primary`}>
                            <span>The exact same file was uploaded again, so nothing was saved twice. These are for your information.</span>
                            <button type="button" onClick={() => void dismissAll()} disabled={!!busy} className={`${K_BTN_PRIMARY} ml-auto`}>{busy === 'repeats' && <Spinner />}Dismiss all {formatCount(repeats.total)}</button>
                        </div>
                        <div className="mt-2 overflow-x-auto">
                            <table className={K_TABLE}>
                                <thead><tr><th scope="col" className={K_TH}>Candidate</th><th scope="col" className={K_TH}>File</th><th scope="col" className={K_TH}>Uploaded again</th><th scope="col" className={K_TH}>First uploaded</th><th scope="col" className={K_TH}><span className="sr-only">Action</span></th></tr></thead>
                                <tbody>
                                    {repeats.repeats.map(r => (
                                        <tr key={r.id} className={K_TR}>
                                            <td className={`${K_TD} font-semibold text-text-primary`}>{r.candidateName ?? 'Not linked to a candidate'}</td>
                                            <td className={`${K_TD} max-w-[18rem]`}><button type="button" onClick={() => open(r.fileId)} title={`Open ${r.fileName}`} className="block max-w-full truncate text-left text-primary-dark underline-offset-2 hover:underline dark:text-primary-light">{r.fileName}</button></td>
                                            <td className={K_TD}>{r.againBy ?? 'Someone'} <span className="text-text-secondary">· {formatDate(r.againAt)}</span></td>
                                            <td className={`${K_TD} text-text-secondary`}>{r.firstBy ?? 'Someone'}{r.firstAt ? ` · ${formatDate(r.firstAt)}` : ''}</td>
                                            <td className={`${K_TD} text-right`}><button type="button" onClick={() => void dismiss(r)} disabled={!!busy} className={K_BTN_GHOST} title="Seen: take it off this list (the note in the person's history stays)">{busy === r.id ? <Spinner /> : 'Dismiss'}</button></td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        {pagination(repeatPage, repeats.total, setRepeatPage)}
                    </section>
                ))}
            </Dialog>
        </>
    );
}
type Source = { state: 'unknown' | 'none' | 'unsupported' } | { state: 'remembered'; name: string };
type LinkFilter = '' | 'linked' | 'unlinked' | 'rejected' | 'other' | 'attention' | 'duplicate' | 'reading';
type Loaded = { key: string; data: ResumeFilesResponse | null; error: string };

/** Phase 2 / 4: has the file's text been read, and have its details been read into the candidate. Reasons sit in the tooltip. */
const awaitingRead = (f: ResumeFile) => !f.removed && !f.other && (['pending', 'working', 'scan', 'scanning'].includes(f.textStatus) || (f.textStatus === 'ready' && ['pending', 'working'].includes(f.extractStatus)));
const canRetryParsing = (f: ResumeFile) => !f.removed && !f.other && (f.textStatus === 'unreadable' || f.textStatus === 'failed' || f.textStatus === 'ready' && f.extractStatus === 'failed');

function TextStatus({ f }: { f: ResumeFile }) {
    const [now] = useState(Date.now);
    if (f.extractError === 'Reading cancelled by recruiter') return <span className="text-text-secondary">Reading cancelled</span>;
    if (awaitingRead(f) && now - new Date(f.createdAt).getTime() > 86_400_000) return <span className="text-amber-700" title={f.extractError || f.textError || undefined}>Reading delayed · open or cancel</span>;
    if (f.removed) return <span className="text-amber-700 dark:text-amber-400" title={f.textError ?? undefined}>Removed: not a resume</span>;
    if (f.other) return <span className="text-text-secondary" title={f.textError ?? undefined}>Other document (kept)</span>;
    if (canRetryParsing(f)) return <span className="text-amber-700 dark:text-amber-400" title={f.textError || f.extractError || undefined}>Needs review</span>;
    if (f.textStatus !== 'ready') return <span className="text-text-tertiary" title={f.textError ?? undefined}>{TEXT_STATUS_LABELS[f.textStatus]}</span>;
    if (f.extractStatus === 'done') return <span className="text-text-secondary">Details read</span>;
    if (f.extractStatus === 'skipped') return <span className="text-text-secondary">Read</span>;
    return <span className="text-text-tertiary" title={f.extractError ?? undefined}>Read · details soon</span>;
}
type Zip = { done: number; total: number; part: number; skipped: number; phase: 'listing' | 'saving' | 'done' };

const VERDICT_TONE: Record<PickVerdict, string> = {
    ok: 'text-text-tertiary',
    date: 'text-text-tertiary',
    type: 'text-text-tertiary',
    size: 'text-red-700 dark:text-red-400',
};

function fmtSize(bytes: number): string {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function startOfDay(day: string): number | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null;
}
function endOfDay(day: string): number | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999).getTime() : null;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function sha256Hex(file: File): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** Runs `worker` over `items`, at most `size` at a time. */
async function pool<T>(items: T[], size: number, worker: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    const lane = async () => {
        while (next < items.length) {
            const item = items[next];
            next += 1;
            await worker(item);
        }
    };
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, lane));
}

/** PUT the bytes to a one-time upload link (the request supabase-js makes, by hand so the progress bar can move). */
function putFile(
    signedUrl: string, file: File, contentType: string, onProgress: (sent: number) => void, register: (xhr: XMLHttpRequest | null) => void,
): Promise<'ok' | 'cancelled' | string> {
    return new Promise(resolve => {
        const xhr = new XMLHttpRequest();
        register(xhr);
        xhr.open('PUT', signedUrl);
        xhr.setRequestHeader('x-upsert', 'true');
        const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        if (anon) { xhr.setRequestHeader('apikey', anon); xhr.setRequestHeader('Authorization', `Bearer ${anon}`); }
        xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress(Math.min(e.loaded, file.size)); };
        xhr.onload = () => {
            register(null);
            resolve(xhr.status >= 200 && xhr.status < 300 ? 'ok'
                : xhr.status === 413 ? 'Larger than storage allows'
                : xhr.status === 415 ? 'Storage refused this file type'
                : `Upload failed (${xhr.status})`);
        };
        xhr.onerror = () => { register(null); resolve('The connection dropped'); };
        xhr.onabort = () => { register(null); resolve('cancelled'); };
        const body = new FormData();
        body.append('cacheControl', '3600');
        // The stored type comes from the extension (the server decided it); a laptop may report no type for .doc files.
        body.append('', new File([file], file.name, { type: contentType }));
        xhr.send(body);
    });
}

function saveBlob(blob: Blob, name: string) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

type SavePicker = (options: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<{
    createWritable(): Promise<{ write(chunk: Uint8Array): Promise<void>; close(): Promise<void> }>;
}>;

function ProgressBar({ fraction, label }: { fraction: number; label: string }) {
    const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
    return (
        <span className="block h-1.5 w-full overflow-hidden rounded-full bg-border" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <span className="block h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
        </span>
    );
}

/** One stage of the background work: how many files are through it, as a number and a bar. */
function Stage({ label, value, of, hint }: { label: string; value: number; of: number; hint?: React.ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className={K_LABEL}>{label}</dt>
            <dd className="mt-0.5 text-base font-semibold tabular-nums text-text-primary">{formatCount(Math.max(0, value))}</dd>
            <dd className="mt-1.5"><ProgressBar fraction={of ? Math.max(0, value) / of : 0} label={label} /></dd>
            {hint && <dd className="mt-1.5 truncate text-xs text-text-tertiary">{hint}</dd>}
        </div>
    );
}

/** "today", "yesterday", "9 days ago". */
function ago(iso: string | null): string {
    if (!iso) return 'never';
    const days = daysSince(iso);
    return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${formatCount(days)} days ago`;
}

/** Why a file is in "Needs attention", in HR's words. */
function attentionOf(f: ResumeFile): { kind: string; why: string } {
    if (f.other) return { kind: 'Other document', why: (f.textError ?? 'Kept, not matched to a candidate').replace(/^Other document \(kept, not matched\): /, '') };
    if (f.textStatus === 'ready' && f.extractStatus === 'failed') return { kind: 'Needs review', why: 'The text was read, but the candidate details could not be extracted.' };
    return { kind: 'Needs review', why: f.textError ?? 'The text of this file could not be read.' };
}

export default function ResumesView({ orgId, readingRequest = 0, importRequest = 0, refreshVersion = 0, onDataChanged }: { orgId: string; readingRequest?: number; importRequest?: number; refreshVersion?: number; onDataChanged?: () => void }) {
    const { sources: configuredSources, error: sourceError } = useRecruitmentSources(orgId);
    const sources = { ...configuredSources, employee_referral: 'Referral' };
    const [workspace, setWorkspace] = useState<'library' | 'import' | 'attention'>(importRequest ? 'import' : 'library');
    const [seenImportRequest, setSeenImportRequest] = useState(importRequest);
    if (seenImportRequest !== importRequest) { setSeenImportRequest(importRequest); setWorkspace('import'); }
    const { notify, reportError } = useUi();
    const mounted = useRef(true);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

    // ---- who is uploading ---------------------------------------------------------------------------------------------
    // Owner 2026-11-11: uploads are filed under the signed-in person's name. The server takes it from the login and
    // sends it back with the totals, so there is nothing to choose and nothing kept in this browser.
    /** The library's totals, also this person's last upload. */
    const [summary, setSummary] = useState<ResumeSummary | null>(null);
    const uploader = summary?.uploader ?? null;
    const mine = useMemo(() => (uploader ? summary?.devices.find(d => d.label === uploader) ?? null : null), [summary, uploader]);
    const [pickRange, setPickRange] = useState({ from: '', to: '' });
    const range = useMemo(() => ({ from: startOfDay(pickRange.from) ?? -Infinity, to: endOfDay(pickRange.to) ?? Infinity }), [pickRange]);
    const [raw, setRaw] = useState<Picked[] | null>(null);
    const [overrides, setOverrides] = useState<Record<string, boolean>>({});
    const [showAll, setShowAll] = useState(false);
    const folderInput = useRef<HTMLInputElement | null>(null);
    // Owner 2026-11-16: where these resumes came from (optional): own search, a job portal, a vendor and its name.
    const [uploadSource, setUploadSource] = useState<UploadSource | null>(null);
    const [batchRole, setBatchRole] = useState('');
    const [fileDetails, setFileDetails] = useState<Record<string, { source?: UploadSource; sourcedRole?: string | null }>>({});
    const [previewPage, setPreviewPage] = useState(0);
    const [roleTitles, setRoleTitles] = useState<string[]>([]);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ positions: { title: string }[] }>(`/api/candidates/positions${qs({ orgId, view: 'picker' })}`, { signal: ctrl.signal }).then(res => {
            if (!ctrl.signal.aborted && res.ok) setRoleTitles([...new Set(res.data.positions.map(p => p.title))]);
        });
        return () => ctrl.abort();
    }, [orgId]);
    const detailsFor = (p: Picked) => ({
        source: fileDetails[p.key]?.source ?? uploadSource ?? sourceFromResumeName(p.file.name),
        sourcedRole: fileDetails[p.key]?.sourcedRole !== undefined ? fileDetails[p.key].sourcedRole : batchRole.trim() || null,
    });
    const filesInput = useRef<HTMLInputElement | null>(null);

    const picked = useMemo(() => (raw ?? []).map(p => {
        const verdict = pickVerdict(p.file, range);
        return { ...p, verdict, ticked: overrides[p.key] ?? verdict === 'ok' };
    }), [raw, range, overrides]);
    const selected = useMemo(() => picked.filter(p => p.ticked), [picked]);
    const selectedBytes = useMemo(() => selected.reduce((n, p) => n + p.file.size, 0), [selected]);
    const counts = useMemo(() => {
        const c: Record<PickVerdict, number> = { ok: 0, date: 0, type: 0, size: 0 };
        for (const p of picked) c[p.verdict] += 1;
        return c;
    }, [picked]);
    const visibleRows = useMemo(() => (showAll ? picked : picked.filter(p => p.ticked)), [picked, showAll]);
    const pickPage = Math.min(previewPage, Math.max(0, Math.ceil(visibleRows.length / PICK_ROWS) - 1));

    const fromFileList = (list: FileList | null): Picked[] => Array.from(list ?? []).map(file => {
        const rel = file.webkitRelativePath || '';
        const folder = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : null;
        return { key: `${rel || file.name}|${file.size}|${file.lastModified}`, file, folder };
    });
    /** Every upload path stops here so HR can review sources and roles before any bytes are sent. */
    const takeFiles = (next: Picked[]) => {
        if (folderInput.current) folderInput.current.value = '';
        if (filesInput.current) filesInput.current.value = '';
        if (!next.length) { notify('No files in that folder', 'info'); return; }
        setRaw(next);
        setOverrides({});
        setShowAll(false);
        setRun(null);
        setFileDetails({});
        setPreviewPage(0);
    };

    // Phase 3: the remembered Downloads folder (Chrome / Edge). One click reads it for review.
    // Owner 2026-11-11: it is the "source folder", shown by name with Change and Forget, so it is chosen once and
    // seen every time. Looked up after the page is on screen (the server cannot know what this browser remembers).
    const [source, setSource] = useState<Source>({ state: 'unknown' });
    useEffect(() => {
        let live = true;
        void (async (): Promise<Source> => {
            if (!canRememberFolder()) return { state: 'unsupported' };
            const handle = await loadFolder();
            return handle ? { state: 'remembered', name: handle.name } : { state: 'none' };
        })().then(next => { if (live) setSource(next); });
        return () => { live = false; };
    }, []);
    const [scanning, setScanning] = useState(false);
    const syncSource = async () => {
        if (uploading || scanning || source.state !== 'remembered') return;
        setScanning(true);
        try {
            const handle = await loadFolder();
            if (!handle) {
                setSource({ state: 'none' });
                notify('The source folder is no longer remembered. Choose the source folder again to sync it.', 'info');
                return;
            }
            if (!(await ensureReadable(handle))) {
                notify(`The browser did not allow reading ${handle.name}. Allow it, or choose another source folder.`, 'info');
                return;
            }
            setSource({ state: 'remembered', name: handle.name });
            const found = await listFolderFiles(handle);
            takeFiles(found.map(({ file, folder }) => ({ key: `${folder}/${file.name}|${file.size}|${file.lastModified}`, file, folder })));
        } catch (e) {
            notify(e instanceof Error && e.message ? e.message : 'Could not read the folder', 'error');
        } finally {
            if (mounted.current) setScanning(false);
        }
    };
    const forgetThisFolder = async () => { await forgetFolder(); setSource({ state: 'none' }); notify('Source folder forgotten', 'info'); };
    /** "Choose folder" / "Change": the browser's folder window, once. Nothing is uploaded by this. */
    const chooseSource = async () => {
        if (uploading || scanning) return;
        try {
            const handle = await pickFolder();
            if (!handle || !mounted.current) return;
            setSource({ state: 'remembered', name: handle.name });
            notify(`${handle.name} is the source folder now`, 'success');
        } catch (e) {
            notify(e instanceof Error && e.message ? e.message : 'Could not open the folder', 'error');
        }
    };
    // Files dragged onto the page (owner 2026-11-11): shown for review like "Choose files"; nothing uploads by itself.
    // Owner 2026-11-12: "Review a folder" is gone (it had become the same button as Upload new resumes); reviewing
    // before sending is what Choose files and dropping are for.
    const [dropping, setDropping] = useState(false);
    const onDrop = (e: React.DragEvent) => {
        e.preventDefault();
        setDropping(false);
        if (uploading || scanning) return;
        // A dropped folder arrives as an entry with no size and no type: only real files are taken.
        const dropped = Array.from(e.dataTransfer.files).filter(file => file.size > 0);
        if (!dropped.length) { notify('Drop PDF or Word files; for a whole folder use Bulk upload folder', 'info'); return; }
        takeFiles(dropped.map(file => ({ key: `${file.name}|${file.size}|${file.lastModified}`, file, folder: null })));
    };
    const tick = (key: string, on: boolean) => setOverrides(o => ({ ...o, [key]: on }));
    const tickAll = (on: boolean) => setOverrides(Object.fromEntries(picked.map(p => [p.key, on && p.verdict !== 'type' && p.verdict !== 'size'])));

    // ---- upload run --------------------------------------------------------------------------------------------------
    const [run, setRun] = useState<Run | null>(null);
    const stopRef = useRef(false);
    const xhrs = useRef(new Set<XMLHttpRequest>());
    const uploading = run?.phase === 'running';
    const patchRun = (patch: Partial<Run>) => { if (mounted.current) setRun(r => (r ? { ...r, ...patch } : r)); };

    /** Bumped after an upload or a delete so the list and the summary below refetch. */
    const [revision, setRevision] = useState(0);
    const nonce = revision + refreshVersion;
    const reloadLibrary = () => setRevision(n => n + 1);
    const profile = useCandidateProfile(orgId, () => { reloadLibrary(); onDataChanged?.(); });

    const startUpload = async (files: Picked[]) => {
        if (!files.length || uploading) return;
        const missing = files.find(file => { const { source } = detailsFor(file); return source.kind === 'employee_referral' && !source.referrerId; });
        if (missing) { notify(`Choose the referring employee for ${missing.file.name} before uploading.`, 'error'); return; }
        stopRef.current = false;
        const bytesTotal = files.reduce((n, p) => n + p.file.size, 0);
        setRun({ phase: 'running', total: files.length, done: 0, uploaded: 0, duplicates: 0, known: [], failed: [], bytesTotal, bytesDone: 0, current: '' });
        const failed: Failure[] = [];
        const known: Run['known'] = [];
        const inFlight = new Map<string, number>();
        let done = 0, uploaded = 0, duplicates = 0, bytesDone = 0;
        // Sent to storage, waiting for the batch to be confirmed: counted as uploaded on screen at once (owner
        // 2026-11-11: the count sat at 0 until a whole batch of 50 was through), and corrected by the confirmation.
        let awaiting = 0;
        // The last file named stays on its line. It used to be cleared between files, which took the line away and
        // put it back many times a second, and the whole panel jumped up and down with it (owner 2026-11-11).
        let lastName = '';
        const report = (current = '') => {
            if (current) lastName = current;
            let sending = 0;
            for (const n of inFlight.values()) sending += n;
            patchRun({ done, uploaded: uploaded + awaiting, duplicates, known: [...known], failed: [...failed], bytesDone: bytesDone + sending, current: lastName });
        };
        const giveUp = (p: Picked, reason: string) => { failed.push({ key: p.key, name: p.file.name, reason }); done += 1; bytesDone += p.file.size; };

        for (let i = 0; i < files.length && !stopRef.current; i += RESUME_BATCH) {
            const chunk = files.slice(i, i + RESUME_BATCH);
            const hashes = new Map<string, string>();
            await pool(chunk, PARALLEL, async p => {
                if (stopRef.current) return;
                try { hashes.set(p.key, await sha256Hex(p.file)); } catch { giveUp(p, 'Could not read the file'); }
                report(p.file.name);
            });
            if (stopRef.current) break;
            const toSend = chunk.filter(p => hashes.has(p.key));
            if (!toSend.length) continue;

            const prepared = await api<{ files: PreparedUpload[] }>('/api/candidates/resumes', {
                json: {
                    orgId,
                    files: toSend.map((p, index) => ({
                        index, name: p.file.name, size: p.file.size, sha256: hashes.get(p.key),
                        modifiedAt: new Date(p.file.lastModified).toISOString(), folder: p.folder,
                        ...detailsFor(p),
                    })),
                },
            });
            if (!prepared.ok) {
                if (prepared.noAccess) { reportError(prepared); return; }
                for (const p of toSend) giveUp(p, prepared.error);
                report();
                if (prepared.status === 503) break; // the database update is missing: no point going on
                continue;
            }

            const uploads: { p: Picked; slot: PreparedUpload }[] = [];
            for (const slot of prepared.data.files) {
                const p = toSend[slot.index];
                if (!p) continue;
                if (slot.outcome === 'duplicate') {
                    duplicates += 1; done += 1; bytesDone += p.file.size;
                    if (slot.existing) known.push({ name: slot.existing.candidateName ?? slot.existing.fileName, by: slot.existing.uploadedBy });
                }
                else if (slot.outcome === 'rejected' || !slot.signedUrl || !slot.id) giveUp(p, slot.reason ?? 'Rejected');
                else uploads.push({ p, slot });
            }
            report();

            const sent = new Map<string, Picked>();
            await pool(uploads, PARALLEL, async ({ p, slot }) => {
                if (stopRef.current) return;
                let result: string = 'The upload did not go through';
                for (let attempt = 1; attempt <= ATTEMPTS && !stopRef.current; attempt += 1) {
                    result = await putFile(
                        slot.signedUrl as string, p.file, slot.contentType ?? p.file.type,
                        bytes => { inFlight.set(p.key, bytes); report(p.file.name); },
                        xhr => { if (xhr) xhrs.current.add(xhr); else xhrs.current.forEach(x => { if (x.readyState === 4) xhrs.current.delete(x); }); },
                    );
                    if (result === 'ok' || result === 'cancelled') break;
                    await sleep(1000 * attempt);
                }
                inFlight.delete(p.key);
                if (result === 'ok') { sent.set(slot.id as string, p); done += 1; bytesDone += p.file.size; awaiting += 1; }
                else if (result !== 'cancelled') giveUp(p, result);
                report();
            });

            if (sent.size) {
                const ids = [...sent.keys()];
                const confirmed = await api<ResumeConfirmResponse>('/api/candidates/resumes/confirm', { json: { orgId, ids } });
                awaiting -= ids.length;
                if (!confirmed.ok) {
                    for (const id of ids) { const p = sent.get(id) as Picked; failed.push({ key: p.key, name: p.file.name, reason: confirmed.error }); }
                } else {
                    uploaded += confirmed.data.ready.length;
                    for (const id of confirmed.data.missing) { const p = sent.get(id); if (p) failed.push({ key: p.key, name: p.file.name, reason: 'Did not reach storage; try again' }); }
                }
                report();
            }
        }
        xhrs.current.clear();
        if (!mounted.current) return;
        patchRun({ phase: stopRef.current ? 'stopped' : 'done', current: '' });
        reloadLibrary();
        if (uploaded) notify(`${formatCount(uploaded)} ${uploaded === 1 ? 'resume' : 'resumes'} uploaded`, 'success');
    };

    const stopUpload = () => { stopRef.current = true; xhrs.current.forEach(x => x.abort()); };
    const retryFailed = () => {
        if (!run?.failed.length) return;
        const keys = new Set(run.failed.map(f => f.key));
        void startUpload(picked.filter(p => keys.has(p.key)));
    };

    // Leaving the page mid-upload loses the rest of the run; the browser asks first.
    useEffect(() => {
        if (!uploading) return;
        const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [uploading]);

    // ---- the library -------------------------------------------------------------------------------------------------
    const [preset, setPreset] = useState<Preset>('year');
    const [custom, setCustom] = useState({ from: '', to: '' });
    const [deviceFilter, setDeviceFilter] = useState('');
    const [sourceFilter, setSourceFilter] = useState('');
    const [roleFilter, setRoleFilter] = useState('');
    const [roleDebounced, setRoleDebounced] = useState('');
    useEffect(() => { const t = setTimeout(() => setRoleDebounced(roleFilter.trim()), 300); return () => clearTimeout(t); }, [roleFilter]);
    const [linkFilter, setLinkFilter] = useState<LinkFilter>('');
    const [q, setQ] = useState('');
    const [qDebounced, setQDebounced] = useState('');
    useEffect(() => { const t = setTimeout(() => setQDebounced(q.trim()), 300); return () => clearTimeout(t); }, [q]);
    const listRange = useMemo(() => {
        if (preset === 'all') return { from: null, to: null };
        if (preset === 'year') { const r = thisYearRange(); return { from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString() }; }
        const f = startOfDay(custom.from);
        const t = endOfDay(custom.to);
        return { from: f ? new Date(f).toISOString() : null, to: t ? new Date(t).toISOString() : null };
    }, [preset, custom]);
    const listParams = useMemo(
        () => ({ orgId, from: listRange.from, to: listRange.to, q: qDebounced, device: deviceFilter, link: linkFilter, source: sourceFilter, sourcedRole: roleDebounced }),
        [orgId, listRange, qDebounced, deviceFilter, linkFilter, sourceFilter, roleDebounced],
    );
    const filtersKey = JSON.stringify(listParams);
    // The page belongs to one set of filters: a changed filter starts again at page 1 without an effect.
    const [pageState, setPageState] = useState({ key: filtersKey, page: 1 });
    const page = pageState.key === filtersKey ? pageState.page : 1;
    const setPage = (next: (p: number) => number) => setPageState({ key: filtersKey, page: Math.max(1, next(page)) });

    const key = JSON.stringify([listParams, page, nonce]);
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<ResumeFilesResponse>(`/api/candidates/resumes${qs({ ...listParams, page, pageSize: PAGE_SIZE })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { if (res.noAccess) reportError(res); setLoaded({ key, data: null, error: res.error }); return; }
            setLoaded({ key, data: res.data, error: '' });
        });
        return () => ctrl.abort();
    }, [key, listParams, page, reportError]);
    const loading = loaded?.key !== key;
    const files = loaded?.data?.files ?? [];
    const total = loaded?.data?.total ?? 0;
    const [parsedReview,setParsedReview]=useState<{id:string;details:unknown;confirmed:boolean}|null>(null);
    const reviewParsed=async(id:string)=>{const res=await api<{extracted:unknown;extraction_confirmed_at:string|null}>(`/api/candidates/resumes/${id}${qs({orgId,parsed:1})}`);if(res.ok)setParsedReview({id,details:res.data.extracted,confirmed:!!res.data.extraction_confirmed_at});else reportError(res);};
    const [editing, setEditing] = useState<{ file: ResumeFile; source: UploadSource; sourcedRole: string } | null>(null);
    const [savingDetails, setSavingDetails] = useState(false);
    const editDetails = (f: ResumeFile) => setEditing({ file: f, source: { kind: f.sourceKind, name: f.sourceName, referrerId: f.referrerId }, sourcedRole: f.sourcedRole ?? '' });
    const needsDirectory = uploadSource?.kind === 'employee_referral' || editing?.source.kind === 'employee_referral'
        || Object.values(fileDetails).some(f => f.source?.kind === 'employee_referral');
    const [directoryResult, setDirectoryResult] = useState<{ orgId: string; options: MenuOption[]; error: string } | null>(null);
    const currentDirectory = directoryResult?.orgId === orgId ? directoryResult : null;
    useEffect(() => {
        if (!needsDirectory || currentDirectory) return;
        const ctrl = new AbortController();
        type Employee = { id: string; name: string; department: string | null; code: string };
        void api<{ people: Employee[] }>(`/api/candidates/resumes${qs({ orgId, view: 'referrers' })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            setDirectoryResult({ orgId, error: res.ok ? '' : res.error, options: res.ok ? res.data.people.map(p => ({
                value: p.id, label: p.name, sub: [p.department, p.code].filter(Boolean).join(' · '),
            })) : [] });
        });
        return () => ctrl.abort();
    }, [needsDirectory, orgId, currentDirectory]);
    const directory = { options: currentDirectory?.options ?? [], error: currentDirectory?.error ?? '', loading: !currentDirectory, retry: () => setDirectoryResult(null) };
    const saveDetails = async () => {
        if (!editing) return;
        setSavingDetails(true);
        const res = await api<{ ok: true }>(`/api/candidates/resumes/${editing.file.id}`, { method: 'PATCH', json: { orgId, metadata: { source: editing.source, sourcedRole: editing.sourcedRole.trim() || null } } });
        setSavingDetails(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        setEditing(null);
        reloadLibrary();
        notify('Resume details saved', 'success');
    };

    // Tick boxes (owner 2026-11-10): the selection belongs to one page of one filter; another page starts empty.
    const [markedState, setMarkedState] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] });
    const marked = markedState.key === key ? markedState.ids : [];
    const setMarked = (ids: string[]) => setMarkedState({ key, ids });
    const toggleMarked = (id: string) => setMarked(marked.includes(id) ? marked.filter(x => x !== id) : [...marked, id]);
    const allOnPage = files.length > 0 && files.every(f => marked.includes(f.id));

    useEffect(() => {
        const ctrl = new AbortController();
        void api<ResumeSummary>(`/api/candidates/resumes/summary${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (!ctrl.signal.aborted && res.ok) setSummary(res.data);
        });
        return () => ctrl.abort();
    }, [orgId, nonce]);

    // Live progress while the background readers work (text, scanned files, then details; see POLL_MS / NUDGE_MS above).
    const stillToDo = (summary?.textPending ?? 0) + (summary?.extractPending ?? 0);
    const reading = stillToDo > 0;
    useEffect(() => {
        if (!reading) return;
        const ctrl = new AbortController();
        const t = setTimeout(() => {
            void Promise.all([
                api<ResumeSummary>(`/api/candidates/resumes/summary${qs({ orgId })}`, { signal: ctrl.signal }),
                api<ResumeFilesResponse>(`/api/candidates/resumes${qs({ ...listParams, page, pageSize: PAGE_SIZE })}`, { signal: ctrl.signal }),
            ]).then(([s, l]) => {
                if (ctrl.signal.aborted) return;
                if (s.ok) setSummary(s.data);
                if (l.ok) setLoaded({ key, data: l.data, error: '' });
            });
        }, POLL_MS);
        return () => { clearTimeout(t); ctrl.abort(); };
    }, [reading, summary, orgId, listParams, page, key]);
    useEffect(() => {
        if (!reading) return;
        let running = false;
        const nudge = () => {
            if (running) return;
            running = true;
            void api('/api/candidates/resumes/read', { json: { orgId } }).finally(() => { running = false; });
        };
        const t = setInterval(nudge, NUDGE_MS);
        return () => clearInterval(t);
    }, [reading, orgId]);

    // The few files that need a person (owner 2026-11-11): text or details that could not be read, and the documents
    // kept aside. Asked again after an upload or a delete, and when the background reading finishes.
    const [attention, setAttention] = useState<{ files: ResumeFile[]; total: number; others: ResumeFile[]; otherTotal: number; removed: ResumeFile[] } | null>(null);
    // Owner 2026-11-15 (to the mockup): files removed as not resumes are in the list too, newest first, with "Allow
    // re-upload" and "It was a JD, fine" (which hides that row on this browser).
    const [dismissed, setDismissed] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('cand-resumes-dismissed') ?? '[]') as string[]; } catch { return []; } });
    const dismiss = (id: string) => setDismissed(ids => { const next = [...ids, id]; try { localStorage.setItem('cand-resumes-dismissed', JSON.stringify(next.slice(-200))); } catch { /* fine */ } return next; });
    useEffect(() => {
        const ctrl = new AbortController();
        void Promise.all([
            api<ResumeFilesResponse>(`/api/candidates/resumes${qs({ orgId, link: 'attention', pageSize: ATTENTION_ROWS })}`, { signal: ctrl.signal }),
            api<ResumeFilesResponse>(`/api/candidates/resumes${qs({ orgId, link: 'other', pageSize: OTHER_ROWS })}`, { signal: ctrl.signal }),
            api<ResumeFilesResponse>(`/api/candidates/resumes${qs({ orgId, link: 'rejected', pageSize: OTHER_ROWS })}`, { signal: ctrl.signal }),
        ]).then(([a, o, rj]) => {
            if (ctrl.signal.aborted) return;
            setAttention({ files: a.ok ? a.data.files : [], total: a.ok ? a.data.total : 0, others: o.ok ? o.data.files : [], otherTotal: o.ok ? o.data.total : 0, removed: rj.ok ? rj.data.files : [] });
        });
        return () => ctrl.abort();
    }, [orgId, nonce, reading]);
    // Ticked rows of the Needs attention list; a row that is gone (deleted, or read since) drops out by itself.
    const [attnMarkedIds, setAttnMarkedIds] = useState<string[]>([]);
    const attnRows = attention ? [...attention.others, ...attention.files, ...attention.removed.filter(f => !dismissed.includes(f.id))] : [];
    const attnMarked = attnRows.filter(f => attnMarkedIds.includes(f.id));
    const attnAll = attnRows.length > 0 && attnMarked.length === attnRows.length;
    const toggleAttn = (id: string) => setAttnMarkedIds(ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]));
    const listRef = useRef<HTMLElement | null>(null);
    const showInList = (link: LinkFilter) => { setWorkspace('library'); setPreset('all'); setLinkFilter(link); if (link === 'reading') { setQ(''); setDeviceFilter(''); setSourceFilter(''); setRoleFilter(''); } requestAnimationFrame(() => listRef.current?.scrollIntoView({ block: 'start' })); };

    useEffect(() => {
        if (readingRequest) showInList('reading');
        // A new request opens the queue even when the Resumes screen is already mounted.
    }, [readingRequest]);
    const [cancelling, setCancelling] = useState<string | null>(null);
    const cancelReading = async (f: ResumeFile) => {
        if (cancelling) return;
        setCancelling(f.id);
        const res = await api(`/api/candidates/resumes/${encodeURIComponent(f.id)}`, { method: 'PATCH', json: { orgId, cancelReading: true } });
        setCancelling(null);
        if (!res.ok) { reportError(res); return; }
        notify(`Reading cancelled for ${f.fileName}. The original file is kept.`, 'success');
        reloadLibrary();
    };

    /** Open reads the file (a PDF in the browser's viewer, a .docx as a page); download saves the original. */
    const openFile = (f: ResumeFile, inline = true) => { window.open(`/api/candidates/resumes/${encodeURIComponent(f.id)}${qs({ orgId, inline })}`, '_blank', 'noopener'); };

    // Owner 2026-11-15, Needs attention: "This is a resume" on a kept-aside document, "Attach to candidate" on a file
    // that could not be read, "Allow re-upload" on a file removed as not a resume.
    const [markBusy, setMarkBusy] = useState(false);
    const markResume = async (targets: ResumeFile[]) => {
        const docs = targets.filter(f => f.other);
        if (!docs.length || markBusy) return;
        setMarkBusy(true);
        let done = 0;
        for (const f of docs) {
            const res = await api<{ ok: true }>(`/api/candidates/resumes/${encodeURIComponent(f.id)}/mark`, { json: { orgId, as: 'resume' } });
            if (res.ok) done += 1; else { notify(res.error, 'error'); if (res.noAccess) { reportError(res); break; } }
        }
        if (!mounted.current) return;
        setMarkBusy(false);
        if (done) { notify(`${formatCount(done)} ${done === 1 ? 'file is' : 'files are'} now a resume: matched by email or phone, details being read`, 'success'); setAttnMarkedIds([]); reloadLibrary(); }
    };
    const attachTo = async (f: ResumeFile, candidateId: string, name: string) => {
        setMarkBusy(true);
        const res = await api<{ ok: true }>(`/api/candidates/resumes/${encodeURIComponent(f.id)}`, { method: 'PATCH', json: { orgId, candidateId } });
        if (!mounted.current) return;
        setMarkBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        notify(`${f.fileName} attached to ${name}`, 'success');
        reloadLibrary();
    };
    /** "Create candidate" on a read, unlinked file: a record named from the file, with this resume attached. */
    const createCandidateFor = async (f: ResumeFile) => {
        const fullName = f.fileName.replace(/\.[^.]+$/, '').replace(/[_\-.]+/g, ' ').replace(/\b(cv|resume|bio ?data|profile|updated|final|new|\d{2,4})\b/gi, ' ').replace(/\s+/g, ' ').trim();
        if (!fullName) { notify('Could not read a name from the file name. Add the candidate from the Candidates tab, then attach the file.', 'info'); return; }
        setMarkBusy(true);
        const made = await api<{ record: CandidateRecord }>('/api/candidates', { json: { orgId, fullName, candidateSource: 'Resume' } });
        if (!made.ok) { if (mounted.current) setMarkBusy(false); notify(made.error, 'error'); if (made.noAccess) reportError(made); return; }
        const res = await api<{ ok: true }>(`/api/candidates/resumes/${encodeURIComponent(f.id)}`, { method: 'PATCH', json: { orgId, candidateId: made.data.record.candidateId } });
        if (!mounted.current) return;
        setMarkBusy(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        notify(`${made.data.record.fullName} created and ${f.fileName} attached. Edit the details from the Candidates tab.`, 'success');
        reloadLibrary();
    };
    const allowReupload = async (f: ResumeFile) => {
        setMarkBusy(true);
        const res = await api<{ ok: true }>(`/api/candidates/resumes/${encodeURIComponent(f.id)}/mark`, { json: { orgId, as: 'reupload' } });
        if (!mounted.current) return;
        setMarkBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        notify(`Upload ${f.fileName} again: it will be kept as a resume this time`, 'success');
    };
    const retryParsing = async (f: ResumeFile) => {
        setMarkBusy(true);
        const res = await api<{ ok: true }>(`/api/candidates/resumes/${encodeURIComponent(f.id)}/mark`, { json: { orgId, as: 'retry' } });
        if (!mounted.current) return;
        setMarkBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        notify(`${f.fileName} queued for parsing.`, 'success');
        reloadLibrary();
    };

    const [deleteTargets, setDeleteTargets] = useState<ResumeFile[]>([]);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [deleteBusy, setDeleteBusy] = useState(false);
    const askDelete = (targets: ResumeFile[]) => { if (targets.length) { setDeleteTargets(targets); setDeleteOpen(true); } };
    const doDelete = async () => {
        if (!deleteTargets.length) return;
        setDeleteBusy(true);
        const res = await api<{ deleted: number }>('/api/candidates/resumes/delete', { json: { orgId, ids: deleteTargets.map(f => f.id) } });
        if (!mounted.current) return;
        setDeleteBusy(false);
        if (!res.ok) { reportError(res); return; }
        setDeleteOpen(false);
        notify(deleteTargets.length === 1 ? `${deleteTargets[0].fileName} deleted` : `${formatCount(res.data.deleted)} files deleted`, 'success');
        setMarked([]);
        setAttnMarkedIds([]);
        reloadLibrary();
    };

    // ---- download all (ZIP) ------------------------------------------------------------------------------------------
    const [zip, setZip] = useState<Zip | null>(null);
    const zipStop = useRef(false);
    const downloadZip = async () => {
        if (zip && zip.phase !== 'done') return;
        zipStop.current = false;
        const day = new Date().toISOString().slice(0, 10);
        const partName = (n: number) => (n === 1 ? `resumes-${day}.zip` : `resumes-${day}-part${n}.zip`);
        // Ask where to save first: the save dialog needs the click; the server calls come after.
        const picker = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
        let writable: { write(c: Uint8Array): Promise<void>; close(): Promise<void> } | null = null;
        if (picker) {
            try { writable = await (await picker({ suggestedName: partName(1), types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }] })).createWritable(); }
            catch (e) { if ((e as { name?: string }).name === 'AbortError') return; writable = null; }
        }
        setZip({ done: 0, total: 0, part: 1, skipped: 0, phase: 'listing' });

        const manifest = await api<ResumeManifestResponse>(`/api/candidates/resumes/manifest${qs(listParams)}`);
        if (!manifest.ok) { reportError(manifest); setZip(null); await writable?.close().catch(() => undefined); return; }
        const all = manifest.data.files;
        if (!all.length) { notify('No resumes match these filters', 'info'); setZip(null); await writable?.close().catch(() => undefined); return; }
        if (manifest.data.truncated) notify(`Only the first ${formatCount(all.length)} files are included`, 'info');

        let part = 0;
        let chunks: Uint8Array[] = [];
        let writer = new ZipWriter(() => undefined); // replaced by openPart() below
        let closePart: () => Promise<void> = async () => undefined;
        const limitBytes = writable ? ZIP_MAX_BYTES : ZIP_PART_MEMORY;
        const openPart = () => {
            part += 1;
            const name = partName(part);
            if (part === 1 && writable) {
                const w = writable;
                writer = new ZipWriter(c => w.write(c));
                closePart = () => w.close();
            } else {
                chunks = [];
                writer = new ZipWriter(c => { chunks.push(c); });
                closePart = async () => { saveBlob(new Blob(chunks as BlobPart[], { type: 'application/zip' }), name); chunks = []; };
            }
            setZip(z => (z ? { ...z, part, total: all.length, phase: 'saving' } : z));
        };
        openPart();

        const used = new Set<string>();
        let done = 0, skipped = 0;
        for (let i = 0; i < all.length && !zipStop.current; i += RESUME_LINK_BATCH) {
            const batch = all.slice(i, i + RESUME_LINK_BATCH);
            const links = await api<ResumeLinksResponse>('/api/candidates/resumes/links', { json: { orgId, ids: batch.map(f => f.id) } });
            if (!links.ok) { skipped += batch.length; setZip(z => (z ? { ...z, skipped } : z)); continue; }
            const byId = new Map(links.data.links.map(l => [l.id, l.url]));
            const fetched: { file: typeof batch[number]; bytes: Uint8Array | null }[] = [];
            await pool(batch, PARALLEL, async file => {
                if (zipStop.current) return;
                const url = byId.get(file.id);
                let bytes: Uint8Array | null = null;
                if (url) {
                    try { const res = await fetch(url); if (res.ok) bytes = new Uint8Array(await res.arrayBuffer()); } catch { bytes = null; }
                }
                fetched.push({ file, bytes });
            });
            for (const { file, bytes } of fetched) {
                if (zipStop.current) break;
                if (!bytes) { skipped += 1; continue; }
                if (writer.entries >= ZIP_MAX_ENTRIES || writer.bytes + bytes.length > limitBytes) { await writer.finish(); await closePart(); openPart(); }
                await writer.add(uniqueZipName(file.fileName, used), bytes, file.downloadedAt ? new Date(file.downloadedAt) : new Date());
                done += 1;
            }
            setZip(z => (z ? { ...z, done, skipped } : z));
        }
        await writer.finish();
        await closePart();
        if (!mounted.current) return;
        setZip(z => (z ? { ...z, done, skipped, phase: 'done' } : z));
        if (zipStop.current) notify(`Stopped after ${formatCount(done)} files`, 'info');
        else notify(`${formatCount(done)} ${done === 1 ? 'file' : 'files'} saved${part > 1 ? ` in ${part} parts` : ''}${skipped ? `; ${formatCount(skipped)} could not be fetched` : ''}`, skipped ? 'info' : 'success');
    };

    // ---- render ------------------------------------------------------------------------------------------------------
    const deviceOptions = summary?.devices ?? [];
    const team = [...deviceOptions].filter(d => d.label).sort((a, b) => (b.lastUploadedAt ?? '').localeCompare(a.lastUploadedAt ?? ''));
    const textRead = summary ? summary.total - summary.textPending - summary.unreadable : 0;
    const detailsRead = summary ? summary.total - summary.extractPending - summary.unreadable : 0;
    const attentionCount = (attention?.total ?? 0) + (attention?.otherTotal ?? 0) + (attention?.removed.filter(f => !dismissed.includes(f.id)).length ?? 0);
    const pageFrom = total === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
    const pageTo = Math.min(total, page * PAGE_SIZE);

    return (
        <div className="space-y-5">
            <PageHeader title="Resumes"
                sub={summary ? `${formatCount(summary.total)} ${summary.total === 1 ? 'file' : 'files'} stored · ${formatCount(summary.linked)} linked to a candidate${team.length ? ` · from ${formatCount(team.length)} ${team.length === 1 ? 'person' : 'people'}` : ''}` : 'Loading'}
                actions={<>
                    <a href={`/api/candidates/resumes/export${qs(listParams)}`} className={K_BTN} download><Download className="h-4 w-4" aria-hidden />Download Excel</a>
                    {workspace !== 'import' && <button type="button" onClick={() => setWorkspace('import')} className={K_BTN_PRIMARY}><Upload className="h-4 w-4" aria-hidden />Upload resumes</button>}
                </>} />
            {summary && (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" role="group" aria-label="Resumes at a glance">
                    <KpiTile icon={FileText} label="Resumes stored" value={formatCount(summary.total)} note={fmtSize(summary.totalBytes)} />
                    <KpiTile icon={Link2} label="Linked to a candidate" value={formatCount(summary.linked)} note={summary.unlinked > 0 ? `${formatCount(summary.unlinked)} not linked yet` : undefined} />
                    <button type="button" className="text-left" onClick={() => showInList('reading')}><KpiTile icon={ScanText} label="Reading queue" value={formatCount(stillToDo)} note="View files · open, cancel or delete" /></button>
                    <KpiTile icon={CircleAlert} label="Need attention" value={formatCount(attentionCount)} />
                </div>
            )}
            <Segmented label="Resume workspace" value={workspace} onChange={setWorkspace} options={[{ value: 'library', label: 'Resume library' }, { value: 'import', label: 'Import & sources' }, { value: 'attention', label: `Needs attention${attentionCount ? ` · ${attentionCount}` : ''}` }]} />
            <DuplicatesPanel orgId={orgId} reloadKey={nonce} onChanged={reloadLibrary} />
            {profile.drawer}
            <div hidden={workspace !== 'import'} className="space-y-5">
            <div className="grid items-start gap-x-4 gap-y-4 xl:grid-cols-[minmax(0,1fr)_340px]">
            {/* Add resumes */}
            <section className={`${K_CARD} px-4 py-4 sm:px-5 sm:py-5`} aria-labelledby="resume-add-heading">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                    <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
                        <h2 id="resume-add-heading" className="text-[15px] font-semibold text-text-primary">Add resumes</h2>
                        <p className="mt-0.5 text-sm text-text-secondary">
                            {mine?.lastUploadedAt && <>You last uploaded on <span className="font-semibold text-text-primary">{formatDate(mine.lastUploadedAt)}</span>. </>}
                            Files are parsed after upload. Scanned PDFs are read with OCR, and duplicates are skipped.
                        </p>
                    </div>
                    {uploader && (
                        <p className="inline-flex h-10 max-w-full shrink-0 items-center gap-x-2 rounded-full bg-surface-elevated pl-1 pr-3.5 text-sm text-text-secondary ring-1 ring-inset ring-border" title="Your uploads are filed under your name, taken from your login">
                            <Avatar name={uploader} size="sm" />
                            <span className="truncate">Uploading as <span className="font-semibold text-text-primary">{uploader}</span></span>
                        </p>
                    )}
                </div>

                <div onDragOver={e => { e.preventDefault(); if (!uploading && !scanning) setDropping(true); }}
                    onDragLeave={() => setDropping(false)} onDrop={onDrop}
                    className={`mt-4 grid gap-3 rounded-xl border border-dashed p-4 sm:grid-cols-2 ${dropping ? 'border-primary bg-primary/[.06]' : 'border-border bg-surface-elevated'}`}>
                    <div className="rounded-lg bg-surface p-3 ring-1 ring-inset ring-border">
                        <button type="button" onClick={() => folderInput.current?.click()} disabled={uploading || scanning} className={K_BTN_PRIMARY}><FolderDown className="h-4 w-4" />Bulk upload folder</button>
                        <p className="mt-2 text-sm text-text-secondary">Select a folder and review its resumes together.</p>
                    </div>
                    <div className="rounded-lg bg-surface p-3 ring-1 ring-inset ring-border">
                        <button type="button" onClick={() => filesInput.current?.click()} disabled={uploading || scanning} className={K_BTN}><FileText className="h-4 w-4" />Upload resume files</button>
                        <p className="mt-2 text-sm text-text-secondary">{dropping ? 'Drop the files to review them.' : 'Select or drop individual PDF or Word files here.'}</p>
                    </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                        <Folder className="h-5 w-5 shrink-0 text-primary" aria-hidden />
                        <div className="min-w-0">
                            <p className={K_LABEL}>Saved source folder</p>
                            <p className="truncate text-sm text-text-secondary">{source.state === 'remembered' ? source.name
                                : source.state === 'unsupported' ? 'Saving folders requires a supported browser such as Chrome or Edge.'
                                : source.state === 'none' ? 'Choose a folder to sync files for review.' : 'Checking for a saved folder…'}</p>
                        </div>
                    </div>
                    {(source.state === 'remembered' || source.state === 'none') && <div className="flex flex-wrap gap-2">
                        {source.state === 'remembered' && <button type="button" onClick={() => void syncSource()} disabled={uploading || scanning} className={K_BTN}>
                            {scanning ? <Spinner /> : <RefreshCw className="h-4 w-4" />}{scanning ? 'Reading folder…' : 'Sync folder'}
                        </button>}
                        <button type="button" onClick={() => void chooseSource()} disabled={uploading || scanning} className={K_BTN_GHOST}>
                            <FolderOpen className="h-4 w-4" />{source.state === 'remembered' ? 'Change folder' : 'Choose source folder'}
                        </button>
                        {source.state === 'remembered' && <button type="button" onClick={() => void forgetThisFolder()} disabled={uploading || scanning} className={K_BTN_GHOST}>Forget</button>}
                    </div>}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-2 text-sm text-text-secondary">
                    <label htmlFor="resume-pick-from">Filter by download date (optional) · from</label>
                    <input id="resume-pick-from" type="date" value={pickRange.from} max={pickRange.to} onChange={e => setPickRange(r => ({ ...r, from: e.target.value }))} className={K_FIELD} disabled={uploading} />
                    <label htmlFor="resume-pick-to">to</label>
                    <input id="resume-pick-to" type="date" value={pickRange.to} min={pickRange.from} onChange={e => setPickRange(r => ({ ...r, to: e.target.value }))} className={K_FIELD} disabled={uploading} />
                    {raw && !uploading && (
                        <button type="button" onClick={() => { setRaw(null); setOverrides({}); setRun(null); }} className={K_BTN_GHOST}><X className="h-4 w-4" />Clear the list</button>
                    )}
                    {/* webkitdirectory (folder picking) is not in React's typings, so it is set on the element itself. */}
                    <input ref={el => { folderInput.current = el; el?.setAttribute('webkitdirectory', ''); }} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden
                        onChange={e => takeFiles(fromFileList(e.target.files))} />
                    <input ref={filesInput} type="file" multiple accept=".pdf,.doc,.docx" className="sr-only" tabIndex={-1} aria-hidden onChange={e => takeFiles(fromFileList(e.target.files))} />
                </div>

                <div className="mt-3 flex flex-wrap items-end gap-4">
                    <div><p className={`${K_LABEL} mb-1`}>Batch source</p>
                        <ResumeSourceFields directory={directory} sources={sources} value={uploadSource} onChange={setUploadSource} label="Batch source" disabled={uploading} automatic />
                    </div>
                    <label className={K_LABEL}>Designation / role sourced for
                        <input list="resume-role-titles" value={batchRole} onChange={e => setBatchRole(e.target.value)} disabled={uploading} maxLength={200}
                            placeholder="Choose or type a role" className={`${K_FIELD} mt-1 block w-full sm:w-64`} />
                    </label>
                </div>
                <datalist id="resume-role-titles">{roleTitles.map(title => <option key={title} value={title} />)}</datalist>
                <p className="mt-2 text-xs text-text-secondary">Review each file below before uploading. The batch role applies unless you change a row; it does not change the candidate&rsquo;s current job title. Unclear sources stay Unknown.</p>

                {raw && (
                    <div className="mt-5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
                            <p className="text-sm text-text-primary">
                                <span className="font-semibold tabular-nums">{formatCount(selected.length)}</span> of <span className="tabular-nums">{formatCount(picked.length)}</span> files ticked
                                {selected.length > 0 && <span className="text-text-secondary"> · {fmtSize(selectedBytes)}</span>}
                                {(counts.date > 0 || counts.type > 0 || counts.size > 0) && (
                                    <span className="text-text-secondary">
                                        {counts.date > 0 && <> · {formatCount(counts.date)} outside the dates</>}
                                        {counts.type > 0 && <> · {formatCount(counts.type)} not PDF / Word</>}
                                        {counts.size > 0 && <> · {formatCount(counts.size)} empty or over 15 MB</>}
                                    </span>
                                )}
                            </p>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
                                <Toggle checked={showAll} onChange={setShowAll} label="Show unticked" />
                                <button type="button" onClick={() => tickAll(true)} disabled={uploading} className={K_BTN_GHOST}>Tick all</button>
                                <button type="button" onClick={() => tickAll(false)} disabled={uploading} className={K_BTN_GHOST}>Untick all</button>
                            </div>
                        </div>

                        <div className={`${K_WELL} max-h-80 overflow-y-auto`}>
                            {visibleRows.length === 0 ? (
                                <p className="px-4 py-6 text-center text-sm text-text-secondary">{picked.length ? 'Nothing ticked. Tick the files to upload, or widen the dates.' : 'No files in that folder.'}</p>
                            ) : (
                                <ul className="divide-y divide-border">
                                    {visibleRows.slice(pickPage * PICK_ROWS, (pickPage + 1) * PICK_ROWS).map(p => (
                                        <li key={p.key} className="flex flex-wrap items-center gap-x-3 gap-y-3 px-3 py-2 text-sm">
                                            <button type="button" role="checkbox" aria-checked={p.ticked} aria-label={`${p.ticked ? 'Untick' : 'Tick'} ${p.file.name}`} onClick={() => tick(p.key, !p.ticked)} disabled={uploading || p.verdict === 'type' || p.verdict === 'size'}
                                                className="shrink-0 text-text-secondary disabled:opacity-40">
                                                {p.ticked ? <SquareCheck className="h-5 w-5 text-primary" /> : <Square className="h-5 w-5" />}
                                            </button>
                                            <span className="min-w-0 flex-1">
                                                <span className="block truncate text-text-primary" title={p.file.name}>{p.file.name}</span>
                                                {p.folder && <span className="block truncate text-xs text-text-tertiary" title={p.folder}>{p.folder}</span>}
                                            </span>
                                            <div className="flex w-full flex-wrap gap-2 pl-8 sm:w-auto sm:pl-0">
                                                <ResumeSourceFields directory={directory} sources={sources} value={detailsFor(p).source} label={`Source for ${p.file.name}`} disabled={uploading}
                                                    onChange={source => setFileDetails(d => ({ ...d, [p.key]: { ...d[p.key], source: source ?? undefined } }))} />
                                                <input aria-label={`Designation for ${p.file.name}`} list="resume-role-titles" maxLength={200} disabled={uploading}
                                                    value={detailsFor(p).sourcedRole ?? ''} placeholder="Designation / role"
                                                    onChange={e => setFileDetails(d => ({ ...d, [p.key]: { ...d[p.key], sourcedRole: e.target.value || null } }))}
                                                    className={`${K_FIELD} w-48 max-w-full`} />
                                            </div>
                                            <span className="hidden w-16 shrink-0 text-right text-xs tabular-nums text-text-tertiary sm:block">{fmtSize(p.file.size)}</span>
                                            <span className="hidden w-24 shrink-0 text-right text-xs tabular-nums text-text-tertiary sm:block">{formatDate(new Date(p.file.lastModified).toISOString())}</span>
                                            <span className={`w-32 shrink-0 truncate text-right text-xs ${VERDICT_TONE[p.verdict]}`}>{p.verdict === 'ok' ? '' : PICK_LABELS[p.verdict]}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                            {visibleRows.length > PICK_ROWS && (
                                <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2 text-xs text-text-secondary">
                                    <span>Preview {pickPage + 1} of {Math.ceil(visibleRows.length / PICK_ROWS)} ? all ticked files will upload</span>
                                    <div><button type="button" disabled={pickPage === 0} onClick={() => setPreviewPage(pickPage - 1)} className={K_BTN_GHOST}>Previous</button>
                                        <button type="button" disabled={(pickPage + 1) * PICK_ROWS >= visibleRows.length} onClick={() => setPreviewPage(pickPage + 1)} className={K_BTN_GHOST}>Next</button></div>
                                </div>
                            )}
                        </div>

                        {run ? (
                            <div className={`${K_WELL} space-y-3 px-4 py-4`} aria-live="polite">
                                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
                                    <p className="text-sm font-semibold text-text-primary">
                                        {run.phase === 'running' ? <span className="inline-flex items-center gap-x-2 gap-y-2"><Spinner />Uploading</span>
                                            : run.phase === 'stopped' ? 'Stopped' : <span className="inline-flex items-center gap-x-2 gap-y-2"><CircleCheck className="h-4 w-4 text-green-600 dark:text-green-400" />Finished</span>}
                                        <span className="ml-2 tabular-nums text-text-secondary">{formatCount(run.done)} / {formatCount(run.total)} files</span>
                                    </p>
                                    {run.phase === 'running' ? (
                                        <button type="button" onClick={stopUpload} className={K_BTN_GHOST}>Stop</button>
                                    ) : run.failed.length > 0 ? (
                                        <button type="button" onClick={retryFailed} className={K_BTN}><Upload className="h-4 w-4" />Retry {formatCount(run.failed.length)} failed</button>
                                    ) : null}
                                </div>
                                <ProgressBar fraction={run.bytesTotal ? run.bytesDone / run.bytesTotal : 1} label="Upload progress" />
                                <dl className="grid grid-cols-3 gap-x-3 gap-y-3">
                                    <div><dt className={K_LABEL}>Uploaded</dt><dd className="text-sm font-semibold tabular-nums text-text-primary">{formatCount(run.uploaded)}</dd></div>
                                    <div><dt className={K_LABEL}>Already there</dt><dd className="text-sm font-semibold tabular-nums text-text-primary">{formatCount(run.duplicates)}</dd></div>
                                    <div><dt className={K_LABEL}>Failed</dt><dd className={`text-sm font-semibold tabular-nums ${run.failed.length ? 'text-red-700 dark:text-red-400' : 'text-text-primary'}`}>{formatCount(run.failed.length)}</dd></div>
                                </dl>
                                {run.known.length > 0 && (
                                    <p className="text-xs text-text-secondary">
                                        Already there: {run.known.slice(0, 8).map(k => `${k.name}${k.by ? ` (uploaded by ${k.by})` : ''}`).join(', ')}{run.known.length > 8 ? ` and ${formatCount(run.known.length - 8)} more` : ''}.
                                    </p>
                                )}
                                {/* Always there while it runs, at one fixed height: the panel must not change size as files go by. */}
                                {run.phase === 'running' && <p className="h-4 truncate text-xs leading-4 text-text-secondary" title={run.current || undefined}>{run.current || 'Getting the files ready'}</p>}
                                {run.phase === 'stopped' && run.total > run.done && <p className="text-xs text-text-secondary">{formatCount(run.total - run.done)} files were not sent. Click Upload to continue; files already sent are skipped.</p>}
                                {run.phase === 'done' && run.uploaded > 0 && (
                                    <p className="text-xs text-text-secondary">
                                        Each file&rsquo;s text is read in the background. A file that turns out not to be a resume (a job description, an invoice) is removed on its own; see &ldquo;Removed as not resumes&rdquo; in the list below.
                                    </p>
                                )}
                                {run.failed.length > 0 && run.phase !== 'running' && (
                                    <ul className="max-h-40 space-y-1 overflow-y-auto text-xs text-text-secondary">
                                        {run.failed.slice(0, 50).map(f => <li key={f.key} className="truncate"><span className="text-text-primary">{f.name}</span>: {f.reason}</li>)}
                                        {run.failed.length > 50 && <li>and {formatCount(run.failed.length - 50)} more</li>}
                                    </ul>
                                )}
                            </div>
                        ) : (
                            selected.length > 0 && (
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
                                    <button type="button" onClick={() => void startUpload(selected)} className={K_BTN_PRIMARY}>
                                        <Upload className="h-4 w-4" />Upload {formatCount(selected.length)} {selected.length === 1 ? 'file' : 'files'}
                                    </button>
                                    <span className="text-xs text-text-tertiary">{fmtSize(selectedBytes)} · keep this tab open until it finishes</span>
                                </div>
                            )
                        )}
                        {run && run.phase !== 'running' && selected.length > 0 && (
                            <button type="button" onClick={() => void startUpload(selected)} className={K_BTN_GHOST}><Upload className="h-4 w-4" />Upload the ticked files again</button>
                        )}
                    </div>
                )}
            </section>

            <div className="space-y-4">
            {/* Who uploaded last */}
            <section className={`${K_CARD} px-4 py-4`} aria-labelledby="resume-team-heading">
                <h2 id="resume-team-heading" className="text-[15px] font-semibold text-text-primary">Team uploads</h2>
                {!summary ? (
                    <div className="mt-3 space-y-2">{[0, 1, 2].map(i => <Skeleton key={i} className="h-9 w-full rounded-lg" />)}</div>
                ) : team.length === 0 ? (
                    <p className="mt-2 text-sm text-text-secondary">No one has uploaded yet. Each person&rsquo;s last upload will show here.</p>
                ) : (
                    <ul className="mt-2 divide-y divide-border">
                        {team.map(d => {
                            const late = d.lastUploadedAt ? daysSince(d.lastUploadedAt) >= RESUME_REMIND_AFTER_DAYS : false;
                            return (
                                <li key={d.label} className="flex items-center gap-x-3 py-2">
                                    <Avatar name={d.label ?? ''} size="sm" />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-sm font-semibold text-text-primary">{d.label}{d.label === uploader && <span className="font-normal text-text-tertiary"> · you</span>}</span>
                                        <span className="block text-xs tabular-nums text-text-tertiary">{formatCount(d.count)} {d.count === 1 ? 'file' : 'files'}</span>
                                    </span>
                                    <StatusPill tone={late ? 'amber' : 'grey'} title={d.lastUploadedAt ? `Last upload on ${formatDate(d.lastUploadedAt)}` : undefined}>{ago(d.lastUploadedAt)}</StatusPill>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </section>
            </div>
            </div>

            <ResumeMail orgId={orgId} onImported={reloadLibrary} />
            {/* How far the background reading is */}
            </div>
            <div hidden={workspace !== 'attention'} className="space-y-4">
            {attentionCount === 0 && <div className="recruitment-hero"><h2 className="text-lg font-semibold">Your library is up to date</h2><p className="mt-2 text-sm text-text-secondary">No files currently need attention. Reading progress and files to review will appear here.</p></div>}
            {summary && summary.total > 0 && (
                <section className={`${K_CARD} px-4 py-4 sm:px-5`} aria-label="Reading progress">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-text-primary" aria-live="polite">
                        {stillToDo > 0 ? (
                            <>
                                <Spinner className="h-3.5 w-3.5 text-text-tertiary" />
                                {summary.textPending > summary.scanPending ? 'Reading resumes and matching candidates' : summary.scanPending > 0 ? 'Typing out scanned resumes' : 'Reading details into candidates'}
                                <span className="font-normal text-text-secondary">· it runs in the background, you can leave this page</span>
                            </>
                        ) : (
                            <><CircleCheck className="h-4 w-4 text-green-600 dark:text-green-400" aria-hidden />Every stored resume has been read</>
                        )}
                    </p>
                    <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-4 lg:grid-cols-4">
                        <Stage label="Stored" value={summary.total} of={summary.total} hint={<>{fmtSize(summary.totalBytes)}{team.length > 0 && <> · from {formatCount(team.length)} {team.length === 1 ? 'person' : 'people'}</>}</>} />
                        <Stage label="Text read" value={textRead} of={summary.total}
                            hint={summary.textPending > 0
                                ? <>{formatCount(summary.textPending)} to go{summary.scanPending > 0 && <>, {formatCount(summary.scanPending)} of them scans</>}</>
                                : summary.unreadable > 0 ? <>{formatCount(summary.unreadable)} could not be read</> : 'all of them'} />
                        <Stage label="Linked to a candidate" value={summary.linked} of={summary.total} hint={summary.unlinked > 0 ? <>{formatCount(summary.unlinked)} not linked yet</> : 'all of them'} />
                        <Stage label="Details read" value={detailsRead} of={summary.total} hint={summary.extractPending > 0 ? <>{formatCount(summary.extractPending)} to go</> : 'education, skills, employers'} />
                    </dl>
                    {(summary.rejected > 0 || summary.other > 0) && (
                        <p className="mt-3 border-t border-border pt-2.5 text-xs text-text-secondary">
                            Not counted above:
                            {summary.rejected > 0 && <> <button type="button" onClick={() => showInList('rejected')} className="font-semibold text-primary-dark underline-offset-2 hover:underline">{formatCount(summary.rejected)} removed as not resumes</button></>}
                            {summary.rejected > 0 && summary.other > 0 && ' ·'}
                            {summary.other > 0 && <> <button type="button" onClick={() => showInList('other')} className="font-semibold text-primary-dark underline-offset-2 hover:underline">{formatCount(summary.other)} other {summary.other === 1 ? 'document' : 'documents'} kept</button></>}
                        </p>
                    )}
                </section>
            )}

            {/* The few files that need a person */}
            {attention && attentionCount > 0 && (
                <section className={`${K_CARD} overflow-hidden`} aria-labelledby="resume-attention-heading">
                    <div className="flex min-h-[52px] flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 py-2 sm:px-5">
                        <div className="flex items-center gap-x-3">
                            <input type="checkbox" checked={attnAll} onChange={e => setAttnMarkedIds(e.target.checked ? attnRows.map(f => f.id) : [])} aria-label="Select every file that needs attention" title="Select all" className="h-4 w-4 shrink-0 accent-[var(--primary-dark)]" />
                            <h2 id="resume-attention-heading" className="flex items-center gap-x-2 text-[15px] font-semibold text-text-primary">
                                <CircleAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden />Needs attention
                                <span className="rounded-full bg-surface-elevated px-2 py-0.5 text-xs font-semibold tabular-nums text-text-secondary ring-1 ring-inset ring-border">{formatCount(attentionCount)}</span>
                            </h2>
                        </div>
                        {attnMarked.length > 0 ? (
                            <div className="flex items-center gap-x-1" aria-live="polite">
                                <span className="mr-1 text-sm font-semibold tabular-nums text-text-primary">{formatCount(attnMarked.length)} selected</span>
                                <button type="button" onClick={() => setAttnMarkedIds([])} className={K_BTN_GHOST}><X className="h-4 w-4" />Clear</button>
                                {attnMarked.some(f => f.other) && (
                                    <button type="button" onClick={() => void markResume(attnMarked)} disabled={markBusy} className={K_BTN}>
                                        {markBusy ? <Spinner /> : <FileCheck className="h-4 w-4" />}This is a resume ({formatCount(attnMarked.filter(f => f.other).length)})
                                    </button>
                                )}
                                <button type="button" onClick={() => askDelete(attnMarked)} className={K_BTN_GHOST_DANGER}><Trash2 className="h-4 w-4" />Delete selected</button>
                            </div>
                        ) : (
                            <p className="text-xs text-text-secondary">Everything else was read, matched and filed by itself.</p>
                        )}
                    </div>
                    {/* To the mockup (owner 2026-11-15): kind · file and why · what to do (a note, or the attach box) · the actions. */}
                    <ul className="max-h-[420px] divide-y divide-border overflow-y-auto overscroll-contain">
                        {attnRows.map(f => {
                            const { kind, why } = attentionOf(f);
                            const on = attnMarkedIds.includes(f.id);
                            const unread = !f.other && !f.removed;
                            return (
                                <li key={f.id} className={`grid grid-cols-[auto_170px_minmax(0,1.3fr)_minmax(260px,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 max-lg:grid-cols-[auto_minmax(0,1fr)] sm:px-5 ${on ? 'bg-primary/[.04]' : ''}`}>
                                    <input type="checkbox" checked={on} onChange={() => toggleAttn(f.id)} aria-label={`Select ${f.fileName}`} className="h-4 w-4 shrink-0 accent-[var(--primary-dark)]" />
                                    <span><StatusPill tone={f.removed ? 'amber' : f.other ? 'grey' : 'amber'}>{f.removed ? 'Removed as not a resume' : kind}</StatusPill></span>
                                    <div className="min-w-0 max-lg:col-start-2">
                                        <p className="truncate text-sm font-semibold text-text-primary" title={f.fileName}>{f.fileName}</p>
                                        <p className="truncate text-xs text-text-secondary" title={why}>{f.removed ? `${why} · file removed, name kept so it is not uploaded twice` : why}</p>
                                    </div>
                                    <div className="min-w-0 max-lg:col-start-2">
                                        {f.other && <p className="text-xs leading-relaxed text-text-secondary">If it is a resume, it will be read and linked by email or phone like any other.</p>}
                                        {f.removed && <p className="text-xs leading-relaxed text-text-secondary">Wrongly removed? Allow it, then upload the file again and it will be kept as a resume.</p>}
                                        {unread && (
                                            <div>
                                                <p className="mb-1 text-xs font-medium text-text-secondary">Attach to candidate</p>
                                                <CandidatePicker orgId={orgId} label={`Attach ${f.fileName} to a candidate`} busy={markBusy} autoFocus={false} onCancel={() => undefined} onPick={r => void attachTo(f, r.candidateId, r.fullName)} />
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex shrink-0 items-center justify-end gap-x-0.5 max-lg:col-start-2">
                                        {canRetryParsing(f) && <button type="button" onClick={() => void retryParsing(f)} disabled={markBusy} className={K_BTN}>Retry parsing</button>}
                                        {f.other && <button type="button" onClick={() => void markResume([f])} disabled={markBusy} className={K_BTN_PRIMARY} title="Keep this file as a resume: it is matched by email or phone and its details are read">This is a resume</button>}
                                        {f.removed && <button type="button" onClick={() => void allowReupload(f)} disabled={markBusy} className={K_BTN}>Allow re-upload</button>}
                                        {f.removed && <button type="button" onClick={() => dismiss(f.id)} className={K_BTN_GHOST}>It was a JD, fine</button>}
                                        {!f.removed && <button type="button" onClick={() => openFile(f)} className={K_BTN_GHOST}>Open</button>}
                                        {!f.removed && <button type="button" onClick={() => askDelete([f])} className={K_BTN_GHOST_DANGER}>Delete</button>}
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                    {(attention.total > attention.files.length || attention.otherTotal > attention.others.length) && (
                        <p className="flex flex-wrap gap-x-4 gap-y-1 border-t border-border px-4 py-2.5 text-xs sm:px-5">
                            {attention.total > attention.files.length && <button type="button" onClick={() => showInList('attention')} className="font-semibold text-primary-dark underline-offset-2 hover:underline">Show all {formatCount(attention.total)} unread files in the list</button>}
                            {attention.otherTotal > attention.others.length && <button type="button" onClick={() => showInList('other')} className="font-semibold text-primary-dark underline-offset-2 hover:underline">Show all {formatCount(attention.otherTotal)} other documents in the list</button>}
                        </p>
                    )}
                </section>
            )}

            {/* The library */}
            </div>
            <div hidden={workspace !== 'library'}>
            <section ref={listRef} className="scroll-mt-4 space-y-3" aria-labelledby="resume-list-heading">
                <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-3">
                    <div>
                        <h2 id="resume-list-heading" className="text-[15px] font-semibold text-text-primary">Resumes in the database</h2>
                        {summary && (
                            <p className="mt-0.5 text-sm text-text-tertiary">
                                <span className="font-semibold tabular-nums text-text-primary">{formatCount(summary.total)}</span> {summary.total === 1 ? 'file' : 'files'}
                                {summary.newest && <> · newest download {formatDate(summary.newest)}</>}
                                {' '}· the Excel and the ZIP follow the filters below
                            </p>
                        )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
                        {marked.length > 0 && (
                            <button type="button" onClick={() => askDelete(files.filter(f => marked.includes(f.id)))} className={K_BTN_GHOST_DANGER}>
                                <Trash2 className="h-4 w-4" />Delete selected ({formatCount(marked.length)})
                            </button>
                        )}
                                                <button type="button" onClick={() => void downloadZip()} disabled={Boolean(zip && zip.phase !== 'done') || total === 0} className={K_BTN}>
                            {zip && zip.phase !== 'done' ? <Spinner /> : <Archive className="h-4 w-4" />}
                            {zip && zip.phase === 'saving' ? `Saving ${formatCount(zip.done)} / ${formatCount(zip.total)}${zip.part > 1 ? ` (part ${zip.part})` : ''}` : zip?.phase === 'listing' ? 'Listing…' : 'Download all (ZIP)'}
                        </button>
                        {zip && zip.phase !== 'done' && <button type="button" onClick={() => { zipStop.current = true; }} className={K_BTN_GHOST}>Stop</button>}
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-2" role="toolbar" aria-label="Filter the resumes">
                    <SearchBox value={q} onChange={setQ} placeholder="File name, candidate, phone" label="Search file names" className="min-w-[240px] flex-1" />
                    <SelectPill label="Linked to a candidate" value={linkFilter} onChange={v => setLinkFilter(v as LinkFilter)}>
                        <option value="">All</option>
                        <option value="linked">Linked</option>
                        <option value="unlinked">Not linked</option>
                        <option value="reading">Reading queue</option>
                        <option value="attention">Could not be read</option>
                        <option value="other">Other documents</option>
                        <option value="rejected">Removed</option>
                    </SelectPill>
                    {sourceError && <p role="alert" className="text-sm text-error">{sourceError}</p>}
                    <SelectPill label="Resume source" value={sourceFilter} onChange={setSourceFilter}>
                        <option value="">All sources</option><option value="linkedin">LinkedIn</option>
                        {Object.entries(sources).map(([key, label]) => <option key={key} value={key}>{sourceOptionLabel(key, label)}</option>)}<option value="unknown">Unknown</option>
                    </SelectPill>
                    <input aria-label="Filter by designation" placeholder="Filter by designation" list="resume-role-titles" value={roleFilter} onChange={e => setRoleFilter(e.target.value)} className={`${K_FIELD} w-48`} maxLength={200} />
                    <SelectPill label="Uploaded by" value={deviceFilter} onChange={setDeviceFilter}>
                        <option value="">All users</option>
                        {deviceOptions.map(d => <option key={d.label ?? 'none'} value={d.label ?? 'none'}>{d.label ?? 'Unknown user'} ({formatCount(d.count)})</option>)}
                    </SelectPill>
                    <Segmented label="Download date" value={preset} onChange={setPreset}
                        options={[{ value: 'year', label: 'This year' }, { value: 'all', label: 'All dates' }, { value: 'custom', label: 'Custom' }]} />
                    {preset === 'custom' && (
                        <>
                            <input type="date" aria-label="From" value={custom.from} onChange={e => setCustom(c => ({ ...c, from: e.target.value }))} className={K_FIELD} />
                            <input type="date" aria-label="To" value={custom.to} onChange={e => setCustom(c => ({ ...c, to: e.target.value }))} className={K_FIELD} />
                        </>
                    )}
                </div>

                <div className={`${K_CARD} overflow-hidden`}>
                    {loaded?.error && !loading ? (
                        <div role="alert" className="flex flex-col items-center px-4 py-12 text-center">
                            <CircleAlert className="mb-3 h-8 w-8 text-error" aria-hidden />
                            <p className="max-w-md text-sm text-text-primary">{loaded.error}</p>
                            <button type="button" onClick={reloadLibrary} className={`${K_BTN} mt-4`}>Try again</button>
                        </div>
                    ) : !loaded?.data && loading ? (
                        <div className="space-y-3 px-4 py-4 sm:p-6">{[0, 1, 2].map(i => <Skeleton key={i} className="h-10 w-full rounded-lg" />)}</div>
                    ) : files.length === 0 ? (
                        <EmptyBlock icon={FileText} title={total === 0 && preset === 'year' && !qDebounced && !deviceFilter && !sourceFilter && !roleDebounced && summary && summary.total > 0 ? 'No resumes downloaded this year' : 'No resumes yet'}>
                            {summary && summary.total > 0 ? 'Change the dates or the other filters above.' : 'Upload the first ones from the panel above.'}
                        </EmptyBlock>
                    ) : (
                        <div className={`transition-opacity duration-200 ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
                            <ul className="divide-y divide-border md:hidden">
                                {files.map(f => (
                                    <li key={f.id} className="space-y-1 px-4 py-3">
                                        <div className="flex items-start gap-x-2 gap-y-2">
                                            <input type="checkbox" checked={marked.includes(f.id)} onChange={() => toggleMarked(f.id)} aria-label={`Select ${f.fileName}`} className="mt-1 h-4 w-4 shrink-0 accent-[var(--primary-dark)]" />
                                            {f.removed
                                                ? <span className="block min-w-0 flex-1 truncate font-semibold text-text-secondary" title={f.fileName}>{f.fileName}</span>
                                                : <button type="button" onClick={() => openFile(f)} className="block min-w-0 flex-1 truncate text-left font-semibold text-text-primary hover:underline" title={f.fileName}>{f.fileName}</button>}
                                        </div>
                                        <p className="text-xs text-text-secondary">
                                            {fmtSize(f.fileSize)} · downloaded <span className="tabular-nums">{f.downloadedAt ? formatDate(f.downloadedAt) : '—'}</span>
                                        </p>
                                        <p className="text-xs text-text-secondary">
                                            {f.candidateName && f.candidateId && !f.removed
                                                ? <>Linked to <button type="button" onClick={() => void profile.show(f.candidateId!, true)} className="font-medium text-text-primary underline-offset-2 hover:underline">{f.candidateName}</button></>
                                                : f.candidateName || 'Not linked'} · <TextStatus f={f} />
                                        </p>
                                        <p className="text-xs text-text-tertiary">Uploaded by {f.deviceLabel ?? f.uploadedByEmail ?? 'someone'} · <span className="tabular-nums">{formatDate(f.createdAt)}</span></p>
                                        <p className="text-xs text-text-secondary">Source: {resumeSourceLabel({ kind: f.sourceKind, name: f.sourceName })} ? Role: {f.sourcedRole || 'Not assigned'}</p>
                                        <div className="flex justify-end gap-x-1 gap-y-1">
                                            {awaitingRead(f) && <button type="button" disabled={!!cancelling} onClick={() => void cancelReading(f)} className={K_BTN_GHOST}>Cancel reading</button>}
                                                        {!f.removed && !f.other && <button type="button" onClick={() => editDetails(f)} className={K_BTN_GHOST}>Edit details</button>}
                                            {f.removed && <button type="button" onClick={() => void allowReupload(f)} disabled={markBusy} className={K_BTN_GHOST}><FileCheck className="h-4 w-4" />Allow re-upload</button>}
                                            {!f.removed && (
                                                <>
                                                    <button type="button" onClick={() => openFile(f)} className={K_BTN_GHOST}><FileText className="h-4 w-4" />Open</button>
                                                    <button type="button" onClick={() => openFile(f, false)} className={K_BTN_GHOST} aria-label={`Download ${f.fileName}`}><Download className="h-4 w-4" /></button>
                                                </>
                                            )}
                                            <button type="button" onClick={() => askDelete([f])} className={K_BTN_GHOST_DANGER}><Trash2 className="h-4 w-4" />Delete</button>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                            <div className="hidden overflow-x-auto md:block">
                                <table className={`${K_TABLE} min-w-[1040px]`}>
                                    <thead>
                                        <tr>
                                            <th scope="col" className="h-10 w-10 bg-surface-elevated pl-4 text-left">
                                                <input type="checkbox" checked={allOnPage} onChange={e => setMarked(e.target.checked ? files.map(f => f.id) : [])} aria-label="Select every file on this page" className="h-4 w-4 accent-[var(--primary-dark)]" />
                                            </th>
                                            <th scope="col" className={K_TH}>File</th>
                                            <th scope="col" className={K_TH}>Candidate</th>
                                            <th scope="col" className={K_TH}>Source</th>
                                            <th scope="col" className={K_TH}>Designation / role sourced for</th>
                                            <th scope="col" className={K_TH}>Details</th>
                                            <th scope="col" className={K_TH}>Uploaded</th>
                                            <th scope="col" className={K_TH}>User</th>
                                            <th scope="col" className={`${K_TH} sticky right-0 shadow-[-1px_0_0_var(--border)]`}><span className="sr-only">Actions</span></th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {files.map(f => (
                                            <tr key={f.id} className={`${K_TR} group ${marked.includes(f.id) ? 'bg-primary/[.04]' : ''}`}>
                                                <td className="h-[52px] py-2 pl-4">
                                                    <input type="checkbox" checked={marked.includes(f.id)} onChange={() => toggleMarked(f.id)} aria-label={`Select ${f.fileName}`} className="h-4 w-4 accent-[var(--primary-dark)]" />
                                                </td>
                                                <td className={`${K_TD} max-w-[380px]`}>
                                                    {f.removed
                                                        ? <span className="block truncate font-semibold text-text-secondary" title={f.fileName}>{f.fileName}</span>
                                                        : <button type="button" onClick={() => openFile(f)} className="block w-full truncate text-left font-semibold text-text-primary hover:underline" title={f.fileName}>{f.fileName}</button>}
                                                    <p className="truncate text-xs text-text-secondary" title={f.folderPath ?? undefined}>{fmtSize(f.fileSize)}{f.downloadedAt ? ` · downloaded ${formatDate(f.downloadedAt)}` : ''}{f.folderPath ? ` · ${f.folderPath}` : ''}</p>
                                                </td>
                                                <td className={`${K_TD} max-w-[260px]`}>
                                                    {f.candidateName && f.candidateId && !f.removed
                                                        ? <button type="button" onClick={() => void profile.show(f.candidateId!, true)} className="flex max-w-full items-center gap-x-2 text-left hover:underline" title={f.matchReason ? `Matched by ${MATCH_REASON_LABELS[f.matchReason].toLowerCase()}` : undefined}>
                                                            <Avatar name={f.candidateName} size="sm" /><span className="truncate font-semibold text-text-primary">{f.candidateName}</span>
                                                        </button>
                                                        : f.removed || f.other ? <span className="text-text-tertiary">—</span>
                                                        : <span className="block text-xs leading-snug text-text-secondary">Not linked · no record with this email or phone</span>}
                                                </td>
                                                <td className={`${K_TD} text-text-secondary`}>{resumeSourceLabel({ kind: f.sourceKind, name: f.sourceName })}</td>
                                                <td className={`${K_TD} max-w-[220px] truncate text-text-secondary`} title={f.sourcedRole ?? ''}>{f.sourcedRole || 'Not assigned'}</td>
                                                <td className={`${K_TD} whitespace-nowrap text-xs`}><TextStatus f={f} />{awaitingRead(f) && (f.extractError || f.textError) && <p className="mt-1 max-w-xs whitespace-normal text-xs text-text-secondary">{f.extractError || f.textError}</p>}</td>
                                                <td className={`${K_TD} whitespace-nowrap tabular-nums text-text-secondary`}>{formatDate(f.createdAt)}</td>
                                                <td className={`${K_TD} max-w-[200px] truncate text-text-secondary`} title={f.uploadedByEmail ?? ''}>{f.deviceLabel ?? f.uploadedByEmail ?? '—'}</td>
                                                <td className={`${K_TD} sticky right-0 whitespace-nowrap bg-surface shadow-[-1px_0_0_var(--border)] group-hover:bg-surface-elevated`}>
                                                    <div className="flex justify-end gap-0.5">
                                                        {awaitingRead(f) && <button type="button" disabled={!!cancelling} onClick={() => void cancelReading(f)} className={K_BTN_GHOST}>Cancel reading</button>}
                                                        {!f.removed && !f.other && <button type="button" onClick={() => editDetails(f)} className={K_BTN_GHOST} aria-label={`Edit source and designation for ${f.fileName}`}>Edit details</button>}
                                                        {f.removed && <button type="button" onClick={() => void allowReupload(f)} disabled={markBusy} className={K_BTN_GHOST} title="Upload this file again and it will be kept as a resume"><FileCheck className="h-4 w-4" />Allow re-upload</button>}
                                                        {!f.removed && !f.other && !f.candidateName && f.textStatus === 'ready' && (
                                                            <button type="button" onClick={() => void createCandidateFor(f)} disabled={markBusy} className={K_BTN} title="Make a new candidate record and attach this resume to it">Create candidate</button>
                                                        )}
                                                        {!f.removed && (
                                                            <>
                                                                <button type="button" onClick={() => openFile(f)} className={K_BTN_GHOST}>Open</button>
                                                                <button type="button" onClick={() => openFile(f, false)} className={K_BTN_GHOST} aria-label={`Download ${f.fileName}`} title="Download"><Download className="h-4 w-4" /></button>
                                                            </>
                                                        )}
                                                        <button type="button" onClick={() => askDelete([f])} className={K_BTN_GHOST_DANGER} aria-label={`Delete ${f.fileName}`}><Trash2 className="h-4 w-4" /></button>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2 border-t border-border px-4 py-3 text-sm text-text-tertiary">
                                <span className="tabular-nums">Showing {formatCount(pageFrom)}–{formatCount(pageTo)} of {formatCount(total)}</span>
                                <div className="flex gap-x-1 gap-y-1">
                                    <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page <= 1} className={K_BTN_GHOST}>Previous</button>
                                    <button type="button" onClick={() => setPage(p => p + 1)} disabled={pageTo >= total} className={K_BTN_GHOST}>Next</button>
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {summary && summary.total > 0 && (
                    <p className="text-xs text-text-tertiary">
                        Each file&rsquo;s text is read in the background and linked to the candidate with the same email or phone; a scanned file is typed out
                        first, then treated the same way. Education, industry, skills and employers are then read into the candidate&rsquo;s empty details, and a
                        resume that matches no one becomes a new candidate.
                    </p>
                )}
            </section>
            </div>

            <Dialog open={parsedReview!==null} onClose={()=>setParsedReview(null)} labelId="parsed-review" title="Parsed resume details" footer={!parsedReview?.confirmed && <button className={K_BTN_PRIMARY} disabled={savingDetails || !parsedReview?.details} onClick={async()=>{if(!parsedReview)return;setSavingDetails(true);const r=await api(`/api/candidates/resumes/${parsedReview.id}`,{method:'PATCH',json:{orgId,confirmExtraction:true}});setSavingDetails(false);if(!r.ok){reportError(r);return;}setParsedReview(null);onDataChanged?.();notify('Parsed details applied','success');}}>Apply parsed details</button>}><pre className="whitespace-pre-wrap break-words text-sm">{JSON.stringify(parsedReview?.details,null,2)}</pre><p className="text-sm">Parsed details appear in Candidates automatically. Edit the candidate profile if corrections are needed.</p></Dialog>
            <Dialog open={editing !== null} onClose={() => { if (!savingDetails) setEditing(null); }} labelId="resume-details-title" title="Edit resume details" size="sm"
                description={editing?.file.fileName} footer={<>
                    <button className={K_BTN} onClick={()=>editing && void reviewParsed(editing.file.id)}>View parsed details</button>
                    <button type="button" disabled={savingDetails} onClick={() => setEditing(null)} className={K_BTN}>Cancel</button>
                    <button type="button" disabled={savingDetails || (editing?.source.kind === 'employee_referral' && !editing.source.referrerId && !editing.source.name)} onClick={() => void saveDetails()} className={K_BTN_PRIMARY}>{savingDetails && <Spinner />}Save</button>
                </>}>
                {editing && <div className="space-y-4">
                    <ResumeSourceFields directory={directory} sources={sources} value={editing.source} label="Resume source" onChange={source => setEditing({ ...editing, source: source ?? { kind: null, name: null } })} disabled={savingDetails} />
                    <label className={`block ${K_LABEL}`}>Designation / role sourced for<input list="resume-role-titles" value={editing.sourcedRole} maxLength={200} disabled={savingDetails}
                        onChange={e => setEditing({ ...editing, sourcedRole: e.target.value })} className={`${K_FIELD} mt-1 w-full`} /></label>
                    <p className="text-xs text-text-secondary">The candidate&rsquo;s current job title and original sourcing history stay unchanged.</p>
                </div>}
            </Dialog>

            <Dialog
                open={deleteOpen}
                onClose={() => { if (!deleteBusy) setDeleteOpen(false); }}
                labelId="resume-delete-title"
                size="sm"
                title={deleteTargets.length === 1 ? 'Delete this file?' : `Delete ${formatCount(deleteTargets.length)} files?`}
                description={deleteTargets.length === 1 ? <span className="break-words">{deleteTargets[0].fileName}</span> : `${deleteTargets.slice(0, 3).map(f => f.fileName).join(', ')}${deleteTargets.length > 3 ? ` and ${formatCount(deleteTargets.length - 3)} more` : ''}`}
                footer={
                    <>
                        <button type="button" onClick={() => setDeleteOpen(false)} disabled={deleteBusy} className={K_BTN}>Cancel</button>
                        <button type="button" onClick={() => void doDelete()} disabled={deleteBusy} className={K_BTN_DANGER}>{deleteBusy ? <Spinner /> : <Trash2 className="h-4 w-4" />}Delete</button>
                    </>
                }
            >
                <p className="text-sm text-text-secondary">
                    {deleteTargets.length === 1 ? 'The file is' : 'The files are'} removed from the database for good. {deleteTargets.length === 1 ? 'It stays' : 'They stay'} on the laptop
                    {deleteTargets.length === 1 ? ' it' : ' they'} came from and can be uploaded again.
                </p>
            </Dialog>
        </div>
    );
}
