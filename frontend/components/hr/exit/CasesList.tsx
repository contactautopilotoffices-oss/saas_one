'use client';
// Cases: every exit this person can see, with its route, last day, journey, settlement clock and next step.
import { useState } from 'react';
import { Search } from 'lucide-react';
import { Avatar, Chip, s, short } from '../../candidates/mh2/ui';
import { clockOf, clockTone, nextStep, routeOf, type Row, type Stage, stageInfo, stageOf, STAGES } from './model';
import { ClockBar, clockWords, JourneyBar } from './parts';

export function CasesList({ rows, open, capped, riskOnly, setRiskOnly, search }: {
  rows: Row[];
  open: (id: string) => void;
  capped: boolean;
  search: (text: string) => void;
  riskOnly: boolean;
  setRiskOnly: (v: boolean) => void;
}) {
  const [needle, setNeedle] = useState(''), [stage, setStage] = useState<Stage | 'all'>('all'), [closed, setClosed] = useState(false);
  const q = needle.trim().toLowerCase();
  const visible = rows.filter((r) => closed || !['closed', 'withdrawn'].includes(stageOf(r)));
  const shown = visible.filter((r) =>
    (stage === 'all' || stageOf(r) === stage) &&
    (!q || [r.name, r.code, r.site, r.department, r.designation].some((v) => v?.toLowerCase().includes(q)))
  );
  const hidden = rows.length - rows.filter((r) => !['closed', 'withdrawn'].includes(stageOf(r))).length;
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
        <label style={{ position: 'relative', flex: '0 1 360px', minWidth: 220 }}>
          <Search size={16} aria-hidden style={{ position: 'absolute', left: 14, top: 14, color: 'var(--mute)' }} />
          <input aria-label='Search exits' className={s.fld} style={{ paddingLeft: 40 }} placeholder='Name, code or location' value={needle} onChange={(e) => setNeedle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') search(needle.trim()); }} />
        </label>
        <div role='group' aria-label='Stage' style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {([['all', 'All']] as [Stage | 'all', string][]).concat(STAGES.slice(0, 5).map((x) => [x.id, x.label.split(' ')[0]])).map(([k, l]) => {
            const n = k === 'all' ? visible.length : visible.filter((r) => stageOf(r) === k).length, on = stage === k;
            return (
              <button type='button' key={k} aria-pressed={on} onClick={() => setStage(k)} className={s.chip} style={{ height: 30, background: on ? 'var(--indb)' : 'transparent', color: on ? 'var(--ind)' : 'var(--sub)' }}>
                {l} {n}
              </button>
            );
          })}
        </div>
        <span style={{ flex: 1 }} />
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: 'var(--sub)' }}>
          <input type='checkbox' checked={riskOnly} onChange={(e) => setRiskOnly(e.target.checked)} />At risk only
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: 'var(--sub)' }}>
          <input type='checkbox' checked={closed} onChange={(e) => setClosed(e.target.checked)} />Show closed ({hidden})
        </label>
      </div>

      <section className={s.card} style={{ overflow: 'hidden' }}>
        <div style={{ overflowX: 'auto' }}>
          <table className={s.t} style={{ minWidth: 1050 }}>
            <thead>
              <tr>
                <th scope='col'>Person</th><th scope='col'>Route</th><th scope='col'>Location</th><th scope='col'>Last working day</th>
                <th scope='col'>Journey</th><th scope='col'>Settlement clock</th><th scope='col'>Next step</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const st = stageOf(r), route = routeOf(r.route), clock = clockOf(r), next = nextStep(r);
                const lastDay = r.confirmed || r.proposed || r.absentSince;
                return (
                  <tr key={r.id} onClick={() => open(r.id)} style={{ cursor: 'pointer' }}>
                    <th scope='row'>
                      <button type='button' onClick={(e) => { e.stopPropagation(); open(r.id); }} style={{ display: 'flex', alignItems: 'center', gap: 12, border: 0, background: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', color: 'inherit', fontFamily: 'inherit' }}>
                        <Avatar name={r.name} />
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: 'block', fontWeight: 700, fontSize: 14 }}>{r.name}</span>
                          <span style={{ display: 'block', fontSize: 12, color: 'var(--mute)' }}>{[r.designation, r.code].filter(Boolean).join(' · ')}</span>
                        </span>
                      </button>
                    </th>
                    <td>
                      <Chip tone={route.tone}>{route.label}</Chip>
                      {r.submitted && <div style={{ fontSize: 12, color: 'var(--mute)', marginTop: 4 }}>Since {short(r.submitted)}</div>}
                    </td>
                    <td>{r.site || '—'}<div style={{ fontSize: 12, color: 'var(--mute)' }}>{r.department}</div></td>
                    <td>
                      <b>{lastDay ? short(lastDay) : '—'}</b>
                      <div style={{ fontSize: 12, color: 'var(--mute)' }}>{r.confirmed ? 'Confirmed' : r.absentSince && !r.proposed ? 'Absent since' : r.proposed ? 'Proposed' : 'Not set'}</div>
                    </td>
                    <td>
                      {st === 'withdrawn' ? <Chip>Withdrawn</Chip> : <><JourneyBar stage={st} /><div style={{ fontSize: 12, color: 'var(--mute)', marginTop: 6 }}>{stageInfo(st).label}</div></>}
                    </td>
                    <td>
                      {clock.state === 'running' || clock.state === 'paid'
                        ? <><ClockBar clock={clock} /><div style={{ fontSize: 12, fontWeight: 700, marginTop: 6, color: clock.state === 'paid' ? 'var(--sub)' : `var(--${clockTone(clock)})` }}>{clockWords(clock)}</div></>
                        : <span style={{ fontSize: 12, color: 'var(--mute)' }}>{clockWords(clock)}</span>}
                    </td>
                    <td>
                      {next
                        ? <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, color: next.tone === 'ros' ? 'var(--ros)' : 'var(--ink)' }}><span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', flex: 'none', background: next.tone === 'ros' ? '#E11D48' : next.tone === 'amb' ? '#F59E0B' : next.tone === 'sky' ? '#0284C7' : '#4F46E5' }} />{next.text}</span>
                        : <span style={{ color: 'var(--mute)' }}>—</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!shown.length && <p style={{ margin: 0, padding: '22px 24px', color: 'var(--sub)' }}>No exits match.</p>}
      </section>
      {capped && <p style={{ margin: 0, fontSize: 12, color: 'var(--mute)' }}>Showing the newest {rows.length} exits. Press Enter in the search box to search all of them.</p>}
    </>
  );
}
