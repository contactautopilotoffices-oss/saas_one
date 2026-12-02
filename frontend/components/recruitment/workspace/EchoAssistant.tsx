'use client';

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, MessageCircle, Mic, MicOff, Play, RotateCcw, Square, Volume2, VolumeX, X } from 'lucide-react';
import { ECHO_MAX_HISTORY, ECHO_MAX_TEXT, type EchoContext, type EchoNav, type EchoReply, type EchoRoute } from '@/backend/lib/candidates/assistant-types';
import { api } from '@/frontend/components/candidates/api';
import { UiProvider } from '@/frontend/components/candidates/ui';
import { DrawerHead } from '@/frontend/components/candidates/drawer-kit';
import { useCandidateProfile } from '@/frontend/components/candidates/useCandidateProfile';
import { currentAppZoom } from '@/frontend/hooks/useAppZoom';
import { echoDockKey, echoDockLayout, nearestEchoDock, readEchoDock, type EchoDock } from './echoDock';
import { GLASS, TONE, type Tone } from './hub-ui';
import { prepareEchoWakeWord, useEchoWakeWord } from './useEchoWakeWord';

type Mode = 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking';
interface Msg { id: number; role: 'user' | 'echo'; text: string; spoken?: boolean; reply?: EchoReply }
interface Prefs { echoMuted: boolean; micMuted: boolean; handsFree: boolean; greeted: string; dock?: EchoDock }

const NO_PREFS: Prefs = { echoMuted: false, micMuted: false, handsFree: false, greeted: '' };
const BRIEF: EchoRoute = { tool: 'brief', view: null, kind: null, name: null, useSelected: false, query: null };
const MAX_RECORDING_MS = 30_000;
const WAKE_WINDOW_MS = 8_000;
const WAKE_WORD = /^(?:hey|hi|okay|ok)[, ]+echo\b[\s,.!?:—-]*/i;
const ORB = 'conic-gradient(from 210deg, #6f45e0, #3a80f6, #f87214, #6f45e0)';
const CHIP_TONES: Tone[] = ['v', 'o', 'p'];
const ICON_BTN = 'inline-flex shrink-0 items-center justify-center rounded-xl border transition-[background-color,transform] duration-200 disabled:cursor-not-allowed';
const SOUND_ON = 'border-border bg-surface text-text-primary hover:-translate-y-px hover:bg-surface-elevated';
const SOUND_OFF = 'border-[#f3b4b4] bg-[#fef2f2] text-[#b91c1c] dark:border-[rgba(239,68,68,.45)] dark:bg-[rgba(239,68,68,.2)] dark:text-[#fca5a5]';

const briefDay = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
function readPrefs(key: string, fallback = NO_PREFS): Prefs {
    try { return { ...fallback, ...(JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Prefs>) }; } catch { return fallback; }
}

export function echoLoginId(token?: string) {
    try {
        const payload = token?.split('.')[1];
        const sessionId: unknown = payload && JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).session_id;
        return typeof sessionId === 'string' ? sessionId : '';
    } catch { return ''; }
}

function Orb({ size, active }: { size: number; active: boolean }) {
    return <span aria-hidden className={`shrink-0 rounded-full ${active ? 'motion-safe:animate-pulse' : ''}`} style={{ width: size, height: size, background: ORB }} />;
}

function Mute({ muted, onClick, label, size, on: On, off: Off }: { muted: boolean; onClick: () => void; label: string; size: number; on: typeof Mic; off: typeof Mic }) {
    const Icon = muted ? Off : On;
    return (
        <button type="button" onClick={onClick} aria-pressed={muted} aria-label={label} title={muted ? label.replace(/^Mute /, 'Unmute ') : label} className={`${ICON_BTN} ${muted ? SOUND_OFF : SOUND_ON}`} style={{ width: size, height: size }}>
            <Icon className="h-5 w-5" aria-hidden />
        </button>
    );
}

