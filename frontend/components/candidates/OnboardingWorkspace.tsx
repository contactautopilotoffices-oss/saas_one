'use client';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { OnboardingBoard } from './OnboardingBoard';
import {
  CaseActions,
  CaseTask,
  type Choice,
  Field,
  IntakeForm,
  type Site,
  type WorkflowCase,
} from './OnboardingCaseForms';
import { OnboardingSettings, type Settings } from './OnboardingSettings';
import { K_BTN, K_BTN_PRIMARY, K_CARD, K_FIELD, Segmented } from './page-kit';

type Summary = {
  id: string;
  name: string;
  department: string;
  location: string;
  joiningDate: string;
  phase: string;
  defaultOutcome?: string;
};
type Queue = {
  rows: Summary[];
  total: number;
  counts: Record<string, number>;
  people: Choice[];
  hrPeople?: Choice[];
  sites: Site[];
  canAdd: boolean;
  canExport: boolean;
  canConfigure: boolean;
  canSetCutoff: boolean;
  settings: Settings | null;
  settingsRevision: number;
  dashboard?: {
    cohorts: { month: string; location: string; count: number }[];
    risks: Record<string, number>;
  };
  feedback?: { department: string; responses: number; concerns: number }[];
};
const stages: Record<string, string> = {
  linked: 'Linked to an existing person',
  duplicate: 'Offer already admitted',
  handoff: 'Handoff needs review',
  documents: 'Collecting documents',
  verification: 'Background check',
  approval: 'Verification decision',
  ready: 'Ready to join',
  induction: 'Induction',
  probation: 'Probation review',
  letter: 'Approved outcome',
  closed: 'Closed',
  withdrawn: 'Offer withdrawn',
  no_show: 'No-show',
  separation: 'Transferred to Exit Management',
};
const words = (s: string) => s.replaceAll('_', ' ');
async function read(url: string, init: RequestInit = {}) {
  const res = await fetch(url, { ...init, cache: 'no-store' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Unable to load onboarding.');
  return data;
}
export default function OnboardingWorkspace(
  { org, initialId, legacyId }: { org: string; initialId?: string; legacyId?: string },
) {
  const base = '/api/hr/onboarding?org=' + encodeURIComponent(org);
  const [id, setId] = useState(initialId || ''),
    [screen, setScreen] = useState<'cases' | 'intake' | 'settings'>(legacyId ? 'intake' : 'cases');
  const [caseData, setCase] = useState<WorkflowCase | null>(null),
    [queue, setQueue] = useState<Queue | null>(null);
  const [search, setSearch] = useState(''),
    [filter, setFilter] = useState(''),
    [offset, setOffset] = useState(0),
    [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(false),
    [msg, setMsg] = useState(''),
    [error, setError] = useState('');
  const [month, setMonth] = useState(''),
    [payroll, setPayroll] = useState<{ count: number; held: number; cutoff: string | null } | null>(null);
  const [existing, setExisting] = useState<Choice[] | null>(null);
  // The pipeline board is the first view for HR; people the board refuses keep today's case list.
  const [view, setView] = useState<'board' | 'list'>('board'), [boardOff, setBoardOff] = useState(false);
  const hideBoard = useCallback(() => setBoardOff(true), []);
  const url = base + '&id=' + encodeURIComponent(caseData?.caseId || id);
  useEffect(() => {
    setId(initialId || '');
    if (legacyId) setScreen('intake');
    else if (initialId) setScreen('cases');
  }, [initialId, legacyId]);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      read(base + '&offset=' + offset + '&search=' + encodeURIComponent(filter), {
        signal: controller.signal,
      }).then(setQueue).catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, filter, offset, refresh]);
  useEffect(() => {
    const controller = new AbortController();
    setCase(null);
    setLoading(!!id);
    if (id) {
      read(base + '&id=' + encodeURIComponent(id), { signal: controller.signal }).then((d) => {
        if (!controller.signal.aborted) setCase(d);
      })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        }).finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }
    return () => controller.abort();
  }, [base, id, refresh]);
  function open(value: string) {
    setId(value);
    setScreen('cases');
    setMsg('');
    setError('');
    const uri = new URL(window.location.href);
    uri.searchParams.delete('legacy');
    if (value) uri.searchParams.set('case', value);
    else uri.searchParams.delete('case');
    window.history.replaceState(null, '', uri);
  }
  async function write(url: string, init: RequestInit, intake = false) {
    if (busy) return false;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const data = await read(url, init);
      if (intake) {
        const next = data.result?.intakeId || data.result?.id;
        if (next) open(next);
      }
      setMsg(
        data.result?.issues?.length
          ? 'Handoff saved. Complete the listed fields.'
          : data.result?.duplicate
          ? 'Handoff saved for identity review.'
          : 'Saved.',
      );
      setRefresh((n) => n + 1);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  const send = (body: Record<string, unknown>) =>
    write(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, body.kind === 'intake');
  const upload = (url: string, file: File) => write(url, { method: 'PUT', body: file });
  const shown = caseData, f = shown?.flow;
  return (
    <section aria-label='Onboarding cases' className='min-w-0 space-y-5'>
      <header className='flex flex-wrap items-center justify-between gap-3'>
        <div>
          <h2 className='text-xl font-semibold'>Onboarding cases</h2>
          <p className='text-sm text-text-secondary'>
            {screen === 'settings'
              ? 'Company rules and assignments'
              : screen === 'intake'
              ? 'Direct hire or rehire'
              : shown
              ? shown.profile.name
              : 'Employee cases and assigned work'}
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          {(id || screen !== 'cases') && (
            <button className={K_BTN} onClick={() => open('')}>
              All cases
            </button>
          )}
          {queue?.canAdd && screen !== 'intake' && (
            <button
              className={K_BTN_PRIMARY}
              onClick={() => {
                open('');
                setScreen('intake');
              }}
            >
              New handoff
            </button>
          )}
          {queue?.canSetCutoff && screen !== 'settings' && (
            <button
              className={K_BTN}
              onClick={() => {
                open('');
                setScreen('settings');
              }}
            >
              Settings
            </button>
          )}
          {queue?.canExport && <a href={base + '&export=1'} className={K_BTN}>Export CSV</a>}
        </div>
      </header>
      {error && (
        <div role='alert' className='rounded-lg border border-red-300 p-3'>
          {error}{' '}
          <button
            className='underline'
            onClick={() => {
              setError('');
              setRefresh((n) => n + 1);
            }}
          >
            Refresh
          </button>
        </div>
      )}
      <p role='status' aria-live='polite' className='text-sm'>{busy ? 'Saving…' : msg}</p>
      {caseData?.permissions.employee && (
        <details lang='hi' className={K_CARD + ' p-4'}>
          <summary>हिन्दी में सहायता</summary>
          <p>
            अपने कार्य में दी गई नीतियाँ पढ़ें और प्रशिक्षण पूरा करें। फिर कार्य के सामने उसकी पुष्टि करें। अपना फ़ीडबैक एचआर को भेजें।
            परिवीक्षा का पत्र जारी होने पर “Letters” में मिलेगा।
          </p>
        </details>
      )}
      <fieldset disabled={busy} className='min-w-0 space-y-4' aria-busy={busy}>
        {!queue && !error && <p>Loading your workspace…</p>}
        {queue && screen === 'settings' && (
          <section className={K_CARD + ' p-5'}>
            <h2 className='mb-4 text-lg font-semibold'>Onboarding settings</h2>
            <OnboardingSettings
              key={queue.settingsRevision}
              config={queue.settings}
              revision={queue.settingsRevision}
              send={send}
              sites={queue.sites}
              people={queue.people}
              hrPeople={queue.hrPeople ?? []}
            />
          </section>
        )}
        {queue && screen === 'intake' && (
          <section className={K_CARD + ' space-y-4 p-5'}>
            {legacyId && (
              <button
                type='button'
                className={K_BTN_PRIMARY}
                onClick={() =>
                  write(base + '&id=' + encodeURIComponent(legacyId) + '&adopt=1', { method: 'POST' }, true)}
              >
                Review selected historical handoff
              </button>
            )}
            <details>
              <summary className='cursor-pointer font-medium'>Continue an existing pre-joining case</summary>
              <button
                type='button'
                className={K_BTN}
                onClick={async () => {
                  try {
                    setExisting(await read(base + '&existing=1'));
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                Find eligible cases
              </button>
              {existing &&
                (!existing.length ? <p>No eligible earlier cases.</p> : (
                  <ul>
                    {existing.map((c) => (
                      <li key={c.id}>
                        <button
                          className={K_BTN}
                          onClick={() => {
                            if (
                              window.confirm(
                                'Review the earlier checklist for ' + c.name +
                                  ' and continue under the same case reference?',
                              )
                            ) void write(base + '&id=' + c.id + '&adopt=1', { method: 'POST' }, true);
                          }}
                        >
                          {c.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                ))}
            </details>
            <IntakeForm sites={queue.sites} people={queue.people} send={send} />
          </section>
        )}
        {screen === 'cases' && !id && queue && !boardOff && (
          <Segmented
            label='Onboarding view'
            value={view}
            onChange={setView}
            options={[{ value: 'board', label: 'Pipeline' }, { value: 'list', label: 'All cases' }]}
          />
        )}
        {screen === 'cases' && !id && queue && !boardOff && view === 'board' && (
          <OnboardingBoard
            base={base}
            open={open}
            refresh={refresh}
            onChanged={() => setRefresh((n) => n + 1)}
            onUnavailable={hideBoard}
          />
        )}
        {screen === 'cases' && !id && queue && (boardOff || view === 'list') && (
          <>
            <div className='flex flex-wrap gap-3'>
              {Object.entries(queue.counts).map(([key, count]) => (
                <div key={key} className={K_CARD + ' px-4 py-2'}>
                  <strong>{count}</strong> <span>{stages[key]}</span>
                </div>
              ))}
            </div>
            {queue.dashboard && (
              <details className={K_CARD + ' p-4'}>
                <summary className='font-medium'>Joining and risk dashboard</summary>
                <dl className='my-3 grid gap-3 sm:grid-cols-3'>
                  {Object.entries(queue.dashboard.risks).map(([label, n]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd className='font-semibold'>{n}</dd>
                    </div>
                  ))}
                </dl>
                <ul>
                  {queue.dashboard.cohorts.map((c) => (
                    <li key={c.month + c.location}>{c.month} · {c.location} · {c.count} joined</li>
                  ))}
                </ul>
              </details>
            )}
            {!!queue.feedback?.length && (
              <details className={K_CARD + ' p-4'}>
                <summary>Department feedback totals</summary>
                {queue.feedback.map((d) => (
                  <p key={d.department}>{d.department} · {d.responses} responses · {d.concerns} concerns</p>
                ))}
              </details>
            )}
            {queue.canSetCutoff && (
              <details className={K_CARD + ' p-4'}>
                <summary className='font-medium'>Monthly payroll joiners</summary>
                <form
                  className='my-3 flex flex-wrap items-end gap-2'
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      setError('');
                      setPayroll(await read(base + '&payroll=' + month));
                    } catch (x) {
                      setError((x as Error).message);
                    }
                  }}
                >
                  <Field label='Payroll month'>
                    <input
                      type='month'
                      required
                      className={K_FIELD}
                      value={month}
                      onChange={(e) => {
                        setMonth(e.target.value);
                        setPayroll(null);
                      }}
                    />
                  </Field>
                  <button className={K_BTN}>Reconcile</button>
                </form>
                {payroll && (
                  <p>
                    {payroll.count} ready · {payroll.held} held · Cutoff {payroll.cutoff || 'required'}{' '}
                    {queue.canExport && payroll.cutoff && payroll.held === 0 && (
                      <a className='underline' href={base + '&payroll=' + month + '&export=1'}>
                        Download joiner file
                      </a>
                    )}
                  </p>
                )}
              </details>
            )}
            <form
              className='flex flex-wrap items-end gap-2'
              onSubmit={(e) => {
                e.preventDefault();
                setOffset(0);
                setFilter(search.trim());
              }}
            >
              <Field label='Search cases'>
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className={K_FIELD}
                  placeholder='Name, department or location'
                />
              </Field>
              <button className={K_BTN}>Search</button>
            </form>
            <ul className={K_CARD + ' divide-y divide-border'}>
              {queue.rows.map((r) => (
                <li key={r.id}>
                  <button
                    onClick={() => open(r.id)}
                    className='flex w-full flex-wrap justify-between gap-3 p-4 text-left hover:bg-surface-elevated'
                  >
                    <span>
                      <strong>{r.name || 'Incomplete handoff'}</strong>
                      <small className='block text-text-secondary'>
                        {[r.department, r.location, r.joiningDate].filter(Boolean).join(' · ')}
                      </small>
                    </span>
                    <span>
                      {stages[r.phase]}
                      {r.phase === 'probation' && r.defaultOutcome ? ' · Decision overdue' : ''}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {!queue.rows.length && <p>No onboarding cases match your access and search.</p>}
            {queue.total > 50 && (
              <div className='flex gap-3'>
                <button className={K_BTN} disabled={!offset} onClick={() => setOffset((n) => n - 50)}>
                  Previous
                </button>
                <span>{offset + 1}–{Math.min(offset + 50, queue.total)} of {queue.total}</span>
                <button
                  className={K_BTN}
                  disabled={offset + 50 >= queue.total}
                  onClick={() => setOffset((n) => n + 50)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
        {loading && <p>Loading case…</p>}
        {screen === 'cases' && queue && shown && f && (
          <article key={shown.id + '-' + shown.revision + '-' + f.revision} className='space-y-4'>
            <section className={K_CARD + ' space-y-3 p-5'}>
              <div>
                <h2 className='text-xl font-semibold'>{shown.profile.name || 'Incomplete handoff'}</h2>
                <p>
                  {stages[f.phase]}
                  {f.phase === 'probation' && f.defaultOutcome ? ' · Decision overdue' : ''}
                </p>
              </div>
              <dl className='grid gap-3 text-sm sm:grid-cols-3'>
                {Object.entries({
                  'Role': shown.profile.role,
                  'Department': shown.profile.department,
                  'Location': shown.profile.location,
                  'Planned joining': shown.profile.joiningDate,
                  'Actual joining': f.actualDate,
                  'Employee code': f.employeeCode,
                  'Probation ends': f.probationEnd,
                  'Review opens': f.reviewOpens,
                  'Buddy': f.buddy,
                  'Verification': f.verification,
                  'HR Head decision': f.headDecision?.outcome,
                  'HOD decision': f.departmentDecision?.outcome,
                  'Proposed date': f.dateRequest?.date,
                  'Candidate response': shown.candidateNote || f.candidateResponse,
                  'Offered CTC': f.phase !== 'probation' && shown.profile.ctc,
                  'Salary breakup': f.phase !== 'probation' && shown.profile.salaryTemplate,
                }).filter(([, v]) =>
                  v
                ).map(([k, v]) => (
                  <div key={k}>
                    <dt className='text-text-secondary'>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              {shown.permissions.hr && (
                <details>
                  <summary>Handoff details</summary>
                  <dl className='grid gap-2 py-3 sm:grid-cols-2'>
                    {Object.entries({
                      'Personal email': shown.profile.email,
                      'Mobile': shown.profile.phone,
                      'Birth date': shown.profile.dob,
                      'Gender': shown.profile.gender,
                      'Current address': shown.profile.address,
                      'Permanent address': shown.profile.permanentAddress,
                      'Employment type': shown.profile.employmentType,
                      'Grade': shown.profile.grade,
                      'Offer reference': shown.profile.offerRef,
                      'Offer date': shown.profile.offerDate,
                      'Requisition': shown.profile.requisition,
                      'Source': shown.profile.source,
                      'Original joining date': f.originalDate,
                    }).filter(([, v]) => v).map(([label, value]) => (
                      <div key={label}>
                        <dt className='text-sm text-text-secondary'>{label}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                </details>
              )}
              {shown.permissions.report && (
                <a className='underline' href={url + '&report=1'}>Download private verification report</a>
              )}
              {[f.recommendation, f.hodReview, f.finalReview].some(Boolean) && (
                <div>
                  {[f.recommendation, f.hodReview, f.finalReview].map((d, n) =>
                    d && <p key={n}>{['Manager', 'HOD', 'HR Head'][n]} · {words(d.outcome)} · {d.reason}</p>
                  )}
                </div>
              )}
            </section>
            {f.phase === 'handoff' && shown.permissions.edit && (
              <section className={K_CARD + ' p-5'}>
                <IntakeForm row={shown} people={queue.people} sites={queue.sites} send={send} />
              </section>
            )}
            {shown.caseId && (
              <CaseActions row={shown} people={queue.people} send={send} endpoint={url} upload={upload} />
            )}
            {shown.caseId && shown.permissions.ops && !shown.offerId && !shown.profile.candidateId && (
              <details className={K_CARD + ' p-4'}>
                <summary>Link Recruitment history</summary>
                <form
                  className='grid gap-2'
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    await send({
                      kind: 'link',
                      id: shown.caseId,
                      candidate: data.get('candidate'),
                      reason: data.get('reason'),
                    });
                  }}
                >
                  <Field label='Recruitment candidate reference'>
                    <select required name='candidate' className={K_FIELD}>
                      <option value=''>Choose a record with matching contact details</option>
                      {shown.candidateChoices?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </Field>
                  <Field label='Matching reason'>
                    <input required name='reason' maxLength={500} className={K_FIELD} />
                  </Field>
                  <button className={K_BTN}>Link candidate</button>
                </form>
              </details>
            )}
            {!!shown.documents.length && (
              <details open={f.phase === 'documents'} className={K_CARD + ' p-5'}>
                <summary className='cursor-pointer font-semibold'>Document checklist</summary>
                <ul>
                  {shown.documents.map((doc) => (
                    <DocumentRow
                      key={doc.id}
                      doc={doc}
                      row={shown}
                      url={url}
                      upload={upload}
                      send={send}
                      generate={(u) => write(u, { method: 'POST' })}
                    />
                  ))}
                </ul>
              </details>
            )}
            {!!shown.tasks.length && (
              <section className={K_CARD + ' p-5'}>
                <h3 className='font-semibold'>Assigned work</h3>
                <ul>{shown.tasks.map((t) => <CaseTask key={t.id} task={t} row={shown} send={send} />)}</ul>
              </section>
            )}
            {!!shown.letters.length && (
              <section className={K_CARD + ' space-y-3 p-5'}>
                <h3 className='font-semibold'>Letters</h3>
                {shown.letters.map((l) => (
                  <details key={l.id}>
                    <summary>
                      {l.outcome === 'extend' ? 'Extension' : 'Confirmation'} · Round {l.round} ·{' '}
                      {l.released_at ? 'Released' : 'Draft'}
                    </summary>
                    <p className='whitespace-pre-line py-3'>{l.body || 'Add the approved letter text.'}</p>
                    {l.released_at && (
                      <a className='underline' href={url + '&letter=' + l.id}>Download released letter</a>
                    )}
                  </details>
                ))}
              </section>
            )}
            {!!shown.notices?.length && (
              <details className={K_CARD + ' p-5'}>
                <summary>Notifications</summary>
                <ol>
                  {shown.notices.map((n) => (
                    <li key={n.id} className='border-b border-border py-2 text-sm'>
                      {n.title} · {n.recipient} · {n.channel} · {n.state}{' '}
                      {n.at && new Date(n.at).toLocaleString()}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {!!shown.history.length && (
              <details className={K_CARD + ' p-5'}>
                <summary className='font-semibold'>Case history</summary>
                <ol>
                  {shown.history.map((h, k) => (
                    <li key={k} className='border-b border-border py-2 text-sm'>
                      {words(h.event)} · {h.actor || 'Workflow'} · {new Date(h.at).toLocaleString()}
                      {h.details?.from && h.details?.to
                        ? <p>{String(h.details.from)} → {String(h.details.to)}</p>
                        : null}
                      {h.details?.reason ? <p>{String(h.details.reason)}</p> : null}
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </article>
        )}
      </fieldset>
    </section>
  );
}

function DocumentRow({
  doc,
  row,
  url,
  upload,
  send,
  generate,
}: {
  doc: WorkflowCase['documents'][number];
  row: WorkflowCase;
  url: string;
  upload: (u: string, f: File) => Promise<boolean>;
  generate: (url: string) => Promise<boolean>;
  send: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const [revealed, setRevealed] = useState(''), [error, setError] = useState('');
  const fileUrl = url + '&document=' + doc.id;
  async function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const action = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    const note = String(f.get('note') || '').trim();
    if (action === 'rejected' && !note) {
      setError('Give the candidate a correction reason.');
      return;
    }
    setError('');
    await send({
      action: 'review',
      id: row.caseId,
      revision: row.docRevision,
      itemId: doc.id,
      status: action,
      note,
    });
  }
  return (
    <li className='space-y-2 border-b border-border py-3'>
      <strong>{doc.label}</strong>
      <p className='text-sm'>
        {doc.required ? 'Required' : 'Optional'} ·{' '}
        {doc.status === 'rejected' ? 'Correction requested' : doc.status}
        {doc.note ? ' · ' + doc.note : ''}
      </p>
      {row.permissions.ops && doc.appointmentLetter && ['pending', 'rejected'].includes(doc.status) && (
        <form
          className='flex flex-wrap items-end gap-2'
          onSubmit={async (e) => {
            e.preventDefault();
            const file = new FormData(e.currentTarget).get('file');
            if (file instanceof File) await upload(fileUrl, file);
          }}
        >
          <Field label='Appointment letter PDF'>
            <input required name='file' type='file' accept='application/pdf' />
          </Field>
          <button className={K_BTN}>{doc.hasOriginal ? 'Replace issued PDF' : 'Issue PDF'}</button>
        </form>
      )}
      {row.permissions.ops && doc.appointmentLetter && !doc.hasOriginal && doc.status === 'pending' && (
        <button
          className={K_BTN}
          type='button'
          onClick={() => generate(fileUrl + '&generate=1')}
        >
          Generate approved appointment PDF
        </button>
      )}
      {doc.hasSubmission && row.permissions.pay && (row.permissions.ops || row.permissions.head || !['identity','pan','bank','pf'].includes(doc.code||'')) && (
        <a className='mr-3 underline' href={fileUrl}>Download submission</a>
      )}
      {doc.hasSubmission && (row.permissions.ops || row.permissions.head) &&
        ['bank', 'pan'].includes(doc.code || '') && (
        <button
          type='button'
          className={K_BTN}
          onClick={async () => {
            if (revealed) {
              setRevealed('');
              return;
            }
            try {
              const r = await read(url + '&identifier=' + doc.id);
              setRevealed(r.value);
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        >
          {revealed ? 'Hide identifier' : 'View identifier (logged)'}
        </button>
      )}
      {doc.masked && <p>{revealed || doc.masked}</p>}
      {row.permissions.ops && (doc.hasSubmission || doc.kind !== 'document') &&
        ['documents', 'verification', 'approval', 'ready'].includes(row.flow.phase) && (
        <form onSubmit={review} className='flex flex-wrap items-end gap-2'>
          <Field label='Correction reason'>
            <input name='note' maxLength={500} className={K_FIELD} />
          </Field>
          <button className={K_BTN} value='verified'>Verify</button>
          <button className={K_BTN} value='rejected'>Request correction</button>
        </form>
      )}
      {error && <p role='alert'>{error}</p>}
    </li>
  );
}
