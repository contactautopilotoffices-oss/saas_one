'use client';
// One onboarding case, laid out as in the approved prototype: who, the journey, the next decision, documents, the
// joining set-up, activity, and the offer. Actions are the existing case forms, so the workflow rules do not change.
import { type FormEvent, useState } from 'react';
import { ArrowLeft, Download, Lock } from 'lucide-react';
import { CaseActions, CaseTask, type Choice, Field, IntakeForm, type Site, type WorkflowCase } from '../OnboardingCaseForms';
import { Avatar, Chip, fg, GROUPS, groupOf, isoDay, PHASE_WORDS, s, short, stamp, today, type Tone, words } from './ui';

type Props = {
  row: WorkflowCase;
  people: Choice[];
  sites: Site[];
  url: string;
  send: (body: Record<string, unknown>) => Promise<boolean>;
  upload: (url: string, file: File) => Promise<boolean>;
  post: (url: string) => Promise<boolean>;
  back: () => void;
  checklist: () => void;
};
const DOC_TONE: Record<string, [Tone | 'grey', string]> = {
  pending: ['grey', 'Waiting'],
  received: ['sky', 'To review'],
  verified: ['ind', 'Verified'],
  rejected: ['ros', 'Correction asked'],
};
const EMPLOYMENT: Record<string, string> = { onroll: 'On-roll', intern: 'Intern', contract: 'Contract' };
const ACTION_TITLE: Record<string, string> = {
  approval: 'Decision needed on the background check',
  verification: 'Record the background check result',
  ready: 'Confirm joining on the day',
  documents: 'Documents are being collected',
  probation: 'Probation review',
  letter: 'Release the approved outcome',
  induction: 'First weeks',
};

