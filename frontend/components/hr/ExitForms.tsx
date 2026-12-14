'use client';
import { type FormEvent, useState } from 'react';
import Papa from 'papaparse';
import { K_AREA, K_BTN_PRIMARY, K_FIELD } from '../candidates/page-kit';

export type Choice = { id: string; name: string };
export type AttendanceDay = { employee_code: string; work_date: string; paid_days: number };
export type ExitField = {
  key: string;
  label: string;
  kind?:
    | 'text'
    | 'note'
    | 'date'
    | 'instant'
    | 'number'
    | 'money'
    | 'choices'
    | 'check'
    | 'list'
    | 'email'
    | 'attendance';
  options?: Choice[];
  value?: string | number | boolean;
  optional?: boolean;
  min?: number;
  max?: number;
};
export type ExitAction = { id: string; label: string; fields: ExitField[] };
export type Values = Record<string, string | number | boolean | string[] | AttendanceDay[]>;
export const options = (...values: string[]) => values.map((id) => ({ id, name: id }));
export function formField(
  key: string,
  label: string,
  kind: ExitField['kind'] = 'text',
  options?: Choice[],
  value?: ExitField['value'],
): ExitField {
  return { key, label, kind, options, value };
}
export const note = formField('reason', 'Reason or supporting evidence', 'note');
export const date = formField('date', 'Last working day', 'date');
export const instant = formField('at', 'Date and time (your local time)', 'instant');
export const money = formField('amountPaise', 'Amount (₹)', 'money');
export function ExitForm(
  { action, submit, busy }: { action: ExitAction; submit: (data: Values) => Promise<boolean>; busy: boolean },
) {
  const [fileError, setFileError] = useState('');
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFileError('');
    const form = e.currentTarget, f = new FormData(form);
    const data: Values = {};
    for (const field of action.fields) {
      const s = String(f.get(field.key) ?? '').trim();
      if (field.optional && !s) continue;
      if (field.kind === 'attendance') {
        const file = f.get(field.key);
        if (!(file instanceof File) || !file.size) continue;
        if (file.size > 150000) {
          setFileError('Use an attendance CSV under 150 KB.');
          return;
        }
        const csv = Papa.parse<Record<string, string>>(await file.text(), {
          header: true,
          skipEmptyLines: 'greedy',
          transformHeader: (h) => h.trim().toLowerCase(),
        });
        if (
          csv.errors.length || !['employee_code', 'work_date', 'paid_days'].every((k) =>
            csv.meta.fields?.includes(k)
          ) || csv.data.some((r) => !r.paid_days?.trim())
        ) {
          setFileError('Use CSV columns employee_code, work_date and paid_days.');
          return;
        }
        data[field.key] = csv.data.map((r) => ({
          employee_code: r.employee_code.trim(),
          work_date: r.work_date.trim(),
          paid_days: Number(r.paid_days),
        }));
        continue;
      }
      switch (field.kind) {
        case 'number':
          data[field.key] = Number(s);
          break;
        case 'money':
          data[field.key] = Math.round(Number(s) * 100);
          break;
        case 'instant':
          data[field.key] = new Date(s).toISOString();
          break;
        case 'check':
          data[field.key] = f.has(field.key);
          break;
        case 'list':
          data[field.key] = s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
          break;
        default:
          data[field.key] = s;
      }
    }
    if (await submit(data)) form.reset();
  }
  return (
    <form onSubmit={save} className='space-y-3'>
      <div className='grid gap-3 sm:grid-cols-2'>
        {action.fields.map((f) => (
          <label key={f.key} className={'grid gap-1 text-sm ' + (f.kind === 'note' ? 'sm:col-span-2' : '')}>
            <span>{f.label}</span>
            {f.kind === 'choices'
              ? (
                <select
                  className={K_FIELD}
                  aria-label={f.label}
                  name={f.key}
                  required={!f.optional}
                  defaultValue={String(f.value ?? '')}
                >
                  <option value=''>Choose…</option>
                  {f.options?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </select>
              )
              : f.kind === 'note' || f.kind === 'list'
              ? (
                <textarea
                  aria-label={f.label}
                  name={f.key}
                  rows={3}
                  className={K_AREA}
                  required={!f.optional}
                  maxLength={3000}
                  defaultValue={String(f.value ?? '')}
                />
              )
              : f.kind === 'attendance'
              ? <input aria-label={f.label} name={f.key} type='file' accept='.csv,text/csv' />
              : f.kind === 'check'
              ? <input aria-label={f.label} name={f.key} type='checkbox' defaultChecked={f.value === true} />
              : (
                <input
                  aria-label={f.label}
                  name={f.key}
                  className={K_FIELD}
                  required={!f.optional}
                  type={f.kind === 'number' || f.kind === 'money'
                    ? 'number'
                    : f.kind === 'instant'
                    ? 'datetime-local'
                    : f.kind === 'date'
                    ? 'date'
                    : f.kind === 'email'
                    ? 'email'
                    : 'text'}
                  min={f.min}
                  max={f.max}
                  step={f.kind === 'money' || f.kind === 'number' ? 'any' : undefined}
                  maxLength={3000}
                  defaultValue={String(f.value ?? '')}
                />
              )}
          </label>
        ))}
      </div>
      {fileError && <p role='alert'>{fileError}</p>}
      <button disabled={busy} className={K_BTN_PRIMARY} type='submit'>{action.label}</button>
    </form>
  );
}
export function ActionMenu(
  { actions, submit, busy }: {
    actions: ExitAction[];
    submit: (key: string, data: Values) => Promise<boolean>;
    busy: boolean;
  },
) {
  const [selected, setSelected] = useState('');
  const active = actions.find((x) => x.id === selected);
  if (!actions.length) return null;
  return (
    <div className='space-y-4'>
      <label className='grid max-w-md gap-1 text-sm font-medium'>
        Choose an action<select
          aria-label='Choose an action'
          className={K_FIELD}
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value=''>Choose…</option>
          {actions.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
      </label>
      {active && (
        <ExitForm
          key={active.id}
          action={active}
          busy={busy}
          submit={async (data) => {
            const ok = await submit(active.id, data);
            if (ok) setSelected('');
            return ok;
          }}
        />
      )}
    </div>
  );
}
