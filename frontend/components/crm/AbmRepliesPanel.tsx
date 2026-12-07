'use client';

import React from 'react';
import { MessageSquare, Phone, Clock, Linkedin, Mail, Copy, Check } from 'lucide-react';
import type { AbmPerson } from './AbmOutreachPanel';

/**
 * Needs attention: everyone who has replied and not been dealt with.
 *
 * A reply is the only moment in the 8-day sequence that needs a human the
 * same day, so this panel carries everything that call needs: the words they
 * replied with, their number ready to dial or copy, and their LinkedIn and
 * email. Nobody should have to go hunting through another tool to answer a
 * warm lead.
 *
 * Interested first, because that is the order anyone would work them in.
 */

const INTENT_ORDER = ['interested', 'question', 'later', 'unknown', 'not_interested'];

const INTENT_STYLES: Record<string, { chip: string; label: string }> = {
    interested: { chip: 'bg-emerald-500 text-white', label: 'Interested' },
    question: { chip: 'bg-blue-500 text-white', label: 'Asked a question' },
    later: { chip: 'bg-amber-400 text-amber-950', label: 'Not right now' },
    not_interested: { chip: 'bg-slate-700 text-white', label: 'Declined' },
    unknown: { chip: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-100', label: 'Replied' },
};

function sinceLabel(iso: string | null): string {
    if (!iso) return '';
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
}

function prettyPhone(phone: string | null | undefined): string {
    const d = (phone || '').replace(/[^0-9]/g, '');
    if (d.length === 12 && d.startsWith('91')) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
    return phone || '';
}

function CopyButton({ value, label }: { value: string; label: string }) {
    const [copied, setCopied] = React.useState(false);
    return (
        <button
            type="button"
            title={`Copy ${label}`}
            onClick={async () => {
                try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard unavailable */ }
            }}
            className="inline-flex items-center justify-center w-6 h-6 rounded-md border border-border bg-surface text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
        >
            {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
        </button>
    );
}

export default function AbmRepliesPanel({ people }: { people: AbmPerson[] }) {
    const replies = React.useMemo(
        () =>
            people
                .filter((p) => p.replied_at)
                .sort((a, b) => {
                    const ai = INTENT_ORDER.indexOf(a.reply_intent || 'unknown');
                    const bi = INTENT_ORDER.indexOf(b.reply_intent || 'unknown');
                    if (ai !== bi) return ai - bi;
                    return (b.replied_at || '').localeCompare(a.replied_at || '');
                }),
        [people]
    );

    // Nothing to chase is the normal state; do not take up the page saying so.
    if (replies.length === 0) return null;

    const hot = replies.filter((r) => r.reply_intent === 'interested' || r.reply_intent === 'question').length;

    return (
        <section className="rounded-2xl border-2 border-emerald-400/70 dark:border-emerald-700 bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-emerald-950/30 dark:to-teal-950/20 overflow-hidden" aria-label="Replies needing attention">
            <div className="px-5 py-4 flex items-center gap-3 border-b border-emerald-200/70 dark:border-emerald-800/50">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-400 to-teal-500 flex items-center justify-center shrink-0 shadow-md shadow-emerald-500/25">
                    <MessageSquare className="w-4 h-4 text-white" />
                </div>
                <div className="mr-auto min-w-0">
                    <h2 className="text-sm font-black text-text-primary">
                        Needs attention: {replies.length} {replies.length === 1 ? 'reply' : 'replies'}
                    </h2>
                    <p className="text-xs text-text-primary">
                        {hot > 0
                            ? `${hot} worth calling today. Everyone here has stopped receiving messages.`
                            : 'Everyone here has stopped receiving messages.'}
                    </p>
                </div>
            </div>

            <div className="divide-y divide-emerald-200/60 dark:divide-emerald-800/40">
                {replies.map((p) => {
                    const style = INTENT_STYLES[p.reply_intent || 'unknown'] || INTENT_STYLES.unknown;
                    const tel = (p.phone || '').replace(/[^0-9+]/g, '');
                    return (
                        <div key={p.id} className="px-5 py-3.5">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                                <span className={`text-[11px] font-black px-2 py-0.5 rounded shrink-0 ${style.chip}`}>
                                    {style.label}
                                </span>
                                <span className="font-bold text-text-primary">{p.name}</span>
                                <span className="text-xs text-text-primary min-w-0 truncate">
                                    {[p.designation, p.company].filter(Boolean).join(' · ')}
                                </span>
                                <span className="ml-auto inline-flex items-center gap-1 text-xs text-text-primary shrink-0">
                                    <Clock className="w-3 h-3" />
                                    {sinceLabel(p.replied_at)}
                                </span>
                            </div>

                            {p.reply_text && (
                                <blockquote className="mt-2 rounded-xl rounded-tl-none bg-white dark:bg-slate-800 border border-emerald-200 dark:border-emerald-800/60 px-3.5 py-2.5 text-sm text-text-primary leading-relaxed max-w-2xl">
                                    &ldquo;{p.reply_text}&rdquo;
                                </blockquote>
                            )}

                            <div className="mt-2 flex flex-wrap items-center gap-2">
                                {p.phone && (
                                    <>
                                        <a
                                            href={`tel:${tel.startsWith('+') ? tel : `+${tel}`}`}
                                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-xs font-black tabular-nums hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2"
                                        >
                                            <Phone className="w-3 h-3" /> {prettyPhone(p.phone)}
                                        </a>
                                        <CopyButton value={p.phone} label="phone number" />
                                    </>
                                )}
                                {p.linkedin_url && (
                                    <a
                                        href={p.linkedin_url}
                                        target="_blank"
                                        rel="noreferrer noopener"
                                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-border bg-surface text-xs font-bold text-text-primary hover:border-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                                    >
                                        <Linkedin className="w-3 h-3 text-sky-600" /> LinkedIn
                                    </a>
                                )}
                                {p.email && (
                                    <span className="inline-flex items-center gap-1.5 text-xs text-text-primary">
                                        <Mail className="w-3 h-3 text-text-secondary" /> {p.email}
                                        <CopyButton value={p.email} label="email" />
                                    </span>
                                )}
                                <span className="text-xs text-text-secondary">
                                    Log the call under <span className="font-bold text-text-primary">Calls to make</span> above.
                                </span>
                            </div>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}
