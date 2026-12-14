'use client';
import { cloneElement, type FormEvent, type ReactElement, useId, useState } from 'react';
import { K_BTN, K_BTN_PRIMARY, K_FIELD, K_LABEL } from './page-kit';

export type Choice = { id: string; name: string };
export type Decision = { outcome: string; reason: string; date?: string };
export type WorkflowCase = {
  id: string;
  caseId: string | null;
  offerId: string | null;
  revision: number;
  profile: Record<string, string>;
  issues: string[];
  candidateNote?: string;
  matches: { id: string; name: string; kind: string; match: string; active: boolean }[];
  candidateChoices: Choice[];
  permissions: Record<string, boolean>;
  docRevision: number;
  flow: {
    phase: string;
    revision: number;
    actualDate?: string;
    employeeCode?: string;
    defaultOutcome?: string;
    verification?: string;
    probationEnd?: string;
    reviewOpens?: string;
    buddy?: string;
    round: number;
    dateRequest?: Decision;
    headDecision?: Decision;
    departmentDecision?: Decision;
    recommendation?: Decision;
    hodReview?: Decision;
    finalReview?: Decision;
    originalDate?: string;
    candidateResponse?: string;
  };
  tasks: {
    id: string;
    kind: string;
    code: string;
    label: string;
    due: string;
    done: string | null;
    ack: string | null;
    resource?: string;
    response?: string;
    canAct: boolean;
    provisioning?: { requested: string[] };
  }[];
  documents: {
    id: string;
    label: string;
    kind: string;
    code?: string;
    required: boolean;
    status: string;
    hasOriginal?: boolean;
    hasSubmission?: boolean;
    appointmentLetter?: boolean;
    note?: string;
    masked?: string;
  }[];
  letters: { id: string; round: number; outcome: string; body: string; released_at: string | null }[];
  notices: { id: string; title: string; recipient: string; channel: string; state: string; at?: string }[];
  history: { at: string; actor?: string; event: string; details?: Record<string, unknown> }[];
};
export type Send = (body: Record<string, unknown>) => Promise<boolean>;
type FieldProps = { label: string; children: ReactElement<{ id?: string }> };
export function Field({ label, children }: FieldProps) {
  const id = useId();
  return (
    <div className='grid gap-1'>
      <label htmlFor={id} className={K_LABEL}>{label}</label>
      {cloneElement(children, { id })}
    </div>
  );
}
export function Options({ items }: { items: Choice[] }) {
  return <>{items.map((v) => <option key={v.id} value={v.id}>{v.name || v.id}</option>)}</>;
}
/** A property with the city it sits in: the requisition form's Location → Property choices. */
export type Site = Choice & { city?: string };
export const siteCities = (sites: Site[]) =>
  [...new Set(sites.flatMap((s) => (s.city ? [s.city] : [])))].sort().map((c) => ({ id: c, name: c }));
/** City, then a property in that city, as on the requisition form. Posts the property id as `name`. */
export function SitePicker({ sites, name = 'site', label = 'Property' }: { sites: Site[]; name?: string; label?: string }) {
  const [city, setCity] = useState('');
  return (
    <>
      <Field label='Location'>
        <select required className={K_FIELD} value={city} onChange={(e) => setCity(e.target.value)}>
          <option value=''>Choose…</option>
          <Options items={siteCities(sites)} />
        </select>
      </Field>
      <Field label={label}>
        <select key={city} required name={name} className={K_FIELD} disabled={!city} defaultValue=''>
          <option value=''>Choose…</option>
          <Options items={sites.filter((s) => s.city === city)} />
        </select>
      </Field>
    </>
  );
}
const loose = (v?: string) => (v || '').toLowerCase().replace(/[\s,]+$/, '').trim();
const NO_OWNER = 'location HR owner';
const inputLabels: Record<string, string> = {
  name: 'Full name',
  dob: 'Date of birth',
  gender: 'Gender',
  phone: 'Mobile number',
  email: 'Personal email',
  address: 'Current address',
  permanentAddress: 'Permanent address (optional)',
  role: 'Job title',
  department: 'Department',
  location: 'Location',
  site: 'Property',
  manager: 'Reporting manager',
  employmentType: 'Employment type',
  grade: 'Grade',
  ctc: 'Offered annual CTC',
  salaryTemplate: 'Salary breakup reference',
  offerDate: 'Offer date',
  offerRef: 'Offer reference',
  approvalRef: 'Approval reference',
  joiningDate: 'Planned joining date',
  noticeServed: 'Notice served (days)',
  probationMonths: 'Probation (months, blank uses company rule)',
  requisition: 'Requisition reference',
  requisitionType: 'Requisition type',
  replaces: 'Employee being replaced',
  source: 'Source of hire',
};
const groups = [['Personal details', 'name dob gender phone email address permanentAddress'], [
  'Job details',
  'role department location site manager employmentType grade',
], [
  'Offer and joining',
  'ctc salaryTemplate offerDate offerRef approvalRef joiningDate noticeServed probationMonths',
], ['Recruitment history', 'requisition requisitionType replaces source']];

