'use client';
// The onboarding pipeline (Offered → Onboarding task → Onboarding status → Confirmation), after the owner's HRMS
// walkthrough video. It only reads the board and calls the same onboarding API as the case page; "Open case" still
// opens today's case screen, so nothing about the existing flow changes.
import { useEffect, useState } from 'react';
import { Field } from './OnboardingCaseForms';
import {
  K_BTN,
  K_BTN_GHOST,
  K_BTN_PRIMARY,
  K_CARD,
  K_FIELD,
  K_TABLE,
  K_TABLE_WRAP,
  K_TD,
  K_TH,
  K_TR,
  type PillTone,
  StatusPill,
} from './page-kit';
import { Dialog } from './ui';

type Tab = 'offered' | 'tasks' | 'status' | 'confirmation';
type Row = {
  id: string;
  caseId?: string;
  name?: string;
  role?: string;
  department?: string;
  location?: string;
  email?: string;
  joiningDate?: string;
  phase: string;
  revision?: number;
  docRevision?: number;
  activated?: boolean;
  decisionOverdue?: boolean;
  documents?: { total: number; uploaded: number; verified: number; rejected: number; blocking: number };
  assets?: { items: string[]; done: boolean; requested: boolean };
};
type Board = { rows: Row[]; total: number; tabs: Partial<Record<Tab, number>>; canAdd: boolean; canWaive: boolean };
type SetupDoc = {
  id: string;
  code?: string;
  label: string;
  required?: boolean;
  waived?: boolean;
  status: string;
  hasSubmission?: boolean;
  appointmentLetter?: boolean;
};
type Setup = {
  caseId: string;
  name: string;
  phase: string;
  docRevision: number;
  finalized: boolean;
  canEdit: boolean;
  canWaive: boolean;
  documents: SetupDoc[];
  removed: SetupDoc[];
  catalog: { code: string; label: string; required?: boolean }[];
  assets: string[];
  assetChoices: string[];
  assetsRequested: boolean;
};
type CaseDoc = {
  id: string;
  label: string;
  required: boolean;
  status: string;
  note?: string;
  hasSubmission?: boolean;
};
type CaseDetail = { caseId: string; docRevision: number; documents: CaseDoc[]; permissions: Record<string, boolean> };

const STEPS: [Tab, string][] = [
  ['offered', 'Offered'],
  ['tasks', 'Onboarding task'],
  ['status', 'Onboarding status'],
  ['confirmation', 'Confirmation'],
];
const JOINING: Record<string, [PillTone, string]> = {
  handoff: ['amber', 'Handoff to review'],
  duplicate: ['red', 'Already admitted'],
  linked: ['grey', 'Linked'],
  documents: ['blue', 'Pending documents'],
  verification: ['blue', 'Background check'],
  approval: ['amber', 'Awaiting decision'],
  ready: ['teal', 'Ready to join'],
  induction: ['green', 'Joined · induction'],
  probation: ['green', 'On probation'],
  letter: ['green', 'Outcome approved'],
  closed: ['grey', 'Confirmed'],
  withdrawn: ['red', 'Not joining'],
  no_show: ['red', 'No-show'],
  separation: ['grey', 'Relieved'],
};
const removable = (d: SetupDoc) =>
  !d.appointmentLetter && !d.hasSubmission && ['pending', 'rejected'].includes(d.status);

