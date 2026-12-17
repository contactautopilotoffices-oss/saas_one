'use client';

import React, { useEffect, useRef, useState } from 'react';

/*
 * Small pieces the mailbox shares: an icon button whose name shows as a dark label on hover or keyboard focus
 * (owner 2026-12-17: symbols instead of text buttons), and a popover menu built on it.
 */

const FOCUS = 'outline-none focus-visible:ring-2 focus-visible:ring-primary';

export function Tip({ label, below }: { label: string; below?: boolean }) {
  return <span aria-hidden className={`pointer-events-none absolute left-1/2 z-[60] -translate-x-1/2 whitespace-nowrap rounded-md bg-[#171b22] px-2 py-1 text-xs font-semibold text-white opacity-0 transition-opacity delay-150 group-hover:opacity-100 group-focus-visible:opacity-100 ${below ? 'top-full mt-1.5' : 'bottom-full mb-1.5'}`}>{label}</span>;
}

export function IconButton({ label, children, onClick, disabled, pressed, tipBelow, className = '', expanded }: {
  label: string; children: React.ReactNode; onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void; disabled?: boolean;
  pressed?: boolean; tipBelow?: boolean; className?: string; expanded?: boolean;
}) {
  return <button type="button" aria-label={label} aria-pressed={pressed} aria-expanded={expanded} disabled={disabled} onClick={onClick}
    className={`group relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-text-secondary transition-colors hover:bg-surface-elevated hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-45 aria-pressed:bg-primary/10 aria-pressed:text-primary-dark [&_svg]:h-[18px] [&_svg]:w-[18px] ${FOCUS} ${className}`}>
    {children}<Tip label={label} below={tipBelow} />
  </button>;
}

export interface MenuItem { label: string; hint?: string; checked?: boolean; onSelect: () => void }
/** An icon that opens a short list (or an emoji grid). Closes on a pick, Escape or a click elsewhere. */
export function Menu({ label, icon, items, disabled, grid, tipBelow, align = 'left', up = true, className }: {
  label: string; icon: React.ReactNode; items: MenuItem[]; disabled?: boolean; grid?: boolean; tipBelow?: boolean; align?: 'left' | 'right'; up?: boolean; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  return <div ref={wrap} className="relative" onKeyDown={e => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
    <IconButton label={label} disabled={disabled} expanded={open} pressed={open} tipBelow={tipBelow} className={className} onClick={() => setOpen(o => !o)}>{icon}</IconButton>
    {open && <div role="menu" aria-label={label} className={`absolute z-50 rounded-xl bg-surface p-1 shadow-[var(--w-shadow-drag)] ring-1 ring-border ${up ? 'bottom-full mb-1.5' : 'top-full mt-1.5'} ${align === 'right' ? 'right-0' : 'left-0'} ${grid ? 'grid w-64 grid-cols-8 gap-0.5' : 'w-72'}`}>
      {!grid && <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-bold uppercase tracking-[0.06em] text-text-tertiary">{label}</p>}
      {items.map(item => <button key={item.label} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
        aria-label={grid ? `Insert ${item.label}` : undefined}
        onMouseDown={e => e.preventDefault()} onClick={() => { item.onSelect(); setOpen(false); }}
        className={grid ? `h-8 rounded-lg text-lg hover:bg-surface-elevated ${FOCUS}` : `flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-text-primary hover:bg-surface-elevated ${FOCUS}`}>
        {grid ? item.label : <>
          {item.checked !== undefined && <span aria-hidden className="w-4 font-bold text-primary">{item.checked ? '✓' : ''}</span>}
          <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{item.label}</span>{item.hint && <span className="block truncate text-xs text-text-secondary">{item.hint}</span>}</span>
        </>}
      </button>)}
    </div>}
  </div>;
}
