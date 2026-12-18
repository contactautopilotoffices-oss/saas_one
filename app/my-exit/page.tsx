'use client';
// A former employee's own exit documents, in the Exit Management look (owner 2026-12-16): letters, payslips, the
// settlement payment and the clearance lines, for as long as their limited access lasts.
import { useEffect, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import { exitRequest } from '@/frontend/components/hr/ExitWorkspace';
import { type ExitDoc, stageName } from '@/frontend/components/hr/ExitCase';
import { Avatar, Chip, s, short } from '@/frontend/components/candidates/mh2/ui';
type Entry = {
  caseId: string;
  org: string;
  code: string;
  name: string;
  lastDay: string;
  stage: string;
  paid: string | null;
  until: string;
  letters: ExitDoc[];
  payslips: { id: string; period: string }[];
  clearances: { label: string; status: string }[];
};
const docRow = { display: 'flex', alignItems: 'center', gap: 12, padding: '12px 22px', borderTop: '1px solid var(--line2)', flexWrap: 'wrap' } as const;
export default function ExitDocuments() {
  const [entries, setEntries] = useState<Entry[] | null>(null),
    [error, setError] = useState(''),
    [nonce, refresh] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    exitRequest<Entry[]>('/api/hr/exits?limited=1', { signal: c.signal }).then(setEntries).catch((e) => {
      if (!c.signal.aborted) setError(e.message);
    });
    return () => c.abort();
  }, [nonce]);
  return (
    <main className={s.th} style={{ maxWidth: 760, margin: '0 auto', padding: '32px 20px', background: 'var(--bg)', minHeight: '100vh', boxSizing: 'border-box' }}>
      <h1 style={{ margin: 0, fontSize: 26, fontWeight: 800 }}>My exit documents</h1>
      {error && <p role='alert' style={{ margin: 0, padding: '12px 16px', borderRadius: 14, background: 'var(--ross)', color: 'var(--ros)', fontWeight: 600 }}>{error}</p>}
      {entries === null && !error && <p style={{ margin: 0, color: 'var(--sub)' }}>Loading documents…</p>}
      {entries?.length === 0 && <p style={{ margin: 0, color: 'var(--sub)' }}>You have no exit documents available under this login.</p>}
      {entries?.map((c) => {
        const doc = (id: string, kind: string) =>
          '/api/hr/exits?org=' + c.org + '&case=' + c.caseId + '&document=' + id + '&kind=' + kind;
        return (
          <section className={s.card} key={c.caseId} aria-label={c.name}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '20px 22px', flexWrap: 'wrap' }}>
              <Avatar name={c.name} size={48} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>{c.name}</h2>
                <div style={{ fontSize: 13, color: 'var(--sub)' }}>{c.code} · {stageName(c.stage)}</div>
              </div>
              <Chip tone={c.paid ? 'ind' : 'amb'}>{c.paid ? 'Paid on ' + c.paid : 'Payment pending'}</Chip>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, padding: '0 22px 18px' }}>
              <div style={{ flex: '1 1 160px', background: 'var(--sunk)', borderRadius: 14, padding: '10px 14px' }}>
                <div style={{ fontSize: 12, color: 'var(--mute)' }}>Last working day</div><b>{short(c.lastDay) || c.lastDay}</b>
              </div>
              <div style={{ flex: '1 1 160px', background: 'var(--sunk)', borderRadius: 14, padding: '10px 14px' }}>
                <div style={{ fontSize: 12, color: 'var(--mute)' }}>Access until</div><b>{short(c.until) || c.until}</b>
              </div>
            </div>
            {c.letters.map((l) => (
              <div key={l.id} style={docRow}>
                <span aria-hidden style={{ width: 32, height: 32, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--plmb)', color: 'var(--plm)', flex: 'none' }}><FileText size={15} /></span>
                <a href={doc(l.id, 'letter')} style={{ flex: 1, fontWeight: 700 }}>Download {l.kind} letter</a>
                {l.acknowledged
                  ? <Chip tone='ind'>Acknowledged</Chip>
                  : (
                    <button
                      type='button'
                      className={`${s.btn2} ${s.small}`}
                      onClick={() =>
                        exitRequest(doc(l.id, 'letter') + '&ack=1', { method: 'POST' }).then(() => refresh((n) => n + 1)).catch((e) => setError(e.message))}
                    >
                      Acknowledge
                    </button>
                  )}
              </div>
            ))}
            {c.payslips.map((p) => (
              <div key={p.id} style={docRow}>
                <span aria-hidden style={{ width: 32, height: 32, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--skyb)', color: 'var(--sky)', flex: 'none' }}><Download size={15} /></span>
                <a href={doc(p.id, 'payslip')} style={{ flex: 1, fontWeight: 700 }}>Download payslip · {p.period}</a>
              </div>
            ))}
            {!!c.clearances.length && (
              <div style={{ padding: '14px 22px 18px', borderTop: '1px solid var(--line2)' }}>
                <div className={s.lbl} style={{ marginBottom: 8 }}>Clearance</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {c.clearances.map((l) => <Chip key={l.label} tone={l.status === 'cleared' ? 'ind' : 'amb'}>{l.label} · {l.status}</Chip>)}
                </div>
              </div>
            )}
          </section>
        );
      })}
    </main>
  );
}
