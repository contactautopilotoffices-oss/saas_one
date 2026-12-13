'use client';

import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
    return twMerge(clsx(inputs));
}

interface SkeletonProps {
    className?: string;
}

export default function Skeleton({ className }: SkeletonProps) {
    return (
        <div
            className={cn(
                "animate-pulse rounded-md bg-[#e3e3e3]",
                className
            )}
        />
    );
}

const BAR = 'dark:bg-white/10';
const WIDTHS = ['w-3/4', 'w-1/2', 'w-2/3', 'w-5/6', 'w-2/5', 'w-1/3'];

/** Placeholder list shown while table data loads; keeps an accessible status label. */
export function SkeletonList({ rows = 5, columns = 6, label = 'Loading…', className }: { rows?: number; columns?: number; label?: string; className?: string }) {
    return (
        <div role="status" aria-label={label} className={cn('divide-y divide-slate-100 dark:divide-white/5', className)}>
            <span className="sr-only">{label}</span>
            {Array.from({ length: rows }, (_, r) => (
                <div key={r} className="flex items-center gap-6 px-4 py-4" aria-hidden="true">
                    {Array.from({ length: columns }, (_, c) => (
                        <div key={c} className={cn('min-w-0', c === 0 ? 'flex-[2]' : 'flex-1')}>
                            <Skeleton className={cn('h-3.5', BAR, WIDTHS[(r + c) % WIDTHS.length])} />
                            {c === 0 && <Skeleton className={cn('mt-2 h-2.5 w-1/3', BAR)} />}
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
}

/** Placeholder table body rows for a table whose header is already on screen. */
export function SkeletonTableRows({ rows = 5, columns, label = 'Loading…' }: { rows?: number; columns: number; label?: string }) {
    return (
        <>
            <tr className="sr-only"><td colSpan={columns} role="status">{label}</td></tr>
            {Array.from({ length: rows }, (_, r) => (
                <tr key={r} aria-hidden="true">
                    {Array.from({ length: columns }, (_, c) => (
                        <td key={c}><Skeleton className={cn('h-3.5', BAR, WIDTHS[(r + c) % WIDTHS.length])} /></td>
                    ))}
                </tr>
            ))}
        </>
    );
}

/** Placeholder summary tiles (label, figure, note). */
export function SkeletonTiles({ count = 4, className }: { count?: number; className?: string }) {
    return (
        <div className={cn('grid gap-4 grid-cols-2 lg:grid-cols-4', className)} aria-hidden="true">
            {Array.from({ length: count }, (_, i) => (
                <div key={i} className="rounded-xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-transparent">
                    <Skeleton className={cn('h-3 w-1/3', BAR)} />
                    <Skeleton className={cn('mt-3 h-7 w-1/2', BAR)} />
                    <Skeleton className={cn('mt-3 h-2.5 w-2/5', BAR)} />
                </div>
            ))}
        </div>
    );
}
