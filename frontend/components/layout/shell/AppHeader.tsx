'use client';

import React, { useState } from 'react';
import { LogOut, Menu, MessageSquarePlus, Settings, UserCircle } from 'lucide-react';
import NotificationBell from '@/frontend/components/dashboard/NotificationBell';
import PendingActionsBell from '@/frontend/components/dashboard/PendingActionsBell';

/**
 * The one top bar every console gets (owner 2026-11-30, unified app shell; see docs/UNIFIED_APP_SHELL_PLAN.md).
 * Left: the phone menu button, the page title and an optional subtitle. Right, always in this order: the console's own
 * extras (`actions`: view switchers, "New", date filters, the shift toggle), the property picker (`property`), the two
 * bells, then the avatar menu (Profile, Settings, Feedback, Sign out). Callers pass what goes in; the look is fixed.
 */
export interface AppHeaderProps {
    title: React.ReactNode;
    subtitle?: React.ReactNode;
    onOpenMenu: () => void;
    /** Console-specific controls, shown before the property picker. */
    actions?: React.ReactNode;
    /** The console's property picker (only when the user has more than one property). */
    property?: React.ReactNode;
    /** Pending-actions bell (the operations roles); the notification bell always shows. */
    showPendingBell?: boolean;
    user: { name: string; photoUrl?: string };
    onProfile?: () => void;
    onSettings?: () => void;
    onFeedback?: () => void;
    onSignOut: () => void;
    /** Hide the title on phones (when actions need the room). */
    hideTitleOnMobile?: boolean;
    className?: string;
}

function initials(name: string) {
    return name.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map(p => p[0]).join('').toUpperCase() || 'U';
}

export default function AppHeader({
    title, subtitle, onOpenMenu, actions, property, showPendingBell = false, user,
    onProfile, onSettings, onFeedback, onSignOut, hideTitleOnMobile = false, className = '',
}: AppHeaderProps) {
    const [menuOpen, setMenuOpen] = useState(false);
    const pick = (fn?: () => void) => () => { setMenuOpen(false); fn?.(); };
    const menuItem = 'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium text-text-secondary hover:bg-muted hover:text-text-primary';

    return (
        <header className={`sticky top-0 z-30 flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface/90 px-3 py-2 font-body backdrop-blur-md md:px-6 lg:h-14 lg:flex-nowrap lg:gap-3 lg:py-0 ${className}`}>
            <button type="button" onClick={onOpenMenu} aria-label="Open menu" className="-ml-1 shrink-0 rounded-lg p-2 text-text-secondary hover:bg-muted lg:hidden">
                <Menu className="h-5 w-5" />
            </button>
            <div className={`min-w-0 flex-1 ${hideTitleOnMobile ? 'hidden sm:block' : ''}`}>
                <h1 className="truncate font-display text-lg font-semibold leading-tight text-text-primary md:text-xl">{title}</h1>
                {subtitle && <p className="truncate text-xs text-text-tertiary">{subtitle}</p>}
            </div>
            {hideTitleOnMobile && <div className="flex-1 sm:hidden" />}
            <div className="contents lg:flex lg:shrink-0 lg:items-center lg:gap-2">
                {actions}
                {property && (
                    <div className="contents lg:block max-lg:[&>*]:order-last max-lg:[&>*]:basis-full max-lg:[&>div>button]:min-h-11 max-lg:[&>div>button]:w-full max-lg:[&>div>div.absolute]:max-w-full">
                        {property}
                    </div>
                )}
                {showPendingBell && <PendingActionsBell />}
                <NotificationBell align="right" />
                <div className="relative">
                    <button type="button" onClick={() => setMenuOpen(o => !o)} aria-haspopup="menu" aria-expanded={menuOpen} aria-label="Account menu"
                        className="flex h-9 w-9 items-center justify-center overflow-hidden rounded-full border border-border bg-primary/15 text-xs font-semibold text-primary hover:ring-2 hover:ring-primary/30">
                        {user.photoUrl ? <img src={user.photoUrl} alt="" className="h-full w-full object-cover" /> : initials(user.name)}
                    </button>
                    {menuOpen && (
                        <>
                            <button type="button" aria-label="Close menu" className="fixed inset-0 z-40 cursor-default" onClick={() => setMenuOpen(false)} />
                            <div role="menu" className="absolute right-0 z-50 mt-2 w-56 rounded-xl border border-border bg-surface p-1.5 shadow-xl">
                                <p className="truncate px-3 pb-2 pt-1.5 font-display text-sm font-semibold text-text-primary">{user.name}</p>
                                {onProfile && <button type="button" role="menuitem" onClick={pick(onProfile)} className={menuItem}><UserCircle className="h-4 w-4" />Profile</button>}
                                {onSettings && <button type="button" role="menuitem" onClick={pick(onSettings)} className={menuItem}><Settings className="h-4 w-4" />Settings</button>}
                                {onFeedback && <button type="button" role="menuitem" onClick={pick(onFeedback)} className={menuItem}><MessageSquarePlus className="h-4 w-4" />Feedback / Bug</button>}
                                <div className="my-1 h-px bg-border" />
                                <button type="button" role="menuitem" onClick={pick(onSignOut)} className={`${menuItem} hover:!bg-rose-50 hover:!text-rose-600`}><LogOut className="h-4 w-4" />Sign out</button>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </header>
    );
}
