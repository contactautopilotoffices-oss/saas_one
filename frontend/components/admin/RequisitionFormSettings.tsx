'use client';

import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Building2,
  Check,
  ClipboardPaste,
  FileText,
  GraduationCap,
  ListChecks,
  LockKeyhole,
  RotateCcw,
  Save,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  defaultForm,
  fixed,
  pastedOptions,
  sectionKeys,
  sections,
  settingsSchema,
  type Catalog,
  type FieldKey,
  type FormSettings,
} from '@/backend/lib/candidates/request-form';
import { BTN, BTN_PRI, GLASS, H2, TONE } from '../recruitment/workspace/hub-ui';

const input = 'min-w-0 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary';
const iconButton = 'rounded-md p-1.5 text-text-secondary hover:bg-surface-elevated disabled:opacity-25';
type Snapshot = { settings: FormSettings; version: number };
const modes = ['Field layout', 'Qualification', 'Industry'] as const;
const icons = [SlidersHorizontal, GraduationCap, Building2];
export default function RequisitionFormSettings({ orgId }: { orgId: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [draft, setDraft] = useState<FormSettings>(defaultForm);
  const [mode, setMode] = useState<(typeof modes)[number]>('Field layout');
  const [group, setGroup] = useState(0);
  const [pastes, setPastes] = useState({ qualification: '', industry: '' });
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/recruitment/form-settings?orgId=' + encodeURIComponent(orgId), {
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw Error(data.error || 'Could not load form settings.');
        if (!controller.signal.aborted) {
          setSnapshot(data);
          setDraft(data.settings);
          setError('');
          setPastes({ qualification: '', industry: '' });
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [orgId, reload]);
  const catalog: Catalog = mode === 'Industry' ? 'industry' : 'qualification';
  const paste = pastes[catalog],
    preview = pastedOptions(paste, draft[catalog]);
  const fields = draft.fields.filter((f) => sectionKeys[group].includes(f.key));
  const dirty = JSON.stringify(snapshot?.settings) !== JSON.stringify(draft);
  const pending = !!(pastes.qualification.trim() || pastes.industry.trim());
  function edit(key: FieldKey, change: Partial<FormSettings['fields'][number]>) {
    setDraft((prev) => ({
      ...prev,
      fields: prev.fields.map((f) => (f.key === key ? { ...f, ...change } : f)),
    }));
  }
  function move(key: FieldKey, other: FieldKey) {
    const list = [...draft.fields],
      a = list.findIndex((f) => f.key === key),
      b = list.findIndex((f) => f.key === other);
    [list[a], list[b]] = [list[b], list[a]];
    setDraft({ ...draft, fields: list });
  }
  function discard() {
    if (snapshot) setDraft(snapshot.settings);
    setPastes({ qualification: '', industry: '' });
    setError('');
  }
  async function save() {
    if (!snapshot) return;
    const proposed = { ...draft };
    for (const key of ['industry', 'qualification'] as const)
      proposed[key] = [...draft[key], ...pastedOptions(pastes[key], draft[key]).added];
    const parsed = settingsSchema.safeParse(proposed);
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/recruitment/form-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgId, version: snapshot.version, settings: parsed.data }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || 'Save failed.');
      setSnapshot(data);
      setDraft(data.settings);
      setPastes({ qualification: '', industry: '' });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save settings.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-4" aria-label="Requisition form settings">
      <header
        className={GLASS + ' overflow-hidden p-5 sm:p-7'}
        style={{
          backgroundImage:
            'linear-gradient(108deg,var(--surface) 15%, color-mix(in srgb,var(--primary) 10%,var(--surface)))',
        }}
      >
        <div className="flex items-start gap-4">
          <span className={'rounded-2xl p-3 ' + TONE.b}>
            <FileText size={25} />
          </span>
          <div>
            <h2 className="font-display text-2xl font-bold">Hiring request form</h2>
            <p className="mt-1 text-sm text-text-secondary">
              Choose what employees fill in when they raise a requisition.
            </p>
          </div>
        </div>
      </header>
      {error && (
        <div role="alert" className="rounded-xl border border-error/30 bg-error/5 p-3 text-sm">
          {error}{' '}
          <button
            className="underline"
            onClick={() => {
              if (!(dirty || pending) || window.confirm('Discard your edits and reload the saved settings?'))
                setReload((v) => v + 1);
            }}
          >
            Reload saved settings
          </button>
        </div>
      )}
      {!snapshot ? (
        <p role="status">Loading form settings…</p>
      ) : (
        <>
          <fieldset
            disabled={busy}
            className="grid min-w-0 items-start gap-4 lg:grid-cols-[210px_minmax(0,1fr)]"
          >
            <nav className={GLASS + ' flex flex-wrap gap-1 p-2 lg:flex-col'} aria-label="Form editor">
              {modes.map((m, i) => {
                const Icon = icons[i];
                return (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={mode === m}
                    onClick={() => setMode(m)}
                    className={
                      'flex items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm font-semibold ' +
                      (m === mode ? TONE.b : 'text-text-secondary hover:bg-surface-elevated')
                    }
                  >
                    <Icon size={17} />
                    {m}
                  </button>
                );
              })}
            </nav>
            <div className={GLASS + ' min-w-0 p-4 sm:p-6'}>
              {mode === 'Field layout' ? (
                <>
                  <h3 className={H2}>Field layout</h3>
                  <p className="mt-1 text-sm text-text-secondary">
                    Edit labels and choose the order and requirements for each section.
                  </p>
                  <div className="my-4 flex flex-wrap gap-1.5">
                    {sections.map((name, i) => (
                      <button
                        type="button"
                        key={name}
                        aria-pressed={i === group}
                        onClick={() => setGroup(i)}
                        className={
                          'rounded-full border border-border px-3 py-1.5 text-xs font-semibold ' +
                          (i === group ? TONE.v : 'bg-surface')
                        }
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <div className="divide-y divide-border">
                    {fields.map((f, i) => (
                      <div
                        key={f.key}
                        className="grid items-center gap-2 py-2 sm:grid-cols-[minmax(130px,1fr)_auto_auto_auto]"
                      >
                        <input
                          className={input}
                          maxLength={80}
                          aria-label={'Label for ' + f.key}
                          value={f.label}
                          onChange={(e) => edit(f.key, { label: e.target.value })}
                        />
                        <label className="inline-flex items-center gap-1.5 text-xs">
                          <input
                            type="checkbox"
                            checked={f.visible}
                            disabled={fixed.has(f.key)}
                            onChange={(e) => edit(f.key, { visible: e.target.checked })}
                          />
                          Visible
                        </label>
                        <label className="inline-flex items-center gap-1.5 text-xs">
                          <input
                            type="checkbox"
                            checked={f.required}
                            disabled={fixed.has(f.key) || !f.visible}
                            onChange={(e) => edit(f.key, { required: e.target.checked })}
                          />
                          Required
                        </label>
                        <div className="flex">
                          <button
                            type="button"
                            className={iconButton}
                            disabled={!i}
                            aria-label={'Move ' + f.label + ' up'}
                            onClick={() => move(f.key, fields[i - 1].key)}
                          >
                            <ArrowUp size={16} />
                          </button>
                          <button
                            type="button"
                            className={iconButton}
                            disabled={i === fields.length - 1}
                            aria-label={'Move ' + f.label + ' down'}
                            onClick={() => move(f.key, fields[i + 1].key)}
                          >
                            <ArrowDown size={16} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                  {fields.some((f) => fixed.has(f.key)) && (
                    <p className="mt-3 flex items-center gap-1.5 text-xs text-text-secondary">
                      <LockKeyhole size={13} />
                      Approval routing requires the locked fields.
                    </p>
                  )}
                </>
              ) : (
                <>
                  <h3 className={H2}>{mode} options</h3>
                  <p className="mt-1 text-sm text-text-secondary">
                    {mode === 'Industry'
                      ? 'The type of business a candidate should have worked in.'
                      : 'The education or professional credential required for the role.'}
                  </p>
                  <div className="my-5 flex flex-wrap gap-2">
                    {draft[catalog].map((value) => (
                      <span
                        key={value}
                        className={
                          'inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-sm ' +
                          (mode === 'Industry' ? TONE.b : TONE.v)
                        }
                      >
                        {value}
                        <button
                          type="button"
                          aria-label={'Remove ' + value}
                          className="rounded p-1"
                          onClick={() =>
                            setDraft({ ...draft, [catalog]: draft[catalog].filter((s) => s !== value) })
                          }
                        >
                          <X size={13} />
                        </button>
                      </span>
                    ))}
                  </div>
                  <label htmlFor="form-paste" className="flex items-center gap-2 text-sm font-semibold">
                    <ClipboardPaste size={16} />
                    Paste options
                  </label>
                  <p id="form-paste-help" className="my-1.5 text-xs text-text-secondary">
                    Paste a column from Excel, or enter one value per line.
                  </p>
                  <textarea
                    id="form-paste"
                    aria-describedby="form-paste-help"
                    className={input + ' min-h-28'}
                    value={paste}
                    placeholder={
                      mode === 'Industry' ? 'Architecture / Interior Design\nRetail' : 'B.Arch\nMBA/PGDM'
                    }
                    onChange={(e) => setPastes({ ...pastes, [catalog]: e.target.value })}
                  />
                  {paste.trim() && (
                    <div role="status" className="mt-2 space-y-1 break-words text-sm">
                      <p>
                        <strong>{preview.added.length} to add</strong> ·{' '}
                        {preview.added.join(', ') || 'No new values'}
                      </p>
                      {preview.duplicates.length > 0 && (
                        <p className="text-amber-700">Duplicates skipped · {preview.duplicates.join(', ')}</p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </fieldset>
          <footer className={GLASS + ' sticky bottom-2 z-10 flex flex-wrap items-center gap-2 px-4 py-2.5'}>
            <span role="status" className="mr-auto inline-flex items-center gap-2 text-sm">
              {dirty || pending ? (
                <ListChecks size={16} className="text-amber-600" />
              ) : (
                <Check size={16} className="text-success" />
              )}
              {busy ? 'Saving…' : dirty || pending ? 'Unsaved changes' : 'All changes saved'}
            </span>
            <button className={BTN} disabled={busy || (!dirty && !pending)} onClick={discard}>
              <RotateCcw size={15} />
              Discard
            </button>
            <button className={BTN_PRI} disabled={busy || (!dirty && !pending)} onClick={save}>
              <Save size={15} />
              Save
            </button>
          </footer>
        </>
      )}
    </section>
  );
}
