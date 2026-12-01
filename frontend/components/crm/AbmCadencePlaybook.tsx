'use client';

import React from 'react';
import {
    Linkedin, MessageCircle, PhoneCall, Moon, ShieldCheck, Ban, Bot, UserRound,
    ChevronDown, BookOpen, CircleCheck,
} from 'lucide-react';
import {
    CADENCE_STEPS, CADENCE_RULES, HOW_TO_STEPS, type CadenceChannel, type CadenceStep,
} from '@/frontend/lib/crm/abmCadence';

/**
 * The playbook: what happens on each of the 8 days, who does it, the rules,
 * and how to use the tracker.
 *
 * Everything here renders from frontend/lib/crm/abmCadence.ts, the same file
 * the API and the call-alert cron read, so the instructions on screen describe
 * what the system really does rather than what someone once wrote down.
 *
 * Layout: a nine-column day ruler, because the cadence is a calendar and
 * reads fastest as one. The call step spans days 4 and 5 and is the only one
 * drawn in the warm colour: it is the single step a person is accountable
 * for, so it is the one the eye should land on.
 */

const CHANNEL: Record<CadenceChannel, { icon: React.ElementType; label: string; chip: string; text: string; tint: string }> = {
    linkedin: {
        icon: Linkedin, label: 'LinkedIn',
        chip: 'from-sky-500 to-blue-600 shadow-sky-500/30',
        text: 'text-sky-700 dark:text-sky-300',
        tint: 'bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-800/60',
    },
    whatsapp: {
        icon: MessageCircle, label: 'WhatsApp',
        chip: 'from-emerald-500 to-teal-600 shadow-emerald-500/30',
        text: 'text-emerald-700 dark:text-emerald-300',
        tint: 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60',
    },
    call: {
        icon: PhoneCall, label: 'Phone call',
        chip: 'from-amber-500 to-orange-600 shadow-orange-500/40',
        text: 'text-orange-700 dark:text-orange-300',
        tint: 'bg-amber-50 dark:bg-amber-950/30 border-amber-300 dark:border-amber-700',
    },
    system: {
        icon: Moon, label: 'System',
        chip: 'from-slate-500 to-slate-700 shadow-slate-500/30',
        text: 'text-slate-700 dark:text-slate-300',
        tint: 'bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700',
    },
};

const STORAGE_KEY = 'abm-playbook-open';

function OwnerPill({ step }: { step: CadenceStep }) {
    if (step.owner === 'you') {
        return (
            <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wide px-1.5 py-0.5 rounded bg-orange-600 text-white">
                <UserRound className="w-3 h-3" /> You
            </span>
        );
    }
    if (step.owner === 'automatic') {
        return (
            <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wide px-1.5 py-0.5 rounded bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900">
                <Bot className="w-3 h-3" /> Auto
            </span>
        );
    }
    return (
        <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wide px-1.5 py-0.5 rounded border border-slate-400 text-slate-700 dark:border-slate-500 dark:text-slate-200">
            By hand
        </span>
    );
}

