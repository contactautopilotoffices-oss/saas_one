'use client';
// Joining week: who joins on each day of the chosen week, how ready each person is, and confirming the actual joining.
import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { WorkflowCase } from '../OnboardingCaseForms';
import { Avatar, day, daysBetween, Empty, isoDay, s, short, today } from './ui';
import { useCaseDetails } from './useCaseDetails';
import type { Summary } from './types';

const PREJOIN = ['documents', 'verification', 'approval', 'ready'];
type Mark = { state: 'ok' | 'no' | 'wait'; text: string };

export function readiness(c: WorkflowCase): Mark[] {
  const f = c.flow, marks: Mark[] = [];
  const open = c.documents.filter((d) => d.required && d.status !== 'verified').length;
  marks.push(open ? { state: 'no', text: open + (open === 1 ? ' document open' : ' documents open') } : { state: 'ok', text: 'Documents' });
  marks.push(f.phase === 'approval' ? { state: 'no', text: 'Check decision pending' } : f.phase === 'verification' || f.phase === 'documents' ? { state: 'wait', text: 'Background check running' } : { state: 'ok', text: 'Background' + (f.verification && f.verification !== 'clear' ? ' · ' + f.verification : '') });
  marks.push(f.dateRequest ? { state: 'wait', text: 'New date asked' } : f.candidateResponse || c.candidateNote ? { state: 'ok', text: 'Reconfirmed' } : { state: 'wait', text: 'Not reconfirmed' });
  for (const kind of ['it', 'admin'] as const) {
    const t = c.tasks.find((x) => x.kind === kind), label = kind === 'it' ? 'IT' : 'Admin';
    if (t) marks.push(t.done ? { state: 'ok', text: label + ' done' } : t.ack ? { state: 'ok', text: label + ' acknowledged' } : { state: 'no', text: label + ' not acknowledged' });
  }
  const induction = c.tasks.find((x) => x.kind === 'induction');
  if (induction) marks.push({ state: 'ok', text: 'Induction ' + short(induction.due) });
  marks.push(f.buddy ? { state: 'ok', text: 'Buddy · ' + f.buddy } : { state: 'wait', text: 'No buddy yet' });
  return marks;
}

