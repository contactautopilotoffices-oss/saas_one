'use client';
// Small pieces shared by the Exit Management screens: the settlement clock bar, the five-stage journey bar, a card
// heading and the dialog every case action opens in.
import { type ReactNode, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { s } from '../../candidates/mh2/ui';
import { CLOCK_BAR, type Clock, clockTone, type Stage, STAGES } from './model';

/** The settlement clock with marks where HR Operations (50%), the HR Head (75%) and the Director (90%) are alerted. */
export function ClockBar({ clock, width = 150 }: { clock: Clock; width?: number | string }) {
  const tone = clockTone(clock);
  return (
    <span aria-hidden style={{ position: 'relative', display: 'block', width, height: 8, borderRadius: 6, background: 'var(--line)' }}>
      <span style={{ position: 'absolute', inset: '0 auto 0 0', width: `${Math.max(clock.pct, clock.state === 'none' ? 0 : 3)}%`, borderRadius: 6, background: clock.state === 'paid' ? '#94A3B8' : CLOCK_BAR[tone] }} />
      {[50, 75, 90].map((p) => (
        <span key={p} style={{ position: 'absolute', left: `${p}%`, top: -3, width: 2, height: 14, borderRadius: 2, background: 'var(--mute)', opacity: .55 }} />
      ))}
    </span>
  );
}
export function clockWords(c: Clock) {
  if (c.state === 'none') return 'Not started';
  if (c.state === 'waiting') return `Starts ${c.starts}`;
  if (c.state === 'paid') return `Paid on day ${c.day}`;
  if (c.left < 0) return `Day ${c.day} of ${c.of} · ${-c.left} days over`;
  return `Day ${c.day} of ${c.of}` + (c.pct >= 75 ? ` · ${c.left} left` : '');
}

/** Five segments, one per stage: done stages solid, the current one dashed, later ones grey. */
export function JourneyBar({ stage }: { stage: Stage }) {
  const at = STAGES.findIndex((x) => x.id === stage);
  return (
    <span aria-hidden style={{ display: 'flex', gap: 3 }}>
      {STAGES.slice(0, 5).map((x, i) => (
        <span
          key={x.id}
          style={{
            width: 20,
            height: 6,
            borderRadius: 4,
            background: i < at || stage === 'closed' ? x.bar : i === at ? `repeating-linear-gradient(90deg, ${x.bar} 0 4px, transparent 4px 6px)` : 'var(--line)',
          }}
        />
      ))}
    </span>
  );
}

export function CardHead({ title, side, id }: { title: ReactNode; side?: ReactNode; id?: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', padding: '20px 22px 14px' }}>
      <h2 id={id} className={s.h2}>{title}</h2>
      {side}
    </div>
  );
}

export function Dialog({ title, sub, onClose, children, wide }: { title: string; sub?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const first = box.current?.querySelector<HTMLElement>('input, select, textarea, button:not([data-close])');
    first?.focus();
  }, []);
  return (
    <div className={s.dialogBack} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        ref={box}
        role='dialog'
        aria-modal='true'
        aria-labelledby='exit-dialog-title'
        className={s.dialog}
        style={wide ? { width: 'min(640px, 100%)' } : undefined}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      >
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 id='exit-dialog-title' style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>{title}</h2>
            {sub && <p style={{ margin: '4px 0 0', color: 'var(--sub)', fontSize: 13 }}>{sub}</p>}
          </div>
          <button type='button' data-close className={`${s.btn2} ${s.icon}`} aria-label='Close' onClick={onClose}><X size={16} aria-hidden /></button>
        </div>
        {children}
      </div>
    </div>
  );
}
