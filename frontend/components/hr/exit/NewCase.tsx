'use client';
// Starting an exit: an employee's own resignation, or HR recording an approved separation, a contract end or an
// abandonment. Both send the same 'start' command as before; the server works out the notice and the people involved.
import { type FormEvent, useState } from 'react';
import { Check } from 'lucide-react';
import type { Choice, Values } from '../ExitForms';
import { s } from '../../candidates/mh2/ui';
import { routeOf } from './model';

const field = { display: 'grid', gap: 6, fontSize: 13, fontWeight: 700 } as const;

export function Resign({ busy, submit, cancel }: { busy: boolean; submit: (v: Values) => Promise<boolean>; cancel: () => void }) {
  const [date, setDate] = useState(''), [reason, setReason] = useState('');
  async function save(e: FormEvent) {
    e.preventDefault();
    await submit({ route: 'resignation', date, reason });
  }
  return (
    <section className={s.card} style={{ padding: '24px', maxWidth: 620, width: '100%', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>Resign</h2>
        <p style={{ margin: '4px 0 0', color: 'var(--sub)' }}>Your reporting manager, HOD and HR Operations will see this.</p>
      </div>
      <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <label style={field}>Intended last working day<input type='date' className={s.fld} required value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label style={field}>Reason for resigning<textarea className={s.fld} required maxLength={3000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--mute)' }}>HR checks your notice period against your appointment letter. An earlier day needs approval.</p>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='submit' className={s.btn} disabled={busy}>Submit resignation</button>
          <button type='button' className={s.btn2} onClick={cancel}>Cancel</button>
        </div>
      </form>
    </section>
  );
}

const HR_ROUTES: { id: string; sub: string }[] = [
  { id: 'contract', sub: 'A fixed term is over' },
  { id: 'probation', sub: 'Usually arrives from Onboarding' },
  { id: 'performance', sub: 'An approved performance outcome' },
  { id: 'disciplinary', sub: 'An approved disciplinary outcome' },
  { id: 'abandonment', sub: 'Not reporting, no response' },
];

export function NewCase({ employees, head, busy, submit, cancel }: {
  employees: Choice[];
  head: boolean;
  busy: boolean;
  submit: (v: Values) => Promise<boolean>;
  cancel: () => void;
}) {
  const routes = HR_ROUTES.filter((r) => head || r.id !== 'abandonment');
  const [route, setRoute] = useState(routes[0].id), [employee, setEmployee] = useState(''), [reference, setReference] = useState('');
  const [date, setDate] = useState(''), [reason, setReason] = useState('');
  async function save(e: FormEvent) {
    e.preventDefault();
    await submit({ route, employee, reference, date, reason });
  }
  return (
    <section className={s.card} style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 22, fontWeight: 800 }}>New exit case</h2>
        <p style={{ margin: '4px 0 0', color: 'var(--sub)' }}>Resignations come from the employee’s own login.</p>
      </div>
      <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
          <legend className={s.lbl} style={{ marginBottom: 10 }}>Route out</legend>
          <div role='radiogroup' aria-label='Exit route' style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
            {routes.map((r) => {
              const on = route === r.id;
              return (
                <button
                  type='button'
                  role='radio'
                  aria-checked={on}
                  key={r.id}
                  onClick={() => setRoute(r.id)}
                  style={{ display: 'flex', gap: 10, alignItems: 'flex-start', textAlign: 'left', padding: '14px 16px', borderRadius: 16, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--ink)', background: on ? 'var(--inds)' : 'var(--card)', border: on ? '2px solid #4F46E5' : '1px solid var(--line)' }}
                >
                  <span aria-hidden style={{ width: 20, height: 20, borderRadius: '50%', flex: 'none', marginTop: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', background: on ? '#4F46E5' : 'transparent', boxShadow: on ? undefined : 'inset 0 0 0 2px var(--line)', color: '#fff' }}>{on && <Check size={13} strokeWidth={3} />}</span>
                  <span><span style={{ display: 'block', fontWeight: 700 }}>{routeOf(r.id).label}</span><span style={{ display: 'block', fontSize: 12, color: 'var(--mute)', marginTop: 2 }}>{r.sub}</span></span>
                </button>
              );
            })}
          </div>
        </fieldset>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
          <label style={field}>
            Employee
            <select className={s.fld} required value={employee} onChange={(e) => setEmployee(e.target.value)}>
              <option value=''>Choose…</option>
              {employees.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </label>
          <label style={field}>Approved source case or contract reference<input className={s.fld} required maxLength={200} value={reference} onChange={(e) => setReference(e.target.value)} /></label>
          <label style={field}>{route === 'abandonment' ? 'First day absent' : 'Agreed last working day'}<input type='date' className={s.fld} required value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
        <label style={field}>Reason or supporting evidence<textarea className={s.fld} required maxLength={3000} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type='submit' className={s.btn} disabled={busy}>Create exit case</button>
          <button type='button' className={s.btn2} onClick={cancel}>Cancel</button>
        </div>
      </form>
    </section>
  );
}