export function JoiningWeek(
  { rows, base, refresh, open, send }: {
    rows: Summary[];
    base: string;
    refresh: number;
    open: (id: string) => void;
    send: (body: Record<string, unknown>) => Promise<boolean>;
  },
) {
  const now = today();
  const [offset, setOffset] = useState(0), [confirm, setConfirm] = useState<WorkflowCase | null>(null);
  const start = new Date(now);
  start.setDate(now.getDate() + offset * 7);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  const inWeek = rows.filter((r) => {
    const d = day(r.joiningDate);
    return PREJOIN.includes(r.phase) && d && d >= start && d <= end;
  });
  const late = offset === 0 ? rows.filter((r) => PREJOIN.includes(r.phase) && day(r.joiningDate) && day(r.joiningDate)! < start) : [];
  const details = useCaseDetails(base, [...late, ...inWeek].map((r) => r.id), refresh);
  const days = Array.from({ length: 7 }, (_, n) => {
    const d = new Date(start);
    d.setDate(start.getDate() + n);
    return { d, people: inWeek.filter((r) => r.joiningDate === isoDay(d)) };
  }).filter((x) => x.people.length);
  const label = start.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) + ' – ' + end.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: '1 1 300px' }}>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Joining week</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--sub)' }}>{inWeek.length === 1 ? 'One person joins' : inWeek.length + ' people join'} {offset === 0 ? 'in the next seven days' : 'in these seven days'}</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button type='button' className={`${s.btn2} ${s.icon}`} aria-label='Previous week' onClick={() => setOffset((n) => n - 1)}><ChevronLeft size={16} aria-hidden /></button>
          <span style={{ fontWeight: 700, padding: '0 6px', minWidth: 120, textAlign: 'center' }}>{label}</span>
          <button type='button' className={`${s.btn2} ${s.icon}`} aria-label='Next week' onClick={() => setOffset((n) => n + 1)}><ChevronRight size={16} aria-hidden /></button>
          {offset !== 0 && <button type='button' className={s.btn2} onClick={() => setOffset(0)}>From today</button>}
        </div>
      </div>
      {!!late.length && (
        <section className={s.card} style={{ padding: '16px 20px', borderColor: 'var(--rosb)', background: 'var(--ross)' }}>
          <div style={{ fontWeight: 800, color: 'var(--ros)' }}>Joining date passed, not confirmed</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
            {late.map((r) => (
              <button type='button' key={r.id} className={s.btn2} onClick={() => open(r.id)}><Avatar name={r.name} size={24} />{r.name} · {short(r.joiningDate)}</button>
            ))}
          </div>
        </section>
      )}
      {!days.length && <Empty>Nobody is due to join between {label}.</Empty>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(290px,100%),1fr))', gap: 18, alignItems: 'start' }}>
        {days.map(({ d, people }) => {
          const n = daysBetween(now, d);
          return (
            <section key={d.toISOString()} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '0 4px' }}>
                <span style={{ fontSize: 13, fontWeight: 800, color: n === 0 || n === 1 ? 'var(--amb)' : 'var(--sub)' }}>{d.toLocaleDateString('en-IN', { weekday: 'short' }).toUpperCase()}</span>
                <span style={{ fontSize: 26, fontWeight: 800 }}>{d.getDate()}</span>
                <span style={{ fontSize: 13, color: 'var(--mute)' }}>{n === 0 ? 'today · ' : n === 1 ? 'tomorrow · ' : ''}{people.length} joining</span>
              </div>
              {people.map((r) => {
                const c = details[r.id], marks = c ? readiness(c) : [], ok = marks.filter((m) => m.state === 'ok').length, bad = marks.some((m) => m.state === 'no');
                const canJoin = !!c && c.flow.phase === 'ready' && c.permissions.ops && !c.flow.dateRequest;
                return (
                  <article key={r.id} className={s.card} style={{ padding: 18, borderColor: bad ? 'var(--rosb)' : undefined }}>
                    <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                      <Avatar name={r.name} />
                      <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 800, fontSize: 15 }}>{r.name}</div><div style={{ fontSize: 12, color: 'var(--mute)' }}>{[r.role, r.location].filter(Boolean).join(' · ')}</div></div>
                      {c && <div style={{ textAlign: 'right' }}><div style={{ fontSize: 18, fontWeight: 800 }}>{ok}<span style={{ color: 'var(--mute)', fontWeight: 600 }}>/{marks.length}</span></div><div style={{ fontSize: 11, color: 'var(--mute)' }}>ready</div></div>}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: '8px 12px', margin: '16px 0', padding: 14, background: 'var(--sunk)', borderRadius: 14, minHeight: 40 }}>
                      {c === undefined && <span style={{ color: 'var(--mute)', fontSize: 12 }}>Checking…</span>}
                      {c === null && <span style={{ color: 'var(--mute)', fontSize: 12 }}>Details not available to you</span>}
                      {marks.map((m) => <span key={m.text} className={s[m.state]}>{m.text}</span>)}
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {canJoin && <button type='button' className={s.btn} style={{ flex: 1 }} onClick={() => setConfirm(c)}>Confirm joining</button>}
                      <button type='button' className={canJoin ? s.btn2 : s.btn} style={canJoin ? undefined : { flex: 1 }} onClick={() => open(r.id)}>Open case</button>
                    </div>
                  </article>
                );
              })}
            </section>
          );
        })}
      </div>
      {confirm && <ConfirmJoining row={confirm} close={() => setConfirm(null)} send={send} />}
    </>
  );
}

function ConfirmJoining({ row, close, send }: { row: WorkflowCase; close: () => void; send: (body: Record<string, unknown>) => Promise<boolean> }) {
  const [date, setDate] = useState(row.profile.joiningDate || isoDay(today())), [busy, setBusy] = useState(false);
  const marks = readiness(row);
  return (
    <div className={s.dialogBack} onClick={(e) => { if (e.target === e.currentTarget && !busy) close(); }} onKeyDown={(e) => { if (e.key === 'Escape' && !busy) close(); }}>
      <form
        role='dialog'
        aria-modal='true'
        aria-labelledby='confirm-joining-title'
        className={s.dialog}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const ok = await send({ kind: 'command', id: row.caseId, revision: row.flow.revision, input: { action: 'join', date } });
          setBusy(false);
          if (ok) close();
        }}
      >
        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <Avatar name={row.profile.name} size={48} />
          <div>
            <h2 id='confirm-joining-title' style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Confirm {row.profile.name} joined</h2>
            <div style={{ color: 'var(--mute)', fontSize: 13 }}>{[row.profile.role, row.profile.location].filter(Boolean).join(' · ')}</div>
          </div>
        </div>
        <label style={{ display: 'grid', gap: 6 }}>
          <span className={s.lbl}>Actual joining date</span>
          <input type='date' required className={s.fld} value={date} max={isoDay(today())} onChange={(e) => setDate(e.target.value)} autoFocus />
        </label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: '8px 12px', padding: 14, background: 'var(--sunk)', borderRadius: 14 }}>
          {marks.map((m) => <span key={m.text} className={s[m.state]}>{m.text}</span>)}
        </div>
        <p style={{ margin: 0, fontSize: 13, color: 'var(--sub)' }}>This records the actual joining date and starts the first-day tasks.</p>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button type='button' className={s.btn2} onClick={close} disabled={busy}>Cancel</button>
          <button className={s.btn} disabled={busy || !date}>{busy ? 'Confirming…' : 'Confirm joining'}</button>
        </div>
      </form>
    </div>
  );
}
