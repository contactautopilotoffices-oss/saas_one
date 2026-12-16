'use client';
// Probation: every open review with its end date and where the Manager → HOD → HR Head chain stands. Salary never shows.
import type { WorkflowCase } from '../OnboardingCaseForms';
import { Avatar, day, daysBetween, Empty, s, short, today, words } from './ui';
import { useCaseDetails } from './useCaseDetails';
import type { Summary } from './types';

type Step = { role: string; state: 'done' | 'now' | 'wait'; title: string; note: string };
function chain(c: WorkflowCase): Step[] {
  const f = c.flow, steps: [string, typeof f.recommendation][] = [['Manager', f.recommendation], ['HOD', f.hodReview], ['HR Head', f.finalReview]];
  let current = false;
  return steps.map(([role, d], k) => {
    if (d) return { role, state: 'done', title: words(d.outcome), note: d.date ? short(d.date) : 'Decided' };
    if (!current && (f.phase === 'probation' || k === 2)) {
      current = true;
      return { role, state: 'now', title: 'Deciding', note: f.defaultOutcome ? 'Overdue' : 'Waiting on ' + role };
    }
    return { role, state: 'wait', title: 'Not yet', note: 'Waits for ' + steps[k - 1]?.[0] };
  });
}

export function Probation({ rows, base, refresh, open }: { rows: Summary[]; base: string; refresh: number; open: (id: string) => void }) {
  const people = rows.filter((r) => ['probation', 'letter'].includes(r.phase))
    .sort((a, b) => (a.probationEnd || '9999').localeCompare(b.probationEnd || '9999'));
  const details = useCaseDetails(base, people.map((r) => r.id), refresh);
  const now = today();
  return (
    <>
      <div>
        <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Probation</h2>
        <p style={{ margin: '4px 0 0', color: 'var(--sub)' }}>{people.length === 1 ? 'One review' : people.length + ' reviews'} open · salary is never shown here</p>
      </div>
      {!people.length && <Empty>No probation reviews are open.</Empty>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(540px,100%),1fr))', gap: 20 }}>
        {people.map((r) => {
          const c = details[r.id], end = day(r.probationEnd || c?.flow.probationEnd), left = end ? daysBetween(now, end) : null;
          const approved = r.phase === 'letter', urgent = !approved && (!!r.defaultOutcome || (left !== null && left <= 7));
          const steps = c ? chain(c) : [];
          const last = c && [c.flow.finalReview, c.flow.hodReview, c.flow.recommendation].find(Boolean);
          return (
            <article key={r.id} className={s.card} style={{ borderRadius: 24, padding: 22, borderColor: urgent ? 'var(--rosb)' : undefined }}>
              <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
                <Avatar name={r.name} />
                <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                  <div style={{ fontWeight: 800, fontSize: 16 }}>{r.name}</div>
                  <div style={{ fontSize: 12, color: 'var(--mute)' }}>{[r.role, r.location, c?.flow.actualDate && 'joined ' + short(c.flow.actualDate)].filter(Boolean).join(' · ')}</div>
                </div>
                {approved && <span className={s.chip} style={{ background: 'var(--indb)', color: 'var(--ind)' }}>Outcome approved</span>}
                {left !== null && !approved && (
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 26, fontWeight: 800, lineHeight: 1, color: urgent ? 'var(--ros)' : undefined }}>{left < 0 ? -left + ' days over' : left + (left === 1 ? ' day' : ' days')}</div>
                    <div style={{ fontSize: 12, color: 'var(--mute)' }}>ends {short(r.probationEnd || c?.flow.probationEnd)}</div>
                  </div>
                )}
              </div>
              <div className={s.chain}>
                {c === undefined && <div className={s.st} style={{ gridColumn: '1 / -1', color: 'var(--mute)' }}>Loading the review…</div>}
                {c === null && <div className={s.st} style={{ gridColumn: '1 / -1', color: 'var(--mute)' }}>Review details aren&apos;t shared with you</div>}
                {steps.map((st) => (
                  <div key={st.role} className={s.st} style={{ background: st.state === 'done' ? 'var(--inds)' : st.state === 'now' ? (r.defaultOutcome ? 'var(--ross)' : 'var(--ambs)') : undefined }}>
                    <span style={{ fontWeight: 700, color: st.state === 'done' ? 'var(--ind)' : st.state === 'now' ? (r.defaultOutcome ? 'var(--ros)' : 'var(--amb)') : 'var(--mute)' }}>{st.role}</span>
                    <b style={{ textTransform: st.state === 'done' ? 'capitalize' : undefined }}>{st.title}</b>
                    <span style={{ color: st.state === 'wait' ? 'var(--mute)' : 'var(--sub)' }}>{st.note}</span>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ flex: '1 1 220px', fontSize: 13, color: 'var(--sub)' }}>
                  {r.defaultOutcome ? <>Nobody decided in time: <b style={{ color: 'var(--ink)' }}>{words(r.defaultOutcome)}</b> applies by default</> : r.phase === 'letter' ? 'Outcome approved · letter to release' : last ? '“' + last.reason + '”' : 'The manager recommends first'}
                </span>
                <button type='button' className={urgent ? s.btn : s.btn2} onClick={() => open(r.id)}>Open review</button>
              </div>
            </article>
          );
        })}
      </div>
    </>
  );
}
