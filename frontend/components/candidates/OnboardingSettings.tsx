'use client';
import { type FormEvent, useState } from 'react';
import { type Choice, Field, Options, type Send, type Site, siteCities, SitePicker } from './OnboardingCaseForms';
import { K_BTN_PRIMARY, K_FIELD } from './page-kit';

type Pack = { kind: string; label: string; version: string; url: string; mandatory: boolean };
export type Settings = {
  noShowDays: number;
  reviewLeadDays: number;
  ackHours: number;
  overdueDays: number;
  employeeCodePrefix: string;
  employeeCodeDigits: number;
  medicalTypes: string[];
  checkinDays: number[];
  reminderHours: number[];
  inductionDays: number[];
  probationMonths: Record<string, number>;
  gradeRules: Record<string, Record<string, number>>;
  letterTemplates: Record<string, string>;
  verificationEmail?: string;
  defaultOutcome: string;
  siteHeads?: Record<string, string>;
  welcomeMessage?: string;
  activationSubject?: string;
  activationEmail?: string;
  exportUsers?: string[];
  itOwners?: string[];
  adminOwners?: string[];
  provisioning?: Record<string, { it: string[]; admin: string[] }>;
  packs: Pack[];
  departmentPlans: Record<string, { inductionDays: number[]; packs: Pack[] }>;
};
type Props = {
  config: Settings | null;
  revision: number;
  people: Choice[];
  hrPeople: Choice[];
  sites: Site[];
  send: Send;
};
export function OnboardingSettings({ config: c, revision, people, hrPeople, sites, send }: Props) {
  const [kind, setKind] = useState('cutoff');
  const [site, setSite] = useState(''), [dept, setDept] = useState('');
  const key = site + '/' + dept.trim(), plan = c?.departmentPlans[key];
  const packs = (site && dept ? plan?.packs || c?.packs : c?.packs) || [];
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      value = (k: string) => String(f.get(k) || '').trim(),
      num = (k: string) => Number(value(k));
    const config: Record<string, unknown> = {};
    let setting: Record<string, unknown> = { kind: 'settings', revision, config };
    if (kind === 'cutoff') setting = { kind, date: value('date') };
    if (kind === 'owner') setting = { kind, site: value('site'), owner: value('owner') };
    if (kind === 'site_head') config.siteHeads = { ...c?.siteHeads, [value('site')]: value('owner') };
    if (kind === 'delegate') {
      setting = {
        kind,
        owner: value('owner'),
        delegate: value('delegate'),
        starts: value('starts'),
        ends: value('ends'),
      };
    }
    if (kind === 'rules') {
      for (const k of ['noShowDays', 'reviewLeadDays', 'ackHours', 'overdueDays', 'employeeCodeDigits']) {
        config[k] = num(k);
      }
      config.employeeCodePrefix = value('employeeCodePrefix');
      config.medicalTypes = f.getAll('medical');
      config.checkinDays = value('checkinDays').split(',').map(Number);
      config.reminderHours = [num('first'), num('second')];
      config.probationMonths = Object.fromEntries(
        ['onroll', 'contract', 'intern'].filter((k) => value(k) !== '').map((k) => [k, num(k)]),
      );
      config.defaultOutcome = value('defaultOutcome');
      if (value('email')) config.verificationEmail = value('email');
    }
    if (kind === 'grade') {
      config.gradeRules = {
        ...c?.gradeRules,
        [value('grade')]: { ...c?.gradeRules[value('grade')], [value('type')]: num('months') },
      };
    }
    if (kind === 'letters') {
      config.letterTemplates = {
        appointment: value('appointment'),
        confirm: value('confirm'),
        extend: value('extend'),
      };
    }
    if (kind === 'export') config.exportUsers = f.getAll('users');
    if (kind === 'portal') {
      config.welcomeMessage = value('welcomeMessage');
      config.activationSubject = value('activationSubject');
      config.activationEmail = value('activationEmail');
    }
    if (kind === 'tickets') {
      config.itOwners = f.getAll('itOwners');
      config.adminOwners = f.getAll('adminOwners');
      if (value('role')) {
        config.provisioning = {
          ...c?.provisioning,
          [value('role')]: {
            it: value('groups').split('\n').map((s) => s.trim()).filter(Boolean),
            admin: value('assets').split('\n').map((s) => s.trim()).filter(Boolean),
          },
        };
      }
    }
    if (kind === 'learning') {
      const selected = packs.filter((_, idx) => !f.has('remove-' + idx));
      if (value('label')) {
        selected.push({
          kind: value('packKind'),
          label: value('label'),
          version: value('version'),
          url: value('url'),
          mandatory: f.has('required'),
        });
      }
      const inductionDays = [num('hrDay'), num('deptDay')];
      if (site && dept.trim()) {
        config.departmentPlans = { ...c?.departmentPlans, [key]: { inductionDays, packs: selected } };
      } else Object.assign(config, { inductionDays, packs: selected });
    }
    await send({ kind: 'config', setting });
  }
  const number = (name: string, label: string, defaultValue?: number, required = true) => (
    <Field key={name} label={label}>
      <input
        className={K_FIELD}
        type='number'
        name={name}
        min={0}
        required={required}
        defaultValue={defaultValue}
      />
    </Field>
  );
  const person = (name: string, label: string, items = people) => (
    <Field label={label}>
      <select className={K_FIELD} required name={name}>
        <option value=''>{items === hrPeople && !items.length ? 'No HR Executive or HR Head yet' : 'Choose…'}</option>
        <Options items={items} />
      </select>
    </Field>
  );
  const types = ['onroll', 'intern', 'contract'];
  return (
    <form onSubmit={save} className='grid gap-4'>
      <Field label='Configuration'>
        <select className={K_FIELD} value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value='cutoff'>Payroll cutoff</option>
          {c && Object.entries({
            rules: 'Joining and reminder rules',
            learning: 'Induction, policies and training',
            tickets: 'IT and asset requests',
            grade: 'Probation by grade',
            letters: 'Approved letter templates',
            portal: 'Candidate portal and activation email',
            owner: 'Location HR owner',
            site_head: 'Site Head access',
            delegate: 'Dated delegation',
            export: 'Export access',
          }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </Field>
      <div key={kind} className='grid gap-3 sm:grid-cols-2'>
        {kind === 'cutoff' && (
          <Field label='Payroll cutoff date for the joining month'>
            <input required className={K_FIELD} type='date' name='date' />
          </Field>
        )}
        {kind === 'rules' && c && (
          <>
            {number('noShowDays', 'Days before HR can declare a no-show', c.noShowDays)}
            {number('reviewLeadDays', 'Open probation review this many days early', c.reviewLeadDays)}
            {number('ackHours', 'Hours before ticket escalation', c.ackHours)}
            {number('overdueDays', 'Days before overdue task escalation', c.overdueDays)}
            {number('first', 'First reminder (hours from welcome)', c.reminderHours[0])}
            {number('second', 'Second reminder (hours from welcome)', c.reminderHours[1])}
            <Field label='Manager check-in days, separated by commas'>
              <input className={K_FIELD} name='checkinDays' defaultValue={c.checkinDays.join(',')} required />
            </Field>
            <Field label='Employee code prefix'>
              <input
                name='employeeCodePrefix'
                className={K_FIELD}
                required
                defaultValue={c.employeeCodePrefix}
              />
            </Field>
            {number('employeeCodeDigits', 'Employee code digits', c.employeeCodeDigits)}
            <Field label='Background verification partner email'>
              <input name='email' type='email' className={K_FIELD} defaultValue={c.verificationEmail} />
            </Field>
            <Field label='Flagged outcome at probation expiry'>
              <select className={K_FIELD} name='defaultOutcome' defaultValue={c.defaultOutcome}>
                <option value='pending_review'>Pending human review</option>
                <option value='confirm'>Confirmation pending approval</option>
                <option value='extend'>Extension pending approval</option>
              </select>
            </Field>
            {types.map((k) => number(k, 'Probation months · ' + k, c.probationMonths[k], false))}
            <fieldset>
              <legend>Medical certificate required for</legend>
              {types.map((k) => (
                <label key={k} className='mr-3'>
                  <input
                    type='checkbox'
                    name='medical'
                    value={k}
                    defaultChecked={c.medicalTypes.includes(k)}
                  />{' '}
                  {k}
                </label>
              ))}
            </fieldset>
          </>
        )}
        {kind === 'grade' && (
          <>
            <Field label='Grade'>
              <input name='grade' required className={K_FIELD} />
            </Field>
            <Field label='Employment type'>
              <select name='type' className={K_FIELD}>
                {types.map((k) => <option key={k}>{k}</option>)}
              </select>
            </Field>
            {number('months', 'Probation months')}
          </>
        )}
        {['owner', 'site_head'].includes(kind) && (
          <>
            <SitePicker sites={sites} />
            {kind === 'owner'
              ? person('owner', 'HR owner (HR Executive or HR Head)', hrPeople)
              : person('owner', 'Site Head with active site membership')}
          </>
        )}
        {kind === 'delegate' && (
          <>
            {person('owner', 'Delegating HR owner', hrPeople)}
            {person('delegate', 'Covering HR user', hrPeople)}
            {['starts', 'ends'].map((k) => (
              <Field key={k} label={k === 'starts' ? 'Start date' : 'End date'}>
                <input type='date' name={k} required className={K_FIELD} />
              </Field>
            ))}
          </>
        )}
        {kind === 'letters' && c && (
          <>
            {['appointment', 'confirm', 'extend'].map((k) => (
              <Field
                key={k}
                label={k === 'appointment'
                  ? 'Appointment letter'
                  : k === 'confirm'
                  ? 'Confirmation letter'
                  : 'Extension letter'}
              >
                <textarea rows={8} className={K_FIELD} name={k} defaultValue={c.letterTemplates[k]} />
              </Field>
            ))}
            <p className='text-sm sm:col-span-2'>
              All letters accept {'{{name}} and {{role}}'}. Appointment letters also accept{' '}
              {'{{joiningDate}}, {{location}}, {{department}}, {{offerRef}} and {{ctc}}'}. Probation letters
              accept {'{{employee_code}} and {{end_date}}'}.
            </p>
          </>
        )}
        {kind === 'portal' && c && (
          <>
            <Field label='Welcome message on the candidate portal'>
              <textarea rows={6} className={K_FIELD} name='welcomeMessage' maxLength={4000} defaultValue={c.welcomeMessage} />
            </Field>
            <Field label='Activation email subject'>
              <input className={K_FIELD} name='activationSubject' maxLength={200} defaultValue={c.activationSubject} />
            </Field>
            <Field label='Activation email'>
              <textarea rows={8} className={K_FIELD} name='activationEmail' maxLength={8000} defaultValue={c.activationEmail} />
            </Field>
            <p className='text-sm sm:col-span-2'>
              Leave a box empty to use the standard wording. The activation email accepts{' '}
              {'{{name}}, {{role}}, {{employee_code}}, {{location}} and {{joining_date}}'}.
            </p>
          </>
        )}
        {kind === 'export' && (
          <Field label='Employees allowed to export (HR Operations, HR Head or Director)'>
            <select name='users' multiple className={K_FIELD} defaultValue={c?.exportUsers || []}>
              <Options items={people} />
            </select>
          </Field>
        )}
        {kind === 'tickets' && c && (
          <>
            {(['itOwners', 'adminOwners'] as const).map((k) => (
              <Field key={k} label={k === 'itOwners' ? 'IT fulfilment users' : 'Asset fulfilment users'}>
                <select name={k} multiple className={K_FIELD} defaultValue={c[k] || []}>
                  <Options items={people} />
                </select>
              </Field>
            ))}
            <Field label='Job title for new requests'>
              <input name='role' className={K_FIELD} />
            </Field>
            <Field label='Required access groups (one per line)'>
              <textarea name='groups' className={K_FIELD} />
            </Field>
            <Field label='Required assets (one per line)'>
              <textarea name='assets' className={K_FIELD} />
            </Field>
          </>
        )}
        {kind === 'learning' && c && (
          <>
            <Field label='Plan location'>
              <select value={site} onChange={(e) => setSite(e.target.value)} className={K_FIELD}>
                <option value=''>Company default</option>
                {siteCities(sites).map((city) => (
                  <optgroup key={city.id} label={city.name}>
                    <Options items={sites.filter((s) => s.city === city.id)} />
                  </optgroup>
                ))}
              </select>
            </Field>
            {site && (
              <Field label='Department'>
                <input value={dept} required onChange={(e) => setDept(e.target.value)} className={K_FIELD} />
              </Field>
            )}
            <div key={key} className='contents'>
              {number(
                'hrDay',
                'HR induction days after joining',
                (plan?.inductionDays || c.inductionDays)[0],
              )}
              {number(
                'deptDay',
                'Department induction days after joining',
                (plan?.inductionDays || c.inductionDays)[1],
              )}
            </div>
            {packs.map((p, k) => (
              <label key={p.label + p.version}>
                <input type='checkbox' name={'remove-' + k} /> Remove {p.label} · {p.version}{' '}
                from future assignments
              </label>
            ))}
            <Field label='New material title'>
              <input name='label' className={K_FIELD} />
            </Field>
            <Field label='Type'>
              <select name='packKind' className={K_FIELD}>
                <option value='policy'>Policy acknowledgement</option>
                <option value='training'>Training</option>
              </select>
            </Field>
            <Field label='Version'>
              <input name='version' className={K_FIELD} />
            </Field>
            <Field label='Knowledge-base HTTPS link'>
              <input type='url' name='url' className={K_FIELD} />
            </Field>
            <label>
              <input type='checkbox' name='required' defaultChecked /> Required before closure
            </label>
          </>
        )}
      </div>
      <div>
        <button className={K_BTN_PRIMARY}>Save configuration</button>
      </div>
    </form>
  );
}
