'use client';
// Today: the HR desk. Everything here is worked out from the cases the onboarding API already returns.
import { useState } from 'react';
import { CalendarClock, FileWarning, Flag, Hourglass, ShieldAlert, UserRoundCheck } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Avatar, bg, Chip, day, daysBetween, fg, GROUPS, isoDay, relative, s, soft, type Tone, today } from './ui';
import type { Summary, View } from './types';

type Need = { id: string; kind: 'decision' | 'chase'; icon: LucideIcon; tone: Tone; title: string; detail: string; chip: string; chipTone: Tone | 'grey'; action: string; primary?: boolean };

export function needsOf(rows: Summary[]): Need[] {
  const now = today(), out: Need[] = [];
  for (const r of rows) {
    const join = day(r.joiningDate), toJoin = join ? daysBetween(now, join) : null, name = r.name || 'Incomplete handoff';
    const joins = join ? 'Joins ' + relative(r.joiningDate) : 'No joining date';
    if (r.phase === 'approval') {
      out.push({ id: r.id, kind: 'decision', icon: ShieldAlert, tone: 'vio', title: name + ' · background check decision', detail: 'The HR Head and HOD decide before joining', chip: joins, chipTone: toJoin !== null && toJoin <= 7 ? 'ros' : 'grey', action: 'Decide', primary: true });
    } else if (r.phase === 'probation' && r.defaultOutcome) {
      out.push({ id: r.id, kind: 'decision', icon: Hourglass, tone: 'plm', title: name + ' · probation decision overdue', detail: 'The default outcome applies if nobody decides', chip: 'Overdue', chipTone: 'ros', action: 'Open review', primary: true });
    } else if (r.phase === 'probation' && r.probationEnd) {
      const left = daysBetween(now, day(r.probationEnd)!);
      if (left <= 14) out.push({ id: r.id, kind: 'decision', icon: Hourglass, tone: 'plm', title: name + ' · probation ends ' + relative(r.probationEnd), detail: 'Manager, HOD and HR Head review in turn', chip: left < 0 ? 'Past end date' : left + ' days left', chipTone: left <= 7 ? 'ros' : 'amb', action: 'Open review' });
    } else if (['handoff', 'duplicate', 'linked'].includes(r.phase)) {
      out.push({ id: r.id, kind: 'chase', icon: Flag, tone: 'sla', title: name + ' · handoff to review', detail: [r.role, r.location].filter(Boolean).join(' · ') || 'Details missing', chip: r.phase === 'duplicate' ? 'Already admitted' : 'Handoff', chipTone: 'grey', action: 'Review' });
    } else if (r.phase === 'ready' && toJoin !== null && toJoin <= 2) {
      out.push({ id: r.id, kind: 'chase', icon: UserRoundCheck, tone: 'amb', title: name + ' · confirm joining', detail: [r.role, r.location].filter(Boolean).join(' · '), chip: toJoin < 0 ? 'Was due ' + relative(r.joiningDate) : joins, chipTone: toJoin < 0 ? 'ros' : 'amb', action: 'Confirm joining' });
    } else if (['documents', 'verification'].includes(r.phase) && toJoin !== null && toJoin <= 10) {
      out.push({ id: r.id, kind: 'chase', icon: r.phase === 'documents' ? FileWarning : CalendarClock, tone: r.phase === 'documents' ? 'sky' : 'vio', title: name + (r.phase === 'documents' ? ' · documents still open' : ' · background check still running'), detail: [r.role, r.location].filter(Boolean).join(' · '), chip: joins, chipTone: toJoin <= 3 ? 'ros' : 'amb', action: 'Open case' });
    }
  }
  return out;
}

