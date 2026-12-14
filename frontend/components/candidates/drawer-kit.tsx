'use client';

import React from 'react';

/*
 * Drawer kit (owner 2026-11-30, Phase 4 of the Recruitment revamp): the one header, detail-tile and timeline pattern
 * shared by the candidate profile, the hiring request drawer and ECHO's conversation panel, so the three side panels
 * read as one product. Nothing here fetches or decides anything: each panel keeps its own data and actions and only
 * hands them to these pieces to draw.
 */

/** Small grey label over a bold value, on a light tile. Several sit side by side inside `DetailTiles`. */
export function DetailTile({ label, value, title }: { label: string; value: React.ReactNode; title?: string }) {
    return (
        <div className="min-w-0 max-w-[16rem] rounded-xl bg-surface-elevated px-3 py-1.5">
            <dt className="text-[11px] text-text-secondary">{label}</dt>
            <dd className="mt-px truncate text-[13px] font-semibold text-text-primary" title={title ?? (typeof value === 'string' ? value : undefined)}>{value}</dd>
        </div>
    );
}

/** The row of `DetailTile`s under a panel's title. */
export function DetailTiles({ children, className = '' }: { children: React.ReactNode; className?: string }) {
    return <dl className={`flex flex-wrap gap-2 ${className}`}>{children}</dl>;
}

/**
 * The header block of a side panel: a small eyebrow, a lead visual (avatar, icon tile, orb), the title with its pills
 * beside it, a line of meta text, the detail tiles, and the actions on the right. `top` draws above the row (the
 * profile's previous/next walkers); `children` draw below it (the section tabs). `reserveClose` keeps the right 2.5rem
 * free for the Drawer's absolute close button; a panel that draws its own close button in `actions` turns it off.
 */
export function DrawerHead({
    eyebrow, visual, title, titleAs: TitleTag = 'div', titleClassName, pills, meta, tiles, actions, top, children, reserveClose = true, size = 'md', pad,
}: {
    eyebrow?: React.ReactNode; visual?: React.ReactNode; title: React.ReactNode; titleAs?: 'h2' | 'div'; titleClassName?: string;
    pills?: React.ReactNode; meta?: React.ReactNode; tiles?: React.ReactNode; actions?: React.ReactNode; top?: React.ReactNode; children?: React.ReactNode;
    reserveClose?: boolean; size?: 'md' | 'sm'; pad?: string;
}) {
    const small = size === 'sm';
    const padding = pad ?? (small ? 'py-3 pl-4 pr-2' : 'px-5 pb-4 pt-4 sm:px-6');
    const titleClass = titleClassName ?? (small ? 'font-display text-base font-bold tracking-[0.06em] text-text-primary' : 'font-display text-[26px] font-bold leading-tight tracking-[-0.02em] text-text-primary');
    return (
        <div className={padding}>
            {top}
            <div className={`flex ${small ? 'items-center gap-x-2.5' : 'flex-wrap items-start gap-x-4 gap-y-3'} ${reserveClose && !top ? 'pr-10' : ''}`}>
                {visual}
                <div className={small ? 'min-w-0 flex-1' : 'min-w-[14rem] flex-1'}>
                    {eyebrow && <p className="m-0 mb-0.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">{eyebrow}</p>}
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                        <TitleTag className={`m-0 ${titleClass}`}>{title}</TitleTag>
                        {pills}
                    </div>
                    {meta && <p className="m-0 mt-1 text-sm text-text-secondary">{meta}</p>}
                    {tiles && <DetailTiles className="mt-3">{tiles}</DetailTiles>}
                </div>
                {actions && <div className={`ml-auto flex shrink-0 items-center justify-end gap-2 ${small ? '' : 'max-w-full flex-wrap'}`}>{actions}</div>}
            </div>
            {children}
        </div>
    );
}

/** A square icon tile for a panel that has no person to show (a request, a position). */
export function IconTile({ icon: Icon, tone = 'primary' }: { icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean }>; tone?: 'primary' | 'violet' | 'neutral' }) {
    const look = { primary: 'bg-primary/10 text-primary-dark dark:text-primary', violet: 'bg-accent/10 text-accent-dark dark:text-accent', neutral: 'bg-surface-elevated text-text-secondary' }[tone];
    return <span className={`inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${look}`}><Icon className="h-6 w-6" aria-hidden /></span>;
}

export type TimelineTone = 'neutral' | 'primary' | 'success' | 'danger' | 'amber' | 'violet';
const DOT: Record<TimelineTone, string> = {
    neutral: 'bg-border', primary: 'bg-primary', success: 'bg-emerald-500', danger: 'bg-red-500', amber: 'bg-amber-500', violet: 'bg-accent',
};

/** A vertical history: a hairline down the left, a coloured dot per entry. Entries are `TimelineItem`s. */
export function Timeline({ children, className = '' }: { children: React.ReactNode; className?: string }) {
    return <ol className={`relative ml-1.5 space-y-3.5 border-l-2 border-border-subtle pl-5 ${className}`}>{children}</ol>;
}

/** One entry: a dot in the entry's tone, a bold title with the small time/by text after it, then whatever follows. */
export function TimelineItem({ tone = 'neutral', title, when, quote, children }: {
    tone?: TimelineTone; title: React.ReactNode; when?: React.ReactNode; quote?: string | null; children?: React.ReactNode;
}) {
    return (
        <li className="relative text-sm">
            <span aria-hidden className={`absolute -left-[27px] top-1 h-3 w-3 rounded-full border-2 border-surface ${DOT[tone]}`} />
            <p className="m-0 flex flex-wrap items-baseline gap-x-2">
                <span className="font-semibold text-text-primary">{title}</span>
                {when && <span className="text-xs text-text-tertiary">{when}</span>}
            </p>
            {children}
            {quote && <p className="m-0 mt-0.5 whitespace-pre-wrap break-words text-text-secondary">“{quote}”</p>}
        </li>
    );
}
