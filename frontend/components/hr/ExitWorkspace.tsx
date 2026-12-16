'use client';
// Exit Management (MH6), after the approved canvas prototype (owner 2026-12-16): view tabs over every exit this person
// can see, the case page, and the forms that start an exit. Data and every rule come from /api/hr/exits as before.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import type { Values } from './ExitForms';
import type { ExitDetail } from './ExitCase';
import { ExitSettings } from './ExitSettings';
import { s } from '../candidates/mh2/ui';
import { type Queue, type Row, stageOf, openLines, type View } from './exit/model';
import { Today } from './exit/Today';
import { CasesList } from './exit/CasesList';
import { CasePage } from './exit/CasePage';
import { NewCase, Resign } from './exit/NewCase';
import { Clearance, Closure, Settlement } from './exit/Boards';

export async function exitRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: 'no-store', ...init });
  const value = await res.json();
  if (!res.ok) throw new Error(value.error || 'Unable to load exit management.');
  return value;
}

const PAGE = 50, MAX_ROWS = 500;
const VIEWS: View[] = ['today', 'cases', 'clearance', 'settlement', 'closure', 'settings'];
const viewFromUrl = (): View => {
  const v = new URL(window.location.href).searchParams.get('ex') as View;
  return VIEWS.includes(v) ? v : 'today';
};