async function call(url: string, init: RequestInit = {}) {
  const res = await fetch(url, { ...init, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data.error || 'Unable to complete this onboarding request.'), { status: res.status });
  }
  return data;
}
const post = (base: string, body: Record<string, unknown>) =>
  call(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function OnboardingBoard(
  { base, open, refresh, onChanged, onUnavailable }: {
    base: string;
    open: (id: string) => void;
    refresh: number;
    onChanged: () => void;
    onUnavailable: () => void;
  },
) {
  const [tab, setTab] = useState<Tab>('tasks');
  const [board, setBoard] = useState<Board | null>(null);
  const [search, setSearch] = useState(''), [filter, setFilter] = useState(''), [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(''), [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [setupRow, setSetupRow] = useState<Row | null>(null);
  const [docsRow, setDocsRow] = useState<Row | null>(null);
  const [assetsRow, setAssetsRow] = useState<Row | null>(null);
  const [joinRow, setJoinRow] = useState<Row | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    call(
      base + '&board=' + tab + '&offset=' + offset + '&search=' + encodeURIComponent(filter),
      { signal: controller.signal },
    ).then((d) => {
      setBoard(d);
      setSelected([]);
    }).catch((e) => {
      if (controller.signal.aborted) return;
      // People who cannot use the board (managers, employees) keep today's case list.
      if (e.status === 403) onUnavailable();
      else setError(e.message);
    });
    return () => controller.abort();
  }, [base, tab, offset, filter, refresh, reload, onUnavailable]);
  async function act(body: Record<string, unknown>, done: string) {
    if (busy) return false;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await post(base, body);
      setMsg(done);
      setReload((n) => n + 1);
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function finalizeSelected() {
    const rows = (board?.rows || []).filter((r) => selected.includes(r.id) && r.caseId);
    if (!rows.length || busy) return;
    setBusy(true);
    setError('');
    let done = 0;
    for (const r of rows) {
      try {
        await post(base, { kind: 'setup', id: r.caseId, revision: r.docRevision, input: { finalize: true } });
        done++;
      } catch (e) {
        setError((r.name || 'A candidate') + ': ' + (e as Error).message);
      }
    }
    setBusy(false);
    setMsg(done + ' of ' + rows.length + ' finalized.');
    setReload((n) => n + 1);
    onChanged();
  }
  const rows = board?.rows || [];
  const who = (r: Row) => (
    <span>
      <strong className='block'>{r.name || 'Incomplete handoff'}</strong>
      <small className='text-text-secondary'>
        {[r.role, r.department, r.location].filter(Boolean).join(' · ')}
      </small>
    </span>
  );
  const pill = (r: Row) => {
    const [tone, label] = JOINING[r.phase] || ['grey', r.phase];
    return <StatusPill tone={tone}>{r.decisionOverdue ? 'Decision overdue' : label}</StatusPill>;
  };
  const openCase = (r: Row) => (
    <button type='button' className={K_BTN_GHOST} onClick={() => open(r.id)}>Open case</button>
  );
  return (
    <section aria-label='Onboarding pipeline' className='min-w-0 space-y-4'>
      <nav aria-label='Onboarding stages' className={K_CARD + ' flex flex-wrap gap-2 p-2'}>
        {STEPS.map(([key, label], n) => (
          <button
            key={key}
            type='button'
            aria-current={tab === key ? 'step' : undefined}
            onClick={() => {
              setTab(key);
              setOffset(0);
              setMsg('');
            }}
            className={'inline-flex h-9 items-center gap-2 rounded-[10px] px-3 text-sm font-semibold ' +
              (tab === key ? 'bg-primary/10 text-primary-dark' : 'text-text-secondary hover:bg-surface-elevated')}
          >
            <span
              aria-hidden
              className={'inline-grid h-5 w-5 place-items-center rounded-full text-xs ' +
                (tab === key ? 'bg-primary text-white' : 'bg-surface-elevated')}
            >
              {n + 1}
            </span>
            {label}
            <span className='tabular-nums text-text-tertiary'>{board?.tabs[key] ?? 0}</span>
          </button>
        ))}
      </nav>
      <div className='flex flex-wrap items-end justify-between gap-2'>
        <form
          className='flex flex-wrap items-end gap-2'
          onSubmit={(e) => {
            e.preventDefault();
            setOffset(0);
            setFilter(search.trim());
          }}
        >
          <Field label='Search candidates'>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={K_FIELD}
              placeholder='Name, role, location or email'
            />
          </Field>
          <button className={K_BTN}>Search</button>
          {filter && (
            <button
              type='button'
              className={K_BTN_GHOST}
              onClick={() => {
                setSearch('');
                setFilter('');
                setOffset(0);
              }}
            >
              Reset
            </button>
          )}
        </form>
        {tab === 'tasks' && (
          <button type='button' className={K_BTN_PRIMARY} disabled={!selected.length || busy} onClick={finalizeSelected}>
            Finalize ({selected.length})
          </button>
        )}
      </div>
      {error && <p role='alert' className='rounded-lg border border-red-300 p-3 text-sm'>{error}</p>}
      {msg && <p role='status' className='text-sm'>{msg}</p>}
      {!board && !error && <p>Loading the onboarding pipeline…</p>}
      {board && (
        <div className={K_CARD + ' ' + K_TABLE_WRAP}>
          <table className={K_TABLE}>
            <thead>
              <tr>
                {tab === 'tasks' && (
                  <th className={K_TH}>
                    <input
                      type='checkbox'
                      aria-label='Select every candidate on this page'
                      checked={!!rows.length && selected.length === rows.length}
                      onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])}
                    />
                  </th>
                )}
                <th className={K_TH}>Candidate</th>
                <th className={K_TH}>Joining date</th>
                {tab === 'offered' && <th className={K_TH}>Handoff</th>}
                {tab === 'tasks' && <th className={K_TH}>Documents</th>}
                {tab === 'tasks' && <th className={K_TH}>Assets</th>}
                {tab === 'status' && <th className={K_TH}>Joining status</th>}
                {tab === 'status' && <th className={K_TH}>Documents</th>}
                {tab === 'status' && <th className={K_TH}>Assets</th>}
                {tab === 'status' && <th className={K_TH}>Email</th>}
                {tab === 'confirmation' && <th className={K_TH}>Status</th>}
                <th className={K_TH}>
                  <span className='sr-only'>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={K_TR}>
                  {tab === 'tasks' && (
                    <td className={K_TD}>
                      <input
                        type='checkbox'
                        aria-label={'Select ' + (r.name || 'candidate')}
                        checked={selected.includes(r.id)}
                        onChange={(e) =>
                          setSelected((s) => e.target.checked ? [...s, r.id] : s.filter((x) => x !== r.id))}
                      />
                    </td>
                  )}
                  <td className={K_TD}>{who(r)}</td>
                  <td className={K_TD}>{r.joiningDate || '—'}</td>
                  {tab === 'offered' && <td className={K_TD}>{pill(r)}</td>}
                  {tab === 'tasks' && (
                    <td className={K_TD}>{r.documents ? r.documents.total + ' requested' : '—'}</td>
                  )}
                  {tab === 'tasks' && <td className={K_TD}>{r.assets?.items.join(', ') || 'None'}</td>}
                  {tab === 'status' && <td className={K_TD}>{pill(r)}</td>}
                  {tab === 'status' && (
                    <td className={K_TD}>
                      {r.documents && (
                        <button
                          type='button'
                          className={K_BTN_GHOST + ' tabular-nums'}
                          title='Verified / uploaded / requested'
                          onClick={() => setDocsRow(r)}
                        >
                          {r.documents.verified}/{r.documents.uploaded}/{r.documents.total}
                          {r.documents.rejected ? ' · ' + r.documents.rejected + ' to correct' : ''}
                        </button>
                      )}
                    </td>
                  )}
                  {tab === 'status' && (
                    <td className={K_TD}>
                      {r.assets && (
                        <button type='button' className={K_BTN_GHOST + ' tabular-nums'} onClick={() => setAssetsRow(r)}>
                          {r.assets.done ? r.assets.items.length : 0}/{r.assets.items.length}
                        </button>
                      )}
                    </td>
                  )}
                  {tab === 'status' && <td className={K_TD + ' break-all'}>{r.email || '—'}</td>}
                  {tab === 'confirmation' && <td className={K_TD}>{pill(r)}</td>}
                  <td className={K_TD}>
                    <div className='flex flex-wrap justify-end gap-1'>
                      {tab === 'offered' && (
                        <button type='button' className={K_BTN} onClick={() => open(r.id)}>Start onboarding</button>
                      )}
                      {tab === 'tasks' && r.caseId && (
                        <button type='button' className={K_BTN} onClick={() => setSetupRow(r)}>Set up</button>
                      )}
                      {tab === 'status' && r.phase === 'ready' && !r.activated && r.caseId && (
                        <button type='button' className={K_BTN} onClick={() => setJoinRow(r)}>Activate</button>
                      )}
                      {['status', 'confirmation'].includes(tab) && r.activated && r.caseId && (
                        <button
                          type='button'
                          className={K_BTN_GHOST}
                          disabled={busy}
                          onClick={() =>
                            act({ kind: 'activation', id: r.caseId }, 'Activation email queued for ' + r.name + '.')}
                        >
                          Send activation email
                        </button>
                      )}
                      {tab !== 'offered' && openCase(r)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p className='p-4 text-sm'>No candidates at this stage.</p>}
        </div>
      )}
      {board && board.total > 50 && (
        <div className='flex items-center gap-3'>
          <button type='button' className={K_BTN} disabled={!offset} onClick={() => setOffset((n) => n - 50)}>
            Previous
          </button>
          <span>{offset + 1}–{Math.min(offset + 50, board.total)} of {board.total}</span>
          <button
            type='button'
            className={K_BTN}
            disabled={offset + 50 >= board.total}
            onClick={() => setOffset((n) => n + 50)}
          >
            Next
          </button>
        </div>
      )}
      {setupRow?.caseId && (
        <SetupPanel
          base={base}
          row={setupRow}
          onClose={() => setSetupRow(null)}
          onSaved={(text) => {
            setMsg(text);
            setReload((n) => n + 1);
            onChanged();
          }}
        />
      )}
      {docsRow?.caseId && (
        <DocumentsPanel
          base={base}
          row={docsRow}
          onClose={() => setDocsRow(null)}
          onChanged={() => {
            setReload((n) => n + 1);
            onChanged();
          }}
        />
      )}
      {assetsRow && (
        <Dialog
          open
          labelId='onboarding-assets-title'
          title={'Assets for ' + (assetsRow.name || 'candidate')}
          onClose={() => setAssetsRow(null)}
          footer={assetsRow.assets?.requested && !assetsRow.assets.done
            ? (
              <button
                type='button'
                className={K_BTN_PRIMARY}
                disabled={busy}
                onClick={() => act({ kind: 'remind', id: assetsRow.caseId }, 'Reminder sent to the asset owners.')}
              >
                Send reminder to Admin
              </button>
            )
            : undefined}
        >
          <ul className='divide-y divide-border text-sm'>
            {(assetsRow.assets?.items || []).map((a) => (
              <li key={a} className='flex justify-between py-2'>
                <span>{a}</span>
                <span>{assetsRow.assets?.done ? 'Issued' : assetsRow.assets?.requested ? 'Requested' : 'Not requested yet'}</span>
              </li>
            ))}
          </ul>
          {!assetsRow.assets?.items.length && <p className='text-sm'>No assets selected for this candidate.</p>}
          {!assetsRow.assets?.requested && (
            <p className='mt-2 text-sm text-text-secondary'>Admin receives the request when the joining is confirmed.</p>
          )}
        </Dialog>
      )}
      {joinRow?.caseId && (
        <JoinDialog
          row={joinRow}
          busy={busy}
          onClose={() => setJoinRow(null)}
          onJoin={async (date, email) => {
            const ok = await act(
              { kind: 'command', id: joinRow.caseId, revision: joinRow.revision, input: { action: 'join', date } },
              joinRow.name + ' is activated.',
            );
            if (ok && email) {
              await act({ kind: 'activation', id: joinRow.caseId }, joinRow.name + ' is activated and the email is queued.');
            }
            if (ok) setJoinRow(null);
          }}
        />
      )}
    </section>
  );
}

