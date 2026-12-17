'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, ChevronRight, ChevronsUpDown, LogOut, Pin, Search, UserCircle, X } from 'lucide-react';
import PanelToggle from '@/frontend/components/ui/PanelToggle';
import { useAuth } from '@/frontend/context/AuthContext';
import { createClient } from '@/frontend/utils/supabase/client';
import {
    SHELL_FONT, SHELL_ICON_CLASS, SHELL_SECTION_HEADING, SHELL_SECTIONS,
    shellCountClass, shellItemClass, shellLabelClass, type ShellGroupId, type ShellSectionId,
} from './shellLook';
import { useStoredValue } from './useStoredValue';
import { NEEDS_HREF, countFor, useSidebarCounts } from './useSidebarCounts';

/**
 * The one sidebar every login gets (owner 2026-11-30). Callers pass only WHAT is in it (caption, quick actions, items,
 * account links); how it looks is fixed here. Owner 2026-12-17 redesign, from the "Role sidebar mockups" canvas:
 *   1. jump-to search over every page of the console,
 *   2. one main action (the first quick action) plus up to two icon shortcuts,
 *   3. "Needs you": rows with a live pending number, first thing after login,
 *   4. "Pinned": up to five pages the person picks, saved on their account (auth user_metadata.sidebar_pins),
 *      so a refresh, another tab or another device keeps them,
 *   5. section headings by job that never fold, with related modules opened under one row (ShellNavItem.family),
 *   6. Settings, Profile, Feedback and Sign out behind the user's name,
 *   7. rounded right corners, Inter type, primary and secondary colours (see shellLook).
 * It keeps each caller's own visibility rules: a row can be wrapped (e.g. in CapabilityWrapper) or draw itself
 * (e.g. PettyCashNavLink, which decides on its own whether to show).
 */

type IconType = React.ComponentType<{ className?: string }>;

export interface ShellNavItem {
    id: string;
    label: string;
    /** Decides the section; see SHELL_SECTIONS. */
    group: ShellGroupId;
    icon: IconType;
    href?: string;
    onSelect?: () => void;
    active?: boolean;
    /** Shown at the right end of the row when there is no number (e.g. "Coming soon"). */
    badge?: React.ReactNode;
    beta?: boolean;
    /** Related modules share one row that opens to show them, e.g. 'Electricity' for its Logger and Analytics. */
    family?: string;
    /** Icon of the family row (default: the first member's icon). */
    familyIcon?: IconType;
    /** Name inside its family, e.g. 'Logger' for 'Electricity Logger'. Search and Pinned keep the full label. */
    childLabel?: string;
    /** Pending items for this person. Above zero it shows on the row and in "Needs you". */
    count?: number;
    /** Live count source(s) from useSidebarCounts, e.g. 'tickets:mine' or 'pa:po_approval'. */
    countKey?: string | string[];
    /** Rows that draw themselves cannot be pinned; others can unless this is false. */
    pinnable?: boolean;
    /** Wraps the row, e.g. in a CapabilityWrapper that hides it for roles without access. */
    wrap?: (row: React.ReactElement) => React.ReactNode;
    /** The row draws itself (it may also decide to show nothing). */
    render?: (look: { rail: boolean; onNavigate: () => void; count: number }) => React.ReactNode;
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
    /** The first is the role's main action (a full button); up to two more show as icon shortcuts. */
    quickActions?: ShellAction[];
    items: ShellNavItem[];
    /** Settings, Profile, Feedback / Bug, Help: shown in the account menu behind the user's name. */
    accountItems?: Array<Omit<ShellNavItem, 'group'>>;
    /** A console's own name for a section; 'first' renames whichever section comes first (HR's "HR"). */
    sectionLabels?: Partial<Record<ShellSectionId | 'first', string>>;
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
    /** Key the pins are saved under (default: the caption), so each console keeps its own. */
    pinScope?: string;
}

const MAX_PINS = 5;

type MenuNode =
    | { kind: 'item'; item: ShellNavItem }
    | { kind: 'family'; name: string; icon: IconType; items: ShellNavItem[] };

function isPinnable(item: Omit<ShellNavItem, 'group'>): boolean {
    return item.pinnable ?? !item.render;
}

