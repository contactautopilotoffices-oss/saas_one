'use client';
import {
  ActionMenu,
  type Choice,
  type ExitAction,
  formField as field,
  options,
  type Values,
} from './ExitForms';
import { card } from './ExitCase';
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
  return (
    <section className={card}>
      <h2 className='text-xl font-semibold'>Exit settings</h2>
      {r && (
        <>
          <p>
            Settlement period ·{' '}
            {r.settlementDays ? r.settlementDays + ' days' : 'Awaiting approved company setting'}
          </p>
          <details>
            <summary>Current clearance and grade rules</summary>
            {r.clearances.map((l, i) => (
              <p key={i}>
                {sites.find((s) => s.id === l.site)?.name} · {l.department || 'All departments'} · {l.label} ·
                {' '}
                {people.find((p) => p.id === l.owner)?.name || l.owner} ·{' '}
                {l.mandatory ? 'mandatory' : 'optional'}
              </p>
            ))}
            {Object.entries(r.grades).map(([g, v]) => (
              <p key={g}>{g} · {v.noticeDays} days · {v.belowAM ? 'basic' : v.basis} / {v.divisor}</p>
            ))}
          </details>
        </>
      )}
      <ActionMenu actions={actions} submit={submit} busy={busy} />
    </section>
  );
}
