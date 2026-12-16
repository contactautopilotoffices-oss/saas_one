'use client';
// One exit case, after the approved canvas prototype (owner 2026-12-16): who is leaving and how far they are, what blocks
// the settlement, the clearance lines, assets, handover and activity, and on the side the settlement input (financial
// roles only), access removal, the exit interview (HR only), the details and documents. Every action opens a dialog and
// is sent to the same mh6 command as before; caseActions decides which ones this person sees.
import { type FormEvent, type ReactNode, useState } from 'react';
import { ArrowLeft, Download, Laptop, Lock } from 'lucide-react';
import { type Choice, ExitForm, type ExitAction, type Values } from '../ExitForms';
import { caseActions, type ExitDetail, rupees, stageName } from '../ExitCase';
import { Avatar, Chip, day, s, short, stamp, words } from '../../candidates/mh2/ui';
import { clockOf, type Line, lineState, openLines, roleWord, requestWord, routeOf, type Row, stageInfo, stageOf, STAGES } from './model';
import { CardHead, ClockBar, clockWords, Dialog } from './parts';
import { DecisionDialog, InterviewDialog } from './dialogs';

type Send = (action: string, v: Values) => Promise<boolean>;

/** The list row shape, rebuilt from the case so the stage and clock read the same everywhere. */
export function rowFromDetail(d: ExitDetail, summary?: Row): Row {
  const lines: Line[] = d.lines.map((l) => ({ label: l.label, state: l.state, due: l.due, mandatory: l.mandatory, owner: l.owner, mine: l.mine, escalated: l.escalated }));
  const settlement: Row['settlement'] = d.paidOn ? 'paid' : d.statements.some((x) => x.released) || d.paymentStatus === 'Released' ? 'released' : d.statements.length ? 'draft' : summary?.settlement || 'pending';
  return {
    ...(summary || {} as Row),
    id: d.id,
    name: d.employee,
    code: d.code,
    stage: d.stage,
    route: d.route,
    confirmed: d.confirmed,
    deadline: d.deadline,
    paidOn: d.paidOn,
    lines,
    settlement,
    request: d.request ? { action: d.request.action, next: d.request.next, date: d.request.date } : null,
    department: d.department ?? summary?.department ?? null,
    remaining: d.daysRemaining,
    mine: d.roles.includes('self'),
    risk: summary?.risk ?? false,
    created_at: summary?.created_at || '',
    letters: d.letters.filter((l) => l.issued && ['relieving', 'experience'].includes(l.kind)).length,
    eligibility: d.eligibility ?? summary?.eligibility,
  };
}

const EVENT_WORDS: Record<string, string> = {
  started: 'Case opened', ack: 'Acknowledged the resignation', confirm: 'Confirmed the last working day', closed: 'Closed the case',
  interview: 'Recorded the exit interview', sign: 'Signed off the handover', handover: 'Added a handover item', it_confirm: 'Confirmed access is off',
  schedule: 'Scheduled access removal', release: 'Released the settlement input', pay: 'Recorded the payment', letters: 'Released the letters',
  generate: 'Generated the settlement input', inputs: 'Recorded payroll inputs', clear: 'Cleared a line', hold: 'Put a line on hold',
  eligibility: 'Recorded rehire eligibility', withdraw: 'Asked to withdraw', decide: 'Recorded a decision', variation: 'Asked for a notice change',
};
const eventWord = (e: string) => EVENT_WORDS[e] || words(e).replace(/^\w/, (c) => c.toUpperCase());