function Row({ item, rail, onNavigate, count, label, soft, pin }: {
    item: Omit<ShellNavItem, 'group'>;
    rail: boolean;
    onNavigate: () => void;
    count: number;
    label?: string;
    soft?: boolean;
    pin?: { pinned: boolean; toggle: () => void };
}) {
    if (item.render) return <>{item.render({ rail, onNavigate, count })}</>;
    const Icon = item.icon;
    const active = !!item.active;
    const text = label ?? item.label;
    const className = soft && active
        ? `${shellItemClass(false, rail)} !bg-[#EDF2F3] !text-[#3F5559] !font-bold`
        : shellItemClass(active, rail);
    const inner = (
        <>
            <span className="relative">
                <Icon className={`${SHELL_ICON_CLASS} ${active && !soft ? '' : 'text-[#708F96]'}`} />
                {rail && count > 0 && <span className="absolute -right-1.5 -top-1.5 hidden h-2 w-2 rounded-full bg-[#AA895F] ring-2 ring-white lg:block" />}
            </span>
            <span className={shellLabelClass(rail)}>{text}</span>
            {count > 0
                ? <span className={`${shellCountClass(active && !soft)} ${rail ? 'lg:hidden' : ''}`}>{count}</span>
                : item.badge && <span className={rail ? 'lg:hidden' : ''}>{item.badge}</span>}
            {item.beta && (
                <span className={`inline-flex h-5 shrink-0 items-center rounded-full bg-[#F5EEE4] px-2 text-[10px] font-extrabold uppercase tracking-wide text-[#6E5536] ${rail ? 'lg:hidden' : ''}`}>Beta</span>
            )}
        </>
    );
    const common = {
        title: rail ? text : undefined,
        'aria-current': active ? ('page' as const) : undefined,
        className: `${className} ${pin ? 'pr-9' : ''}`,
    };
    const link = item.href
        ? <Link href={item.href} onClick={() => { item.onSelect?.(); onNavigate(); }} {...common}>{inner}</Link>
        : <button type="button" onClick={() => { item.onSelect?.(); onNavigate(); }} {...common}>{inner}</button>;
    const row = pin && !rail ? (
        <div className="group/row relative">
            {link}
            <button
                type="button"
                onClick={pin.toggle}
                aria-pressed={pin.pinned}
                aria-label={pin.pinned ? `Unpin ${item.label}` : `Pin ${item.label}`}
                title={pin.pinned ? 'Unpin' : 'Pin to top'}
                className={`absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full transition-opacity focus-visible:opacity-100 ${
                    pin.pinned ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100'
                } ${active && !soft ? 'text-white hover:bg-white/15' : 'text-[#AA895F] hover:bg-[#F5EEE4]'}`}
            >
                {pin.pinned ? <Pin className="h-3.5 w-3.5 fill-current" /> : <Pin className="h-3.5 w-3.5" />}
            </button>
        </div>
    ) : link;
    return <>{item.wrap ? item.wrap(row) : row}</>;
}