export default function ExitWorkspace({ org, initialCase, titled }: { org: string; initialCase?: string; titled?: boolean }) {
  const base = '/api/hr/exits?org=' + encodeURIComponent(org);
  const [view, setView] = useState<View>('today');
  useEffect(() => setView(viewFromUrl()), []);
  const [id, setId] = useState(initialCase || ''), [screen, setScreen] = useState<'main' | 'resign' | 'new'>('main');
  const [queue, setQueue] = useState<Queue | null>(null), [rows, setRows] = useState<Row[]>([]), [detail, setDetail] = useState<ExitDetail | null>(null);
  const [search, setSearch] = useState(''), [riskOnly, setRiskOnly] = useState(false), [nonce, refresh] = useState(0);
  const [busy, setBusy] = useState(false), [error, showError] = useState(''), [msg, setMsg] = useState('');

  // Every exit the person can see (up to 500), so the counts on each tab cover everyone, not one page.
  useEffect(() => {
    const c = new AbortController(), signal = c.signal;
    const page = (n: number) => exitRequest<Queue>(base + '&search=' + encodeURIComponent(search) + '&offset=' + n + '&risk=' + Number(riskOnly), { signal });
    page(0).then(async (first) => {
      if (signal.aborted) return;
      setQueue(first);
      setRows(first.rows);
      const offsets: number[] = [];
      for (let n = PAGE; n < Math.min(first.total, MAX_ROWS); n += PAGE) offsets.push(n);
      if (!offsets.length) return;
      const pages = await Promise.all(offsets.map((n) => page(n).then((d) => d.rows).catch(() => [] as Row[])));
      if (!signal.aborted) setRows([...first.rows, ...pages.flat()]);
    }).catch((e) => { if (!signal.aborted) showError(e.message); });
    return () => c.abort();
  }, [base, search, riskOnly, nonce]);
  useEffect(() => {
    if (!id) return;
    const c = new AbortController();
    exitRequest<ExitDetail>(base + '&case=' + id, { signal: c.signal }).then(setDetail).catch((e) => {
      if (!c.signal.aborted) showError(e.message);
    });
    return () => c.abort();
  }, [base, id, nonce]);
  const row = id && detail?.id === id ? detail : null;

  function syncUrl(caseId: string, ex: View) {
    const url = new URL(location.href);
    if (caseId) url.searchParams.set('case', caseId);
    else url.searchParams.delete('case');
    url.searchParams.set('ex', ex);
    history.replaceState(null, '', url);
  }
  function open(key: string) {
    setId(key);
    setDetail(null);
    setScreen('main');
    showError('');
    setMsg('');
    syncUrl(key, view);
  }
  function go(next: View) {
    setView(next);
    setId('');
    setScreen('main');
    showError('');
    setMsg('');
    syncUrl('', next);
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
    write(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, toCase);
  const start = (v: Values) => post(base, { action: 'start', route: 'resignation', ...v }, true);

  const live = rows.filter((r) => !['closed', 'withdrawn'].includes(stageOf(r)));
  const canSettings = !!(queue?.ops || queue?.head || queue?.inventory);
  const tabs: [View, string, number | null][] = [
    ['today', 'Today', null],
    ['cases', 'Cases', live.length],
    ['clearance', 'Clearance', live.filter((r) => openLines(r).length).length],
    ['settlement', 'Settlement', live.filter((r) => stageOf(r) === 'settlement').length],
    ['closure', 'Letters and closure', live.filter((r) => stageOf(r) === 'closure').length],
    ...(canSettings ? [['settings', 'Settings', null] as [View, string, null]] : []),
  ];
  const summary = rows.find((r) => r.id === id);

  const body = (
    <section aria-label='Exit Management' className={s.th}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, borderBottom: '1px solid var(--line)', paddingBottom: 10 }}>
        <nav aria-label='Exit views' style={{ display: 'flex', flexWrap: 'wrap', gap: 4, flex: '1 1 auto' }}>
          {tabs.map(([key, label, count]) => {
            const on = !id && screen === 'main' && view === key;
            return (
              <button type='button' key={key} className={`${s.tab} ${on ? s.tabOn : ''}`} aria-current={on ? 'page' : undefined} onClick={() => go(key)}>
                {label}{count !== null && <span className={s.mono} style={{ color: 'var(--mute)' }}>{count}</span>}
              </button>
            );
          })}
        </nav>
        {(queue?.ops || queue?.head) && <a className={s.btn2} href={`/${org}/recruitment?view=exit-management&exitTab=manage`}>Historical exits</a>}
        <Link className={s.btn2} href='/my-exit' prefetch={false}>My exit documents</Link>
        {queue?.self && screen !== 'resign' && (
          <button type='button' className={queue.ops || queue.head ? s.btn2 : s.btn} onClick={() => { open(''); setScreen('resign'); }}>Submit my resignation</button>
        )}
        {(queue?.ops || queue?.head) && screen !== 'new' && (
          <button type='button' className={s.btn} onClick={() => { open(''); setScreen('new'); }}><Plus size={16} strokeWidth={2.4} aria-hidden />New exit case</button>
        )}
      </div>
      {error && (
        <div role='alert' style={{ padding: '12px 16px', borderRadius: 14, background: 'var(--ross)', color: 'var(--ros)', fontWeight: 600, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ flex: 1 }}>{error}</span>
          <button type='button' className={`${s.btn2} ${s.small}`} onClick={() => { showError(''); refresh((n) => n + 1); }}>Refresh</button>
        </div>
      )}
      {(busy || msg) && <p role='status' aria-live='polite' style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--ind)' }}>{busy ? 'Saving…' : msg}</p>}

      {!queue && !error && <p style={{ color: 'var(--sub)', margin: 0 }}>Loading exits…</p>}
      {queue && screen === 'resign' && <Resign busy={busy} submit={start} cancel={() => setScreen('main')} />}
      {queue && screen === 'new' && <NewCase employees={queue.employees} head={queue.head} busy={busy} submit={start} cancel={() => setScreen('main')} />}
      {queue && screen === 'main' && id && (
        row
          ? (
            <CasePage
              key={row.id}
              row={row}
              summary={summary}
              base={base}
              people={queue.people}
              replacements={queue.replacementChoices || []}
              busy={busy}
              back={() => open('')}
              send={(action, v) =>
                post(base + '&case=' + id + '&revision=' + row.revision, {
                  action,
                  ...v,
                  ...(action === 'decide' ? { approve: v.approve === 'yes' } : {}),
                })}
              upload={(date, file) => write(base + '&case=' + id + '&period=' + date, { method: 'PUT', body: file })}
            />
          )
          : <p style={{ color: 'var(--sub)', margin: 0 }}>Loading case…</p>
      )}
      {queue && screen === 'main' && !id && (
        view === 'today'
          ? <Today rows={rows} open={open} go={go} settlementDays={queue.rules?.settlementDays} />
          : view === 'cases'
          ? (
            <CasesList
              rows={rows}
              open={open}
              capped={queue.total > rows.length}
              riskOnly={riskOnly}
              setRiskOnly={setRiskOnly}
              search={setSearch}
            />
          )
          : view === 'clearance'
          ? <Clearance rows={rows} open={open} />
          : view === 'settlement'
          ? <Settlement rows={rows} open={open} />
          : view === 'closure'
          ? <Closure rows={rows} open={open} base={base} />
          : canSettings
          ? <ExitSettings {...queue} busy={busy} save={(p) => post(base + '&settings=1', p)} />
          : null
      )}
    </section>
  );
  if (!titled) return body;
  return (
    <main style={{ maxWidth: 1440, margin: '0 auto', padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
      <header>
        <h1 style={{ margin: 0, fontSize: 26, fontWeight: 800 }}>Exit Management</h1>
        <p style={{ margin: '4px 0 0', color: 'var(--color-text-secondary, #4a5361)' }}>Resignations, clearances and final settlement</p>
      </header>
      {body}
    </main>
  );
}
