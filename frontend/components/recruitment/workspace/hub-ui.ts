// Shared surfaces and stage colors for the recruitment hub.
//
// Revamp (owner 2026-11-30, after the reference reels): the hub's panels are plain white cards with a hairline and a
// soft shadow (no glass or blur), 20 px corners, teal as the one action colour. The stage colours stay.

export const GLASS = 'relative rounded-[20px] border border-border-subtle bg-surface shadow-[var(--w-shadow)]';
export const INK2 = 'text-text-secondary';
export const INK3 = 'text-text-tertiary';
export const H2 = 'm-0 font-display text-[17px] font-bold tracking-[-0.01em] text-text-primary';
export const ROW_HOVER = 'transition-colors hover:bg-surface-elevated';
export const TRACK = 'bg-border-subtle';
export const BTN = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-border bg-surface px-4 text-sm font-semibold text-text-primary transition-[background-color,transform,box-shadow] duration-200 hover:-translate-y-px hover:bg-surface-elevated active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0';
export const BTN_PRI = 'recruitment-primary inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-white transition-[background-color,transform,box-shadow] duration-200 hover:-translate-y-px active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-50';
/** The small uppercase label above a group of things. */
export const EYEBROW = 'text-[11px] font-semibold uppercase tracking-[.05em] text-text-secondary';

export const TONE = {
    v: 'bg-[#f0eaff] text-[#5b21b6] dark:bg-purple-900/40 dark:text-purple-200',
    b: 'bg-[#e8f8fc] text-[#0e6278] dark:bg-cyan-900/40 dark:text-cyan-200',
    p: 'bg-[#eaf2ff] text-[#1e40af] dark:bg-blue-900/40 dark:text-blue-200',
    a: 'bg-[#fef3c7] text-[#92400e] dark:bg-[rgba(245,158,11,.18)] dark:text-[#fcd34d]',
    c: 'bg-[#fee2e2] text-[#b91c1c] dark:bg-[rgba(239,68,68,.2)] dark:text-[#fca5a5]',
    g: 'bg-[#eaf8ef] text-[#166534] dark:bg-green-900/40 dark:text-green-200',
    o: 'bg-[#fff2e8] text-[#9a3412] dark:bg-orange-900/40 dark:text-orange-200',
} as const;
export type Tone = keyof typeof TONE;
export const ROTATE: Tone[] = ['v', 'b', 'p', 'a', 'c'];

/**
 * One reel palette colour per board column, in order, with a
 * text colour that reads on it at 4.5:1 or better.
 */
const STAGE_FILLS: Array<[string, string]> = [
    ['#20b7d6', '#082f49'], ['#3a80f6', '#111827'], ['#8055e8', '#ffffff'],
    ['#f5b81e', '#422006'], ['#f87214', '#431407'], ['#34c16b', '#052e16'], ['#b91c1c', '#ffffff'],
];
export const stageFill = (i: number) => STAGE_FILLS[i % STAGE_FILLS.length];

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(word => word[0] ?? '').join('').toUpperCase() || '?';

/**
 * Stage to stage (owner 2026-11-25): of the people who reached a column, the share who reached the next one. A person
 * reached every column up to the one they are in now (a rejected person, the one they were rejected in), so "reached"
 * is everyone in that column or a later one, rejected included. Null when nobody reached the earlier column.
 */
export function conversions(columns: string[], inRunning: number[], rejected: number[]): Array<{ from: string; to: string; pct: number | null }> {
    const here = columns.map((_, i) => (inRunning[i] ?? 0) + (rejected[i] ?? 0));
    const reached = here.map((_, i) => here.slice(i).reduce((n, c) => n + c, 0));
    return columns.slice(0, -1).map((from, i) => ({ from, to: columns[i + 1], pct: reached[i] ? Math.round((reached[i + 1] / reached[i]) * 100) : null }));
}
