'use client';
// First 60 days: one lane per new joiner, with induction sessions (squares) and check-ins (circles) on a 60-day line.
import { Avatar, day, daysBetween, Empty, isoDay, s, short, today } from './ui';
import { useCaseDetails } from './useCaseDetails';
import type { Summary } from './types';

const TICKS = [0, 7, 15, 30, 45, 60];
const pos = (n: number) => Math.max(0, Math.min(100, (n / 60) * 100)) + '%';

export function FirstDays({ rows, base, refresh, open }: { rows: Summary[]; base: string; refresh: number; open: (id: string) => void }) {
  const people = rows.filter((r) => r.phase === 'induction');
  const details = useCaseDetails(base, people.map((r) => r.id), refresh);
  const now = today();
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: '1 1 300px' }}>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>First 60 days</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--sub)' }}>{people.length === 1 ? 'One person' : people.length + ' people'} in their first weeks</p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 12, fontWeight: 600, color: 'var(--sub)' }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: '#0284C7' }} />Induction</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span style={{ width: 12, height: 12, borderRadius: '50%', background: '#4F46E5' }} />Check-in done</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span style={{ width: 12, height: 12, borderRadius: '50%', border: '2px solid #4F46E5', boxSizing: 'border-box' }} />Due</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span style={{ width: 12, height: 12, borderRadius: '50%', border: '2px solid #E11D48', boxSizing: 'border-box' }} />Missed</span>
        </div>
      </div>
      {!people.length ? <Empty>Nobody is in their first 60 days right now.</Empty> : (
        <section className={s.card} style={{ overflowX: 'auto' }}>
          <div style={{ minWidth: 940 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 20, padding: '16px 22px 10px' }}>
              <div className={s.lbl} style={{ width: 250, flex: 'none' }}>New joiner</div>
              <div className={s.mono} style={{ position: 'relative', flex: 1, height: 16, fontSize: 11, fontWeight: 700, color: 'var(--mute)' }}>
                {TICKS.map((t) => <span key={t} style={{ position: 'absolute', left: t === 60 ? undefined : pos(t), right: t === 60 ? 0 : undefined, transform: t && t !== 60 ? 'translateX(-50%)' : undefined }}>{t ? t : 'Day 0'}</span>)}
              </div>
              <div className={s.lbl} style={{ width: 150, flex: 'none' }}>Policies · training</div>
            </div>
            {people.map((r) => {
              const c = details[r.id], start = day(c?.flow.actualDate), n = start ? daysBetween(start, now) : null;
              const marked = (c?.tasks || []).filter((t) => ['induction', 'checkin'].includes(t.kind) && day(t.due) && start);
              const count = (kind: string) => { const list = (c?.tasks || []).filter((t) => t.kind === kind); return list.length ? `${list.filter((t) => t.done).length} of ${list.length}` : '–'; };
              return (
                <button type='button' key={r.id} className={`${s.lane} ${s.row}`} onClick={() => open(r.id)} style={{ width: '100%', border: 0, borderTop: '1px solid var(--line2)', background: 'transparent', font: 'inherit', color: 'var(--ink)', textAlign: 'left', cursor: 'pointer' }}>
                  <div style={{ width: 250, flex: 'none', display: 'flex', gap: 12, alignItems: 'center' }}>
                    <Avatar name={r.name} />
                    <div style={{ minWidth: 0 }}><div style={{ fontWeight: 800 }}>{r.name}</div><div style={{ fontSize: 12, color: 'var(--mute)' }}>{[r.role, r.location, n !== null && 'day ' + n].filter(Boolean).join(' · ')}</div></div>
                  </div>
                  <div className={s.trk} aria-label={c ? `${marked.filter((t) => t.done).length} of ${marked.length} sessions done` : 'Loading'}>
                    {n !== null && <div style={{ position: 'absolute', left: 0, width: pos(n), top: 21, height: 2, background: '#4F46E5' }} />}
                    {marked.map((t) => {
                      const at = daysBetween(start!, day(t.due)!), overdue = !t.done && day(t.due)! < now, isToday = !t.done && t.due === isoDay(now);
                      const color = t.kind === 'induction' ? '#0284C7' : '#4F46E5';
                      return (
                        <span key={t.id}>
                          <span className={t.kind === 'induction' ? s.s : s.m} title={t.label + ' · ' + short(t.due)} style={{ left: pos(at), background: t.done ? color : 'var(--card)', border: t.done ? 0 : `2px solid ${overdue ? '#E11D48' : n !== null && at - n <= 7 ? color : 'var(--line)'}`, boxShadow: isToday ? '0 0 0 4px var(--indb)' : undefined }} />
                          {(overdue || isToday) && <span className={s.ml} style={{ left: pos(at), color: overdue ? 'var(--ros)' : 'var(--ind)' }}>{overdue ? 'Missed ' + short(t.due) : 'Today'}</span>}
                        </span>
                      );
                    })}
                  </div>
                  <div style={{ width: 150, flex: 'none', fontSize: 12, fontWeight: 700 }}><span style={{ color: 'var(--amb)' }}>{count('policy')}</span> · <span style={{ color: 'var(--sub)' }}>{count('training')}</span></div>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}