interface Props {
    orgId: string;
    userId: string;
    loginId: string;
    /** The briefing strip shows on Home only. ECHO stays mounted elsewhere, so an open drawer survives "open offers". */
    showStrip: boolean;
    /** Where the drawer is placed: an element in the workspace's row, beside the page. */
    drawerSlot: HTMLElement | null;
    headerSlot?: HTMLElement | null;
    floatingVoice?: boolean;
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

function Echo({ orgId, userId, loginId, showStrip, drawerSlot, headerSlot, floatingVoice, onNavigate, notice, clearNotice }: Props & { notice: string; clearNotice: () => void }) {
    const prefsKey = `echo:${orgId}:${userId}`;
    const [prefs, setPrefs] = useState<Prefs>(() => readPrefs(prefsKey));
    const prefsRef = useRef(prefs);
    const [dragDock, setDragDock] = useState<EchoDock | null>(null);
    const dockHelp = useId();
    const voiceDrag = useRef<{ id: number; x: number; y: number; dx: number; dy: number; moved: boolean } | null>(null);
    const suppressVoiceClick = useRef(false);
    const savePrefs = useCallback((patch: Partial<Prefs>) => {
        const next = { ...readPrefs(prefsKey, prefsRef.current), ...patch };
        prefsRef.current = next;
        setPrefs(next);
        try { localStorage.setItem(prefsKey, JSON.stringify(next)); } catch { /* storage may be unavailable */ }
    }, [prefsKey]);
    const isEchoMuted = useCallback(() => readPrefs(prefsKey, prefsRef.current).echoMuted, [prefsKey]);

    const [mode, setMode] = useState<Mode>('idle');
    const [open, setOpen] = useState(false);
    const [messages, setMessages] = useState<Msg[]>([]);
    const [briefing, setBriefing] = useState<EchoReply | null>(null);
    const [briefError, setBriefError] = useState('');
    const [briefAttempt, setBriefAttempt] = useState(0);
    const [played, setPlayed] = useState(false);
    const [hint, setHint] = useState('');
    const [text, setText] = useState('');
    const [awaitingCommand, setAwaitingCommand] = useState(false);
    const [enablingWake, setEnablingWake] = useState(false);
    const [manualMic, setManualMic] = useState(false);
    const [voiceTurn, setVoiceTurn] = useState<{ text?: string; reply?: EchoReply } | null>(null);

    const messagesRef = useRef<Msg[]>([]);
    const contextRef = useRef<EchoContext>({});
    const nextId = useRef(1);
    const turnCtrl = useRef<AbortController | null>(null);
    const speakCtrl = useRef<AbortController | null>(null);
    const audioRef = useRef<{ audio: HTMLAudioElement; onStarted?: () => void; blocked?: boolean } | null>(null);
    const greetingInterrupted = useRef(false);
    const recRef = useRef<MediaRecorder | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const micRequest = useRef<AbortController | null>(null);
    const recTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const wakeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const wakeUntil = useRef(0);
    const wakeSetup = useRef<AbortController | null>(null);
    const askRef = useRef<HTMLButtonElement>(null);
    const voiceButtonRef = useRef<HTMLButtonElement>(null);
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
        const audio = audioRef.current?.audio;
        if (audio) { audio.pause(); URL.revokeObjectURL(audio.src); audioRef.current = null; }
        setMode(m => (m === 'speaking' ? 'idle' : m));
    }, []);

    const play = useCallback(async (current: NonNullable<typeof audioRef.current>) => {
        if (isEchoMuted()) { stopSpeaking(); return; }
        try {
            await current.audio.play();
            if (audioRef.current !== current) return;
            current.blocked = false;
            current.onStarted?.();
            current.onStarted = undefined;
            setHint('');
            setMode('speaking');
        } catch (error) {
            if (audioRef.current !== current) return;
            if (error instanceof DOMException && error.name === 'NotAllowedError' && current.onStarted) {
                current.blocked = true;
                setHint('Your browser paused the greeting. Interact with the page or play the briefing to hear it.');
            } else {
                stopSpeaking();
                setHint('ECHO could not play the audio. The reply is on screen.');
            }
        }
    }, [isEchoMuted, stopSpeaking]);

    const speak = useCallback(async (reply: EchoReply, onStarted?: () => void) => {
        if (isEchoMuted()) { stopSpeaking(); return; }
        if (audioRef.current?.blocked && onStarted) { await play(audioRef.current); return; }
        stopSpeaking();
        if (document.hidden || !reply.spoken || !reply.spokenSig || reply.unavailable) return;
        const ctrl = new AbortController();
        speakCtrl.current = ctrl;
        try {
            const res = await fetch('/api/candidates/assistant/speak', {
                method: 'POST', cache: 'no-store', signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(30_000)]), headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ orgId, text: reply.spoken, sig: reply.spokenSig }),
            });
            if (!res.ok) {
                if (!ctrl.signal.aborted) setHint(res.status === 503 ? 'Voice is not set up on this server. Replies stay on screen.' : 'ECHO could not speak just now. The reply is on screen.');
                return;
            }
            const url = URL.createObjectURL(await res.blob());
            if (ctrl.signal.aborted || document.hidden || isEchoMuted()) { URL.revokeObjectURL(url); return; }
            const audio = new Audio(url);
            const current = { audio, onStarted };
            audioRef.current = current;
            audio.onended = () => {
                if (audioRef.current === current) stopSpeaking();
            };
            audio.onerror = () => {
                if (audioRef.current !== current) return;
                stopSpeaking();
                setHint('ECHO could not play the audio. The reply is on screen.');
            };
            await play(current);
        } catch {
            if (!ctrl.signal.aborted) setHint('ECHO could not speak just now. The reply is on screen.');
        } finally {
            if (speakCtrl.current === ctrl) speakCtrl.current = null;
        }
    }, [orgId, isEchoMuted, play, stopSpeaking]);

    useEffect(() => {
        const retryPlayback = (event: Event) => {
            const current = audioRef.current;
            if (!current?.blocked || !event.isTrusted || document.hidden ||
                (event.target instanceof Element && event.target.closest('[data-echo-controls]'))) return;
            current.blocked = false;
            void play(current);
        };
        document.addEventListener('click', retryPlayback);
        document.addEventListener('keydown', retryPlayback);
        return () => {
            document.removeEventListener('click', retryPlayback);
            document.removeEventListener('keydown', retryPlayback);
        };
    }, [play]);

    // The profile hook's `show` is a new function on every render; held in a ref so `send` (and the greeting) stay stable.
    const openRef = useRef<(nav: EchoNav) => void>(() => {});
    useEffect(() => {
        openRef.current = nav => { if (nav.applicationId) void showProfile(nav.applicationId); else onNavigate(nav); };
    });
    const navigate = useCallback((nav: EchoNav) => openRef.current(nav), []);

    const send = useCallback(async (input: { text?: string; label?: string; spoken?: boolean; widget?: boolean; resume?: EchoRoute; context?: EchoContext }) => {
        greetingInterrupted.current = true;
        if (input.widget) setVoiceTurn({});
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
        turnCtrl.current = null;
        setMode('idle');
        if (!res.ok) {
            push({ role: 'echo', text: res.error });
            if (input.widget) setVoiceTurn({ text: res.error });
            return null;
        }
        const reply = res.data;
        push({ role: 'echo', text: reply.display, reply });
        if (input.widget) setVoiceTurn({ text: reply.display, reply });
        contextRef.current = reply.selection ?? context;
        if (reply.navigate) navigate(reply.navigate);
        return reply;
    }, [orgId, push, stopSpeaking, navigate]);

    const ask = useCallback(async (input: Parameters<typeof send>[0]) => {
        const reply = await send(input);
        if (reply) void speak(reply);
    }, [send, speak]);

    const stopAwaiting = useCallback(() => {
        clearTimeout(wakeTimer.current);
        wakeUntil.current = 0;
        setAwaitingCommand(false);
    }, []);

    const cancelListening = useCallback(() => {
        micRequest.current?.abort();
        micRequest.current = null;
        clearTimeout(recTimer.current);
        const rec = recRef.current;
        recRef.current = null;
        if (rec) { rec.onstop = null; if (rec.state !== 'inactive') rec.stop(); }
        streamRef.current?.getTracks().forEach(track => track.stop());
        streamRef.current = null;
        setManualMic(false);
        setMode(m => (m === 'listening' ? 'idle' : m));
    }, []);

    const stopVoice = () => {
        greetingInterrupted.current = true;
        stopAwaiting();
        stopSpeaking();
    };
    const listenForRequest = () => {
        stopVoice();
        turnCtrl.current?.abort();
        setMode('idle');
        setHint('');
        if (floatingVoice) setVoiceTurn({});
        wakeUntil.current = Date.now() + WAKE_WINDOW_MS;
        setAwaitingCommand(true);
        wakeTimer.current = setTimeout(stopAwaiting, WAKE_WINDOW_MS);
    };
    const muteMic = (muted: boolean) => {
        if (muted) {
            wakeSetup.current?.abort();
            setEnablingWake(false);
            wake.stop();
            stopAwaiting();
            cancelListening();
            if (mode === 'transcribing') {
                turnCtrl.current?.abort();
                setMode('idle');
            }
        }
        savePrefs({ micMuted: muted });
    };
    const sleep = () => {
        wakeSetup.current?.abort();
        setEnablingWake(false);
        wake.stop();
        stopVoice();
        savePrefs({ handsFree: false });
    };

    const command = (phrase: string) => {
        const words = phrase.toLowerCase().replace(/[.,!?]+/g, '').trim().replace(/\s+/g, ' ');
        if (/^(?:please )?(?:stop|cancel)(?: please)?$/.test(words)) return 'stop';
        if (/^(?:please )?(?:quiet|be quiet|stay quiet|keep quiet|mute|mute yourself|mute echo|silence|stop (?:talking|speaking))(?: please)?$/.test(words)) return 'quiet';
        if (/^(?:speak again|you can speak|unmute|unmute echo|sound on)$/.test(words)) return 'sound';
        if (/^(?:mute my microphone|turn off (?:my |the )?mic(?:rophone)?)$/.test(words)) return 'mic';
        if (/^(?:go to sleep|stop listening|turn off hands[ -]?free)$/.test(words)) return 'sleep';
        return null;
    };
    const act = (action: ReturnType<typeof command>) => {
        switch (action) {
            case 'stop':
                stopVoice();
                turnCtrl.current?.abort();
                cancelListening();
                setMode('idle');
                return true;
            case 'quiet':
                stopVoice();
                savePrefs({ echoMuted: true });
                return true;
            case 'sound':
                stopAwaiting();
                savePrefs({ echoMuted: false });
                return true;
            case 'mic':
                muteMic(true);
                return true;
            case 'sleep':
                sleep();
                return true;
            default:
                return false;
        }
    };
    const wake = useEchoWakeWord(prefs.handsFree && !prefs.micMuted && !manualMic, (transcript) => {
        if (document.hidden || prefsRef.current.micMuted || !prefsRef.current.handsFree || micRequest.current || recRef.current) return;
        const phrase = transcript.trim();
        const called = WAKE_WORD.test(phrase);
        const words = phrase.replace(WAKE_WORD, '').trim();
        const action = command(words);
        const playing = audioRef.current && !audioRef.current.audio.paused;
        if (!called && Date.now() >= wakeUntil.current) {
            if (playing && (action === 'stop' || action === 'quiet')) act(action);
            return;
        }
        if (act(action)) return;
        if (!floatingVoice) setOpen(true);
        if (words) {
            stopAwaiting();
            setHint('');
            void ask({ text: words.slice(0, ECHO_MAX_TEXT), spoken: true, widget: floatingVoice });
        } else {
            listenForRequest();
        }
    }, (message) => {
        stopAwaiting();
        savePrefs({ handsFree: false });
        setHint(message);
    });

    const toggleWake = async () => {
        if (prefsRef.current.handsFree) { sleep(); return; }
        if (prefsRef.current.micMuted || wakeSetup.current) return;
        const setup = new AbortController();
        wakeSetup.current = setup;
        setEnablingWake(true);
        setHint('');
        const error = await prepareEchoWakeWord();
        if (wakeSetup.current === setup) wakeSetup.current = null;
        if (setup.signal.aborted) return;
        setEnablingWake(false);
        if (error) setHint(error);
        else savePrefs({ handsFree: true });
    };

    const talk = async (widget = false) => {
        if (prefsRef.current.micMuted || micRequest.current) return;
        if (recRef.current) { if (recRef.current.state !== 'inactive') recRef.current.stop(); return; }
        greetingInterrupted.current = true;
        stopAwaiting();
        turnCtrl.current?.abort();
        stopSpeaking();
        setHint('');
        if (widget) setVoiceTurn({});
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { setHint('This browser cannot record. You can type instead.'); return; }
        wake.stop();
        const pending = new AbortController();
        micRequest.current = pending;
        setManualMic(true);
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } });
            if (pending.signal.aborted || document.hidden) {
                stream.getTracks().forEach(track => track.stop());
                if (!pending.signal.aborted) cancelListening();
                return;
            }
            micRequest.current = null;
            streamRef.current = stream;
            const rec = new MediaRecorder(stream);
            recRef.current = rec;
            const chunks: Blob[] = [];
            rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
            rec.onerror = () => { cancelListening(); setHint('Recording stopped. Try again or type to ECHO.'); };
            rec.onstop = async () => {
                cancelListening();
                setMode('transcribing');
                const form = new FormData();
                form.set('orgId', orgId);
                form.set('audio', new Blob(chunks, { type: rec.mimeType || 'audio/webm' }), 'turn');
                const ctrl = new AbortController();
                turnCtrl.current = ctrl;
                const res = await api<{ text: string }>('/api/candidates/assistant/speech', { form, signal: ctrl.signal, timeoutMs: 30_000 });
                if (ctrl.signal.aborted) return;
                turnCtrl.current = null;
                setMode('idle');
                if (!res.ok) { setHint(res.error); return; }
                const words = res.data.text.trim().replace(WAKE_WORD, '');
                if (words && !act(command(words))) void ask({ text: words, spoken: true, widget });
            };
            rec.start();
            setMode('listening');
            recTimer.current = setTimeout(() => { if (recRef.current === rec && rec.state !== 'inactive') rec.stop(); }, MAX_RECORDING_MS);
        } catch {
            if (pending.signal.aborted) return;
            cancelListening();
            setHint('The microphone is blocked. You can type instead.');
        }
    };

    const markGreetingPlayed = useCallback(() => {
        setPlayed(true);
        savePrefs({ greeted: `${loginId}:${briefDay()}` });
    }, [loginId, savePrefs]);

    useEffect(() => {
        const ctrl = new AbortController();
        void api<EchoReply>('/api/candidates/assistant', { json: { orgId, resume: BRIEF }, signal: ctrl.signal, timeoutMs: 30_000 }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok || res.data.unavailable) {
                setBriefError(res.ok ? 'The briefing is temporarily unavailable.' : res.error);
                return;
            }
            setBriefing(res.data);
            setBriefError('');
            push({ role: 'echo', text: res.data.display, reply: res.data });
            if (!document.hidden && !greetingInterrupted.current &&
                (readPrefs(prefsKey).greeted || prefsRef.current.greeted) !== `${loginId}:${briefDay()}`) {
                void speak(res.data, markGreetingPlayed);
            }
        });
        return () => ctrl.abort();
    }, [orgId, loginId, prefsKey, briefAttempt, push, speak, markGreetingPlayed]);

    useEffect(() => {
        const syncPrefs = (event: StorageEvent) => {
            if (event.key !== prefsKey) return;
            const next = readPrefs(prefsKey);
            prefsRef.current = next;
            setPrefs(next);
            if (next.echoMuted || next.greeted === `${loginId}:${briefDay()}` && audioRef.current?.blocked) stopSpeaking();
            if (next.micMuted || !next.handsFree) stopAwaiting();
            if (next.micMuted) {
                wakeSetup.current?.abort();
                setEnablingWake(false);
                cancelListening();
            }
        };
        const onHide = () => {
            if (!document.hidden) return;
            stopAwaiting();
            cancelListening();
            stopSpeaking();
        };
        document.addEventListener('visibilitychange', onHide);
        window.addEventListener('storage', syncPrefs);
        return () => {
            document.removeEventListener('visibilitychange', onHide);
            window.removeEventListener('storage', syncPrefs);
            wakeSetup.current?.abort();
            turnCtrl.current?.abort();
            stopAwaiting();
            cancelListening();
            stopSpeaking();
        };
    }, [prefsKey, loginId, stopAwaiting, cancelListening, stopSpeaking]);

    useEffect(() => { if (open) { inputRef.current?.focus(); endRef.current?.scrollIntoView({ block: 'end' }); } }, [open]);
    useEffect(() => { endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [messages.length]);

    const toggleEcho = () => { const muted = !isEchoMuted(); savePrefs({ echoMuted: muted }); if (muted) stopVoice(); };
    const toggleMic = () => muteMic(!prefsRef.current.micMuted);
    const close = () => { stopAwaiting(); cancelListening(); setOpen(false); askRef.current?.focus(); };
    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        const typed = text.trim();
        if (!typed) return;
        setText('');
        setHint('');
        stopAwaiting();
        cancelListening();
        if (!act(command(typed))) void ask({ text: typed });
    };

    const status: [string, string] =
        awaitingCommand ? ['Listening for your request', TONE.p]
        : mode === 'listening' ? ['Listening', TONE.p]
        : mode === 'transcribing' ? ['Transcribing', TONE.p]
        : mode === 'thinking' ? ['Thinking', TONE.v]
        : mode === 'speaking' ? ['Speaking', TONE.v]
        : prefs.echoMuted && prefs.micMuted ? ['Text only', TONE.c]
        : prefs.echoMuted ? ['ECHO muted', TONE.c]
        : prefs.micMuted ? ['Your mic is off', TONE.c]
        : wake.ready ? ['Say “Hey Echo”', TONE.p]
        : prefs.handsFree ? ['Starting hands-free…', TONE.p]
        : ['Ready', 'bg-muted text-text-secondary'];
    const busy = mode === 'thinking' || mode === 'transcribing';
    const listening = mode === 'listening';
    const statusChip = <span role="status" className={`inline-flex min-h-6 items-center rounded-full px-2.5 text-xs font-semibold ${status[1]}`}>{status[0]}</span>;
    const stopButton = mode === 'speaking' && (
        <button type="button" onClick={stopVoice} className="inline-flex h-10 items-center gap-2 rounded-xl bg-text-primary px-4 text-sm font-semibold text-background">
            <Square className="h-3.5 w-3.5 fill-current" aria-hidden />Stop
        </button>
    );
    const note = hint || notice;
    const handsFree = (
        <button type="button" onClick={() => void toggleWake()} aria-pressed={prefs.handsFree} aria-label="Hands-free voice"
            disabled={prefs.micMuted || enablingWake} title="Listen for “Hey Echo” on this device while this workspace is visible"
            className={`${ICON_BTN} min-h-10 gap-2 px-3 text-sm font-semibold ${prefs.handsFree ? TONE.p : SOUND_ON} disabled:opacity-60`}>
            <Mic className="h-4 w-4" aria-hidden />
            {enablingWake ? 'Setting up voice…' : prefs.handsFree ? 'Hands-free on' : 'Enable hands-free'}
        </button>
    );
    const askButton = (
        <button ref={askRef} type="button" onClick={() => setOpen(true)} data-echo-controls aria-expanded={open} className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#6f45e0] px-4 text-sm font-semibold text-white shadow-[0_1px_2px_rgba(16,24,40,.1)] transition-[transform,box-shadow] duration-200 hover:-translate-y-px hover:shadow-[0_8px_18px_-6px_rgba(111,69,224,.6)]">
            <MessageCircle className="h-4 w-4" aria-hidden />Ask ECHO
        </button>
    );

    const body = (reply: EchoReply, widget = false) => (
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
                        <button key={i} type="button" onClick={() => { stopAwaiting(); cancelListening(); void ask({ label: choice.label, resume: choice.resume, context: choice.context, widget }); }}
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

    const widgetListening = awaitingCommand || listening;
    const widgetLabel = listening ? 'Send ECHO voice request' : awaitingCommand ? 'Cancel ECHO listening'
        : busy || mode === 'speaking' ? 'Stop ECHO voice' : 'Talk to ECHO';
    const dock = dragDock ?? readEchoDock(prefs.dock);
    const layout = echoDockLayout(dock);
    const voiceDisabled = (prefs.micMuted && mode !== 'speaking' && !busy) || (manualMic && !listening);
    const dockAt = (x: number, y: number, drag: NonNullable<typeof voiceDrag.current>) =>
        nearestEchoDock(x + drag.dx, y + drag.dy, window.innerWidth, window.innerHeight, currentAppZoom());
    const widget = floatingVoice && !open && (
        <div data-echo-controls aria-label="ECHO voice assistant" role="group" className="fixed z-30 flex items-center gap-1" style={layout.launcher}>
            {voiceTurn && (widgetListening || manualMic || busy || mode === 'speaking' || voiceTurn.text || hint) && (
                <div className="absolute overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-xl" style={layout.popup}>
                    <div className="flex items-center justify-between gap-2 px-3 py-2">
                        <span role="status" className="text-sm font-semibold">{manualMic && !listening ? 'Opening microphone…' : status[0]}</span>
                        <button type="button" aria-label="Dismiss ECHO voice response" onClick={() => { act('stop'); setVoiceTurn(null); voiceButtonRef.current?.focus(); }}
                            className="inline-flex size-9 items-center justify-center rounded-full text-text-secondary hover:bg-muted">
                            <X className="size-4" aria-hidden />
                        </button>
                    </div>
                    {(voiceTurn.text || note || listening) && (
                        <div className="flex max-h-[max(2rem,calc(50dvh/var(--app-zoom,1)-4.5rem))] flex-col gap-2 overflow-y-auto px-3 pb-3 text-sm">
                            {listening && <p className="m-0 text-text-secondary">Tap ECHO when you finish speaking.</p>}
                            {voiceTurn.text && <p aria-live="polite" className="m-0">{voiceTurn.text}</p>}
                            {voiceTurn.reply && body(voiceTurn.reply, true)}
                            {note && <p role="status" className="m-0 text-text-secondary">{note}</p>}
                        </div>
                    )}
                </div>
            )}
            <span id={dockHelp} className="sr-only">Drag ECHO to a screen edge. Use arrow keys to move to an edge, or Shift and an arrow key to move along it.</span>
            <button ref={voiceButtonRef} type="button" aria-label={widgetLabel} aria-describedby={dockHelp}
                title={wake.ready ? 'Say “Hey Echo” or tap to talk. Drag to move.' : 'Tap to talk to ECHO. Drag to move.'}
                aria-disabled={voiceDisabled}
                onPointerDown={e => {
                    if (e.button !== 0 || !e.isPrimary) return;
                    const box = (e.currentTarget.parentElement ?? e.currentTarget).getBoundingClientRect();
                    voiceDrag.current = { id: e.pointerId, x: e.clientX, y: e.clientY,
                        dx: box.left + box.width / 2 - e.clientX, dy: box.top + box.height / 2 - e.clientY, moved: false };
                    suppressVoiceClick.current = false;
                    e.currentTarget.setPointerCapture(e.pointerId);
                }}
                onPointerMove={e => {
                    const drag = voiceDrag.current;
                    if (!drag || drag.id !== e.pointerId || !drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
                    drag.moved = true;
                    suppressVoiceClick.current = true;
                    setDragDock(dockAt(e.clientX, e.clientY, drag));
                }}
                onPointerUp={e => {
                    const drag = voiceDrag.current;
                    if (!drag || drag.id !== e.pointerId) return;
                    if (drag.moved) savePrefs({ dock: dockAt(e.clientX, e.clientY, drag) });
                    voiceDrag.current = null;
                    setDragDock(null);
                }}
                onLostPointerCapture={e => {
                    if (voiceDrag.current?.id !== e.pointerId) return;
                    voiceDrag.current = null;
                    setDragDock(null);
                }}
                onKeyDown={e => {
                    const next = echoDockKey(dock, e.key, e.shiftKey);
                    if (!next) return;
                    e.preventDefault();
                    savePrefs({ dock: next });
                }}
                onClick={e => {
                    if (voiceDisabled || e.detail > 0 && suppressVoiceClick.current) return;
                    if (listening) void talk(true);
                    else if (awaitingCommand) stopAwaiting();
                    else if (busy || mode === 'speaking') act('stop');
                    else if (wake.ready) listenForRequest();
                    else void talk(true);
                }}
                className="flex h-full min-w-0 flex-1 cursor-grab touch-none select-none items-center gap-2 rounded-full border border-border bg-surface py-1.5 pl-1.5 pr-4 text-sm font-bold text-text-primary shadow-lg transition-colors hover:bg-surface-elevated active:cursor-grabbing aria-disabled:opacity-60">
                <span className="relative flex items-center justify-center">
                    <Orb size={42} active={widgetListening || mode === 'speaking'} />
                    {busy || mode === 'speaking' ? <Square className="absolute size-4 fill-current text-white" aria-hidden />
                        : <Mic className="absolute size-5 text-white" aria-hidden />}
                </span>
                ECHO
            </button>
            <Mute muted={prefs.echoMuted} onClick={toggleEcho} label="Mute ECHO" size={44} on={Volume2} off={VolumeX} />
        </div>
    );

    const drawer = open && drawerSlot && createPortal(
        <aside data-echo-controls aria-label="ECHO conversation" onKeyDown={e => { if (e.key === 'Escape') close(); }}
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
                        <button type="button" onClick={() => void talk()} disabled={prefs.micMuted || busy || (manualMic && !listening)} aria-label={listening ? 'Send what I said' : 'Talk to ECHO'} aria-pressed={listening}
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
                <div className="flex flex-wrap items-center gap-2">
                    {handsFree}
                    <span className="text-xs text-text-secondary">{prefs.handsFree ? 'Say “stop” or “stay quiet” during a reply.' : 'Listens on this device while this workspace is visible.'}</span>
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
            {showStrip ? <section data-echo-controls aria-label="ECHO briefing" className={`${GLASS} flex flex-col gap-3 px-5 py-4`}>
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
                        {briefing && !prefs.echoMuted && mode === 'idle' && !manualMic && (
                            <button type="button" onClick={() => void speak(briefing, markGreetingPlayed)} className="inline-flex h-10 items-center gap-2 rounded-xl border border-border bg-surface px-4 text-sm font-semibold transition-[background-color,transform] duration-200 hover:-translate-y-px hover:bg-surface-elevated">
                                {played ? <RotateCcw className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}{played ? 'Replay' : 'Play briefing'}
                            </button>
                        )}
                        {briefError && <button type="button" onClick={() => { setBriefError(''); setBriefAttempt(n => n + 1); }} className={`${ICON_BTN} min-h-10 px-3 text-sm font-semibold ${SOUND_ON}`}>Retry briefing</button>}
                        {handsFree}
                        <Mute muted={prefs.echoMuted} onClick={toggleEcho} label="Mute ECHO" size={40} on={Volume2} off={VolumeX} />
                        <Mute muted={prefs.micMuted} onClick={toggleMic} label="Mute my microphone" size={40} on={Mic} off={MicOff} />
                        {askButton}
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
            </section> : headerSlot && createPortal(<>{!open && stopButton}{wake.ready && statusChip}{askButton}</>, headerSlot)}
            {widget && typeof document !== 'undefined' && createPortal(widget, document.body)}
            {drawer}
            {profile.drawer}
        </>
    );
}