function JoinDialog(
  { row, busy, onClose, onJoin }: {
    row: Row;
    busy: boolean;
    onClose: () => void;
    onJoin: (date: string, email: boolean) => void;
  },
) {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10)), [email, setEmail] = useState(true);
  return (
    <Dialog
      open
      size='sm'
      labelId='onboarding-join-title'
      title={'Activate ' + (row.name || 'candidate')}
      description='Confirms the actual joining date, exactly like “Confirm actual joining” on the case.'
      onClose={onClose}
      footer={
        <button type='button' className={K_BTN_PRIMARY} disabled={busy || !date} onClick={() => onJoin(date, email)}>
          Activate
        </button>
      }
    >
      <div className='grid gap-3'>
        <Field label='Actual joining date'>
          <input type='date' className={K_FIELD} value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' checked={email} onChange={(e) => setEmail(e.target.checked)} />
          Send the activation email
        </label>
      </div>
    </Dialog>
  );
}

function SetupPanel(
  { base, row, onClose, onSaved }: {
    base: string;
    row: Row;
    onClose: () => void;
    onSaved: (msg: string) => void;
  },
) {
  const [data, setData] = useState<Setup | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [remove, setRemove] = useState<string[]>([]), [restore, setRestore] = useState<string[]>([]);
  const [add, setAdd] = useState<{ code: string; label: string; required: boolean }[]>([]);
  const [assets, setAssets] = useState<string[]>([]), [extraAsset, setExtraAsset] = useState('');
  const [custom, setCustom] = useState(''), [customRequired, setCustomRequired] = useState(false);
  const [waiving, setWaiving] = useState(''), [reason, setReason] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    call(base + '&id=' + encodeURIComponent(row.caseId!) + '&setup=1', { signal: controller.signal })
      .then((d: Setup) => {
        setData(d);
        setAssets(d.assets);
        setRemove([]);
        setRestore([]);
        setAdd([]);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [base, row.caseId, reload]);
  const editable = !!data?.canEdit && data.phase === 'documents';
  const toggle = (list: string[], set: (v: string[]) => void, value: string, on: boolean) =>
    set(on ? [...list, value] : list.filter((x) => x !== value));
  async function save(input: Record<string, unknown>, text: string) {
    if (!data || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await post(base, { kind: 'setup', id: data.caseId, revision: data.docRevision, input });
      onSaved(text + (result.result?.notified ? ' The candidate was emailed the updated checklist.' : ''));
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  function changes(finalize: boolean) {
    const input: Record<string, unknown> = {};
    if (remove.length) input.remove = remove;
    if (restore.length) input.restore = restore;
    if (add.length) input.add = add.map((a) => (a.code === 'custom' ? a : { code: a.code, required: a.required }));
    if (data && JSON.stringify(assets) !== JSON.stringify(data.assets)) input.assets = assets;
    if (finalize) input.finalize = true;
    return input;
  }
  const allAssets = Array.from(new Set([...(data?.assetChoices || []), ...assets]));
  return (
    <Dialog
      open
      size='lg'
      labelId='onboarding-setup-title'
      title={'Onboarding task · ' + (row.name || 'candidate')}
      description='Tick the documents the candidate must upload and the assets Admin should issue, then finalize.'
      onClose={onClose}
      footer={data?.canEdit
        ? (
          <>
            <button
              type='button'
              className={K_BTN}
              disabled={busy || !Object.keys(changes(false)).length}
              onClick={async () => {
                if (await save(changes(false), 'Saved.')) setReload((n) => n + 1);
              }}
            >
              Save
            </button>
            <button
              type='button'
              className={K_BTN_PRIMARY}
              disabled={busy}
              onClick={async () => {
                if (await save(changes(true), (row.name || 'Candidate') + ' finalized.')) onClose();
              }}
            >
              {data.finalized ? 'Save' : 'Save and finalize'}
            </button>
          </>
        )
        : undefined}
    >
      {error && <p role='alert' className='mb-3 rounded-lg border border-red-300 p-3 text-sm'>{error}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && (
        <div className='grid gap-5 text-sm'>
          {!editable && data.canEdit && (
            <p className='text-text-secondary'>
              Documents can be changed only while documents are being collected. Assets can still be changed.
            </p>
          )}
          <fieldset className='grid gap-2'>
            <legend className='mb-1 font-semibold'>Documents</legend>
            {data.documents.map((d) => {
              const locked = d.required && !d.waived;
              const canUntick = editable && !d.required && removable(d);
              return (
                <div key={d.id} className='flex flex-wrap items-center gap-2'>
                  <label className='flex flex-1 items-center gap-2'>
                    <input
                      type='checkbox'
                      checked={!d.waived && !remove.includes(d.id)}
                      disabled={!canUntick}
                      onChange={(e) => toggle(remove, setRemove, d.id, !e.target.checked)}
                    />
                    <span>{d.label}</span>
                    {locked && <StatusPill tone='teal'>Mandatory</StatusPill>}
                    {d.waived && <StatusPill tone='grey'>Waived</StatusPill>}
                    {d.status !== 'pending' && <StatusPill tone='blue'>{d.status}</StatusPill>}
                  </label>
                  {locked && data.canWaive && editable && !d.hasSubmission && !d.appointmentLetter && (
                    <button type='button' className={K_BTN_GHOST} onClick={() => setWaiving(waiving === d.id ? '' : d.id)}>
                      Waive
                    </button>
                  )}
                  {waiving === d.id && (
                    <form
                      className='flex w-full flex-wrap items-end gap-2'
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (await save({ waive: { itemId: d.id, reason } }, d.label + ' waived.')) {
                          setWaiving('');
                          setReason('');
                          setReload((n) => n + 1);
                        }
                      }}
                    >
                      <Field label='Reason for waiving'>
                        <input required className={K_FIELD} value={reason} onChange={(e) => setReason(e.target.value)} />
                      </Field>
                      <button className={K_BTN} disabled={busy}>Confirm waiver</button>
                    </form>
                  )}
                </div>
              );
            })}
            {editable && [...data.removed, ...data.catalog.map((c) => ({ ...c, id: 'add:' + c.code, status: 'new' }))]
              .map((d) => (
                <label key={d.id} className='flex items-center gap-2'>
                  <input
                    type='checkbox'
                    checked={d.id.startsWith('add:')
                      ? add.some((a) => 'add:' + a.code === d.id)
                      : restore.includes(d.id)}
                    onChange={(e) => {
                      if (!d.id.startsWith('add:')) return toggle(restore, setRestore, d.id, e.target.checked);
                      const code = d.id.slice(4);
                      setAdd((list) =>
                        e.target.checked
                          ? [...list, { code, label: d.label, required: !!d.required }]
                          : list.filter((a) => a.code !== code)
                      );
                    }}
                  />
                  <span className='text-text-secondary'>{d.label}</span>
                </label>
              ))}
            {add.filter((a) => a.code === 'custom').map((a) => (
              <div key={'custom:' + a.label} className='flex items-center gap-2'>
                <input type='checkbox' checked readOnly aria-label={a.label} />
                <span>{a.label}{a.required ? ' · required' : ''}</span>
                <button
                  type='button'
                  className={K_BTN_GHOST}
                  onClick={() => setAdd((list) => list.filter((x) => x !== a))}
                >
                  Remove
                </button>
              </div>
            ))}
            {editable && (
              <div className='flex flex-wrap items-end gap-2'>
                <Field label='Another document'>
                  <input
                    className={K_FIELD}
                    maxLength={120}
                    value={custom}
                    onChange={(e) => setCustom(e.target.value)}
                    placeholder='e.g. Police verification'
                  />
                </Field>
                <label className='flex h-9 items-center gap-2'>
                  <input type='checkbox' checked={customRequired} onChange={(e) => setCustomRequired(e.target.checked)} />
                  Required
                </label>
                <button
                  type='button'
                  className={K_BTN}
                  disabled={!custom.trim()}
                  onClick={() => {
                    setAdd((list) => [...list, { code: 'custom', label: custom.trim(), required: customRequired }]);
                    setCustom('');
                    setCustomRequired(false);
                  }}
                >
                  Add
                </button>
              </div>
            )}
          </fieldset>
          <fieldset className='grid gap-2' disabled={!data.canEdit || data.assetsRequested}>
            <legend className='mb-1 font-semibold'>Assets</legend>
            {data.assetsRequested && <p className='text-text-secondary'>Admin already has the request for these assets.</p>}
            {allAssets.map((a) => (
              <label key={a} className='flex items-center gap-2'>
                <input
                  type='checkbox'
                  checked={assets.includes(a)}
                  onChange={(e) => toggle(assets, setAssets, a, e.target.checked)}
                />
                {a}
              </label>
            ))}
            <div className='flex flex-wrap items-end gap-2'>
              <Field label='Another asset'>
                <input
                  className={K_FIELD}
                  maxLength={120}
                  value={extraAsset}
                  onChange={(e) => setExtraAsset(e.target.value)}
                  placeholder='e.g. Tablet'
                />
              </Field>
              <button
                type='button'
                className={K_BTN}
                disabled={!extraAsset.trim()}
                onClick={() => {
                  const v = extraAsset.trim();
                  if (!assets.includes(v)) setAssets([...assets, v]);
                  setExtraAsset('');
                }}
              >
                Add
              </button>
            </div>
          </fieldset>
        </div>
      )}
    </Dialog>
  );
}

function DocumentsPanel(
  { base, row, onClose, onChanged }: { base: string; row: Row; onClose: () => void; onChanged: () => void },
) {
  const [data, setData] = useState<CaseDetail | null>(null), [error, setError] = useState(''), [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false), [viewing, setViewing] = useState<CaseDoc | null>(null), [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    call(base + '&id=' + encodeURIComponent(row.id), { signal: controller.signal }).then(setData).catch((e) => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => controller.abort();
  }, [base, row.id, reload]);
  async function run(body: Record<string, unknown>, text: string) {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await post(base, body);
      setMsg(text);
      setReload((n) => n + 1);
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const canReview = !!data && (data.permissions.ops || data.permissions.head);
  return (
    <Dialog
      open
      size='lg'
      labelId='onboarding-documents-title'
      title={'Documents · ' + (row.name || 'candidate')}
      onClose={onClose}
    >
      {error && <p role='alert' className='mb-3 rounded-lg border border-red-300 p-3 text-sm'>{error}</p>}
      {msg && <p role='status' className='mb-3 text-sm'>{msg}</p>}
      {!data && !error && <p>Loading…</p>}
      {data && (
        <div className={K_TABLE_WRAP}>
          <table className={K_TABLE}>
            <thead>
              <tr>
                <th className={K_TH}>Document</th>
                <th className={K_TH}>Required</th>
                <th className={K_TH}>Submitted</th>
                <th className={K_TH}>Verified</th>
                <th className={K_TH}>
                  <span className='sr-only'>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.documents.map((d) => (
                <tr key={d.id} className={K_TR}>
                  <td className={K_TD}>
                    {d.label}
                    {d.status === 'rejected' && d.note && (
                      <small className='block text-text-secondary'>Correction: {d.note}</small>
                    )}
                  </td>
                  <td className={K_TD}>{d.required ? 'Yes' : 'No'}</td>
                  <td className={K_TD}>{d.hasSubmission || ['received', 'verified'].includes(d.status) ? 'Yes' : 'No'}</td>
                  <td className={K_TD}>
                    {d.status === 'verified' ? 'Yes' : d.status === 'rejected' ? 'Correction requested' : 'No'}
                  </td>
                  <td className={K_TD}>
                    <div className='flex flex-wrap justify-end gap-1'>
                      {d.hasSubmission && canReview && (
                        <button type='button' className={K_BTN_GHOST} onClick={() => setViewing(d)}>View</button>
                      )}
                      {d.status !== 'verified' && !d.hasSubmission && (
                        <button
                          type='button'
                          className={K_BTN_GHOST}
                          disabled={busy}
                          onClick={() =>
                            run(
                              { kind: 'remind', id: data.caseId, item: d.id },
                              'Reminder sent to ' + (row.name || 'the candidate') + ' for ' + d.label + '.',
                            )}
                        >
                          Send reminder
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {viewing && data && (
        <DocumentViewer
          url={base + '&id=' + encodeURIComponent(data.caseId) + '&document=' + viewing.id}
          doc={viewing}
          busy={busy}
          onClose={() => setViewing(null)}
          onReview={async (status, note) => {
            const ok = await run(
              { action: 'review', id: data.caseId, revision: data.docRevision, itemId: viewing.id, status, note },
              viewing.label + (status === 'verified' ? ' verified.' : ' sent back for correction.'),
            );
            if (ok) setViewing(null);
          }}
        />
      )}
    </Dialog>
  );
}

function DocumentViewer(
  { url, doc, busy, onClose, onReview }: {
    url: string;
    doc: CaseDoc;
    busy: boolean;
    onClose: () => void;
    onReview: (status: 'verified' | 'rejected', note: string) => void;
  },
) {
  const [file, setFile] = useState<{ src: string; type: string } | null>(null), [error, setError] = useState('');
  const [zoom, setZoom] = useState(1), [note, setNote] = useState(''), [rejecting, setRejecting] = useState(false);
  useEffect(() => {
    let src = '';
    const controller = new AbortController();
    fetch(url, { cache: 'no-store', signal: controller.signal }).then(async (res) => {
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Unable to open the document.');
      const blob = await res.blob();
      src = URL.createObjectURL(blob);
      setFile({ src, type: blob.type });
    }).catch((e) => {
      if (!controller.signal.aborted) setError(e.message);
    });
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [url]);
  return (
    <Dialog
      open
      size='xl'
      labelId='onboarding-viewer-title'
      title={doc.label}
      onClose={onClose}
      footer={
        <div className='flex w-full flex-wrap items-end justify-end gap-2'>
          {rejecting && (
            <Field label='Correction reason for the candidate'>
              <input className={K_FIELD} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </Field>
          )}
          <button
            type='button'
            className={K_BTN}
            disabled={busy || (rejecting && !note.trim())}
            onClick={() => (rejecting ? onReview('rejected', note.trim()) : setRejecting(true))}
          >
            {rejecting ? 'Send back for correction' : 'Reject'}
          </button>
          <button type='button' className={K_BTN_PRIMARY} disabled={busy} onClick={() => onReview('verified', '')}>
            Verify
          </button>
        </div>
      }
    >
      <div className='mb-2 flex items-center gap-2'>
        <button
          type='button'
          className={K_BTN_GHOST}
          aria-label='Zoom out'
          onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
        >
          −
        </button>
        <span className='tabular-nums text-sm'>{Math.round(zoom * 100)}%</span>
        <button type='button' className={K_BTN_GHOST} aria-label='Zoom in' onClick={() => setZoom((z) => Math.min(3, z + 0.25))}>
          +
        </button>
        {file && <a className='ml-auto text-sm underline' href={file.src} download={doc.label}>Download</a>}
      </div>
      {error && <p role='alert' className='text-sm'>{error}</p>}
      <div className='h-[60vh] overflow-auto rounded-lg border border-border bg-surface-elevated'>
        {file && (
          <div style={{ transform: 'scale(' + zoom + ')', transformOrigin: 'top left' }}>
            {file.type.startsWith('image/')
              ? <img src={file.src} alt={doc.label} className='max-w-full' />
              : <iframe src={file.src} title={doc.label} className='h-[60vh] w-full' />}
          </div>
        )}
      </div>
    </Dialog>
  );
}
