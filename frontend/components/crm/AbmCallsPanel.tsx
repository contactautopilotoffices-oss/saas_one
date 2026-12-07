'use client';

import React from 'react';
import { PhoneCall, Phone, Clock, UserRound, CalendarClock, TriangleAlert, Check, CheckCheck, Loader2 } from 'lucide-react';
import { CALL_OUTCOMES, CALL_WINDOW, type CallOutcome } from '@/frontend/lib/crm/abmCadence';
import type { AbmPerson } from './AbmOutreachPanel';
import { isTestLead } from './AbmOutreachPanel';

/**
 * Calls to make: the one part of the cadence a person is accountable for.
 *
 * Three groups, in the order they need acting on:
 *   due      a reply (call today) or a HOT lead on day 4 or 5
 *   upcoming HOT leads whose window has not opened, so nobody is surprised
 *   missed   HOT leads whose window closed with no call logged
 *
 * Every row names its owner, the BD person who launched the campaign, because
 * "someone should call" is how calls do not get made. The same person is sent
 * a notification by the hourly job; this panel is where they act on it.
 *
 * Logging the outcome is the only thing that clears a row. That is on
 * purpose: the alert is closed by the call being recorded, not by time.
 */

function callHref(phone: string | null | undefined): string | undefined {
    if (!phone) return undefined;
    const digits = phone.replace(/[^0-9+]/g, '');
    return `tel:${digits.startsWith('+') ? digits : `+${digits}`}`;
}

function prettyPhone(phone: string | null | undefined): string {
    if (!phone) return '';
    const d = phone.replace(/[^0-9]/g, '');
    if (d.length === 12 && d.startsWith('91')) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
    return phone;
}

function OwnerTag({ p }: { p: AbmPerson }) {
    if (p.owned_by_me) {
        return (
            <span className="inline-flex items-center gap-1 text-[11px] font-black px-2 py-0.5 rounded bg-orange-600 text-white">
                <UserRound className="w-3 h-3" /> Yours
            </span>
        );
    }
    return (
        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded border border-border bg-surface text-text-primary">
            <UserRound className="w-3 h-3 text-text-secondary" />
            {p.owner_name || 'Unassigned: any CRM admin'}
        </span>
    );
}

