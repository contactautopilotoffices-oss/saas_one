'use client';
// Documents to collect for one person: every default ticked, HR unticks what does not apply, adds what is missing,
// and sends the list. Saves through the existing case set-up call (kind 'setup'), with the same rules as the board.
import { useEffect, useState } from 'react';
import { ArrowLeft, Check, Plus, X } from 'lucide-react';
import { Chip, s, words } from './ui';

type Doc = { id: string; code?: string; label: string; required?: boolean; waived?: boolean; status: string; hasSubmission?: boolean; appointmentLetter?: boolean };
type Setup = {
  caseId: string; name: string; phase: string; docRevision: number; finalized: boolean; canEdit: boolean; canWaive: boolean;
  documents: Doc[]; removed: Doc[]; catalog: { code: string; label: string; required?: boolean }[];
  assets: string[]; assetChoices: string[]; assetsRequested: boolean;
};
const STATUS: Record<string, string> = { verified: 'Verified', received: 'To review', rejected: 'Correction asked' };
const removable = (d: Doc) => !d.appointmentLetter && !d.hasSubmission && ['pending', 'rejected'].includes(d.status);

export function DocChecklist({ base, caseId, back, saved }: { base: string; caseId: string; back: () => void; saved: (msg: string) => void }) {
  const [data, setData] = useState<Setup | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [reload, setReload] = useState(0);
  const [remove, setRemove] = useState<string[]>([]), [restore, setRestore] = useState<string[]>([]);
  const [add, setAdd] = useState<{ code: string; label: string; required: boolean }[]>([]);
  const [assets, setAssets] = useState<string[]>([]), [custom, setCustom] = useState(''), [customRequired, setCustomRequired] = useState(true);
  const [waiving, setWaiving] = useState(''), [reason, setReason] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    fetch(base + '&id=' + encodeURIComponent(caseId) + '&setup=1', { cache: 'no-store', signal: controller.signal })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'Unable to load the checklist.');
        setData(d);
        setAssets(d.assets);
        setRemove([]);
        setRestore([]);
        setAdd([]);
      })
      .catch((e) => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [base, caseId, reload]);
  const editable = !!data?.canEdit && data.phase === 'documents';
  const first = (data?.name || 'the candidate').split(' ')[0];
  function changes(finalize: boolean) {
    const input: Record<string, unknown> = {};
    if (remove.length) input.remove = remove;
    if (restore.length) input.restore = restore;
    if (add.length) input.add = add.map((a) => (a.code === 'custom' ? a : { code: a.code, required: a.required }));
    if (data && JSON.stringify(assets) !== JSON.stringify(data.assets)) input.assets = assets;
    if (finalize) input.finalize = true;
    return input;
  }
  async function save(input: Record<string, unknown>, text: string) {
    if (!data || busy) return false;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(base, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'setup', id: data.caseId, revision: data.docRevision, input }) });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error || 'Unable to save the checklist.');
      saved(text + (result.result?.notified ? ` ${first} was emailed the updated list.` : ''));
      setReload((n) => n + 1);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const toggle = (list: string[], set: (v: string[]) => void, id: string, on: boolean) => set(on ? [...list, id] : list.filter((x) => x !== id));
  const kept = data ? data.documents.filter((d) => !d.waived && !remove.includes(d.id)) : [];
  const restored = data ? data.removed.filter((d) => restore.includes(d.id)) : [];
  const required = kept.filter((d) => d.required).length + restored.filter((d) => d.required).length + add.filter((a) => a.required).length;
  const optional = kept.length + restored.length + add.length - required;
  const dirty = Object.keys(changes(false)).length > 0;
  return (
    <>
      <button type='button' onClick={back} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13, color: 'var(--sub)', alignSelf: 'flex-start', minHeight: 32, border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}>
        <ArrowLeft size={16} aria-hidden />Back to the case
      </button>
      {error && <p role='alert' style={{ margin: 0, padding: '12px 16px', borderRadius: 14, background: 'var(--ross)', color: 'var(--ros)', fontWeight: 600 }}>{error}</p>}
      {!data && !error && <p style={{ color: 'var(--sub)' }}>Loading the checklist…</p>}
      {data && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
          <section className={s.card} style={{ flex: '3 1 600px', minWidth: 0, overflow: 'hidden' }} aria-label='Documents'>
            <div style={{ padding: '20px 22px 14px' }}>
              <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>Documents {first} uploads</h2>
              <p style={{ margin: '6px 0 0', color: 'var(--sub)' }}>{editable ? 'Untick what does not apply to this person.' : 'The list can change only while documents are being collected.'}</p>
            </div>
            {data.documents.map((d) => {
              const on = !d.waived && !remove.includes(d.id), locked = !!d.required && !d.waived;
              return (
                <div key={d.id} className={s.d} style={{ opacity: on ? 1 : 0.7 }}>
                  <button type='button' role='checkbox' aria-checked={on} aria-label={d.label} className={`${s.cb} ${on ? '' : s.cbOff}`} disabled={!editable || locked || !removable(d)} onClick={() => toggle(remove, setRemove, d.id, on)}>
                    <Check size={14} strokeWidth={3} aria-hidden />
                  </button>
                  <span style={{ flex: '1 1 220px', fontWeight: 700, textDecoration: on ? undefined : 'line-through' }}>{d.label}</span>
                  <span style={{ fontSize: 12, color: 'var(--mute)', flex: '1 1 200px' }}>
                    {d.waived ? 'Waived by the HR Head' : d.hasSubmission ? 'Uploaded' : locked ? 'Needed before joining' : 'Not uploaded yet'}
                  </span>
                  <span style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', minWidth: 190 }}>
                    {d.status !== 'pending' && <Chip tone={d.status === 'verified' ? 'ind' : d.status === 'rejected' ? 'ros' : 'sky'}>{STATUS[d.status] || words(d.status)}</Chip>}
                    {locked ? <Chip tone='sla'>Required</Chip> : <Chip>{d.waived ? 'Waived' : 'Optional'}</Chip>}
                  </span>
                  {locked && data.canWaive && editable && !d.hasSubmission && !d.appointmentLetter && (
                    <button type='button' className={`${s.btn2} ${s.small}`} onClick={() => setWaiving(waiving === d.id ? '' : d.id)}>Waive</button>
                  )}
                  {waiving === d.id && (
                    <form
                      style={{ flexBasis: '100%', display: 'flex', flexWrap: 'wrap', gap: 10 }}
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (await save({ waive: { itemId: d.id, reason } }, d.label + ' waived.')) { setWaiving(''); setReason(''); }
                      }}
                    >
                      <input aria-label='Reason for waiving' required className={s.fld} style={{ flex: '1 1 260px', width: 'auto' }} value={reason} onChange={(e) => setReason(e.target.value)} placeholder='Reason for waiving' />
                      <button className={s.btn} disabled={busy}>Confirm waiver</button>
                    </form>
                  )}
                </div>
              );
            })}
            {editable && [...data.removed.map((d) => ({ ...d, kind: 'restore' as const })), ...data.catalog.map((c) => ({ ...c, id: 'add:' + c.code, status: 'new', kind: 'add' as const }))].map((d) => {
              const on = d.kind === 'restore' ? restore.includes(d.id) : add.some((a) => 'add:' + a.code === d.id);
              return (
                <div key={d.id} className={s.d} style={{ opacity: on ? 1 : 0.7 }}>
                  <button
                    type='button'
                    role='checkbox'
                    aria-checked={on}
                    aria-label={d.label}
                    className={`${s.cb} ${on ? '' : s.cbOff}`}
                    onClick={() => {
                      if (d.kind === 'restore') return toggle(restore, setRestore, d.id, !on);
                      const code = d.id.slice(4);
                      setAdd((list) => (on ? list.filter((a) => a.code !== code) : [...list, { code, label: d.label, required: !!d.required }]));
                    }}
                  >
                    <Check size={14} strokeWidth={3} aria-hidden />
                  </button>
                  <span style={{ flex: '1 1 220px', fontWeight: 700 }}>{d.label}</span>
                  <span style={{ fontSize: 12, color: 'var(--mute)', flex: '1 1 200px' }}>{d.kind === 'restore' ? 'Removed for ' + first : 'Not on the list'}</span>
                  <span style={{ display: 'flex', justifyContent: 'flex-end', minWidth: 190 }}><Chip>{d.required ? 'Required' : 'Optional'}</Chip></span>
                </div>
              );
            })}
            {add.filter((a) => a.code === 'custom').map((a) => (
              <div key={'custom:' + a.label} className={s.d}>
                <span className={s.cb} aria-hidden><Check size={14} strokeWidth={3} /></span>
                <span style={{ flex: '1 1 220px', fontWeight: 700 }}>{a.label}</span>
                <span style={{ fontSize: 12, color: 'var(--vio)', fontWeight: 700, flex: '1 1 200px' }}>Added for {first}</span>
                <span style={{ display: 'flex', justifyContent: 'flex-end', minWidth: 190 }}><Chip tone={a.required ? 'sla' : 'grey'}>{a.required ? 'Required' : 'Optional'}</Chip></span>
                <button type='button' className={`${s.btn2} ${s.small}`} aria-label={'Remove ' + a.label} onClick={() => setAdd((list) => list.filter((x) => x !== a))}><X size={15} aria-hidden /></button>
              </div>
            ))}
            {editable && (
              <form
                className={s.d}
                style={{ background: 'var(--sunk)' }}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!custom.trim()) return;
                  setAdd((list) => [...list, { code: 'custom', label: custom.trim(), required: customRequired }]);
                  setCustom('');
                }}
              >
                <span className={`${s.cb} ${s.cbOff}`} aria-hidden style={{ color: 'var(--mute)' }}><Plus size={14} /></span>
                <input aria-label='Another document' className={s.fld} style={{ flex: '1 1 260px', width: 'auto', height: 40 }} maxLength={120} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder='Add another document, e.g. Police verification' />
                <div role='group' aria-label='Required or optional' style={{ display: 'inline-flex', background: 'var(--card)', borderRadius: 10, padding: 3, gap: 2 }}>
                  {[true, false].map((v) => (
                    <button type='button' key={String(v)} aria-pressed={customRequired === v} onClick={() => setCustomRequired(v)} style={{ padding: '5px 10px', borderRadius: 8, fontSize: 12, fontWeight: 700, border: 0, cursor: 'pointer', background: customRequired === v ? 'var(--sunk)' : 'transparent', color: customRequired === v ? 'var(--ink)' : 'var(--mute)' }}>{v ? 'Required' : 'Optional'}</button>
                  ))}
                </div>
                <button className={s.btn2} disabled={!custom.trim()}>Add</button>
              </form>
            )}
          </section>

          <aside style={{ flex: '1 1 300px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 20 }}>
            <section className={s.card} style={{ padding: '20px 22px' }}>
              <div className={s.lbl}>This person</div>
              <div style={{ display: 'flex', gap: 28, marginTop: 12 }}>
                <div><div style={{ fontSize: 30, fontWeight: 800 }}>{required}</div><div style={{ fontSize: 12, color: 'var(--mute)' }}>required</div></div>
                <div><div style={{ fontSize: 30, fontWeight: 800 }}>{optional}</div><div style={{ fontSize: 12, color: 'var(--mute)' }}>optional</div></div>
              </div>
              <p style={{ margin: '14px 0 0', fontSize: 13, color: 'var(--sub)' }}>{data.finalized ? `${first} already has the list. Saving sends the changes.` : `${first} gets one link by email to upload these.`}</p>
              {data.canEdit && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16 }}>
                  <button type='button' className={s.btn} disabled={busy || (data.finalized && !dirty)} onClick={() => save(changes(!data.finalized), data.finalized ? 'Checklist saved.' : 'Checklist sent to ' + first + '.')}>
                    {data.finalized ? 'Save changes' : 'Save and send to ' + first}
                  </button>
                  {!data.finalized && <button type='button' className={s.btn2} disabled={busy || !dirty} onClick={() => save(changes(false), 'Checklist saved.')}>Save without sending</button>}
                </div>
              )}
            </section>
            {data.canEdit && (
              <section className={s.card} style={{ padding: '20px 22px' }}>
                <h2 className={s.h2}>Admin issues on day 1</h2>
                <div style={{ display: 'flex', flexDirection: 'column', marginTop: 10 }}>
                  {Array.from(new Set([...data.assetChoices, ...assets])).map((a) => {
                    const on = assets.includes(a);
                    return (
                      <div key={a} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid var(--line2)' }}>
                        <button type='button' role='checkbox' aria-checked={on} aria-label={a} className={`${s.cb} ${on ? '' : s.cbOff}`} onClick={() => setAssets((list) => (on ? list.filter((x) => x !== a) : [...list, a]))}><Check size={14} strokeWidth={3} aria-hidden /></button>
                        <span style={{ fontWeight: 600 }}>{a}</span>
                      </div>
                    );
                  })}
                  {!data.assetChoices.length && !assets.length && <p style={{ margin: 0, color: 'var(--sub)', fontSize: 13 }}>No assets set for this role.</p>}
                </div>
              </section>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
