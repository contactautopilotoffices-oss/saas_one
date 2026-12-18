'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, CheckSquare, ChevronRight, Download, FileText, Loader2, Lock, Mic, Pencil, RefreshCw, SlidersHorizontal, Sparkles, Square, Users, Video, X } from 'lucide-react';
import AskMeetings from './AskMeetings';
import MeetingRecorder from './MeetingRecorder';
import MeetingReview from './MeetingReview';
import NewMeeting from './NewMeeting';
import PendingUploads from './PendingUploads';
import { exportManyPdf, exportManyWord, type ExportInput } from './exportNotes';
import { PROCESSING, STATUS_LABEL, call, lengthWords, meetingDayLabel, meetingStart, meetingUrl, meetingsUrl, niceDate, niceDateTime, niceTime, type MeetingDetail, type MeetingListItem, type MeetingPerson, type MeetingSpace, type MeetingTask } from './api';

/**
 * Owner 2026-10-29: the Tech dashboard's "Meetings" tab. The Tech team runs the meeting: they record it on one phone,
 * the notes and the task list are written for them, and they press Send to give each task to the right person
 * ("from Autopilot"). Plan: docs/MEETING_TASKS_SPEC.md
 * Owner 2026-11-13: a recovery banner for audio still on this phone, and "Select" to download the notes of several
 * meetings as one PDF or Word file.
 * Owner 2026-11-18: two buttons at the top, "Record a meeting" and "New video meeting", instead of one "New meeting"
 * with a choice inside. Both kinds stay in the one list below.
 * Owner 2026-12-15 (design "Option 2 · Timeline with side panel"): the list is a timeline grouped by day, with the time
 * each meeting was held beside it; "Ask your meetings", the recovery banner and quick status filters sit in a side panel.
 */

type View =
    | { kind: 'list' }
    | { kind: 'new'; meeting: 'room' | 'online' }
    | { kind: 'record'; id: string; title: string; file: File | null }
    | { kind: 'review'; id: string; initialTimestamp?: number }
    | { kind: 'ask'; meeting: { id: string; title: string } | null; prompt?: string };

const STATUS_STYLE: Record<string, string> = {
    // Owner 2026-11-18: online meetings before and during the call
    scheduled: 'bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300',
    live: 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300',
    recording: 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300',
    ready: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300',
    uploaded: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
    transcribing: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
    identifying: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
    extracting: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300',
    failed: 'border border-red-300 bg-white text-red-700 dark:border-red-800 dark:bg-zinc-900 dark:text-red-300',
};
/** Owner 2026-12-15: the dot on the timeline, by status */
const DOT_STYLE: Record<string, string> = {
    scheduled: 'bg-sky-500', live: 'bg-red-500', recording: 'bg-red-500', ready: 'bg-emerald-500', failed: 'bg-red-500',
};
/** Owner 2026-12-15: the quick status filters in the side panel ('processing' = any processing step) */
const QUICK_STATUS: Array<[string, string]> = [['', 'All'], ['ready', 'Ready'], ['scheduled', 'Scheduled'], ['processing', 'Processing'], ['failed', 'Failed']];
const ASK_PROMPTS = ['What decisions were made about the launch?', 'What action items are still open?'];
/** The server takes at most this many meetings per bulk download */
const BULK_MAX = 50;

