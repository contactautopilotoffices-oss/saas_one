'use client';
import { type FormEvent, useState } from 'react';
import {
  ActionMenu,
  type Choice,
  date,
  type ExitAction,
  formField as field,
  instant,
  money,
  note,
  options,
  type Values,
} from './ExitForms';
import { K_BTN, K_CARD, K_FIELD } from '../candidates/page-kit';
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
export function ExitCase({
  row: r,
  base,
  people,
  replacements,
  busy,
  send,
  upload,
}: {
  row: ExitDetail;
  base: string;
  people: Choice[];
  replacements: Choice[];
  busy: boolean;
  send: (key: string, data: Values) => Promise<boolean>;
  upload: (date: string, file: File) => Promise<boolean>;
}) {
  const [showUpload, setUpload] = useState(false),
    can = (...s: string[]) => s.some((k) => r.roles.includes(k)),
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
  const documentUrl = (id: string, kind: string) =>
    base + '&case=' + r.id + '&document=' + id + '&kind=' + kind;
  async function payslip(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget), file = data.get('file');
    if (file instanceof File && await upload(data.get('month') + '-01', file)) setUpload(false);
  }
  return (
    <div className='space-y-4'>
      <section className={card}>
        <h2 className='text-xl font-semibold'>{r.employee} · {r.code}</h2>
        <p className='text-sm'>{stageName(r.stage)} · {r.route} · Case {r.id}</p>
        <dl className='grid gap-3 text-sm sm:grid-cols-3'>
          {[
            ['Intended last day', r.intended],
            ['Proposed last day', r.proposed],
            ['Notice calculation', r.basis],
            ['Confirmed last day', r.confirmed],
            ['Settlement deadline', r.deadline],
            ['Settlement status', r.paymentStatus],
            ['Access removal scheduled', r.revokeAt],
            ['IT confirmation', r.itConfirmed],
            ['Rehire eligibility', r.eligibility],
            ['Retain through', r.retainUntil],
            ['Approved notice decision', r.approvedVariation],
            [
              'Financial effect of notice decision',
              r.approvedVariation && r.noticeEffect != null ? rupees(r.noticeEffect) : null,
            ],
          ].filter((a) => a[1]).map(([k, v]) => (
            <div key={k}>
              <dt className='text-text-secondary'>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {r.submissionReason && <p>Submission reason · {r.submissionReason}</p>}
        {r.request && (
          <p role='status'>
            Pending {r.request.action} · awaiting {r.request.next}. {r.request.reason} {r.request.date}{' '}
            {r.request.amountPaise != null && rupees(r.request.amountPaise)} {r.request.managerNote}
          </p>
        )}
        {r.replacement && (
          <p>
            Replacement requisition · {r.replacement.status} ·{' '}
            {r.replacement.offered ? 'An offer exists' : 'No offer recorded'}
          </p>
        )}
      </section>
      {!!actions.length && (
        <section className={card}>
          <ActionMenu actions={actions} busy={busy} submit={send} />
        </section>
      )}
      {!!r.lines.length && (
        <section className={card}>
          <h3 className='font-semibold'>Clearance</h3>
          <ul className='divide-y'>
            {r.lines.map((l) => (
              <li key={l.id} className='py-2'>
                <strong>{l.label}</strong> · {l.state} · {l.mandatory ? 'Mandatory' : 'Optional'}
                <p>{l.owner} · due {l.due} {l.note && ' · ' + l.note}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!r.assets.length && (
        <section className={card}>
          <h3>Assets</h3>
          {r.assets.map((a) => (
            <p key={a.id}>
              {a.code} · {a.label} · {a.status} {a.amountPaise != null && rupees(a.amountPaise)}
            </p>
          ))}
        </section>
      )}
      {!!r.handovers.length && (
        <section className={card}>
          <h3>Handover {r.signed ? '· Signed' : ''}</h3>
          {r.handovers.map((h, i) => (
            <p key={i}>
              {h.subject} → {h.recipient}
              <br />
              {h.openItems} · {h.documents}
            </p>
          ))}
        </section>
      )}
      {r.interview && (
        <section className={card}>
          <h3>
            {r.interview.outcome === 'unreachable' ? 'HR interview · employee unreachable' : 'HR interview'}
          </h3>
          <p>{r.interview.code} · {r.interview.themes.join(', ')}</p>
          <p>{r.interview.notes}</p>
        </section>
      )}
      {!!r.contacts?.length && (
        <section className={card}>
          <h3>Contact evidence</h3>
          {r.contacts.map((c) => <p key={c.at + c.channel}>{c.at} · {c.channel} · {c.evidence}</p>)}
        </section>
      )}
      {!!r.statements.length && (
        <section className={card}>
          <h3>Settlement inputs</h3>
          {r.statements.map((s) => (
            <details key={s.id}>
              <summary>
                Version {s.version} · {s.input.kind} · {s.paid ? 'Paid' : s.released ? 'Released' : 'Draft'} ·
                {' '}
                {rupees(s.input.deltaPaise)}
              </summary>
              <p>
                Attendance {s.input.current.attendanceDays} days · Leave {s.input.current.leaveDays}{' '}
                days · Encashment {rupees(s.input.current.encashmentPaise)} · Clearance recoveries{' '}
                {rupees(s.input.current.recoveriesPaise)} · Assets {rupees(s.input.current.assetsPaise)}{' '}
                · Notice {rupees(s.input.current.noticePaise)}
              </p>
              {s.released && (
                <div className='flex flex-wrap gap-3'>
                  <a className='underline' href={base + '&case=' + r.id + '&payroll=1&item=' + s.id}>
                    Download payroll input with clearance evidence
                  </a>
                  <a
                    className='underline'
                    href={base + '&case=' + r.id + '&payroll=1&clearance=1&item=' + s.id}
                  >
                    Download signed clearance record
                  </a>
                </div>
              )}
            </details>
          ))}
        </section>
      )}
      {(!!r.letters.length || !!r.payslips.length || can('finance')) && (
        <section className={card}>
          <h3>Employee documents</h3>
          {r.letters.map((l) => (
            <p key={l.id}>
              {l.issued
                ? <a className='underline' href={documentUrl(l.id, 'letter')}>Download {l.kind} letter</a>
                : <span>{l.kind} letter · Draft</span>} {can('self') && l.issued && !l.acknowledged && (
                <button
                  className={K_BTN}
                  disabled={busy}
                  onClick={() => send('acknowledge', { item: l.id })}
                >
                  Acknowledge
                </button>
              )}
            </p>
          ))}
          {r.payslips.map((p) => (
            <p key={p.id}>
              <a className='underline' href={documentUrl(p.id, 'payslip')}>Payslip · {p.period}</a>
            </p>
          ))}
          {can('finance') && (
            <button className={K_BTN} onClick={() => setUpload(!showUpload)}>Add payslip</button>
          )}
          {showUpload && (
            <form onSubmit={payslip}>
              <label>
                Payroll month <input name='month' className={K_FIELD} type='month' required />
              </label>
              <label>
                PDF payslip <input type='file' name='file' accept='application/pdf' required />
              </label>
              <button className={K_BTN} disabled={busy}>Store payslip</button>
            </form>
          )}
        </section>
      )}
      {!!r.history.length && (
        <details className={card}>
          <summary>Case history</summary>
          {r.history.map((h, i) => <p key={i}>{h.at} · {h.event} · {h.actor || 'System'}</p>)}
        </details>
      )}
    </div>
  );
}
