'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, MessageCircle, Mic, MicOff, Play, RotateCcw, Square, Volume2, VolumeX, X } from 'lucide-react';
import { ECHO_MAX_HISTORY, ECHO_MAX_TEXT, type EchoContext, type EchoNav, type EchoReply, type EchoRoute } from '@/backend/lib/candidates/assistant-types';
import { api } from '@/frontend/components/candidates/api';
import { UiProvider } from '@/frontend/components/candidates/ui';
import { DrawerHead } from '@/frontend/components/candidates/drawer-kit';
import { useCandidateProfile } from '@/frontend/components/candidates/useCandidateProfile';
import { GLASS, TONE, type Tone } from './hub-ui';

/*
 * ECHO in the Recruitment workspace (owner 2026-11-30): a briefing strip under the header and a conversation drawer.
 * Typing and speaking send the same text to /api/candidates/assistant. Two separate mutes: "Mute ECHO" stops it
 * speaking (replies stay on screen), "Mute me" keeps the microphone closed (typing still works). The microphone only
 * ever opens on a tap of the talk button, and is released when the drawer's owner unmounts.
 */

type Mode = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking';
interface Msg { id: number; role: 'user' | 'echo'; text: string; spoken?: boolean; reply?: EchoReply }
interface Prefs { echoMuted: boolean; micMuted: boolean; greeted: string }

const NO_PREFS: Prefs = { echoMuted: false, micMuted: false, greeted: '' };
const BRIEF: EchoRoute = { tool: 'brief', view: null, kind: null, name: null, useSelected: false, query: null };
const MAX_RECORDING_MS = 30_000;
const ORB = 'conic-gradient(from 210deg, #6f45e0, #3a80f6, #f87214, #6f45e0)';
const CHIP_TONES: Tone[] = ['v', 'o', 'p'];
const ICON_BTN = 'inline-flex shrink-0 items-center justify-center rounded-xl border transition-[background-color,transform] duration-200 disabled:cursor-not-allowed';
const SOUND_ON = 'border-border bg-surface text-text-primary hover:-translate-y-px hover:bg-surface-elevated';
const SOUND_OFF = 'border-[#f3b4b4] bg-[#fef2f2] text-[#b91c1c] dark:border-[rgba(239,68,68,.45)] dark:bg-[rgba(239,68,68,.2)] dark:text-[#fca5a5]';

const localDay = () => new Date().toLocaleDateString('en-CA');
function readPrefs(key: string): Prefs {
    try { return { ...NO_PREFS, ...(JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Prefs>) }; } catch { return NO_PREFS; }
}

function Orb({ size, active }: { size: number; active: boolean }) {
    return <span aria-hidden className={`shrink-0 rounded-full ${active ? 'motion-safe:animate-pulse' : ''}`} style={{ width: size, height: size, background: ORB }} />;
}

function Mute({ muted, onClick, label, size, on: On, off: Off }: { muted: boolean; onClick: () => void; label: string; size: number; on: typeof Mic; off: typeof Mic }) {
    const Icon = muted ? Off : On;
    return (
        <button type="button" onClick={onClick} aria-pressed={muted} aria-label={label} title={label} className={`${ICON_BTN} ${muted ? SOUND_OFF : SOUND_ON}`} style={{ width: size, height: size }}>
            <Icon className="h-5 w-5" aria-hidden />
        </button>
    );
}

interface Props {
    orgId: string;
    userId: string;
    /** The briefing strip shows on Home only. ECHO stays mounted elsewhere, so an open drawer survives "open offers". */
    showStrip: boolean;
    /** Where the drawer is placed: an element in the workspace's row, beside the page. */
    drawerSlot: HTMLElement | null;
    /** Opens a workspace screen (and a position, when the reply names one). Candidates open in their own panel here. */
    onNavigate: (nav: EchoNav) => void;
}

export default function EchoAssistant(props: Props) {
    const [notice, setNotice] = useState('');
    const ui = useMemo(() => ({
        notify: (message: string, type?: 'success' | 'error' | 'info') => { if (type !== 'success') setNotice(message); },
        reportError: (failure: { error: string }) => setNotice(failure.error),
    }), []);
    return <UiProvider value={ui}><Echo {...props} notice={notice} clearNotice={() => setNotice('')} /></UiProvider>;
}

