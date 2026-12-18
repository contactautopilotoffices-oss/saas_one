'use client';
// Onboarding (MH2) inside the Recruitment workspace, after the approved canvas prototype (owner 2026-12-16): view tabs
// on top (Today, Cases, Joining week, First 60 days, Probation, Settings), a case page and a per-person document list.
// It reads and writes only through /api/hr/onboarding, so the workflow rules are unchanged.
import { useCallback, useEffect, useState } from 'react';
import { Download, Plus } from 'lucide-react';
import { OnboardingBoard } from './OnboardingBoard';
import { type Choice, Field, IntakeForm, type WorkflowCase } from './OnboardingCaseForms';
import { OnboardingSettings } from './OnboardingSettings';
import { CasePage } from './mh2/CasePage';
import { CasesList } from './mh2/CasesList';
import { DocChecklist } from './mh2/DocChecklist';
import { FirstDays } from './mh2/FirstDays';
import { JoiningWeek } from './mh2/JoiningWeek';
import { Probation } from './mh2/Probation';
import { Today } from './mh2/Today';
import type { Queue, Summary, View } from './mh2/types';
import { day, daysBetween, groupOf, s, today } from './mh2/ui';

const PAGE = 50, MAX_ROWS = 500;
const VIEWS: View[] = ['today', 'cases', 'joining', 'first', 'probation', 'settings'];
async function read(url: string, init: RequestInit = {}) {
  const res = await fetch(url, { ...init, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Unable to load onboarding.');
  return data;
}
const viewFromUrl = (): View => {
  const v = new URL(window.location.href).searchParams.get('ob') as View;
  return VIEWS.includes(v) ? v : 'today';
};

export default function OnboardingWorkspace(
  { org, initialId, legacyId }: { org: string; initialId?: string; legacyId?: string },
) {
  const base = '/api/hr/onboarding?org=' + encodeURIComponent(org);
  const [view, setView] = useState<View>('today');
  useEffect(() => setView(viewFromUrl()), []);
  const [id, setId] = useState(initialId || ''), [screen, setScreen] = useState<'main' | 'intake' | 'docs'>(legacyId ? 'intake' : 'main');
  const [caseData, setCase] = useState<WorkflowCase | null>(null), [queue, setQueue] = useState<Queue | null>(null);
  const [rows, setRows] = useState<Summary[]>([]), [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), [msg, setMsg] = useState(''), [error, setError] = useState('');
  const [month, setMonth] = useState(''), [payroll, setPayroll] = useState<{ count: number; held: number; cutoff: string | null } | null>(null);
  const [existing, setExisting] = useState<Choice[] | null>(null);
  const [layout, setLayout] = useState<'list' | 'board'>('list'), [boardOff, setBoardOff] = useState(false);
  const hideBoard = useCallback(() => setBoardOff(true), []);
  const url = base + '&id=' + encodeURIComponent(caseData?.caseId || id);
  useEffect(() => {
    setId(initialId || '');
    if (legacyId) setScreen('intake');
    else if (initialId) setScreen('main');
  }, [initialId, legacyId]);
  // Every case the person can see (up to 500), so Today and the week views count everyone, not one page.
  useEffect(() => {
    const controller = new AbortController(), signal = controller.signal;
    read(base + '&offset=0', { signal }).then(async (first: Queue) => {
      if (signal.aborted) return;
      setQueue(first);
      setRows(first.rows);
      const offsets: number[] = [];
      for (let n = PAGE; n < Math.min(first.total, MAX_ROWS); n += PAGE) offsets.push(n);
      if (!offsets.length) return;
      const pages = await Promise.all(offsets.map((n) => read(base + '&offset=' + n, { signal }).then((d: Queue) => d.rows).catch(() => [])));
      if (!signal.aborted) setRows([...first.rows, ...pages.flat()]);
    }).catch((e) => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [base, refresh]);
  useEffect(() => {
    const controller = new AbortController();
    setCase(null);
    setLoading(!!id);
    if (id) {
      read(base + '&id=' + encodeURIComponent(id), { signal: controller.signal })
        .then((d) => { if (!controller.signal.aborted) setCase(d); })
        .catch((e) => { if (!controller.signal.aborted) setError(e.message); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }
    return () => controller.abort();
  }, [base, id, refresh]);
  function syncUrl(next: { case?: string; ob?: View }) {
    const uri = new URL(window.location.href);
    uri.searchParams.delete('legacy');
    if (next.case) uri.searchParams.set('case', next.case);
    else uri.searchParams.delete('case');
    if (next.ob) uri.searchParams.set('ob', next.ob);
    window.history.replaceState(null, '', uri);
  }
  function open(value: string) {
    setId(value);
    setScreen('main');
    setMsg('');
    setError('');
    syncUrl({ case: value, ob: value ? 'cases' : view });
    if (value) setView('cases');
  }
  function go(next: View) {
    setView(next);
    setId('');
    setScreen('main');
    setMsg('');
    setError('');
    syncUrl({ ob: next });
  }
  async function write(target: string, init: RequestInit, intake = false) {
    if (busy) return false;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const data = await read(target, init);
      if (intake) {
        const next = data.result?.intakeId || data.result?.id;
        if (next) open(next);
      }
      setMsg(data.result?.issues?.length ? 'Handoff saved. Complete the listed fields.' : data.result?.duplicate ? 'Handoff saved for identity review.' : 'Saved.');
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
    write(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, body.kind === 'intake');
  const upload = (target: string, file: File) => write(target, { method: 'PUT', body: file });

  const now = today(), open7 = rows.filter((r) => {
    const d = day(r.joiningDate);
    return ['documents', 'verification', 'approval', 'ready'].includes(r.phase) && d && daysBetween(now, d) >= 0 && daysBetween(now, d) < 7;
  }).length;
  const tabs: [View, string, number | null][] = [
    ['today', 'Today', null],
    ['cases', 'Cases', rows.filter((r) => groupOf(r.phase)).length],
    ['joining', 'Joining week', open7],
    ['first', 'First 60 days', rows.filter((r) => r.phase === 'induction').length],
    ['probation', 'Probation', rows.filter((r) => ['probation', 'letter'].includes(r.phase)).length],
    ...(queue?.canSetCutoff ? [['settings', 'Settings', null] as [View, string, null]] : []),
  ];
  const onCase = !!id && screen === 'main';
  return (
    <section aria-label='Onboarding' className={s.th}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, borderBottom: '1px solid var(--line)', paddingBottom: 10 }}>
        <nav aria-label='Onboarding views' style={{ display: 'flex', flexWrap: 'wrap', gap: 4, flex: '1 1 auto' }}>
          {tabs.map(([key, label, count]) => {
            const on = (id ? key === 'cases' : view === key) && screen !== 'intake';
            return (
              <button type='button' key={key} className={`${s.tab} ${on ? s.tabOn : ''}`} aria-current={on ? 'page' : undefined} onClick={() => go(key)}>
                {label}{count !== null && <span className={s.mono} style={{ color: 'var(--mute)' }}>{count}</span>}
              </button>
            );
          })}
        </nav>
        {view === 'cases' && !onCase && screen === 'main' && !boardOff && (
          <div role='group' aria-label='Case layout' style={{ display: 'inline-flex', background: 'var(--sunk)', borderRadius: 10, padding: 3, gap: 2 }}>
            {(['list', 'board'] as const).map((k) => (
              <button type='button' key={k} aria-pressed={layout === k} onClick={() => setLayout(k)} style={{ padding: '6px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700, border: 0, cursor: 'pointer', background: layout === k ? 'var(--card)' : 'transparent', color: layout === k ? 'var(--ink)' : 'var(--mute)', boxShadow: layout === k ? '0 1px 2px rgba(16,24,40,.12)' : undefined }}>
                {k === 'list' ? 'List' : 'Pipeline'}
              </button>
            ))}
          </div>
        )}
        {queue?.canExport && <a className={s.btn2} href={base + '&export=1'}><Download size={16} aria-hidden />Export list</a>}
        {queue?.canAdd && screen !== 'intake' && (
          <button type='button' className={s.btn} onClick={() => { open(''); setScreen('intake'); }}><Plus size={16} strokeWidth={2.4} aria-hidden />New case</button>
        )}
      </div>
      {error && (
        <div role='alert' style={{ padding: '12px 16px', borderRadius: 14, background: 'var(--ross)', color: 'var(--ros)', fontWeight: 600, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <span style={{ flex: 1 }}>{error}</span>
          <button type='button' className={`${s.btn2} ${s.small}`} onClick={() => { setError(''); setRefresh((n) => n + 1); }}>Refresh</button>
        </div>
      )}
      {(busy || msg) && <p role='status' aria-live='polite' style={{ margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--ind)' }}>{busy ? 'Saving…' : msg}</p>}
      <fieldset disabled={busy} aria-busy={busy} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
        {!queue && !error && <p style={{ color: 'var(--sub)' }}>Loading onboarding…</p>}

        {queue && screen === 'intake' && (
          <section className={s.card} style={{ padding: '22px 24px', display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>New case</h2>
              <p style={{ margin: '4px 0 0', color: 'var(--sub)' }}>A direct hire or a rehire. Accepted offers arrive from Recruitment on their own.</p>
            </div>
            {legacyId && (
              <button type='button' className={s.btn} style={{ alignSelf: 'flex-start' }} onClick={() => write(base + '&id=' + encodeURIComponent(legacyId) + '&adopt=1', { method: 'POST' }, true)}>
                Review selected historical handoff
              </button>
            )}
            <details>
              <summary style={{ cursor: 'pointer', fontWeight: 700 }}>Continue an existing pre-joining case</summary>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                <button type='button' className={s.btn2} onClick={async () => { try { setExisting(await read(base + '&existing=1')); } catch (e) { setError((e as Error).message); } }}>Find eligible cases</button>
                {existing && !existing.length && <span style={{ color: 'var(--sub)', alignSelf: 'center' }}>No eligible earlier cases.</span>}
                {existing?.map((c) => (
                  <button
                    type='button'
                    key={c.id}
                    className={s.btn2}
                    onClick={() => {
                      if (window.confirm('Review the earlier checklist for ' + c.name + ' and continue under the same case reference?')) void write(base + '&id=' + c.id + '&adopt=1', { method: 'POST' }, true);
                    }}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            </details>
            <IntakeForm sites={queue.sites} people={queue.people} send={send} />
          </section>
        )}

        {queue && screen === 'docs' && id && (
          <DocChecklist base={base} caseId={caseData?.caseId || id} back={() => { setScreen('main'); setRefresh((n) => n + 1); }} saved={(text) => setMsg(text)} />
        )}

        {queue && onCase && loading && <p style={{ color: 'var(--sub)' }}>Loading case…</p>}
        {queue && onCase && caseData && (
          <CasePage
            key={caseData.id + '-' + caseData.revision + '-' + caseData.flow.revision}
            row={caseData}
            people={queue.people}
            sites={queue.sites}
            url={url}
            send={send}
            upload={upload}
            post={(target) => write(target, { method: 'POST' })}
            back={() => open('')}
            checklist={() => setScreen('docs')}
          />
        )}

        {queue && !id && screen === 'main' && view === 'today' && (
          <Today rows={rows} counts={queue.counts} total={queue.total} dashboard={queue.dashboard} feedback={queue.feedback} open={open} go={go} />
        )}
        {queue && !id && screen === 'main' && view === 'cases' && (layout === 'list' || boardOff) && (
          <CasesList rows={rows} total={queue.total} open={open} capped={queue.total > rows.length} />
        )}
        {queue && !id && screen === 'main' && view === 'cases' && layout === 'board' && !boardOff && (
          <OnboardingBoard base={base} open={open} refresh={refresh} onChanged={() => setRefresh((n) => n + 1)} onUnavailable={hideBoard} />
        )}
        {queue && !id && screen === 'main' && view === 'joining' && <JoiningWeek rows={rows} base={base} refresh={refresh} open={open} send={send} />}
        {queue && !id && screen === 'main' && view === 'first' && <FirstDays rows={rows} base={base} refresh={refresh} open={open} />}
        {queue && !id && screen === 'main' && view === 'probation' && <Probation rows={rows} base={base} refresh={refresh} open={open} />}
        {queue && !id && screen === 'main' && view === 'settings' && queue.canSetCutoff && (
          <>
            <section className={s.card} style={{ padding: '22px 24px' }}>
              <h2 style={{ margin: '0 0 4px', fontSize: 20, fontWeight: 800 }}>Onboarding settings</h2>
              <p style={{ margin: '0 0 18px', color: 'var(--sub)' }}>Company defaults for every new case</p>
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
            <section className={s.card} style={{ padding: '22px 24px' }}>
              <h2 className={s.h2}>Monthly payroll joiners</h2>
              <form
                style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10, marginTop: 14 }}
                onSubmit={async (e) => {
                  e.preventDefault();
                  try { setError(''); setPayroll(await read(base + '&payroll=' + month)); } catch (x) { setError((x as Error).message); }
                }}
              >
                <Field label='Payroll month'>
                  <input type='month' required className={s.fld} value={month} onChange={(e) => { setMonth(e.target.value); setPayroll(null); }} />
                </Field>
                <button className={s.btn2}>Reconcile</button>
              </form>
              {payroll && (
                <p style={{ margin: '14px 0 0' }}>
                  {payroll.count} ready · {payroll.held} held · Cutoff {payroll.cutoff || 'required'}{' '}
                  {queue.canExport && payroll.cutoff && payroll.held === 0 && <a href={base + '&payroll=' + month + '&export=1'}>Download joiner file</a>}
                </p>
              )}
            </section>
          </>
        )}
      </fieldset>
    </section>
  );
}
