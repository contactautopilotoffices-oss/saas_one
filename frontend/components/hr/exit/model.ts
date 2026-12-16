// Exit Management (MH6) screens: the list row the workspace API returns, the five stages HR follows and the words and
// colours the screens use for them. Everything here is derived from /api/hr/exits; no rule is decided in the browser.
import type { Choice } from '../ExitForms';
import type { Rules } from '../ExitSettings';
import { day, daysBetween, short, today, type Tone } from '../../candidates/mh2/ui';

export type Line = {
  label: string;
  state: string;
  due: string;
  mandatory: boolean;
  owner: string | null;
  mine: boolean;
  escalated: boolean;
};
/** One case in the list. Fields after `risk` come from migration 20261216000001 and are absent before it is applied. */
export type Row = {
  id: string;
  name: string;
  code: string;
  stage: string;
  department: string | null;
  confirmed: string | null;
  remaining: number | null;
  created_at: string;
  route: string;
  mine: boolean;
  risk: boolean;
  roles?: string[];
  revision?: number;
  site?: string | null;
  designation?: string | null;
  intended?: string | null;
  proposed?: string | null;
  deadline?: string | null;
  submitted?: string | null;
  ackDue?: string | null;
  acknowledged?: boolean;
  absentSince?: string | null;
  revokeAt?: string | null;
  revoked?: boolean;
  itConfirmed?: boolean;
  signed?: boolean;
  paidOn?: string | null;
  request?: { action: string; next: string; date?: string | null; kind?: string | null } | null;
  settlement?: 'paid' | 'released' | 'draft' | 'inputs' | 'pending';
  interviewed?: boolean | null;
  eligibility?: string | null;
  contacts?: number | null;
  letters?: number | null;
  assetsDue?: number;
  lines?: Line[];
};
export type Queue = {
  rows: Row[];
  total: number;
  risks: number;
  self: string | null;
  head: boolean;
  ops: boolean;
  inventory: boolean;
  sites: Choice[];
  availableAssets: Choice[];
  people: Choice[];
  replacementChoices: Choice[];
  employees: Choice[];
  rules: Rules | null;
  revision: number;
};
export type View = 'today' | 'cases' | 'clearance' | 'settlement' | 'closure' | 'settings';

/** The journey HR follows, in order. */
export type Stage = 'started' | 'notice' | 'clearance' | 'settlement' | 'closure' | 'closed' | 'withdrawn';
export const STAGES: { id: Stage; label: string; tone: Tone; bar: string }[] = [
  { id: 'started', label: 'Started', tone: 'sla', bar: '#64748B' },
  { id: 'notice', label: 'Notice and last day', tone: 'sky', bar: '#0284C7' },
  { id: 'clearance', label: 'Clearance', tone: 'vio', bar: '#7C3AED' },
  { id: 'settlement', label: 'Settlement', tone: 'amb', bar: '#D97706' },
  { id: 'closure', label: 'Letters and closure', tone: 'plm', bar: '#A21CAF' },
  { id: 'closed', label: 'Closed', tone: 'ind', bar: '#4F46E5' },
];
export const stageInfo = (id: Stage) => STAGES.find((s) => s.id === id) || STAGES[0];
export const openLines = (r: Row, mandatoryOnly = false) =>
  (r.lines || []).filter((l) => !['cleared', 'cancelled'].includes(l.state) && (!mandatoryOnly || l.mandatory));
export function stageOf(r: Row): Stage {
  if (r.stage === 'withdrawn') return 'withdrawn';
  if (r.stage === 'closed') return 'closed';
  if (r.stage === 'submitted' || r.stage === 'contact') return 'started';
  if (r.stage === 'notice') return 'notice';
  if (!r.lines) return r.settlement === 'paid' ? 'closure' : r.settlement && r.settlement !== 'pending' ? 'settlement' : 'clearance';
  if (openLines(r, true).length) return 'clearance';
  return r.settlement === 'paid' ? 'closure' : 'settlement';
}

export const ROUTES: Record<string, { label: string; tone: Tone }> = {
  resignation: { label: 'Resignation', tone: 'sla' },
  contract: { label: 'End of contract', tone: 'sky' },
  probation: { label: 'Probation separation', tone: 'plm' },
  performance: { label: 'Performance outcome', tone: 'amb' },
  disciplinary: { label: 'Disciplinary outcome', tone: 'ros' },
  abandonment: { label: 'Abandonment', tone: 'pnk' },
};
export const routeOf = (route: string) => ROUTES[route] || { label: route, tone: 'sla' as Tone };