function LogCall({ id, onLogged }: { id: string; onLogged: () => void }) {
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    const submit = async (outcome: CallOutcome) => {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/crm/abm/leads/${id}/called`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ outcome }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(body?.error || `Could not log the call (${res.status})`);
            } else {
                onLogged();
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not log the call');
        } finally {
            setBusy(false);
        }
    };

    return (
        <span className="inline-flex flex-col items-end gap-1">
            <span className="relative inline-flex">
                <select
                    aria-label="Log call outcome"
                    disabled={busy}
                    value=""
                    onChange={(e) => { if (e.target.value) submit(e.target.value as CallOutcome); }}
                    className="appearance-none pl-8 pr-3 py-1.5 text-xs font-bold rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900 border border-transparent cursor-pointer disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500"
                >
                    <option value="">Log call…</option>
                    {CALL_OUTCOMES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-white dark:text-slate-900">
                    {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                </span>
            </span>
            {error && <span className="text-[11px] font-bold text-rose-600 dark:text-rose-400">{error}</span>}
        </span>
    );
}

export default function AbmCallsPanel({
    people,
    onLogged,
    highlightId,
}: {
    people: AbmPerson[];
    onLogged: () => void;
    highlightId?: string | null;
}) {
    const [mineOnly, setMineOnly] = React.useState(false);

    const real = React.useMemo(() => people.filter((p) => !isTestLead(p)), [people]);
    const scoped = mineOnly ? real.filter((p) => p.owned_by_me) : real;

    const due = scoped
        .filter((p) => p.call?.state === 'due')
        .sort((a, b) => {
            // Replies first, then whoever has the least time left.
            const ar = a.call?.state === 'due' && a.call.reason === 'replied' ? 0 : 1;
            const br = b.call?.state === 'due' && b.call.reason === 'replied' ? 0 : 1;
            if (ar !== br) return ar - br;
            const al = a.call?.state === 'due' ? a.call.daysLeft ?? 0 : 0;
            const bl = b.call?.state === 'due' ? b.call.daysLeft ?? 0 : 0;
            return al - bl;
        });
    const upcoming = scoped.filter((p) => p.call?.state === 'upcoming');
    // Called today, so the team can see the ticks going up rather than rows
    // merely vanishing when someone does the work.
    const doneToday = scoped.filter(
        (p) => p.call?.state === 'done' && (p.called_at || '').slice(0, 10) === new Date().toISOString().slice(0, 10)
    );
    const missed = scoped.filter((p) => p.call?.state === 'missed');
    const anyMine = real.some((p) => p.owned_by_me && p.call && p.call.state !== 'done');

    const nothing = due.length === 0 && upcoming.length === 0 && missed.length === 0 && doneToday.length === 0;

    return (
        <section
            aria-labelledby="abm-calls-title"
            className={`rounded-2xl overflow-hidden border-2 ${
                due.length > 0
                    ? 'border-orange-400 dark:border-orange-600 bg-gradient-to-br from-amber-50 to-orange-50 dark:from-amber-950/30 dark:to-orange-950/20'
                    : 'border-border bg-surface'
            }`}
        >
            <div className="px-5 py-4 flex flex-wrap items-center gap-3">
                <span className={`relative w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-lg ${
                    due.length > 0
                        ? 'bg-gradient-to-br from-amber-500 to-orange-600 shadow-orange-500/40'
                        : 'bg-gradient-to-br from-slate-400 to-slate-600 shadow-slate-500/20'
                }`}>
                    <PhoneCall className="w-5 h-5 text-white" />
                    {due.length > 0 && (
                        <span className="absolute -top-1 -right-1 flex h-3 w-3" aria-hidden="true">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-orange-500 opacity-75 motion-reduce:animate-none" />
                            <span className="relative inline-flex rounded-full h-3 w-3 bg-orange-600 ring-2 ring-white dark:ring-slate-900" />
                        </span>
                    )}
                </span>
                <div className="mr-auto min-w-0">
                    <h2 id="abm-calls-title" className="text-base font-black text-text-primary leading-tight">
                        {due.length > 0
                            ? `Calls to make: ${due.length} due now`
                            : 'Calls to make'}
                    </h2>
                    <p className="text-xs text-text-primary mt-0.5">
                        Replies are called the same day. HOT leads are called on day {CALL_WINDOW.from} or {CALL_WINDOW.to}. The
                        owner is notified, and logging the call is what clears the row.
                    </p>
                </div>
                {anyMine && (
                    <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-xs font-bold" role="group" aria-label="Whose calls">
                        <button
                            type="button"
                            onClick={() => setMineOnly(false)}
                            aria-pressed={!mineOnly}
                            className={`px-2.5 py-1 rounded-md transition-colors ${!mineOnly ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-text-primary'}`}
                        >
                            Everyone
                        </button>
                        <button
                            type="button"
                            onClick={() => setMineOnly(true)}
                            aria-pressed={mineOnly}
                            className={`px-2.5 py-1 rounded-md transition-colors ${mineOnly ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-text-primary'}`}
                        >
                            Mine
                        </button>
                    </div>
                )}
            </div>

            {nothing && (
                <div className="px-5 pb-5">
                    <div className="rounded-xl border border-dashed border-border px-4 py-5 text-center">
                        <p className="text-sm font-bold text-text-primary">No calls owed right now</p>
                        <p className="text-xs text-text-primary mt-1 max-w-md mx-auto">
                            A lead appears here the moment they reply, or when a HOT lead reaches day {CALL_WINDOW.from}.
                            WARM and COLD leads are never put on the call list unless they reply.
                        </p>
                    </div>
                </div>
            )}

            {due.length > 0 && (
                <ul className="border-t border-orange-200 dark:border-orange-900/60 divide-y divide-orange-200/80 dark:divide-orange-900/50">
                    {due.map((p) => {
                        const replied = p.call?.state === 'due' && p.call.reason === 'replied';
                        const daysLeft = p.call?.state === 'due' ? p.call.daysLeft : null;
                        return (
                            <li
                                key={p.id}
                                id={`abm-call-${p.id}`}
                                className={`px-5 py-3.5 flex flex-wrap items-center gap-x-4 gap-y-2 ${
                                    highlightId === p.id ? 'bg-orange-100 dark:bg-orange-900/30' : ''
                                }`}
                            >
                                <span className={`text-[11px] font-black px-2 py-1 rounded-md shrink-0 ${
                                    replied ? 'bg-emerald-600 text-white' : daysLeft === 0 ? 'bg-rose-600 text-white' : 'bg-orange-600 text-white'
                                }`}>
                                    {replied ? 'REPLIED · CALL TODAY' : daysLeft === 0 ? 'LAST DAY TO CALL' : `CALL WINDOW · DAY ${p.day}`}
                                </span>

                                <div className="min-w-0 mr-auto">
                                    <p className="text-sm font-black text-text-primary leading-tight">
                                        {p.name}
                                        {p.score === 'HOT' && (
                                            <span className="ml-2 align-middle text-[10px] font-black px-1.5 py-0.5 rounded bg-rose-500 text-white">HOT</span>
                                        )}
                                    </p>
                                    <p className="text-xs text-text-primary mt-0.5">
                                        {[p.designation, p.company].filter(Boolean).join(' at ') || 'No company on record'}
                                        {p.campaign ? ` · ${p.campaign}` : ''}
                                    </p>
                                </div>

                                <OwnerTag p={p} />

                                <a
                                    href={callHref(p.phone)}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-br from-amber-500 to-orange-600 text-white text-sm font-black tabular-nums shadow-md shadow-orange-500/30 hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-500 focus-visible:ring-offset-2"
                                >
                                    <Phone className="w-3.5 h-3.5" />
                                    {prettyPhone(p.phone)}
                                </a>

                                <LogCall id={p.id} onLogged={onLogged} />
                            </li>
                        );
                    })}
                </ul>
            )}

            {doneToday.length > 0 && (
                <div className={`px-5 py-3.5 ${due.length > 0 ? 'border-t border-orange-200 dark:border-orange-900/60' : ''}`}>
                    <h3 className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-widest text-emerald-700 dark:text-emerald-400">
                        <CheckCheck className="w-3.5 h-3.5" /> Called today · {doneToday.length}
                    </h3>
                    <ul className="mt-2 space-y-1.5">
                        {doneToday.map((p) => (
                            <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-primary">
                                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                                    <Check className="w-3.5 h-3.5" />
                                </span>
                                <span className="font-bold">{p.name}</span>
                                <span>{p.company}</span>
                                {p.call_outcome && (
                                    <span className="text-text-secondary">
                                        {CALL_OUTCOMES.find((o) => o.value === p.call_outcome)?.label || p.call_outcome}
                                    </span>
                                )}
                                <span className="ml-auto inline-flex items-center gap-1 font-bold">
                                    <UserRound className="w-3 h-3 text-text-secondary" />
                                    {p.called_by_name || 'logged'}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            {(missed.length > 0 || upcoming.length > 0) && (
                <div className={`grid sm:grid-cols-2 gap-4 p-5 ${due.length > 0 ? 'border-t border-orange-200 dark:border-orange-900/60' : 'pt-0'}`}>
                    {missed.length > 0 && (
                        <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/20 p-4">
                            <h3 className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-widest text-rose-800 dark:text-rose-300">
                                <TriangleAlert className="w-3.5 h-3.5" /> Missed the call window · {missed.length}
                            </h3>
                            <ul className="mt-2.5 space-y-2">
                                {missed.map((p) => (
                                    <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-primary">
                                        <span className="font-bold">{p.name}</span>
                                        <span>{p.company}</span>
                                        <span className="tabular-nums">day {p.day}</span>
                                        <span className="ml-auto flex items-center gap-2">
                                            <OwnerTag p={p} />
                                            <LogCall id={p.id} onLogged={onLogged} />
                                        </span>
                                    </li>
                                ))}
                            </ul>
                            <p className="text-[11px] text-text-primary mt-3">
                                Still worth a call. Log it and the row clears.
                            </p>
                        </div>
                    )}

                    {upcoming.length > 0 && (
                        <div className="rounded-xl border border-border bg-surface p-4">
                            <h3 className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-widest text-text-secondary">
                                <CalendarClock className="w-3.5 h-3.5" /> Coming up · {upcoming.length}
                            </h3>
                            <ul className="mt-2.5 space-y-2">
                                {upcoming.map((p) => (
                                    <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-primary">
                                        <span className="font-bold">{p.name}</span>
                                        <span>{p.company}</span>
                                        <span className="inline-flex items-center gap-1 text-text-secondary">
                                            <Clock className="w-3 h-3" />
                                            {p.call?.state === 'upcoming' && p.call.opensInDays === 1
                                                ? 'call window opens tomorrow'
                                                : `call window opens in ${p.call?.state === 'upcoming' ? p.call.opensInDays : ''} days`}
                                        </span>
                                        <span className="ml-auto"><OwnerTag p={p} /></span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}
