'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, LogOut, Search, X } from 'lucide-react';
import PanelToggle from '@/frontend/components/ui/PanelToggle';
import { useStoredValue } from './useStoredValue';
import { SHELL_GROUPS, SHELL_ICON_CLASS, shellItemClass, shellLabelClass, type ShellGroupId } from './shellLook';

/**
 * The one sidebar every login gets (owner 2026-11-30). Callers pass only WHAT is in it (caption, quick actions, items,
 * account links); how it looks is fixed here: Autopilot logo + role caption, a row of up to three quick actions, a
 * "Find a module" filter, the items sorted into the fixed module groups (shellLook.ts), then Settings / Profile /
 * Feedback pinned at the bottom above the signed-in user. It works with links (shared layout) and with tab callbacks
 * (consoles that switch tabs in place), and keeps each caller's own visibility rules (an item can be wrapped, e.g. in
 * CapabilityWrapper, or render itself, e.g. PettyCashNavLink, which decides on its own whether to show).
 */

type IconType = React.ComponentType<{ className?: string }>;

export interface ShellNavItem {
    id: string;
    label: string;
    group: ShellGroupId;
    icon: IconType;
    href?: string;
    onSelect?: () => void;
    active?: boolean;
    /** Shown at the right end of the row (a count, a reminder dot). */
    badge?: React.ReactNode;
    beta?: boolean;
    /** Wraps the row, e.g. in a CapabilityWrapper that hides it for roles without access. */
    wrap?: (row: React.ReactElement) => React.ReactNode;
    /** The row draws itself (it may also decide to show nothing). `label` is still used by the module filter. */
    render?: (look: { rail: boolean; onNavigate: () => void }) => React.ReactNode;
}

export interface ShellAction {
    id: string;
    label: string;
    icon: IconType;
    href?: string;
    onSelect?: () => void;
    title?: string;
}

export interface AppSidebarProps {
    /** Role caption under the logo, e.g. "Tech console". */
    caption: string;
    /** Up to three. The first is the role's main action and is drawn solid. */
    quickActions?: ShellAction[];
    items: ShellNavItem[];
    /** Pinned under the modules: Settings, Profile, Feedback / Bug, Help. */
    accountItems?: Array<Omit<ShellNavItem, 'group'>>;
    user: { name: string; detail?: string; photoUrl?: string };
    /** Set false where another bar already shows the user (BD Super Admin's CRM top bar). */
    showUser?: boolean;
    onSignOut: () => void;
    /** Desktop icon rail. */
    collapsed: boolean;
    onToggleCollapsed: () => void;
    /** Phone / tablet drawer. */
    mobileOpen: boolean;
    onMobileClose: () => void;
    ariaLabel?: string;
    /** z-index classes for the drawer and its overlay (the consoles sit above their own headers). */
    zClass?: string;
}

const CLOSED_GROUPS_KEY = 'app-shell-closed-groups';

function initials(name: string) {
    return name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(p => p[0]).join('').toUpperCase() || 'U';
}

function Row({ item, rail, onNavigate }: { item: Omit<ShellNavItem, 'group'>; rail: boolean; onNavigate: () => void }) {
    if (item.render) return <>{item.render({ rail, onNavigate })}</>;
    const Icon = item.icon;
    const active = !!item.active;
    const inner = (
        <>
            <Icon className={SHELL_ICON_CLASS} />
            <span className={shellLabelClass(rail)}>{item.label}</span>
            {item.badge && <span className={rail ? 'lg:hidden' : ''}>{item.badge}</span>}
            {item.beta && (
                <span className={`inline-flex h-5 shrink-0 items-center rounded-full bg-amber-100 px-2 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-200 dark:bg-amber-900/40 dark:text-amber-300 dark:ring-amber-800/60 ${rail ? 'lg:hidden' : ''}`}>Beta</span>
            )}
        </>
    );
    const common = {
        title: rail ? item.label : undefined,
        'aria-current': active ? ('page' as const) : undefined,
        className: shellItemClass(active, rail),
    };
    const row = item.href
        ? <Link href={item.href} onClick={() => { item.onSelect?.(); onNavigate(); }} {...common}>{inner}</Link>
        : <button type="button" onClick={() => { item.onSelect?.(); onNavigate(); }} {...common}>{inner}</button>;
    return <>{item.wrap ? item.wrap(row) : row}</>;
}

