'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'framer-motion';
import { LogOut, X } from 'lucide-react';
import PanelToggle from '@/frontend/components/ui/PanelToggle';
import {
    PERSONAL_LABELS, SHELL_ICON_CLASS, SHELL_SECTION_HEADING, SHELL_SECTIONS, SHELL_TILE_LOOKS,
    shellItemClass, shellLabelClass, type ShellGroupId, type ShellSectionId,
} from './shellLook';

/**
 * The one sidebar every login gets (owner 2026-11-30). Callers pass only WHAT is in it (caption, quick actions, items,
 * account links); how it looks is fixed here.
 * Owner 2026-12-01: it looks exactly like the Super Admin console's sidebar did: centred Autopilot logo and console
 * name, "Quick Actions" tiles (solid primary, emerald, slate), then the CORE OPERATIONS / MANAGEMENT HUB / SYSTEM &
 * PERSONAL sections with the solid primary pill on the active row, and the user and Sign Out at the bottom.
 * It works with links (shared layout) and with tab callbacks (consoles that switch tabs in place), and keeps each
 * caller's own visibility rules (an item can be wrapped, e.g. in CapabilityWrapper, or render itself, e.g.
 * PettyCashNavLink, which decides on its own whether to show).
 */

type IconType = React.ComponentType<{ className?: string }>;

