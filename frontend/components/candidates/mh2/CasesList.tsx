'use client';
// Cases: everyone from accepted offer to confirmation, filtered by stage, with the journey and the next step.
import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { needsOf } from './Today';
import { Avatar, Chip, fg, GROUPS, groupOf, PHASE_WORDS, relative, s, short } from './ui';
import type { Summary } from './types';

const NEXT: Record<string, string> = {
  handoff: 'Complete the handoff',
  duplicate: 'Check the offer already admitted',
  linked: 'Confirm the matched person',
  documents: 'Collect and verify documents',
  verification: 'Background check with the partner',
  approval: 'HR Head and HOD decide on the check',
  ready: 'Confirm joining on the day',
  induction: 'Induction, check-ins and policies',
  probation: 'Manager, HOD and HR Head review',
  letter: 'Release the approved letter',
};

export function CasesList({ rows, total, open, capped }: { rows: Summary[]; total: number; open: (id: string) => void; capped: boolean }) {
  const [query, setQuery] = useState(''), [stage, setStage] = useState(''), [risk, setRisk] = useState(false), [closed, setClosed] = useState(false);
  const atRisk = useMemo(() => new Set(needsOf(rows).filter((n) => n.chipTone === 'ros').map((n) => n.id)), [rows]);
  const q = query.trim().toLowerCase();
  const shown = rows.filter((r) => {
    const g = groupOf(r.phase);
    if (stage ? g?.id !== stage : !closed && !g) return false;
    if (risk && !atRisk.has(r.id)) return false;
    return !q || [r.name, r.role, r.department, r.location].join(' ').toLowerCase().includes(q);
  });
  const done = rows.filter((r) => !groupOf(r.phase)).length;
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, height: 40, padding: '0 12px', borderRadius: 12, background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--mute)', flex: '1 1 260px', maxWidth: 360 }}>
          <Search size={17} aria-hidden />
          <input aria-label='Search cases' value={query} onChange={(e) => setQuery(e.target.value)} placeholder='Name, role, department or location' style={{ border: 0, background: 'transparent', font: '500 13px Manrope,sans-serif', outline: 'none', flex: 1, minWidth: 0, color: 'var(--ink)' }} />
        </label>
        <div role='group' aria-label='Stage' style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button type='button' aria-pressed={!stage} className={s.chip} onClick={() => setStage('')} style={{ height: 34, background: !stage ? 'var(--pri)' : 'var(--card)', color: !stage ? 'var(--onpri)' : 'var(--sub)', boxShadow: stage ? 'inset 0 0 0 1px var(--line)' : undefined }}>All {rows.length - done}</button>
          {GROUPS.map((g) => {
            const on = stage === g.id, n = rows.filter((r) => g.phases.includes(r.phase)).length;
            return (
              <button type='button' key={g.id} aria-pressed={on} className={s.chip} onClick={() => setStage(on ? '' : g.id)} style={{ height: 34, background: on ? 'var(--pri)' : 'var(--card)', color: on ? 'var(--onpri)' : fg(g.tone), boxShadow: on ? undefined : 'inset 0 0 0 1px var(--line)' }}>
                <span style={{ width: 8, height: 8, borderRadius: '50%', background: g.bar }} />{g.short} {n}
              </button>
            );
          })}
        </div>
        <div style={{ flex: 1 }} />
        {done > 0 && <button type='button' aria-pressed={closed} className={s.btn2} style={{ minHeight: 34 }} onClick={() => setClosed((v) => !v)}>{closed ? 'Hide finished' : 'Show finished ' + done}</button>}
        <button type='button' aria-pressed={risk} className={s.btn2} style={{ minHeight: 34, color: 'var(--ros)', background: risk ? 'var(--rosb)' : undefined }} onClick={() => setRisk((v) => !v)}>At risk only{risk ? ' · on' : ''}</button>
      </div>
      <div className={s.card} style={{ borderRadius: 20, overflowX: 'auto' }}>
        <table className={s.t} style={{ minWidth: 860 }}>
          <thead>
            <tr>
              <th scope='col' style={{ width: '28%' }}>Person</th>
              <th scope='col' style={{ width: '14%' }}>Department</th>
              <th scope='col' style={{ width: '11%' }}>Joining</th>
              <th scope='col' style={{ width: '19%' }}>Journey</th>
              <th scope='col'>Next step</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const g = groupOf(r.phase), at = GROUPS.findIndex((x) => x.id === g?.id);
              const late = atRisk.has(r.id) || (r.phase === 'probation' && r.defaultOutcome);
              return (
                <tr key={r.id}>
                  <th scope='row' style={{ textAlign: 'left' }}>
                    <button type='button' onClick={() => open(r.id)} style={{ display: 'flex', alignItems: 'center', gap: 12, color: 'var(--ink)', border: 0, background: 'transparent', padding: 0, textAlign: 'left', font: 'inherit', cursor: 'pointer' }}>
                      <Avatar name={r.name} />
                      <span><span style={{ display: 'block', fontWeight: 800, fontSize: 14 }}>{r.name || 'Incomplete handoff'}</span><span style={{ display: 'block', color: 'var(--mute)' }}>{[r.role, r.location].filter(Boolean).join(' · ')}</span></span>
                    </button>
                  </th>
                  <td>{r.department || <span style={{ color: 'var(--mute)' }}>Not set</span>}</td>
                  <td>{r.joiningDate ? <><div style={{ fontWeight: 700 }}>{short(r.joiningDate)}</div><div style={{ color: 'var(--mute)', fontSize: 12 }}>{relative(r.joiningDate)}</div></> : <span style={{ color: 'var(--mute)' }}>Not set</span>}</td>
                  <td>
                    <div className={s.sp} aria-hidden>{GROUPS.map((x, k) => <span key={x.id} style={k <= at ? { background: x.bar, boxShadow: k === at ? `0 0 0 2px var(--${x.tone}b)` : undefined } : undefined} />)}</div>
                    <div style={{ fontSize: 12, fontWeight: 700, color: g ? fg(g.tone) : 'var(--sub)', marginTop: 6 }}>{g ? g.label : PHASE_WORDS[r.phase] || r.phase}</div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ width: 8, height: 8, borderRadius: '50%', background: late ? '#E11D48' : g ? '#F59E0B' : '#94A3B8', flex: 'none' }} />
                      <b>{r.phase === 'probation' && r.defaultOutcome ? 'Decision overdue, default applies' : NEXT[r.phase] || PHASE_WORDS[r.phase] || r.phase}</b>
                    </div>
                    {r.phase === 'probation' && r.probationEnd && <div style={{ color: 'var(--mute)', fontSize: 12, marginTop: 2, paddingLeft: 16 }}>Probation ends {short(r.probationEnd)}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!shown.length && <p style={{ margin: 0, padding: 24, color: 'var(--sub)' }}>No cases match.</p>}
      </div>
      {capped && <p style={{ margin: 0, fontSize: 13, color: 'var(--mute)' }}>Showing the latest {rows.length} of {total} cases.</p>}
      {risk && <Chip tone='ros'>Showing cases that are late or join within days</Chip>}
    </>
  );
}