function Kv({ rows }: { rows: [string, ReactNode][] }) {
  const shown = rows.filter(([, v]) => v !== null && v !== undefined && v !== '');
  if (!shown.length) return null;
  return (
    <dl style={{ margin: 0, padding: '0 22px 18px' }}>
      {shown.map(([k, v]) => (
        <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 16, padding: '9px 0', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
          <dt style={{ color: 'var(--sub)' }}>{k}</dt>
          <dd style={{ margin: 0, textAlign: 'right', fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CasePage({ row: r, summary, base, people, replacements, busy, send, upload, back }: {
  row: ExitDetail;
  summary?: Row;
  base: string;
  people: Choice[];
  replacements: Choice[];
  busy: boolean;
  send: Send;
  upload: (date: string, file: File) => Promise<boolean>;
  back: () => void;
}) {
  const [open, setOpen] = useState<ExitAction | null>(null), [showUpload, setUpload] = useState(false);
  const actions = caseActions(r, people, replacements);
  const can = (...k: string[]) => k.some((x) => r.roles.includes(x));
  const row = rowFromDetail(r, summary), stage = stageOf(row), info = stage === 'withdrawn' ? null : stageInfo(stage);
  const route = routeOf(r.route), clock = clockOf(row), blocking = openLines(row, true);
  const cleared = r.lines.filter((l) => l.state === 'cleared').length, live = r.lines.filter((l) => l.state !== 'cancelled').length;
  const issued = r.letters.filter((l) => l.issued && ['relieving', 'experience'].includes(l.kind)).length;
  const run = (a: ExitAction) => setOpen(a);
  const documentUrl = (id: string, kind: string) => base + '&case=' + r.id + '&document=' + id + '&kind=' + kind;
  const latest = r.statements[0];
  const mark = (pct: number) => {
    const start = day(r.confirmed);
    if (!start || clock.state === 'none') return '';
    const d = new Date(start);
    d.setDate(d.getDate() + Math.ceil((pct / 100) * clock.of));
    return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  };
  async function payslip(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget), file = data.get('file');
    if (file instanceof File && await upload(data.get('month') + '-01', file)) setUpload(false);
  }
  const journey: [string, string][] = [
    [STAGES[0].label, [short(r.submitted) || '', route.label].filter(Boolean).join(' · ')],
    [STAGES[1].label, r.confirmed ? 'Last day ' + short(r.confirmed) : r.proposed ? 'Proposed ' + short(r.proposed) : 'Not set yet'],
    [STAGES[2].label, live ? `${cleared} of ${live} cleared` : 'No lines yet'],
    [STAGES[3].label, r.paidOn ? 'Paid ' + short(r.paidOn) : blocking.length && clock.state === 'running' ? `Blocked · ${clockWords(clock).toLowerCase()}` : clockWords(clock)],
    [STAGES[4].label, r.stage === 'closed' ? 'Closed' : issued ? `${issued} of 2 letters out` : 'After clearance'],
  ];
  const at = STAGES.findIndex((x) => x.id === stage);
  const primary = actions.slice(0, 1), rest = actions.slice(1);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <button type='button' onClick={back} style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 6, border: 0, background: 'none', padding: 0, color: 'var(--sub)', fontWeight: 700, fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' }}>
        <ArrowLeft size={15} aria-hidden />All exits
      </button>

      <section className={s.card} style={{ padding: '24px 22px 20px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap' }}>
          <Avatar name={r.employee} size={64} />
          <div style={{ flex: '1 1 260px', minWidth: 0 }}>
            <h2 style={{ margin: 0, fontSize: 26, fontWeight: 800, letterSpacing: '-.02em' }}>{r.employee}</h2>
            <p style={{ margin: '4px 0 10px', color: 'var(--sub)' }}>{[summary?.designation, r.department, summary?.site].filter(Boolean).join(' · ') || r.code}</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <Chip tone={info?.tone || 'grey'}>{r.stage === 'dispute' ? 'Reopened for review' : info?.label || stageName(r.stage)}</Chip>
              <Chip tone={route.tone}>{route.label}</Chip>
              <Chip><span className={s.mono}>{r.code}</span></Chip>
            </div>
          </div>
        </div>
        {stage !== 'withdrawn' && (
          <ol aria-label='Exit journey' style={{ listStyle: 'none', margin: '22px 0 0', padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
            {journey.map(([label, sub], i) => {
              const bar = STAGES[i].bar, done = i < at || stage === 'closed', now = i === at;
              return (
                <li key={label} aria-current={now ? 'step' : undefined}>
                  <span aria-hidden style={{ display: 'block', height: 5, borderRadius: 4, marginBottom: 10, background: done ? bar : now ? `repeating-linear-gradient(90deg, ${bar} 0 10px, transparent 10px 14px)` : 'var(--line)' }} />
                  <div style={{ fontWeight: 700, fontSize: 13, color: now ? STAGES[i].bar : undefined }}>{label}</div>
                  <div style={{ fontSize: 12, color: 'var(--mute)', marginTop: 2 }}>{sub}</div>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0, flex: '999 1 560px' }}>
          {!!actions.length && (
            <section className={s.card} aria-labelledby='exit-actions' style={{ padding: '18px 22px' }}>
              <h2 id='exit-actions' className={s.lbl} style={{ margin: '0 0 12px' }}>Your next steps</h2>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {primary.map((a) => <button type='button' key={a.id} data-action={a.id} className={s.btn} onClick={() => run(a)}>{a.label}</button>)}
                {rest.map((a) => <button type='button' key={a.id} data-action={a.id} className={s.btn2} onClick={() => run(a)}>{a.label}</button>)}
              </div>
            </section>
          )}

          {r.request && (
            <section className={s.card} style={{ padding: '18px 22px', background: 'var(--skys)', borderColor: 'transparent' }}>
              <div className={s.lbl} style={{ color: 'var(--sky)' }}>Waiting for {roleWord(r.request.next)}</div>
              <p style={{ margin: '6px 0 0', fontWeight: 700, fontSize: 16 }}>
                {requestWord(r.request)}
                {r.request.date ? ' · ' + short(r.request.date) : ''}
                {r.request.amountPaise != null ? ' · ' + rupees(r.request.amountPaise) : ''}
              </p>
              {(r.request.reason || r.request.managerNote) && (
                <p style={{ margin: '6px 0 0', color: 'var(--sub)' }}>{[r.request.reason, r.request.managerNote && 'Manager: ' + r.request.managerNote].filter(Boolean).join(' · ')}</p>
              )}
            </section>
          )}

          {(blocking.length > 0 && r.stage !== 'closed') || clock.state === 'running' ? (
            <section className={s.card} style={{ padding: '20px 22px', background: blocking.length ? 'var(--vios)' : undefined, borderColor: blocking.length ? 'transparent' : undefined, display: 'flex', flexWrap: 'wrap', gap: 20 }}>
              {blocking.length > 0 && (
                <div style={{ flex: '1 1 330px', minWidth: 0 }}>
                  <div className={s.lbl} style={{ color: 'var(--vio)' }}>Blocking the settlement</div>
                  <h3 style={{ margin: '6px 0 14px', fontSize: 19, fontWeight: 800 }}>
                    {blocking.length === 1 ? 'One mandatory clearance is still open' : `${blocking.length} mandatory clearances are still open`}
                  </h3>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {blocking.map((l) => {
                      const st = lineState(l);
                      return (
                        <div key={l.label} style={{ background: 'var(--card)', borderRadius: 14, padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 700 }}>{l.label}</div>
                            <div style={{ fontSize: 12, color: 'var(--mute)' }}>{[l.owner, 'due ' + short(l.due)].filter(Boolean).join(' · ')}</div>
                          </div>
                          <Chip tone={st.tone}>{st.label}</Chip>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              {clock.state === 'running' && (
                <div style={{ flex: '1 1 250px', maxWidth: blocking.length ? 320 : undefined, background: 'var(--card)', borderRadius: 18, padding: '18px 20px', alignSelf: 'flex-start', border: blocking.length ? 0 : undefined }}>
                  <div className={s.lbl}>Settlement clock</div>
                  <div style={{ margin: '6px 0 2px', display: 'flex', alignItems: 'baseline', gap: 6 }}>
                    <span style={{ fontSize: 28, fontWeight: 800, letterSpacing: '-.02em' }}>Day {clock.day}</span>
                    <span style={{ color: 'var(--mute)', fontWeight: 600 }}>of {clock.of}</span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--mute)', marginBottom: 14 }}>Due {short(r.deadline)} · started on the last day</div>
                  <ClockBar clock={clock} width='100%' />
                  <ul style={{ listStyle: 'none', margin: '14px 0 0', padding: 0, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                    {([[50, 'HR Operations', '#4F46E5'], [75, 'HR Head', '#D97706'], [90, 'Director', '#E11D48']] as const).map(([p, who, c]) => (
                      <li key={p} style={{ display: 'flex', alignItems: 'center', gap: 8, color: clock.pct >= p ? 'var(--ink)' : 'var(--mute)', fontWeight: clock.pct >= p ? 700 : 500 }}>
                        <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: c }} />{p}% · {who} · {mark(p)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          ) : null}

          {!!r.lines.length && (
            <section className={s.card} aria-labelledby='exit-clear'>
              <CardHead id='exit-clear' title='Clearance' side={<Chip tone={cleared === live ? 'ind' : 'vio'}>{cleared} of {live} cleared</Chip>} />
              <div style={{ overflowX: 'auto' }}>
                <table className={s.t}>
                  <thead><tr><th scope='col'>Department</th><th scope='col'>Owner</th><th scope='col'>Due</th><th scope='col'>Status</th><th scope='col'>Note</th></tr></thead>
                  <tbody>
                    {r.lines.map((l) => {
                      const st = lineState(l);
                      return (
                        <tr key={l.id}>
                          <th scope='row' style={{ fontWeight: 700 }}>{l.label}{!l.mandatory && <div style={{ fontSize: 11, color: 'var(--mute)', fontWeight: 500 }}>Optional</div>}</th>
                          <td>{l.owner}{l.mine && <span style={{ color: 'var(--mute)' }}> · you</span>}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>{short(l.due)}</td>
                          <td><Chip tone={st.tone}>{st.label}{l.amountPaise ? ' · ' + rupees(l.amountPaise) : ''}</Chip></td>
                          <td style={{ color: 'var(--sub)', minWidth: 160 }}>{l.note}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {(!!r.assets.length || !!r.handovers.length) && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap: 20, alignItems: 'start' }}>
              {!!r.assets.length && (
                <section className={s.card} aria-labelledby='exit-assets'>
                  <CardHead id='exit-assets' title='Assets from the register' side={<span className={s.mono} style={{ color: 'var(--mute)' }}>MH3.7</span>} />
                  <div style={{ padding: '0 22px 10px' }}>
                    {r.assets.map((a) => {
                      const back = a.status === 'returned';
                      return (
                        <div key={a.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '12px 0', borderTop: '1px solid var(--line2)' }}>
                          <span aria-hidden style={{ width: 34, height: 34, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none', background: back ? 'var(--indb)' : 'var(--rosb)', color: back ? 'var(--ind)' : 'var(--ros)' }}><Laptop size={16} /></span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 700 }}>{a.label} <span className={s.mono} style={{ color: 'var(--mute)', fontWeight: 500 }}>{a.code}</span></div>
                            {!back && a.amountPaise != null && <div style={{ fontSize: 12, color: 'var(--mute)' }}>Recovery of {rupees(a.amountPaise)} if not returned</div>}
                          </div>
                          <Chip tone={back ? 'ind' : 'ros'}>{back ? 'Returned' : a.status === 'due' ? 'Not returned' : words(a.status).replace(/^\w/, (c) => c.toUpperCase())}</Chip>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
              {!!r.handovers.length && (
                <section className={s.card} aria-labelledby='exit-handover'>
                  <CardHead id='exit-handover' title='Handover' side={<Chip tone={r.signed ? 'ind' : 'amb'}>{r.signed ? 'Signed off ' + short(r.signed) : 'Not signed off'}</Chip>} />
                  <div style={{ padding: '0 22px 10px' }}>
                    {r.handovers.map((h, i) => (
                      <div key={i} style={{ padding: '12px 0', borderTop: '1px solid var(--line2)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}><b>{h.subject}</b><span style={{ fontSize: 12, color: 'var(--mute)' }}>to {h.recipient}</span></div>
                        <div style={{ fontSize: 12, color: 'var(--sub)', marginTop: 4 }}>{[h.openItems, h.documents].filter(Boolean).join(' · ')}</div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {!!r.contacts?.length && (
            <section className={s.card} aria-labelledby='exit-contacts'>
              <CardHead id='exit-contacts' title='Contact attempts' side={<Chip tone='amb'>{r.contacts.length} recorded</Chip>} />
              <div style={{ padding: '0 22px 10px' }}>
                {r.contacts.map((c) => (
                  <div key={c.at + c.channel} style={{ display: 'flex', gap: 14, padding: '10px 0', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
                    <span className={s.mono} style={{ color: 'var(--mute)', minWidth: 110 }}>{stamp(c.at)}</span><span><b>{c.channel}</b> · {c.evidence}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {!!r.history.length && (
            <section className={s.card} aria-labelledby='exit-activity'>
              <CardHead id='exit-activity' title='Activity' />
              <ol style={{ listStyle: 'none', margin: 0, padding: '0 22px 12px' }}>
                {r.history.slice(0, 30).map((h, i) => (
                  <li key={i} style={{ display: 'flex', gap: 14, padding: '10px 0', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
                    <span className={s.mono} style={{ color: 'var(--mute)', minWidth: 110 }}>{stamp(h.at)}</span>
                    <span><b>{h.actor || 'Workflow'}</b> · {eventWord(h.event)}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>

        <aside style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0, flex: '1 1 320px' }}>
          {!!r.statements.length && latest && (
            <section aria-labelledby='exit-input' style={{ background: 'var(--hero)', color: 'var(--onhero)', borderRadius: 22, padding: '20px 22px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <h2 id='exit-input' className={s.h2} style={{ color: 'var(--onhero)' }}>Settlement input</h2>
                <span className={s.chip} style={{ background: 'var(--hero2)', color: 'var(--herosub)' }}><Lock size={12} aria-hidden />Finance roles only</span>
              </div>
              <div style={{ fontSize: 30, fontWeight: 800, letterSpacing: '-.02em', margin: '12px 0 2px' }}>{rupees(latest.input.current.netAdjustmentPaise ?? latest.input.deltaPaise)}</div>
              <div style={{ fontSize: 12, color: 'var(--herosub)' }}>
                Net adjustment · version {latest.version} · {latest.paid ? 'paid ' + short(latest.paid) : latest.released ? 'released' : 'draft'}
              </div>
              <dl style={{ margin: '14px 0 0' }}>
                {([
                  ['Attendance', `${latest.input.current.attendanceDays} days`],
                  ['Leave encashment, ' + latest.input.current.leaveDays + ' days', rupees(latest.input.current.encashmentPaise)],
                  ['Notice', rupees(latest.input.current.noticePaise)],
                  ['Clearance recoveries', (latest.input.current.recoveriesPaise ? '−' : '') + rupees(latest.input.current.recoveriesPaise)],
                  ['Asset recovery', (latest.input.current.assetsPaise ? '−' : '') + rupees(latest.input.current.assetsPaise)],
                ] as const).map(([k, v]) => (
                  <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '9px 0', borderTop: '1px solid var(--hero2)', fontSize: 13 }}>
                    <dt style={{ color: 'var(--herosub)' }}>{k}</dt><dd style={{ margin: 0, fontWeight: 700 }}>{v}</dd>
                  </div>
                ))}
              </dl>
              {r.statements.map((st) => (
                <details key={st.id} style={{ borderTop: '1px solid var(--hero2)', paddingTop: 10, marginTop: 6, fontSize: 13 }}>
                  <summary style={{ cursor: 'pointer', fontWeight: 700 }}>
                    Version {st.version} · {st.input.kind} · {st.paid ? 'Paid' : st.released ? 'Released' : 'Draft'}
                  </summary>
                  {st.released
                    ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                        <a style={{ color: 'var(--onhero)' }} href={base + '&case=' + r.id + '&payroll=1&item=' + st.id}><Download size={13} aria-hidden /> Download payroll input with clearance evidence</a>
                        <a style={{ color: 'var(--onhero)' }} href={base + '&case=' + r.id + '&payroll=1&clearance=1&item=' + st.id}><Download size={13} aria-hidden /> Download signed clearance record</a>
                      </div>
                    )
                    : <p style={{ margin: '8px 0 0', color: 'var(--herosub)' }}>Not released yet.</p>}
                </details>
              ))}
            </section>
          )}

          {r.confirmed && (
            <section className={s.card} aria-labelledby='exit-it'>
              <CardHead id='exit-it' title='IT access' side={<Chip tone={r.itConfirmed ? 'ind' : r.revokeAt ? 'sky' : 'amb'}>{r.itConfirmed ? 'Off' : r.revoked ? 'Removed' : r.revokeAt ? 'Scheduled' : 'To schedule'}</Chip>} />
              <p style={{ margin: 0, padding: '0 22px 18px', color: 'var(--sub)', fontSize: 13 }}>
                {r.itConfirmed
                  ? `Turned off ${stamp(r.revokeAt)}. IT confirmed ${stamp(r.itConfirmed)}.`
                  : r.revoked
                  ? `Turned off ${stamp(r.revokeAt)}. Waiting for IT to confirm.`
                  : r.revokeAt
                  ? `Turns off ${stamp(r.revokeAt)}.`
                  : 'The HOD sets the time access goes off.'}
              </p>
            </section>
          )}

          {r.interview && (
            <section className={s.card} aria-labelledby='exit-interview'>
              <CardHead id='exit-interview' title='Exit interview' side={<Chip>HR only</Chip>} />
              <div style={{ padding: '0 22px 18px', display: 'flex', flexDirection: 'column', gap: 8 }}>
                <b>{r.interview.outcome === 'unreachable' ? 'Employee unreachable' : r.interview.code}</b>
                {!!r.interview.themes.length && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>{r.interview.themes.map((t) => <Chip key={t} tone='vio'>{t}</Chip>)}</div>}
                {r.interview.notes && <p style={{ margin: 0, color: 'var(--sub)', fontSize: 13 }}>{r.interview.notes}</p>}
              </div>
            </section>
          )}

          <section className={s.card} aria-labelledby='exit-details'>
            <CardHead id='exit-details' title='Details' />
            <Kv
              rows={[
                ['Asked for', short(r.intended)],
                ['Proposed last day', short(r.proposed)],
                ['Notice', r.basis],
                ['Confirmed last day', short(r.confirmed)],
                ['Settlement due', short(r.deadline)],
                ['Settlement', r.paymentStatus],
                ['Notice decision', r.approvedVariation],
                ['Effect of notice decision', r.approvedVariation && r.noticeEffect != null ? rupees(r.noticeEffect) : null],
                ['Rehire eligibility', r.eligibility ? words(r.eligibility) + (r.eligibilityReason ? ' · ' + r.eligibilityReason : '') : null],
                ['Replacement', r.replacement ? `${words(r.replacement.status)} · ${r.replacement.offered ? 'offer made' : 'no offer yet'}` : null],
                ['Keep records until', short(r.retainUntil)],
                ['Submission reason', r.submissionReason],
              ]}
            />
          </section>

          {(!!r.letters.length || !!r.payslips.length || can('finance')) && (
            <section className={s.card} aria-labelledby='exit-docs'>
              <CardHead id='exit-docs' title='Letters and payslips' />
              <div style={{ padding: '0 22px 16px', display: 'flex', flexDirection: 'column' }}>
                {r.letters.map((l) => (
                  <div key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 0', borderTop: '1px solid var(--line2)', flexWrap: 'wrap' }}>
                    <span style={{ flex: 1, fontWeight: 700, textTransform: 'capitalize' }}>{l.kind} letter</span>
                    {l.issued ? <a href={documentUrl(l.id, 'letter')}>Download {l.kind} letter</a> : <Chip tone='amb'>Draft</Chip>}
                    {can('self') && l.issued && !l.acknowledged && (
                      <button type='button' className={`${s.btn2} ${s.small}`} disabled={busy} onClick={() => send('acknowledge', { item: l.id })}>Acknowledge</button>
                    )}
                  </div>
                ))}
                {r.payslips.map((p) => (
                  <div key={p.id} style={{ padding: '10px 0', borderTop: '1px solid var(--line2)' }}>
                    <a href={documentUrl(p.id, 'payslip')}>Payslip · {p.period}</a>
                  </div>
                ))}
                {can('finance') && (
                  <div style={{ paddingTop: 12, borderTop: '1px solid var(--line2)' }}>
                    <button type='button' className={`${s.btn2} ${s.small}`} onClick={() => setUpload(!showUpload)}>Add payslip</button>
                    {showUpload && (
                      <form onSubmit={payslip} style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
                        <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 700 }}>Payroll month<input name='month' className={s.fld} type='month' required /></label>
                        <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 700 }}>PDF payslip<input type='file' name='file' accept='application/pdf' required /></label>
                        <button className={s.btn} disabled={busy} style={{ alignSelf: 'flex-start' }}>Store payslip</button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}
        </aside>
      </div>

      {open && open.id === 'decide' && (
        <DecisionDialog row={r} busy={busy} onClose={() => setOpen(null)} send={async (v) => { const ok = await send('decide', v); if (ok) setOpen(null); return ok; }} />
      )}
      {open && open.id === 'interview' && (
        <InterviewDialog row={r} busy={busy} onClose={() => setOpen(null)} send={async (v) => { const ok = await send('interview', v); if (ok) setOpen(null); return ok; }} />
      )}
      {open && !['decide', 'interview'].includes(open.id) && (
        <Dialog title={open.label} sub={`${r.employee} · ${r.code}`} onClose={() => setOpen(null)} wide={open.fields.length > 3}>
          <ExitForm
            action={open}
            busy={busy}
            submit={async (v) => {
              const ok = await send(open.id, v);
              if (ok) setOpen(null);
              return ok;
            }}
          />
        </Dialog>
      )}
    </div>
  );
}
