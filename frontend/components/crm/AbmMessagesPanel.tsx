'use client';

import React from 'react';
import {
    MessagesSquare, Linkedin, MessageCircle, Lock, Sparkles, Loader2, RotateCcw, Check, CircleAlert,
    ChevronDown, CheckCheck, UserRound, Pencil, ExternalLink, Send,
} from 'lucide-react';
import {
    DEFAULT_LINKEDIN, WHATSAPP_TEMPLATES, MESSAGE_VARIABLES, ICEBREAKER_PRESETS, DEFAULT_ICEBREAKER, ICEBREAKER_MAX,
    SAMPLE_LEAD, DEFAULT_AREA, checkIcebreaker, icebreakerFor, linkedinTemplates, validateLinkedin,
    type LinkedinKey, type LinkedinOverrides, type RenderValues, type WhatsappTemplate,
} from '@/frontend/lib/crm/abmMessages';
import type { AbmPerson } from './AbmOutreachPanel';
import { isTestLead } from './AbmOutreachPanel';

/**
 * Messages: exactly what each person receives on LinkedIn and WhatsApp, with
 * the variables shown, an editor for the parts that can be edited, an
 * icebreaker picker, and a preview of how each message lands.
 *
 * The two channels are deliberately not presented the same way, because they
 * are not the same thing:
 *
 *   LinkedIn wording is ours, so it has an editor.
 *   WhatsApp wording is a Meta-approved template, so it is shown locked, with
 *   the one part that is ours (the variables, including the icebreaker) made
 *   obvious. Pretending it was editable would let someone "save" a change
 *   that never reaches a single phone.
 *
 * The preview is rendered by the same functions that build the real messages
 * (frontend/lib/crm/abmMessages.ts), so what is shown is what is sent.
 */

interface Saved {
    linkedin: LinkedinOverrides;
    icebreaker: string | null;
    can_edit: boolean;
    storage_ready: boolean;
}

type Channel = 'linkedin' | 'whatsapp';

/** Split a body into plain text and variables, so variables can be drawn as chips. */
function segments(body: string, pattern: RegExp): { text: string; variable: boolean }[] {
    const out: { text: string; variable: boolean }[] = [];
    let last = 0;
    for (const m of body.matchAll(pattern)) {
        const at = m.index ?? 0;
        if (at > last) out.push({ text: body.slice(last, at), variable: false });
        out.push({ text: m[0], variable: true });
        last = at + m[0].length;
    }
    if (last < body.length) out.push({ text: body.slice(last), variable: false });
    return out;
}

/** A body with its variables filled in and lightly marked, for the previews. */
function Filled({ body, pattern, fill }: { body: string; pattern: RegExp; fill: (token: string) => string | undefined }) {
    return (
        <>
            {segments(body, pattern).map((s, i) => {
                if (!s.variable) return <React.Fragment key={i}>{s.text}</React.Fragment>;
                const value = fill(s.text);
                return value ? (
                    <span key={i} className="rounded-sm bg-yellow-200/70 dark:bg-yellow-500/30 px-0.5" title={`Filled from ${s.text}`}>
                        {value}
                    </span>
                ) : (
                    <span key={i} className="font-mono text-rose-600">{s.text}</span>
                );
            })}
        </>
    );
}

function tokenValue(values: RenderValues) {
    return (token: string): string | undefined =>
        (values as Record<string, string | undefined>)[token.replace(/[{}]/g, '')];
}

/* ---------------- Previews ---------------- */

