'use client';

import React from 'react';
import { Inbox, Building2 } from 'lucide-react';
import { isTestLead } from './AbmOutreachPanel';

/**
 * "Target accounts" — ABM leads rolled up by company.
 *
 * The companion to AbmOutreachPanel: this answers "which companies are we
 * working and how warm are they", that one answers "what has happened to each
 * person". Schema-test rows are hidden here too, for the same reason.
 */

export interface AbmAccount {
    company: string;
    target_area: string | null;
    industry: string | null;
    campaign: string | null;
    people: number;
    stage: string;
    score: string;
    day: number | null;
    personas: string[];
    touches: { li_invited: number; li_accepted: number; wa_sent: number; called: number };
    replied: number;
    reply_intent: string | null;
    live: number;
}

const SCORE_STYLES: Record<string, string> = {
    HOT: 'bg-rose-500 text-white',
    WARM: 'bg-amber-400 text-amber-950',
    COLD: 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-200',
};

const STAGE_LABELS: Record<string, string> = {
    new: 'New', contacted: 'Contacted', replied: 'Replied', called: 'Called',
    visit_booked: 'Visit booked', proposal: 'Proposal', closed_won: 'Won',
    closed_lost: 'Lost', dnc: 'Do not contact',
};

export default function AbmAccountsPanel({
    accounts,
    totalLeads,
}: {
    accounts: AbmAccount[];
    totalLeads: number;
}) {
    const visible = React.useMemo(() => accounts.filter((a) => !isTestLead(a)), [accounts]);
    const hidden = accounts.length - visible.length;

    return (
        <div className="bg-surface rounded-2xl border border-border overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-blue-400 to-sky-500 flex items-center justify-center shadow-sm shadow-blue-500/25">
                    <Building2 className="w-3.5 h-3.5 text-white" />
                </div>
                <h2 className="text-sm font-black text-text-primary mr-auto">Target accounts</h2>
                <span className="text-[11px] text-text-tertiary font-medium">
                    {totalLeads} {totalLeads === 1 ? 'contact' : 'contacts'} across {visible.length}{' '}
                    {visible.length === 1 ? 'company' : 'companies'}
                    {hidden > 0 && <span className="ml-1">({hidden} test hidden)</span>}
                </span>
            </div>

            {visible.length === 0 ? (
                <div className="p-10 text-center">
                    <Inbox className="w-7 h-7 text-text-tertiary mx-auto mb-2.5" />
                    <p className="text-sm font-bold text-text-primary">No target accounts yet</p>
                    <p className="text-xs text-text-secondary mt-1 max-w-sm mx-auto">
                        Companies appear once their people are imported through{' '}
                        <span className="font-mono text-[11px]">abm_intake</span>.
                    </p>
                </div>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="text-[10px] text-text-tertiary uppercase tracking-wider bg-surface-elevated/60">
                                <th className="text-left font-bold py-2.5 px-4">Account</th>
                                <th className="text-left font-bold py-2.5 px-4">Area</th>
                                <th className="text-left font-bold py-2.5 px-4">Score</th>
                                <th className="text-left font-bold py-2.5 px-4">Stage</th>
                                <th className="text-right font-bold py-2.5 px-4">Day</th>
                                <th className="text-right font-bold py-2.5 px-4">People</th>
                                <th className="text-left font-bold py-2.5 px-4">Touches</th>
                                <th className="text-left font-bold py-2.5 px-4">Reply</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {visible.map((a) => (
                                <tr key={a.company} className="hover:bg-surface-elevated transition-colors">
                                    <td className="py-3 px-4">
                                        <span className="font-bold text-text-primary">{a.company}</span>
                                        {a.industry && (
                                            <span className="block text-[11px] text-text-tertiary">{a.industry}</span>
                                        )}
                                    </td>
                                    <td className="py-3 px-4 text-text-secondary">{a.target_area || '—'}</td>
                                    <td className="py-3 px-4">
                                        <span className={`text-[10px] font-black px-2 py-0.5 rounded ${SCORE_STYLES[a.score] || SCORE_STYLES.COLD}`}>
                                            {a.score}
                                        </span>
                                    </td>
                                    <td className="py-3 px-4 text-text-secondary">{STAGE_LABELS[a.stage] || a.stage}</td>
                                    <td className="py-3 px-4 text-right text-text-secondary tabular-nums">
                                        {a.day === null ? '—' : a.day > 8 ? `${a.day} past` : a.day}
                                    </td>
                                    <td className="py-3 px-4 text-right text-text-secondary tabular-nums">{a.people}</td>
                                    <td className="py-3 px-4 text-[11px] text-text-secondary whitespace-nowrap font-mono">
                                        {`in ${a.touches.li_accepted}/${a.touches.li_invited} · wa ${a.touches.wa_sent} · ☎ ${a.touches.called}`}
                                    </td>
                                    <td className="py-3 px-4 text-text-secondary text-xs">
                                        {a.replied === 0 ? '—' : (
                                            <span className={a.reply_intent === 'interested' ? 'font-bold text-emerald-600 dark:text-emerald-400' : ''}>
                                                {a.reply_intent || 'unknown'}
                                            </span>
                                        )}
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
