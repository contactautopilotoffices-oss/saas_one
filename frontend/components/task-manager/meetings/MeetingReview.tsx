'use client';

import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
    AlertTriangle, ArrowLeft, AudioLines, Check, CheckCircle2, ChevronDown, Circle, CircleHelp, Copy, Download, FileText, Link2, Loader2, Lock, Mail, MessageCircle, Mic, NotebookText, Pencil, PhoneOff, Plus, RotateCcw, Send, Sparkles, Trash2, UserPlus, Video, X,
} from 'lucide-react';
import {
    PROCESSING, STATUS_LABEL, call, clock, joinLink, meetingUrl, niceDate, niceDateTime, type MeetingDetail, type MeetingPerson, type MeetingStatus, type MeetingTask, type MeetingSpace, type SendAs,
} from './api';
import { exportPdf, exportWord } from './exportNotes';
import { SKIP_REASON_TEXT } from '../voice/voiceApi';
import PendingUploads from './PendingUploads';
import AttendeesEditor from './AttendeesEditor';
import GuestPanel from './GuestPanel';
import { forgetMeeting } from './pieceStore';
import { taskSwipeAction, transcriptOffset, transcriptWindow } from './meetingReviewInteractions';

/**
 * Owner 2026-10-29: one meeting. While it is processing, this screen polls (each poll moves the work forward one step).
 * When ready: summary, decisions, notes, open questions, and the task list — each task can be edited (what, who, when,
 * note) and sent with its own Send button, or all at once. Tasks are sent "from Autopilot".
 */

type Data = { meeting: MeetingDetail; tasks: MeetingTask[]; people: MeetingPerson[]; me: { name: string; department: string } };
type VirtualTranscriptHandle = { scrollToSecond: (seconds: number) => void };
const IN_MEETING = 'In this meeting';
const POLL_MS = 4_000;
/**
 * How soon to ask again: while processing, and (owner 2026-11-18) while an online call is live, every few seconds; a
 * scheduled online meeting a little more slowly, to notice when someone joins or a guest is waiting (stage 2);
 * anything else not at all.
 */
const pollDelay = (status: MeetingStatus) => (PROCESSING.includes(status) || status === 'live' ? POLL_MS : status === 'scheduled' ? 6_000 : null);
const input = 'w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100';