function Echo({ orgId, userId, showStrip, drawerSlot, onNavigate, notice, clearNotice }: Props & { notice: string; clearNotice: () => void }) {
    const prefsKey = `echo:${orgId}:${userId}`;
    const [prefs, setPrefs] = useState<Prefs>(() => readPrefs(prefsKey));
    const prefsRef = useRef(prefs);
    const savePrefs = useCallback((patch: Partial<Prefs>) => {
        const next = { ...prefsRef.current, ...patch };
        prefsRef.current = next;
        setPrefs(next);
        try { localStorage.setItem(prefsKey, JSON.stringify(next)); } catch { /* a remembered mute is only a convenience */ }
    }, [prefsKey]);

    const [mode, setMode] = useState<Mode>('idle');
    const [open, setOpen] = useState(false);
    const [messages, setMessages] = useState<Msg[]>([]);
    const [briefing, setBriefing] = useState<EchoReply | null>(null);
    const [briefError, setBriefError] = useState('');
    const [played, setPlayed] = useState(false);
    const [hint, setHint] = useState('');
    const [text, setText] = useState('');

    const messagesRef = useRef<Msg[]>([]);
    const contextRef = useRef<EchoContext>({});
    const nextId = useRef(1);
    const turnCtrl = useRef<AbortController | null>(null);
    const speakCtrl = useRef<AbortController | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const recRef = useRef<MediaRecorder | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const recTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const askRef = useRef<HTMLButtonElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const endRef = useRef<HTMLDivElement>(null);

    const profile = useCandidateProfile(orgId);
    const showProfile = profile.show;

    const push = useCallback((msg: Omit<Msg, 'id'>) => {
        messagesRef.current = [...messagesRef.current, { ...msg, id: nextId.current++ }];
        setMessages(messagesRef.current);
    }, []);

    const stopSpeaking = useCallback(() => {
        speakCtrl.current?.abort();
        speakCtrl.current = null;
        const audio = audioRef.current;
        if (audio) { audio.pause(); URL.revokeObjectURL(audio.src); audioRef.current = null; }
        setMode(m => (m === 'speaking' ? 'idle' : m));
    }, []);

    /** Speaks a reply's short summary. `quiet`: an automatic attempt, so a refusal is not reported. */
    const speak = useCallback(async (reply: EchoReply, quiet = false) => {
        stopSpeaking();
        if (prefsRef.current.echoMuted || !reply.spoken || !reply.spokenSig) return;
        const ctrl = new AbortController();
        speakCtrl.current = ctrl;
        try {
            const res = await fetch('/api/candidates/assistant/speak', {
                method: 'POST', cache: 'no-store', signal: ctrl.signal, headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ orgId, text: reply.spoken, sig: reply.spokenSig }),
            });
            if (!res.ok) {
                if (!quiet) setHint(res.status === 503 ? 'Voice is not set up on this server. Replies stay on screen.' : 'ECHO could not speak just now. The reply is on screen.');
                return;
            }
            const url = URL.createObjectURL(await res.blob());
            if (ctrl.signal.aborted || prefsRef.current.echoMuted) { URL.revokeObjectURL(url); return; }
            const audio = new Audio(url);
            audioRef.current = audio;
            audio.onended = () => {
                if (audioRef.current !== audio) return;
                URL.revokeObjectURL(url);
                audioRef.current = null;
                setMode('idle');
            };
            await audio.play();
            setPlayed(true);
            setMode('speaking');
        } catch {
            // Autoplay was refused, or the request was stopped: the text is already on screen and Play still works.
            const audio = audioRef.current;
            if (audio) { URL.revokeObjectURL(audio.src); audioRef.current = null; }
        }
    }, [orgId, stopSpeaking]);

    // The profile hook's `show` is a new function on every render; held in a ref so `send` (and the greeting) stay stable.
    const openRef = useRef<(nav: EchoNav) => void>(() => {});
    useEffect(() => {
        openRef.current = nav => { if (nav.applicationId) void showProfile(nav.applicationId); else onNavigate(nav); };
    });
    const navigate = useCallback((nav: EchoNav) => openRef.current(nav), []);

    const send = useCallback(async (input: { text?: string; label?: string; spoken?: boolean; resume?: EchoRoute; context?: EchoContext; greeting?: boolean }) => {
        turnCtrl.current?.abort();
        stopSpeaking();
        const ctrl = new AbortController();
        turnCtrl.current = ctrl;
        const context = input.context ?? contextRef.current;
        const history = messagesRef.current.slice(-ECHO_MAX_HISTORY).map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text.slice(0, ECHO_MAX_TEXT) }));
        const shown = input.label ?? input.text;
        if (shown) push({ role: 'user', text: shown, spoken: input.spoken });
        setMode('thinking');
        const res = await api<EchoReply>('/api/candidates/assistant', { json: { orgId, text: input.text ?? '', history, context, resume: input.resume }, signal: ctrl.signal, timeoutMs: 125_000 });
        if (ctrl.signal.aborted) return null;
        setMode('idle');
        if (!res.ok) {
            if (input.greeting) setBriefError(res.error); else push({ role: 'echo', text: res.error });
            return null;
        }
        const reply = res.data;
        if (input.greeting) { setBriefing(reply); setBriefError(''); }
        push({ role: 'echo', text: reply.display, reply });
        contextRef.current = reply.selection ?? context;
        if (reply.navigate) navigate(reply.navigate);
        return reply;
    }, [orgId, push, stopSpeaking, navigate]);

    const ask = useCallback(async (input: Parameters<typeof send>[0]) => {
        const reply = await send(input);
        if (reply) void speak(reply);
    }, [send, speak]);

    /** Drops a recording in progress without sending it, and lets go of the microphone. */
    const cancelListening = useCallback(() => {
        clearTimeout(recTimer.current);
        const rec = recRef.current;
        recRef.current = null;
        if (rec) { rec.onstop = null; if (rec.state !== 'inactive') rec.stop(); }
        streamRef.current?.getTracks().forEach(track => track.stop());
        streamRef.current = null;
        setMode(m => (m === 'listening' ? 'idle' : m));
    }, []);

    const talk = useCallback(async () => {
        if (prefsRef.current.micMuted) return;
        if (recRef.current) { recRef.current.stop(); return; } // the second tap sends what was said
        turnCtrl.current?.abort();
        stopSpeaking();
        setHint('');
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setHint('This browser cannot record. You can type instead.'); return; }
        let stream: MediaStream;
        try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch {
            setHint('The microphone is blocked. You can type instead.');
            return;
        }
        if (prefsRef.current.micMuted) { stream.getTracks().forEach(track => track.stop()); return; }
        streamRef.current = stream;
        const rec = new MediaRecorder(stream);
        recRef.current = rec;
        const chunks: Blob[] = [];
        rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
        rec.onstop = async () => {
            clearTimeout(recTimer.current);
            recRef.current = null;
            stream.getTracks().forEach(track => track.stop());
            streamRef.current = null;
            setMode('transcribing');
            const form = new FormData();
            form.set('orgId', orgId);
            form.set('audio', new Blob(chunks, { type: rec.mimeType || 'audio/webm' }), 'turn');
            const ctrl = new AbortController();
            turnCtrl.current = ctrl;
            const res = await api<{ text: string }>('/api/candidates/assistant/speech', { form, signal: ctrl.signal, timeoutMs: 30_000 });
            if (ctrl.signal.aborted) return;
            if (!res.ok) { setMode('idle'); setHint(res.error); return; }
            void ask({ text: res.data.text, spoken: true });
        };
        rec.start();
        setMode('listening');
        recTimer.current = setTimeout(() => { if (recRef.current === rec) rec.stop(); }, MAX_RECORDING_MS);
    }, [orgId, ask, stopSpeaking]);

    // The briefing, as text, each time the workspace opens. It is spoken once per person, organisation and day.
    useEffect(() => {
        void (async () => {
            const reply = await send({ resume: BRIEF, greeting: true });
            if (!reply || prefsRef.current.greeted === localDay()) return;
            savePrefs({ greeted: localDay() });
            void speak(reply, true);
        })();
        return () => {
            turnCtrl.current?.abort();
            cancelListening();
            stopSpeaking();
        };
    }, [send, speak, savePrefs, cancelListening, stopSpeaking]);

    useEffect(() => { if (open) { inputRef.current?.focus(); endRef.current?.scrollIntoView({ block: 'end' }); } }, [open]);
    useEffect(() => { endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [messages.length]);

    const toggleEcho = () => { const muted = !prefs.echoMuted; savePrefs({ echoMuted: muted }); if (muted) stopSpeaking(); };
    const toggleMic = () => { const muted = !prefs.micMuted; savePrefs({ micMuted: muted }); if (muted) cancelListening(); };
    const close = () => { setOpen(false); askRef.current?.focus(); };
    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        const typed = text.trim();
        if (!typed) return;
        setText('');
        setHint('');
        void ask({ text: typed });
    };

    const status: [string, string] =
        mode === 'listening' ? ['Listening', TONE.p]
        : mode === 'transcribing' ? ['Transcribing', TONE.p]
        : mode === 'thinking' ? ['Thinking', TONE.v]
        : mode === 'speaking' ? ['Speaking', TONE.v]
        : prefs.echoMuted && prefs.micMuted ? ['Text only', TONE.c]
        : prefs.echoMuted ? ['ECHO muted', TONE.c]
        : prefs.micMuted ? ['Your mic is off', TONE.c]
        : ['Ready', 'bg-muted text-text-secondary'];
    const busy = mode === 'thinking' || mode === 'transcribing';
    const listening = mode === 'listening';
    const statusChip = <span role="status" className={`inline-flex min-h-6 items-center rounded-full px-2.5 text-xs font-semibold ${status[1]}`}>{status[0]}</span>;
    const stopButton = mode === 'speaking' && (
        <button type="button" onClick={stopSpeaking} className="inline-flex h-10 items-center gap-2 rounded-xl bg-text-primary px-4 text-sm font-semibold text-background">
            <Square className="h-3.5 w-3.5 fill-current" aria-hidden />Stop
        </button>
    );
    const note = hint || notice;

    const body = (reply: EchoReply) => (
        <>
            {reply.sources.map((source, i) => (
                <button key={i} type="button" disabled={!source.open} onClick={() => source.open && navigate(source.open)}
                    className="flex w-full flex-col gap-0.5 rounded-xl border border-border-subtle bg-surface px-3 py-2.5 text-left transition-colors enabled:hover:bg-surface-elevated disabled:cursor-default">
                    <span className="text-xs font-semibold text-primary-dark dark:text-primary">{source.title}{source.detail ? ` · ${source.detail}` : ''}</span>
                    {source.quote && <span className="text-[13px] leading-snug text-text-primary">“{source.quote}”</span>}
                </button>
            ))}
            {reply.sections?.map(section => (
                <div key={section.heading} className="flex flex-col gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-text-secondary">{section.heading}</span>
                    {section.items.map((item, i) => (
                        <div key={i} className={`rounded-xl px-3 py-2.5 text-[13px] font-medium leading-snug ${section.heading === 'Suggested questions' ? TONE.v : 'bg-surface-elevated text-text-primary'}`}>{item}</div>
                    ))}
                </div>
            ))}
            {reply.choices && (
                <div className="flex flex-col gap-1.5">
                    {reply.choices.map((choice, i) => (
                        <button key={i} type="button" onClick={() => void ask({ label: choice.label, resume: choice.resume, context: choice.context })}
                            className="flex min-h-11 w-full flex-col justify-center rounded-xl border border-border bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-elevated">
                            <span className="text-sm font-semibold">{choice.label}</span>
                            {choice.detail && <span className="text-xs text-text-secondary">{choice.detail}</span>}
                        </button>
                    ))}
                </div>
            )}
            {reply.links && (
                <div className="flex flex-wrap gap-1.5">
                    {reply.links.map((link, i) => (
                        <button key={i} type="button" onClick={() => navigate(link.nav)} className={`inline-flex min-h-8 items-center rounded-full px-3 text-xs font-semibold ${TONE[CHIP_TONES[i % CHIP_TONES.length]]}`}>{link.label}</button>
                    ))}
                </div>
            )}
        </>
    );

    const drawer = open && drawerSlot && createPortal(
        <aside aria-label="ECHO conversation" onKeyDown={e => { if (e.key === 'Escape') close(); }}
            className="fixed inset-x-0 bottom-0 z-40 flex max-h-[88dvh] flex-col rounded-t-3xl border border-border-subtle bg-surface shadow-[var(--w-shadow-drag)] lg:sticky lg:inset-auto lg:top-4 lg:z-10 lg:my-4 lg:mr-4 lg:h-[calc(100dvh/var(--app-zoom,1)-2rem)] lg:max-h-none lg:w-[400px] lg:shrink-0 lg:rounded-[20px]">
            {/* Phase 4 (owner 2026-11-30): the same header block as the candidate profile and the hiring request drawer. */}
            <div className="border-b border-border-subtle">
                <DrawerHead size="sm" reserveClose={false} visual={<Orb size={34} active={mode === 'speaking'} />} title="ECHO" titleAs="h2"
                    actions={<>
                        {statusChip}
                        <button type="button" onClick={close} aria-label="Close ECHO" className="inline-flex h-10 w-10 items-center justify-center rounded-xl text-text-secondary transition-colors hover:bg-muted hover:text-text-primary">
                            <X className="h-5 w-5" aria-hidden />
                        </button>
                    </>}
                />
            </div>

            <div role="log" aria-live="polite" aria-label="Conversation with ECHO" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
                {messages.map(msg => msg.role === 'user' ? (
                    <div key={msg.id} className="flex max-w-[86%] flex-col items-end gap-1 self-end">
                        <span className="text-[11px] font-semibold text-text-secondary">{msg.spoken ? 'You · spoken' : 'You'}</span>
                        <div className="rounded-[16px_16px_6px_16px] bg-primary px-3.5 py-2.5 text-sm leading-normal text-white">{msg.text}</div>
                    </div>
                ) : (
                    <div key={msg.id} className="flex max-w-[94%] flex-col gap-2 self-start">
                        <span className="text-[11px] font-semibold tracking-[0.06em] text-accent-dark dark:text-accent">ECHO</span>
                        <div className="rounded-[16px_16px_16px_6px] bg-surface-elevated px-3.5 py-2.5 text-sm leading-normal text-text-primary">{msg.text}</div>
                        {msg.reply && body(msg.reply)}
                    </div>
                ))}
                {busy && <span className="self-start text-xs font-semibold text-text-secondary">{mode === 'transcribing' ? 'Writing down what you said…' : 'Looking that up…'}</span>}
                <div ref={endRef} />
            </div>

            <div className="flex flex-col gap-3 border-t border-border-subtle px-4 pb-4 pt-3.5">
                {(note || stopButton) && (
                    <div className="flex items-center justify-between gap-3">
                        <p role="status" className="m-0 text-xs font-semibold text-text-secondary">{note}</p>
                        {stopButton}
                    </div>
                )}
                <div role="group" aria-label="Voice controls" className="flex items-start justify-between gap-2">
                    <div className="flex flex-1 flex-col items-center gap-1.5">
                        <Mute muted={prefs.echoMuted} onClick={toggleEcho} label="Mute ECHO" size={52} on={Volume2} off={VolumeX} />
                        <span className={`text-xs font-semibold ${prefs.echoMuted ? 'text-[#b91c1c] dark:text-[#fca5a5]' : 'text-text-secondary'}`}>{prefs.echoMuted ? 'ECHO muted' : 'ECHO sound on'}</span>
                    </div>
                    <div className="flex flex-1 flex-col items-center gap-1.5">
                        <button type="button" onClick={() => void talk()} disabled={prefs.micMuted || busy} aria-label={listening ? 'Send what I said' : 'Talk to ECHO'} aria-pressed={listening}
                            className={`${ICON_BTN} h-[72px] w-[72px] rounded-full border-transparent text-white disabled:bg-border disabled:text-text-secondary ${listening ? 'bg-[#1d5fd6] motion-safe:animate-pulse' : 'bg-[#6f45e0] shadow-[0_12px_28px_rgba(111,69,224,.35)] hover:-translate-y-0.5 disabled:shadow-none'}`}>
                            <Mic className="h-[30px] w-[30px]" aria-hidden />
                        </button>
                        <span className="text-xs font-semibold">{prefs.micMuted ? 'Unmute to talk' : listening ? 'Tap to send' : 'Tap to talk'}</span>
                    </div>
                    <div className="flex flex-1 flex-col items-center gap-1.5">
                        <Mute muted={prefs.micMuted} onClick={toggleMic} label="Mute my microphone" size={52} on={Mic} off={MicOff} />
                        <span className={`text-xs font-semibold ${prefs.micMuted ? 'text-[#b91c1c] dark:text-[#fca5a5]' : 'text-text-secondary'}`}>{prefs.micMuted ? 'Mic off' : 'Mic on'}</span>
                    </div>
                </div>
                <form onSubmit={submit} className="flex items-center gap-2">
                    <label htmlFor="echo-text" className="sr-only">Type to ECHO</label>
                    <input id="echo-text" ref={inputRef} type="text" value={text} onChange={e => { setText(e.target.value); if (notice) clearNotice(); }} maxLength={ECHO_MAX_TEXT} autoComplete="off" placeholder="Type to ECHO"
                        className="h-11 min-w-0 flex-1 rounded-xl border border-border bg-surface-elevated px-4 text-base text-text-primary outline-none transition-[border-color,box-shadow,background-color] placeholder:text-text-tertiary focus:border-[#6f45e0] focus:bg-surface focus:ring-[3px] focus:ring-[#6f45e0]/15 sm:text-sm" />
                    <button type="submit" disabled={!text.trim() || busy} aria-label="Send" className={`${ICON_BTN} h-11 w-11 border-transparent bg-[#6f45e0] text-white hover:-translate-y-px disabled:bg-border disabled:text-text-secondary disabled:hover:translate-y-0`}>
                        <ArrowUp className="h-5 w-5" aria-hidden />
                    </button>
                </form>
            </div>
        </aside>,
        drawerSlot,
    );

    return (
        <>
            <section aria-label="ECHO briefing" className={`${GLASS} ${showStrip ? 'flex' : 'hidden'} flex-col gap-3 px-5 py-4`}>
                <div className="flex flex-wrap items-center gap-3.5">
                    <Orb size={48} active={mode === 'speaking'} />
                    <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-display text-[15px] font-bold tracking-[0.06em]">ECHO</span>
                            {statusChip}
                        </div>
                        <p className="m-0 font-display text-[17px] font-semibold leading-snug tracking-[-0.01em]">
                            {briefing ? briefing.display : briefError || 'Getting your briefing…'}
                        </p>
                    </div>
                    <div role="group" aria-label="ECHO sound controls" className="flex flex-wrap items-center gap-2">
                        {stopButton}
                        {briefing && !prefs.echoMuted && mode !== 'speaking' && (
                            <button type="button" onClick={() => void speak(briefing)} className="inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-surface px-4 text-sm font-semibold transition-[background-color,transform] duration-200 hover:-translate-y-px hover:bg-surface-elevated">
                                {played ? <RotateCcw className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}{played ? 'Replay' : 'Play briefing'}
                            </button>
                        )}
                        <Mute muted={prefs.echoMuted} onClick={toggleEcho} label="Mute ECHO" size={40} on={Volume2} off={VolumeX} />
                        <Mute muted={prefs.micMuted} onClick={toggleMic} label="Mute my microphone" size={40} on={Mic} off={MicOff} />
                        <button ref={askRef} type="button" onClick={() => setOpen(true)} aria-expanded={open} className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#6f45e0] px-4 text-sm font-semibold text-white shadow-[0_1px_2px_rgba(16,24,40,.1)] transition-[transform,box-shadow] duration-200 hover:-translate-y-px hover:shadow-[0_8px_18px_-6px_rgba(111,69,224,.6)]">
                            <MessageCircle className="h-4 w-4" aria-hidden />Ask ECHO
                        </button>
                    </div>
                </div>
                {briefing?.links && (
                    <div className="flex flex-wrap gap-2">
                        {briefing.links.map((link, i) => (
                            <button key={i} type="button" onClick={() => navigate(link.nav)} className={`inline-flex min-h-9 items-center rounded-full px-3.5 text-[13px] font-semibold transition-transform hover:-translate-y-px ${TONE[CHIP_TONES[i % CHIP_TONES.length]]}`}>{link.label}</button>
                        ))}
                    </div>
                )}
                {!open && note && <p role="status" className="m-0 text-sm font-semibold text-text-secondary">{note}</p>}
            </section>
            {drawer}
            {profile.drawer}
        </>
    );
}
