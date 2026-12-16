'use client';
// The three cross-case boards: Clearance (who still has to sign off, and what is late), Settlement (the statutory clock
// for every exit) and Letters and closure (what each case still needs before it closes, then the alumni record).
// All of it is read from the list rows; actions stay on the case page.
import { type ReactNode, useState } from 'react';
import { Check, KeyRound, Minus } from 'lucide-react';
import { Avatar, Chip, s, short, stamp, type Tone } from '../../candidates/mh2/ui';
import { clockOf, clockTone, ELIGIBILITY, lateBy, lineState, openLines, routeOf, type Row, stageOf } from './model';
import { CardHead, ClockBar, clockWords } from './parts';

const Person = ({ r, open }: { r: Row; open: (id: string) => void }) => (
  <button type='button' onClick={() => open(r.id)} style={{ display: 'flex', alignItems: 'center', gap: 10, border: 0, background: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', color: 'inherit', fontFamily: 'inherit' }}>
    <Avatar name={r.name} size={30} />
    <span style={{ minWidth: 0 }}>
      <span style={{ display: 'block', fontWeight: 700 }}>{r.name}</span>
      <span style={{ display: 'block', fontSize: 12, color: 'var(--mute)' }}>{[r.site, r.code].filter(Boolean).join(' · ')}</span>
    </span>
  </button>
);
function Tile({ label, value, note, tone }: { label: string; value: ReactNode; note: string; tone: Tone }) {
  return (
    <div style={{ flex: '1 1 200px', minWidth: 0, borderRadius: 20, padding: '16px 18px', background: `var(--${tone}s)` }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: `var(--${tone})` }}>{label}</div>
      <div style={{ fontSize: 30, fontWeight: 800, margin: '6px 0 2px' }}>{value}</div>
      <div style={{ fontSize: 12, color: 'var(--mute)' }}>{note}</div>
    </div>
  );
}
const Empty = ({ children }: { children: ReactNode }) => <p style={{ margin: 0, padding: '4px 22px 22px', color: 'var(--sub)' }}>{children}</p>;
const live = (rows: Row[]) => rows.filter((r) => !['closed', 'withdrawn'].includes(stageOf(r)));

export function Clearance({ rows, open }: { rows: Row[]; open: (id: string) => void }) {
  const cases = live(rows).filter((r) => (r.lines || []).length && ['clearance', 'settlement'].includes(stageOf(r)));
  const counts = new Map<string, number>();
  for (const r of cases) for (const l of r.lines || []) counts.set(l.label, (counts.get(l.label) || 0) + 1);
  const labels = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)! || a.localeCompare(b)).slice(0, 8);
  const late = live(rows).flatMap((r) => openLines(r).filter((l) => lateBy(l) > 0).map((l) => ({ r, l, by: lateBy(l) }))).sort((a, b) => b.by - a.by);
  const access = live(rows).filter((r) => r.confirmed && !r.itConfirmed);
  const assets = live(rows).filter((r) => r.assetsDue);
  return (
    <>
      <section className={s.card} aria-labelledby='exit-matrix'>
        <CardHead id='exit-matrix' title='Clearance by person' side={<span style={{ fontSize: 12, color: 'var(--mute)' }}>{cases.length} before payment</span>} />
        {cases.length
          ? (
            <div style={{ overflowX: 'auto' }}>
              <table className={s.t} style={{ minWidth: 300 + labels.length * 130 }}>
                <thead><tr><th scope='col'>Person</th>{labels.map((l) => <th scope='col' key={l}>{l}</th>)}</tr></thead>
                <tbody>
                  {cases.map((r) => (
                    <tr key={r.id}>
                      <th scope='row'><Person r={r} open={open} /></th>
                      {labels.map((label) => {
                        const l = (r.lines || []).find((x) => x.label === label);
                        if (!l) return <td key={label}><Minus size={14} aria-label='Not needed' style={{ color: 'var(--mute)' }} /></td>;
                        const st = lineState(l);
                        return <td key={label}>{l.state === 'cleared' ? <span className={s.ok}>Cleared</span> : <Chip tone={st.tone}>{st.label}</Chip>}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
          : <Empty>No exits are in clearance.</Empty>}
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <section className={s.card} aria-labelledby='exit-late' style={{ flex: '999 1 520px', minWidth: 0 }}>
          <CardHead id='exit-late' title={<>Late lines <span className={s.mono} style={{ color: 'var(--mute)' }}>{late.length}</span></>} side={<span style={{ fontSize: 12, color: 'var(--mute)' }}>HOD after 3 days · Director after 7</span>} />
          {late.map(({ r, l, by }) => (
            <div key={r.id + l.label} className={s.rowBtn} style={{ padding: '12px 22px' }}>
              <div style={{ flex: '0 0 260px', minWidth: 0 }}><Person r={r} open={open} /></div>
              <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{l.label}</div>
                <div style={{ fontSize: 12, color: 'var(--mute)' }}>{[l.owner, 'due ' + short(l.due)].filter(Boolean).join(' · ')}</div>
              </div>
              <Chip tone='ros'>{by} day{by === 1 ? '' : 's'} late</Chip>
              {by >= 3 && <Chip tone='amb'>HOD told</Chip>}
              {by >= 7 && <Chip tone='plm'>Director told</Chip>}
            </div>
          ))}
          {!late.length && <Empty>Nothing is late.</Empty>}
        </section>

        <section className={s.card} aria-labelledby='exit-access' style={{ flex: '1 1 320px', minWidth: 0 }}>
          <CardHead id='exit-access' title='Access and assets' />
          {access.map((r) => (
            <div key={r.id} className={s.rowBtn} style={{ padding: '12px 22px' }}>
              <span aria-hidden style={{ width: 32, height: 32, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--viob)', color: 'var(--vio)', flex: 'none' }}><KeyRound size={15} /></span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <button type='button' onClick={() => open(r.id)} style={{ border: 0, background: 'none', padding: 0, cursor: 'pointer', fontWeight: 700, color: 'inherit', fontFamily: 'inherit' }}>{r.name}</button>
                <div style={{ fontSize: 12, color: 'var(--mute)' }}>
                  {r.revoked ? 'Removed · IT to confirm' : r.revokeAt ? 'Access off ' + stamp(r.revokeAt) : 'Last day ' + short(r.confirmed) + ' · time not set'}
                </div>
              </div>
              {!!r.assetsDue && <Chip tone='ros'>{r.assetsDue} asset{r.assetsDue === 1 ? '' : 's'}</Chip>}
            </div>
          ))}
          {assets.filter((r) => !access.includes(r)).map((r) => (
            <div key={r.id} className={s.rowBtn} style={{ padding: '12px 22px' }}>
              <div style={{ flex: 1, minWidth: 0 }}><Person r={r} open={open} /></div>
              <Chip tone='ros'>{r.assetsDue} asset{r.assetsDue === 1 ? '' : 's'} to return</Chip>
            </div>
          ))}
          {!access.length && !assets.length && <Empty>Every leaver’s access is off and assets are back.</Empty>}
        </section>
      </div>
    </>
  );
}

const SETTLEMENT_WORDS: Record<string, [string, Tone]> = {
  paid: ['Paid', 'ind'],
  released: ['Released to payroll', 'sky'],
  draft: ['Input ready', 'vio'],
  inputs: ['Inputs recorded', 'amb'],
  pending: ['Not started', 'sla'],
};

export function Settlement({ rows, open }: { rows: Row[]; open: (id: string) => void }) {
  const cases = live(rows).filter((r) => clockOf(r).state === 'running' || clockOf(r).state === 'waiting');
  const running = cases.filter((r) => clockOf(r).state === 'running').sort((a, b) => clockOf(b).pct - clockOf(a).pct);
  const waiting = cases.filter((r) => clockOf(r).state === 'waiting');
  const notStarted = live(rows).filter((r) => clockOf(r).state === 'none');
  const paid = rows.filter((r) => r.paidOn && r.deadline), onTime = paid.filter((r) => r.paidOn! <= r.deadline!).length;
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
        <Tile label='Clock running' value={running.length} note={`${running.filter((r) => clockOf(r).pct >= 50).length} past the halfway mark`} tone='amb' />
        <Tile label='Ready to release' value={live(rows).filter((r) => r.settlement === 'draft').length} note='Mandatory clearances done' tone='vio' />
        <Tile label='With payroll' value={live(rows).filter((r) => r.settlement === 'released').length} note='Released, awaiting payment' tone='sky' />
        <Tile label='Paid on time' value={paid.length ? `${onTime}/${paid.length}` : '—'} note='Every exit with a recorded payment' tone='ind' />
      </div>

      <section className={s.card} aria-labelledby='exit-register'>
        <CardHead id='exit-register' title='Settlement register' side={<span style={{ fontSize: 12, color: 'var(--mute)' }}>Alerts at 50%, 75% and 90%</span>} />
        {running.length || waiting.length
          ? (
            <div style={{ overflowX: 'auto' }}>
              <table className={s.t} style={{ minWidth: 880 }}>
                <thead><tr><th scope='col'>Person</th><th scope='col'>Last day</th><th scope='col'>Due</th><th scope='col'>Clock</th><th scope='col'>Input</th><th scope='col'>Blocking</th></tr></thead>
                <tbody>
                  {[...running, ...waiting].map((r) => {
                    const c = clockOf(r), block = openLines(r, true), [word, tone] = SETTLEMENT_WORDS[r.settlement || 'pending'] || SETTLEMENT_WORDS.pending;
                    return (
                      <tr key={r.id}>
                        <th scope='row'><Person r={r} open={open} /></th>
                        <td style={{ whiteSpace: 'nowrap' }}>{short(r.confirmed)}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{short(r.deadline)}</td>
                        <td><ClockBar clock={c} /><div style={{ fontSize: 12, fontWeight: 700, marginTop: 6, color: c.state === 'running' ? `var(--${clockTone(c)})` : 'var(--mute)' }}>{clockWords(c)}</div></td>
                        <td><Chip tone={tone}>{word}</Chip></td>
                        <td style={{ color: block.length ? 'var(--ros)' : 'var(--mute)', fontWeight: block.length ? 600 : 400 }}>{block.length ? block.map((l) => l.label).join(', ') : 'Nothing'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
          : <Empty>No settlement clocks are running.</Empty>}
      </section>

      {!!notStarted.length && (
        <section className={s.card} aria-labelledby='exit-noclock'>
          <CardHead id='exit-noclock' title='Clock not started' side={<span style={{ fontSize: 12, color: 'var(--mute)' }}>Starts when the last day is confirmed</span>} />
          {notStarted.map((r) => (
            <div key={r.id} className={s.rowBtn} style={{ padding: '12px 22px' }}>
              <div style={{ flex: 1, minWidth: 0 }}><Person r={r} open={open} /></div>
              <span style={{ fontSize: 13, color: 'var(--sub)' }}>{r.proposed ? 'Proposed ' + short(r.proposed) : r.absentSince ? 'Absent since ' + short(r.absentSince) : 'No date yet'}</span>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

async function readAttrition(url: string): Promise<Attrition> {
  const res = await fetch(url, { cache: 'no-store' }), value = await res.json();
  if (!res.ok) throw new Error(value.error || 'Unable to load the attrition summary.');
  return value;
}
type Attrition = { asOf: string; stale: boolean; rows: { month: string; department: string; location: string; reason: string; theme: string; exits: number; late_settlements: number; tenure_days: number | null }[] };

function Check2({ done, children }: { done: boolean | null | undefined; children: ReactNode }) {
  return (
    <li style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: done ? 'var(--sub)' : 'var(--ink)', fontWeight: done ? 500 : 700 }}>
      <span aria-hidden style={{ width: 18, height: 18, borderRadius: 6, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', background: done ? '#4F46E5' : 'transparent', boxShadow: done ? undefined : 'inset 0 0 0 2px var(--line)', color: '#fff' }}>
        {done && <Check size={12} strokeWidth={3} />}
      </span>
      <span>{children}<span className='sr-only'>{done ? ' · done' : ' · to do'}</span></span>
    </li>
  );
}

export function Closure({ rows, open, base }: { rows: Row[]; open: (id: string) => void; base: string }) {
  const [report, setReport] = useState<Attrition | null>(null), [error, setError] = useState('');
  const closing = live(rows).filter((r) => stageOf(r) === 'closure');
  const alumni = rows.filter((r) => r.stage === 'closed');
  return (
    <>
      <section className={s.card} aria-labelledby='exit-closing'>
        <CardHead id='exit-closing' title={<>Ready to close <span className={s.mono} style={{ color: 'var(--mute)' }}>{closing.length}</span></>} side={<span style={{ fontSize: 12, color: 'var(--mute)' }}>Settlement paid</span>} />
        {closing.length
          ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 14, padding: '0 22px 22px' }}>
              {closing.map((r) => (
                <div key={r.id} style={{ border: '1px solid var(--line)', borderRadius: 18, padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <Person r={r} open={open} />
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <Check2 done>Settlement paid{r.paidOn ? ' ' + short(r.paidOn) : ''}</Check2>
                    {r.letters != null && <Check2 done={r.letters >= 2}>Relieving and experience letters</Check2>}
                    {r.eligibility !== undefined && <Check2 done={!!r.eligibility}>Rehire eligibility</Check2>}
                    {r.interviewed != null && <Check2 done={r.interviewed}>Exit interview</Check2>}
                    {r.signed !== undefined && <Check2 done={r.signed}>Handover signed off</Check2>}
                    {r.itConfirmed !== undefined && <Check2 done={r.itConfirmed}>IT confirmed access is off</Check2>}
                  </ul>
                  <button type='button' className={`${s.btn2} ${s.small}`} style={{ alignSelf: 'flex-start' }} onClick={() => open(r.id)}>Open case</button>
                </div>
              ))}
            </div>
          )
          : <Empty>No paid exits are waiting to close.</Empty>}
      </section>

      <section className={s.card} aria-labelledby='exit-alumni'>
        <CardHead id='exit-alumni' title={<>Alumni <span className={s.mono} style={{ color: 'var(--mute)' }}>{alumni.length}</span></>} />
        {alumni.length
          ? (
            <div style={{ overflowX: 'auto' }}>
              <table className={s.t} style={{ minWidth: 720 }}>
                <thead><tr><th scope='col'>Person</th><th scope='col'>Route</th><th scope='col'>Last day</th><th scope='col'>Settled</th><th scope='col'>Rehire</th></tr></thead>
                <tbody>
                  {alumni.map((r) => {
                    const route = routeOf(r.route), el = r.eligibility ? ELIGIBILITY[r.eligibility] : null;
                    return (
                      <tr key={r.id}>
                        <th scope='row'><Person r={r} open={open} /></th>
                        <td><Chip tone={route.tone}>{route.label}</Chip></td>
                        <td style={{ whiteSpace: 'nowrap' }}>{short(r.confirmed) || '—'}</td>
                        <td style={{ whiteSpace: 'nowrap' }}>{r.paidOn ? short(r.paidOn) + (r.deadline && r.paidOn > r.deadline ? ' · late' : '') : '—'}</td>
                        <td>{el ? <Chip tone={el.tone}>{el.label}</Chip> : <span style={{ color: 'var(--mute)' }}>—</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
          : <Empty>No closed exits yet.</Empty>}
      </section>

      <section className={s.card} aria-labelledby='exit-attrition'>
        <CardHead
          id='exit-attrition'
          title='Attrition summary'
          side={(
            <button
              type='button'
              className={`${s.btn2} ${s.small}`}
              onClick={() => readAttrition(base + '&analytics=1').then((a) => { setReport(a); setError(''); }).catch((e) => {
                setReport((p) => (p ? { ...p, stale: true } : p));
                setError(e.message);
              })}
            >
              {report ? 'Refresh' : 'Load summary'}
            </button>
          )}
        />
        {error && <p role='alert' style={{ margin: 0, padding: '0 22px 12px', color: 'var(--ros)', fontWeight: 600 }}>{error}</p>}
        {report && (
          <>
            <p style={{ margin: 0, padding: '0 22px 12px', fontSize: 12, color: 'var(--mute)' }}>
              {report.stale ? 'Refresh failed. Last successful update' : 'Updated'} {new Date(report.asOf).toLocaleString('en-IN')}
            </p>
            {report.rows.length
              ? (
                <div style={{ overflowX: 'auto' }}>
                  <table className={s.t} style={{ minWidth: 860 }}>
                    <thead><tr><th scope='col'>Month</th><th scope='col'>Department</th><th scope='col'>Location</th><th scope='col'>Reason</th><th scope='col'>Theme</th><th scope='col'>Exits</th><th scope='col'>Average tenure</th><th scope='col'>Late settlements</th></tr></thead>
                    <tbody>
                      {report.rows.map((a, i) => (
                        <tr key={i}>
                          <td>{a.month}</td><td>{a.department}</td><td>{a.location}</td><td>{a.reason}</td><td>{a.theme}</td>
                          <td><b>{a.exits}</b></td><td>{a.tenure_days != null ? a.tenure_days + ' days' : '—'}</td><td>{a.late_settlements}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
              : <Empty>No reportable groups for your access.</Empty>}
          </>
        )}
      </section>
    </>
  );
}
