'use client';

import React from 'react';
import { Inbox, Search, FlaskConical, Phone, Mail, Linkedin } from 'lucide-react';

/**
 * "Outreach by person" — who is being contacted and how far along they are.
 *
 * The 8-day cadence is tracked per person, not per company, so this is the
 * view that actually answers "what is happening to this lead". The company
 * rollup above it answers a different question.
 *
 * Self-test rows are hidden by default. The ABM database ships with a
 * SELFTEST_* lead used to verify the schema, and it is noise in a real list.
 */

export interface AbmPerson {
    id: string;
    name: string;
    designation: string | null;
    company: string | null;
    target_area: string | null;
    score: string;
    stage: string;
    campaign: string | null;
    day: number | null;
    has_phone: boolean;
    has_email: boolean;
    has_linkedin: boolean;
    touches: Record<string, boolean>;
    touch_count: number;
    replied_at: string | null;
    reply_intent: string | null;
    stopped: boolean;
}

const TOUCH_STEPS = [
    { key: 'li_invited', label: 'Day 1 · LinkedIn invite', short: 'in' },
    { key: 'wa_intro', label: 'Day 2 · WhatsApp intro', short: 'wa' },
    { key: 'li_message', label: 'Day 3 · LinkedIn message', short: 'in' },
    { key: 'called', label: 'Day 4–5 · Phone call', short: '☎' },
    { key: 'wa_followup', label: 'Day 6 · WhatsApp follow-up', short: 'wa' },
    { key: 'wa_final', label: 'Day 8 · WhatsApp final', short: 'wa' },
];

const STAGE_STYLES: Record<string, string> = {
    new: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
    contacted: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
    replied: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
    called: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300',
    visit_booked: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
    proposal: 'bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-300',
    closed_won: 'bg-emerald-500 text-white',
    closed_lost: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
    dnc: 'bg-slate-800 text-white',
};

const STAGE_LABELS: Record<string, string> = {
    new: 'New', contacted: 'Contacted', replied: 'Replied', called: 'Called',
    visit_booked: 'Visit booked', proposal: 'Proposal', closed_won: 'Won',
    closed_lost: 'Lost', dnc: 'Do not contact',
};

const SCORE_STYLES: Record<string, string> = {
    HOT: 'bg-rose-500 text-white',
    WARM: 'bg-amber-400 text-amber-950',
    COLD: 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-200',
};

/** A lead whose campaign marks it as schema-verification data, not a real prospect. */
export function isTestLead(p: { campaign: string | null }): boolean {
    return /^(selftest|test)[_-]?/i.test(p.campaign || '');
}