const ROLE_WORDS: Record<string, string> = { hod: 'HOD', head: 'HR Head', director: 'Director', manager: 'manager', ops: 'HR Operations' };
export const roleWord = (role?: string | null) => (role && ROLE_WORDS[role]) || role || '';
export function requestWord(req: NonNullable<Row['request']>) {
  if (req.action === 'variation') {
    return req.kind === 'buyout' ? 'Notice buyout' : req.kind === 'shortfall' ? 'Notice shortfall' : req.kind === 'waiver' ? 'Notice waiver' : 'Notice change';
  }
  return ({ withdraw: 'Withdrawal', revise: 'New last day', early: 'Early access removal', reopen: 'Reopening' } as Record<string, string>)[req.action] ||
    req.action;
}

/** The statutory settlement clock: from the confirmed last day to the deadline the company set. */
export type Clock = { state: 'none' | 'waiting' | 'running' | 'paid'; day: number; of: number; pct: number; left: number; starts?: string };
export function clockOf(r: Row): Clock {
  const start = day(r.confirmed), end = day(r.deadline);
  if (!start || !end) return { state: 'none', day: 0, of: 0, pct: 0, left: 0 };
  const of = Math.max(daysBetween(start, end), 1);
  if (r.paidOn) {
    const paid = day(r.paidOn)!;
    const d = Math.max(daysBetween(start, paid), 0);
    return { state: 'paid', day: d, of, pct: Math.min(100, (100 * d) / of), left: 0 };
  }
  const d = daysBetween(start, today());
  if (d < 0) return { state: 'waiting', day: 0, of, pct: 0, left: of, starts: short(r.confirmed) };
  return { state: 'running', day: d, of, pct: Math.min(100, (100 * d) / of), left: daysBetween(today(), end) };
}
export const clockTone = (c: Clock): Tone => (c.state !== 'running' ? 'ind' : c.pct >= 75 ? 'ros' : c.pct >= 50 ? 'amb' : 'ind');
export const CLOCK_BAR: Record<string, string> = { ros: '#E11D48', amb: '#D97706', ind: '#4F46E5' };

export const lateBy = (l: Line) => {
  const d = day(l.due);
  return d ? daysBetween(d, today()) : 0;
};

/** One short line saying what this case waits for, for anyone who can see it. */
export function nextStep(r: Row): { text: string; tone: Tone } | null {
  const s = stageOf(r);
  if (s === 'closed' || s === 'withdrawn') return null;
  if (r.request) return { text: `${requestWord(r.request)} with ${roleWord(r.request.next)}`, tone: 'sky' };
  if (r.stage === 'contact') return { text: `Contact attempts recorded · ${r.contacts ?? 0}`, tone: 'amb' };
  if (r.stage === 'submitted') return { text: r.ackDue ? `Acknowledge by ${short(r.ackDue)}` : 'Acknowledge', tone: 'amb' };
  if (r.stage === 'notice') return { text: 'Confirm the last working day', tone: 'amb' };
  const open = openLines(r, true);
  if (open.length) {
    const words = open.slice(0, 2).map((l) => l.label).join(', ') + (open.length > 2 ? ` +${open.length - 2}` : '');
    return { text: `${words} not cleared`, tone: open.some((l) => lateBy(l) > 0) ? 'ros' : 'amb' };
  }
  if (s === 'settlement') {
    if (r.settlement === 'draft') return { text: 'Release the input', tone: 'ind' };
    if (r.settlement === 'released') return { text: 'Awaiting payment', tone: 'ind' };
    if (r.settlement === 'inputs') return { text: 'Generate the settlement input', tone: 'amb' };
    return { text: 'Record payroll inputs', tone: 'amb' };
  }
  if (r.letters != null && r.letters < 2) return { text: 'Release letters', tone: 'ind' };
  if (r.eligibility === null) return { text: 'Set rehire eligibility', tone: 'ind' };
  return { text: 'Ready to close', tone: 'ind' };
}

export const ELIGIBILITY: Record<string, { label: string; tone: Tone }> = {
  eligible: { label: 'Yes', tone: 'ind' },
  conditional: { label: 'With conditions', tone: 'amb' },
  ineligible: { label: 'No', tone: 'ros' },
};
export const lineState = (l: Line): { label: string; tone: Tone | 'grey' } => {
  if (l.state === 'cleared') return { label: 'Cleared', tone: 'ind' };
  if (l.state === 'cancelled') return { label: 'Cancelled', tone: 'grey' };
  if (l.state === 'hold') return { label: l.escalated ? 'On hold · Director' : 'On hold', tone: 'ros' };
  const late = lateBy(l);
  if (late > 0) return { label: `${late} day${late === 1 ? '' : 's'} late`, tone: 'ros' };
  return { label: 'Open', tone: 'amb' };
};
