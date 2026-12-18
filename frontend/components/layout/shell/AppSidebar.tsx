'use client';

import React, { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
    BellDot, Building2, ChevronRight, ChevronsUpDown, ClipboardList, FileCheck2, LayoutDashboard, LogOut, Pin, Search,
    ShieldCheck, SlidersHorizontal, Target, Ticket, UserCircle, Users, Wallet, X, Zap,
} from 'lucide-react';
import PanelToggle from '@/frontend/components/ui/PanelToggle';
import { useAuth } from '@/frontend/context/AuthContext';
import { createClient } from '@/frontend/utils/supabase/client';
import {
    SHELL_FONT, SHELL_ICON_CLASS, SHELL_SECTION_HEADING, SHELL_SECTIONS,
    shellCountClass, shellItemClass, shellLabelClass, type ShellGroupId, type ShellSectionId,
} from './shellLook';
import { useStoredValue } from './useStoredValue';
import { countFor, useSidebarCounts, type NeedEntry } from './useSidebarCounts';
import { isInPlaceConsolePath, pushDashboardTab } from '@/frontend/lib/dashboard/orgTabs';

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

/** Icon for a "Needs you" module that has no row in this console's menu. */
function needIcon(key: string): IconType {
    if (key === 'tickets:mine') return Ticket;
    if (key.startsWith('hr:')) return ShieldCheck;
    if (key === 'petty_cash') return Wallet;
    if (key === 'pa:aop_bounty') return Target;
    if (key.startsWith('pa:electricity')) return Zap;
    if (key === 'pa:po_approval' || key === 'pa:invoice_control') return FileCheck2;
    return BellDot;
}
const keysOf = (item: { countKey?: string | string[] }) => (Array.isArray(item.countKey) ? item.countKey : item.countKey ? [item.countKey] : []);