export default function AbmOutreachPanel({ people }: { people: AbmPerson[] }) {
    const [query, setQuery] = React.useState('');
    const [campaign, setCampaign] = React.useState('');
    const [showTest, setShowTest] = React.useState(false);

    const testCount = React.useMemo(() => people.filter(isTestLead).length, [people]);

    const campaigns = React.useMemo(() => {
        const set = new Set<string>();
        people.forEach((p) => {
            if (p.campaign && (showTest || !isTestLead(p))) set.add(p.campaign);
        });
        return Array.from(set).sort();
    }, [people, showTest]);

    const visible = React.useMemo(() => {
        const q = query.trim().toLowerCase();
        return people.filter((p) => {
            if (!showTest && isTestLead(p)) return false;
            if (campaign && p.campaign !== campaign) return false;
            if (!q) return true;
            return (
                p.name.toLowerCase().includes(q) ||
                (p.company || '').toLowerCase().includes(q) ||
                (p.designation || '').toLowerCase().includes(q) ||
                (p.target_area || '').toLowerCase().includes(q)
            );
        });
    }, [people, query, campaign, showTest]);

    return (
        <div className="bg-surface rounded-2xl border border-border overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex flex-wrap items-center gap-3">
                <div className="mr-auto">
                    <h2 className="text-sm font-black text-text-primary">Outreach by person</h2>
                    <p className="text-[11px] text-text-tertiary mt-0.5">
                        {visible.length} of {people.length - (showTest ? 0 : testCount)} shown, replies first
                    </p>
                </div>

                <div className="relative">
                    <Search className="w-3.5 h-3.5 text-text-tertiary absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                        type="search"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search name, company, area…"
                        aria-label="Search people"
                        className="w-56 pl-8 pr-3 py-1.5 text-xs rounded-lg bg-surface-elevated border border-border text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                </div>

                {campaigns.length > 1 && (
                    <select
                        value={campaign}
                        onChange={(e) => setCampaign(e.target.value)}
                        aria-label="Filter by campaign"
                        className="px-2.5 py-1.5 text-xs rounded-lg bg-surface-elevated border border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
                    >
                        <option value="">All campaigns</option>
                        {campaigns.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                )}

                {testCount > 0 && (
                    <button
                        type="button"
                        onClick={() => setShowTest((v) => !v)}
                        title={showTest ? 'Hide schema-test leads' : `Show ${testCount} hidden test lead${testCount === 1 ? '' : 's'}`}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-bold rounded-lg border transition-colors ${
                            showTest
                                ? 'bg-amber-100 dark:bg-amber-900/30 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-200'
                                : 'bg-surface-elevated border-border text-text-tertiary hover:text-text-primary'
                        }`}
                    >
                        <FlaskConical className="w-3 h-3" />
                        {showTest ? 'Hiding none' : `${testCount} test hidden`}
                    </button>
                )}
            </div>

            {visible.length === 0 ? (
                <div className="p-10 text-center">
                    <Inbox className="w-7 h-7 text-text-tertiary mx-auto mb-2.5" />
                    <p className="text-sm font-bold text-text-primary">
                        {people.length === 0 ? 'Nobody in a sequence yet' : 'Nothing matches that filter'}
                    </p>
                    <p className="text-xs text-text-secondary mt-1 max-w-sm mx-auto">
                        {people.length === 0 ? (
                            <>Leads appear here once they are imported through <span className="font-mono text-[11px]">abm_intake</span>.</>
                        ) : testCount > 0 && !showTest ? (
                            <>Only schema-test leads are present, and those are hidden. Use the toggle above to see them.</>
                        ) : (
                            <>Try a different search or campaign.</>
                        )}
                    </p>
                </div>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="text-[10px] text-text-tertiary uppercase tracking-wider bg-surface-elevated/60">
                                <th className="text-left font-bold py-2.5 px-4">Person</th>
                                <th className="text-left font-bold py-2.5 px-4">Company</th>
                                <th className="text-left font-bold py-2.5 px-4">Reachable</th>
                                <th className="text-left font-bold py-2.5 px-4">8-day progress</th>
                                <th className="text-right font-bold py-2.5 px-4">Day</th>
                                <th className="text-left font-bold py-2.5 px-4">Stage</th>
                                <th className="text-left font-bold py-2.5 px-4">Reply</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {visible.map((p) => (
                                <tr key={p.id} className="hover:bg-surface-elevated transition-colors group">
                                    <td className="py-3 px-4">
                                        <div className="flex items-center gap-2">
                                            <span className="font-bold text-text-primary">{p.name}</span>
                                            <span className={`text-[9px] font-black px-1.5 py-0.5 rounded ${SCORE_STYLES[p.score] || SCORE_STYLES.COLD}`}>
                                                {p.score}
                                            </span>
                                            {isTestLead(p) && (
                                                <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                                                    TEST
                                                </span>
                                            )}
                                        </div>
                                        {p.designation && (
                                            <span className="block text-[11px] text-text-tertiary mt-0.5">{p.designation}</span>
                                        )}
                                    </td>
                                    <td className="py-3 px-4 text-text-secondary">
                                        {p.company || '—'}
                                        {p.target_area && (
                                            <span className="block text-[11px] text-text-tertiary">{p.target_area}</span>
                                        )}
                                    </td>
                                    <td className="py-3 px-4">
                                        {p.has_phone || p.has_email || p.has_linkedin ? (
                                            <span className="flex items-center gap-1.5 text-text-tertiary">
                                                {p.has_phone && <Phone className="w-3.5 h-3.5 text-emerald-500" aria-label="Phone" />}
                                                {p.has_email && <Mail className="w-3.5 h-3.5 text-blue-500" aria-label="Email" />}
                                                {p.has_linkedin && <Linkedin className="w-3.5 h-3.5 text-sky-600" aria-label="LinkedIn" />}
                                            </span>
                                        ) : (
                                            <span className="text-[11px] font-bold text-rose-500">unreachable</span>
                                        )}
                                    </td>
                                    <td className="py-3 px-4">
                                        <span className="flex items-center gap-1">
                                            {TOUCH_STEPS.map((s) => (
                                                <span
                                                    key={s.key}
                                                    title={`${s.label}: ${p.touches[s.key] ? 'sent' : 'not yet'}`}
                                                    className={`w-6 h-5 rounded-md text-[9px] font-black inline-flex items-center justify-center transition-colors ${
                                                        p.touches[s.key]
                                                            ? 'bg-gradient-to-br from-emerald-400 to-teal-500 text-white shadow-sm shadow-emerald-500/25'
                                                            : 'bg-surface-elevated text-text-tertiary border border-border'
                                                    }`}
                                                >
                                                    {s.short}
                                                </span>
                                            ))}
                                        </span>
                                    </td>
                                    <td className="py-3 px-4 text-right text-text-secondary tabular-nums">
                                        {p.day === null ? '—' : p.day > 8 ? (
                                            <span className="text-text-tertiary">{p.day}<span className="text-[10px]"> past</span></span>
                                        ) : p.day}
                                    </td>
                                    <td className="py-3 px-4">
                                        <span className={`text-[10px] font-black px-2 py-0.5 rounded ${STAGE_STYLES[p.stage] || STAGE_STYLES.new}`}>
                                            {STAGE_LABELS[p.stage] || p.stage}
                                        </span>
                                        {p.stopped && !p.replied_at && (
                                            <span className="block text-[10px] text-text-tertiary mt-0.5">stopped</span>
                                        )}
                                    </td>
                                    <td className="py-3 px-4 text-text-secondary text-xs">
                                        {p.replied_at ? (
                                            <span className={p.reply_intent === 'interested' ? 'font-bold text-emerald-600 dark:text-emerald-400' : ''}>
                                                {p.reply_intent || 'unknown'}
                                            </span>
                                        ) : '—'}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