export function IntakeForm(
  { row, people, sites, send }: { row?: WorkflowCase; people: Choice[]; sites: Site[]; send: Send },
) {
  const [id] = useState(() => row?.id || crypto.randomUUID());
  const [values, setValues] = useState<Record<string, string>>(() => {
    // Older handoffs hold the site as typed text; match it to a property so the dropdowns open on it.
    const v: Record<string, string> = { ...row?.profile };
    const known = sites.find((s) => s.id === v.site || (!!v.site && loose(s.name) === loose(v.site)));
    if (known) {
      v.site = known.id;
      if (known.city && known.city !== v.location) v.location = known.city;
    }
    return v;
  });
  const [decision, setDecision] = useState('');
  const choices: Record<string, Choice[]> = {
    manager: people,
    location: siteCities(sites),
    site: sites.filter((s) => s.city === values.location),
    employmentType: [{ id: 'onroll', name: 'On-roll' }, { id: 'intern', name: 'Intern' }, {
      id: 'contract',
      name: 'Contract',
    }],
    requisitionType: [{ id: 'new', name: 'New position' }, { id: 'replacement', name: 'Replacement' }],
  };
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const profile: Record<string, unknown> = {};
    for (const k of Object.keys(inputLabels)) {
      if (values[k] !== undefined && values[k] !== row?.profile[k]) profile[k] = values[k];
    }
    if (values.employmentType === 'contract') profile.pfApplicable = form.has('pf');
    await send({
      kind: 'intake',
      id,
      revision: row?.revision || 0,
      profile,
      ...(decision
        ? {
          decision: {
            kind: decision,
            reason: String(form.get('reason') || ''),
            ...(decision !== 'different' ? { matchId: form.get('match') } : {}),
          },
        }
        : {}),
    });
  }
  return (
    <form onSubmit={submit} className='space-y-5'>
      {row?.issues.some((k) => k !== NO_OWNER)
        ? (
          <p role='status' className='rounded-lg border border-amber-300 p-3 text-sm'>
            Complete or review{' '}
            {row.issues.filter((k) => k !== NO_OWNER).map((k) => inputLabels[k] || k).join(', ')}.
          </p>
        )
        : null}
      {row?.issues.includes(NO_OWNER) && (
        <p role='status' className='rounded-lg border border-amber-300 p-3 text-sm'>
          No HR owner is set for {sites.find((s) => s.id === values.site)?.name || values.site || 'this property'}.
          Set one in Settings → Location HR owner, then save this handoff again.
        </p>
      )}
      {groups.map(([title, keys]) => (
        <fieldset key={title}>
          <legend className='mb-2 font-semibold'>{title}</legend>
          <div className='grid gap-3 sm:grid-cols-2'>
            {keys.split(' ').filter((k) =>
              (k !== 'replaces' || values.requisitionType === 'replacement') &&
              (row?.permissions.pay !== false || !['ctc', 'salaryTemplate', 'approvalRef'].includes(k))
            ).map((k) => {
              const locked = !!row?.offerId &&
                [
                  'name',
                  'email',
                  'ctc',
                  'joiningDate',
                  'offerRef',
                  ...(row.profile.approvalRef ? ['approvalRef'] : []),
                ].includes(k);
              const props = {
                className: K_FIELD,
                disabled: locked,
                value: values[k] || '',
                onChange: (e: { target: { value: string } }) =>
                  setValues((v) => ({ ...v, [k]: e.target.value, ...(k === 'location' ? { site: '' } : {}) })),
              };
              return (
                <Field key={k} label={inputLabels[k]}>
                  {choices[k]
                    ? (
                      <select {...props}>
                        <option value=''>Choose…</option>
                        <Options items={choices[k]} />
                      </select>
                    )
                    : (
                      <input
                        {...props}
                        maxLength={500}
                        type={['dob', 'offerDate', 'joiningDate'].includes(k)
                          ? 'date'
                          : k === 'email'
                          ? 'email'
                          : ['ctc', 'noticeServed', 'probationMonths'].includes(k)
                          ? 'number'
                          : 'text'}
                        min='0'
                        step={k === 'ctc' ? '0.01' : '1'}
                      />
                    )}
                </Field>
              );
            })}
          </div>
        </fieldset>
      ))}
      {values.employmentType === 'contract' && (
        <label>
          <input type='checkbox' name='pf' defaultChecked={String(row?.profile.pfApplicable) === 'true'} />
          {' '}
          PF applies to this contract
        </label>
      )}
      {!!row?.matches.length && (
        <fieldset className='grid gap-2'>
          <legend>Possible existing employee or case</legend>
          <ul>{row.matches.map((m) => <li key={m.id}>{m.name} · {m.kind} · matched by {m.match}</li>)}</ul>
          <Field label='Identity decision'>
            <select
              className={K_FIELD}
              required
              value={decision}
              onChange={(e) => setDecision(e.target.value)}
            >
              <option value=''>Choose…</option>
              <option value='same'>Link to existing record</option>
              <option value='different'>Different person</option>
              <option value='rehire'>Rehire previous employee</option>
            </select>
          </Field>
          {decision && decision !== 'different' && (
            <Field label='Matching record'>
              <select name='match' className={K_FIELD} required>
                <Options
                  items={row.matches.filter((m) =>
                    decision !== 'rehire' || m.kind === 'employee' && !m.active
                  )}
                />
              </select>
            </Field>
          )}
          {decision && (
            <Field label='Reason'>
              <input required className={K_FIELD} name='reason' maxLength={500} />
            </Field>
          )}
        </fieldset>
      )}
      <button className={K_BTN_PRIMARY}>Validate handoff</button>
    </form>
  );
}

