'use client';

import React from 'react';
import { MessageSquare, Phone, Clock } from 'lucide-react';
import type { AbmPerson } from './AbmOutreachPanel';

/**
 * Needs attention: everyone who has replied and not been dealt with.
 *
 * A reply is the only moment in the 8-day sequence that needs a human the
 * same day, so it gets its own panel at the top rather than being a column
 * you have to notice in a long table. Interested first, because that is the
 * order anyone would work them in.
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
        <div className="rounded-2xl border-2 border-emerald-400/70 dark:border-emerald-700 bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-emerald-950/30 dark:to-teal-950/20 overflow-hidden">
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
                    return (
                        <div key={p.id} className="px-5 py-3 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                            <span className={`text-[11px] font-black px-2 py-0.5 rounded shrink-0 ${style.chip}`}>
                                {style.label}
                            </span>
                            <span className="font-bold text-text-primary">{p.name}</span>
                            {p.designation && <span className="text-xs text-text-primary">{p.designation}</span>}
                            {p.company && <span className="text-xs text-text-primary">· {p.company}</span>}
                            {p.has_phone && (
                                <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400 font-bold">
                                    <Phone className="w-3 h-3" /> call them, see Calls to make
                                </span>
                            )}
                            <span className="ml-auto inline-flex items-center gap-1 text-xs text-text-primary shrink-0">
                                <Clock className="w-3 h-3" />
                                {sinceLabel(p.replied_at)}
                            </span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
