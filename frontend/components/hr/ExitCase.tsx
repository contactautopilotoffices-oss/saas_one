'use client';
import {
  type Choice,
  date,
  type ExitAction,
  formField as field,
  instant,
  money,
  note,
  options,
} from './ExitForms';
import { K_CARD } from '../candidates/page-kit';
export type ExitDoc = { id: string; kind: string; issued: string | null; acknowledged: string | null };
type Pay = {
  id: string;
  version: number;
  released: string | null;
  paid: string | null;
  input: {
    kind: string;
    deltaPaise: number;
    current: {
      lastDay: string;
      attendanceDays: number;
      leaveDays: number;
      encashmentPaise: number;
      assetsPaise: number;
      recoveriesPaise: number;
      noticePaise: number;
      netAdjustmentPaise?: number;
    };
  };
};
export type ExitDetail = {
  id: string;
  revision: number;
  code: string;
  employee: string;
  route: string;
  stage: string;
  roles: string[];
  department?: string | null;
  submitted?: string | null;
  noticeDays?: number | null;
  intended: string;
  confirmed: string;
  proposed: string;
  basis: string;
  deadline: string;
  daysRemaining: number;
  retainUntil?: string;
  approvedVariation?: string;
  submissionReason?: string;
  acknowledged: string;
  revokeAt: string;
  revoked: string;
  itConfirmed: string;
  paidOn: string;
  paymentStatus: string;
  signed: string;
  noticeEffect?: number;
  eligibility?: string;
  eligibilityReason?: string;
  request?: {
    action: string;
    next: string;
    kind?: string;
    reason: string;
    date: string;
    amountPaise?: number;
    managerNote?: string;
  };
  replacement?: { id: string; status: string; offered: boolean };
  lines: {
    id: string;
    label: string;
    due: string;
    mandatory: boolean;
    state: string;
    mine: boolean;
    escalated: boolean;
    owner: string;
    note?: string;
    amountPaise?: number | null;
  }[];
  assets: { id: string; label: string; code: string; status: string; amountPaise?: number }[];
  reasonCodes?: string[];
  interview?: { code: string; themes: string[]; notes: string; outcome: string };
  contacts?: { channel: string; evidence: string; at: string }[];
  letters: ExitDoc[];
  history: { event: string; at: string; actor: string }[];
  handovers: { subject: string; openItems: string; documents: string; recipient: string }[];
  statements: Pay[];
  payslips: { id: string; period: string }[];
};
export const rupees = (value: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(value / 100);
export const stageName = (
  stage: string,
) => ({
  submitted: 'Awaiting acknowledgement',
  notice: 'Notice review',
  clearance: 'Clearance and settlement',
  contact: 'Abandonment evidence',
  dispute: 'Reopened for review',
  closed: 'Closed',
  withdrawn: 'Withdrawn',
}[stage] || stage);
export const card = K_CARD + ' p-4 sm:p-5 space-y-3';
/** Every action this person may take on the case, with its form fields. The server re-checks each one. */
export function caseActions(r: ExitDetail, people: Choice[], replacements: Choice[]): ExitAction[] {
  const can = (...s: string[]) => s.some((k) => r.roles.includes(k)),
    active = !['closed', 'withdrawn'].includes(r.stage),
    actions: ExitAction[] = [];
  const add = (id: string, label: string, fields: ExitAction['fields'] = []) =>
    actions.push({ id, label, fields });
  const pick = (key: string, label: string, o: Choice[]) => field(key, label, 'choices', o);
  if (can('self') && r.route === 'resignation' && active && !r.request) {
    add('withdraw', 'Request withdrawal', [note]);
  }
  if (r.stage === 'submitted' && can('ops')) add('ack', 'Issue written acknowledgement');
  if (can('ops') && r.stage === 'notice' && !r.request) {
    add('variation', 'Request notice variation', [
      pick('kind', 'Notice decision', options('waiver', 'shortfall', 'buyout')),
      date,
      { ...money, label: 'Financial effect on employee (₹, negative for recovery)' },
      note,
    ]);
    add('confirm', 'Confirm last working day', [{
      ...date,
      value: r.approvedVariation || r.route !== 'resignation' ? r.intended : r.proposed,
    }]);
  }
  if (r.request && can(r.request.next)) {
    add('decide', 'Record approval decision', [
      pick('approve', 'Decision', [{ id: 'yes', name: 'Approve' }, { id: 'no', name: 'Decline' }]),
      note,
    ]);
  }
  if (r.request?.action === 'withdraw' && can('manager')) {
    add('recommend', 'Record withdrawal recommendation', [note]);
  }
  if (r.stage === 'contact') {
    if (can('head', 'executive', 'ops')) {
      add('contact', 'Record contact attempt', [instant, field('channel', 'Contact channel'), note]);
    }
    if (can('head')) add('declare', 'Declare abandonment', [date, note]);
  }
  if (active && r.confirmed) {
    if (can('ops') && !r.request && !r.statements.some((s) => s.released)) {
      add('revise', 'Request revised last working day', [date, note]);
    }
    if (can('hod') && !r.revoked) {
      add('schedule', 'Approve IT revocation time', [instant]);
      if (['disciplinary', 'abandonment'].includes(r.route) && !r.request) {
        add('early', 'Request early access removal', [instant, note]);
      }
    }
    if (can('it') && r.revokeAt && !r.itConfirmed) add('it_confirm', 'Confirm IT access removal', [note]);
    if (can('self', 'manager') && !r.signed) {
      add('handover', 'Add handover item', [
        field('subject', 'Responsibility'),
        field('openItems', 'Open items', 'note'),
        field('documents', 'Documents and references', 'note'),
        pick('user', 'Receiving person', people),
      ]);
    }
    if (can('manager') && r.handovers.length && !r.signed) add('sign', 'Sign off handover');
    if (can('executive')) {
      if (r.route === 'abandonment') {
        add('interview_unavailable', 'Record unsuccessful interview contact', [
          pick('code', 'HR exit reason', options(...(r.reasonCodes || []))),
          note,
        ]);
      }
      add('interview', 'Record exit interview', [
        pick('code', 'HR exit reason', options(...(r.reasonCodes || []))),
        field('themes', 'Themes (comma-separated)', 'list'),
        note,
      ]);
    }
    const escalated = r.lines.filter((l) => l.escalated);
    if (can('director') && escalated.length) {
      add('escalated_hold', 'Decide escalated hold', [
        pick('item', 'Escalated line', escalated.map((l) => ({ id: l.id, name: l.label }))),
        note,
      ]);
    }
    const mine = r.lines.filter((l) => l.mine && l.state !== 'cancelled').map((l) => ({
      id: l.id,
      name: l.label,
    }));
    if (mine.length && !can('finance')) {
      for (const [id, label] of [['clear', 'Clear assigned line'], ['hold', 'Place assigned line on hold']]) {
        add(id, label, [pick('item', 'Clearance line', mine), { ...money, min: 0, value: 0 }, note]);
      }
    }
    if (can('it', 'assets') && r.assets.some((a) => a.status !== 'returned')) {
      add('asset', 'Record asset outcome', [
        pick(
          'item',
          'Assigned asset',
          r.assets.filter((a) => a.status !== 'returned').map((a) => ({ id: a.id, name: a.label })),
        ),
        pick('state', 'Asset outcome', options('returned', 'lost', 'damaged')),
      ]);
    }
    if (can('ops')) {
      add('inputs', 'Record certified payroll inputs', [
        field('through', 'Attendance through', 'date', undefined, r.confirmed),
        { ...field('attendanceDays', 'Paid attendance days', 'number'), optional: true },
        {
          ...field(
            'attendance',
            'Approved attendance CSV (employee_code, work_date, paid_days)',
            'attendance',
          ),
          optional: true,
        },
        field('leaveDays', 'Privilege leave balance (days)', 'number'),
        field('basicPaise', 'Monthly basic salary (₹)', 'money'),
        field('grossPaise', 'Monthly gross salary (₹)', 'money'),
        field('reference', 'Attendance and leave source reference'),
      ]);
      add('generate', 'Generate settlement input');
      const drafts = r.statements.filter((s) => !s.released);
      if (drafts.length) {
        add('release', 'Release reviewed settlement', [
          pick('item', 'Reviewed input', drafts.map((s) => ({ id: s.id, name: 'Version ' + s.version }))),
        ]);
      }
      add('letters', 'Release relieving and experience letters');
      add('close', 'Close completed exit');
    }
    if (can('finance') && r.statements.some((s) => s.released && !s.paid)) {
      add('pay', 'Confirm settlement payment', [
        pick(
          'item',
          'Released input',
          r.statements.filter((s) => s.released && !s.paid).map((s) => ({
            id: s.id,
            name: 'Version ' + s.version,
          })),
        ),
        field('date', 'Payment date', 'date'),
        field('reason', 'Payment reference'),
      ]);
    }
  }
  if (active && can('ops') && replacements.length) {
    add('replacement', 'Link replacement requisition', [
      pick('item', 'Replacement requisition', replacements),
    ]);
  }
  if (active && can('head') && r.stage !== 'contact') {
    add('eligibility', 'Record rehire eligibility', [
      pick('kind', 'Eligibility', options('eligible', 'ineligible', 'conditional')),
      note,
    ]);
  }
  if (!active && r.stage === 'closed' && can('head') && !r.request) {
    add('reopen', 'Request reopening', [note]);
  }
  return actions;
}
