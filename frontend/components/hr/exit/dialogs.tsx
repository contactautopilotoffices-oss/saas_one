'use client';
// The two case dialogs the prototype draws in full: an approval decision with its chain, and the HR-only exit interview.
// Both send the same fields as the plain forms did ('decide': approve + reason; 'interview': code, themes, reason).
import { type FormEvent, useState } from 'react';
import { Lock, X } from 'lucide-react';
import type { Values } from '../ExitForms';
import { type ExitDetail, rupees } from '../ExitCase';
import { day, daysBetween, s, short } from '../../candidates/mh2/ui';
import { requestWord, roleWord } from './model';
import { Dialog } from './parts';

const CHAINS: Record<string, string[]> = { variation: ['hod', 'head', 'director'], withdraw: ['hod', 'head'], early: ['head'], reopen: ['director'] };

export function DecisionDialog({ row: r, busy, onClose, send }: { row: ExitDetail; busy: boolean; onClose: () => void; send: (v: Values) => Promise<boolean> }) {
  const [reason, setReason] = useState(''), [choice, setChoice] = useState<'yes' | 'no'>('yes');
  const req = r.request!;
  const chain = (CHAINS[req.action] || [req.next]).filter((k) => k !== 'director' || req.kind === 'waiver' || req.next === 'director');
  const at = chain.indexOf(req.next);
  const asked = day(req.date), proposed = day(r.proposed);
  const short_by = asked && proposed ? Math.max(daysBetween(asked, proposed), 0) : null;
  const facts: [string, string][] = ([
    ['Asked for', short(req.date)],
    ['Proposed last day', short(r.proposed)],
    ['Short by', short_by !== null && req.action === 'variation' ? `${short_by} days` : ''],
    ['Effect on pay', req.amountPaise != null ? rupees(req.amountPaise) : ''],
  ] as [string, string][]).filter(([, v]) => v);
  async function submit(e: FormEvent) {
    e.preventDefault();
    await send({ approve: choice, reason });
  }
  return (
    <Dialog title={`${requestWord(req)} · ${r.employee}`} sub={[r.code, r.department].filter(Boolean).join(' · ')} onClose={onClose} wide>
      {!!facts.length && (
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${facts.length}, minmax(0, 1fr))`, gap: 8 }}>
          {facts.map(([k, v]) => (
            <div key={k} style={{ background: 'var(--sunk)', borderRadius: 14, padding: '10px 12px' }}>
              <div style={{ fontSize: 12, color: 'var(--mute)' }}>{k}</div>
              <div style={{ fontWeight: 800, marginTop: 4 }}>{v}</div>
            </div>
          ))}
        </div>
      )}
      {(req.reason || req.managerNote) && (
        <p style={{ margin: 0, color: 'var(--sub)' }}>{[req.reason, req.managerNote && 'Manager: ' + req.managerNote].filter(Boolean).join(' · ')}</p>
      )}
      <ol aria-label='Approval chain' className={s.chain} style={{ listStyle: 'none', padding: 0, margin: 0, gridTemplateColumns: `repeat(${chain.length}, minmax(0, 1fr))` }}>
        {chain.map((k, i) => {
          const done = i < at, now = i === at;
          const tone = done ? 'ind' : now ? 'amb' : 'sla';
          return (
            <li key={k} className={s.st} style={{ background: `var(--${tone}s)` }}>
              <span style={{ color: `var(--${tone})`, fontWeight: 700 }}>{roleWord(k)}{now && r.roles.includes(k) ? ' · you' : ''}</span>
              <b>{done ? 'Approved' : now ? 'Deciding' : k === 'director' ? 'If over the limit' : 'Next'}</b>
            </li>
          );
        })}
      </ol>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div role='radiogroup' aria-label='Decision' style={{ display: 'flex', gap: 8 }}>
          {(['yes', 'no'] as const).map((v) => (
            <button
              type='button'
              key={v}
              role='radio'
              aria-checked={choice === v}
              onClick={() => setChoice(v)}
              className={s.btn2}
              style={choice === v ? { boxShadow: `inset 0 0 0 2px ${v === 'yes' ? '#4F46E5' : '#E11D48'}`, borderColor: 'transparent' } : undefined}
            >
              {v === 'yes' ? 'Approve' : 'Decline'}
            </button>
          ))}
        </div>
        <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 700 }}>
          Reason or supporting evidence
          <textarea className={s.fld} required maxLength={3000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type='button' className={s.btn2} onClick={onClose}>Cancel</button>
          <button type='submit' className={s.btn} disabled={busy}>{choice === 'yes' ? 'Record approval' : 'Record decline'}</button>
        </div>
      </form>
    </Dialog>
  );
}

export function InterviewDialog({ row: r, busy, onClose, send }: { row: ExitDetail; busy: boolean; onClose: () => void; send: (v: Values) => Promise<boolean> }) {
  const codes = r.reasonCodes || [];
  const [code, setCode] = useState(r.interview?.code || ''), [themes, setThemes] = useState<string[]>(r.interview?.themes || []);
  const [theme, setTheme] = useState(''), [notes, setNotes] = useState(''), [error, setError] = useState('');
  const addTheme = () => {
    const t = theme.trim();
    if (t && !themes.includes(t)) setThemes([...themes, t]);
    setTheme('');
  };
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!code) return setError('Choose the main reason.');
    const all = theme.trim() && !themes.includes(theme.trim()) ? [...themes, theme.trim()] : themes;
    if (!all.length) return setError('Add at least one theme.');
    await send({ code, themes: all, reason: notes });
  }
  const last = short(r.confirmed || r.proposed);
  return (
    <Dialog title={`Exit interview · ${r.employee}`} sub={last ? 'Last day ' + last : r.code} onClose={onClose} wide>
      <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
          <legend className={s.lbl} style={{ marginBottom: 10 }}>Main reason</legend>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {codes.map((c) => (
              <button
                type='button'
                key={c}
                aria-pressed={code === c}
                className={s.chip}
                onClick={() => { setCode(c); setError(''); }}
                style={{ height: 34, padding: '0 14px', fontSize: 13, background: code === c ? '#4F46E5' : 'var(--sunk)', color: code === c ? '#fff' : 'var(--sub)' }}
              >
                {c}
              </button>
            ))}
            {!codes.length && <span style={{ color: 'var(--sub)' }}>Add exit reasons in Settings first.</span>}
          </div>
        </fieldset>
        <div>
          <label htmlFor='exit-theme' className={s.lbl} style={{ display: 'block', marginBottom: 10 }}>Themes · feed the attrition report</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: themes.length ? 10 : 0 }}>
            {themes.map((t) => (
              <span key={t} className={s.chip} style={{ height: 32, background: 'var(--viob)', color: 'var(--vio)' }}>
                {t}
                <button type='button' aria-label={'Remove ' + t} onClick={() => setThemes(themes.filter((x) => x !== t))} style={{ border: 0, background: 'none', color: 'inherit', cursor: 'pointer', padding: 0, display: 'flex' }}><X size={13} aria-hidden /></button>
              </span>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              id='exit-theme'
              className={s.fld}
              value={theme}
              maxLength={80}
              placeholder='Pay below market'
              onChange={(e) => setTheme(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTheme(); } }}
            />
            <button type='button' className={s.btn2} onClick={addTheme}>Add</button>
          </div>
        </div>
        <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 700 }}>
          Notes
          <textarea className={s.fld} required maxLength={3000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        {error && <p role='alert' style={{ margin: 0, color: 'var(--ros)', fontWeight: 600 }}>{error}</p>}
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', borderTop: '1px solid var(--line2)', paddingTop: 14 }}>
          <span style={{ flex: 1, fontSize: 12, color: 'var(--mute)', display: 'inline-flex', alignItems: 'center', gap: 6 }}><Lock size={12} aria-hidden />Their manager and HOD never see this record.</span>
          <button type='submit' className={s.btn} disabled={busy || !codes.length}>Save interview</button>
        </div>
      </form>
    </Dialog>
  );
}
