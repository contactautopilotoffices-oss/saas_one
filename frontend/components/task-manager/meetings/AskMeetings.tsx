'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, Copy, FileText, Loader2, MessageSquarePlus, Search, ShieldCheck, Sparkles, X } from 'lucide-react';
import { call, clock, meetingsAskUrl, niceDate, type MeetingSpace } from './api';

interface Source {
    sourceId: string;
    meetingId: string;
    title: string;
    meetingDate: string;
    startSeconds: number;
    speaker: string | null;
    quote: string;
    /** Owner 2026-12-15: a meeting's notes or task list can be a source too (absent = a transcript line) */
    kind?: 'transcript' | 'notes' | 'tasks';
}

/** Where a source is: the transcript time, or the meeting's notes or task list */
const sourcePlace = (s: Source) => (s.kind === 'notes' ? 'Meeting notes' : s.kind === 'tasks' ? 'Task list' : clock(s.startSeconds));

interface Message {
    role: 'user' | 'assistant';
    text: string;
    sources?: Source[];
}

const SUGGESTIONS = [
    'What decisions were made about the launch?',
    'What action items are still open?',
    'What did we discuss about recruitment?',
    'Who owns the next steps?',
];

export default function AskMeetings({ space, initialMeeting, initialPrompt = '', onBack, onOpenMeeting }: {
    space: MeetingSpace;
    initialMeeting: { id: string; title: string } | null;
    initialPrompt?: string;
    onBack: () => void;
    onOpenMeeting: (id: string, seconds: number) => void;
}) {
    const [context, setContext] = useState(initialMeeting);
    const [scope, setScope] = useState<'all' | 'mine'>('all');
    const [messages, setMessages] = useState<Message[]>([]);
    const [question, setQuestion] = useState(initialPrompt);
    const [selectedSource, setSelectedSource] = useState<Source | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const endRef = useRef<HTMLDivElement>(null);

    useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [messages, sending]);

    const send = useCallback(async (value: string) => {
        const text = value.trim();
        if (!text || sending) return;
        const history = messages.filter(message => message.role === 'user').map(message => message.text).slice(-4);
        setMessages(current => [...current, { role: 'user', text }]);
        setQuestion('');
        setSelectedSource(null);
        setError(null);
        setSending(true);
        const result = await call<{ answer: string; sources: Source[] }>(meetingsAskUrl(space), {
            question: text,
            scope,
            history,
            ...(context ? { meetingId: context.id } : {}),
        }, { timeoutMs: 65_000 });
        setSending(false);
        if (!result.ok) {
            setQuestion(text);
            setError(result.error);
            return;
        }
        setMessages(current => [...current, { role: 'assistant', text: result.answer, sources: result.sources }]);
    }, [context, messages, scope, sending, space]);

    const copyAnswer = async (text: string) => {
        if (!navigator.clipboard?.writeText) { setError('Copy is not available in this browser.'); return; }
        try {
            await navigator.clipboard.writeText(text);
            setError(null);
        } catch {
            setError('Could not copy the answer. Please try again.');
        }
    };

    return (
        <div className="mx-auto max-w-5xl space-y-4">
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                    <button type="button" onClick={onBack} aria-label="Back to meetings"
                        className="rounded-xl border border-zinc-300 p-2 text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800">
                        <ArrowLeft className="h-4 w-4" />
                    </button>
                    <div className="min-w-0">
                        <p className="text-xs font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400">Meeting intelligence</p>
                        <h2 className="truncate text-lg font-black text-zinc-900 dark:text-zinc-100">Ask your meetings</h2>
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    {!context && (
                        <label className="sr-only" htmlFor="meeting-ask-scope">Search scope</label>
                    )}
                    {!context && (
                        <select id="meeting-ask-scope" value={scope} onChange={event => setScope(event.target.value === 'mine' ? 'mine' : 'all')} disabled={sending}
                            className="max-w-48 rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-xs font-bold text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200">
                            <option value="all">All accessible meetings</option>
                            <option value="mine">My meetings</option>
                        </select>
                    )}
                    <button type="button" onClick={() => { setMessages([]); setSelectedSource(null); setError(null); setQuestion(''); }}
                        className="flex items-center gap-1.5 rounded-xl border border-zinc-300 px-3 py-2.5 text-xs font-bold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
                        <MessageSquarePlus className="h-4 w-4" /> <span className="hidden sm:inline">New chat</span>
                    </button>
                </div>
            </header>

            {context && (
                <div className="flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-900 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200">
                    <FileText className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 truncate">Searching within <strong>{context.title}</strong></span>
                    <button type="button" onClick={() => setContext(null)} className="ml-auto flex shrink-0 items-center gap-1 font-bold hover:underline">
                        Search all meetings <X className="h-3.5 w-3.5" />
                    </button>
                </div>
            )}

            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
                <section className="flex min-h-[min(70vh,680px)] flex-col overflow-hidden rounded-3xl border border-zinc-200 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
                    <div className="flex items-center gap-3 border-b border-zinc-100 p-4 dark:border-zinc-800">
                        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300">
                            <Sparkles className="h-5 w-5" />
                        </div>
                        <div>
                            <p className="text-sm font-black text-zinc-900 dark:text-zinc-100">Answers grounded in your transcripts</p>
                            <p className="text-xs text-zinc-500">Open a source to see the exact quote and timestamp.</p>
                        </div>
                    </div>

                    <div className="max-h-[58vh] min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-5" aria-live="polite">
                        {!messages.length ? (
                            <div className="mx-auto max-w-xl py-6 text-center">
                                <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-300">
                                    <Search className="h-6 w-6" />
                                </div>
                                <h3 className="mt-4 text-xl font-black text-zinc-900 dark:text-zinc-100">What would you like to know?</h3>
                                <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-zinc-500">Ask in plain language. Answers include links to the transcript passages they came from.</p>
                                <div className="mt-5 grid gap-2 text-left sm:grid-cols-2">
                                    {SUGGESTIONS.map(prompt => (
                                        <button key={prompt} type="button" onClick={() => void send(prompt)} disabled={sending}
                                            className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-3 text-left text-xs font-semibold text-zinc-700 hover:border-indigo-300 hover:bg-indigo-50 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-indigo-800 dark:hover:bg-indigo-950/40">
                                            {prompt}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ) : messages.map((message, index) => (
                            <div key={`${message.role}-${index}`} className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                                <div className={`max-w-[94%] rounded-2xl px-4 py-3 text-sm leading-6 sm:max-w-[88%] ${
                                    message.role === 'user'
                                        ? 'rounded-tr-sm bg-indigo-50 text-zinc-800 dark:bg-indigo-950/50 dark:text-zinc-200'
                                        : 'rounded-tl-sm bg-zinc-50 text-zinc-800 dark:bg-zinc-950 dark:text-zinc-200'
                                }`}>
                                    {message.role === 'assistant' && <p className="mb-1 text-[10px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400">Meeting answer</p>}
                                    <p className="whitespace-pre-wrap">{message.text}</p>
                                    {message.sources?.length ? (
                                        <div className="mt-3 space-y-2">
                                            <p className="text-xs font-black text-zinc-600 dark:text-zinc-300">Sources from your meetings ({message.sources.length})</p>
                                            {message.sources.map(source => (
                                                <button key={source.sourceId} type="button" onClick={() => setSelectedSource(source)}
                                                    className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors ${
                                                        selectedSource?.sourceId === source.sourceId
                                                            ? 'border-indigo-400 bg-indigo-50 dark:border-indigo-700 dark:bg-indigo-950/40'
                                                            : 'border-zinc-200 bg-white hover:border-indigo-300 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-indigo-800'
                                                    }`}>
                                                    <FileText className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                                                    <span className="min-w-0 flex-1">
                                                        <span className="block truncate text-xs font-black">{source.title}</span>
                                                        <span className="mt-0.5 block text-[11px] text-zinc-500">{niceDate(source.meetingDate)} · {sourcePlace(source)}</span>
                                                        <span className="mt-1 block line-clamp-2 text-xs text-zinc-600 dark:text-zinc-400">&ldquo;{source.quote}&rdquo;</span>
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    ) : null}
                                    {message.role === 'assistant' && (
                                        <button type="button" onClick={() => void copyAnswer(message.text)}
                                            className="mt-2 inline-flex items-center gap-1 rounded-lg px-1 py-1 text-[11px] font-bold text-zinc-500 hover:text-indigo-700 dark:hover:text-indigo-300">
                                            <Copy className="h-3.5 w-3.5" /> Copy answer
                                        </button>
                                    )}
                                </div>
                            </div>
                        ))}
                        {sending && <p className="flex items-center gap-2 text-xs font-semibold text-zinc-500"><Loader2 className="h-4 w-4 animate-spin" /> Searching your meetings…</p>}
                        {selectedSource && (
                            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/70 p-4 dark:border-indigo-900 dark:bg-indigo-950/30">
                                <div className="flex items-start gap-3">
                                    <FileText className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-300" />
                                    <div className="min-w-0 flex-1">
                                        <p className="text-sm font-black text-zinc-900 dark:text-zinc-100">{selectedSource.title}</p>
                                        <p className="mt-0.5 text-xs text-zinc-500">{niceDate(selectedSource.meetingDate)} · {sourcePlace(selectedSource)}{selectedSource.speaker ? ` · ${selectedSource.speaker}` : ''}</p>
                                        <blockquote className="mt-3 whitespace-pre-line border-l-2 border-indigo-300 pl-3 text-sm leading-6 text-zinc-700 dark:border-indigo-700 dark:text-zinc-300">&ldquo;{selectedSource.quote}&rdquo;</blockquote>
                                        <button type="button" onClick={() => onOpenMeeting(selectedSource.meetingId, selectedSource.startSeconds)}
                                            className="mt-3 rounded-xl bg-indigo-600 px-3 py-2 text-xs font-black text-white hover:bg-indigo-700">
                                            {selectedSource.kind === 'notes' || selectedSource.kind === 'tasks' ? 'Open this meeting' : 'Open transcript at this time'}
                                        </button>
                                    </div>
                                    <button type="button" onClick={() => setSelectedSource(null)} aria-label="Close source details" className="rounded-lg p-1 text-zinc-500 hover:bg-white dark:hover:bg-zinc-900"><X className="h-4 w-4" /></button>
                                </div>
                            </div>
                        )}
                        <div ref={endRef} />
                    </div>

                    <form onSubmit={event => { event.preventDefault(); void send(question); }}
                        className="border-t border-zinc-100 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900 sm:p-4">
                        {error && <p role="alert" className="mb-2 rounded-xl bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300">{error}</p>}
                        <label htmlFor="meeting-question" className="sr-only">Ask a question about meetings</label>
                        <textarea id="meeting-question" rows={2} maxLength={1500} value={question} onChange={event => setQuestion(event.target.value)}
                            onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(question); } }}
                            placeholder="Ask anything about your meetings…" disabled={sending}
                            className="w-full resize-y rounded-xl border border-zinc-300 bg-white px-3 py-2.5 text-sm text-zinc-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100" />
                        <div className="mt-2 flex items-center justify-between gap-3">
                            <p className="flex items-center gap-1.5 text-[10px] text-zinc-500"><ShieldCheck className="h-3.5 w-3.5" /> Only meetings you can access are searched</p>
                            <button type="submit" disabled={!question.trim() || sending} aria-label="Send question"
                                className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 disabled:bg-zinc-300 dark:disabled:bg-zinc-700">
                                <ArrowUp className="h-4 w-4" />
                            </button>
                        </div>
                        <p className="mt-2 text-center text-[10px] text-zinc-400">AI can make mistakes. Check important details in the linked transcript.</p>
                    </form>
                </section>

                <aside className="hidden space-y-3 lg:block">
                    <section className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
                        <h3 className="flex items-center gap-2 text-sm font-black text-zinc-900 dark:text-zinc-100"><ShieldCheck className="h-4 w-4 text-emerald-600" /> Permission-aware search</h3>
                        <p className="mt-2 text-xs leading-5 text-zinc-500">Search is limited to ready transcripts in this meeting workspace. Confidential meetings are visible only to their creator.</p>
                    </section>
                    <section className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
                        <h3 className="text-sm font-black text-zinc-900 dark:text-zinc-100">Tips for better answers</h3>
                        <ul className="mt-2 space-y-2 text-xs leading-5 text-zinc-500">
                            <li>Ask about a topic, person, project, or decision.</li>
                            <li>Use follow-up questions to narrow the discussion.</li>
                            <li>Open a source to verify the exact words and time.</li>
                        </ul>
                    </section>
                </aside>
            </div>
        </div>
    );
}
