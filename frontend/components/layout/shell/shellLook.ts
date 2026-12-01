/**
 * Unified app shell (owner 2026-11-30): "the sidebar content should differ but the UI should be the same" for every
 * login. Owner 2026-12-01: "use this existing sidebar style UI, icons, feature names and create for all other roles":
 * every sidebar now looks like the Super Admin console's (OrgAdminDashboard before the shell): Quick Actions tiles,
 * then CORE OPERATIONS / MANAGEMENT HUB / SYSTEM & PERSONAL sections, solid primary pill on the active row.
 * Callers still tag each module with a group; the group decides its section and its order inside the section.
 */

export type ShellGroupId = 'home' | 'work' | 'ops' | 'util' | 'fin' | 'people' | 'insights' | 'admin';
export type ShellSectionId = 'core' | 'hub' | 'personal';

export const SHELL_SECTIONS: ReadonlyArray<{ id: ShellSectionId; label: string; groups: ShellGroupId[] }> = [
    // Same order as the Super Admin console: Dashboard, the org-wide views, then the daily work.
    { id: 'core', label: 'Core Operations', groups: ['home', 'insights', 'work'] },
    // Starts with Petty Cash / Property / User Management, like the Super Admin console's Management Hub.
    { id: 'hub', label: 'Management Hub', groups: ['fin', 'admin', 'people', 'ops', 'util'] },
    { id: 'personal', label: 'System & Personal', groups: [] },
];

/** Modules the Super Admin console listed under System & Personal, whatever group a console gives them. */
export const PERSONAL_LABELS = new Set(['Task Manager', 'AI Automation', 'AI Agent', 'HR & Grievances', 'My Grievances', 'Grievances', 'Grievances & Tickets']);

/** One sidebar row, the Super Admin console's. Links that render themselves (Petty Cash, Hiring requests) use it too. */
export function shellItemClass(active: boolean, rail = false): string {
    return [
        'w-full flex items-center gap-3 px-4 py-2.5 rounded-xl transition-all duration-200 font-bold text-sm text-left',
        rail ? 'lg:justify-center lg:px-0' : '',
        active ? 'bg-primary text-text-inverse shadow-sm' : 'text-text-secondary hover:bg-muted hover:text-text-primary',
    ].join(' ');
}

/** Label span inside a row: hidden (still read by screen readers) in the desktop icon rail. */
export function shellLabelClass(rail = false): string {
    return `min-w-0 flex-1 truncate ${rail ? 'lg:sr-only' : ''}`;
}

export const SHELL_ICON_CLASS = 'w-4 h-4 shrink-0';

/** Section heading: "| CORE OPERATIONS". */
export const SHELL_SECTION_HEADING = 'text-[10px] font-black text-slate-500 uppercase tracking-widest px-4 mb-3 flex items-center gap-2';

/** Quick-action tiles in order: New (solid primary), then emerald, then slate, as on the Super Admin console. */
export const SHELL_TILE_LOOKS = [
    {
        tile: 'bg-primary text-text-inverse border-primary shadow-sm hover:brightness-110',
        icon: 'bg-white/20 text-white',
    },
    {
        tile: 'bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border-emerald-300 shadow-2xs',
        icon: 'bg-emerald-200/80 text-emerald-800',
    },
    {
        tile: 'bg-slate-50 hover:bg-slate-100 text-slate-800 border-slate-200 shadow-2xs',
        icon: 'bg-slate-200 text-slate-700',
    },
] as const;
