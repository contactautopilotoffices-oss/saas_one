'use client';
import { useEffect, useState } from 'react';
import { Send, Users } from 'lucide-react';
import { api, qs } from '@/frontend/components/candidates/api';
import { K_BTN, K_BTN_PRIMARY, K_CARD } from '@/frontend/components/candidates/page-kit';

type Overview = {
  job: { status: string; last_error: string | null } | null;
  total: number;
  rows: { id: string; name: string; score: number; status?: string; reason?: string }[];
};
export default function RequestMatches({ org, id }: { org: string; id: string }) {
  const [data, setData] = useState<Overview | null>(null),
    [page, setPage] = useState(0),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [version, setVersion] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const response = await api<Overview>(
        '/api/recruitment/requisitions/' + id + '/matches' + qs({ orgId: org, page }),
        { signal: ctrl.signal },
      );
      if (ctrl.signal.aborted) return;
      if (response.ok) {
        setData(response.data);
        setError('');
        const status = response.data.job?.status;
        const delivering = status === 'sent' && response.data.rows.some(row => row.status === 'queued' || row.status === 'sending');
        if (status === 'ranking' || status === 'queued' || delivering) timer = setTimeout(read, 12000);
      } else {
        setError(response.error);
        if (response.status === 0 || response.status >= 500) timer = setTimeout(read, 12000);
      }
    };
    void read();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [org, id, page, version]);
  const send = async () => {
    setBusy(true);
    const r = await api('/api/recruitment/requisitions/' + id + '/matches' + qs({ orgId: org }), { method: 'POST' });
    if (!r.ok) setError(r.error);
    else {
      setData((prev) => (prev?.job ? { ...prev, job: { ...prev.job, status: 'sent' } } : prev));
      setVersion((v) => v + 1);
    }
    setBusy(false);
  };
  return (
    <section className={K_CARD + ' space-y-3 p-4'} aria-label="Candidate matches">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-bold">
          <Users className="text-primary" size={18} />
          Candidate matches
        </h3>
        {data?.job?.status === 'ready' && data.total > 0 && (
          <button type="button" onClick={send} disabled={busy} className={K_BTN_PRIMARY}>
            <Send size={15} />
            {busy ? 'Queuing…' : 'Send to all matches'}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <p className="text-sm text-text-secondary">
        {!data
          ? 'Loading matches…'
          : !data.job
            ? 'This request has no background match run.'
            : data.job.status === 'closed'
              ? 'This position is closed.'
              : data.job.status === 'ready'
                ? data.total + ' candidates scored 80% or higher. Review and send via WhatsApp.'
                : data.job.status === 'sent'
                  ? 'WhatsApp outreach · ' + data.total + ' matches'
                  : data.job.last_error || 'Matching candidates in the background…'}
      </p>
      {data?.rows.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-3 border-t border-border py-2 text-sm">
          <b className="flex-1">{r.name}</b>
          <span className="rounded-full bg-emerald-500/15 px-2 py-1 font-bold text-emerald-700 dark:text-emerald-300">
            {r.score}%
          </span>
          <span>{r.status ?? 'Matched'}</span>
          {r.reason && <small className="w-full">{r.reason}</small>}
        </div>
      ))}
      {data && data.total > 40 && (
        <div className="flex justify-between">
          <button disabled={!page} className={K_BTN} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <button disabled={(page + 1) * 40 >= data.total} className={K_BTN} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      )}
    </section>
  );
}
