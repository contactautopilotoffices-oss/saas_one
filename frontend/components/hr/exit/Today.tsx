'use client';
// Today: what needs this person across every exit they can see, where everyone is, what is coming up and three counts.
// "Needs you" is worked out from the person's own roles on each case, the same roles the server checks on every action.
import { type ReactNode, useState } from 'react';
import { CalendarClock, ClipboardCheck, FileText, IndianRupee, KeyRound, Laptop, Undo2, UserX } from 'lucide-react';
import { Avatar, Chip, day, daysBetween, relative, s, short, today, type Tone, weekday } from '../../candidates/mh2/ui';
import { clockOf, lateBy, openLines, requestWord, type Row, type Stage, stageOf, STAGES, type View } from './model';
import { CardHead } from './parts';

type Item = {
  row: Row;
  kind: 'decision' | 'chase' | 'task';
  title: string;
  sub: string;
  say: string;
  chip: [string, Tone];
  button: string;
  rank: number;
  icon: ReactNode;
};
const icon = (node: ReactNode, tone: Tone) => (
  <span aria-hidden style={{ width: 34, height: 34, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none', background: `var(--${tone}b)`, color: `var(--${tone})` }}>{node}</span>
);
const dueChip = (value?: string | null): [string, Tone] => {
  const d = day(value);
  if (!d) return ['Open', 'amb'];
  const n = daysBetween(today(), d);
  if (n < 0) return [`${-n} day${n === -1 ? '' : 's'} late`, 'ros'];
  if (n === 0) return ['Today', 'amb'];
  return [n === 1 ? 'Due tomorrow' : `Due ${relative(value)}`, 'amb'];
};

export function needsYou(rows: Row[]): Item[] {
  const out: Item[] = [];
  for (const r of rows) {
    const st = stageOf(r);
    if (st === 'closed' || st === 'withdrawn') continue;
    const roles = r.roles || [], has = (...k: string[]) => k.some((x) => roles.includes(x));
    const add = (i: Omit<Item, 'row'>) => out.push({ row: r, ...i });
    if (r.request && roles.includes(r.request.next)) {
      const w = requestWord(r.request);
      add({ kind: 'decision', title: `${r.name} · ${w.toLowerCase()}`, sub: r.request.date ? 'Asked for ' + short(r.request.date) : 'Waiting for your decision', say: `’s ${w.toLowerCase()} needs your decision`, chip: ['Decision', 'ind'], button: 'Decide', rank: 2, icon: icon(<IndianRupee size={16} />, 'ind') });
    }
    if (r.stage === 'submitted' && !r.acknowledged && has('ops')) {
      const chip = dueChip(r.ackDue);
      add({ kind: 'task', title: `${r.name} · acknowledge the resignation`, sub: [r.submitted && 'Received ' + short(r.submitted), r.proposed && 'last day proposed as ' + short(r.proposed)].filter(Boolean).join(' · '), say: '’s resignation needs a written acknowledgement', chip, button: 'Acknowledge', rank: chip[1] === 'ros' ? 0 : 3, icon: icon(<FileText size={16} />, 'amb') });
    }
    if (r.stage === 'notice' && !r.request && has('ops')) {
      add({ kind: 'task', title: `${r.name} · confirm the last working day`, sub: r.proposed ? 'Proposed ' + short(r.proposed) : 'Notice under review', say: '’s last working day is waiting to be confirmed', chip: ['To confirm', 'amb'], button: 'Open case', rank: 4, icon: icon(<CalendarClock size={16} />, 'sky') });
    }
    if (r.stage === 'contact' && has('head', 'ops', 'executive')) {
      add({ kind: 'chase', title: `${r.name} · not reporting${r.absentSince ? ' since ' + short(r.absentSince) : ''}`, sub: `${r.contacts ?? 0} contact attempts recorded`, say: ' is not reporting to work', chip: ['Abandonment', 'pnk'], button: 'Open case', rank: 3, icon: icon(<UserX size={16} />, 'amb') });
    }
    for (const l of openLines(r).filter((x) => x.mine)) {
      const chip = dueChip(l.due);
      add({ kind: 'task', title: `${r.name} · ${l.label}`, sub: `Your clearance${l.mandatory ? '' : ' · optional'} · due ${short(l.due)}`, say: `’s ${l.label} clearance is yours`, chip, button: 'Open case', rank: chip[1] === 'ros' ? 0 : 3, icon: icon(<ClipboardCheck size={16} />, 'vio') });
    }
    const clock = clockOf(r), blocking = openLines(r, true);
    if (clock.state === 'running' && clock.pct >= 50 && has('ops', 'head', 'director')) {
      const over = clock.left < 0;
      add({
        kind: 'chase',
        title: `${r.name} · settlement ${over ? 'overdue' : `due in ${clock.left} day${clock.left === 1 ? '' : 's'}`}`,
        sub: blocking.length ? `${blocking.map((l) => l.label).join(', ')} not cleared` : 'Every mandatory clearance is done',
        say: over ? '’s settlement is overdue' : `’s settlement is due in ${clock.left} days`,
        chip: [over ? `${-clock.left} days over` : `${clock.left} days left`, clock.pct >= 75 ? 'ros' : 'amb'],
        button: 'Open case',
        rank: clock.pct >= 75 ? 0 : 1,
        icon: icon(<CalendarClock size={16} />, 'ros'),
      });
    } else if (has('ops', 'head') && blocking.some((l) => lateBy(l) >= 3 && !l.mine)) {
      const late = blocking.filter((l) => lateBy(l) >= 3), worst = Math.max(...late.map(lateBy));
      add({ kind: 'chase', title: `${r.name} · ${late.map((l) => l.label).join(', ')} not cleared`, sub: worst >= 7 ? 'Escalated to the Director' : 'Escalated to the HOD', say: ` is still waiting on ${late.map((l) => l.label).join(' and ')}`, chip: [`${worst} days late`, 'ros'], button: 'Open case', rank: 1, icon: icon(<Laptop size={16} />, 'ros') });
    }
    if (r.confirmed && !r.revokeAt && has('hod') && !r.itConfirmed) {
      add({ kind: 'task', title: `${r.name} · set when access goes off`, sub: 'Last day ' + short(r.confirmed), say: '’s access removal needs a time', chip: ['To schedule', 'amb'], button: 'Open case', rank: 3, icon: icon(<KeyRound size={16} />, 'vio') });
    }
    if (r.settlement === 'draft' && has('ops')) {
      add({ kind: 'task', title: `${r.name} · settlement input ready to release`, sub: 'Every mandatory clearance is done', say: '’s settlement input is ready to release', chip: ['Ready', 'ind'], button: 'Review', rank: 3, icon: icon(<IndianRupee size={16} />, 'ind') });
    }
    if (r.settlement === 'released' && has('finance')) {
      add({ kind: 'task', title: `${r.name} · record the settlement payment`, sub: 'Released to payroll', say: '’s settlement is waiting for payment', chip: ['Released', 'ind'], button: 'Open case', rank: 3, icon: icon(<IndianRupee size={16} />, 'ind') });
    }
    if (r.settlement === 'paid' && r.letters != null && r.letters < 2 && has('ops')) {
      add({ kind: 'task', title: `${r.name} · release the letters`, sub: r.paidOn ? 'Paid ' + short(r.paidOn) : 'Paid', say: '’s letters are ready to release', chip: ['Paid', 'ind'], button: 'Release', rank: 4, icon: icon(<FileText size={16} />, 'plm') });
    }
    if (r.settlement === 'paid' && r.eligibility === null && has('head')) {
      add({ kind: 'task', title: `${r.name} · set rehire eligibility`, sub: 'Needed before the case closes', say: ' needs a rehire decision', chip: ['Rehire', 'plm'], button: 'Open case', rank: 4, icon: icon(<Undo2 size={16} />, 'plm') });
    }
  }
  return out.sort((a, b) => a.rank - b.rank || a.row.name.localeCompare(b.row.name));
}

function Hero({ items, count, open, go }: { items: Item[]; count: number; open: (id: string) => void; go: (v: View) => void }) {
  const top = items.filter((i, n) => items.findIndex((x) => x.row.id === i.row.id) === n).slice(0, 3);
  const colors = ['#FDA4AF', '#C4B5FD', '#7DD3FC'];
  return (
    <section aria-label='Summary' style={{ background: 'var(--hero)', color: 'var(--onhero)', borderRadius: 26, padding: '26px 30px', display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 20 }}>
      <div style={{ flex: '1 1 460px', minWidth: 0 }}>
        <div className={s.lbl} style={{ color: 'var(--herosub)' }}>Your exits today</div>
        <h2 style={{ margin: '10px 0 0', fontSize: 24, lineHeight: 1.35, fontWeight: 800, letterSpacing: '-.015em', color: 'var(--onhero)' }}>
          {top.length
            ? top.map((i, n) => (
              <span key={i.row.id + i.title}>
                <span style={{ color: colors[n] }}>{i.row.name}</span>{i.say}.{n < top.length - 1 ? ' ' : ''}
              </span>
            ))
            : count ? `Nothing needs you today across ${count} open exit${count === 1 ? '' : 's'}.` : 'No open exits right now.'}
        </h2>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {top[0] && <button type='button' className={s.btn} style={{ background: '#fff', color: '#171b22' }} onClick={() => open(top[0].row.id)}>Open {top[0].row.name.split(' ')[0]}’s case</button>}
        <button type='button' className={s.btn} style={{ background: 'var(--hero2)', color: 'var(--onhero)' }} onClick={() => go('clearance')}>Clearance</button>
        <button type='button' className={s.btn} style={{ background: 'var(--hero2)', color: 'var(--onhero)' }} onClick={() => go('settlement')}>Settlement</button>
      </div>
    </section>
  );
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function Stat({ title, chip, nums, foot }: { title: string; chip: ReactNode; nums: [ReactNode, string][]; foot: string }) {
  return (
    <section className={s.card} style={{ padding: '20px 22px', flex: '1 1 280px', minWidth: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 className={s.h2}>{title}</h2>{chip}</div>
      <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', margin: '16px 0 10px' }}>
        {nums.map(([n, l]) => <div key={l}><div style={{ fontSize: 24, fontWeight: 800 }}>{n}</div><div style={{ fontSize: 12, color: 'var(--mute)' }}>{l}</div></div>)}
      </div>
      <p style={{ margin: 0, fontSize: 12, color: 'var(--mute)' }}>{foot}</p>
    </section>
  );
}

export function Today({ rows, open, go, settlementDays }: { rows: Row[]; open: (id: string) => void; go: (v: View) => void; settlementDays?: number }) {
  const [filter, setFilter] = useState<'all' | 'decision' | 'chase'>('all');
  const items = needsYou(rows), live = rows.filter((r) => !['closed', 'withdrawn'].includes(stageOf(r)));
  const by = (st: Stage) => rows.filter((r) => stageOf(r) === st);
  const lateLines = live.flatMap((r) => openLines(r).filter((l) => lateBy(l) > 0));
  const notes: Record<string, string> = {
    started: `${by('started').filter((r) => r.stage === 'submitted' && !r.acknowledged).length} to acknowledge`,
    notice: plural(by('notice').filter((r) => r.request).length, 'decision') + ' open',
    clearance: plural(by('clearance').flatMap((r) => openLines(r).filter((l) => lateBy(l) > 0)).length, 'line') + ' overdue',
    settlement: `${by('settlement').filter((r) => r.settlement === 'draft').length} ready to release`,
    closure: plural(by('closure').filter((r) => r.letters != null && r.letters < 2).length, 'letter set') + ' to release',
    closed: 'Alumni records',
  };
  const target: Record<string, View> = { started: 'cases', notice: 'cases', clearance: 'clearance', settlement: 'settlement', closure: 'closure', closed: 'closure' };
  const shown = filter === 'all' ? items : items.filter((i) => i.kind === filter);

  // Coming up: the next dated steps, grouped by day.
  const now = today(), events: { date: string; tone: string; what: string; who: string; chip?: [string, Tone] }[] = [];
  for (const r of live) {
    if (r.stage === 'submitted' && !r.acknowledged && r.ackDue) events.push({ date: r.ackDue, tone: '#64748B', what: 'Acknowledge by', who: r.name });
    if (r.confirmed && day(r.confirmed)! >= now) events.push({ date: r.confirmed, tone: '#0284C7', what: 'Last day', who: r.name, chip: r.request?.action === 'withdraw' ? ['Withdrawal open', 'sky'] : undefined });
    if (r.revokeAt && !r.itConfirmed) {
      const at = new Date(r.revokeAt);
      if (at >= now) events.push({ date: r.revokeAt.slice(0, 10), tone: '#7C3AED', what: 'Access off', who: at.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false }) + ' · ' + r.name });
    }
    const c = clockOf(r);
    if (r.deadline && c.state !== 'paid' && c.state !== 'none') {
      events.push({ date: r.deadline, tone: '#D97706', what: 'Settlement due', who: r.name, chip: openLines(r, true).length ? ['Blocked', 'amb'] : c.pct >= 75 ? ['At risk', 'ros'] : undefined });
    }
  }
  const days = [...new Set(events.map((e) => e.date))].sort().filter((d) => day(d)! >= now || events.some((e) => e.date === d && e.what !== 'Last day')).slice(0, 7);

  const paid = rows.filter((r) => r.paidOn && r.deadline), onTime = paid.filter((r) => r.paidOn! <= r.deadline!).length;
  const pastHalf = live.filter((r) => { const c = clockOf(r); return c.state === 'running' && c.pct >= 50; }).length;
  const timeline = settlementDays || live.map((r) => clockOf(r).of).find((n) => n > 0);
  const routes = rows.filter((r) => r.stage !== 'withdrawn');

  return (
    <>
      <Hero items={items} count={live.length} open={open} go={go} />

      <section className={s.card} aria-labelledby='exit-where'>
        <CardHead id='exit-where' title='Where everyone is' side={<span style={{ fontSize: 12, color: 'var(--mute)' }}>{live.length} open · {by('closed').length} closed</span>} />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, padding: '0 22px 22px' }}>
          {STAGES.map((st) => {
            const list = by(st.id);
            return (
              <button
                type='button'
                key={st.id}
                onClick={() => go(target[st.id])}
                style={{ textAlign: 'left', border: 0, borderRadius: 18, padding: '14px 16px 16px', background: `var(--${st.tone}s)`, color: 'var(--ink)', cursor: 'pointer', fontFamily: 'inherit', display: 'flex', flexDirection: 'column', gap: 6 }}
              >
                <span aria-hidden style={{ height: 4, borderRadius: 3, background: st.bar, marginBottom: 6 }} />
                <span style={{ fontWeight: 700, fontSize: 13, color: `var(--${st.tone})` }}>{st.label}</span>
                <span style={{ fontSize: 28, fontWeight: 800, lineHeight: 1 }}>{list.length}</span>
                <span style={{ display: 'flex', minHeight: 26 }}>
                  {list.slice(0, 3).map((r, i) => <Avatar key={r.id} name={r.name} size={26} style={{ marginLeft: i ? -5 : 0 }} />)}
                </span>
                <span style={{ fontSize: 12, fontWeight: 700, color: `var(--${st.tone})` }}>{notes[st.id]}</span>
              </button>
            );
          })}
        </div>
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <section className={s.card} aria-labelledby='exit-needs' style={{ flex: '999 1 560px', minWidth: 0 }}>
          <CardHead
            id='exit-needs'
            title={<>Needs you <span className={s.mono} style={{ color: 'var(--mute)' }}>{items.length}</span></>}
            side={(
              <div role='group' aria-label='Filter' style={{ display: 'inline-flex', background: 'var(--sunk)', borderRadius: 10, padding: 3, gap: 2 }}>
                {([['all', 'All', items.length], ['decision', 'Decisions', items.filter((i) => i.kind === 'decision').length], ['chase', 'Chasing', items.filter((i) => i.kind === 'chase').length]] as const).map(([k, l, n]) => (
                  <button type='button' key={k} aria-pressed={filter === k} onClick={() => setFilter(k)} style={{ padding: '5px 10px', borderRadius: 8, fontSize: 12, fontWeight: 700, border: 0, cursor: 'pointer', fontFamily: 'inherit', background: filter === k ? 'var(--card)' : 'transparent', color: filter === k ? 'var(--ink)' : 'var(--mute)' }}>
                    {l}{k !== 'all' ? ' ' + n : ''}
                  </button>
                ))}
              </div>
            )}
          />
          {shown.map((i, n) => (
            <div key={i.row.id + i.title} className={s.rowBtn} style={{ padding: '12px 22px', borderTop: '1px solid var(--line2)' }}>
              {i.icon}
              <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{i.title}</div>
                <div style={{ fontSize: 12, color: 'var(--mute)' }}>{i.sub}</div>
              </div>
              <Chip tone={i.chip[1]}>{i.chip[0]}</Chip>
              <button type='button' className={`${n === 0 ? s.btn : s.btn2}`} onClick={() => open(i.row.id)}>{i.button}</button>
            </div>
          ))}
          {!shown.length && <p style={{ margin: 0, padding: '18px 22px 22px', color: 'var(--sub)', borderTop: '1px solid var(--line2)' }}>Nothing waiting on you.</p>}
        </section>

        <section className={s.card} aria-labelledby='exit-soon' style={{ flex: '1 1 300px', minWidth: 0 }}>
          <CardHead id='exit-soon' title='Coming up' side={<button type='button' onClick={() => go('settlement')} style={{ border: 0, background: 'none', color: 'var(--ind)', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Settlement</button>} />
          {days.map((d) => {
            const list = events.filter((e) => e.date === d), dt = day(d)!;
            return (
              <div key={d} style={{ display: 'flex', gap: 16, padding: '12px 22px', borderTop: '1px solid var(--line2)' }}>
                <div style={{ width: 38, textAlign: 'center', flex: 'none' }} aria-label={weekday(d)}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--mute)' }}>{dt.toLocaleDateString('en-IN', { weekday: 'short' }).toUpperCase()}</div>
                  <div style={{ fontSize: 22, fontWeight: 800 }}>{dt.getDate()}</div>
                  {dt.getMonth() !== now.getMonth() && <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--mute)' }}>{dt.toLocaleDateString('en-IN', { month: 'short' }).toUpperCase()}</div>}
                </div>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8, justifyContent: 'center', minWidth: 0 }}>
                  {list.map((e, k) => (
                    <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: e.tone, flex: 'none' }} />
                      <span style={{ flex: 1, minWidth: 0 }}><b>{e.what}</b> <span style={{ color: 'var(--sub)' }}>· {e.who}</span></span>
                      {e.chip && <Chip tone={e.chip[1]}>{e.chip[0]}</Chip>}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
          {!days.length && <p style={{ margin: 0, padding: '14px 22px 22px', color: 'var(--sub)', borderTop: '1px solid var(--line2)' }}>No dates coming up.</p>}
        </section>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20 }}>
        <Stat
          title='Settlement timeline'
          chip={timeline ? <Chip tone='amb'>{timeline} days</Chip> : <Chip>Not set</Chip>}
          nums={[[paid.length ? `${onTime} of ${paid.length}` : '—', 'paid on time'], [pastHalf, 'past the halfway mark']]}
          foot='The clock starts on the confirmed last working day'
        />
        <Stat
          title='Clearance'
          chip={<Chip tone='vio'>{live.flatMap((r) => openLines(r)).length} open</Chip>}
          nums={[[lateLines.length, 'overdue'], [lateLines.filter((l) => lateBy(l) >= 7).length, 'with the Director'], [live.reduce((n, r) => n + (r.assetsDue || 0), 0), 'assets to recover']]}
          foot='Overdue lines go to the HOD after 3 days, the Director after 7'
        />
        <Stat
          title='How people left'
          chip={<Chip>All cases</Chip>}
          nums={[
            [routes.filter((r) => r.route === 'resignation').length, 'resigned'],
            [routes.filter((r) => ['probation', 'performance', 'disciplinary'].includes(r.route)).length, 'from other modules'],
            [routes.filter((r) => r.route === 'contract').length, 'contract ended'],
            [routes.filter((r) => r.route === 'abandonment').length, 'abandoned'],
          ]}
          foot='Exit interview themes feed the attrition report'
        />
      </div>
    </>
  );
}