const labels: Record<string, string> = {
  resend_link: 'Send a fresh candidate link',
  waive: 'Waive relieving letter',
  verification: 'Record background check',
  verification_head: 'HR Head verification decision',
  verification_hod: 'Department verification decision',
  withdraw: 'Withdraw offer',
  date_request: 'Propose revised joining date',
  date_decision: 'Review revised date',
  no_show: 'Declare no-show',
  join: 'Confirm actual joining',
  buddy: 'Assign a buddy',
  pf_override: 'Change PF eligibility',
  recommend: 'Submit probation recommendation',
  hod_review: 'Review recommendation',
  head_review: 'Decide probation outcome',
  save_letter: 'Edit draft letter',
  release_letter: 'Release approved letter',
  separate: 'Open separation case',
  close: 'Close onboarding',
  reopen: 'Reopen onboarding',
};
function actions(row: WorkflowCase) {
  const { flow: f, permissions: p } = row, a: string[] = [];
  if (['no_show', 'withdrawn', 'separation', 'closed'].includes(f.phase)) return p.head ? ['reopen'] : [];
  if (['documents', 'verification', 'approval', 'ready'].includes(f.phase)) {
    if (p.ops) a.push('date_request', 'no_show');
    if (p.ops || p.executive) a.push('resend_link');
    if (p.hod && f.dateRequest) a.push('date_decision');
    if (
      p.head && f.phase === 'documents' && row.documents.some((d) => d.code === 'relieving' && d.required)
    ) a.push('waive');
    if (p.ops && f.phase === 'verification') a.unshift('verification');
    if (f.phase === 'approval') {
      if (p.head) a.unshift('verification_head');
      if (p.hod) a.unshift('verification_hod');
      if (p.ops && f.headDecision?.outcome === 'withdraw' && f.departmentDecision?.outcome === 'withdraw') {
        a.unshift('withdraw');
      }
    }
    if (p.ops && f.phase === 'ready' && !f.dateRequest) a.unshift('join');
  } else if (f.actualDate) {
    if (p.executive) a.push('buddy');
    if (p.head) a.push('pf_override');
    if (f.phase === 'probation') {
      if (p.manager && !f.recommendation) a.unshift('recommend');
      if (p.hod && f.recommendation && !f.hodReview) a.unshift('hod_review');
      if (p.head && f.hodReview) a.unshift('head_review');
    }
    if (p.ops && f.phase === 'letter') {
      const letter = row.letters.find((l) => l.round === f.round);
      if (f.finalReview?.outcome === 'separate') a.unshift('separate');
      else if (letter && !letter.released_at) a.unshift('save_letter', 'release_letter');
      else a.unshift('close');
    }
    if (p.ops && f.phase === 'induction' && !f.probationEnd) a.unshift('close');
  }
  return a;
}
const outcomes: Record<string, string[]> = {
  verification: ['clear', 'discrepancy', 'unable'],
  verification_head: ['proceed', 'conditional', 'withdraw'],
  verification_hod: ['proceed', 'conditional', 'withdraw'],
  date_decision: ['approve', 'decline'],
  recommend: ['confirm', 'extend', 'separate'],
  hod_review: ['confirm', 'extend', 'separate', 'send_back'],
  head_review: ['confirm', 'extend', 'separate', 'send_back'],
};
const display = (s: string) => s.replaceAll('_', ' ');
export function CaseActions(
  { row, people, send, endpoint, upload }: {
    row: WorkflowCase;
    people: Choice[];
    send: Send;
    endpoint: string;
    upload: (url: string, file: File) => Promise<boolean>;
  },
) {
  const available = actions(row),
    [chosen, setChosen] = useState(''),
    [selection, setSelection] = useState('');
  const action = available.includes(chosen) ? chosen : available[0],
    values = outcomes[action] || [],
    outcome = values.includes(selection) ? selection : values[0];
  if (!action) return null;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget), file = form.get('file');
    if (action === 'verification' && file instanceof File) {
      await upload(endpoint + '&outcome=' + outcome + '&revision=' + row.flow.revision, file);
      return;
    }
    const input: Record<string, unknown> = { action };
    for (const k of ['reason', 'date', 'userId', 'body']) if (form.has(k)) input[k] = form.get(k);
    if (values.length) input.outcome = outcome;
    if (action === 'no_show') input.noResponse = form.has('noResponse');
    if (action === 'pf_override') input.eligible = form.get('eligible') === 'yes';
    if (
      ['no_show', 'withdraw', 'release_letter', 'close', 'separate', 'join'].includes(action) &&
      !window.confirm(labels[action] + ' for ' + row.profile.name + '?')
    ) return;
    await send({ kind: 'command', id: row.caseId, revision: row.flow.revision, input });
  }
  return (
    <form onSubmit={submit} className='grid gap-3 rounded-lg border border-border p-4'>
      <h3 className='font-semibold'>Next action</h3>
      <Field label='Action'>
        <select
          value={action}
          onChange={(e) => {
            setChosen(e.target.value);
            setSelection('');
          }}
          className={K_FIELD}
        >
          {available.map((k) => <option value={k} key={k}>{labels[k]}</option>)}
        </select>
      </Field>
      <div key={action} className='grid gap-3'>
        {!!values.length && (
          <Field label='Outcome'>
            <select className={K_FIELD} value={outcome} onChange={(e) => setSelection(e.target.value)}>
              {values.map((v) => <option key={v} value={v}>{display(v)}</option>)}
            </select>
          </Field>
        )}
        {action === 'verification' && (
          <Field label='Private verification report (PDF, up to 3 MB)'>
            <input name='file' type='file' accept='application/pdf' required />
          </Field>
        )}
        {(['date_request', 'join'].includes(action) || ['extend', 'separate'].includes(outcome)) && (
          <Field
            label={action === 'join'
              ? 'Actual joining date'
              : action === 'date_request'
              ? 'Proposed joining date'
              : 'Effective end date'}
          >
            <input className={K_FIELD} type='date' required name='date' />
          </Field>
        )}
        {[
          'waive',
          'verification_head',
          'verification_hod',
          'withdraw',
          'date_request',
          'date_decision',
          'no_show',
          'pf_override',
          'recommend',
          'hod_review',
          'head_review',
          'reopen',
        ].includes(action) && (
          <Field label='Reason or supporting comments'>
            <textarea className={K_FIELD} required name='reason' maxLength={2000} />
          </Field>
        )}
        {action === 'buddy' && (
          <Field label='Buddy'>
            <select name='userId' className={K_FIELD} required>
              <option value=''>Choose an employee…</option>
              <Options items={people} />
            </select>
          </Field>
        )}
        {action === 'pf_override' && (
          <Field label='PF eligibility'>
            <select className={K_FIELD} name='eligible'>
              <option value='yes'>Eligible</option>
              <option value='no'>Ineligible</option>
            </select>
          </Field>
        )}
        {action === 'no_show' && (
          <label>
            <input type='checkbox' name='noResponse' required /> I checked for a response from the candidate.
          </label>
        )}
        {action === 'save_letter' && (
          <Field label='Letter text'>
            <textarea
              name='body'
              rows={8}
              required
              maxLength={20000}
              className={K_FIELD}
              defaultValue={row.letters.find((l) => l.round === row.flow.round)?.body}
            />
          </Field>
        )}
      </div>
      <div>
        <button className={K_BTN_PRIMARY}>{labels[action]}</button>
      </div>
    </form>
  );
}
export function CaseTask(
  { task, row, send }: { task: WorkflowCase['tasks'][number]; row: WorkflowCase; send: Send },
) {
  const [mode, setMode] = useState('task');
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await send({
      kind: 'command',
      id: row.caseId,
      revision: row.flow.revision,
      input: {
        action: mode,
        taskId: task.id,
        ...(f.get('reason') ? { reason: f.get('reason') } : {}),
        ...(f.get('date') ? { date: f.get('date') } : {}),
        concern: f.has('concern'),
      },
    });
  }
  return (
    <li className='space-y-2 border-b border-border py-3'>
      <div className='font-medium'>{task.label}</div>
      <p className='text-sm'>
        Due {task.due} · {task.done ? 'Completed' : task.ack ? 'Acknowledged' : 'Open'}
      </p>
      {!!task.provisioning?.requested.length && (
        <p>
          {task.kind === 'it' ? 'Access groups' : 'Required assets'} ·{' '}
          {task.provisioning.requested.join(', ')}
        </p>
      )}
      {task.resource && (
        <a className='underline' target='_blank' rel='noreferrer' href={task.resource}>
          Open assigned material
        </a>
      )}
      {task.response && <p className='text-sm'>{task.response}</p>}
      {task.canAct && !task.done && (
        <form onSubmit={submit} className='grid gap-2'>
          <Field label='Task action'>
            <select className={K_FIELD} value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value='task'>Mark complete</option>
              {task.kind === 'induction' && <option value='reschedule'>Reschedule</option>}
              {['admin', 'it'].includes(task.kind) && !task.ack && (
                <option value='ack_ticket'>Acknowledge request</option>
              )}
            </select>
          </Field>
          {(mode === 'reschedule' || ['feedback', 'checkin'].includes(task.kind)) && (
            <Field label='Comments'>
              <textarea name='reason' required maxLength={2000} className={K_FIELD} />
            </Field>
          )}
          {mode === 'reschedule' && (
            <Field label='Revised date'>
              <input name='date' required type='date' className={K_FIELD} />
            </Field>
          )}
          {['feedback', 'checkin'].includes(task.kind) && (
            <label>
              <input type='checkbox' name='concern' /> Flag a concern for HR
            </label>
          )}
          <div>
            <button className={K_BTN}>Save task</button>
          </div>
        </form>
      )}
    </li>
  );
}