export default function AbmCadencePlaybook() {
    const [open, setOpen] = React.useState(true);
    // The call step is selected first: it is the one people must not miss.
    const [selected, setSelected] = React.useState(3);

    React.useEffect(() => {
        try {
            if (window.localStorage.getItem(STORAGE_KEY) === '0') setOpen(false);
        } catch { /* storage unavailable: stay open */ }
    }, []);

    const toggle = () => {
        setOpen((v) => {
            try { window.localStorage.setItem(STORAGE_KEY, v ? '0' : '1'); } catch { /* ignore */ }
            return !v;
        });
    };

    const step = CADENCE_STEPS[selected];
    const sel = CHANNEL[step.channel];
    const musts = CADENCE_RULES.filter((r) => r.kind === 'must');
    const nevers = CADENCE_RULES.filter((r) => r.kind === 'never');

    return (
        <section className="bg-surface rounded-2xl border border-border overflow-hidden" aria-labelledby="abm-playbook-title">
            <button
                type="button"
                onClick={toggle}
                aria-expanded={open}
                className="w-full px-5 py-4 flex items-center gap-3 text-left hover:bg-surface-elevated/60 transition-colors"
            >
                <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shrink-0 shadow-md shadow-indigo-500/30">
                    <BookOpen className="w-4 h-4 text-white" />
                </span>
                <span className="mr-auto min-w-0">
                    <span id="abm-playbook-title" className="block text-sm font-black text-text-primary">
                        The 8-day playbook
                    </span>
                    <span className="block text-xs text-text-secondary mt-0.5">
                        What happens each day, who does it, and the rules everyone follows
                    </span>
                </span>
                <span className="text-xs font-bold text-text-secondary hidden sm:inline">{open ? 'Hide' : 'Show'}</span>
                <ChevronDown className={`w-4 h-4 text-text-secondary transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
            </button>

            {open && (
                <div className="border-t border-border">
                    {/* ---- Day ruler ---- */}
                    <div className="px-5 pt-5">
                        <ol className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-9 gap-2">
                            {CADENCE_STEPS.map((s, i) => {
                                const c = CHANNEL[s.channel];
                                const Icon = c.icon;
                                const active = i === selected;
                                const isCall = s.channel === 'call';
                                return (
                                    <React.Fragment key={s.day}>
                                        <li className={isCall ? 'col-span-2' : ''}>
                                            <button
                                                type="button"
                                                onClick={() => setSelected(i)}
                                                aria-pressed={active}
                                                className={`w-full h-full flex flex-col items-stretch justify-start text-left rounded-xl border p-3 transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                                                    active
                                                        ? `${c.tint} shadow-sm -translate-y-0.5`
                                                        : 'border-border bg-surface hover:bg-surface-elevated'
                                                } ${isCall ? 'ring-1 ring-amber-400/70 dark:ring-amber-600/70' : ''}`}
                                            >
                                                <span className="flex items-center justify-between gap-2">
                                                    <span className="text-[10px] font-black uppercase tracking-widest text-text-secondary">
                                                        Day
                                                    </span>
                                                    <span className={`w-6 h-6 rounded-lg bg-gradient-to-br ${c.chip} flex items-center justify-center shadow`}>
                                                        <Icon className="w-3.5 h-3.5 text-white" />
                                                    </span>
                                                </span>
                                                <span className="block text-2xl font-black text-text-primary leading-none tracking-tight tabular-nums mt-0.5">
                                                    {s.day}
                                                </span>
                                                <span className="block text-xs font-bold text-text-primary leading-snug mt-2">
                                                    {s.title}
                                                </span>
                                                <span className="block mt-2"><OwnerPill step={s} /></span>
                                            </button>
                                        </li>
                                        {/* Day 7 is deliberately quiet; show the gap rather than hide it. */}
                                        {s.day === '6' && (
                                            <li className="hidden lg:block">
                                                <div className="h-full rounded-xl border border-dashed border-border p-3">
                                                    <span className="text-[10px] font-black uppercase tracking-widest text-text-secondary">Day</span>
                                                    <span className="block text-2xl font-black text-text-secondary/60 leading-none tracking-tight mt-0.5">7</span>
                                                    <span className="block text-xs text-text-secondary leading-snug mt-2">Quiet day. Nothing is sent.</span>
                                                </div>
                                            </li>
                                        )}
                                    </React.Fragment>
                                );
                            })}
                        </ol>

                        {/* ---- Selected step detail ---- */}
                        <div className={`mt-3 rounded-xl border p-4 flex gap-3.5 ${sel.tint}`} aria-live="polite">
                            <span className={`w-10 h-10 rounded-xl bg-gradient-to-br ${sel.chip} flex items-center justify-center shrink-0 shadow-lg`}>
                                <sel.icon className="w-5 h-5 text-white" />
                            </span>
                            <div className="min-w-0">
                                <p className={`text-[11px] font-black uppercase tracking-widest ${sel.text}`}>
                                    Day {step.day} · {sel.label}
                                </p>
                                <p className="text-sm font-black text-text-primary mt-0.5">{step.title}</p>
                                <p className="text-sm text-text-primary mt-1 leading-relaxed">{step.detail}</p>
                                <p className="text-xs font-bold text-text-primary mt-2">
                                    Who does it: <span className="font-normal">{step.ownerNote}</span>
                                </p>
                            </div>
                        </div>

                        <p className="text-xs text-text-secondary mt-3">
                            A reply on any channel stops every later step for that person, immediately, and puts them at the
                            top of <span className="font-bold text-text-primary">Calls to make</span>.
                        </p>
                    </div>

                    {/* ---- How to use + rules ---- */}
                    <div className="grid lg:grid-cols-5 gap-5 p-5">
                        <div className="lg:col-span-2">
                            <h3 className="text-[11px] font-black uppercase tracking-widest text-text-secondary">
                                How to use this page
                            </h3>
                            <ol className="mt-3 space-y-3">
                                {HOW_TO_STEPS.map((h, i) => (
                                    <li key={h.title} className="flex gap-3">
                                        <span className="w-6 h-6 rounded-full bg-indigo-600 text-white text-xs font-black flex items-center justify-center shrink-0 tabular-nums">
                                            {i + 1}
                                        </span>
                                        <span className="min-w-0">
                                            <span className="block text-sm font-bold text-text-primary leading-snug">{h.title}</span>
                                            <span className="block text-xs text-text-primary leading-relaxed mt-0.5">{h.body}</span>
                                        </span>
                                    </li>
                                ))}
                            </ol>
                        </div>

                        <div className="lg:col-span-3 grid sm:grid-cols-2 gap-4">
                            <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/20 p-4">
                                <h3 className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-widest text-emerald-800 dark:text-emerald-300">
                                    <ShieldCheck className="w-3.5 h-3.5" /> You must
                                </h3>
                                <ul className="mt-3 space-y-3">
                                    {musts.map((r) => (
                                        <li key={r.title} className="flex gap-2">
                                            <CircleCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                                            <span>
                                                <span className="block text-sm font-bold text-text-primary leading-snug">{r.title}</span>
                                                <span className="block text-xs text-text-primary leading-relaxed mt-0.5">{r.body}</span>
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </div>

                            <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/20 p-4">
                                <h3 className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-widest text-rose-800 dark:text-rose-300">
                                    <Ban className="w-3.5 h-3.5" /> You must never
                                </h3>
                                <ul className="mt-3 space-y-3">
                                    {nevers.map((r) => (
                                        <li key={r.title} className="flex gap-2">
                                            <Ban className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                                            <span>
                                                <span className="block text-sm font-bold text-text-primary leading-snug">{r.title}</span>
                                                <span className="block text-xs text-text-primary leading-relaxed mt-0.5">{r.body}</span>
                                            </span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </section>
    );
}
