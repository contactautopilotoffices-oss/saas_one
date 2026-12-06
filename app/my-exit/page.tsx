'use client';
import { useEffect, useState } from 'react';
import { exitRequest } from '@/frontend/components/hr/ExitWorkspace';
import { card, type ExitDoc, stageName } from '@/frontend/components/hr/ExitCase';
import { K_BTN } from '@/frontend/components/candidates/page-kit';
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
    <main className='mx-auto max-w-2xl space-y-4 p-6'>
      <h1 className='text-2xl font-semibold'>My exit documents</h1>
      {error && <p role='alert'>{error}</p>}
      {entries === null && !error && <p>Loading documents…</p>}
      {entries?.length === 0 && <p>You have no exit documents available under this login.</p>}
      {entries?.map((c) => {
        const doc = (id: string, kind: string) =>
          '/api/hr/exits?org=' + c.org + '&case=' + c.caseId + '&document=' + id + '&kind=' + kind;
        return (
          <section className={card} key={c.caseId}>
            <h2>{c.name} · {c.code}</h2>
            <p>{stageName(c.stage)} · Last working day {c.lastDay} · Access until {c.until}</p>
            <p>{c.paid ? 'Paid on ' + c.paid : 'Payment pending'}</p>
            {c.clearances.map((l) => <p key={l.label}>{l.label} · {l.status}</p>)}
            {c.letters.map((l) => (
              <div key={l.id}>
                <a className='underline' href={doc(l.id, 'letter')}>Download {l.kind} letter</a>{' '}
                {!l.acknowledged && (
                  <button
                    className={K_BTN}
                    onClick={() =>
                      exitRequest(doc(l.id, 'letter') + '&ack=1', { method: 'POST' }).then(() =>
                        refresh((n) => n + 1)
                      ).catch((e) => setError(e.message))}
                  >
                    Acknowledge
                  </button>
                )}
              </div>
            ))}
            {c.payslips.map((p) => (
              <a key={p.id} className='block underline' href={doc(p.id, 'payslip')}>
                Download payslip · {p.period}
              </a>
            ))}
          </section>
        );
      })}
    </main>
  );
}
