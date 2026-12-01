/**
 * Unified app shell (owner 2026-11-30): "the sidebar content should differ but the UI should be the same" for every
 * login. One look for every sidebar row, and one fixed set of module groups so a module (Petty Cash, Requests, ...) is
 * always in the same place with the same colour dot, whichever role is signed in. See docs/UNIFIED_APP_SHELL_PLAN.md.
 */

export type ShellGroupId = 'home' | 'work' | 'ops' | 'util' | 'fin' | 'people' | 'insights' | 'admin';

/** Always shown in this order. A group with no visible items is not shown. */
export const SHELL_GROUPS: ReadonlyArray<{ id: ShellGroupId; label: string; dot: string }> = [
    { id: 'home', label: 'Home', dot: 'bg-slate-400' },
    { id: 'work', label: 'Work', dot: 'bg-sky-500' },
    { id: 'ops', label: 'Operations', dot: 'bg-teal-500' },
    { id: 'util', label: 'Utilities', dot: 'bg-amber-500' },
    { id: 'fin', label: 'Finance & Purchase', dot: 'bg-lime-600' },
    { id: 'people', label: 'People', dot: 'bg-violet-500' },
    { id: 'insights', label: 'Insights & AI', dot: 'bg-pink-500' },
    { id: 'admin', label: 'Admin', dot: 'bg-slate-600' },
];

/** One sidebar row. Links that render themselves (Petty Cash, Hiring requests) use the same strings.
 *  Owner 2026-12-01 ("sidebar UI is not good"): denser rows, a plain tint for the active row, muted icons. */
export function shellItemClass(active: boolean, rail = false): string {
    return [
        'group relative flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left font-body text-[13px] leading-none transition-colors',
        rail ? 'lg:justify-center lg:px-0' : '',
        active
            ? 'bg-primary/12 font-semibold text-primary [&>svg]:text-primary'
            : 'font-medium text-text-secondary hover:bg-muted hover:text-text-primary [&>svg]:text-text-tertiary hover:[&>svg]:text-text-secondary',
    ].join(' ');
}

/** Label span inside a row: hidden (still read by screen readers) in the desktop icon rail. */
export function shellLabelClass(rail = false): string {
    return `min-w-0 flex-1 truncate ${rail ? 'lg:sr-only' : ''}`;
}

export const SHELL_ICON_CLASS = 'h-4 w-4 shrink-0';