export default function MeetingReview({ space, meetingId, people: peopleWithVoice = [], onBack, backLabel = 'All meetings', onContinueRecording, initialTranscriptSecond }: {
    space: MeetingSpace;
    meetingId: string;
    /** Everyone in the Task Manager with their "voice ready" mark (from the list); the meeting's own list is the fallback */
    people?: MeetingPerson[];
    onBack: () => void;
    backLabel?: string;
    onContinueRecording: (id: string, title: string) => void;
    initialTranscriptSecond?: number;
}) {
    const [data, setData] = useState<Data | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState<string | null>(null);
    const [flash, setFlash] = useState<string | null>(null);
    const [showTranscript, setShowTranscript] = useState(false);
    const [highlightedTranscriptSecond, setHighlightedTranscriptSecond] = useState<number | null>(null);
    const transcriptRef = useRef<VirtualTranscriptHandle>(null);
    const [sendAs, setSendAs] = useState<SendAs>('autopilot');
    /** A task just added by hand: shown at the top, its title selected so the person can type straight away */
    const [newTaskId, setNewTaskId] = useState<string | null>(null);
    const [withTranscript, setWithTranscript] = useState(false);
    const [exporting, setExporting] = useState(false);
    /** The meeting's name while it is being changed (null = not editing) */
    const [titleDraft, setTitleDraft] = useState<string | null>(null);
    /** Owner 2026-11-02: "To send" / "Sent" tabs over the tasks (null = not chosen yet: Sent when nothing is left to send) */
    const [taskTab, setTaskTab] = useState<'todo' | 'sent' | null>(null);
    /** Owner 2026-11-13: audio pieces of this meeting still on this phone (Finish waits for them) */
    const [localPending, setLocalPending] = useState(0);
    /** Owner 2026-11-13: the server is missing pieces that are not on this phone either */
    const [missing, setMissing] = useState<{ missing: number; missingSeconds: number } | null>(null);
    const [editPeople, setEditPeople] = useState(false);
    /** After the people changed on a ready meeting: offer to write the notes again */
    const [rewriteOffer, setRewriteOffer] = useState(false);
    const [sendLinkWa, setSendLinkWa] = useState(false);
    const [sendLinkEmail, setSendLinkEmail] = useState(false);
    const saving = useRef(new Set<Promise<unknown>>());
    const alive = useRef(true);
    const initialJumpDone = useRef(false);
    const openTranscriptAt = useCallback((seconds: number | null) => {
        setShowTranscript(true);
        if (seconds === null) return;
        const second = Math.floor(seconds);
        setHighlightedTranscriptSecond(second);
        window.setTimeout(() => transcriptRef.current?.scrollToSecond(second), 80);
        window.setTimeout(() => setHighlightedTranscriptSecond(current => current === second ? null : current), 2200);
    }, []);

    useEffect(() => {
        if (initialJumpDone.current || initialTranscriptSecond === undefined || data?.meeting.status !== 'ready') return;
        initialJumpDone.current = true;
        openTranscriptAt(initialTranscriptSecond);
    }, [data?.meeting.status, initialTranscriptSecond, openTranscriptAt]);

    const load = useCallback(async () => {
        const r = await call<Data>(meetingUrl(meetingId, space));
        if (!alive.current) return null;
        if (!r.ok) { setError(r.error); return null; }
        setError(null);
        setData({ meeting: r.meeting, tasks: r.tasks, people: r.people, me: r.me });
        return r.meeting.status;
    }, [meetingId, space]);

    // Poll while processing: the next poll starts only after the previous one has answered
    useEffect(() => {
        alive.current = true;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const tick = async () => {
            const status = await load();
            const wait = status ? pollDelay(status) : null;
            if (alive.current && wait) timer = setTimeout(tick, wait);
        };
        void tick();
        return () => { alive.current = false; if (timer) clearTimeout(timer); };
    }, [load]);

    /** Edits are saved as they are made; Send waits for any save still running. */
    const track = useCallback(<T,>(p: Promise<T>) => {
        saving.current.add(p);
        void p.finally(() => saving.current.delete(p));
        return p;
    }, []);

    const act = async (label: string, body: Record<string, unknown>, after?: (r: Record<string, unknown>) => void) => {
        setBusy(label);
        const r = await call(meetingUrl(meetingId, space), body);
        setBusy(null);
        if (!r.ok) {
            // Owner 2026-11-13: Finish while pieces the phone recorded are still missing → ask, do not fail
            if (r.code === 'PIECES_MISSING') { setMissing({ missing: Number(r.details?.missing ?? 0), missingSeconds: Number(r.details?.missingSeconds ?? 0) }); return false; }
            setFlash(r.error);
            return false;
        }
        after?.(r);
        await load();
        return true;
    };

    /** Recording done (from this screen, after a reload): the phone's leftover copy is gone once the server has it all. */
    const finish = (force = false) => void act('finish', { action: 'finish', ...(force ? { force: true } : {}) }, () => { setMissing(null); void forgetMeeting(meetingId); void pollAgain(); });

    const send = async (taskIds: string[]) => {
        if (!taskIds.length) return;
        await Promise.allSettled([...saving.current]);
        await act(taskIds.length === 1 ? `send:${taskIds[0]}` : 'send-all', { action: 'send', taskIds, sendAs }, r => {
            const sent = (r.sent as Array<{ name: string }>) || [];
            const skipped = (r.skipped as Array<{ title: string; why: string }>) || [];
            setFlash(`${sent.length ? `Sent ${sent.length} task${sent.length === 1 ? '' : 's'}.` : ''}${skipped.filter(s => s.why !== 'already sent').length ? ` ${skipped.filter(s => s.why !== 'already sent').length} not sent — see the cards.` : ''}`.trim() || 'Nothing to send.');
        });
    };

    // Owner 2026-10-29: the people who were in the meeting come first; everyone else follows by department
    const peopleByDept = useMemo(() => {
        const present = new Set((data?.meeting.attendees ?? []).map(a => a.id));
        const here: MeetingPerson[] = [];
        const groups = new Map<string, MeetingPerson[]>();
        for (const p of data?.people ?? []) {
            if (present.has(p.id)) { here.push(p); continue; }
            const k = p.department || 'Other';
            groups.set(k, [...(groups.get(k) ?? []), p]);
        }
        const rest = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
        return here.length ? [[IN_MEETING, here] as [string, MeetingPerson[]], ...rest] : rest;
    }, [data?.people, data?.meeting.attendees]);

    if (!data) {
        return (
            <div className="space-y-4">
                <BackButton onBack={onBack} label={backLabel} />
                {error ? <p className="rounded-xl bg-red-50 px-3 py-2 text-sm font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</p>
                    : <p className="flex items-center gap-2 text-sm font-semibold text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>}
            </div>
        );
    }

    const { meeting: m, tasks } = data;
    const drafts = tasks.filter(t => t.status === 'draft');
    const readyToSend = drafts.filter(t => t.ownerUserIds.length > 0);
    const sentCount = tasks.filter(t => t.status === 'sent').length;
    // "Sending" stays under To send (it is still in progress); the Sent tab is the record, newest first
    const toSend = tasks.filter(t => t.status !== 'sent');
    const sentTasks = tasks.filter(t => t.status === 'sent').sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));
    const tab = taskTab ?? (toSend.length === 0 && sentTasks.length > 0 ? 'sent' : 'todo');

    return (
        <div className={`mx-auto max-w-4xl space-y-5 ${tab === 'todo' && readyToSend.length ? 'pb-24 sm:pb-0' : ''}`}>
            <BackButton onBack={onBack} label={backLabel} />

            {/* Header */}
            <div className="rounded-3xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                        {/* Owner 2026-10-29: the meeting's name can be changed */}
                        {titleDraft === null ? (
                            <h2 className="flex items-center gap-2 text-xl font-black text-zinc-900 dark:text-zinc-100">
                                {m.confidential && <Lock className="h-4 w-4 shrink-0 text-zinc-400" aria-label="Confidential" />}
                                <span className="truncate">{m.title}</span>
                                <button type="button" onClick={() => setTitleDraft(m.title)} aria-label="Rename meeting" title="Rename"
                                    className="shrink-0 rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200">
                                    <Pencil className="h-4 w-4" />
                                </button>
                            </h2>
                        ) : (
                            <form className="flex flex-wrap items-center gap-2"
                                onSubmit={e => { e.preventDefault(); if (titleDraft.trim()) void act('rename', { action: 'rename', title: titleDraft }, () => setTitleDraft(null)); }}>
                                <input autoFocus value={titleDraft} onChange={e => setTitleDraft(e.target.value)} maxLength={150} aria-label="Meeting name"
                                    onKeyDown={e => { if (e.key === 'Escape') setTitleDraft(null); }}
                                    className={`${input} max-w-md text-base font-bold`} />
                                <button type="submit" disabled={!!busy || !titleDraft.trim()} className="flex items-center gap-1 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-black text-white hover:bg-indigo-700 disabled:opacity-40">
                                    {busy === 'rename' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Save
                                </button>
                                <button type="button" onClick={() => setTitleDraft(null)} className="rounded-xl px-3 py-2 text-xs font-bold text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">Cancel</button>
                            </form>
                        )}
                        <p className="mt-0.5 text-xs font-semibold text-zinc-500">
                            {niceDate(m.meetingDate)}{m.durationSeconds ? ` · ${clock(m.durationSeconds)} long` : ''} · {STATUS_LABEL[m.status]}
                        </p>
                    </div>
                    {m.mine && m.status !== 'discarded' && (
                        <button type="button" disabled={!!busy}
                            onClick={() => { if (window.confirm('Delete this meeting? Tasks already sent stay with the people.')) void act('discard', { action: 'discard' }, () => onBack()); }}
                            className="flex items-center gap-1.5 rounded-xl border border-zinc-300 px-3 py-2 text-xs font-bold text-zinc-600 hover:bg-red-50 hover:text-red-700 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-red-950/40">
                            <Trash2 className="h-3.5 w-3.5" /> Delete meeting
                        </button>
                    )}
                </div>
                {/* Owner 2026-11-13: who was present can be changed here too (someone was forgotten, or joined late) */}
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {m.attendees.map(a => <span key={a.id} className="rounded-full bg-zinc-100 px-2.5 py-1 text-[11px] font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">{a.name}</span>)}
                    {m.extraNames.map(n => {
                        const c = m.online?.externalContacts?.find(x => x.name.toLowerCase() === n.toLowerCase());
                        const contact = [c?.phone, c?.email].filter(Boolean).join(' · ');
                        return (
                            <span key={n} title={contact || undefined} className="rounded-full border border-dashed border-zinc-300 px-2.5 py-1 text-[11px] font-bold text-zinc-500 dark:border-zinc-700">
                                {n}{contact ? <span className="ml-1 font-normal text-zinc-400">({contact})</span> : null}
                            </span>
                        );
                    })}
                    {m.attendees.length + m.extraNames.length === 0 && <span className="text-xs font-semibold text-zinc-500">Nobody marked as present.</span>}
                    {m.status !== 'discarded' && !PROCESSING.includes(m.status) && (
                        <button type="button" onClick={() => setEditPeople(true)} aria-label="Change who was present"
                            className="flex items-center gap-1 rounded-full border border-zinc-300 px-2.5 py-1 text-[11px] font-bold text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800">
                            <UserPlus className="h-3 w-3" /> {m.attendees.length + m.extraNames.length ? 'Change' : 'Add people'}
                        </button>
                    )}
                </div>
                {rewriteOffer && m.status === 'ready' && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-indigo-50 px-3 py-2.5 dark:bg-indigo-950/40">
                        <p className="min-w-0 flex-1 text-xs font-semibold text-indigo-900 dark:text-indigo-200">The people changed. Write the notes and draft tasks again with them? Tasks already sent, and tasks you added, stay.</p>
                        <button type="button" disabled={!!busy} onClick={() => void act('rewrite', { action: 'rewrite_notes' }, () => { setRewriteOffer(false); void pollAgain(); })}
                            className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3 py-1.5 text-xs font-black text-white hover:bg-indigo-700 disabled:opacity-40">
                            {busy === 'rewrite' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />} Rewrite notes
                        </button>
                        <button type="button" onClick={() => setRewriteOffer(false)} className="rounded-xl px-2 py-1.5 text-xs font-bold text-indigo-700 hover:bg-indigo-100 dark:text-indigo-300">Keep as is</button>
                    </div>
                )}
                {/* Owner 2026-11-13: what the notes are made from, when the recording was not whole */}
                {m.recording && (m.recording.missingPieces > 0 || m.recording.autoFinished) && m.status !== 'recording' && (
                    <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>
                            {m.recording.missingPieces > 0 ? `About ${clock(m.recording.missingSeconds)} of the recording never reached the server; the notes are made from the rest.` : ''}
                            {m.recording.autoFinished ? ' Nobody pressed Finish, so the audio that arrived was processed by itself.' : ''}
                        </span>
                    </p>
                )}
                {/* Owner 2026-10-29: download the notes (summary, decisions, notes, tasks, optionally the transcript) */}
                {m.status === 'ready' && (
                    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-zinc-100 pt-4 dark:border-zinc-800">
                        <span className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-zinc-500"><Download className="h-3.5 w-3.5" /> Download notes</span>
                        {([['PDF', exportPdf], ['Word', exportWord]] as const).map(([label, run]) => (
                            <button key={label} type="button" disabled={exporting}
                                onClick={async () => {
                                    setExporting(true);
                                    try { await run({ meeting: m, tasks, includeTranscript: withTranscript }); }
                                    catch { setFlash(`Could not make the ${label} file. Please try again.`); }
                                    finally { setExporting(false); }
                                }}
                                className="rounded-xl border border-zinc-300 px-3 py-1.5 text-xs font-bold text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                                {label}
                            </button>
                        ))}
                        {m.transcript.length > 0 && (
                            <label className="ml-1 flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-zinc-600 dark:text-zinc-300">
                                <input type="checkbox" checked={withTranscript} onChange={e => setWithTranscript(e.target.checked)} className="h-3.5 w-3.5 accent-indigo-600" />
                                Include transcript
                            </label>
                        )}
                        {exporting && <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-400" />}
                    </div>
                )}
                {/* Owner 2026-10-29: the notes on WhatsApp to the people present (each also gets their own tasks) */}
                {m.status === 'ready' && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <button type="button" disabled={!!busy || m.attendees.length === 0}
                            title={m.attendees.length === 0 ? 'Nobody from the Task Manager was marked as present' : undefined}
                            onClick={() => {
                                const again = m.notesSentAt ? ' They were already sent once — send again?' : '';
                                if (!window.confirm(`Send the summary, decisions and each person's tasks on WhatsApp to the ${m.attendees.length} ${m.attendees.length === 1 ? 'person' : 'people'} present?${again}`)) return;
                                void act('send_notes', { action: 'send_notes' }, r => {
                                    const sent = Number(r.sent) || 0, failed = Number(r.failed) || 0, noPhone = Number(r.noPhone) || 0;
                                    setFlash([
                                        sent ? `Notes sent on WhatsApp to ${sent} ${sent === 1 ? 'person' : 'people'}.` : 'No notes were sent.',
                                        failed ? `${failed} could not be sent (is the "meeting_notes_v1" template approved?).` : '',
                                        noPhone ? `${noPhone} without a WhatsApp number.` : '',
                                    ].filter(Boolean).join(' '));
                                });
                            }}
                            className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-40">
                            {busy === 'send_notes' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MessageCircle className="h-3.5 w-3.5" />} Send notes on WhatsApp
                        </button>
                        {m.notesSentAt && (
                            <span className="text-[11px] font-semibold text-zinc-500">
                                Last sent {new Date(m.notesSentAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} to {m.notesSentCount ?? 0}
                            </span>
                        )}
                    </div>
                )}
            </div>

            {flash && (
                <div className="flex items-start justify-between gap-3 rounded-xl bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-200" role="status">
                    <span>{flash}</span>
                    <button type="button" onClick={() => setFlash(null)} className="text-xs font-bold opacity-70 hover:opacity-100">Close</button>
                </div>
            )}
            {error && <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">{error}</p>}

            {/* Owner 2026-11-18: an online meeting before or during the call — the link, Join, and End for everyone */}
            {m.kind === 'online' && m.online && (m.status === 'scheduled' || m.status === 'live') && (
                <Panel>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {m.status === 'live' ? (
                            <span className="flex items-center gap-1.5 text-sm font-black text-red-600 dark:text-red-400">
                                <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" aria-hidden /> {m.online.endedAt ? 'Call ended: saving the sound for the notes' : 'Live now, sound being recorded'}
                            </span>
                        ) : (
                            <span className="text-sm font-black text-zinc-800 dark:text-zinc-200">{m.scheduledFor ? `Scheduled for ${niceDateTime(m.scheduledFor)}` : 'Ready to start'}</span>
                        )}
                        {m.online.joinedCount > 0 && <span className="text-xs font-semibold text-zinc-500">{m.online.joinedCount} {m.online.joinedCount === 1 ? 'person has' : 'people have'} joined</span>}
                    </div>
                    {!m.online.endedAt && (
                        <>
                            <div className="mt-3 flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-800/60">
                                <Link2 className="h-4 w-4 shrink-0 text-zinc-400" />
                                <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-700 dark:text-zinc-300">{joinLink(m.online.joinPath)}</span>
                                <button type="button"
                                    onClick={() => { void navigator.clipboard?.writeText(joinLink(m.online!.joinPath)).then(() => setFlash('Link copied. Anyone can use it: people from the team go straight in, others wait until someone lets them in.'), () => setFlash('Could not copy. Select the link and copy it by hand.')); }}
                                    className="flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-xs font-bold text-indigo-700 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-950/40">
                                    <Copy className="h-3.5 w-3.5" /> Copy
                                </button>
                            </div>
                            <div className="mt-3 flex flex-wrap gap-2">
                                <a href={m.online.joinPath} target="_blank" rel="noopener noreferrer"
                                    className="flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-black text-white hover:bg-indigo-700">
                                    <Video className="h-4 w-4" /> Join the call
                                </a>
                                {m.mine && (
                                    <button type="button" disabled={!!busy}
                                        onClick={() => { if (window.confirm(m.status === 'live' ? 'End the call for everyone? The notes are made from the recording.' : 'Close this meeting? Nobody has joined yet, so there will be no notes.')) void act('end_call', { action: 'end_call' }); }}
                                        className="flex items-center gap-2 rounded-xl border border-zinc-300 px-4 py-2.5 text-sm font-bold text-zinc-700 hover:bg-red-50 hover:text-red-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-red-950/40">
                                        {busy === 'end_call' ? <Loader2 className="h-4 w-4 animate-spin" /> : <PhoneOff className="h-4 w-4" />} {m.status === 'live' ? 'End for everyone' : 'Close meeting'}
                                    </button>
                                )}
                            </div>
                            {/* Owner 2026-11-26: send the meeting link via selectable WhatsApp and/or Email checkboxes */}
                            <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-100 pt-3.5 dark:border-zinc-800">
                                <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Send link</span>
                                <label className="flex cursor-pointer items-center gap-1.5 text-xs font-bold text-zinc-700 dark:text-zinc-200">
                                    <input type="checkbox" checked={sendLinkWa} onChange={e => setSendLinkWa(e.target.checked)} className="h-4 w-4 accent-indigo-600" />
                                    <MessageCircle className="h-3.5 w-3.5 text-emerald-600" /> WhatsApp
                                </label>
                                <label className="flex cursor-pointer items-center gap-1.5 text-xs font-bold text-zinc-700 dark:text-zinc-200">
                                    <input type="checkbox" checked={sendLinkEmail} onChange={e => setSendLinkEmail(e.target.checked)} className="h-4 w-4 accent-indigo-600" />
                                    <Mail className="h-3.5 w-3.5 text-indigo-600" /> Email
                                </label>
                                <button type="button"
                                    disabled={!!busy || (!sendLinkWa && !sendLinkEmail) || m.attendees.length + m.extraNames.length === 0}
                                    title={m.attendees.length + m.extraNames.length === 0 ? 'Add people above ("Change") first' : (!sendLinkWa && !sendLinkEmail ? 'Tick WhatsApp, Email, or both' : undefined)}
                                    onClick={() => {
                                        if (m.online?.linkSentAt && !window.confirm('The meeting link was already sent — send it again?')) return;
                                        void act('send_link', { action: 'send_link', whatsapp: sendLinkWa, email: sendLinkEmail }, r => {
                                            const wa = r.whatsapp as { sent: number; failed: number; noContact: number } | undefined;
                                            const em = r.email as { sent: number; failed: number; noContact: number } | undefined;
                                            const parts: string[] = [];
                                            if (wa) {
                                                parts.push([
                                                    wa.sent ? `WhatsApp sent to ${wa.sent}.` : 'WhatsApp: none sent.',
                                                    wa.failed ? `${wa.failed} failed. Check that the WhatsApp invite template is approved and its AiSensy campaign is live.` : '',
                                                    wa.noContact ? `${wa.noContact} without a phone number.` : '',
                                                ].filter(Boolean).join(' '));
                                            }
                                            if (em) {
                                                parts.push([
                                                    em.sent ? `Email sent to ${em.sent}.` : 'Email: none sent.',
                                                    em.failed ? `${em.failed} failed.` : '',
                                                    em.noContact ? `${em.noContact} without an email.` : '',
                                                ].filter(Boolean).join(' '));
                                            }
                                            setFlash(parts.join(' ') || 'Nothing to send.');
                                        });
                                    }}
                                    className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-black text-white hover:bg-emerald-700 disabled:opacity-40">
                                    {busy === 'send_link' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Send link
                                </button>
                                {m.online.linkSentAt && (
                                    <span className="text-[11px] font-semibold text-zinc-500">
                                        Last sent {new Date(m.online.linkSentAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} to {m.online.linkSentCount ?? 0}
                                    </span>
                                )}
                                {m.attendees.length + m.extraNames.length === 0 && (
                                    <span className="text-[11px] text-zinc-500">Click &ldquo;Change&rdquo; above to pick people first.</span>
                                )}
                            </div>
                            {/* Stage 2: the people waiting to be let in (the one link above is for everyone) */}
                            {m.online.guests && (
                                <div className="mt-3">
                                    <GuestPanel guests={m.online.guests} onAction={async body => {
                                        const r = await call(meetingUrl(meetingId, space), body);
                                        if (!r.ok) return r.error;
                                        await load();
                                        return null;
                                    }} />
                                </div>
                            )}
                        </>
                    )}
                    {m.online.problem && (
                        <p className="mt-3 flex items-start gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {m.online.problem}
                        </p>
                    )}
                    <p className="mt-3 text-xs text-zinc-500">
                        {m.online.endedAt
                            ? 'The notes start by themselves as soon as the recording is saved. You can close this page.'
                            : 'Share the link with the people you picked. When the call ends, the notes are made by themselves.'}
                    </p>
                </Panel>
            )}

            {/* Still recording (e.g. the page was reloaded) */}
            {m.status === 'recording' && (
                <>
                    {/* Owner 2026-11-13: audio of this meeting still on this phone goes up first; Finish waits for it */}
                    <PendingUploads space={space} onlyMeetingId={meetingId} onPendingChange={setLocalPending} />
                    <Panel>
                        <p className="text-sm font-semibold text-zinc-700 dark:text-zinc-300">This meeting is still open for recording.</p>
                        {m.mine ? (
                            <>
                                <div className="mt-4 flex flex-wrap gap-2">
                                    <button type="button" onClick={() => onContinueRecording(m.id, m.title)} className="flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-black text-white hover:bg-red-700"><Mic className="h-4 w-4" /> Continue recording</button>
                                    <button type="button" disabled={!!busy || localPending > 0} onClick={() => finish(false)}
                                        title={localPending > 0 ? 'Waiting for the audio on this phone to upload' : undefined}
                                        className="flex items-center gap-2 rounded-xl border border-zinc-300 px-4 py-2.5 text-sm font-bold text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                                        {busy === 'finish' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Finish and make notes
                                    </button>
                                </div>
                                {localPending > 0 && <p className="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-400">{localPending} piece{localPending === 1 ? '' : 's'} of audio {localPending === 1 ? 'is' : 'are'} still uploading from this phone. Finish becomes available when they are up.</p>}
                                {missing && (
                                    <div className="mt-3 space-y-2 rounded-xl bg-amber-50 px-3 py-2.5 dark:bg-amber-950/40">
                                        <p className="flex items-start gap-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
                                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                                            About {clock(missing.missingSeconds)} of the recording ({missing.missing} piece{missing.missing === 1 ? '' : 's'}) never reached the server, and it is not on this phone. If it was recorded on another phone, open the Meeting Assistant there first. Otherwise the notes can be made from the rest.
                                        </p>
                                        <div className="flex flex-wrap gap-2">
                                            <button type="button" disabled={!!busy} onClick={() => finish(true)} className="rounded-xl bg-zinc-900 px-3 py-1.5 text-xs font-black text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-900">Finish anyway</button>
                                            <button type="button" disabled={!!busy} onClick={() => finish(false)} className="rounded-xl border border-zinc-300 px-3 py-1.5 text-xs font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200">Check again</button>
                                        </div>
                                    </div>
                                )}
                            </>
                        ) : <p className="mt-1 text-xs text-zinc-500">Only the person who started it can continue or finish it.</p>}
                    </Panel>
                </>
            )}

            {m.agenda && (
                <Panel title="Agenda">
                    <p className="whitespace-pre-line text-sm leading-6 text-zinc-700 dark:text-zinc-300">{m.agenda}</p>
                </Panel>
            )}

            {/* Processing */}
            {PROCESSING.includes(m.status) && (
                <Panel>
                    <Steps status={m.status} withVoice={m.status === 'identifying' || m.voice?.state === 'done' || m.voice?.state === 'pending'} />
                    <p className="mt-4 text-xs font-semibold text-zinc-500">This usually takes a few minutes for an hour-long meeting. You can close this page — the work carries on by itself, and the notes will be here when you come back.</p>
                </Panel>
            )}

            {/* Failed */}
            {m.status === 'failed' && (
                <Panel>
                    <p className="flex items-start gap-2 text-sm font-semibold text-red-700 dark:text-red-300"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {m.error || 'Something went wrong.'}</p>
                    {m.canRetry && (
                        <button type="button" disabled={!!busy} onClick={() => void act('retry', { action: 'retry' }, () => { void pollAgain(); })}
                            className="mt-4 flex items-center gap-2 rounded-xl bg-zinc-900 px-4 py-2.5 text-sm font-black text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-900">
                            {busy === 'retry' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />} Try again
                        </button>
                    )}
                </Panel>
            )}

            {/* Ready */}
            {m.status === 'ready' && m.summary && (
                <>
                    {/* Owner 2026-11-19: colour-coded notes (option B: white cards with a colour band; numbered decisions and questions) */}
                    <NotesCard tone="summary" title="Summary">
                        <p className="whitespace-pre-line text-[15px] leading-relaxed text-zinc-800 dark:text-zinc-200">{m.summary.summary}</p>
                    </NotesCard>
                    <div className="grid items-start gap-5 md:grid-cols-2">
                        {m.summary.decisions.length > 0 && <NotesCard tone="decisions" title="Decisions" count={m.summary.decisions.length}><Numbered tone="decisions" items={m.summary.decisions} /></NotesCard>}
                        {m.summary.openQuestions.length > 0 && <NotesCard tone="questions" title="Open questions" count={m.summary.openQuestions.length}><Numbered tone="questions" items={m.summary.openQuestions} /></NotesCard>}
                    </div>
                    {m.summary.notes.length > 0 && (
                        <NotesCard tone="notes" title="Notes" count={m.summary.notes.length} countLabel={m.summary.notes.length === 1 ? 'topic' : 'topics'}>
                            <div className="space-y-4">
                                {m.summary.notes.map((n, i) => {
                                    const c = TOPIC_COLOURS[i % TOPIC_COLOURS.length];
                                    return (
                                        <div key={i}>
                                            <p className="flex items-center gap-2 text-[15px] font-black text-zinc-900 dark:text-zinc-100"><span className={`h-2.5 w-2.5 shrink-0 rounded-full ${c.dot}`} aria-hidden />{n.topic}</p>
                                            <ul className={`mt-1.5 list-disc space-y-1 pl-5 text-[15px] leading-relaxed text-zinc-700 dark:text-zinc-300 ${c.marker}`}>{n.points.map((x, j) => <li key={j}>{x}</li>)}</ul>
                                        </div>
                                    );
                                })}
                            </div>
                        </NotesCard>
                    )}

                    {/* Tasks */}
                    <section className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                            <div className="flex flex-wrap items-center gap-3">
                                <h3 className="text-sm font-black uppercase tracking-widest text-zinc-500">
                                    Tasks <span className="normal-case tracking-normal text-zinc-400">· {tasks.length} found{sentCount ? `, ${sentCount} sent` : ''}</span>
                                </h3>
                                <div className="flex rounded-xl border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-800/60" role="tablist" aria-label="Tasks">
                                    {([['todo', 'To send', toSend.length], ['sent', 'Sent', sentTasks.length]] as const).map(([value, label, count]) => (
                                        <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTaskTab(value)}
                                            className={`rounded-lg px-3 py-1.5 text-xs font-bold transition-colors ${tab === value
                                                ? 'bg-white text-zinc-900 shadow-sm dark:bg-zinc-900 dark:text-zinc-100'
                                                : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}`}>
                                            {label} <span className="text-zinc-400">({count})</span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {tab === 'todo' && (
                            <div className="flex gap-2">
                                <button type="button" disabled={!!busy} onClick={() => void act('add', { action: 'add_task', title: 'New task' }, r => setNewTaskId((r.id as string) || null))}
                                    className="flex items-center gap-1.5 rounded-xl border border-zinc-300 px-3 py-2 text-xs font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                                    <Plus className="h-3.5 w-3.5" /> Add task
                                </button>
                                <button type="button" disabled={!!busy || !readyToSend.length} onClick={() => void send(readyToSend.map(t => t.id))}
                                    className="hidden items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-black text-white hover:bg-indigo-700 disabled:opacity-40 sm:flex">
                                    {busy === 'send-all' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Send all ready ({readyToSend.length})
                                </button>
                            </div>
                            )}
                        </div>
                        {tab === 'sent' ? (
                            sentTasks.length === 0
                                ? <Panel><p className="text-sm text-zinc-500">Nothing has been sent from this meeting yet.</p></Panel>
                                : sentTasks.map(t => <SentCard key={t.id} task={t} />)
                        ) : (<>
                        {readyToSend.length > 0 && (
                            <div className="flex flex-wrap items-center gap-2 px-1" role="radiogroup" aria-label="Send as">
                                <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Send as</span>
                                {([['autopilot', 'Autopilot'], ['me', `${data.me.name} (${data.me.department})`]] as Array<[SendAs, string]>).map(([value, label]) => (
                                    <button key={value} type="button" role="radio" aria-checked={sendAs === value} onClick={() => setSendAs(value)}
                                        className={`rounded-full border px-3 py-1.5 text-xs font-bold transition-colors ${sendAs === value
                                            ? 'border-indigo-600 bg-indigo-600 text-white'
                                            : 'border-zinc-300 text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800'}`}>
                                        {label}
                                    </button>
                                ))}
                            </div>
                        )}
                        {tasks.length === 0 && <Panel><p className="text-sm text-zinc-500">{m.findTasks === false
                            ? <>Tasks were not pulled out for this meeting. Use &ldquo;Add task&rdquo; to add one by hand.</>
                            : <>No tasks were found in this meeting. Use &ldquo;Add task&rdquo; if something was missed.</>}</p></Panel>}
                        {tasks.length > 0 && toSend.length === 0 && (
                            <Panel><p className="text-sm text-zinc-500">Every task has been sent. See the &ldquo;Sent&rdquo; tab for the record.</p></Panel>
                        )}
                        {toSend.map(t => (
                            <TaskCard key={t.id} task={t} space={space} meetingId={meetingId} groups={peopleByDept} busy={busy} track={track} justAdded={t.id === newTaskId}
                                transcriptAvailable={m.transcript.length > 0} onOpenTranscript={openTranscriptAt}
                                onSend={() => void send([t.id])} onChanged={() => void load()} onError={setFlash} />
                        ))}
                        <p className="px-1 text-[11px] text-zinc-500">
                            {sendAs === 'autopilot'
                                ? <>Tasks go into each person&apos;s Task Manager list from &ldquo;Autopilot&rdquo;, with the usual WhatsApp alert.</>
                                : <>Tasks go into each person&apos;s list as given by you ({data.me.name}, {data.me.department}), with the usual WhatsApp alert. You will hear when they are done.</>}
                        </p>
                        </>)}
                    </section>
                </>
            )}

            {editPeople && (
                <AttendeesEditor space={space} meetingId={meetingId} people={peopleWithVoice.length ? peopleWithVoice : data.people}
                    allowContacts={m.kind === 'online'}
                    current={{ attendees: m.attendees, extraNames: m.extraNames, extraContacts: m.online?.externalContacts ?? [] }}
                    onClose={() => setEditPeople(false)}
                    onSaved={next => { setEditPeople(false); setRewriteOffer(next.canRewrite); void load(); }} />
            )}

            {/* Transcript */}
            {m.transcript.length > 0 && (
                <div className="rounded-3xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                    <button type="button" onClick={() => setShowTranscript(s => !s)} aria-expanded={showTranscript} className="flex w-full items-center justify-between gap-3 p-5 text-left">
                        <span className="flex items-center gap-2 text-sm font-black text-zinc-800 dark:text-zinc-200"><FileText className="h-4 w-4" /> Transcript</span>
                        <ChevronDown className={`h-4 w-4 text-zinc-500 transition-transform ${showTranscript ? 'rotate-180' : ''}`} />
                    </button>
                    {showTranscript && (
                        <VirtualTranscript key={meetingId} ref={transcriptRef} lines={m.transcript} voice={m.voice} highlightedSecond={highlightedTranscriptSecond} />
                    )}
                    {tab === 'todo' && readyToSend.length > 0 && (
                        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-200 bg-white/95 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-8px_24px_rgba(0,0,0,0.08)] backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/95 sm:hidden">
                            <button type="button" disabled={!!busy} onClick={() => void send(readyToSend.map(t => t.id))}
                                className="mx-auto flex w-full max-w-4xl items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-black text-white disabled:opacity-50">
                                {busy === 'send-all' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                                Send all ready <span className="rounded-full bg-white/20 px-2 py-0.5 text-xs">{readyToSend.length}</span>
                            </button>
                        </div>
                    )}
                </div>
            )}
        </div>
    );

    async function pollAgain() {
        let status = await load();
        while (alive.current && status && (PROCESSING.includes(status) || status === 'live')) {
            await new Promise(r => setTimeout(r, POLL_MS));
            status = await load();
        }
    }
}

const TRANSCRIPT_ESTIMATED_HEIGHT = 48;
const TRANSCRIPT_OVERSCAN = 8;

const VirtualTranscript = React.forwardRef<VirtualTranscriptHandle, {
    lines: MeetingDetail['transcript'];
    voice: MeetingDetail['voice'];
    highlightedSecond: number | null;
}>(function VirtualTranscript({ lines, voice, highlightedSecond }, ref) {
    const containerRef = useRef<HTMLDivElement>(null);
    const rowRefs = useRef(new Map<number, HTMLDivElement>());
    const heights = useRef<number[]>([]);
    const [measuredHeights, setMeasuredHeights] = useState<number[]>([]);
    const [scrollTop, setScrollTop] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(512);
    const pendingJumpIndex = useRef<number | null>(null);
    const [showAll, setShowAll] = useState(false);
    const range = useMemo(
        () => transcriptWindow(lines.length, scrollTop, viewportHeight, measuredHeights, TRANSCRIPT_ESTIMATED_HEIGHT, TRANSCRIPT_OVERSCAN),
        [lines.length, scrollTop, viewportHeight, measuredHeights],
    );
    const visibleRange = showAll ? { start: 0, end: lines.length, top: 0, bottom: 0 } : range;

    useImperativeHandle(ref, () => ({
        scrollToSecond(seconds) {
            const exact = lines.findIndex(line => Math.floor(line.start) === seconds);
            const later = exact < 0 ? lines.findIndex(line => Math.floor(line.start) >= seconds) : exact;
            const index = exact >= 0 ? exact : later >= 0 ? later : lines.length - 1;
            if (index < 0) return;
            const offset = transcriptOffset(index, measuredHeights, TRANSCRIPT_ESTIMATED_HEIGHT);
            pendingJumpIndex.current = index;
            setScrollTop(offset);
            if (containerRef.current) containerRef.current.scrollTop = offset;
            const target = containerRef.current?.querySelector<HTMLElement>(`[data-transcript-index="${index}"]`);
            if (target) {
                target.focus({ preventScroll: true });
                pendingJumpIndex.current = null;
            }
        },
    }), [lines, measuredHeights]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const updateHeight = () => setViewportHeight(container.clientHeight);
        updateHeight();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(updateHeight);
        observer.observe(container);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        if (showAll || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(entries => {
            let nextHeights: number[] | null = null;
            for (const entry of entries) {
                const index = Number((entry.target as HTMLElement).dataset.transcriptIndex);
                const height = (entry.target as HTMLElement).getBoundingClientRect().height;
                const current = nextHeights ?? heights.current;
                if (!Number.isInteger(index) || Math.abs((current[index] ?? 0) - height) < 1) continue;
                if (!nextHeights) nextHeights = heights.current.slice();
                nextHeights[index] = height;
            }
            if (nextHeights) {
                heights.current = nextHeights;
                setMeasuredHeights(nextHeights);
            }
        });
        for (const row of rowRefs.current.values()) observer.observe(row);
        return () => observer.disconnect();
    }, [range.start, range.end, lines, showAll]);

    useLayoutEffect(() => {
        const index = pendingJumpIndex.current;
        if (index === null || index < visibleRange.start || index >= visibleRange.end) return;
        const target = containerRef.current?.querySelector<HTMLElement>(`[data-transcript-index="${index}"]`);
        target?.focus({ preventScroll: true });
        if (target) pendingJumpIndex.current = null;
    }, [visibleRange.start, visibleRange.end, measuredHeights]);

    return (
        <div className="border-t border-zinc-100 dark:border-zinc-800">
            <div className="px-5 pt-4"><VoiceNote voice={voice} /></div>
            <div className="flex items-center justify-between gap-3 px-5 py-2 text-xs text-zinc-500">
                <span>{lines.length.toLocaleString()} transcript lines</span>
                <button type="button" aria-expanded={showAll} aria-controls="transcript-lines" onClick={() => {
                    if (showAll) setScrollTop(containerRef.current?.scrollTop ?? 0);
                    setShowAll(value => !value);
                }}
                    className="rounded-lg px-2 py-1 font-bold text-indigo-700 hover:bg-indigo-50 dark:text-indigo-300 dark:hover:bg-indigo-950/40">
                    {showAll ? 'Use virtual scrolling' : 'Show full transcript'}
                </button>
            </div>
            <div id="transcript-lines" ref={containerRef} role="region" aria-label={`Meeting transcript, ${lines.length} lines`} tabIndex={0}
                onScroll={event => { if (!showAll) setScrollTop(event.currentTarget.scrollTop); }}
                className="max-h-[32rem] overflow-y-auto px-5 pb-5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500">
                {!showAll && <div aria-hidden="true" style={{ height: range.top }} />}
                {lines.slice(visibleRange.start, visibleRange.end).map((line, offset) => {
                    const index = visibleRange.start + offset;
                    const second = Math.floor(line.start);
                    return (
                        <div key={`${index}-${line.start}`} ref={node => {
                            if (!showAll && node) rowRefs.current.set(index, node);
                            else rowRefs.current.delete(index);
                        }}
                            data-transcript-index={index} className="py-1.5">
                            <p id={`t-${second}`} data-transcript-second={second} tabIndex={-1}
                                className={`scroll-mt-24 rounded-md text-sm text-zinc-700 outline-none dark:text-zinc-300 ${highlightedSecond === second ? 'bg-indigo-100 ring-2 ring-indigo-300 dark:bg-indigo-950/60 dark:ring-indigo-700' : ''}`}>
                                <span className="mr-2 font-mono text-[11px] text-zinc-400">{clock(line.start)}</span>
                                {line.speaker && (line.speakerUserId
                                    ? <span className="mr-1 inline-flex items-center gap-1 font-bold text-indigo-700 dark:text-indigo-300" title={`Recognised by voice${line.voiceLabel ? ` (${line.voiceLabel})` : ''}`}><AudioLines className="h-3 w-3" aria-hidden />{line.speaker}:</span>
                                    : <span className="mr-1 font-bold text-zinc-500">{line.speaker}:</span>)}
                                {line.text}
                            </p>
                        </div>
                    );
                })}
                {!showAll && <div aria-hidden="true" style={{ height: range.bottom }} />}
            </div>
        </div>
    );
});

function BackButton({ onBack, label }: { onBack: () => void; label: string }) {
    return (
        <button type="button" onClick={onBack} className="flex items-center gap-1.5 text-sm font-bold text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">
            <ArrowLeft className="h-4 w-4" /> {label}
        </button>
    );
}

function Panel({ title, children }: { title?: string; children: React.ReactNode }) {
    return (
        <div className="rounded-3xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            {title && <h3 className="mb-2 text-xs font-black uppercase tracking-widest text-zinc-500">{title}</h3>}
            {children}
        </div>
    );
}

/**
 * Owner 2026-11-19 (option B): the notes as white cards with a colour band along the top; the heading, its icon and the
 * markers in the section's colour. Summary purple, decisions green, open questions amber, notes blue.
 */
type NotesTone = 'summary' | 'decisions' | 'questions' | 'notes';
const TONES: Record<NotesTone, { band: string; title: string; badge: string; icon: typeof Sparkles }> = {
    summary: { band: 'border-t-indigo-500 dark:border-t-indigo-400', title: 'text-indigo-700 dark:text-indigo-300', badge: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300', icon: Sparkles },
    decisions: { band: 'border-t-emerald-500 dark:border-t-emerald-400', title: 'text-emerald-700 dark:text-emerald-300', badge: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300', icon: CheckCircle2 },
    questions: { band: 'border-t-amber-500 dark:border-t-amber-400', title: 'text-amber-700 dark:text-amber-300', badge: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300', icon: CircleHelp },
    notes: { band: 'border-t-sky-500 dark:border-t-sky-400', title: 'text-sky-700 dark:text-sky-300', badge: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300', icon: NotebookText },
};
/** Each notes topic gets its own colour (dot and bullets), in turn */
const TOPIC_COLOURS = [
    { dot: 'bg-violet-500', marker: 'marker:text-violet-500' },
    { dot: 'bg-pink-500', marker: 'marker:text-pink-500' },
    { dot: 'bg-cyan-500', marker: 'marker:text-cyan-500' },
    { dot: 'bg-orange-500', marker: 'marker:text-orange-500' },
];

function NotesCard({ tone, title, count, countLabel, children }: { tone: NotesTone; title: string; count?: number; countLabel?: string; children: React.ReactNode }) {
    const t = TONES[tone];
    const Icon = t.icon;
    return (
        <section className={`rounded-3xl border border-t-[5px] border-zinc-200 bg-white p-5 shadow-sm sm:p-6 dark:border-zinc-800 dark:bg-zinc-900 ${t.band}`}>
            <div className="mb-3 flex items-center gap-2.5">
                <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${t.badge}`}><Icon className="h-4 w-4" /></span>
                <h3 className={`text-sm font-black tracking-wide ${t.title}`}>{title}</h3>
                {count !== undefined && <span className={`ml-auto rounded-full px-2.5 py-0.5 text-xs font-black ${t.badge}`}>{count}{countLabel ? ` ${countLabel}` : ''}</span>}
            </div>
            {children}
        </section>
    );
}

/** Owner 2026-11-19: decisions and open questions are numbered, each number in the section's colour. */
function Numbered({ tone, items }: { tone: NotesTone; items: string[] }) {
    const badge = TONES[tone].badge;
    return (
        <ol className="space-y-2.5">
            {items.map((x, i) => (
                <li key={i} className="flex gap-2.5 text-[15px] leading-relaxed text-zinc-800 dark:text-zinc-200">
                    <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-xs font-black tabular-nums ${badge}`}>{i + 1}</span>
                    <span className="min-w-0">{x}</span>
                </li>
            ))}
        </ol>
    );
}

function Steps({ status, withVoice }: { status: MeetingDetail['status']; withVoice: boolean }) {
    // The step being worked on now: the recording is received as soon as processing starts.
    // LiveVoice ID: "Recognising voices" is shown only for meetings that go through it.
    const labels = withVoice
        ? ['Recording received', 'Turning speech into text', 'Recognising voices', 'Writing notes and tasks']
        : ['Recording received', 'Turning speech into text', 'Writing notes and tasks'];
    const at = status === 'extracting' ? labels.length - 1 : status === 'identifying' ? 2 : 1;
    return (
        <ol className="space-y-2.5">
            {labels.map((label, i) => (
                <li key={label} className="flex items-center gap-2.5 text-sm font-semibold">
                    {i < at ? <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        : i === at ? <Loader2 className="h-4 w-4 animate-spin text-indigo-600" /> : <Circle className="h-4 w-4 text-zinc-300" />}
                    <span className={i <= at ? 'text-zinc-800 dark:text-zinc-200' : 'text-zinc-400'}>{label}</span>
                </li>
            ))}
        </ol>
    );
}

/** LiveVoice ID: one line above the transcript saying whether voices were named, and why not. */
function VoiceNote({ voice }: { voice: MeetingDetail['voice'] }) {
    if (!voice || voice.state === 'pending') return null;
    // Switched off or no labels from the speech service: nothing to report, the meeting is as it always was
    if (voice.state === 'skipped' && (voice.reason === 'switched_off' || voice.reason === 'no_speaker_labels' || voice.reason === 'not_set_up')) return null;
    const text = voice.state === 'done'
        ? `Recognised by voice: ${voice.matched} of ${voice.voices} speaker${voice.voices === 1 ? '' : 's'} named. The rest stay "Speaker N".`
        : `Voices were not recognised: ${SKIP_REASON_TEXT[voice.reason ?? ''] ?? 'the voice server could not be used'}.`;
    return (
        <p className={`mb-3 flex items-start gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold ${voice.state === 'done'
            ? 'bg-indigo-50 text-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-200' : 'bg-zinc-50 text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300'}`}>
            <AudioLines className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {text}
        </p>
    );
}

/** Owner 2026-11-02: one task in the "Sent" tab — the record of exactly what went out, to whom, when, and as whom. */
function SentCard({ task: t }: { task: MeetingTask }) {
    const when = t.sentAt ? new Date(t.sentAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;
    const row = (label: string, value: React.ReactNode) => (
        <div className="flex gap-2 text-xs">
            <dt className="w-20 shrink-0 font-black uppercase tracking-wide text-zinc-400">{label}</dt>
            <dd className="min-w-0 flex-1 font-semibold text-zinc-700 dark:text-zinc-300">{value}</dd>
        </div>
    );
    return (
        <div className="space-y-2.5 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-900 dark:bg-emerald-950/20">
            <div className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                <p className="min-w-0 flex-1 break-words text-sm font-bold text-zinc-800 dark:text-zinc-200">{t.title}</p>
            </div>
            <dl className="space-y-1.5 pl-7">
                {row('Note', t.note ? <span className="whitespace-pre-line">{t.note}</span> : <span className="text-zinc-400">No note</span>)}
                {row('Sent to', t.ownerNames.join(', ') || '—')}
                {t.askedByName && row('Asked by', t.askedByName)}
                {row('Due', t.dueDate ? `${niceDate(t.dueDate)}${t.dueTime ? ` ${t.dueTime}` : ''}` : <span className="text-zinc-400">No due date</span>)}
                {row('Sent on', when || '—')}
                {row('Sent as', t.sentAs || <span className="text-zinc-400">Not known</span>)}
            </dl>
            {t.error && <p className="pl-7 text-xs font-semibold text-amber-700 dark:text-amber-400">{t.error}</p>}
        </div>
    );
}

function TaskCard({ task: t, space, meetingId, groups, busy, track, justAdded, transcriptAvailable, onOpenTranscript, onSend, onChanged, onError }: {
    space: MeetingSpace;
    task: MeetingTask;
    justAdded?: boolean;
    meetingId: string;
    groups: Array<[string, MeetingPerson[]]>;
    busy: string | null;
    track: <T>(p: Promise<T>) => Promise<T>;
    transcriptAvailable: boolean;
    onOpenTranscript: (seconds: number | null) => void;
    onSend: () => void;
    onChanged: () => void;
    onError: (msg: string) => void;
}) {
    const [title, setTitle] = useState(t.title);
    const [note, setNote] = useState(t.note || '');
    const [saving, setSaving] = useState(false);
    const [expanded, setExpanded] = useState(Boolean(justAdded));
    const [swipeOffset, setSwipeOffset] = useState(0);
    const titleRef = useRef<HTMLInputElement>(null);
    const suppressClick = useRef(false);
    const gesture = useRef<{ x: number; y: number; allowSwipe: boolean; held: boolean; timer: number | null } | null>(null);
    const suppressFollowingClick = () => {
        suppressClick.current = true;
        window.setTimeout(() => { suppressClick.current = false; }, 900);
    };

    // A task just added by hand: bring it into view and select its title, ready to type over
    useEffect(() => {
        if (!justAdded) return;
        window.requestAnimationFrame(() => {
            titleRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
            titleRef.current?.focus();
            titleRef.current?.select();
        });
    }, [justAdded]);

    const save = (patch: Record<string, unknown>) => {
        setSaving(true);
        return track(call(meetingUrl(meetingId, space), { action: 'update_task', taskId: t.id, ...patch }).then(r => {
            setSaving(false);
            if (!r.ok) onError(r.error); else onChanged();
        }));
    };
    const remove = () => void track(call(meetingUrl(meetingId, space), { action: 'delete_task', taskId: t.id }).then(r => (r.ok ? onChanged() : onError(r.error))));
    const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.pointerType !== 'touch') return;
        const target = event.target as HTMLElement;
        const holdTarget = !!target.closest('[data-task-long-press]');
        const interactive = !!target.closest('input,textarea,select,a,button,[role="button"]');
        if (interactive && !holdTarget) return;
        const active = { x: event.clientX, y: event.clientY, allowSwipe: !interactive || holdTarget, held: false, timer: null as number | null };
        gesture.current = active;
        if (holdTarget) {
            active.timer = window.setTimeout(() => {
                if (gesture.current !== active) return;
                active.held = true;
                setExpanded(true);
                suppressFollowingClick();
                window.requestAnimationFrame(() => titleRef.current?.focus());
            }, 600);
        }
    };
    const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
        const active = gesture.current;
        if (!active) return;
        const deltaX = event.clientX - active.x;
        const deltaY = event.clientY - active.y;
        if (Math.abs(deltaX) > 10 || Math.abs(deltaY) > 10) {
            if (active.timer !== null) window.clearTimeout(active.timer);
            active.timer = null;
        }
        if (active.allowSwipe && Math.abs(deltaX) > Math.abs(deltaY)) setSwipeOffset(Math.max(-48, Math.min(48, deltaX * 0.35)));
    };
    const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
        const active = gesture.current;
        if (!active) return;
        if (active.timer !== null) window.clearTimeout(active.timer);
        gesture.current = null;
        setSwipeOffset(0);
        if (active.held) { event.preventDefault(); return; }
        if (!active.allowSwipe) return;
        const action = taskSwipeAction(event.clientX - active.x, event.clientY - active.y);
        if (!action) return;
        suppressFollowingClick();
        event.preventDefault();
        if (busy) return;
        if (action === 'send') {
            if (t.ownerUserIds.length) onSend();
            else onError('Choose an owner before sending this task.');
        } else if (action === 'delete' && window.confirm('Remove this draft task?')) {
            remove();
        }
    };
    const cancelPointer = () => {
        const timer = gesture.current?.timer;
        if (typeof timer === 'number') window.clearTimeout(timer);
        gesture.current = null;
        setSwipeOffset(0);
    };

    if (t.status === 'sent' || t.status === 'sending') {
        return (
            <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/50 px-4 py-3 dark:border-emerald-900 dark:bg-emerald-950/20">
                {t.status === 'sent' ? <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" /> : <Loader2 className="h-5 w-5 shrink-0 animate-spin text-emerald-600" />}
                <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-zinc-800 dark:text-zinc-200">{t.title}</p>
                    <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                        {t.status === 'sent' ? `Sent to ${t.ownerNames.join(', ') || 'them'}` : 'Sending…'}{t.dueDate ? ` · due ${niceDate(t.dueDate)}${t.dueTime ? ` ${t.dueTime}` : ''}` : ''}
                    </p>
                    {t.error && <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">{t.error}</p>}
                </div>
            </div>
        );
    }

    const unmatched = t.ownerUserIds.length === 0 && t.ownerName;
    const nameOf = new Map(groups.flatMap(([, ps]) => ps.map(p => [p.id, p.name] as const)));
    const setOwners = (ids: string[]) => void save({ ownerUserIds: ids });
    return (
        <div onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={cancelPointer}
            style={swipeOffset ? { transform: `translateX(${swipeOffset}px)` } : undefined}
            className={`touch-pan-y space-y-3 rounded-2xl border bg-white p-4 shadow-sm transition-transform motion-reduce:transition-none dark:bg-zinc-900 ${justAdded ? 'border-indigo-400 ring-2 ring-indigo-500/20 dark:border-indigo-600' : 'border-zinc-200 dark:border-zinc-800'}`}>
            <button type="button" data-task-long-press aria-expanded={expanded} aria-controls={`task-details-${t.id}`}
                onClick={event => {
                    if (suppressClick.current) { suppressClick.current = false; event.preventDefault(); return; }
                    setExpanded(value => !value);
                }}
                className="flex w-full items-start justify-between gap-3 text-left sm:hidden">
                <span className="min-w-0">
                    <span className="block truncate text-sm font-black text-zinc-900 dark:text-zinc-100">{title || 'Untitled task'}</span>
                    <span className="mt-1 block text-xs font-semibold text-zinc-500">{t.ownerNames.join(', ') || 'Choose an owner'} · {t.dueDate ? niceDate(t.dueDate) : 'No due date'}</span>
                    <span className="mt-1 block text-[10px] font-medium text-zinc-400">Swipe left to send · right to remove · hold to edit</span>
                </span>
                <ChevronDown className={`mt-0.5 h-4 w-4 shrink-0 text-zinc-500 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`} />
            </button>
            <div id={`task-details-${t.id}`} className={expanded ? 'space-y-3 sm:block' : 'hidden sm:block sm:space-y-3'}>
            <div className="flex items-start gap-2">
                <input ref={titleRef} value={title} onChange={e => setTitle(e.target.value)} maxLength={200} aria-label="Task"
                    onBlur={() => { if (title.trim() && title.trim() !== t.title) void save({ title }); }}
                    className={`${input} font-bold`} />
                {t.source === 'manual' && <span className="mt-2 shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-black uppercase text-zinc-500 dark:bg-zinc-800">added</span>}
            </div>

            <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
                {/* Owner 2026-10-29: one or several people — each gets their own copy of the task */}
                <div className="block">
                    <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">For{t.ownerUserIds.length > 1 ? ` (${t.ownerUserIds.length} people)` : ''}</span>
                    {t.ownerUserIds.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1.5">
                            {t.ownerUserIds.map((id, i) => (
                                <span key={id} className="flex items-center gap-1 rounded-full bg-indigo-50 py-1 pl-2.5 pr-1 text-xs font-bold text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300">
                                    {nameOf.get(id) || t.ownerNames[i] || 'Someone'}
                                    <button type="button" onClick={() => setOwners(t.ownerUserIds.filter(x => x !== id))} aria-label={`Remove ${nameOf.get(id) || 'person'}`}
                                        className="rounded-full p-0.5 hover:bg-indigo-100 dark:hover:bg-indigo-900">
                                        <X className="h-3 w-3" />
                                    </button>
                                </span>
                            ))}
                        </div>
                    )}
                    <select value="" aria-label="Add a person" onChange={e => { if (e.target.value) setOwners([...t.ownerUserIds, e.target.value]); }} className={`${input} mt-1`}>
                        <option value="">{t.ownerUserIds.length ? '+ Add another person' : '— choose someone —'}</option>
                        {groups.map(([dept, ps]) => (
                            <optgroup key={dept} label={dept}>
                                {ps.filter(p => !t.ownerUserIds.includes(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </optgroup>
                        ))}
                    </select>
                </div>
                <label className="block">
                    <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Due date</span>
                    <input type="date" value={t.dueDate || ''} onChange={e => void save({ dueDate: e.target.value || null })} className={`${input} mt-1`} />
                </label>
                <label className="block">
                    <span className="text-[10px] font-black uppercase tracking-widest text-zinc-500">Time</span>
                    <input type="time" value={t.dueTime || ''} disabled={!t.dueDate} onChange={e => void save({ dueTime: e.target.value || null })} className={`${input} mt-1 disabled:opacity-40`} />
                </label>
            </div>
            {t.askedByName && (
                <p className="flex items-center gap-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                    <AudioLines className="h-3.5 w-3.5" /> Asked by {t.askedByName}
                </p>
            )}
            {t.possibleDuplicate && (
                <p role="status" className="flex items-start gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> A selected owner already has an open task with this title. Check before sending.
                </p>
            )}
            {unmatched && <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">Heard &ldquo;{t.ownerName}&rdquo; — not matched to anyone in the Task Manager. Choose who it is for.</p>}

            <textarea value={note} onChange={e => setNote(e.target.value)} rows={2} maxLength={1000} placeholder="Note (optional)" aria-label="Note"
                onBlur={() => { if (note.trim() !== (t.note || '')) void save({ note }); }}
                className={`${input} resize-y`} />

            {t.quote && (
                <blockquote className="border-l-2 border-zinc-300 pl-3 text-xs italic text-zinc-500 dark:border-zinc-700">
                    <button type="button" disabled={!transcriptAvailable} onClick={() => onOpenTranscript(t.quoteAtSeconds)}
                        className={`mr-1.5 inline-flex items-center gap-1 not-italic font-mono disabled:cursor-not-allowed disabled:opacity-70 ${t.quoteFound === true ? 'text-emerald-700 dark:text-emerald-400' : t.quoteFound === false ? 'text-red-700 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'}`}>
                        {t.quoteFound === true ? <CheckCircle2 className="h-3.5 w-3.5" aria-label="Quote verified" /> : t.quoteFound === false ? <X className="h-3.5 w-3.5" aria-label="Quote not verified" /> : <CircleHelp className="h-3.5 w-3.5" aria-label="Quote not checked" />}
                        {t.quoteAtSeconds !== null ? clock(t.quoteAtSeconds) : 'Open transcript'}
                    </button>
                    &ldquo;{t.quote}&rdquo;
                    {t.quoteFound === false && <span className="ml-1.5 not-italic font-semibold text-red-600">(not verified word for word)</span>}
                </blockquote>
            )}

            {t.error && <p className="text-xs font-semibold text-red-600 dark:text-red-400">{t.error}</p>}

            <div className="flex items-center justify-end gap-2">
                {saving && <span className="mr-auto flex items-center gap-1 text-[11px] font-semibold text-zinc-400"><Loader2 className="h-3 w-3 animate-spin" /> Saving</span>}
                <button type="button" disabled={!!busy} onClick={remove}
                    className="flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold text-zinc-500 hover:bg-red-50 hover:text-red-700 dark:hover:bg-red-950/40">
                    <Trash2 className="h-3.5 w-3.5" /> Remove
                </button>
                <button type="button" disabled={!!busy || !t.ownerUserIds.length} onClick={onSend} title={t.ownerUserIds.length ? undefined : 'Choose who it is for first'}
                    className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-black text-white hover:bg-indigo-700 disabled:opacity-40">
                    {busy === `send:${t.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Send
                </button>
            </div>
            </div>
        </div>
    );
}
