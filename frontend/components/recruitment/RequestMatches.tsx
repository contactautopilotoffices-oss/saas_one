'use client';
import { useEffect, useState } from 'react';
import { Send, Users } from 'lucide-react';
import { api, qs } from '@/frontend/components/candidates/api';
import { K_BTN, K_BTN_PRIMARY, K_CARD } from '@/frontend/components/candidates/page-kit';

type Overview = {
  open: boolean;
  job: { status: string; revision: string; last_error: string | null } | null;
  unsent: number;
  resendable: number;
  total: number;
  rows: { id: string; name: string; score: number; status?: string; reason?: string }[];
};
export default function RequestMatches({ org, id }: { org: string; id: string }) {
  const [data, setData] = useState<Overview | null>(null),
    [page, setPage] = useState(0),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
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
        if (page > 0 && !response.data.rows.length) setPage(0);
        const delivering = response.data.rows.some(row => row.status === 'queued' || row.status === 'sending');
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
  const ready = data?.open && (data.job?.status === 'ready' || data.job?.status === 'sent');
  const ranking = data?.job?.status === 'queued' || data?.job?.status === 'ranking';
  const act = async (action: 'send' | 'resend' | 'rerun', candidateId?: string) => {
    if (busy || !data) return;
    setBusy(true);
    setMessage('');
    const r = await api('/api/recruitment/requisitions/' + id + '/matches' + qs({ orgId: org }), {
      method: 'POST', json: { action, candidateId, revision: data.job?.revision ?? null },
    });
    if (!r.ok) setMessage(r.error);
    else {
      setMessage(action === 'rerun' ? 'AI analysis queued.' : 'WhatsApp application links queued.');
      if (action === 'rerun') setPage(0);
    }
    setVersion(v => v + 1);
    setBusy(false);
  };
  return (
    <section className={K_CARD + ' space-y-3 p-4'} aria-label="Candidate matches">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-bold">
          <Users className="text-primary" size={18} />
          Candidate matches
        </h3>
        <div className="flex flex-wrap gap-2">
          {data?.open && <button type="button" className={K_BTN} disabled={busy || ranking} onClick={() => void act('rerun')}>
            {data.job ? 'Rerun AI analysis' : 'Run AI analysis'}
          </button>}
          {ready && data.unsent > 0 && <button type="button" onClick={() => void act('send')} disabled={busy} className={K_BTN_PRIMARY}>
            <Send size={15} />{data.unsent === data.total ? 'Send to all matches' : 'Send to new matches'}
          </button>}
          {ready && data.resendable > 0 && <button type="button" onClick={() => void act('resend')} disabled={busy} className={K_BTN}>Resend to previous recipients</button>}
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <p className="text-sm text-text-secondary">
        {!data ? 'Loading matches…' : ranking ? data.job?.last_error || 'AI analysis is running…'
          : !data.open ? 'An open position is required to run matching or send applications.'
          : !data.job ? 'Run the AI analysis to find matching candidates.'
          : data.total ? data.total + ' scored above 80%. Send application links via WhatsApp.'
          : 'No candidates scored above 80%.'}
      </p>
      {data?.rows.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-3 border-t border-border py-2 text-sm">
          <b className="flex-1">{r.name}</b>
          <span className="rounded-full bg-emerald-500/15 px-2 py-1 font-bold text-emerald-700 dark:text-emerald-300">
            {r.score}%
          </span>
          <span>{r.status ?? 'Matched'}</span>
          {ready && (!r.status || ['sent', 'failed', 'skipped'].includes(r.status)) && (
            <button type="button" disabled={busy} className={K_BTN} aria-label={`${r.status ? 'Resend' : 'Send'} application to ${r.name}`}
              onClick={() => void act(r.status ? 'resend' : 'send', r.id)}>{r.status ? 'Resend application' : 'Send application'}</button>
          )}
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