export interface ShellNavItem {
    id: string;
    label: string;
    /** Decides the section (and the order inside it); see SHELL_SECTIONS. */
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
    /** The row draws itself (it may also decide to show nothing). */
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
    /** Console name under the logo, e.g. "Tech Console". */
    caption: string;
    /** Up to three tiles: the first is the role's main action (solid), then emerald, then slate. */
    quickActions?: ShellAction[];
    items: ShellNavItem[];
    /** Settings, Profile, Feedback / Bug, Help: the end of the SYSTEM & PERSONAL section. */
    accountItems?: Array<Omit<ShellNavItem, 'group'>>;
    /** A console's own name for a section, e.g. HR's "HR Operations" instead of "Core Operations". */
    sectionLabels?: Partial<Record<ShellSectionId, string>>;
    user: { name: string; detail?: string; photoUrl?: string };
    /** Set false where the user is not shown (the Super Admin console, BD Super Admin's CRM top bar). */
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
    caption, quickActions = [], items, accountItems = [], sectionLabels = {}, user, showUser = true, onSignOut,
    collapsed, onToggleCollapsed, mobileOpen, onMobileClose, ariaLabel = 'Main', zClass = 'z-50',
}: AppSidebarProps) {
    // The rail is desktop only: in the phone drawer the full menu always shows.
    const rail = collapsed;
    const hideInRail = rail ? 'lg:hidden' : '';
    const close = () => onMobileClose();

    const sections = useMemo(() => SHELL_SECTIONS.map(section => {
        const rows: Array<Omit<ShellNavItem, 'group'>> = section.id === 'personal'
            ? [...items.filter(i => PERSONAL_LABELS.has(i.label)), ...accountItems]
            : section.groups.flatMap(g => items.filter(i => i.group === g && !PERSONAL_LABELS.has(i.label)));
        return { ...section, label: sectionLabels[section.id] || section.label, rows };
    }).filter(s => s.rows.length > 0), [items, accountItems, sectionLabels]);

    const initial = (user.name || 'U').trim()[0]?.toUpperCase() || 'U';

    return (
        <>
            <AnimatePresence>
                {mobileOpen && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
                        className={`fixed inset-0 ${zClass} bg-black/50 lg:hidden`} onClick={close} />
                )}
            </AnimatePresence>

            <aside aria-label={ariaLabel}
                className={`fixed inset-y-0 left-0 ${zClass} flex h-dvh w-72 flex-col overflow-hidden border-r border-border bg-white dark:bg-sidebar transition-all duration-300
                    ${rail ? 'lg:w-20' : 'lg:w-72'}
                    ${mobileOpen ? 'translate-x-0 opacity-100' : '-translate-x-full opacity-0 lg:translate-x-0 lg:opacity-100'}`}>

                {/* Mobile close button */}
                <button type="button" onClick={close} aria-label="Close menu" className="absolute top-4 right-4 lg:hidden p-2 rounded-lg hover:bg-surface-elevated transition-colors">
                    <X className="w-5 h-5 text-text-secondary" />
                </button>

                {/* Logo + console name */}
                <div className={`relative p-4 lg:p-5 pb-2 flex-shrink-0 ${rail ? 'lg:px-2' : ''}`}>
                    <PanelToggle collapsed={rail} onToggle={onToggleCollapsed} label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
                        className={`hidden lg:inline-flex ${rail ? 'lg:mx-auto lg:mb-2 lg:flex' : 'lg:absolute lg:right-3 lg:top-3'}`} />
                    <div className={`flex flex-col items-center gap-1 mb-3 ${hideInRail}`}>
                        <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-10 w-auto object-contain" />
                        <p className="text-[10px] text-text-tertiary font-black uppercase tracking-[0.2em]">{caption}</p>
                    </div>
                    {rail && (
                        <div className="hidden lg:flex lg:justify-center mb-2" title={`Autopilot · ${caption}`}>
                            {/* The project's Autopilot logo, scaled to the rail (owner 2026-11-30: no other mark) */}
                            <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-auto w-14 object-contain" />
                        </div>
                    )}
                </div>

                <nav className={`flex-1 px-4 overflow-y-auto overflow-x-hidden min-h-0 custom-scrollbar ${rail ? 'lg:px-3' : ''}`}>
                    {/* Quick Actions */}
                    {quickActions.length > 0 && (
                        <div className="mb-8">
                            <p className={`text-[10px] font-black text-slate-500 uppercase tracking-widest px-6 mb-4 flex items-center gap-2 ${hideInRail}`}>
                                <span className="w-1.5 h-1.5 bg-primary rounded-full animate-pulse" />
                                Quick Actions
                            </p>
                            <div className={`px-4 grid grid-cols-3 gap-2.5 ${rail ? 'lg:px-0 lg:grid-cols-1 lg:[&>*:not(:first-child)]:hidden' : ''}`}>
                                {quickActions.slice(0, 3).map((a, i) => {
                                    const Icon = a.icon;
                                    const look = SHELL_TILE_LOOKS[i] || SHELL_TILE_LOOKS[2];
                                    const className = `w-full flex flex-col items-center justify-center gap-1.5 p-2.5 rounded-xl transition-all border min-h-[64px] cursor-pointer group ${look.tile}`;
                                    const body = (
                                        <>
                                            <div className={`w-7 h-7 rounded-lg flex items-center justify-center group-hover:scale-110 transition-transform ${look.icon}`}>
                                                <Icon className="w-4 h-4" />
                                            </div>
                                            <span className={`text-[10px] font-black uppercase tracking-tight text-center leading-tight max-w-full truncate ${hideInRail}`}>{a.label}</span>
                                        </>
                                    );
                                    return a.href
                                        ? <Link key={a.id} href={a.href} title={a.title || a.label} onClick={() => { a.onSelect?.(); close(); }} className={className}>{body}</Link>
                                        : <button key={a.id} type="button" title={a.title || a.label} onClick={() => { a.onSelect?.(); close(); }} className={className}>{body}</button>;
                                })}
                            </div>
                        </div>
                    )}

                    {/* Core Operations / Management Hub / System & Personal */}
                    {sections.map((section, si) => (
                        <div key={section.id} className="mb-6">
                            <p className={`${SHELL_SECTION_HEADING} ${hideInRail}`}>
                                <span className="w-0.5 h-3 bg-primary rounded-full" />
                                {section.label}
                            </p>
                            {rail && si > 0 && <div className="hidden lg:block mx-2 mb-3 h-px bg-border" />}
                            <div className="space-y-1">
                                {section.rows.map(item => <Row key={item.id} item={item} rail={rail} onNavigate={close} />)}
                            </div>
                        </div>
                    ))}
                </nav>

                {/* User + Sign Out */}
                <div className={`pt-3 border-t border-border px-4 pb-6 flex-shrink-0 bg-white dark:bg-sidebar ${rail ? 'lg:px-2' : ''}`}>
                    {showUser && (
                        <div className={`flex items-center gap-2 px-1 mb-2 ${rail ? 'lg:justify-center lg:px-0' : ''}`} title={rail ? user.name : undefined}>
                            {user.photoUrl
                                ? <img src={user.photoUrl} alt="" className="w-8 h-8 shrink-0 rounded-full object-cover" />
                                : <div className="w-8 h-8 shrink-0 bg-primary rounded-full flex items-center justify-center text-text-inverse font-bold text-xs">{initial}</div>}
                            <div className={`flex flex-col overflow-hidden ${hideInRail}`}>
                                <span className="font-display font-semibold text-xs text-text-primary truncate">{user.name}</span>
                                {user.detail && <span className="text-[9px] text-text-tertiary truncate font-body font-medium">{user.detail}</span>}
                            </div>
                        </div>
                    )}
                    <button type="button" onClick={onSignOut} title={rail ? 'Sign Out' : undefined}
                        className={`flex items-center gap-2 px-3 py-2 text-text-tertiary hover:text-red-400 hover:bg-red-500/10 rounded-lg w-full transition-smooth text-xs font-bold group ${rail ? 'lg:justify-center lg:px-0' : ''}`}>
                        <LogOut className="w-4 h-4 shrink-0 group-hover:translate-x-1 transition-transform" />
                        <span className={rail ? 'lg:sr-only' : ''}>Sign Out</span>
                    </button>
                </div>
            </aside>
        </>
    );
}