export default function AppSidebar({
    caption, quickActions = [], items, accountItems = [], user, showUser = true, onSignOut,
    collapsed, onToggleCollapsed, mobileOpen, onMobileClose, ariaLabel = 'Main', zClass = 'z-50',
}: AppSidebarProps) {
    const [query, setQuery] = useState('');
    // Folded groups are remembered in this browser, for every console alike.
    const [closedRaw, writeClosed] = useStoredValue(CLOSED_GROUPS_KEY, '');
    const closed = useMemo(() => closedRaw.split(',').filter(Boolean) as ShellGroupId[], [closedRaw]);
    const toggleGroup = (id: ShellGroupId) => {
        writeClosed((closed.includes(id) ? closed.filter(g => g !== id) : [...closed, id]).join(','));
    };

    // The rail is desktop only: in the phone drawer the full menu always shows.
    const rail = collapsed;
    const q = query.trim().toLowerCase();
    const groups = useMemo(() => SHELL_GROUPS
        .map(g => ({ ...g, items: items.filter(i => i.group === g.id && (!q || i.label.toLowerCase().includes(q))) }))
        .filter(g => g.items.length > 0), [items, q]);
    const accountShown = accountItems.filter(i => !q || i.label.toLowerCase().includes(q));

    const close = () => onMobileClose();
    const hideInRail = rail ? 'lg:hidden' : '';

    return (
        <>
            <AnimatePresence>
                {mobileOpen && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
                        className={`fixed inset-0 ${zClass} bg-black/50 lg:hidden`} onClick={close} />
                )}
            </AnimatePresence>

            <aside aria-label={ariaLabel}
                className={`fixed inset-y-0 left-0 ${zClass} flex h-dvh w-72 flex-col overflow-hidden border-r border-border bg-sidebar font-body shadow-xl transition-[transform,width] duration-300 ease-in-out lg:shadow-none
                    ${rail ? 'lg:w-20' : 'lg:w-72'}
                    ${mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}>

                {/* Logo + role caption */}
                <div className={`relative shrink-0 px-4 pb-3 pt-4 ${rail ? 'lg:px-3' : ''}`}>
                    <button type="button" onClick={close} aria-label="Close menu" className="absolute right-3 top-3 rounded-lg p-1.5 text-text-tertiary hover:bg-muted lg:hidden">
                        <X className="h-5 w-5" />
                    </button>
                    <PanelToggle collapsed={rail} onToggle={onToggleCollapsed} label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
                        className={`hidden lg:inline-flex ${rail ? 'lg:mx-auto lg:mb-2 lg:flex' : 'lg:absolute lg:right-3 lg:top-3'}`} />
                    <div className={`flex flex-col items-center gap-1 ${hideInRail}`}>
                        <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-9 w-auto object-contain" />
                        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-text-tertiary">{caption}</p>
                    </div>
                    {rail && (
                        <div className="hidden lg:flex lg:justify-center" title={`Autopilot · ${caption}`}>
                            {/* The project's Autopilot logo, scaled to the rail (owner 2026-11-30: no other mark) */}
                            <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-auto w-14 object-contain" />
                        </div>
                    )}
                </div>

                {/* Quick actions: always the same spot; only the main one stays in the rail */}
                {quickActions.length > 0 && (
                    <div className={`shrink-0 px-4 pb-3 ${rail ? 'lg:px-3' : ''}`}>
                        <div className={`grid grid-cols-3 gap-2 ${rail ? 'lg:grid-cols-1 lg:[&>*:not(:first-child)]:hidden' : ''}`}>
                            {quickActions.slice(0, 3).map((a, i) => {
                                const Icon = a.icon;
                                const look = `flex h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-xl px-1 text-[11px] font-semibold transition-all active:scale-95 ${
                                    i === 0
                                        ? 'bg-primary text-text-inverse shadow-sm hover:brightness-110'
                                        : 'border border-border bg-surface text-text-secondary hover:border-primary/40 hover:text-text-primary'
                                }`;
                                const body = <><Icon className="h-4 w-4 shrink-0" /><span className={`max-w-full truncate leading-none ${hideInRail}`}>{a.label}</span></>;
                                return a.href
                                    ? <Link key={a.id} href={a.href} title={a.title || a.label} onClick={() => { a.onSelect?.(); close(); }} className={look}>{body}</Link>
                                    : <button key={a.id} type="button" title={a.title || a.label} onClick={() => { a.onSelect?.(); close(); }} className={look}>{body}</button>;
                            })}
                        </div>
                    </div>
                )}

                {/* Module filter */}
                <div className={`shrink-0 px-4 pb-2 ${hideInRail}`}>
                    <label className="flex h-9 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 text-text-tertiary focus-within:border-primary">
                        <Search className="h-4 w-4 shrink-0" />
                        <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Find a module"
                            aria-label="Find a module" className="min-w-0 flex-1 bg-transparent text-sm text-text-primary outline-none placeholder:text-text-tertiary" />
                        {query && <button type="button" onClick={() => setQuery('')} aria-label="Clear"><X className="h-3.5 w-3.5" /></button>}
                    </label>
                </div>

                {/* Modules, in the fixed groups */}
                <nav className={`custom-scrollbar touch-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden border-t border-border px-3 py-2 ${rail ? 'lg:px-3' : ''}`}>
                    {groups.length === 0 && accountShown.length === 0 && (
                        <p className="px-3 py-4 text-sm text-text-tertiary">No module matches “{query}”.</p>
                    )}
                    {groups.map((g, gi) => {
                        const holdsActive = g.items.some(i => i.active);
                        const open = !!q || holdsActive || !closed.includes(g.id);
                        return (
                            <div key={g.id} className={gi > 0 ? 'mt-1' : ''}>
                                <button type="button" onClick={() => toggleGroup(g.id)} aria-expanded={open}
                                    className={`flex w-full items-center gap-2 rounded-md px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-text-tertiary hover:text-text-secondary ${hideInRail}`}>
                                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${g.dot}`} />
                                    <span className="flex-1 text-left">{g.label}</span>
                                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? '' : '-rotate-90'}`} />
                                </button>
                                {rail && gi > 0 && <div className="mx-2 my-2 hidden h-px bg-border lg:block" />}
                                <div className={`space-y-0.5 ${open ? '' : rail ? 'hidden lg:block' : 'hidden'}`}>
                                    {g.items.map(item => <Row key={item.id} item={item} rail={rail} onNavigate={close} />)}
                                </div>
                            </div>
                        );
                    })}
                </nav>

                {/* Account: Settings, Profile, Feedback, always here */}
                {accountShown.length > 0 && (
                    <div className="shrink-0 space-y-0.5 border-t border-border px-3 py-2">
                        {accountShown.map(item => <Row key={item.id} item={item} rail={rail} onNavigate={close} />)}
                    </div>
                )}

                {/* Signed-in user + Sign out */}
                <div className="shrink-0 border-t border-border px-3 py-2.5">
                    <div className={`flex items-center gap-2.5 ${rail ? 'lg:flex-col lg:gap-2' : ''}`}>
                        {showUser && (
                            user.photoUrl
                                ? <img src={user.photoUrl} alt="" title={rail ? user.name : undefined} className="h-8 w-8 shrink-0 rounded-full border border-border object-cover" />
                                : <span title={rail ? user.name : undefined} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">{initials(user.name)}</span>
                        )}
                        <div className={`min-w-0 flex-1 ${hideInRail}`}>
                            {showUser && (
                                <>
                                    <p className="truncate font-display text-xs font-semibold text-text-primary">{user.name}</p>
                                    {user.detail && <p className="truncate text-[11px] text-text-tertiary">{user.detail}</p>}
                                </>
                            )}
                        </div>
                        <button type="button" onClick={onSignOut} aria-label="Sign out" title="Sign out"
                            className="flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold text-text-tertiary transition-colors hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/30">
                            <LogOut className="h-4 w-4" />
                            <span className={rail ? 'lg:sr-only' : 'sr-only sm:not-sr-only'}>Sign out</span>
                        </button>
                    </div>
                </div>
            </aside>
        </>
    );
}