/** One icon per section in the collapsed rail; hovering it opens the section's pages beside the rail. */
const SECTION_ICONS: Record<ShellSectionId, IconType> = {
    overview: LayoutDashboard, work: ClipboardList, facilities: Building2, utilities: Zap,
    finance: Wallet, people: Users, admin: SlidersHorizontal,
};
/** How long the rail's flyout waits before closing, so the pointer can cross the gap into it. */
const FLY_CLOSE_MS = 160;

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
    const reduceMotion = useReducedMotion();

    // ---- Collapse / expand without jank (owner 2026-12-17: "not smooth as we want") ----
    // Toggling `collapsed` re-renders the whole console and re-lays-out its page, which froze the screen for as long as
    // the animation lasted, so the sidebar seemed to jump. Now:
    //   1. on click only this component redraws: the sidebar animates its width (its contents keep a fixed width and are
    //      clipped instead of re-wrapping every frame) and the page slides by the same amount with a GPU transform,
    //   2. when the slide ends the console is told (a low-priority transition) and lays its page out once, exactly where
    //      the slide left it, so the transform is dropped with nothing visibly moving.
    const [shown, setShown] = useState(collapsed);          // width the sidebar is drawn at
    const [railDrawn, setRailDrawn] = useState(collapsed);  // rail icons drawn (after the collapse slide ends)
    const [seen, setSeen] = useState(collapsed);
    if (seen !== collapsed) {
        // The console changed it itself (a saved setting, its own button): follow at once.
        setSeen(collapsed);
        setShown(collapsed);
        setRailDrawn(collapsed);
    }
    const pageSlide = useRef<Animation | null>(null);
    const toggleCollapsed = () => {
        const next = !shown;
        setShown(next);
        if (!next) setRailDrawn(false);
        if (reduceMotion) { setRailDrawn(next); startTransition(() => onToggleCollapsed()); return; }
        // Slide the page along with the sidebar: from wherever it is now to where the new layout will put it.
        const page = typeof window !== 'undefined' && window.innerWidth >= 1024
            ? document.querySelector<HTMLElement>('[data-shell-content]') : null;
        if (!page) return;
        const from = new DOMMatrixReadOnly(getComputedStyle(page).transform).m41;
        const to = (next ? 80 : 288) - (collapsed ? 80 : 288); // w-20 / w-72, against the layout the page has now
        pageSlide.current?.cancel();
        pageSlide.current = page.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${to}px)` }],
            { duration: 200, easing: 'cubic-bezier(0, 0, 0.2, 1)', fill: 'forwards' });
    };
    const onAsideTransitionEnd = (e: React.TransitionEvent<HTMLElement>) => {
        if (e.target !== e.currentTarget || e.propertyName !== 'width') return;
        if (shown) setRailDrawn(true);
        if (shown !== collapsed) startTransition(() => onToggleCollapsed());
    };
    // The console has laid the page out at its new place: the slide is no longer needed (same spot, so no jump).
    useLayoutEffect(() => {
        pageSlide.current?.cancel();
        pageSlide.current = null;
    }, [collapsed]);

    // The rail is desktop only: in the phone drawer the full menu always shows.
    const rail = railDrawn;
    const hideInRail = rail ? 'lg:hidden' : '';
    const close = () => onMobileClose();
    const scope = pinScope || caption;
    const { user: authUser } = useAuth();
    const supabase = useMemo(() => createClient(), []);
    const { counts, needs: needEntries } = useSidebarCounts();
    const pathname = usePathname();
    const [query, setQuery] = useState('');
    const [searchOpen, setSearchOpen] = useState(false);
    const closeSearch = () => { setQuery(''); setSearchOpen(false); };
    const toggleSearch = () => {
        if (searchOpen) { closeSearch(); return; }
        // From the collapsed rail, open the sidebar first so the search field has room.
        if (shown && typeof window !== 'undefined' && window.innerWidth >= 1024) toggleCollapsed();
        setSearchOpen(true);
    };
    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);

    // ---- Collapsed rail: hover, focus or click a section icon to see its pages beside the rail ----
    const [fly, setFly] = useState<{ id: string; top: number; bottom: number; left: number } | null>(null);
    const flyTimer = useRef<number | null>(null);
    const clearFlyTimer = () => { if (flyTimer.current !== null) { window.clearTimeout(flyTimer.current); flyTimer.current = null; } };
    const openFly = (id: string, el: HTMLElement) => {
        clearFlyTimer();
        const r = el.getBoundingClientRect();
        setFly({ id, top: r.top, bottom: r.bottom, left: r.right + 10 });
    };
    const closeFlySoon = () => { clearFlyTimer(); flyTimer.current = window.setTimeout(() => setFly(null), FLY_CLOSE_MS); };
    const closeFly = () => { clearFlyTimer(); setFly(null); };
    useEffect(() => () => { if (flyTimer.current !== null) window.clearTimeout(flyTimer.current); }, []);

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

    // "Needs you": the modules with something waiting on this person (owner 2026-12-17: "the module that has a pending
    // action of that user, not that role"), from their own inbox, assignments and approvals. A console row with the
    // same count key opens it in place; otherwise the module's own link (the item's deep link) is used.
    const needs = needEntries.map(entry => ({ entry, item: items.find(i => keysOf(i).includes(entry.key)) }));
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

    const pinFor = (item: ShellNavItem) => (isPinnable(item)
        ? { pinned: pins.includes(item.id), toggle: () => { void togglePin(item.id); } }
        : undefined);

    const needsRow = ({ entry, item }: { entry: NeedEntry; item?: ShellNavItem }, onNavigate: () => void) => {
        const Icon = item?.icon || needIcon(entry.key);
        const body = (
            <>
                <Icon className={`${SHELL_ICON_CLASS} text-[#AA895F]`} />
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                <span className={shellCountClass(false)}>{entry.count}</span>
            </>
        );
        const cls = `${shellItemClass(false)} !font-semibold`;
        const key = `need-${entry.key}`;
        let row: React.ReactElement | null = null;
        if (item && !item.render) {
            // The console's own row: same place, same in-place switch.
            row = item.href
                ? <Link key={key} href={item.href} onClick={() => { item.onSelect?.(); onNavigate(); }} className={cls}>{body}</Link>
                : <button key={key} type="button" onClick={() => { item.onSelect?.(); onNavigate(); }} className={cls}>{body}</button>;
        } else if (entry.key === 'petty_cash' && isInPlaceConsolePath(pathname)) {
            // Petty Cash opens inside the console (see PettyCashNavLink), not on a page of its own.
            row = <button key={key} type="button" onClick={() => { pushDashboardTab('petty-cash'); onNavigate(); }} className={cls}>{body}</button>;
        } else if (entry.href) {
            row = <Link key={key} href={entry.href} onClick={onNavigate} className={cls}>{body}</Link>;
        }
        if (!row) return null;
        return item?.wrap && !item.render ? <React.Fragment key={key}>{item.wrap(row)}</React.Fragment> : row;
    };

    /** The collapsed rail (desktop): Needs you, Pinned, then one icon per section. */
    const renderRailIcons = () => {
        const needTotal = needs.reduce((sum, n) => sum + n.entry.count, 0);
        const entries: Array<{ id: string; label: string; icon: IconType; active: boolean; count: number; dot: boolean }> = [];
        if (needs.length) entries.push({ id: 'needs', label: 'Needs you', icon: BellDot, active: false, count: needTotal, dot: false });
        if (pinnedItems.length) entries.push({ id: 'pinned', label: 'Pinned', icon: Pin, active: false, count: 0, dot: false });
        for (const s of sections) {
            const all = s.nodes.flatMap(n => (n.kind === 'item' ? [n.item] : n.items));
            entries.push({
                id: s.id, label: s.label, icon: SECTION_ICONS[s.id], count: 0,
                active: all.some(i => i.active), dot: all.some(i => countOf(i) > 0),
            });
        }
        // A short line between the shortcuts (Needs you, Pinned) and the sections.
        const firstSection = entries.findIndex(e => e.id !== 'needs' && e.id !== 'pinned');
        return (
            <motion.div className="hidden flex-col items-center gap-1 pt-3 lg:flex"
                initial={reduceMotion ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15, ease: 'easeOut' }}>
                {entries.map((e, i) => {
                    const Icon = e.icon;
                    const open = fly?.id === e.id;
                    return (
                        <React.Fragment key={e.id}>
                            {i > 0 && i === firstSection && <span className="my-1 h-px w-8 bg-border" aria-hidden />}
                            <button type="button" aria-label={e.label} aria-expanded={open} aria-haspopup="true"
                                onMouseEnter={ev => openFly(e.id, ev.currentTarget)}
                                onMouseLeave={() => closeFlySoon()}
                                onFocus={ev => openFly(e.id, ev.currentTarget)}
                                onClick={ev => (open ? closeFly() : openFly(e.id, ev.currentTarget))}
                                onKeyDown={ev => { if (ev.key === 'Escape') closeFly(); }}
                                className={`relative flex h-11 w-11 items-center justify-center rounded-full transition-[background-color,color,transform] duration-150 ease-out active:scale-95 motion-reduce:transition-none ${
                                    open ? 'bg-[#E3EBEC] text-[#3F5559]' : e.active ? 'bg-[#EDF2F3] text-[#3F5559]' : 'text-slate-500 hover:bg-[#EDF2F3] hover:text-[#3F5559]'
                                }`}>
                                <Icon className="h-[18px] w-[18px]" />
                                {e.count > 0 && (
                                    <span className="absolute -right-0.5 -top-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#806645] px-1 text-[10px] font-extrabold text-white ring-2 ring-white">{e.count}</span>
                                )}
                                {e.dot && !open && <span className="absolute right-2 top-2 h-[7px] w-[7px] rounded-full bg-[#AA895F] ring-2 ring-white" aria-hidden />}
                            </button>
                        </React.Fragment>
                    );
                })}
            </motion.div>
        );
    };

    /** The rail's flyout: drawn in document.body so the sidebar's rounded, clipped edge does not cut it off. */
    const renderFlyout = () => {
        if (!rail || !fly || typeof document === 'undefined') return null;
        // Picking a page closes the flyout at once (a pending close timer then does nothing).
        const done = () => { setFly(null); close(); };
        let title = '';
        let body: React.ReactNode = null;
        if (fly.id === 'needs') {
            title = 'Needs you';
            body = needs.map(n => needsRow(n, done));
        } else if (fly.id === 'pinned') {
            title = 'Pinned';
            body = pinnedItems.map(item => <Row key={`fly-pin-${item.id}`} item={item} rail={false} onNavigate={done} count={countOf(item)} />);
        } else {
            const section = sections.find(s => s.id === fly.id);
            if (!section) return null;
            title = section.label;
            body = section.nodes.map(node => {
                if (node.kind === 'item') return <Row key={node.item.id} item={node.item} rail={false} onNavigate={done} count={countOf(node.item)} />;
                const FamIcon = node.icon;
                return (
                    <div key={`fly-fam-${node.name}`} className="pt-0.5">
                        <p className="flex min-h-9 items-center gap-2.5 px-3 text-[13px] font-bold text-slate-800 dark:text-slate-200">
                            <FamIcon className={`${SHELL_ICON_CLASS} text-[#708F96]`} />{node.name}
                        </p>
                        <div className="mb-1 ml-[19px] space-y-0.5 border-l-2 border-[#D3DEE0] pl-2.5 dark:border-white/10">
                            {node.items.map(item => (
                                <Row key={item.id} item={item} rail={false} onNavigate={done} count={countOf(item)} label={item.childLabel || item.label} />
                            ))}
                        </div>
                    </div>
                );
            });
        }
        const below = fly.top < window.innerHeight * 0.55;
        const style: React.CSSProperties = below
            ? { left: fly.left, top: Math.max(12, fly.top - 6), maxHeight: window.innerHeight - Math.max(12, fly.top - 6) - 12, fontFamily: SHELL_FONT }
            : { left: fly.left, bottom: Math.max(12, window.innerHeight - fly.bottom - 6), maxHeight: fly.bottom - 6, fontFamily: SHELL_FONT };
        return createPortal(
            <motion.nav aria-label={`${title} pages`} style={style}
                initial={reduceMotion ? false : { opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }}
                transition={{ duration: reduceMotion ? 0 : 0.14, ease: 'easeOut' }}
                onMouseEnter={() => clearFlyTimer()} onMouseLeave={() => closeFlySoon()}
                onKeyDown={e => { if (e.key === 'Escape') closeFly(); }}
                className="fixed z-[70] w-64 overflow-y-auto rounded-2xl border border-border bg-white p-2 shadow-[0_16px_40px_rgba(15,23,42,0.16)] dark:bg-sidebar">
                <p className={`${SHELL_SECTION_HEADING} mt-1`}><span className="h-3 w-[3px] rounded-full bg-[#708F96]" />{title}</p>
                <div className="space-y-0.5">{body}</div>
            </motion.nav>,
            document.body,
        );
    };

    return (
        <>
            {renderFlyout()}
            <AnimatePresence>
                {mobileOpen && (
                    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}
                        className={`fixed inset-0 ${zClass} bg-black/50 lg:hidden`} onClick={close} />
                )}
            </AnimatePresence>

            <aside aria-label={ariaLabel} style={{ fontFamily: SHELL_FONT }} onTransitionEnd={onAsideTransitionEnd}
                className={`fixed inset-y-0 left-0 ${zClass} flex h-dvh w-72 flex-col overflow-hidden rounded-r-3xl border-r border-border bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04),0_12px_32px_rgba(15,23,42,0.06)] dark:bg-sidebar transition-[width,transform,opacity] duration-200 ease-out motion-reduce:transition-none
                    ${shown ? 'lg:w-20' : 'lg:w-72'}
                    ${mobileOpen ? 'translate-x-0 opacity-100' : '-translate-x-full opacity-0 lg:translate-x-0 lg:opacity-100'}`}>
                <div className={`relative flex h-full w-72 shrink-0 flex-col ${rail ? 'lg:w-20' : ''}`}>

                {/* Mobile close button */}
                <button type="button" onClick={close} aria-label="Close menu" className="absolute top-4 right-4 lg:hidden p-2 rounded-lg hover:bg-surface-elevated transition-colors">
                    <X className="w-5 h-5 text-text-secondary" />
                </button>

                {/* Header (owner 2026-12-18, like ChatGPT's): logo and console name, then search and collapse as two small
                    icon buttons. The search field only opens when asked for, so it no longer takes a row all the time. */}
                <div className={`flex-shrink-0 px-4 pt-4 pb-2 ${rail ? 'lg:px-2' : ''}`}>
                    <div className={`flex items-center gap-1 ${rail ? 'lg:flex-col lg:gap-1.5' : ''}`}>
                        <div className={`flex min-w-0 flex-1 flex-col items-start gap-1 pl-1 ${hideInRail}`}>
                            <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-8 w-auto object-contain -ml-1" />
                            <p className="truncate text-[10px] font-extrabold uppercase tracking-[0.12em] text-[#5A737A]">{caption}</p>
                        </div>
                        {rail && (
                            <div className="hidden lg:mb-1 lg:flex lg:justify-center" title={`Autopilot · ${caption}`}>
                                <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-auto w-14 object-contain" />
                            </div>
                        )}
                        <button type="button" onClick={toggleSearch} aria-label={searchOpen ? 'Close search' : 'Search pages'}
                            title={searchOpen ? 'Close search' : 'Search pages'} aria-expanded={searchOpen}
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors duration-150 ${
                                searchOpen ? 'bg-[#EDF2F3] text-[#3F5559]' : 'text-slate-500 hover:bg-[#EDF2F3] hover:text-[#3F5559]'}`}>
                            <Search className="h-[18px] w-[18px]" aria-hidden />
                        </button>
                        <PanelToggle collapsed={shown} onToggle={toggleCollapsed} label={shown ? 'Expand sidebar' : 'Collapse sidebar'}
                            className="hidden lg:inline-flex" />
                    </div>
                </div>

                {/* Search: opened from the header's search icon */}
                {searchOpen && (
                    <div className={`px-4 pb-2.5 flex-shrink-0 ${hideInRail}`}>
                        <label className="flex h-10 items-center gap-2 rounded-xl border border-[#708F96] bg-white px-3 text-slate-500 ring-2 ring-[#708F96]/20 dark:bg-transparent">
                            <Search className="h-4 w-4 shrink-0" aria-hidden />
                            <span className="sr-only">Search pages</span>
                            <input
                                type="text"
                                autoFocus
                                value={query}
                                onChange={e => setQuery(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Escape') { if (query) setQuery(''); else closeSearch(); } }}
                                placeholder="Search pages…"
                                className="min-w-0 flex-1 border-0 bg-transparent text-[13px] font-medium text-slate-900 outline-none placeholder:text-slate-400 dark:text-white"
                            />
                            <button type="button" onClick={closeSearch} aria-label="Close search" className="rounded p-0.5 hover:bg-muted"><X className="h-3.5 w-3.5" /></button>
                        </label>
                    </div>
                )}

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

                <nav className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden border-t border-slate-100 px-3 pb-4 pt-1 custom-scrollbar dark:border-white/5 ${rail ? 'lg:px-2' : ''}`}>
                    {rail && renderRailIcons()}
                    <div className={rail ? 'lg:hidden' : ''}>
                    {q ? (
                        <div className="pt-2.5">
                            <p className={SHELL_SECTION_HEADING}>{results.length ? `Pages matching “${query.trim()}”` : `No page matches “${query.trim()}”`}</p>
                            <div className="space-y-0.5">
                                {results.map(item => (
                                    <div key={item.id}>
                                        <Row item={item} rail={false} onNavigate={() => { closeSearch(); close(); }} count={countOf(item)} />
                                        <p className="-mt-1 mb-1 pl-[38px] text-[11px] font-medium text-slate-500">{pathOf.get(item.id)}</p>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <>
                            {/* Needs you */}
                            {needs.length > 0 && (
                                <div className="pt-3">
                                    <p className={`${SHELL_SECTION_HEADING} !text-[#6E5536]`}>
                                        <span className="h-[7px] w-[7px] rounded-full bg-[#AA895F]" />Needs you
                                    </p>
                                    <div className="space-y-0.5">
                                        {needs.map(n => needsRow(n, close))}
                                    </div>
                                </div>
                            )}

                            {/* Pinned */}
                            {pinnedItems.length > 0 && (
                                <div className="pt-4">
                                    <p className={SHELL_SECTION_HEADING}><Pin className="h-3 w-3 text-[#AA895F]" aria-hidden />Pinned</p>
                                    <div className="space-y-0.5">
                                        {pinnedItems.map(item => (
                                            <Row key={`pin-${item.id}`} item={item} rail={false} onNavigate={close} count={countOf(item)} pin={pinFor(item)} />
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Sections by job; related modules open under one row */}
                            {sections.map(section => (
                                <div key={section.id} className="pt-4">
                                    <p className={SHELL_SECTION_HEADING}>
                                        <span className="h-3 w-[3px] rounded-full bg-[#708F96]" />
                                        {section.label}
                                    </p>
                                    <div className="space-y-0.5">
                                        {section.nodes.map(node => {
                                            if (node.kind === 'item') {
                                                const item = node.item;
                                                return <Row key={item.id} item={item} rail={false} onNavigate={close} count={countOf(item)}
                                                    soft={pins.includes(item.id)} pin={pinFor(item)} />;
                                            }
                                            const hasActive = node.items.some(i => i.active);
                                            const open = openChoice[node.name] ?? hasActive;
                                            const total = node.items.reduce((sum, i) => sum + countOf(i), 0);
                                            const FamIcon = node.icon;
                                            return (
                                                <div key={`fam-${node.name}`}>
                                                    <button type="button" aria-expanded={open}
                                                        onClick={() => setFamilyOpen(node.name, !open)}
                                                        className={`${shellItemClass(false)} ${hasActive ? '!font-bold !text-[#3F5559]' : ''}`}>
                                                        <FamIcon className={`${SHELL_ICON_CLASS} ${hasActive ? 'text-[#5A737A]' : 'text-[#708F96]'}`} />
                                                        <span className="min-w-0 flex-1 truncate">{node.name}</span>
                                                        {!open && total > 0 && <><span className="h-[7px] w-[7px] shrink-0 rounded-full bg-[#AA895F]" aria-hidden /><span className="sr-only">, needs attention</span></>}
                                                        {!open && <span className="text-[11px] font-bold text-slate-500">{node.items.length}</span>}
                                                        <ChevronRight aria-hidden
                                                            className={`h-3.5 w-3.5 shrink-0 text-[#708F96] transition-transform duration-200 ease-out motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
                                                    </button>
                                                    {/* Opens and closes smoothly (rows 0fr -> 1fr); closed rows stay out of the tab order. */}
                                                    <div inert={!open}
                                                        className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}>
                                                        <div className="min-h-0 overflow-hidden">
                                                            <div className="mb-1.5 ml-[19px] mt-0.5 space-y-0.5 border-l-2 border-[#D3DEE0] pl-2.5 dark:border-white/10">
                                                                {node.items.map(item => (
                                                                    <Row key={item.id} item={item} rail={false} onNavigate={close} count={countOf(item)}
                                                                        label={item.childLabel || item.label}
                                                                        soft={pins.includes(item.id)} pin={pinFor(item)} />
                                                                ))}
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </>
                    )}
                    </div>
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
                </div>
            </aside>
        </>
    );
}