export function CasePage({ row, people, sites, url, send, upload, post, back, checklist }: Props) {
  const f = row.flow, p = row.profile, g = groupOf(f.phase), at = GROUPS.findIndex((x) => x.id === g?.id);
  const docs = row.documents.filter((d) => d.kind === 'document' || !d.kind);
  const verified = docs.filter((d) => d.status === 'verified').length;
  const decisions = [
    f.departmentDecision && { who: 'HOD', d: f.departmentDecision },
    f.headDecision && { who: 'HR Head', d: f.headDecision },
    f.recommendation && { who: 'Manager', d: f.recommendation },
    f.hodReview && { who: 'HOD review', d: f.hodReview },
    f.finalReview && { who: 'HR Head review', d: f.finalReview },
  ].filter(Boolean) as { who: string; d: { outcome: string; reason: string; date?: string } }[];
  const journeyNote = (id: string) => {
    if (id === 'handoff') return row.caseId ? 'Case opened' : 'Handoff in review';
    if (id === 'documents') return docs.length ? `${verified} of ${docs.length} verified` : 'Checklist not set';
    if (id === 'background') return f.verification ? words(f.verification) : 'After documents';
    if (id === 'ready') return f.actualDate ? 'Joined ' + short(f.actualDate) : p.joiningDate ? 'Planned ' + short(p.joiningDate) : 'Date not set';
    if (id === 'first') return f.buddy ? 'Buddy · ' + f.buddy : 'Check-ins at 7, 30, 60';
    return f.probationEnd ? 'Ends ' + short(f.probationEnd) : p.probationMonths ? p.probationMonths + ' months' : 'After joining';
  };
  const details: [string, string | undefined][] = [
    ['Employee code', f.employeeCode], ['Requisition', p.requisition && p.requisition + (p.replaces ? ' · replaces ' + p.replaces : '')],
    ['Source', p.source], ['Notice served', p.noticeServed && p.noticeServed + ' days'], ['Personal email', p.email], ['Mobile', p.phone],
    ['Birth date', p.dob], ['Gender', p.gender], ['Current address', p.address], ['Permanent address', p.permanentAddress],
    ['Offer reference', p.offerRef], ['Original joining date', f.originalDate], ['Candidate response', row.candidateNote || f.candidateResponse],
  ];
  return (
    <>
      <button type='button' onClick={back} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, color: 'var(--sub)', alignSelf: 'flex-start', minHeight: 32, border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}>
        <ArrowLeft size={16} aria-hidden />All cases
      </button>
      <section className={s.card} style={{ padding: '26px 28px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 18, alignItems: 'center', minWidth: 0 }}>
            <Avatar name={p.name} size={64} />
            <div style={{ minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: 28, fontWeight: 800, letterSpacing: '-.02em' }}>{p.name || 'Incomplete handoff'}</h2>
              <div style={{ color: 'var(--sub)', marginTop: 4 }}>{[p.role, p.department, p.location].filter(Boolean).join(' · ')}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                <Chip tone={g?.tone || 'grey'}>{PHASE_WORDS[f.phase] || words(f.phase)}{f.phase === 'probation' && f.defaultOutcome ? ' · decision overdue' : ''}</Chip>
                {(p.employmentType || p.grade) && <Chip>{[EMPLOYMENT[p.employmentType] || p.employmentType, p.grade && 'Grade ' + p.grade].filter(Boolean).join(' · ')}</Chip>}
                {p.offerRef && <Chip style={{ fontWeight: 500 }}><span className={s.mono}>{p.offerRef}</span></Chip>}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {row.permissions.hr && f.phase === 'documents' && <button type='button' className={s.btn2} onClick={checklist}>Documents to collect</button>}
            {row.permissions.report && <a className={s.btn2} href={url + '&report=1'}><Download size={16} aria-hidden />Verification report</a>}
          </div>
        </div>
        <ol aria-label='Journey' style={{ listStyle: 'none', margin: '26px 0 0', padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(150px,100%),1fr))', gap: 10 }}>
          {GROUPS.map((x, k) => {
            const now = k === at, done = at > k || !g && ['closed'].includes(f.phase);
            return (
              <li key={x.id} aria-current={now ? 'step' : undefined} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ height: 6, borderRadius: 6, background: done ? x.bar : now ? `repeating-linear-gradient(90deg,${x.bar} 0 10px,var(--${x.tone}b) 10px 14px)` : 'var(--line)' }} />
                <div style={{ fontWeight: 800, fontSize: 13, color: now ? fg(x.tone) : done ? 'var(--ink)' : 'var(--sub)' }}>{x.label}</div>
                <div style={{ fontSize: 12, color: 'var(--mute)' }}>{done || now ? journeyNote(x.id) : x.id === 'ready' ? journeyNote('ready') : x.id === 'probation' ? journeyNote('probation') : 'Not yet'}</div>
              </li>
            );
          })}
        </ol>
      </section>

      {row.permissions.employee && (
        <details lang='hi' className={s.card} style={{ padding: 16 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 700 }}>हिन्दी में सहायता</summary>
          <p style={{ margin: '10px 0 0' }}>अपने कार्य में दी गई नीतियाँ पढ़ें और प्रशिक्षण पूरा करें। फिर कार्य के सामने उसकी पुष्टि करें। अपना फ़ीडबैक एचआर को भेजें। परिवीक्षा का पत्र जारी होने पर “Letters” में मिलेगा।</p>
        </details>
      )}

      {row.caseId && (
        <section aria-label='Next action' style={{ background: 'var(--vios)', border: '1px solid var(--viob)', borderRadius: 22, padding: '22px 26px', display: 'flex', flexWrap: 'wrap', gap: 22, alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 420px', minWidth: 0 }}>
            <div className={s.lbl} style={{ color: 'var(--vio)' }}>{f.phase === 'approval' ? 'Decision needed' : 'Next action'}</div>
            <h2 style={{ margin: '8px 0 12px', fontSize: 20, fontWeight: 800 }}>{ACTION_TITLE[f.phase] || PHASE_WORDS[f.phase] || 'Case actions'}</h2>
            <div className={s.caseForm}>
              <CaseActions row={row} people={people} send={send} endpoint={url} upload={upload} />
            </div>
          </div>
          {!!decisions.length && (
            <div style={{ flex: '0 1 340px', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
              {decisions.map(({ who, d }) => (
                <div key={who} style={{ display: 'flex', gap: 12, alignItems: 'center', background: 'var(--card)', borderRadius: 16, padding: '12px 14px' }}>
                  <Avatar name={who} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700 }}>{who} · {words(d.outcome)}</div>
                    <div style={{ fontSize: 12, color: 'var(--mute)', overflowWrap: 'anywhere' }}>{d.reason}</div>
                  </div>
                  <Chip tone='ind'>Done</Chip>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {f.phase === 'handoff' && row.permissions.edit && (
        <section className={s.card} style={{ padding: '20px 22px' }}>
          <h2 className={s.h2} style={{ marginBottom: 14 }}>Complete the handoff</h2>
          <IntakeForm row={row} people={people} sites={sites} send={send} />
        </section>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <div style={{ flex: '3 1 600px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
          {!!row.documents.length && (
            <section className={s.card} style={{ overflow: 'hidden' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '18px 22px', gap: 12, flexWrap: 'wrap' }}>
                <h2 className={s.h2}>Documents</h2>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ width: 120, height: 6, borderRadius: 6, background: 'var(--line)', overflow: 'hidden' }}><div style={{ width: (docs.length ? (verified / docs.length) * 100 : 0) + '%', height: '100%', background: '#0284C7' }} /></div>
                  <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--sky)' }}>{verified} of {docs.length} verified</span>
                </div>
              </div>
              {row.documents.map((d) => <DocLine key={d.id} doc={d} row={row} url={url} upload={upload} send={send} post={post} />)}
            </section>
          )}
          {!!row.tasks.length && (
            <section className={s.card} style={{ padding: '20px 22px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <h2 className={s.h2}>Set up the day they join</h2>
                <span style={{ fontSize: 13, color: 'var(--mute)' }}>{row.tasks.filter((t) => t.done).length} of {row.tasks.length} done</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(220px,100%),1fr))', gap: 12, marginTop: 16 }}>
                {row.tasks.map((t) => {
                  const late = !t.done && t.due && t.due < isoDay(today());
                  return (
                    <div key={t.id} style={{ background: late ? 'var(--ambs)' : 'var(--sunk)', borderRadius: 16, padding: '14px 16px' }}>
                      <div className={s.lbl} style={late ? { color: 'var(--amb)' } : undefined}>{words(t.kind)}</div>
                      <div style={{ fontWeight: 800, marginTop: 6 }}>{t.label}</div>
                      <div style={{ fontSize: 12, color: 'var(--mute)', marginTop: 4 }}>{t.done ? 'Done ' + short(t.done) : t.ack ? 'Acknowledged · due ' + short(t.due) : 'Due ' + short(t.due)}</div>
                    </div>
                  );
                })}
              </div>
              {row.tasks.some((t) => t.canAct && !t.done) && (
                <div className={s.caseForm} style={{ marginTop: 16 }}>
                  <div className={s.lbl}>Your tasks</div>
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>{row.tasks.filter((t) => t.canAct && !t.done).map((t) => <CaseTask key={t.id} task={t} row={row} send={send} />)}</ul>
                </div>
              )}
            </section>
          )}
          {!!row.letters.length && (
            <section className={s.card} style={{ padding: '20px 22px' }}>
              <h2 className={s.h2} style={{ marginBottom: 10 }}>Letters</h2>
              {row.letters.map((l) => (
                <details key={l.id} style={{ borderTop: '1px solid var(--line2)', padding: '10px 0' }}>
                  <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{l.outcome === 'extend' ? 'Extension' : 'Confirmation'} · round {l.round} · {l.released_at ? 'released' : 'draft'}</summary>
                  <p style={{ whiteSpace: 'pre-line', color: 'var(--sub)' }}>{l.body || 'Add the approved letter text.'}</p>
                  {l.released_at && <a href={url + '&letter=' + l.id}>Download released letter</a>}
                </details>
              ))}
            </section>
          )}
          {!!row.history.length && (
            <section className={s.card} style={{ padding: '20px 22px' }}>
              <h2 className={s.h2} style={{ marginBottom: 14 }}>Activity</h2>
              <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {row.history.slice(0, 30).map((h, k) => (
                  <li key={k} style={{ display: 'flex', gap: 14, padding: '10px 0', borderTop: k ? '1px solid var(--line2)' : 0 }}>
                    <span className={s.mono} style={{ width: 96, flex: 'none', color: 'var(--mute)' }}>{stamp(h.at)}</span>
                    <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                      <b>{h.actor || 'Workflow'}</b> · {words(h.event)}
                      {h.details?.from && h.details?.to ? <> · {String(h.details.from)} → {String(h.details.to)}</> : null}
                      {h.details?.reason ? <span style={{ color: 'var(--sub)' }}> · “{String(h.details.reason)}”</span> : null}
                    </span>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>

        <aside style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
          {row.permissions.pay && (p.ctc || p.salaryTemplate) && f.phase !== 'probation' && (
            <section style={{ background: 'var(--hero)', color: 'var(--onhero)', borderRadius: 22, padding: '20px 22px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <h2 className={s.h2} style={{ color: 'var(--onhero)' }}>Offer and pay</h2>
                <span className={s.chip} style={{ background: 'var(--hero2)', color: 'var(--herosub)' }}><Lock size={12} aria-hidden />HR only</span>
              </div>
              {p.ctc && <><div style={{ fontSize: 30, fontWeight: 800, marginTop: 14 }}>₹{Number(p.ctc).toLocaleString('en-IN')}</div><div style={{ fontSize: 12, color: 'var(--herosub)' }}>Offered CTC per year</div></>}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 12, marginTop: 16, fontSize: 13 }}>
                {([['Salary template', p.salaryTemplate], ['Offer date', p.offerDate && short(p.offerDate)], ['Approval', p.approvalRef], ['Joining', p.joiningDate && short(p.joiningDate)]] as [string, string | undefined][]).filter(([, v]) => v).map(([k, v]) => (
                  <div key={k} style={{ minWidth: 0 }}><div style={{ color: 'var(--herosub)', fontSize: 12 }}>{k}</div><div style={{ fontWeight: 700, overflowWrap: 'anywhere' }}>{v}</div></div>
                ))}
              </div>
            </section>
          )}
          <section className={s.card} style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <h2 className={s.h2}>Details</h2>
            {details.filter(([, v]) => v).map(([k, v]) => (
              <div key={k}><div className={s.lbl}>{k}</div><div style={{ marginTop: 4, overflowWrap: 'anywhere' }}>{v}</div></div>
            ))}
            {!details.some(([, v]) => v) && <p style={{ margin: 0, color: 'var(--sub)' }}>No other details shared with you.</p>}
          </section>
          {!!row.notices?.length && (
            <section className={s.card} style={{ padding: '20px 22px' }}>
              <h2 className={s.h2} style={{ marginBottom: 10 }}>Messages sent</h2>
              {row.notices.slice(0, 8).map((n) => (
                <div key={n.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--line2)', fontSize: 13 }}>
                  <span style={{ flex: 1, minWidth: 0 }}><b>{n.title}</b><span style={{ display: 'block', color: 'var(--mute)', fontSize: 12 }}>{n.recipient} · {n.channel}{n.at ? ' · ' + stamp(n.at) : ''}</span></span>
                  <Chip tone={n.state === 'Sent' ? 'ind' : n.state === 'Withheld' ? 'grey' : 'amb'}>{n.state}</Chip>
                </div>
              ))}
            </section>
          )}
          {row.caseId && row.permissions.ops && !row.offerId && !p.candidateId && (
            <LinkHistory row={row} send={send} />
          )}
        </aside>
      </div>
    </>
  );
}

function LinkHistory({ row, send }: { row: WorkflowCase; send: Props['send'] }) {
  return (
    <details className={s.card} style={{ padding: '20px 22px' }}>
      <summary style={{ cursor: 'pointer', fontWeight: 800 }}>Link Recruitment history</summary>
      <form
        style={{ display: 'grid', gap: 10, marginTop: 12 }}
        onSubmit={async (e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          await send({ kind: 'link', id: row.caseId, candidate: data.get('candidate'), reason: data.get('reason') });
        }}
      >
        <Field label='Recruitment candidate'>
          <select required name='candidate' className={s.fld}>
            <option value=''>Choose a record with matching contact details</option>
            {row.candidateChoices?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label='Matching reason'><input required name='reason' maxLength={500} className={s.fld} /></Field>
        <button className={s.btn2}>Link candidate</button>
      </form>
    </details>
  );
}

/** A document line: status, the file, and HR's verify or correction step (same rules as before). */
function DocLine({ doc, row, url, upload, send, post }: {
  doc: WorkflowCase['documents'][number];
  row: WorkflowCase;
  url: string;
  upload: Props['upload'];
  send: Props['send'];
  post: Props['post'];
}) {
  const [revealed, setRevealed] = useState(''), [error, setError] = useState(''), [open, setOpen] = useState(false);
  const fileUrl = url + '&document=' + doc.id, [tone, label] = DOC_TONE[doc.status] || ['grey', words(doc.status)];
  const canReview = row.permissions.ops && (doc.hasSubmission || doc.kind !== 'document') && ['documents', 'verification', 'approval', 'ready'].includes(row.flow.phase);
  const canDownload = doc.hasSubmission && row.permissions.pay && (row.permissions.ops || row.permissions.head || !['identity', 'pan', 'bank', 'pf'].includes(doc.code || ''));
  async function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const note = String(new FormData(e.currentTarget).get('note') || '').trim();
    const action = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    if (action === 'rejected' && !note) return setError('Give the candidate a correction reason.');
    setError('');
    await send({ action: 'review', id: row.caseId, revision: row.docRevision, itemId: doc.id, status: action, note });
  }
  return (
    <div className={s.d} style={{ alignItems: 'flex-start' }}>
      <span style={{ flex: '1 1 220px', fontWeight: 700, paddingTop: 6 }}>{doc.label}{!doc.required && <span style={{ fontWeight: 500, color: 'var(--mute)' }}> · optional</span>}</span>
      <span style={{ fontSize: 12, color: doc.status === 'rejected' ? 'var(--ros)' : 'var(--mute)', flex: '1 1 160px', paddingTop: 8, overflowWrap: 'anywhere' }}>
        {doc.masked ? <span className={s.mono}>{revealed || doc.masked}</span> : doc.note || (doc.hasSubmission ? 'Uploaded' : 'Not uploaded yet')}
      </span>
      <span style={{ paddingTop: 8 }}><Chip tone={tone}>{label}</Chip></span>
      <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {canDownload && <a className={`${s.btn2} ${s.small}`} href={fileUrl}>View</a>}
        {doc.hasSubmission && (row.permissions.ops || row.permissions.head) && ['bank', 'pan'].includes(doc.code || '') && (
          <button
            type='button'
            className={`${s.btn2} ${s.small}`}
            onClick={async () => {
              if (revealed) return setRevealed('');
              const res = await fetch(url + '&identifier=' + doc.id, { cache: 'no-store' });
              const data = await res.json().catch(() => ({}));
              if (res.ok) setRevealed(data.value);
              else setError(data.error || 'Unable to show the number.');
            }}
          >
            {revealed ? 'Hide number' : 'Show number (logged)'}
          </button>
        )}
        {(canReview || (row.permissions.ops && doc.appointmentLetter && ['pending', 'rejected'].includes(doc.status))) && (
          <button type='button' className={`${s.btn2} ${s.small}`} aria-expanded={open} onClick={() => setOpen((v) => !v)}>{open ? 'Close' : doc.appointmentLetter ? 'Issue' : doc.status === 'verified' ? 'Change' : 'Review'}</button>
        )}
      </span>
      {open && (
        <div style={{ flexBasis: '100%', display: 'grid', gap: 10, padding: '4px 0 6px' }}>
          {row.permissions.ops && doc.appointmentLetter && ['pending', 'rejected'].includes(doc.status) && (
            <form
              style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}
              onSubmit={async (e) => {
                e.preventDefault();
                const file = new FormData(e.currentTarget).get('file');
                if (file instanceof File) await upload(fileUrl, file);
              }}
            >
              <Field label='Appointment letter PDF'><input required name='file' type='file' accept='application/pdf' /></Field>
              <button className={s.btn2}>{doc.hasOriginal ? 'Replace issued PDF' : 'Issue PDF'}</button>
              {!doc.hasOriginal && doc.status === 'pending' && <button type='button' className={s.btn2} onClick={() => post(fileUrl + '&generate=1')}>Generate approved PDF</button>}
            </form>
          )}
          {canReview && (
            <form onSubmit={review} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'flex-end' }}>
              <div style={{ flex: '1 1 260px' }}><Field label='Correction reason (for the candidate)'><input name='note' maxLength={500} className={s.fld} /></Field></div>
              <button className={s.btn} value='verified'>Verify</button>
              <button className={s.btn2} value='rejected' style={{ color: 'var(--ros)' }}>Ask for a correction</button>
            </form>
          )}
        </div>
      )}
      {error && <p role='alert' style={{ flexBasis: '100%', margin: 0, color: 'var(--ros)', fontSize: 13 }}>{error}</p>}
    </div>
  );
}