export function Today(
  { rows, counts, total, dashboard, feedback, open, go }: {
    rows: Summary[];
    counts: Record<string, number>;
    total: number;
    dashboard?: { cohorts: { month: string; location: string; count: number }[]; risks: Record<string, number> };
    feedback?: { department: string; responses: number; concerns: number }[];
    open: (id: string) => void;
    go: (v: View) => void;
  },
) {
  const [filter, setFilter] = useState<'all' | 'decision' | 'chase'>('all');
  const now = today(), needs = needsOf(rows), shown = needs.filter((n) => filter === 'all' || n.kind === filter);
  const prejoin = ['documents', 'verification', 'approval', 'ready'];
  const week = Array.from({ length: 7 }, (_, n) => {
    const d = new Date(now);
    d.setDate(d.getDate() + n);
    const key = isoDay(d);
    const events = [
      ...rows.filter((r) => prejoin.includes(r.phase) && r.joiningDate === key).map((r) => ({ id: r.id, dot: '#D97706', what: 'Joins', who: [r.name, r.role].filter(Boolean).join(', '), chip: r.phase === 'ready' ? ['Ready', 'ind'] : r.phase === 'approval' ? ['On hold', 'vio'] : ['Not ready', 'ros'] })),
      ...rows.filter((r) => r.phase === 'probation' && r.probationEnd === key).map((r) => ({ id: r.id, dot: '#A21CAF', what: 'Probation ends', who: r.name, chip: null })),
    ];
    return { d, events };
  }).filter((x) => x.events.length);
  const joiningSoon = rows.filter((r) => {
    const j = day(r.joiningDate);
    return prejoin.includes(r.phase) && j && daysBetween(now, j) >= 0 && daysBetween(now, j) < 7;
  });
  const decision = rows.find((r) => r.phase === 'approval'), docs = rows.find((r) => r.phase === 'documents');
  const groupCount = (phases: string[]) => phases.reduce((n, p) => n + (counts[p] || 0), 0);
  const first = needs[0];
  return (
    <>
      <section style={{ background: 'var(--hero)', color: 'var(--onhero)', borderRadius: 24, padding: '28px 32px', display: 'flex', flexWrap: 'wrap', gap: '24px 40px', alignItems: 'flex-end', justifyContent: 'space-between' }}>
        <div style={{ flex: '1 1 560px', minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--herosub)' }}>Your morning</div>
          <p style={{ margin: '10px 0 0', fontSize: 22, lineHeight: 1.5, fontWeight: 600, maxWidth: 820, textWrap: 'pretty' }}>
            {joiningSoon.length === 0 ? 'Nobody joins in the next seven days. ' : joiningSoon.length === 1 ? 'One person joins in the next seven days. ' : joiningSoon.length + ' people join in the next seven days. '}
            {decision && <><span style={{ color: '#C4B5FD' }}>{decision.name}</span> can&apos;t join until the HR Head and HOD decide on the background check{docs ? ', and ' : '. '}</>}
            {docs && <><span style={{ color: '#7DD3FC' }}>{docs.name}</span> still owes documents. </>}
            {!decision && !docs && (needs.length ? needs.length + (needs.length === 1 ? ' thing needs' : ' things need') + ' you today.' : 'Nothing needs you right now.')}
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          {first && <button type='button' className={s.btn} onClick={() => open(first.id)} style={{ background: '#fff', color: '#17161F' }}>Open {first.title.split(' · ')[0]}&apos;s case</button>}
          <button type='button' className={s.btn} onClick={() => go('joining')} style={{ background: 'var(--hero2)', border: '1px solid var(--hero2)', color: 'var(--onhero)' }}>Joining week</button>
          <button type='button' className={s.btn} onClick={() => go('cases')} style={{ background: 'var(--hero2)', border: '1px solid var(--hero2)', color: 'var(--onhero)' }}>All cases</button>
        </div>
      </section>

      <section aria-label='Where everyone is' className={s.card} style={{ borderRadius: 24, padding: '22px 24px 24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h2 className={s.h2}>Where everyone is</h2>
          <span style={{ fontSize: 13, color: 'var(--mute)' }}>{total} cases · {needs.length} need you</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(160px,100%),1fr))', gap: 14, marginTop: 18 }}>
          {GROUPS.map((g) => {
            const people = rows.filter((r) => g.phases.includes(r.phase)), n = groupCount(g.phases);
            const note = g.id === 'background' ? (counts.approval ? counts.approval + ' awaiting decision' : 'None waiting on you')
              : g.id === 'probation' ? (people.filter((r) => r.defaultOutcome).length ? people.filter((r) => r.defaultOutcome).length + ' decision overdue' : 'On track')
              : g.id === 'handoff' ? ((counts.duplicate || 0) + (counts.linked || 0) ? (counts.duplicate || 0) + (counts.linked || 0) + ' identity check' : 'Ready to review')
              : g.id === 'ready' ? (needs.filter((x) => x.action === 'Confirm joining').length ? needs.filter((x) => x.action === 'Confirm joining').length + ' to confirm' : 'Waiting for joining day')
              : g.id === 'documents' ? (needs.filter((x) => x.icon === FileWarning).length ? needs.filter((x) => x.icon === FileWarning).length + ' joining soon' : 'Collecting')
              : 'In their first weeks';
            const warn = /overdue|joining soon|to confirm|awaiting/.test(note);
            return (
              <button type='button' key={g.id} onClick={() => go(g.id === 'first' ? 'first' : g.id === 'probation' ? 'probation' : g.id === 'ready' ? 'joining' : 'cases')} style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 16, borderRadius: 18, background: soft(g.tone), color: 'var(--ink)', border: 0, textAlign: 'left', cursor: 'pointer', font: 'inherit' }}>
                <span style={{ height: 5, borderRadius: 9, background: g.bar, alignSelf: 'stretch' }} />
                <span style={{ fontSize: 13, fontWeight: 700, color: fg(g.tone) }}>{g.label}</span>
                <span style={{ fontSize: 34, fontWeight: 800, lineHeight: 1 }}>{n}</span>
                <span style={{ display: 'flex', minHeight: 34 }}>
                  {people.slice(0, 3).map((r, k) => <Avatar key={r.id} name={r.name} style={k ? { marginLeft: -8 } : undefined} />)}
                  {n > 3 && <span className={s.av} style={{ background: 'var(--card)', color: 'var(--sub)', marginLeft: -8 }}>+{n - 3}</span>}
                </span>
                <span style={{ fontSize: 12, fontWeight: 700, color: warn ? 'var(--ros)' : fg(g.tone) }}>{note}</span>
              </button>
            );
          })}
        </div>
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 22, alignItems: 'flex-start' }}>
        <section aria-label='Needs you' className={s.card} style={{ flex: '3 1 560px', minWidth: 0, borderRadius: 24, overflow: 'hidden' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '20px 24px 14px', flexWrap: 'wrap' }}>
            <h2 className={s.h2}>Needs you <span className={s.mono} style={{ color: 'var(--mute)', fontWeight: 500 }}>{needs.length}</span></h2>
            <div role='group' aria-label='Filter' style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {([['all', 'All'], ['decision', 'Decisions ' + needs.filter((n) => n.kind === 'decision').length], ['chase', 'Chasing ' + needs.filter((n) => n.kind === 'chase').length]] as const).map(([k, label]) => (
                <button type='button' key={k} aria-pressed={filter === k} onClick={() => setFilter(k)} className={s.chip} style={{ height: 30, background: filter === k ? 'var(--pri)' : 'var(--sunk)', color: filter === k ? 'var(--onpri)' : 'var(--sub)' }}>{label}</button>
              ))}
            </div>
          </div>
          {shown.map((n) => (
            <div key={n.id + n.title} className={`${s.row} ${s.rowBtn}`}>
              <span style={{ width: 40, height: 40, borderRadius: 12, background: bg(n.tone), color: fg(n.tone), display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}><n.icon size={19} aria-hidden /></span>
              <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{n.title}</div>
                <div style={{ fontSize: 13, color: 'var(--mute)', marginTop: 2 }}>{n.detail}</div>
              </div>
              <Chip tone={n.chipTone}>{n.chip}</Chip>
              <button type='button' className={n.primary ? s.btn : s.btn2} style={{ minHeight: 36 }} onClick={() => open(n.id)}>{n.action}</button>
            </div>
          ))}
          {!shown.length && <p style={{ margin: 0, padding: '18px 24px 24px', color: 'var(--sub)', borderTop: '1px solid var(--line2)' }}>Nothing here. Every case is moving on its own.</p>}
        </section>

        <section aria-label='Next seven days' className={s.card} style={{ flex: '2 1 360px', minWidth: 0, borderRadius: 24, padding: '20px 22px 10px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <h2 className={s.h2}>Next seven days</h2>
            <button type='button' onClick={() => go('joining')} style={{ border: 0, background: 'transparent', color: 'var(--ind)', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}>Joining week</button>
          </div>
          {week.map(({ d, events }, k) => (
            <div key={d.toISOString()} style={{ display: 'flex', gap: 16, padding: '16px 0', borderBottom: k < week.length - 1 ? '1px solid var(--line2)' : 0 }}>
              <div style={{ width: 46, flex: 'none', textAlign: 'center' }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--mute)' }}>{d.toLocaleDateString('en-IN', { weekday: 'short' }).toUpperCase()}</div>
                <div style={{ fontSize: 22, fontWeight: 800 }}>{d.getDate()}</div>
              </div>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
                {events.map((e) => (
                  <button type='button' key={e.what + e.id} onClick={() => open(e.id)} style={{ display: 'flex', gap: 10, alignItems: 'center', border: 0, background: 'transparent', padding: 0, textAlign: 'left', font: 'inherit', color: 'var(--ink)', cursor: 'pointer' }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: e.dot, flex: 'none' }} />
                    <span style={{ flex: 1, minWidth: 0 }}><b>{e.what}</b> · {e.who}</span>
                    {e.chip && <Chip tone={e.chip[1] as Tone} style={{ height: 22 }}>{e.chip[0]}</Chip>}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {!week.length && <p style={{ margin: '14px 0', color: 'var(--sub)' }}>No joining days or probation end dates this week.</p>}
        </section>
      </div>

      {(dashboard || !!feedback?.length) && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(300px,100%),1fr))', gap: 22 }}>
          {dashboard && Object.keys(dashboard.risks).length > 0 && (
            <StatCard title='Risks to watch' chip={Object.values(dashboard.risks).reduce((a, b) => a + b, 0) + ' open'} chipTone='amb' stats={Object.entries(dashboard.risks).slice(0, 3)} note='Counted across the cases you can see' />
          )}
          {dashboard && dashboard.cohorts.length > 0 && (
            <StatCard
              title='Joined by month'
              chip={dashboard.cohorts.length + ' groups'}
              chipTone='ind'
              stats={Object.entries(dashboard.cohorts.reduce<Record<string, number>>((m, c) => ({ ...m, [monthWord(c.month)]: (m[monthWord(c.month)] || 0) + c.count }), {})).slice(-3)}
              note={'Most recent: ' + dashboard.cohorts.map((c) => c.location).slice(-1)[0]}
            />
          )}
          {!!feedback?.length && (
            <StatCard
              title='First-week feedback'
              chip={(() => { const c = feedback.reduce((n, f) => n + f.concerns, 0); return c === 1 ? '1 concern' : c + ' concerns'; })()}
              chipTone={feedback.some((f) => f.concerns) ? 'ros' : 'ind'}
              stats={[['responses', feedback.reduce((n, f) => n + f.responses, 0)], ['departments', feedback.length], ['concerns', feedback.reduce((n, f) => n + f.concerns, 0)]]}
              note={feedback.filter((f) => f.concerns).map((f) => f.department).join(', ') || 'No concerns raised'}
            />
          )}
        </div>
      )}
    </>
  );
}

function monthWord(value: string) {
  const m = /^(\d{4})-(\d{2})/.exec(value);
  return m ? new Date(+m[1], +m[2] - 1, 1).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }) : value;
}

function StatCard({ title, chip, chipTone, stats, note }: { title: string; chip: string; chipTone: Tone; stats: [string, number][]; note: string }) {
  return (
    <section className={s.card} style={{ borderRadius: 24, padding: '20px 22px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <h2 className={s.h2} style={{ fontSize: 15 }}>{title}</h2>
        <Chip tone={chipTone}>{chip}</Chip>
      </div>
      <div style={{ display: 'flex', gap: 28, marginTop: 16, flexWrap: 'wrap' }}>
        {stats.map(([label, n]) => (
          <div key={label}><div style={{ fontSize: 26, fontWeight: 800 }}>{n}</div><div style={{ fontSize: 12, color: 'var(--mute)' }}>{label}</div></div>
        ))}
      </div>
      <div style={{ marginTop: 14, fontSize: 13, color: 'var(--mute)' }}>{note}</div>
    </section>
  );
}


