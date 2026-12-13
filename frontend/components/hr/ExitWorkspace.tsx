'use client';
import { SkeletonPage } from '@/frontend/components/ui/Skeleton';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { type Choice, ExitForm, formField as field, note, options, type Values } from './ExitForms';
import { card, ExitCase, type ExitDetail, stageName } from './ExitCase';
import { ExitSettings, type Rules } from './ExitSettings';
import { K_BTN, K_BTN_PRIMARY, K_FIELD } from '../candidates/page-kit';
type Row = {
  id: string;
  name: string;
  code: string;
  stage: string;
  confirmed: string;
  remaining: number | null;
  risk: boolean;
  mine: boolean;
};
type Queue = {
  rows: Row[];
  total: number;
  risks: number;
  self: string | null;
  head: boolean;
  ops: boolean;
  inventory: boolean;
  sites: Choice[];
  availableAssets: Choice[];
  people: Choice[];
  replacementChoices: Choice[];
  employees: Choice[];
  rules: Rules | null;
  revision: number;
};
export async function exitRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', ...init });
  const value = await res.json();
  if (!res.ok) throw new Error(value.error || 'Unable to load exit management.');
  return value;
}
export default function ExitWorkspace({ org, initialCase }: { org: string; initialCase?: string }) {
  const base = '/api/hr/exits?org=' + encodeURIComponent(org),
    [id, setId] = useState(initialCase || ''),
    [queue, setQueue] = useState<Queue | null>(null),
    [detail, setDetail] = useState<ExitDetail | null>(null),
    [mode, setMode] = useState('cases');
  const [needle, setNeedle] = useState(''),
    [search, setSearch] = useState(''),
    [riskOnly, setRiskOnly] = useState(false),
    [offset, setOffset] = useState(0),
    [nonce, refresh] = useState(0),
    [busy, setBusy] = useState(false),
    [error, showError] = useState(''),
    [msg, setMsg] = useState('');
  const [analytics, setAnalytics] = useState<
    {
      asOf: string;
      stale: boolean;
      rows: {
        month: string;
        department: string;
        location: string;
        reason: string;
        theme: string;
        exits: number;
        late_settlements: number;
        tenure_days: number | null;
      }[];
    } | null
  >(null);
  useEffect(() => {
    const c = new AbortController();
    exitRequest<Queue>(
      base + '&search=' + encodeURIComponent(search) + '&offset=' + offset + '&risk=' + Number(riskOnly),
      { signal: c.signal },
    ).then(setQueue).catch((e) => {
      if (!c.signal.aborted) showError(e.message);
    });
    return () => c.abort();
  }, [base, search, offset, riskOnly, nonce]);
  useEffect(() => {
    if (!id) return;
    const c = new AbortController();
    exitRequest<ExitDetail>(base + '&case=' + id, { signal: c.signal }).then(setDetail).catch((e) => {
      if (!c.signal.aborted) showError(e.message);
    });
    return () => c.abort();
  }, [base, id, nonce]);
  const row = id && detail?.id === id ? detail : null;
  function open(key: string, m = 'cases') {
    setId(key);
    setMode(m);
    setDetail(null);
    showError('');
    setMsg('');
    const url = new URL(location.href);
    if (key) url.searchParams.set('case', key);
    else url.searchParams.delete('case');
    history.replaceState(null, '', url);
  }
  async function write(url: string, init: RequestInit, toCase = false) {
    if (busy) return false;
    setBusy(true);
    showError('');
    setMsg('');
    try {
      const data = await exitRequest<{ id?: string }>(url, init);
      if (toCase && data.id) open(data.id);
      refresh((n) => n + 1);
      setMsg('Saved.');
      return true;
    } catch (e) {
      showError(e instanceof Error ? e.message : 'Unable to save.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  const post = (url: string, body: object, toCase = false) =>
    write(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, toCase);
  async function start(v: Values) {
    return post(base, { action: 'start', route: 'resignation', ...v }, true);
  }
  return (
    <main className='mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-7'>
      <header className='flex flex-wrap items-center justify-between gap-3'>
        <div>
          <h1 className='text-2xl font-semibold'>Exit Management</h1>
          <p className='text-sm text-text-secondary'>Resignations, clearances and final settlement</p>
        </div>
        <nav className='flex flex-wrap gap-2'>
          {(id || mode !== 'cases') && <button className={K_BTN} onClick={() => open('')}>All exits</button>}
          {queue?.self && (
            <button className={K_BTN_PRIMARY} onClick={() => open('', 'resign')}>
              Submit my resignation
            </button>
          )}
          {(queue?.ops || queue?.head) && (
            <button className={K_BTN} onClick={() => open('', 'source')}>Record approved exit</button>
          )}
          {(queue?.ops || queue?.head || queue?.inventory) && (
            <button
              className={K_BTN}
              onClick={() => open('', 'settings')}
            >
              Exit settings
            </button>
          )}
          {(queue?.ops || queue?.head) && (
            <a className={K_BTN} href={`/${org}/recruitment?view=exit-management&exitTab=manage`}>
              Historical exits
            </a>
          )}
          <Link className={K_BTN} href='/my-exit' prefetch={false}>My exit documents</Link>
        </nav>
      </header>
      {error && <p role='alert' className='rounded-lg border border-red-300 p-3'>{error}</p>}
      {msg && <p role='status'>{msg}</p>}
      {!queue
        ? <SkeletonPage label='Loading exits…' />
        : mode === 'settings'
        ? <ExitSettings {...queue} busy={busy} save={(p) => post(base + '&settings=1', p)} />
        : mode === 'resign'
        ? (
          <section className={card}>
            <h2 className='text-xl font-semibold'>My resignation</h2>
            <p>
              HR Operations, your reporting manager and your department head will receive your submission.
            </p>
            <ExitForm
              busy={busy}
              action={{
                id: 'start',
                label: 'Submit resignation',
                fields: [
                  field('date', 'Intended last working day', 'date'),
                  field('reason', 'Reason for resigning', 'note'),
                ],
              }}
              submit={start}
            />
          </section>
        )
        : mode === 'source'
        ? (
          <section className={card}>
            <h2>Approved separation or contract end</h2>
            <ExitForm
              busy={busy}
              action={{
                id: 'source',
                label: 'Open exit case',
                fields: [
                  field('employee', 'Employee', 'choices', queue.employees),
                  field(
                    'route',
                    'Exit route',
                    'choices',
                    options(
                      'contract',
                      'probation',
                      'performance',
                      'disciplinary',
                      ...(queue.head ? ['abandonment'] : []),
                    ),
                  ),
                  field('reference', 'Approved source case or contract reference'),
                  field('date', 'Agreed last day or first day absent', 'date'),
                  note,
                ],
              }}
              submit={start}
            />
          </section>
        )
        : id
        ? row
          ? (
            <ExitCase
              key={row.id}
              row={row}
              base={base}
              people={queue.people}
              replacements={queue.replacementChoices || []}
              busy={busy}
              send={(action, v) =>
                post(base + '&case=' + id + '&revision=' + row.revision, {
                  action,
                  ...v,
                  ...(action === 'decide' ? { approve: v.approve === 'yes' } : {}),
                })}
              upload={(date, file) =>
                write(base + '&case=' + id + '&period=' + date, { method: 'PUT', body: file })}
            />
          )
          : <SkeletonPage tiles={0} columns={2} label='Loading case…' />
        : (
          <>
            <section className={card}>
              <div className='flex flex-wrap items-center justify-between gap-3'>
                <h2 className='text-xl font-semibold'>Exit cases</h2>
                <span>{queue.total} cases · {queue.risks} at risk</span>
              </div>
              <form
                className='flex gap-2'
                onSubmit={(e) => {
                  e.preventDefault();
                  setOffset(0);
                  setSearch(needle);
                }}
              >
                <input
                  className={K_FIELD}
                  aria-label='Search exits'
                  value={needle}
                  placeholder='Employee, code or department'
                  onChange={(e) => setNeedle(e.target.value)}
                />
                <button className={K_BTN}>Search</button>
              </form>
              <label className='flex items-center gap-2'>
                <input
                  type='checkbox'
                  checked={riskOnly}
                  onChange={(e) => {
                    setRiskOnly(e.target.checked);
                    setOffset(0);
                  }}
                />Show at-risk exits only
              </label>
              <ul className='divide-y'>
                {queue.rows.map((r) => (
                  <li key={r.id}>
                    <button
                      className='flex w-full flex-wrap justify-between gap-2 py-3 text-left'
                      onClick={() => open(r.id)}
                    >
                      <span>
                        <strong>{r.name}</strong> · {r.code}
                        <br />
                        {stageName(r.stage)}
                      </span>
                      <span>
                        {r.confirmed || 'Date pending'} {r.risk && ' · At risk'}{' '}
                        {r.remaining != null && ' · ' + r.remaining + ' days remaining'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {!queue.rows.length && <p>No exit cases match your access and search.</p>}
              {queue.total > 50 && (
                <div className='flex gap-2'>
                  <button className={K_BTN} disabled={!offset} onClick={() => setOffset(offset - 50)}>
                    Previous
                  </button>
                  <button
                    className={K_BTN}
                    disabled={offset + 50 >= queue.total}
                    onClick={() => setOffset(offset + 50)}
                  >
                    Next
                  </button>
                </div>
              )}
            </section>
            <section className={card}>
              <button
                className={K_BTN}
                onClick={() =>
                  exitRequest<NonNullable<typeof analytics>>(base + '&analytics=1').then(setAnalytics).catch(
                    (e) => {
                      setAnalytics((previous) => previous ? { ...previous, stale: true } : previous);
                      showError(e.message);
                    },
                  )}
              >
                View attrition summary
              </button>
              {analytics && (
                <>
                  <p>
                    {analytics.stale ? 'Refresh failed. Last successful update' : 'Updated'}{' '}
                    {new Date(analytics.asOf).toLocaleString()}
                  </p>
                  {!analytics.rows.length && <p>No reportable cohorts for your access.</p>}
                  {analytics.rows.map((a, i) => (
                    <p key={i}>
                      {a.month} · {a.department} · {a.location} · {a.theme} {a.reason} · {a.exits} exits{' '}
                      {a.tenure_days != null && '· Average tenure ' + a.tenure_days + ' days'} ·{' '}
                      {a.late_settlements} late settlements
                    </p>
                  ))}
                </>
              )}
            </section>
          </>
        )}
    </main>
  );
}
