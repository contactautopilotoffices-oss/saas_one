/**
 * Unified app shell (owner 2026-11-30): "the sidebar content should differ but the UI should be the same" for every
 * login. Owner 2026-12-17 redesign (see the "Role sidebar mockups" canvas):
 *   - section headings by job (Overview, Work, Facilities, Utilities, Finance, People, Administration) that never fold,
 *   - related modules opened under one row (Electricity > Logger / Analytics, AI & Agents, Procurement, Meetings ...),
 *   - "Needs you" numbers, pinned pages, a jump-to search and the account rows behind the user's name,
 *   - type from Reimbursements / Petty Cash (Inter; 11 px / 800 caps headings, 13 px rows, 12 px / 900 buttons),
 *     colour from the app's primary (#708F96) and secondary (#AA895F). Filled rows use primary-dark (#5A737A) because
 *     white text on #708F96 is too faint at menu size.
 * Callers still tag each module with a group; the group decides its section.
 */

export type ShellGroupId = 'home' | 'work' | 'ops' | 'util' | 'fin' | 'people' | 'insights' | 'admin';
export type ShellSectionId = 'overview' | 'work' | 'facilities' | 'utilities' | 'finance' | 'people' | 'admin';

export const SHELL_SECTIONS: ReadonlyArray<{ id: ShellSectionId; label: string; groups: ShellGroupId[] }> = [
    { id: 'overview', label: 'Overview', groups: ['home', 'insights'] },
    { id: 'work', label: 'Work', groups: ['work'] },
    { id: 'facilities', label: 'Facilities', groups: ['ops'] },
    { id: 'utilities', label: 'Utilities', groups: ['util'] },
    { id: 'finance', label: 'Finance', groups: ['fin'] },
    { id: 'people', label: 'People', groups: ['people'] },
    { id: 'admin', label: 'Administration', groups: ['admin'] },
];

/** The reimbursements font stack, so the sidebar reads like the Reimbursements and Petty Cash modules. */
export const SHELL_FONT = "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

/** One sidebar row. Links that render themselves (Petty Cash, Hiring requests) use it too. */
export function shellItemClass(active: boolean, rail = false): string {
    return [
        'w-full flex items-center gap-2.5 px-3 min-h-10 py-2 rounded-full text-[13px] text-left transition-[background-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.985] motion-reduce:transition-none motion-reduce:active:scale-100',
        rail ? 'lg:justify-center lg:px-0' : '',
        active
            ? 'bg-primary-dark text-white font-bold shadow-[0_4px_12px_rgba(112,143,150,0.35)]'
            : 'text-slate-700 font-medium hover:bg-[#EDF2F3] hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/5 dark:hover:text-white',
    ].join(' ');
}

/** Label span inside a row: hidden (still read by screen readers) in the desktop icon rail. */
export function shellLabelClass(rail = false): string {
    return `min-w-0 flex-1 truncate ${rail ? 'lg:sr-only' : ''}`;
}

export const SHELL_ICON_CLASS = 'w-4 h-4 shrink-0';

/** Section heading: a short primary bar, then the name in 11 px / 800 caps (the Petty Cash field label). */
export const SHELL_SECTION_HEADING = 'text-[11px] font-extrabold uppercase tracking-[0.06em] text-slate-500 px-3 mb-1.5 flex items-center gap-2';

/** A "needs you" number on a row: secondary tint, readable dark secondary text; inverted on a filled row. */
export function shellCountClass(active: boolean): string {
    return `ml-auto inline-flex h-5 min-w-[22px] shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-extrabold ${
        active ? 'bg-white/20 text-white' : 'bg-[#F5EEE4] text-[#6E5536]'
    }`;
}
