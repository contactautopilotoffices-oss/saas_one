'use client';

import React from 'react';
import {
    Pause, Play, Square, Loader2, ChevronDown, CircleCheck, CircleDashed, CircleAlert,
    Clock, MinusCircle, PauseCircle, Linkedin, MessageCircle, Phone, X,
} from 'lucide-react';
import { STOP_REASONS, type PlanStep, type LeadHold } from '@/frontend/lib/crm/abmCadence';

/**
 * One prospect's progress through the 8-day cadence, and the controls to
 * pause, resume or stop them.
 *
 * The summary sits in the contacts table; the step list opens beneath the
 * row. Every number here comes from prospectPlan() on the server, which reads
 * the ABM database and Oppora's own per-person LinkedIn record.
 */

export interface ProspectPlan {
    day: number | null;
    hold: LeadHold;
    steps: PlanStep[];
    done: number;
    left: number;
}

const HOLD_CHIP: Record<NonNullable<LeadHold>, { label: string; cls: string }> = {
    paused: { label: 'Paused', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
    stopped: { label: 'Stopped', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200' },
    replied: { label: 'Replied', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' },
    ended: { label: 'Ended', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
};

const CHANNEL_ICON: Record<PlanStep['channel'], React.ElementType> = { linkedin: Linkedin, whatsapp: MessageCircle, call: Phone, system: Clock };

function StepIcon({ state }: { state: PlanStep['state'] }) {
    const cls = 'w-4 h-4 shrink-0 mt-0.5';
    if (state === 'done') return <CircleCheck className={`${cls} text-emerald-500`} />;
    if (state === 'due') return <Clock className={`${cls} text-blue-500`} />;
    if (state === 'held') return <PauseCircle className={`${cls} text-amber-500`} />;
    if (state === 'missed') return <CircleAlert className={`${cls} text-rose-500`} />;
    if (state === 'skipped') return <MinusCircle className={`${cls} text-text-secondary`} />;
    return <CircleDashed className={`${cls} text-text-secondary`} />;
}

const STATE_WORD: Record<PlanStep['state'], string> = {
    done: 'Done', due: 'Due', upcoming: 'Coming up', held: 'On hold', skipped: 'Not for them', missed: 'Missed',
};

/** The one-line summary and the buttons, for the table cell. */
export function ProspectSummary({
    plan, open, onToggle, onAction, busy,
}: {
    plan: ProspectPlan;
    open: boolean;
    onToggle: () => void;
    onAction: (a: 'pause' | 'resume' | 'stop') => void;
    busy: boolean;
}) {
    const chip = plan.hold ? HOLD_CHIP[plan.hold] : null;
    const canPause = !plan.hold && plan.day !== null;
    const canStop = plan.hold !== 'stopped';
    return (
        <div className="flex flex-col gap-1.5 min-w-56">
            <div className="flex flex-wrap items-center gap-1.5">
                {chip ? (
                    <span className={`text-[11px] font-black px-2 py-0.5 rounded ${chip.cls}`}>{chip.label}</span>
                ) : plan.day !== null ? (
                    <span className="text-[11px] font-black px-2 py-0.5 rounded bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200">
                        Day {Math.min(plan.day, 9)} of 8
                    </span>
                ) : null}
                <span className="text-xs text-text-primary">
                    <span className="font-bold">{plan.done}</span> done, <span className="font-bold">{plan.left}</span> left
                </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={onToggle} aria-expanded={open}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-border text-[11px] font-bold text-text-primary hover:bg-surface-elevated">
                    <ChevronDown className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} /> {open ? 'Hide' : 'Details'}
                </button>
                {plan.hold === 'paused' ? (
                    <button type="button" disabled={busy} onClick={() => onAction('resume')}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-emerald-300 dark:border-emerald-800 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-60">
                        {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />} Resume
                    </button>
                ) : canPause ? (
                    <button type="button" disabled={busy} onClick={() => onAction('pause')}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-amber-300 dark:border-amber-800 text-[11px] font-bold text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40 disabled:opacity-60">
                        {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Pause className="w-3 h-3" />} Pause
                    </button>
                ) : null}
                {canStop && (
                    <button type="button" disabled={busy} onClick={() => onAction('stop')}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-rose-300 dark:border-rose-800 text-[11px] font-bold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-60">
                        <Square className="w-3 h-3" /> Stop
                    </button>
                )}
            </div>
        </div>
    );
}

/** Every step, done and still to come, for the row that opens under a contact. */
export function ProspectSteps({ plan, holdNote, linkedinError }: { plan: ProspectPlan; holdNote: string | null; linkedinError: string | null }) {
    const done = plan.steps.filter((s) => s.state === 'done');
    const rest = plan.steps.filter((s) => s.state !== 'done');
    const group = (title: string, list: PlanStep[]) => (
        <div className="min-w-0">
            <h4 className="text-[11px] font-black uppercase tracking-widest text-text-secondary">{title}</h4>
            {list.length === 0 ? (
                <p className="text-xs text-text-secondary mt-2">Nothing yet.</p>
            ) : (
                <ul className="mt-2 space-y-2">
                    {list.map((s) => {
                        const Icon = CHANNEL_ICON[s.channel];
                        return (
                            <li key={s.key} className="flex gap-2">
                                <StepIcon state={s.state} />
                                <span className="min-w-0">
                                    <span className="flex flex-wrap items-center gap-1.5 text-sm font-bold text-text-primary leading-snug">
                                        <Icon className="w-3.5 h-3.5 text-text-secondary" />
                                        {s.title}
                                        <span className="text-[10px] font-bold text-text-secondary">Day {s.day}</span>
                                        {s.state !== 'done' && <span className="text-[10px] font-bold text-text-secondary">· {STATE_WORD[s.state]}</span>}
                                    </span>
                                    {s.note && <span className="block text-xs text-text-primary leading-relaxed">{s.note}</span>}
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
    return (
        <div className="px-5 py-4 bg-surface-elevated/50 space-y-3">
            {holdNote && (
                <p className="text-xs text-text-primary">
                    <span className="font-bold">{plan.hold === 'paused' ? 'Paused' : plan.hold === 'stopped' ? 'Stopped' : 'Ended'}:</span> {holdNote}
                    {plan.hold === 'paused' && ' WhatsApp and the call reminder are on hold. LinkedIn steps in Oppora keep their own schedule.'}
                </p>
            )}
            {linkedinError && <p className="text-xs text-amber-700 dark:text-amber-300">LinkedIn status could not be read from Oppora: {linkedinError}</p>}
            <div className="grid gap-5 md:grid-cols-2">
                {group(`Done (${done.length})`, done)}
                {group(`Still to happen or not for them (${rest.length})`, rest)}
            </div>
        </div>
    );
}

/** The popup that asks why before a pause or a stop. */
export function HoldDialog({
    action, name, hasLinkedin, busy, error, onCancel, onConfirm,
}: {
    action: 'pause' | 'stop';
    name: string;
    hasLinkedin: boolean;
    busy: boolean;
    error: string | null;
    onCancel: () => void;
    onConfirm: (reason: string, alsoLinkedin: boolean) => void;
}) {
    const [choice, setChoice] = React.useState<string>('');
    const [other, setOther] = React.useState('');
    const [alsoLinkedin, setAlsoLinkedin] = React.useState(false);

    React.useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onCancel(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [busy, onCancel]);

    const picked = STOP_REASONS.find((r) => r.value === choice);
    const reason = choice === 'other' ? other.trim() : picked ? `${picked.label}${other.trim() ? `. ${other.trim()}` : ''}` : other.trim();
    const needsReason = action === 'stop';
    const ready = !busy && (!needsReason || reason.length > 0) && !(choice === 'other' && !other.trim());

    return (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => !busy && onCancel()}>
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="hold-title"
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md rounded-2xl border border-border bg-surface p-5 shadow-xl"
            >
                <div className="flex items-start gap-3">
                    <div className="min-w-0 mr-auto">
                        <h3 id="hold-title" className="text-base font-black text-text-primary">
                            {action === 'pause' ? 'Pause' : 'Stop'} outreach to {name}
                        </h3>
                        <p className="text-xs text-text-primary mt-1 leading-relaxed">
                            {action === 'pause'
                                ? 'No more WhatsApp messages and no call reminders until you resume. Resuming picks up on the same day of the sequence.'
                                : 'No more WhatsApp messages or call reminders for this person, for good.'}
                        </p>
                    </div>
                    <button type="button" onClick={onCancel} disabled={busy} aria-label="Close" className="p-1 rounded-lg text-text-secondary hover:bg-surface-elevated">
                        <X className="w-4 h-4" />
                    </button>
                </div>

                <fieldset className="mt-4">
                    <legend className="text-xs font-bold text-text-primary">Why? {needsReason ? '' : <span className="font-normal text-text-secondary">(optional)</span>}</legend>
                    <div className="mt-2 grid gap-1.5">
                        {STOP_REASONS.map((r) => (
                            <label key={r.value} className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-sm cursor-pointer ${choice === r.value ? 'border-violet-400 bg-violet-50 dark:bg-violet-950/30' : 'border-border hover:bg-surface-elevated'} text-text-primary`}>
                                <input type="radio" name="hold-reason" value={r.value} checked={choice === r.value} onChange={() => setChoice(r.value)} className="accent-violet-600" />
                                {r.label}
                            </label>
                        ))}
                    </div>
                    <textarea
                        value={other}
                        onChange={(e) => setOther(e.target.value)}
                        rows={2}
                        maxLength={250}
                        placeholder={choice === 'other' ? 'Tell us what happened' : 'Add a note (optional)'}
                        className="mt-2 w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-violet-400"
                    />
                </fieldset>

                {action === 'stop' && hasLinkedin && (
                    <label className="mt-3 flex items-start gap-2 text-xs text-text-primary cursor-pointer">
                        <input type="checkbox" checked={alsoLinkedin} onChange={(e) => setAlsoLinkedin(e.target.checked)} className="mt-0.5 accent-rose-600" />
                        <span>
                            <span className="font-bold">Also stop LinkedIn.</span> Adds them to Oppora&apos;s do-not-contact list, so no more
                            LinkedIn steps go to them from any campaign. Only the Oppora app can undo this.
                        </span>
                    </label>
                )}
                {action === 'pause' && hasLinkedin && (
                    <p className="mt-3 text-xs text-text-secondary">
                        LinkedIn steps run in Oppora, which cannot pause one person. If they reply on LinkedIn, Oppora stops on its own.
                    </p>
                )}

                {error && <p className="mt-3 text-xs font-bold text-rose-600">{error}</p>}

                <div className="mt-4 flex justify-end gap-2">
                    <button type="button" onClick={onCancel} disabled={busy}
                        className="px-3.5 py-2 rounded-xl border border-border text-xs font-bold text-text-primary hover:bg-surface-elevated">
                        Cancel
                    </button>
                    <button type="button" disabled={!ready} onClick={() => onConfirm(reason, alsoLinkedin)}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black text-white disabled:opacity-50 ${action === 'pause' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-rose-600 hover:bg-rose-700'}`}>
                        {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        {action === 'pause' ? 'Pause' : 'Stop for good'}
                    </button>
                </div>
            </div>
        </div>
    );
}