export default function MeetingsTab({ space }: { space: MeetingSpace }) {
    const [view, setView] = useState<View>({ kind: 'list' });
    const [meetings, setMeetings] = useState<MeetingListItem[] | null>(null);
    const [people, setPeople] = useState<MeetingPerson[]>([]);
    const [error, setError] = useState<string | null>(null);
    /** The meeting being renamed from the list, and its new name */
    const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
    const [savingName, setSavingName] = useState(false);
    /** Owner 2026-11-13: "Select" mode for the bulk download (null = off) */
    const [picked, setPicked] = useState<Set<string> | null>(null);
    const [withTranscript, setWithTranscript] = useState(false);
    const [exporting, setExporting] = useState<'pdf' | 'word' | null>(null);
    const [flash, setFlash] = useState<string | null>(null);
    const [nextCursor, setNextCursor] = useState<string | null>(null);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');
    const loadMoreRef = useRef<HTMLDivElement>(null);
    const requesting = useRef(false);
    const requestGeneration = useRef(0);
    const touchStartY = useRef<number | null>(null);

    const cancelPageRequests = useCallback(() => {
        requestGeneration.current++;
        requesting.current = false;
    }, []);

    const loadPage = useCallback(async (cursor?: string | null, append = false) => {
        if (requesting.current || (append && !cursor)) return;
        requesting.current = true;
        const requestId = ++requestGeneration.current;
        if (append) setLoadingMore(true); else setRefreshing(true);
        const r = await call<{ meetings: MeetingListItem[]; people?: MeetingPerson[]; hasMore: boolean; nextCursor: string | null }>(meetingsUrl(space, cursor));
        if (requestId !== requestGeneration.current) return;
        requesting.current = false;
        setLoadingMore(false);
        setRefreshing(false);
        if (!r.ok) { setError(r.error); setMeetings(m => m ?? []); return; }
        setError(null);
        setMeetings(current => append
            ? [...(current ?? []), ...r.meetings.filter(item => !(current ?? []).some(existing => existing.id === item.id))]
            : r.meetings);
        if (r.people) setPeople(r.people);
        setNextCursor(r.nextCursor);
        setHasMore(r.hasMore);
    }, [space]);

    /** Same "rename" action as inside a meeting; the list is updated in place on success */
    const saveName = async () => {
        if (!renaming || !renaming.title.trim() || savingName) return;
        setSavingName(true);
        const r = await call<{ title: string }>(meetingUrl(renaming.id, space), { action: 'rename', title: renaming.title });
        setSavingName(false);
        if (!r.ok) { setError(r.error); return; }
        setMeetings(list => list?.map(x => (x.id === renaming.id ? { ...x, title: r.title } : x)) ?? list);
        setError(null);
        setRenaming(null);
    };

    // (Re)load whenever the list is shown again, e.g. after coming back from a meeting
    useEffect(() => {
        if (view.kind !== 'list') return;
        setMeetings(null);
        setNextCursor(null);
        setHasMore(false);
        setLoadingMore(false);
        requesting.current = false;
        void loadPage();
        return cancelPageRequests;
    }, [view.kind, space, loadPage, cancelPageRequests]);

    const ready = useMemo(() => (meetings ?? []).filter(m => m.status === 'ready'), [meetings]);
    const filteredMeetings = useMemo(() => (meetings ?? []).filter(m => {
        const normalizedSearch = search.trim().toLocaleLowerCase();
        const meetingDate = m.status === 'scheduled' && m.scheduledFor ? m.scheduledFor.slice(0, 10) : m.meetingDate;
        return (!normalizedSearch || m.title.toLocaleLowerCase().includes(normalizedSearch))
            && (!statusFilter || m.status === statusFilter || (statusFilter === 'processing' && PROCESSING.includes(m.status)))
            && (!fromDate || meetingDate >= fromDate)
            && (!toDate || meetingDate <= toDate);
    }), [meetings, search, statusFilter, fromDate, toDate]);
    /** Owner 2026-12-15: the timeline's days, in list order; online meetings still to come sit under "Upcoming" */
    const days = useMemo(() => {
        const out: Array<{ key: string; label: string; items: MeetingListItem[] }> = [];
        const now = Date.now();
        for (const m of filteredMeetings) {
            const upcoming = m.status === 'scheduled' && !!m.scheduledFor && Date.parse(m.scheduledFor) > now;
            const date = m.status === 'scheduled' && m.scheduledFor ? m.scheduledFor.slice(0, 10) : m.meetingDate;
            const key = upcoming ? 'upcoming' : date;
            let day = out.find(d => d.key === key);
            if (!day) out.push(day = { key, label: upcoming ? 'Upcoming' : meetingDayLabel(date), items: [] });
            day.items.push(m);
        }
        return out;
    }, [filteredMeetings]);
    const unsentTasks = useMemo(() => ready.reduce((n, m) => n + Math.max(0, m.tasks.total - m.tasks.sent), 0), [ready]);
    const activeFilters = Number(!!search.trim()) + Number(!!statusFilter) + Number(!!fromDate || !!toDate);
    const togglePick = (id: string) => setPicked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else if (n.size < BULK_MAX) n.add(id); return n; });

    useEffect(() => {
        if (!hasMore || !nextCursor || !loadMoreRef.current) return;
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) void loadPage(nextCursor, true);
        }, { rootMargin: '240px' });
        observer.observe(loadMoreRef.current);
        return () => observer.disconnect();
    }, [hasMore, nextCursor, loadPage]);

    /** Owner 2026-11-13: the ticked meetings' notes as one file. One call brings everything; the file is made on the phone. */
    const downloadPicked = async (kind: 'pdf' | 'word') => {
        if (!picked?.size || exporting) return;
        setExporting(kind);
        setFlash(null);
        const ids = ready.filter(m => picked.has(m.id)).map(m => m.id);
        const r = await call<{ items: Array<{ meeting: MeetingDetail; tasks: MeetingTask[] }> }>(meetingsUrl(space), { action: 'bulk', ids }, { timeoutMs: 60_000 });
        if (!r.ok) { setExporting(null); setFlash(r.error); return; }
        const items: ExportInput[] = r.items.map(it => ({ meeting: it.meeting, tasks: it.tasks, includeTranscript: withTranscript }));
        try {
            if (!items.length) { setFlash('None of the chosen meetings has notes yet.'); return; }
            if (kind === 'pdf') await exportManyPdf(items); else exportManyWord(items);
            setFlash(`Downloaded the notes of ${items.length} meeting${items.length === 1 ? '' : 's'}${items.length < ids.length ? ` (${ids.length - items.length} had no notes yet)` : ''}.`);
            setPicked(null);
        } catch {
            setFlash(`Could not make the ${kind === 'pdf' ? 'PDF' : 'Word'} file. Please try again.`);
        } finally {
            setExporting(null);
        }
    };

    if (view.kind === 'new') {
        return <NewMeeting space={space} people={people} kind={view.meeting} onCancel={() => setView({ kind: 'list' })} onStarted={(id, title, file) => setView({ kind: 'record', id, title, file })} onOnlineCreated={id => setView({ kind: 'review', id })} />;
    }
    if (view.kind === 'record') {
        return <MeetingRecorder space={space} meetingId={view.id} title={view.title} file={view.file} people={people} onDone={() => setView({ kind: 'review', id: view.id })} onBack={() => setView({ kind: 'review', id: view.id })} onDiscarded={() => setView({ kind: 'list' })} />;
    }
    if (view.kind === 'review') {
        return <MeetingReview space={space} meetingId={view.id} people={people} initialTranscriptSecond={view.initialTimestamp} onBack={() => setView({ kind: 'list' })} onContinueRecording={(id, title) => setView({ kind: 'record', id, title, file: null })} />;
    }
    if (view.kind === 'ask') {
        return <AskMeetings space={space} initialMeeting={view.meeting} initialPrompt={view.prompt} onBack={() => setView({ kind: 'list' })}
            onOpenMeeting={(id, seconds) => setView({ kind: 'review', id, initialTimestamp: seconds })} />;
    }

    const selecting = picked !== null;
    return (
        <div className="mx-auto max-w-6xl space-y-5"
            onTouchStart={e => { touchStartY.current = window.scrollY <= 0 ? e.touches[0]?.clientY ?? null : null; }}
            onTouchEnd={e => {
                const start = touchStartY.current;
                touchStartY.current = null;
                if (start !== null && window.scrollY <= 0 && (e.changedTouches[0]?.clientY ?? start) - start > 80) void loadPage();
            }}>
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h2 className="text-xl font-black text-zinc-900 dark:text-zinc-100">Meeting Assistant</h2>
                    <p className="text-sm text-zinc-500">Record a meeting on this phone, or hold it online with a video link. You get the notes and a task list to send.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setFiltersOpen(true)} aria-expanded={filtersOpen}
                        className="flex items-center gap-2 rounded-2xl border border-zinc-300 px-3 py-3 text-sm font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                        <SlidersHorizontal className="h-4 w-4" /> Filter{activeFilters ? ` (${activeFilters})` : ''}
                    </button>
                    <button type="button" onClick={() => void loadPage()} disabled={refreshing}
                        className="flex items-center gap-2 rounded-2xl border border-zinc-300 px-3 py-3 text-sm font-bold text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                        aria-label="Refresh meetings">
                        <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /> <span className="sr-only sm:not-sr-only">Refresh</span>
                    </button>
                    {ready.length > 0 && (
                        <button type="button" onClick={() => { setPicked(selecting ? null : new Set()); setFlash(null); }}
                            className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-sm font-bold ${selecting
                                ? 'border-indigo-600 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300'
                                : 'border-zinc-300 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800'}`}>
                            {selecting ? <X className="h-4 w-4" /> : <CheckSquare className="h-4 w-4" />} {selecting ? 'Done' : 'Select'}
                        </button>
                    )}
                    <button type="button" onClick={() => setView({ kind: 'new', meeting: 'room' })} disabled={!!error && !meetings?.length}
                        className="flex items-center gap-2 rounded-2xl bg-red-600 px-5 py-3 text-sm font-black text-white shadow-sm hover:bg-red-700 disabled:opacity-50">
                        <Mic className="h-4 w-4" /> Record a meeting
                    </button>
                    <button type="button" onClick={() => setView({ kind: 'new', meeting: 'online' })} disabled={!!error && !meetings?.length}
                        className="flex items-center gap-2 rounded-2xl bg-indigo-600 px-5 py-3 text-sm font-black text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50">
                        <Video className="h-4 w-4" /> New video meeting
                    </button>
                </div>
            </div>

            {filtersOpen && (
                <div className="fixed inset-0 z-50 flex items-end bg-black/40 sm:items-center sm:justify-center" onClick={() => setFiltersOpen(false)}>
                    <section role="dialog" aria-modal="true" aria-labelledby="meeting-filters-title"
                        onClick={e => e.stopPropagation()} onKeyDown={e => { if (e.key === 'Escape') setFiltersOpen(false); }}
                        className="w-full space-y-4 rounded-t-3xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl dark:bg-zinc-900 sm:max-w-md sm:rounded-3xl">
                        <div className="flex items-center justify-between">
                            <h3 id="meeting-filters-title" className="text-lg font-black text-zinc-900 dark:text-zinc-100">Find meetings</h3>
                            <button type="button" onClick={() => setFiltersOpen(false)} aria-label="Close filters" className="rounded-full p-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800"><X className="h-5 w-5" /></button>
                        </div>
                        <label className="block text-xs font-bold text-zinc-600 dark:text-zinc-300">
                            Search loaded meetings
                            <input autoFocus value={search} onChange={e => setSearch(e.target.value)} placeholder="Meeting name" className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm text-zinc-900 outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" />
                        </label>
                        <label className="block text-xs font-bold text-zinc-600 dark:text-zinc-300">
                            Status
                            <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100">
                                <option value="">All statuses</option>
                                <option value="processing">Processing (any step)</option>
                                {Object.entries(STATUS_LABEL).filter(([status]) => status !== 'discarded').map(([status, label]) => <option key={status} value={status}>{label}</option>)}
                            </select>
                        </label>
                        <div className="grid grid-cols-2 gap-3">
                            <label className="text-xs font-bold text-zinc-600 dark:text-zinc-300">From<input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" /></label>
                            <label className="text-xs font-bold text-zinc-600 dark:text-zinc-300">To<input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" /></label>
                        </div>
                        <div className="flex gap-2 pt-1">
                            <button type="button" onClick={() => { setSearch(''); setStatusFilter(''); setFromDate(''); setToDate(''); }}
                                className="flex-1 rounded-xl border border-zinc-300 px-4 py-3 text-sm font-bold text-zinc-700 dark:border-zinc-700 dark:text-zinc-200">Clear</button>
                            <button type="button" onClick={() => setFiltersOpen(false)} className="flex-1 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-black text-white">Show meetings</button>
                        </div>
                        <p className="text-[11px] text-zinc-500">Filters search the meetings loaded so far. Scroll down to load older meetings.</p>
                    </section>
                </div>
            )}

            {error && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">{error}</p>}
            {flash && (
                <div className="flex items-start justify-between gap-3 rounded-xl bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-200" role="status">
                    <span>{flash}</span>
                    <button type="button" onClick={() => setFlash(null)} className="text-xs font-bold opacity-70 hover:opacity-100">Close</button>
                </div>
            )}

            {/* Owner 2026-11-13: the bulk download bar */}
            {selecting && (
                <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-indigo-200 bg-white p-3 shadow-md dark:border-indigo-900 dark:bg-zinc-900">
                    <span className="text-sm font-bold text-zinc-800 dark:text-zinc-200">{picked.size} of {ready.length} chosen</span>
                    <button type="button" onClick={() => setPicked(new Set(ready.slice(0, BULK_MAX).map(m => m.id)))} className="rounded-lg px-2 py-1 text-xs font-bold text-indigo-700 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-950/40">
                        All ready{ready.length > BULK_MAX ? ` (first ${BULK_MAX})` : ''}
                    </button>
                    <button type="button" onClick={() => setPicked(new Set())} className="rounded-lg px-2 py-1 text-xs font-bold text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">None</button>
                    <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                        <input type="checkbox" checked={withTranscript} onChange={e => setWithTranscript(e.target.checked)} className="h-3.5 w-3.5 accent-indigo-600" />
                        Include transcripts
                    </label>
                    <button type="button" disabled={!picked.size || !!exporting} onClick={() => void downloadPicked('pdf')}
                        className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-black text-white hover:bg-indigo-700 disabled:opacity-40">
                        {exporting === 'pdf' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} PDF
                    </button>
                    <button type="button" disabled={!picked.size || !!exporting} onClick={() => void downloadPicked('word')}
                        className="flex items-center gap-1.5 rounded-xl border border-zinc-300 px-3.5 py-2 text-xs font-bold text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                        {exporting === 'word' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />} Word
                    </button>
                    <p className="w-full text-[11px] text-zinc-500">One file with all the chosen meetings, one after another. Only meetings with notes can be chosen (up to {BULK_MAX}).</p>
                </div>
            )}

            <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
                <div className="min-w-0 flex-1">
                    {meetings === null ? (
                        <p className="flex items-center gap-2 text-sm font-semibold text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
                    ) : meetings.length === 0 && !error ? (
                        <div className="rounded-3xl border border-dashed border-zinc-300 p-10 text-center dark:border-zinc-700">
                            <Mic className="mx-auto h-8 w-8 text-zinc-300" />
                            <p className="mt-3 text-sm font-semibold text-zinc-600 dark:text-zinc-300">No meetings yet.</p>
                            <p className="text-xs text-zinc-500">Press &ldquo;New meeting&rdquo; when the next one starts.</p>
                        </div>
                    ) : (
                        <>
                        {filteredMeetings.length === 0 && meetings.length > 0 && <p className="rounded-2xl border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500 dark:border-zinc-700">No loaded meetings match these filters.</p>}
                        {/* Owner 2026-12-15: the timeline, one section per day; the time each meeting was held is on the left */}
                        {days.map(day => (
                            <section key={day.key} aria-label={day.label}>
                                <h3 className="mb-2 mt-3 pl-[88px] text-[13px] font-black text-zinc-700 dark:text-zinc-300 sm:pl-[104px]">{day.label}</h3>
                                <ul>
                                    {day.items.map(m => {
                                        const start = m.status === 'scheduled' && m.scheduledFor ? m.scheduledFor : meetingStart(m);
                                        const end = m.durationSeconds && start ? niceTime(new Date(Date.parse(start) + m.durationSeconds * 1000).toISOString()) : '';
                                        return (
                                            <li key={m.id} className="flex items-stretch">
                                                <span className="w-16 shrink-0 pt-[18px] text-right text-xs font-black text-zinc-700 dark:text-zinc-300 sm:w-20 sm:text-[13px]">{niceTime(start)}</span>
                                                <span aria-hidden="true" className="flex w-6 shrink-0 flex-col items-center pt-[21px]">
                                                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${DOT_STYLE[m.status] || 'bg-amber-500'}`} />
                                                    <span className="mt-1 w-0.5 flex-1 bg-zinc-200 dark:bg-zinc-800" />
                                                </span>
                                                <div className="min-w-0 flex-1 pb-2.5 pl-2">
                                                    {renaming?.id === m.id ? (
                                                        // Owner 2026-10-30: rename straight from the list
                                                        <form onSubmit={e => { e.preventDefault(); void saveName(); }}
                                                            className="flex flex-wrap items-center gap-2 rounded-2xl border border-indigo-300 bg-white p-3 shadow-sm dark:border-indigo-700 dark:bg-zinc-900">
                                                            <input autoFocus value={renaming.title} maxLength={150} aria-label="Meeting name"
                                                                onChange={e => setRenaming({ id: m.id, title: e.target.value })}
                                                                onKeyDown={e => { if (e.key === 'Escape') setRenaming(null); }}
                                                                className="min-w-0 flex-1 rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm font-bold text-zinc-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" />
                                                            <button type="submit" disabled={savingName || !renaming.title.trim()}
                                                                className="flex h-9 items-center gap-1 rounded-xl bg-indigo-600 px-3 text-xs font-black text-white hover:bg-indigo-700 disabled:opacity-40">
                                                                {savingName ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Save
                                                            </button>
                                                            <button type="button" onClick={() => setRenaming(null)} className="h-9 rounded-xl px-3 text-xs font-bold text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">Cancel</button>
                                                        </form>
                                                    ) : (
                                                        <div className={`flex items-stretch rounded-2xl border bg-white shadow-sm transition-colors dark:bg-zinc-900 ${selecting && picked.has(m.id)
                                                            ? 'border-indigo-400 ring-2 ring-indigo-500/20 dark:border-indigo-600'
                                                            : 'border-zinc-200 hover:border-indigo-300 dark:border-zinc-800 dark:hover:border-indigo-700'}`}>
                                                            {selecting ? (
                                                                // Select mode: the whole row ticks the meeting (only meetings with notes)
                                                                <button type="button" disabled={m.status !== 'ready'} onClick={() => togglePick(m.id)} aria-pressed={picked.has(m.id)}
                                                                    className="flex w-12 shrink-0 items-center justify-center rounded-l-2xl text-indigo-600 disabled:opacity-30">
                                                                    {picked.has(m.id) ? <CheckSquare className="h-5 w-5" /> : <Square className="h-5 w-5 text-zinc-400" />}
                                                                </button>
                                                            ) : (
                                                                <button type="button" onClick={() => setRenaming({ id: m.id, title: m.title })} aria-label={`Rename ${m.title}`} title="Rename"
                                                                    className="order-last flex w-11 shrink-0 items-center justify-center rounded-r-2xl border-l border-zinc-100 text-zinc-400 hover:bg-zinc-50 hover:text-zinc-700 dark:border-zinc-800 dark:hover:bg-zinc-800 dark:hover:text-zinc-200">
                                                                    <Pencil className="h-4 w-4" />
                                                                </button>
                                                            )}
                                                            <button type="button" disabled={selecting && m.status !== 'ready'}
                                                                onClick={() => (selecting ? togglePick(m.id) : setView({ kind: 'review', id: m.id }))}
                                                                className={`flex min-w-0 flex-1 items-center gap-3 p-4 text-left disabled:opacity-50 sm:gap-4 ${selecting ? 'rounded-r-2xl' : 'rounded-l-2xl'}`}>
                                                                <div className="min-w-0 flex-1">
                                                                    <p className="flex items-center gap-1.5 truncate text-sm font-black text-zinc-900 dark:text-zinc-100">
                                                                        {m.confidential && <Lock className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-label="Confidential" />}
                                                                        {m.kind === 'online' && <Video className="h-3.5 w-3.5 shrink-0 text-indigo-500" aria-label="Online meeting" />}
                                                                        <span className="truncate">{m.title}</span>
                                                                    </p>
                                                                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs font-semibold text-zinc-500">
                                                                        <span>{m.status === 'scheduled' && m.scheduledFor ? niceDateTime(m.scheduledFor) : end ? `${niceTime(start)} – ${end}` : niceDate(m.meetingDate)}</span>
                                                                        {m.durationSeconds ? <span>· {lengthWords(m.durationSeconds)}</span> : null}
                                                                        <span className="flex items-center gap-1">· <Users className="h-3 w-3" /> {m.peopleCount}</span>
                                                                        <span>· by {m.mine ? 'you' : m.createdByName}</span>
                                                                    </p>
                                                                </div>
                                                                <div className="flex shrink-0 flex-col items-end gap-1">
                                                                    <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-black ${STATUS_STYLE[m.status] || 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300'}`}>
                                                                        {PROCESSING.includes(m.status) ? 'Processing' : STATUS_LABEL[m.status]}
                                                                    </span>
                                                                    {m.status === 'ready' && <span className="text-[11px] font-semibold text-zinc-500">{m.tasks.sent}/{m.tasks.total} tasks sent</span>}
                                                                </div>
                                                                {!selecting && <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400" />}
                                                            </button>
                                                            {!selecting && m.status === 'ready' && (
                                                                <button type="button" onClick={() => setView({ kind: 'ask', meeting: { id: m.id, title: m.title } })}
                                                                    aria-label={`Ask about ${m.title}`} title="Ask about this meeting"
                                                                    className="flex w-10 shrink-0 items-center justify-center border-l border-zinc-100 text-indigo-500 hover:bg-indigo-50 dark:border-zinc-800 dark:hover:bg-indigo-950/40">
                                                                    <Sparkles className="h-4 w-4" />
                                                                </button>
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </section>
                        ))}
                        <div ref={loadMoreRef} aria-hidden="true" />
                        {loadingMore && <p className="flex items-center justify-center gap-2 py-2 text-sm font-semibold text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading older meetings…</p>}
                        {!hasMore && meetings.length > 0 && <p className="py-2 text-center text-xs text-zinc-400">You’re all caught up.</p>}
                        </>
                    )}
                </div>

                {/* Owner 2026-12-15: the side panel (above the list on a phone) */}
                <aside className="order-first w-full shrink-0 space-y-4 lg:order-last lg:w-80">
                    <section className="space-y-3 rounded-3xl border border-indigo-200 bg-indigo-50/60 p-4 dark:border-indigo-900 dark:bg-indigo-950/25 sm:p-5">
                        <div className="flex items-center gap-3 lg:block">
                            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white text-indigo-600 shadow-sm dark:bg-zinc-900 dark:text-indigo-300"><Sparkles className="h-5 w-5" /></div>
                            <div className="min-w-0 lg:mt-3">
                                <p className="text-[10px] font-black uppercase tracking-widest text-indigo-700 dark:text-indigo-300">Meeting intelligence</p>
                                <h3 className="mt-1 text-base font-black text-zinc-900 dark:text-zinc-100">Ask your meetings, not your memory.</h3>
                            </div>
                        </div>
                        <p className="text-xs leading-5 text-zinc-600 dark:text-zinc-400">Find decisions and discussions across meetings you can access, with links to the transcript evidence.</p>
                        <div className="flex flex-wrap gap-2 lg:flex-col">
                            {ASK_PROMPTS.map(prompt => (
                                <button key={prompt} type="button" onClick={() => setView({ kind: 'ask', meeting: null, prompt })}
                                    className="rounded-xl border border-indigo-200 bg-white/80 px-3 py-2 text-left text-xs font-bold text-indigo-800 hover:bg-white dark:border-indigo-800 dark:bg-zinc-900 dark:text-indigo-200 dark:hover:bg-zinc-800">
                                    {prompt}
                                </button>
                            ))}
                        </div>
                        <button type="button" onClick={() => setView({ kind: 'ask', meeting: null })}
                            className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-black text-white shadow-sm hover:bg-indigo-700">
                            Ask your meetings <ChevronRight className="h-4 w-4" />
                        </button>
                    </section>

                    {/* Owner 2026-11-13: audio a previous page left on this phone goes up from here */}
                    <PendingUploads space={space} onOpen={id => setView({ kind: 'review', id })} />

                    <section className="space-y-3 rounded-3xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
                        <h3 className="text-[13px] font-black text-zinc-900 dark:text-zinc-100">Show</h3>
                        <div className="flex flex-wrap gap-1.5">
                            {QUICK_STATUS.map(([value, label]) => (
                                <button key={value || 'all'} type="button" onClick={() => setStatusFilter(value)} aria-pressed={statusFilter === value}
                                    className={`rounded-full border px-3 py-1.5 text-xs font-bold ${statusFilter === value
                                        ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                                        : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'}`}>
                                    {label}
                                </button>
                            ))}
                        </div>
                        {meetings !== null && meetings.length > 0 && (
                            <>
                            <div className="hidden grid-cols-2 gap-2 lg:grid">
                                <div className="rounded-2xl bg-zinc-50 p-3 dark:bg-zinc-800/60"><p className="text-xl font-black text-zinc-900 dark:text-zinc-100">{unsentTasks}</p><p className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">tasks not sent yet</p></div>
                                <div className="rounded-2xl bg-zinc-50 p-3 dark:bg-zinc-800/60"><p className="text-xl font-black text-zinc-900 dark:text-zinc-100">{ready.length}</p><p className="text-xs font-semibold text-zinc-600 dark:text-zinc-400">meetings with notes</p></div>
                            </div>
                            <p className="hidden text-[11px] text-zinc-500 lg:block">Counted from the meetings loaded so far.</p>
                            </>
                        )}
                    </section>
                </aside>
            </div>
        </div>
    );
}