function LinkedinPreview({ kind, body, values }: { kind: LinkedinKey; body: string; values: RenderValues }) {
    const fill = tokenValue(values);
    const who = values.first_name || 'them';
    return (
        <div className="rounded-2xl border border-slate-300 dark:border-slate-600 bg-[#f4f2ee] dark:bg-slate-900 overflow-hidden shadow-sm">
            <div className="flex items-center gap-2 px-3.5 py-2.5 bg-white dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                <span className="w-6 h-6 rounded bg-[#0a66c2] flex items-center justify-center">
                    <Linkedin className="w-3.5 h-3.5 text-white" />
                </span>
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    {kind === 'li_connect' ? `What ${who} sees: invitation` : `What ${who} sees: messaging`}
                </span>
            </div>

            {kind === 'li_connect' ? (
                <div className="p-3.5">
                    <div className="rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3.5">
                        <div className="flex items-start gap-3">
                            <span className="w-11 h-11 rounded-full bg-slate-300 dark:bg-slate-600 flex items-center justify-center shrink-0">
                                <UserRound className="w-5 h-5 text-slate-600 dark:text-slate-200" />
                            </span>
                            <div className="min-w-0">
                                <p className="text-sm font-bold text-slate-900 dark:text-slate-50 leading-tight">Your LinkedIn profile</p>
                                <p className="text-xs text-slate-600 dark:text-slate-300">wants to connect</p>
                            </div>
                        </div>
                        <p className="mt-3 rounded-lg border border-slate-200 dark:border-slate-600 bg-slate-50 dark:bg-slate-900 p-3 text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-wrap">
                            <Filled body={body} pattern={/\{[a-z_]+\}/g} fill={fill} />
                        </p>
                        <div className="mt-3 flex gap-2">
                            <span className="px-4 py-1.5 rounded-full text-xs font-bold text-slate-700 dark:text-slate-200 border border-slate-400">Ignore</span>
                            <span className="px-4 py-1.5 rounded-full text-xs font-bold text-white bg-[#0a66c2]">Accept</span>
                        </div>
                    </div>
                </div>
            ) : (
                <div className="p-3.5">
                    <div className="rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3.5">
                        <div className="flex items-start gap-2.5">
                            <span className="w-8 h-8 rounded-full bg-slate-300 dark:bg-slate-600 flex items-center justify-center shrink-0">
                                <UserRound className="w-4 h-4 text-slate-600 dark:text-slate-200" />
                            </span>
                            <div className="min-w-0">
                                <p className="text-xs">
                                    <span className="font-bold text-slate-900 dark:text-slate-50">Your LinkedIn profile</span>
                                    <span className="text-slate-500 dark:text-slate-400"> · 10:42 AM</span>
                                </p>
                                <p className="mt-1 text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-wrap">
                                    <Filled body={body} pattern={/\{[a-z_]+\}/g} fill={fill} />
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

function WhatsappPreview({ template, values }: { template: WhatsappTemplate; values: RenderValues }) {
    const fill = (token: string): string | undefined => {
        const n = Number(token.replace(/[{}]/g, ''));
        const v = template.variables.find((x) => x.n === n);
        return v ? tokenValue(values)(v.token) : undefined;
    };
    return (
        <div className="rounded-2xl border border-slate-300 dark:border-slate-600 overflow-hidden shadow-sm">
            <div className="flex items-center gap-2.5 px-3.5 py-2.5 bg-[#075e54] text-white">
                <span className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center">
                    <MessageCircle className="w-4 h-4" />
                </span>
                <span className="min-w-0">
                    <span className="block text-xs font-bold leading-tight">Autopilot Offices</span>
                    <span className="block text-[10px] text-white/80 leading-tight">Business account</span>
                </span>
            </div>
            <div className="p-3.5 bg-[#e5ddd5] dark:bg-[#0b141a]">
                <div className="max-w-[92%]">
                    <div className="rounded-lg rounded-tl-none bg-white dark:bg-[#202c33] px-3 pt-2 pb-1.5 shadow-sm">
                        <p className="text-[13px] leading-relaxed text-slate-900 dark:text-slate-100 whitespace-pre-wrap">
                            <Filled body={template.body} pattern={/\{\{\d\}\}/g} fill={fill} />
                        </p>
                        <p className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                            10:42 AM <CheckCheck className="w-3 h-3" />
                        </p>
                    </div>
                    <div className="mt-1 grid gap-1">
                        {template.buttons.map((b) => (
                            <span key={b} className="rounded-lg bg-white dark:bg-[#202c33] py-2 text-center text-[13px] font-medium text-[#027eb5] dark:text-[#53bdeb] shadow-sm">
                                {b}
                            </span>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}

/* ---------------- The panel ---------------- */

export default function AbmMessagesPanel({ people }: { people: AbmPerson[] }) {
    const [open, setOpen] = React.useState(true);
    const [channel, setChannel] = React.useState<Channel>('linkedin');
    const [liKey, setLiKey] = React.useState<LinkedinKey>('li_connect');
    const [waKey, setWaKey] = React.useState<WhatsappTemplate['key']>('wa_intro');

    const [saved, setSaved] = React.useState<Saved | null>(null);
    const [loadError, setLoadError] = React.useState<string | null>(null);
    const [drafts, setDrafts] = React.useState<Record<LinkedinKey, string>>(
        () => Object.fromEntries(DEFAULT_LINKEDIN.map((t) => [t.key, t.body])) as Record<LinkedinKey, string>
    );
    const [icebreaker, setIcebreaker] = React.useState('');
    const [customIce, setCustomIce] = React.useState('');
    const [iceProblem, setIceProblem] = React.useState<string | null>(null);

    const [suggestions, setSuggestions] = React.useState<string[]>([]);
    const [suggesting, setSuggesting] = React.useState(false);
    const [suggestError, setSuggestError] = React.useState<string | null>(null);

    const [saving, setSaving] = React.useState(false);
    const [saveNote, setSaveNote] = React.useState<{ ok: boolean; text: string } | null>(null);
    const [sampleId, setSampleId] = React.useState('');

    // Sending a real test message. The cadence only sends on days 2, 6 and 8,
    // so without this the only way to learn that WhatsApp is broken is an
    // empty phone on a due date.
    const [testPhone, setTestPhone] = React.useState('');
    const [testing, setTesting] = React.useState(false);
    const [testResult, setTestResult] = React.useState<{ ok: boolean; text: string; raw?: string | null } | null>(null);

    const textarea = React.useRef<HTMLTextAreaElement>(null);

    React.useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch('/api/crm/abm/messages', { cache: 'no-store' });
                const body = await res.json();
                if (cancelled) return;
                if (!res.ok) { setLoadError(body?.error || `Could not load saved messages (${res.status})`); return; }
                const s = body as Saved;
                setSaved(s);
                setDrafts(Object.fromEntries(linkedinTemplates(s.linkedin).map((t) => [t.key, t.body])) as Record<LinkedinKey, string>);
                setIcebreaker(s.icebreaker || '');
            } catch (e) {
                if (!cancelled) setLoadError(e instanceof Error ? e.message : 'Could not load saved messages');
            }
        })();
        return () => { cancelled = true; };
    }, []);

    // Preview against a real lead when there is one: it is more convincing
    // than a made-up name, and shows up a long company name early.
    const candidates = React.useMemo(
        () => people.filter((p) => !isTestLead(p) && p.name && p.company).slice(0, 12),
        [people]
    );
    const picked = candidates.find((p) => p.id === sampleId);
    const values: RenderValues = {
        first_name: picked ? picked.name.split(' ')[0] : SAMPLE_LEAD.first_name,
        company: picked?.company || SAMPLE_LEAD.company,
        area: picked?.target_area || DEFAULT_AREA,
        icebreaker: icebreakerFor(null, icebreaker),
    };

    const canEdit = saved?.can_edit !== false;
    const overrides: LinkedinOverrides = React.useMemo(() => {
        const o: LinkedinOverrides = {};
        for (const t of DEFAULT_LINKEDIN) {
            const d = (drafts[t.key] || '').replace(/\r\n/g, '\n').trim();
            if (d !== t.body) o[t.key] = d;
        }
        return o;
    }, [drafts]);
    const problems = React.useMemo(() => validateLinkedin(overrides, icebreaker), [overrides, icebreaker]);

    const savedBodies = React.useMemo(
        () => Object.fromEntries(linkedinTemplates(saved?.linkedin).map((t) => [t.key, t.body])) as Record<LinkedinKey, string>,
        [saved]
    );
    const dirty =
        DEFAULT_LINKEDIN.some((t) => (drafts[t.key] || '').trim() !== (savedBodies[t.key] || '').trim()) ||
        (icebreaker || '') !== (saved?.icebreaker || '');

    const current = DEFAULT_LINKEDIN.find((t) => t.key === liKey)!;
    const currentBody = drafts[liKey] ?? current.body;
    const currentProblem = problems.find((p) => p.key === liKey)?.problem;
    const edited = currentBody.trim() !== current.body;
    const wa = WHATSAPP_TEMPLATES.find((t) => t.key === waKey)!;

    // Length as it will be for the person in the preview.
    const filledLength = currentBody.replace(/\{([a-z_]+)\}/g, (w, n: string) => (values as Record<string, string | undefined>)[n] ?? w).length;

    const insert = (token: string) => {
        const el = textarea.current;
        const body = drafts[liKey] ?? '';
        const at = el ? el.selectionStart : body.length;
        const end = el ? el.selectionEnd : body.length;
        const next = body.slice(0, at) + token + body.slice(end);
        setDrafts((d) => ({ ...d, [liKey]: next }));
        setSaveNote(null);
        requestAnimationFrame(() => {
            el?.focus();
            el?.setSelectionRange(at + token.length, at + token.length);
        });
    };

    const pickIcebreaker = (line: string) => {
        setIcebreaker(line === DEFAULT_ICEBREAKER ? '' : line);
        setIceProblem(null);
        setSaveNote(null);
    };

    const applyCustom = () => {
        const checked = checkIcebreaker(customIce);
        if (!checked.ok) { setIceProblem(checked.problem); return; }
        pickIcebreaker(checked.value);
        setCustomIce('');
    };

    const suggest = async () => {
        setSuggesting(true);
        setSuggestError(null);
        try {
            const first = candidates[0];
            const res = await fetch('/api/crm/abm/assist', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    mode: 'icebreakers',
                    campaign_name: first?.campaign || '',
                    target_area: first?.target_area || '',
                }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) setSuggestError(body?.error || `Could not suggest icebreakers (${res.status})`);
            else setSuggestions(Array.isArray(body.icebreakers) ? body.icebreakers : []);
        } catch (e) {
            setSuggestError(e instanceof Error ? e.message : 'Could not suggest icebreakers');
        } finally {
            setSuggesting(false);
        }
    };

    const sendTest = async () => {
        setTesting(true);
        setTestResult(null);
        try {
            const res = await fetch('/api/crm/abm/test-whatsapp', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ phone: testPhone, template: waKey }),
            });
            const body = await res.json().catch(() => ({}));
            setTestResult({
                ok: Boolean(body.ok),
                text: body.ok
                    ? `AiSensy accepted it for ${body.destination}, with ${body.params_sent} variables. Accepted is not delivered: if nothing arrives, open this message in AiSensy and read its status there.`
                    : [body.error, body.detail].filter(Boolean).join(' ') || `Failed (${res.status})`,
                raw: body.aisensy_message_id ? `message id ${body.aisensy_message_id}` : (body.aisensy_response ?? null),
            });
        } catch (e) {
            setTestResult({ ok: false, text: e instanceof Error ? e.message : 'Could not send the test' });
        } finally {
            setTesting(false);
        }
    };

    const save = async () => {
        setSaving(true);
        setSaveNote(null);
        try {
            const res = await fetch('/api/crm/abm/messages', {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ linkedin: drafts, icebreaker }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setSaveNote({ ok: false, text: [body?.error, body?.detail].filter(Boolean).join(' ') || `Could not save (${res.status})` });
            } else {
                setSaved((s) => ({ can_edit: true, storage_ready: true, ...(s || {}), linkedin: body.linkedin || {}, icebreaker: body.icebreaker ?? null }));
                setIcebreaker(body.icebreaker || '');
                setSaveNote({ ok: true, text: 'Saved. Campaigns you run from now on use this wording.' });
            }
        } catch (e) {
            setSaveNote({ ok: false, text: e instanceof Error ? e.message : 'Could not save' });
        } finally {
            setSaving(false);
        }
    };

    const activeIce = icebreakerFor(null, icebreaker);

    return (
        <section className="bg-surface rounded-2xl border border-border overflow-hidden" aria-labelledby="abm-messages-title">
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                className="w-full px-5 py-4 flex items-center gap-3 text-left hover:bg-surface-elevated/60 transition-colors"
            >
                <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-fuchsia-500 to-violet-600 flex items-center justify-center shrink-0 shadow-md shadow-fuchsia-500/30">
                    <MessagesSquare className="w-4 h-4 text-white" />
                </span>
                <span className="mr-auto min-w-0">
                    <span id="abm-messages-title" className="block text-sm font-black text-text-primary">Messages</span>
                    <span className="block text-xs text-text-secondary mt-0.5">
                        Exactly what each person receives on LinkedIn and WhatsApp, and how it looks on their screen
                    </span>
                </span>
                <span className="text-xs font-bold text-text-secondary hidden sm:inline">{open ? 'Hide' : 'Show'}</span>
                <ChevronDown className={`w-4 h-4 text-text-secondary transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
            </button>

            {open && (
                <div className="border-t border-border">
                    {loadError && (
                        <p className="mx-5 mt-4 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-text-primary">
                            Showing the default wording. {loadError}
                        </p>
                    )}

                    {/* ---- Icebreaker ----
                        The sentence it produces leads, at full width: it is the
                        thing being decided, so it is the thing to look at. The
                        tools sit under it, and the choices fill the width
                        rather than being caged in a scrolling column. */}
                    <div className="p-5 sm:p-6 border-b border-border">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <h3 className="text-[11px] font-black uppercase tracking-widest text-text-secondary">Icebreaker</h3>
                            <p className="text-sm text-text-primary">
                                The one line that makes it feel written for them. It finishes
                                <span className="font-bold"> &ldquo;{'{company}'} is &hellip;&rdquo;</span> in the LinkedIn invite and the WhatsApp introduction.
                            </p>
                        </div>

                        <div className="mt-3 rounded-2xl border border-violet-300 dark:border-violet-700 bg-gradient-to-br from-violet-50 to-fuchsia-50 dark:from-violet-950/40 dark:to-fuchsia-950/20 px-4 sm:px-5 py-4">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                                <span className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-violet-700 dark:text-violet-300 shrink-0">
                                    <Check className="w-3.5 h-3.5" /> In use now
                                </span>
                                <p className="text-base sm:text-lg font-bold text-text-primary leading-snug min-w-0">
                                    {values.company} is{' '}
                                    <span className="rounded bg-yellow-200/80 dark:bg-yellow-500/30 px-1">{activeIce}</span>.
                                </p>
                                <span className="ml-auto text-xs text-text-primary shrink-0 hidden md:inline">
                                    Goes into both channels
                                </span>
                            </div>
                            <p className="text-xs text-text-primary mt-2">
                                Sent to everyone in the campaign, so pick one that is safe to say about any company on the list. A lead with
                                its own <span className="font-mono">why_now</span> in the CSV keeps that instead.
                            </p>
                        </div>

                        <div className="mt-4 flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={suggest}
                                disabled={suggesting || !canEdit}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-br from-fuchsia-500 to-violet-600 text-white text-xs font-black shadow-md shadow-fuchsia-500/25 hover:brightness-110 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-2"
                            >
                                {suggesting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                                {suggestions.length ? 'Suggest more' : 'Suggest with AI'}
                            </button>
                            {canEdit && (
                                <div className="flex gap-2 min-w-0 flex-1 basis-full sm:basis-72">
                                    <input
                                        type="text"
                                        value={customIce}
                                        maxLength={ICEBREAKER_MAX + 20}
                                        onChange={(e) => { setCustomIce(e.target.value); setIceProblem(null); }}
                                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyCustom(); } }}
                                        placeholder="Or write your own: opening a second office this year"
                                        aria-label="Write your own icebreaker"
                                        className="min-w-0 flex-1 px-3.5 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                                    />
                                    <button
                                        type="button"
                                        onClick={applyCustom}
                                        disabled={!customIce.trim()}
                                        className="px-3.5 py-2 rounded-xl border border-border bg-surface text-xs font-bold text-text-primary hover:bg-surface-elevated disabled:opacity-50 shrink-0"
                                    >
                                        Use this
                                    </button>
                                </div>
                            )}
                        </div>
                        {(suggestError || iceProblem) && (
                            <p className="text-xs font-bold text-rose-600 dark:text-rose-400 mt-2">{suggestError || iceProblem}</p>
                        )}

                        <div className="mt-4 grid sm:grid-cols-2 xl:grid-cols-3 gap-x-6 gap-y-4">
                            {[...(suggestions.length ? [{ group: 'Suggested by AI', lines: suggestions }] : []), ...ICEBREAKER_PRESETS].map((g) => (
                                <div key={g.group} className="min-w-0">
                                    <p className="text-[10px] font-black uppercase tracking-widest text-text-secondary">{g.group}</p>
                                    <div className="mt-2 flex flex-wrap gap-1.5">
                                        {g.lines.map((line) => {
                                            const on = line === activeIce;
                                            return (
                                                <button
                                                    key={line}
                                                    type="button"
                                                    disabled={!canEdit}
                                                    onClick={() => pickIcebreaker(line)}
                                                    aria-pressed={on}
                                                    className={`text-left text-xs px-2.5 py-1.5 rounded-lg border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 ${
                                                        on
                                                            ? 'bg-violet-600 border-violet-600 text-white font-bold shadow-sm shadow-violet-500/30'
                                                            : 'bg-surface border-border text-text-primary hover:border-violet-400 hover:bg-surface-elevated'
                                                    }`}
                                                >
                                                    {on && <Check className="inline w-3 h-3 mr-1 -mt-0.5" />}
                                                    {line}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* ---- Channel + preview-as ---- */}
                    <div className="px-5 pt-4 flex flex-wrap items-center gap-3">
                        <div className="inline-flex rounded-xl border border-border bg-surface-elevated p-1" role="tablist" aria-label="Channel">
                            {([
                                { id: 'linkedin' as const, label: 'LinkedIn', icon: Linkedin, sub: 'You can edit these' },
                                { id: 'whatsapp' as const, label: 'WhatsApp', icon: MessageCircle, sub: 'Approved wording' },
                            ]).map((c) => (
                                <button
                                    key={c.id}
                                    type="button"
                                    role="tab"
                                    aria-selected={channel === c.id}
                                    onClick={() => setChannel(c.id)}
                                    className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-black transition-colors ${
                                        channel === c.id ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow' : 'text-text-primary'
                                    }`}
                                >
                                    <c.icon className="w-3.5 h-3.5" />
                                    {c.label}
                                    <span className={`font-medium hidden sm:inline ${channel === c.id ? 'opacity-80' : 'text-text-secondary'}`}>· {c.sub}</span>
                                </button>
                            ))}
                        </div>

                        <label className="ml-auto inline-flex items-center gap-2 text-xs text-text-primary">
                            <span className="font-bold">Preview as</span>
                            <select
                                value={sampleId}
                                onChange={(e) => setSampleId(e.target.value)}
                                className="px-2.5 py-1.5 rounded-lg bg-surface-elevated border border-border text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-violet-500/40"
                            >
                                <option value="">{SAMPLE_LEAD.first_name}, {SAMPLE_LEAD.company} (example)</option>
                                {candidates.map((p) => <option key={p.id} value={p.id}>{p.name}, {p.company}</option>)}
                            </select>
                        </label>
                    </div>

                    {/* ---- LinkedIn ---- */}
                    {channel === 'linkedin' && (
                        <div className="p-5 sm:p-6 grid gap-6 xl:gap-10 xl:grid-cols-[minmax(0,760px)_minmax(0,560px)] xl:justify-center">
                            <div className="min-w-0">
                                <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="LinkedIn message">
                                    {DEFAULT_LINKEDIN.map((t) => {
                                        const bad = problems.some((p) => p.key === t.key);
                                        const changed = (drafts[t.key] || '').trim() !== t.body;
                                        return (
                                            <button
                                                key={t.key}
                                                type="button"
                                                role="tab"
                                                aria-selected={liKey === t.key}
                                                onClick={() => setLiKey(t.key)}
                                                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-bold transition-colors ${
                                                    liKey === t.key
                                                        ? 'bg-sky-600 border-sky-600 text-white'
                                                        : 'bg-surface border-border text-text-primary hover:border-sky-400'
                                                }`}
                                            >
                                                <span className="tabular-nums opacity-80">Day {t.day}</span>
                                                {t.label}
                                                {bad ? <CircleAlert className="w-3 h-3 text-rose-300" /> : changed ? <Pencil className="w-3 h-3 opacity-80" /> : null}
                                            </button>
                                        );
                                    })}
                                </div>

                                <p className="text-xs text-text-secondary mt-3">{current.note}</p>

                                <textarea
                                    ref={textarea}
                                    value={currentBody}
                                    readOnly={!canEdit}
                                    onChange={(e) => { setDrafts((d) => ({ ...d, [liKey]: e.target.value })); setSaveNote(null); }}
                                    rows={liKey === 'li_connect' ? 6 : 11}
                                    spellCheck
                                    aria-label={`${current.label} wording`}
                                    aria-invalid={Boolean(currentProblem)}
                                    className={`mt-2 w-full max-w-3xl rounded-xl border bg-surface-elevated px-3.5 py-3 text-sm leading-relaxed text-text-primary font-mono focus:outline-none focus:ring-2 ${
                                        currentProblem ? 'border-rose-400 focus:ring-rose-400/40' : 'border-border focus:ring-sky-500/40'
                                    }`}
                                />

                                <div className="mt-2 max-w-3xl flex flex-wrap items-center gap-1.5">
                                    <span className="text-[10px] font-black uppercase tracking-widest text-text-secondary mr-1">Insert</span>
                                    {MESSAGE_VARIABLES.map((v) => (
                                        <button
                                            key={v.token}
                                            type="button"
                                            disabled={!canEdit}
                                            onClick={() => insert(v.token)}
                                            title={`${v.label}. ${v.source}. For example: ${v.sample}`}
                                            className="font-mono text-[11px] px-2 py-1 rounded-md border border-border bg-surface text-text-primary hover:border-sky-400 disabled:opacity-50"
                                        >
                                            {v.token}
                                        </button>
                                    ))}
                                    <span className={`ml-auto text-xs tabular-nums font-bold ${filledLength > current.limit ? 'text-rose-600' : 'text-text-secondary'}`}>
                                        {filledLength} / {current.limit}
                                    </span>
                                </div>

                                {currentProblem && (
                                    <p className="mt-2 flex gap-1.5 text-xs font-bold text-rose-600 dark:text-rose-400">
                                        <CircleAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" /> {currentProblem}
                                    </p>
                                )}

                                {edited && canEdit && (
                                    <button
                                        type="button"
                                        onClick={() => { setDrafts((d) => ({ ...d, [liKey]: current.body })); setSaveNote(null); }}
                                        className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-text-secondary hover:text-text-primary"
                                    >
                                        <RotateCcw className="w-3 h-3" /> Back to the original wording
                                    </button>
                                )}

                                <dl className="mt-4 grid sm:grid-cols-2 gap-x-4 gap-y-2 text-xs">
                                    {MESSAGE_VARIABLES.map((v) => (
                                        <div key={v.token} className="flex gap-2">
                                            <dt className="font-mono text-text-primary shrink-0">{v.token}</dt>
                                            <dd className="text-text-secondary">{v.source}</dd>
                                        </div>
                                    ))}
                                </dl>
                            </div>

                            <div className="min-w-0">
                                <LinkedinPreview kind={liKey} body={currentBody} values={values} />
                                <p className="text-xs text-text-secondary mt-2">
                                    Highlighted words are filled in per person. Sent by Oppora from the LinkedIn account connected there.
                                </p>
                            </div>
                        </div>
                    )}

                    {/* ---- WhatsApp ---- */}
                    {channel === 'whatsapp' && (
                        <div className="p-5 sm:p-6 grid gap-6 xl:gap-10 xl:grid-cols-[minmax(0,760px)_minmax(0,560px)] xl:justify-center">
                            <div className="min-w-0">
                                <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="WhatsApp message">
                                    {WHATSAPP_TEMPLATES.map((t) => (
                                        <button
                                            key={t.key}
                                            type="button"
                                            role="tab"
                                            aria-selected={waKey === t.key}
                                            onClick={() => setWaKey(t.key)}
                                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-bold transition-colors ${
                                                waKey === t.key
                                                    ? 'bg-emerald-600 border-emerald-600 text-white'
                                                    : 'bg-surface border-border text-text-primary hover:border-emerald-400'
                                            }`}
                                        >
                                            <span className="tabular-nums opacity-80">Day {t.day}</span>
                                            {t.label}
                                        </button>
                                    ))}
                                </div>

                                <div className="mt-3 max-w-3xl rounded-xl border border-border bg-surface-elevated px-3.5 py-3">
                                    <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-text-secondary">
                                        <Lock className="w-3 h-3" /> Template <span className="font-mono normal-case tracking-normal">{wa.template}</span>
                                    </p>
                                    <p className="mt-2 text-sm leading-relaxed text-text-primary whitespace-pre-wrap font-mono">
                                        {segments(wa.body, /\{\{\d\}\}/g).map((s, i) =>
                                            s.variable ? (
                                                <span key={i} className="rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-800 dark:text-emerald-200 px-1 font-bold">{s.text}</span>
                                            ) : <React.Fragment key={i}>{s.text}</React.Fragment>
                                        )}
                                    </p>
                                </div>

                                <table className="mt-3 w-full max-w-3xl text-xs">
                                    <thead>
                                        <tr className="text-[10px] uppercase tracking-widest text-text-secondary">
                                            <th className="text-left font-black py-1.5 pr-3">Variable</th>
                                            <th className="text-left font-black py-1.5 pr-3">Filled with</th>
                                            <th className="text-left font-black py-1.5">In this preview</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-border">
                                        {wa.variables.map((v) => (
                                            <tr key={v.n}>
                                                <td className="py-1.5 pr-3 font-mono font-bold text-emerald-700 dark:text-emerald-300">{`{{${v.n}}}`}</td>
                                                <td className="py-1.5 pr-3 text-text-primary">{v.filledWith}</td>
                                                <td className="py-1.5 text-text-primary">{tokenValue(values)(v.token)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>

                                <div className="mt-3 max-w-3xl rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 px-3.5 py-3">
                                    <p className="flex gap-2 text-xs text-text-primary leading-relaxed">
                                        <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                                        <span>
                                            <span className="font-black">This wording cannot be edited here.</span> WhatsApp only delivers
                                            wording Meta has approved, and this is the approved text held in AiSensy. What you do control is
                                            the variables{wa.variables.some((v) => v.token === '{icebreaker}') ? ', including the icebreaker above.' : '.'}
                                        </span>
                                    </p>
                                    <p className="mt-2.5 pl-[22px] text-xs text-text-primary leading-relaxed">
                                        To change the wording itself: open AiSensy, duplicate{' '}
                                        <span className="font-mono">{wa.template}</span> in Template Manager, edit the copy, submit it for
                                        Meta approval, then point the API campaign of the same name at the approved version. Until that is
                                        approved and live, the cadence keeps sending the text above.
                                    </p>
                                    <div className="mt-2.5 pl-[22px] flex flex-wrap gap-2">
                                        <a
                                            href="https://app.aisensy.com/project/template-manager"
                                            target="_blank"
                                            rel="noreferrer noopener"
                                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-black hover:bg-amber-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:ring-offset-2"
                                        >
                                            Edit in AiSensy <ExternalLink className="w-3 h-3" />
                                        </a>
                                        <a
                                            href="https://app.aisensy.com/project/api-campaigns"
                                            target="_blank"
                                            rel="noreferrer noopener"
                                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-amber-400 dark:border-amber-700 bg-surface text-xs font-bold text-text-primary hover:bg-surface-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                                        >
                                            API campaigns <ExternalLink className="w-3 h-3" />
                                        </a>
                                    </div>
                                </div>

                                <div className="mt-3 max-w-3xl rounded-xl border border-border bg-surface-elevated px-3.5 py-3">
                                    <p className="text-[11px] font-black uppercase tracking-widest text-text-secondary">
                                        Check it reaches a phone
                                    </p>
                                    <p className="text-xs text-text-primary mt-1.5 leading-relaxed">
                                        Sends this template to one number now, through the same path the cadence uses. Nothing is
                                        written to any lead and no sequence changes. The cadence itself only sends on days 2, 6 and 8.
                                    </p>
                                    <div className="mt-2.5 flex flex-wrap gap-2">
                                        <input
                                            type="tel"
                                            value={testPhone}
                                            onChange={(e) => { setTestPhone(e.target.value); setTestResult(null); }}
                                            placeholder="Your mobile, e.g. 9812345670"
                                            aria-label="Mobile number for the test message"
                                            className="min-w-0 flex-1 basis-56 px-3 py-1.5 text-sm rounded-lg bg-surface border border-border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                                        />
                                        <button
                                            type="button"
                                            onClick={sendTest}
                                            disabled={testing || !testPhone.trim()}
                                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-black hover:bg-emerald-700 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
                                        >
                                            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                                            Send test
                                        </button>
                                    </div>
                                    {testResult && (
                                        <div className={`mt-2.5 rounded-lg px-3 py-2 text-xs ${
                                            testResult.ok
                                                ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                                                : 'bg-rose-50 dark:bg-rose-950/30 text-rose-900 dark:text-rose-200'
                                        }`}>
                                            <p className="font-bold">{testResult.text}</p>
                                            {testResult.raw && (
                                                <p className="mt-1 font-mono text-[11px] break-all opacity-80">
                                                    AiSensy said: {testResult.raw}
                                                </p>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="min-w-0">
                                <WhatsappPreview template={wa} values={values} />
                                <p className="text-xs text-text-secondary mt-2">
                                    Highlighted words are filled in per person. The two buttons are part of the approved template.
                                </p>
                            </div>
                        </div>
                    )}

                    {/* ---- Save bar ---- */}
                    <div className="px-5 py-3.5 border-t border-border bg-surface-elevated/50 flex flex-wrap items-center gap-3">
                        <div className="mr-auto min-w-0 text-xs">
                            {saved && !saved.storage_ready ? (
                                <p className="text-text-primary">
                                    <span className="font-black">Saving is not switched on yet.</span> Everything here works with the
                                    default wording. To save edits, apply{' '}
                                    <span className="font-mono">20261201000001_abm_message_settings.sql</span> to the CRM database.
                                </p>
                            ) : saveNote ? (
                                <p className={`font-bold ${saveNote.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>{saveNote.text}</p>
                            ) : problems.length > 0 ? (
                                <p className="font-bold text-rose-600 dark:text-rose-400">
                                    {problems.length === 1 ? 'One message needs fixing' : `${problems.length} messages need fixing`} before this can be saved.
                                </p>
                            ) : (
                                <p className="text-text-secondary">
                                    {canEdit
                                        ? 'Only CRM admins can change these. Saved wording applies to campaigns run afterwards, not to sequences already running.'
                                        : 'Only CRM admins can change these.'}
                                </p>
                            )}
                        </div>
                        {canEdit && (
                            <button
                                type="button"
                                onClick={save}
                                disabled={saving || !dirty || problems.length > 0}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-black disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-500 focus-visible:ring-offset-2"
                            >
                                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                                {dirty ? 'Save changes' : 'Saved'}
                            </button>
                        )}
                    </div>
                </div>
            )}
        </section>
    );
}