export default function AppSidebar({
    caption, quickActions = [], items, accountItems = [], sectionLabels = {}, user, showUser = true, onSignOut,
    collapsed, onToggleCollapsed, mobileOpen, onMobileClose, ariaLabel = 'Main', zClass = 'z-50', pinScope,
}: AppSidebarProps) {
    // The rail is desktop only: in the phone drawer the full menu always shows.
    const rail = collapsed;
    const hideInRail = rail ? 'lg:hidden' : '';
    const close = () => onMobileClose();
    const scope = pinScope || caption;
    const { user: authUser } = useAuth();
    const supabase = useMemo(() => createClient(), []);
    const { counts, orgId } = useSidebarCounts();
    const [query, setQuery] = useState('');
    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    // ---- Pins: saved on the account, so they survive a refresh and follow the person to another device ----
    const savedPinsKey = useMemo(() => {
        const all = (authUser?.user_metadata as Record<string, unknown> | undefined)?.sidebar_pins;
        const list = all && typeof all === 'object' ? (all as Record<string, unknown>)[scope] : null;
        return JSON.stringify(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
    }, [authUser?.user_metadata, scope]);
    // A change made here shows at once; it gives way as soon as the saved list changes (this save, or another tab).
    const [pending, setPending] = useState<{ base: string; list: string[] } | null>(null);
    const pins = useMemo<string[]>(() => (pending && pending.base === savedPinsKey ? pending.list : JSON.parse(savedPinsKey) as string[]),
        [pending, savedPinsKey]);
    const togglePin = async (id: string) => {
        const next = pins.includes(id) ? pins.filter(x => x !== id) : [...pins, id].slice(-MAX_PINS);
        setPending({ base: savedPinsKey, list: next });
        const all = (authUser?.user_metadata as Record<string, unknown> | undefined)?.sidebar_pins;
        const merged = { ...(all && typeof all === 'object' ? all as Record<string, unknown> : {}), [scope]: next };
        const { error } = await supabase.auth.updateUser({ data: { sidebar_pins: merged } });
        if (error) {
            console.warn('[sidebar] could not save pins:', error.message);
            setPending(null);
        }
    };

    // ---- Which related-module rows are open: the one holding the current page, plus any the person opened ----
    const [openRaw, setOpenRaw] = useStoredValue(`shell_open_families:${scope}`, '{}');
    const openChoice = useMemo<Record<string, boolean>>(() => {
        try { const v = JSON.parse(openRaw); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
    }, [openRaw]);
    const setFamilyOpen = (name: string, open: boolean) => setOpenRaw(JSON.stringify({ ...openChoice, [name]: open }));

    const countOf = (item: Omit<ShellNavItem, 'group'>) => countFor(counts, item.count, item.countKey);

    const sections = useMemo(() => SHELL_SECTIONS.map((section, index) => {
        const nodes: MenuNode[] = [];
        const families = new Map<string, Extract<MenuNode, { kind: 'family' }>>();
        for (const item of section.groups.flatMap(g => items.filter(i => i.group === g))) {
            if (!item.family) { nodes.push({ kind: 'item', item }); continue; }
            let fam = families.get(item.family);
            if (!fam) {
                fam = { kind: 'family', name: item.family, icon: item.familyIcon || item.icon, items: [] };
                families.set(item.family, fam);
                nodes.push(fam);
            }
            fam.items.push(item);
        }
        // A family with a single member for this role is just that page.
        const flat = nodes.map(n => (n.kind === 'family' && n.items.length === 1 ? { kind: 'item' as const, item: n.items[0] } : n));
        return { ...section, index, nodes: flat };
    }).filter(s => s.nodes.length > 0).map((s, i) => ({
        ...s,
        label: (i === 0 && sectionLabels.first) || sectionLabels[s.id] || s.label,
    })), [items, sectionLabels]);

    const pathOf = useMemo(() => {
        const m = new Map<string, string>();
        for (const s of sections) for (const n of s.nodes) {
            if (n.kind === 'item') m.set(n.item.id, s.label);
            else for (const it of n.items) m.set(it.id, `${s.label} › ${n.name}`);
        }
        return m;
    }, [sections]);

    const needs = items
        .map(item => ({ item, count: countOf(item) }))
        .filter(x => x.count > 0);
    const pinnedItems = pins
        .map(id => items.find(i => i.id === id))
        .filter((i): i is ShellNavItem => !!i && isPinnable(i));
    const q = query.trim().toLowerCase();
    const results = q
        ? items.filter(i => i.label.toLowerCase().includes(q) || (i.family || '').toLowerCase().includes(q) || (i.childLabel || '').toLowerCase().includes(q))
        : [];

    // Close the account menu on an outside click.
    useEffect(() => {
        if (!menuOpen) return;
        const onDown = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false); };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
    }, [menuOpen]);

    const initial = (user.name || 'U').trim()[0]?.toUpperCase() || 'U';
    const [mainAction, ...shortcuts] = quickActions;

    const actionEl = (a: ShellAction, className: string, body: React.ReactNode) => a.href
        ? <Link key={a.id} href={a.href} title={a.title || a.label} aria-label={a.title || a.label} onClick={() => { a.onSelect?.(); close(); }} className={className}>{body}</Link>
        : <button key={a.id} type="button" title={a.title || a.label} aria-label={a.title || a.label} onClick={() => { a.onSelect?.(); close(); }} className={className}>{body}</button>;

    const pinFor = (item: ShellNavItem) => (isPinnable(item) && !rail
        ? { pinned: pins.includes(item.id), toggle: () => { void togglePin(item.id); } }
        : undefined);

    return (
        <>
            <AnimatePresence>
                {mobileOpen && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
                        className={`fixed inset-0 ${zClass} bg-black/50 lg:hidden`} onClick={close} />
                )}
            </AnimatePresence>

            <aside aria-label={ariaLabel} style={{ fontFamily: SHELL_FONT }}
                className={`fixed inset-y-0 left-0 ${zClass} flex h-dvh w-72 flex-col overflow-hidden rounded-r-3xl border-r border-border bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04),0_12px_32px_rgba(15,23,42,0.06)] dark:bg-sidebar transition-all duration-300
                    ${rail ? 'lg:w-20' : 'lg:w-72'}
                    ${mobileOpen ? 'translate-x-0 opacity-100' : '-translate-x-full opacity-0 lg:translate-x-0 lg:opacity-100'}`}>

                {/* Mobile close button */}
                <button type="button" onClick={close} aria-label="Close menu" className="absolute top-4 right-4 lg:hidden p-2 rounded-lg hover:bg-surface-elevated transition-colors">
                    <X className="w-5 h-5 text-text-secondary" />
                </button>

                {/* Logo + console name */}
                <div className={`relative flex-shrink-0 px-5 pt-5 pb-3 ${rail ? 'lg:px-2' : ''}`}>
                    <PanelToggle collapsed={rail} onToggle={onToggleCollapsed} label={rail ? 'Expand sidebar' : 'Collapse sidebar'}
                        className={`hidden lg:inline-flex ${rail ? 'lg:mx-auto lg:mb-2 lg:flex' : 'lg:absolute lg:right-3 lg:top-4'}`} />
                    <div className={`flex flex-col items-start gap-1.5 ${hideInRail}`}>
                        <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-8 w-auto object-contain -ml-1" />
                        <p className="text-[10px] font-extrabold uppercase tracking-[0.12em] text-[#5A737A]">{caption}</p>
                    </div>
                    {rail && (
                        <div className="hidden lg:flex lg:justify-center" title={`Autopilot · ${caption}`}>
                            <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-auto w-14 object-contain" />
                        </div>
                    )}
                </div>

                {/* Jump to */}
                <div className={`px-4 pb-2.5 flex-shrink-0 ${hideInRail}`}>
                    <label className="flex h-10 items-center gap-2 rounded-xl border border-border bg-white px-3 text-slate-500 focus-within:border-[#708F96] focus-within:ring-2 focus-within:ring-[#708F96]/20 dark:bg-transparent">
                        <Search className="h-4 w-4 shrink-0" aria-hidden />
                        <span className="sr-only">Jump to a page</span>
                        <input
                            type="text"
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Escape') setQuery(''); }}
                            placeholder="Jump to…"
                            className="min-w-0 flex-1 border-0 bg-transparent text-[13px] font-medium text-slate-900 outline-none placeholder:text-slate-400 dark:text-white"
                        />
                        {query && (
                            <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="rounded p-0.5 hover:bg-muted"><X className="h-3.5 w-3.5" /></button>
                        )}
                    </label>
                </div>

                {/* Main action + shortcuts */}
                {mainAction && (
                    <div className={`flex flex-shrink-0 gap-2 px-4 pb-3 ${rail ? 'lg:justify-center lg:px-0' : ''}`}>
                        {actionEl(mainAction,
                            `flex h-10 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-primary-dark px-3 text-[12px] font-black tracking-[0.02em] text-white shadow-[0_4px_12px_rgba(112,143,150,0.35)] transition hover:brightness-110 active:scale-[0.97] ${rail ? 'lg:w-11 lg:flex-none lg:px-0' : ''}`,
                            <>
                                <mainAction.icon className="h-4 w-4 shrink-0" />
                                <span className={`truncate ${rail ? 'lg:sr-only' : ''}`}>{mainAction.label}</span>
                            </>)}
                        {shortcuts.slice(0, 2).map(a => actionEl(a,
                            `flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#E6D7C1] bg-[#F6F0E7] text-[#6E5536] transition hover:bg-[#F5EEE4] ${hideInRail}`,
                            <a.icon className="h-[18px] w-[18px]" />))}
                    </div>
                )}

                <nav className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden border-t border-slate-100 px-3 pb-4 pt-1 custom-scrollbar dark:border-white/5 ${rail ? 'lg:px-3' : ''}`}>
                    {q && !rail ? (
                        <div className="pt-2.5">
                            <p className={SHELL_SECTION_HEADING}>{results.length ? `Pages matching “${query.trim()}”` : `No page matches “${query.trim()}”`}</p>
                            <div className="space-y-0.5">
                                {results.map(item => (
                                    <div key={item.id}>
                                        <Row item={item} rail={false} onNavigate={() => { setQuery(''); close(); }} count={countOf(item)} />
                                        <p className="-mt-1 mb-1 pl-[38px] text-[11px] font-medium text-slate-500">{pathOf.get(item.id)}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <>
                            {/* Needs you */}
                            {needs.length > 0 && (
                                <div className={`pt-3 ${hideInRail}`}>
                                    <p className={`${SHELL_SECTION_HEADING} !text-[#6E5536]`}>
                                        <span className="h-[7px] w-[7px] rounded-full bg-[#AA895F]" />Needs you
                                    </p>
                                    <div className="space-y-0.5">
                                        {needs.map(({ item, count }) => {
                                            const keys = Array.isArray(item.countKey) ? item.countKey : item.countKey ? [item.countKey] : [];
                                            const fallbackHref = keys.map(k => NEEDS_HREF[k]).find(Boolean);
                                            const href = item.href || (item.render && fallbackHref && orgId ? fallbackHref(orgId) : undefined);
                                            if (item.render && !href) return null;
                                            const Icon = item.icon;
                                            const body = (
                                                <>
                                                    <Icon className={`${SHELL_ICON_CLASS} text-[#AA895F]`} />
                                                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                                                    <span className={shellCountClass(false)}>{count}</span>
                                                </>
                                            );
                                            const cls = `${shellItemClass(false)} !font-semibold`;
                                            const row = href
                                                ? <Link key={`need-${item.id}`} href={href} onClick={() => { if (!item.render) item.onSelect?.(); close(); }} className={cls}>{body}</Link>
                                                : <button key={`need-${item.id}`} type="button" onClick={() => { item.onSelect?.(); close(); }} className={cls}>{body}</button>;
                                            return item.wrap ? <React.Fragment key={`need-${item.id}`}>{item.wrap(row)}</React.Fragment> : row;
                                        })}
                                    </div>
                                </div>
                            )}

                            {/* Pinned */}
                            {pinnedItems.length > 0 && (
                                <div className={`pt-4 ${hideInRail}`}>
                                    <p className={SHELL_SECTION_HEADING}><Pin className="h-3 w-3 text-[#AA895F]" aria-hidden />Pinned</p>
                                    <div className="space-y-0.5">
                                        {pinnedItems.map(item => (
                                            <Row key={`pin-${item.id}`} item={item} rail={false} onNavigate={close} count={countOf(item)} pin={pinFor(item)} />
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Sections by job; related modules open under one row */}
                            {sections.map((section, si) => (
                                <div key={section.id} className="pt-4">
                                    <p className={`${SHELL_SECTION_HEADING} ${hideInRail}`}>
                                        <span className="h-3 w-[3px] rounded-full bg-[#708F96]" />
                                        {section.label}
                                    </p>
                                    {rail && si > 0 && <div className="hidden lg:block mx-2 mb-2 h-px bg-border" />}
                                    <div className="space-y-0.5">
                                        {section.nodes.map(node => {
                                            if (node.kind === 'item') {
                                                const item = node.item;
                                                return <Row key={item.id} item={item} rail={rail} onNavigate={close} count={countOf(item)}
                                                    soft={pins.includes(item.id)} pin={pinFor(item)} />;
                                            }
                                            const hasActive = node.items.some(i => i.active);
                                            const open = rail || (openChoice[node.name] ?? hasActive);
                                            const total = node.items.reduce((sum, i) => sum + countOf(i), 0);
                                            const FamIcon = node.icon;
                                            return (
                                                <div key={`fam-${node.name}`}>
                                                    <button type="button" aria-expanded={open}
                                                        onClick={() => setFamilyOpen(node.name, !open)}
                                                        className={`${shellItemClass(false)} ${hasActive ? '!font-bold !text-[#3F5559]' : ''} ${hideInRail}`}>
                                                        <FamIcon className={`${SHELL_ICON_CLASS} ${hasActive ? 'text-[#5A737A]' : 'text-[#708F96]'}`} />
                                                        <span className="min-w-0 flex-1 truncate">{node.name}</span>
                                                        {!open && total > 0 && <span className="h-[7px] w-[7px] shrink-0 rounded-full bg-[#AA895F]" title="Something here needs you" />}
                                                        {!open && <span className="text-[11px] font-bold text-slate-500">{node.items.length}</span>}
                                                        {open
                                                            ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#708F96]" aria-hidden />
                                                            : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#708F96]" aria-hidden />}
                                                    </button>
                                                    {open && (
                                                        <div className={rail ? 'space-y-0.5' : 'mb-1.5 ml-[19px] mt-0.5 space-y-0.5 border-l-2 border-[#D3DEE0] pl-2.5 dark:border-white/10'}>
                                                            {node.items.map(item => (
                                                                <Row key={item.id} item={item} rail={rail} onNavigate={close} count={countOf(item)}
                                                                    label={rail ? item.label : (item.childLabel || item.label)}
                                                                    soft={pins.includes(item.id)} pin={pinFor(item)} />
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </>
                    )}
                </nav>

                {/* Account: Settings, Profile, Feedback and Sign out behind the user's name */}
                <div ref={menuRef} className={`relative flex-shrink-0 border-t border-border bg-white px-3 pt-2.5 pb-4 dark:bg-sidebar ${rail ? 'lg:px-2' : ''}`}>
                    {menuOpen && (
                        <div className="absolute bottom-[68px] left-3 right-3 z-10 flex flex-col gap-0.5 rounded-2xl border border-border bg-white p-1.5 shadow-[0_12px_32px_rgba(15,23,42,0.14)] dark:bg-sidebar lg:min-w-[232px]">
                            {accountItems.map(item => (
                                <Row key={item.id} item={item} rail={false} onNavigate={() => { setMenuOpen(false); close(); }} count={0} />
                            ))}
                            <button type="button" onClick={() => { setMenuOpen(false); onSignOut(); }}
                                className="flex min-h-10 w-full items-center gap-2.5 rounded-full px-3 text-left text-[13px] font-semibold text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-500/10">
                                <LogOut className="h-4 w-4 shrink-0" />Sign out
                            </button>
                        </div>
                    )}
                    <button type="button" onClick={() => setMenuOpen(o => !o)} aria-expanded={menuOpen} aria-label="Account menu"
                        title={rail ? user.name : undefined}
                        className={`flex min-h-12 w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-[#EDF2F3] dark:hover:bg-white/5 ${menuOpen ? 'bg-[#EDF2F3] dark:bg-white/5' : ''} ${rail ? 'lg:justify-center lg:px-0' : ''}`}>
                        {showUser && user.photoUrl
                            ? <img src={user.photoUrl} alt="" className="h-8 w-8 shrink-0 rounded-full object-cover" />
                            : showUser
                                ? <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#E6D7C1] bg-[#F5EEE4] text-xs font-extrabold text-[#6E5536]">{initial}</span>
                                : <UserCircle className="h-8 w-8 shrink-0 text-[#708F96]" />}
                        <span className={`flex min-w-0 flex-1 flex-col ${hideInRail}`}>
                            <span className="truncate text-[13px] font-bold text-slate-900 dark:text-white">{showUser ? user.name : 'Account'}</span>
                            <span className="truncate text-[11px] font-medium text-slate-500">{showUser ? (user.detail || caption) : 'Settings and sign out'}</span>
                        </span>
                        <ChevronsUpDown className={`h-4 w-4 shrink-0 text-slate-500 ${hideInRail}`} aria-hidden />
                    </button>
                </div>
            </aside>
        </>
    );
}
