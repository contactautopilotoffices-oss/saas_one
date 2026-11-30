'use client';

import React from 'react';

/**
 * A headline figure on the ABM tracker.
 *
 * Follows the gradient-card pattern already used elsewhere in the CRM
 * (BdSuperAdminDashboard, AIInsightsPanel): a tinted gradient surface, a solid
 * gradient chip holding the icon, and the number carrying the weight.
 */

export type TileTone = 'blue' | 'violet' | 'amber' | 'emerald';

const TONES: Record<TileTone, { surface: string; chip: string; ring: string }> = {
    blue: {
        surface: 'from-blue-50 to-sky-50 dark:from-blue-950/30 dark:to-sky-950/20 border-blue-200/50 dark:border-blue-800/30',
        chip: 'from-blue-400 to-sky-500 shadow-blue-500/30',
        ring: 'text-blue-600 dark:text-blue-300',
    },
    violet: {
        surface: 'from-violet-50 to-indigo-50 dark:from-violet-950/30 dark:to-indigo-950/20 border-violet-200/50 dark:border-violet-800/30',
        chip: 'from-violet-400 to-indigo-500 shadow-violet-500/30',
        ring: 'text-violet-600 dark:text-violet-300',
    },
    amber: {
        surface: 'from-amber-50 to-orange-50 dark:from-amber-950/30 dark:to-orange-950/20 border-amber-200/50 dark:border-amber-800/30',
        chip: 'from-amber-400 to-orange-500 shadow-amber-500/30',
        ring: 'text-amber-600 dark:text-amber-300',
    },
    emerald: {
        surface: 'from-emerald-50 to-teal-50 dark:from-emerald-950/30 dark:to-teal-950/20 border-emerald-200/50 dark:border-emerald-800/30',
        chip: 'from-emerald-400 to-teal-500 shadow-emerald-500/30',
        ring: 'text-emerald-600 dark:text-emerald-300',
    },
};

export default function AbmStatTile({
    icon: Icon,
    tone,
    value,
    label,
    hint,
}: {
    icon: React.ElementType;
    tone: TileTone;
    value: React.ReactNode;
    label: string;
    hint?: string;
}) {
    const t = TONES[tone];
    return (
        <div
            className={`relative overflow-hidden bg-gradient-to-br ${t.surface} rounded-2xl border p-5 transition-transform duration-200 hover:-translate-y-0.5`}
        >
            <div className="flex items-start gap-3.5">
                <div
                    className={`w-11 h-11 rounded-2xl bg-gradient-to-br ${t.chip} flex items-center justify-center shrink-0 shadow-lg`}
                >
                    <Icon className="w-5 h-5 text-white" />
                </div>
                <div className="min-w-0">
                    <p className="text-3xl font-black text-text-primary leading-none tracking-tight tabular-nums">
                        {value}
                    </p>
                    <p className="text-xs text-text-secondary font-bold mt-1.5">{label}</p>
                    {hint && <p className="text-[11px] text-text-tertiary mt-0.5 truncate">{hint}</p>}
                </div>
            </div>
        </div>
    );
}
