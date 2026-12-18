'use client';
// Shared pieces of the Onboarding (MH2) screens: stage groups and their colours, avatars, chips and date words.
import type { CSSProperties, ReactNode } from 'react';
import s from './mh2.module.css';

export { s };
export type Tone = 'ind' | 'sky' | 'vio' | 'amb' | 'ros' | 'plm' | 'sla' | 'pnk';
const TONES: Tone[] = ['ind', 'sky', 'vio', 'amb', 'ros', 'plm', 'sla', 'pnk'];
export const fg = (t: Tone) => `var(--${t})`;
export const bg = (t: Tone) => `var(--${t}b)`;
export const soft = (t: Tone) => `var(--${t}s)`;

/** The six stages HR follows, the colour of each and the workflow phases inside it. */
export type Group = 'handoff' | 'documents' | 'background' | 'ready' | 'first' | 'probation';
export const GROUPS: { id: Group; label: string; short: string; tone: Tone; bar: string; phases: string[] }[] = [
  { id: 'handoff', label: 'Handoff', short: 'Handoff', tone: 'sla', bar: '#64748B', phases: ['handoff', 'linked', 'duplicate'] },
  { id: 'documents', label: 'Documents', short: 'Documents', tone: 'sky', bar: '#0284C7', phases: ['documents'] },
  { id: 'background', label: 'Background check', short: 'Background', tone: 'vio', bar: '#7C3AED', phases: ['verification', 'approval'] },
  { id: 'ready', label: 'Ready to join', short: 'Ready', tone: 'amb', bar: '#D97706', phases: ['ready'] },
  { id: 'first', label: 'First 60 days', short: 'First 60 days', tone: 'ind', bar: '#4F46E5', phases: ['induction'] },
  { id: 'probation', label: 'Probation', short: 'Probation', tone: 'plm', bar: '#A21CAF', phases: ['probation', 'letter'] },
];
export const groupOf = (phase: string) => GROUPS.find((g) => g.phases.includes(phase));
export const PHASE_WORDS: Record<string, string> = {
  linked: 'Linked to an existing person',
  duplicate: 'Offer already admitted',
  handoff: 'Handoff to review',
  documents: 'Collecting documents',
  verification: 'Background check',
  approval: 'Verification decision',
  ready: 'Ready to join',
  induction: 'Induction',
  probation: 'Probation review',
  letter: 'Outcome approved',
  closed: 'Closed',
  withdrawn: 'Offer withdrawn',
  no_show: 'No-show',
  separation: 'Moved to Exit Management',
};

export function initials(name?: string) {
  const parts = (name || '?').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
export function toneOf(key?: string): Tone {
  let h = 0;
  for (const c of key || '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length];
}
export function Avatar({ name, size = 34, tone, style }: { name?: string; size?: number; tone?: Tone; style?: CSSProperties }) {
  const t = tone || toneOf(name);
  return (
    <span
      className={s.av}
      aria-hidden
      style={{ width: size, height: size, fontSize: size >= 60 ? 20 : size <= 26 ? 10 : 11, background: bg(t), color: fg(t), ...style }}
    >
      {initials(name)}
    </span>
  );
}
export function Chip({ tone, children, style }: { tone?: Tone | 'grey'; children: ReactNode; style?: CSSProperties }) {
  const colors = !tone || tone === 'grey' ? { background: 'var(--sunk)', color: 'var(--sub)' } : { background: bg(tone), color: fg(tone) };
  return <span className={s.chip} style={{ ...colors, ...style }}>{children}</span>;
}

/** Dates: the API sends yyyy-mm-dd; these read them as local calendar days. */
export function day(value?: string | null) {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
export function today() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
export const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86400000);
export const isoDay = (d: Date) =>
  d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
export function short(value?: string | null) {
  const d = day(value);
  return d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
}
export function weekday(value?: string | null) {
  const d = day(value);
  return d ? d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
}
export function stamp(value?: string | null) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) + ' ' +
      d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
}
/** "in 5 days", "tomorrow", "3 days ago". */
export function relative(value?: string | null) {
  const d = day(value);
  if (!d) return '';
  const n = daysBetween(today(), d);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  if (n > 0) return n < 14 ? `in ${n} days` : n < 60 ? `in ${Math.round(n / 7)} weeks` : `in ${Math.round(n / 30)} months`;
  return -n < 14 ? `${-n} days ago` : `${Math.round(-n / 7)} weeks ago`;
}
export const words = (v: string) => v.replaceAll('_', ' ');

export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className={s.card} style={{ padding: '28px 24px', color: 'var(--sub)', textAlign: 'center' }}>{children}</div>
  );
}
