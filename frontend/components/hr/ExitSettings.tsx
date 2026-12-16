'use client';
// Exit settings, after the approved canvas prototype (owner 2026-12-16): the company's rules at a glance, then each change
// in its own dialog. What each change sends is unchanged.
import { useState } from 'react';
import { Chip, s } from '../candidates/mh2/ui';
import { CardHead, Dialog } from './exit/parts';
import {
  type Choice,
  ExitForm,
  type ExitAction,
  formField as field,
  options,
  type Values,
} from './ExitForms';
type Grade = { noticeDays: number; belowAM: boolean; basis: 'basic' | 'gross'; divisor: number };
type Line = {
  site: string;
  department: string;
  label: string;
  owner: string;
  mandatory: boolean;
  offset: number;
};
export type Rules = {
  settlementDays?: number;
  ackDays?: number;
  itHours?: number;
  retainDays?: number;
  limitedDays: number;
  waiverDays: number;
  abandonDays: number;
  attempts: number;
  vendorEmail?: string;
  grades: Record<string, Grade>;
  clearances: Line[];
  templates: Record<string, string>;
  reasonCodes: string[];
  itOwners?: string[];
  adminOwners?: string[];
  financeOwners?: string[];
};
export function ExitSettings(
  { rules: r, revision, people, sites, employees, availableAssets, head, ops, inventory, busy, save }: {
    rules: Rules | null;
    revision: number;
    people: Choice[];
    sites: Choice[];
    employees: Choice[];
    availableAssets: Choice[];
    head: boolean;
    ops: boolean;
    inventory: boolean;
    busy: boolean;
    save: (body: object) => Promise<boolean>;
  },
) {
  const actions: ExitAction[] = [],
    add = (id: string, label: string, fields: ExitAction['fields']) => actions.push({ id, label, fields });
  const select = (k: string, l: string, o: Choice[]) => field(k, l, 'choices', o);
  const timing = [
    ['settlementDays', 'Approved settlement period (calendar days)'],
    ['ackDays', 'Acknowledgement period (days)'],
    ['itHours', 'IT confirmation window (hours)'],
    ['retainDays', 'Record retention (days)'],
    ['limitedDays', 'Limited employee access (days)'],
    ['waiverDays', 'Director waiver threshold (days)'],
    ['abandonDays', 'Absence period (days)'],
    ['attempts', 'Required contact attempts'],
  ] as const;
  if (head && r) {
    add('timing', 'Save company rules', [
      ...timing.map(([k, l]) => field(k, l, 'number', undefined, r[k])),
      field('vendorEmail', 'Payroll vendor notification email', 'email', undefined, r.vendorEmail),
      field(
        'reasonCodes',
        'Exit reason codes (comma-separated)',
        'list',
        undefined,
        r.reasonCodes.join(', '),
      ),
    ]);
    add('grade', 'Save grade policy', [
      field('grade', 'Grade'),
      field('noticeDays', 'Standard notice (days)', 'number'),
      field('belowAM', 'Below Assistant Manager level', 'check'),
      select('basis', 'Encashment basis', options('basic', 'gross')),
      field('divisor', 'Day-rate divisor', 'number'),
    ]);
    add('line', 'Save clearance line', [
      select('site', 'Location', sites),
      { ...field('department', 'Department (blank for site default)'), optional: true },
      field('label', 'Clearance label'),
      select('owner', 'Clearance owner', [{ id: 'manager', name: 'Reporting manager' }, ...people]),
      field('offset', 'Days before (−) or after last day', 'number', undefined, 0),
      field('mandatory', 'Mandatory for settlement', 'check', undefined, true),
    ]);
    if (r.clearances.length) {
      add('remove', 'Remove clearance template line', [
        select(
          'index',
          'Template line',
          r.clearances.map((l, i) => ({
            id: String(i),
            name: [sites.find((s) => s.id === l.site)?.name, l.department, l.label].filter(Boolean).join(
              ' · ',
            ),
          })),
        ),
      ]);
    }
    add(
      'templates',
      'Save approved letter templates',
      ['acknowledgement', 'relieving', 'experience'].map((k) =>
        field(
          k,
          k + ' letter text (fields {{name}}, {{employeeCode}}, {{lastDay}}, {{submitted}})',
          'note',
          undefined,
          r.templates[k],
        )
      ),
    );
    add('team', 'Update fulfilment access', [
      select('kind', 'Team', options('it', 'admin', 'finance')),
      select('who', 'User', people),
      select('change', 'Change', options('add', 'remove')),
    ]);
  }
  if (ops || head) {
    add('terms', 'Record appointment terms', [
      select('employee', 'Employee', employees),
      field('grade', 'Appointment grade'),
      field('days', 'Contractual notice (days)', 'number'),
      field('reference', 'Signed appointment letter reference'),
    ]);
  }
  if (inventory) {
    add('custody', 'Assign registered asset', [
      select('asset', 'Available register asset', availableAssets),
      select('employee', 'Employee', employees),
      field('valuePaise', 'Approved recovery value (₹)', 'money'),
    ]);
  }
  async function submit(op: string, v: Values) {
    if (op === 'custody' || op === 'terms') return save({ action: op, ...v });
    if (!r) return false;
    let rules: object;
    if (op === 'grade') {
      rules = {
        grades: {
          ...r.grades,
          [String(v.grade)]: {
            noticeDays: v.noticeDays,
            belowAM: v.belowAM,
            basis: v.basis,
            divisor: v.divisor,
          },
        },
      };
    } else if (op === 'templates') rules = { templates: v };
    else if (op === 'line') {
      const line = { ...v, department: v.department || '' };
      rules = {
        clearances: [
          ...r.clearances.filter((l) =>
            !(l.site === v.site && l.department === line.department && l.label === v.label)
          ),
          line,
        ],
      };
    } else if (op === 'remove') rules = { clearances: r.clearances.filter((_, i) => i !== Number(v.index)) };
    else if (op === 'team') {
      const k = (String(v.kind) + 'Owners') as 'itOwners' | 'adminOwners' | 'financeOwners';
      const next = new Set(r[k] || []);
      if (v.change === 'remove') next.delete(String(v.who));
      else next.add(String(v.who));
      rules = { [k]: Array.from(next) };
    } else rules = v;
    return save({ action: 'policy', revision, rules });
  }
  const [open, setOpen] = useState<ExitAction | null>(null);
  const site = (id: string) => sites.find((x) => x.id === id)?.name || id;
  const owner = (id: string) => (id === 'manager' ? 'Reporting manager' : people.find((p) => p.id === id)?.name || id);
  const team = (ids?: string[]) => (ids || []).map((id) => people.find((p) => p.id === id)?.name || id);
  const tiles: [string, string, string][] = r
    ? [
      ['Settlement period', r.settlementDays ? `${r.settlementDays} days` : 'Not set', 'From the confirmed last day'],
      ['Acknowledge within', r.ackDays ? `${r.ackDays} days` : 'Not set', 'Of a resignation arriving'],
      ['IT confirms within', r.itHours ? `${r.itHours} hours` : 'Not set', 'Of access going off'],
      ['Director decides', `Over ${r.waiverDays} days`, 'Of notice waived'],
      ['Abandonment after', `${r.abandonDays} days`, `With ${r.attempts} contact attempts`],
      ['Former staff access', `${r.limitedDays} days`, 'To letters and payslips'],
      ['Keep records', r.retainDays ? (r.retainDays >= 365 && r.retainDays % 365 <= 5 ? `${Math.round(r.retainDays / 365)} years` : `${r.retainDays} days`) : 'Not set', 'After closing'],
    ]
    : [];
  return (
    <>
      {r && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
          {tiles.map(([k, v, n]) => (
            <div key={k} className={s.card} style={{ padding: '14px 16px' }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--mute)' }}>{k}</div>
              <div style={{ fontSize: 20, fontWeight: 800, margin: '4px 0 2px' }}>{v}</div>
              <div style={{ fontSize: 12, color: 'var(--mute)' }}>{n}</div>
            </div>
          ))}
        </div>
      )}

      {!!actions.length && (
        <section className={s.card} aria-labelledby='exit-change' style={{ padding: '18px 22px' }}>
          <h2 id='exit-change' className={s.lbl} style={{ margin: '0 0 12px' }}>Change</h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {actions.map((a) => <button type='button' key={a.id} data-action={a.id} className={s.btn2} onClick={() => setOpen(a)}>{a.label}</button>)}
          </div>
        </section>
      )}

      {r && (
        <>
          <section className={s.card} aria-labelledby='exit-lines'>
            <CardHead id='exit-lines' title='Clearance lines' side={<Chip tone='vio'>{r.clearances.length} lines</Chip>} />
            {r.clearances.length
              ? (
                <div style={{ overflowX: 'auto' }}>
                  <table className={s.t} style={{ minWidth: 720 }}>
                    <thead><tr><th scope='col'>Location</th><th scope='col'>Department</th><th scope='col'>Line</th><th scope='col'>Owner</th><th scope='col'>Due</th><th scope='col'>Settlement</th></tr></thead>
                    <tbody>
                      {r.clearances.map((l, i) => (
                        <tr key={i}>
                          <td>{site(l.site)}</td>
                          <td>{l.department || 'All departments'}</td>
                          <th scope='row' style={{ fontWeight: 700 }}>{l.label}</th>
                          <td>{owner(l.owner)}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>{l.offset === 0 ? 'On the last day' : l.offset < 0 ? `${-l.offset} days before` : `${l.offset} days after`}</td>
                          <td>{l.mandatory ? <Chip tone='vio'>Blocks</Chip> : <Chip>Optional</Chip>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
              : <p style={{ margin: 0, padding: '0 22px 20px', color: 'var(--sub)' }}>No clearance lines yet.</p>}
          </section>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
            <section className={s.card} aria-labelledby='exit-grades' style={{ flex: '1 1 380px', minWidth: 0 }}>
              <CardHead id='exit-grades' title='Notice by grade' />
              {Object.keys(r.grades).length
                ? (
                  <table className={s.t}>
                    <thead><tr><th scope='col'>Grade</th><th scope='col'>Notice</th><th scope='col'>Leave paid out on</th></tr></thead>
                    <tbody>
                      {Object.entries(r.grades).map(([g, v]) => (
                        <tr key={g}>
                          <th scope='row' style={{ fontWeight: 700 }}>{g}</th>
                          <td>{v.noticeDays} days</td>
                          <td>{v.belowAM ? 'Basic' : v.basis === 'gross' ? 'Gross' : 'Basic'} ÷ {v.divisor}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
                : <p style={{ margin: 0, padding: '0 22px 20px', color: 'var(--sub)' }}>No grades yet.</p>}
            </section>
            <section className={s.card} aria-labelledby='exit-reasons' style={{ flex: '1 1 320px', minWidth: 0 }}>
              <CardHead id='exit-reasons' title='Exit reasons' />
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '0 22px 18px' }}>
                {r.reasonCodes.map((c) => <Chip key={c} tone='plm'>{c}</Chip>)}
                {!r.reasonCodes.length && <span style={{ color: 'var(--sub)' }}>None yet.</span>}
              </div>
              <CardHead title='Fulfilment teams' />
              <dl style={{ margin: 0, padding: '0 22px 18px' }}>
                {([['IT', r.itOwners], ['Admin', r.adminOwners], ['Finance', r.financeOwners]] as const).map(([k, v]) => (
                  <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '9px 0', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
                    <dt style={{ color: 'var(--sub)' }}>{k}</dt><dd style={{ margin: 0, fontWeight: 600, textAlign: 'right' }}>{team(v).join(', ') || '—'}</dd>
                  </div>
                ))}
                {r.vendorEmail && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '9px 0', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
                    <dt style={{ color: 'var(--sub)' }}>Payroll vendor</dt><dd style={{ margin: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>{r.vendorEmail}</dd>
                  </div>
                )}
              </dl>
            </section>
          </div>
        </>
      )}

      {open && (
        <Dialog title={open.label} onClose={() => setOpen(null)} wide={open.fields.length > 3}>
          <ExitForm
            action={open}
            busy={busy}
            submit={async (v) => {
              const ok = await submit(open.id, v);
              if (ok) setOpen(null);
              return ok;
            }}
          />
        </Dialog>
      )}
    </>
  );
}
