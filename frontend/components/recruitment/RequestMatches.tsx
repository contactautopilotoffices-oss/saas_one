'use client';
import { useEffect, useState } from 'react';
import { Send, Users } from 'lucide-react';
import { api, qs } from '@/frontend/components/candidates/api';
import { K_BTN, K_BTN_PRIMARY, K_CARD } from '@/frontend/components/candidates/page-kit';
import { useCandidateProfile } from '@/frontend/components/candidates/useCandidateProfile';
import type { MatchChannel, MatchOverview } from '@/backend/lib/candidates/types';

const channelLabels = {whatsapp:'WhatsApp', email:'Email', both:'WhatsApp and email'};
export default function RequestMatches({ org, id }: { org: string; id: string }) {
  const [data, setData] = useState<MatchOverview | null>(null),
    [channel, setChannel] = useState<MatchChannel>('whatsapp'),
    [page, setPage] = useState(0),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [version, setVersion] = useState(0);
  const profile = useCandidateProfile(org);
  useEffect(() => {
    const refetch = () => setVersion(v => v + 1);
    window.addEventListener('focus', refetch);
    return () => window.removeEventListener('focus', refetch);
  }, []);
  useEffect(() => {
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      const response = await api<MatchOverview>(
        '/api/recruitment/requisitions/' + id + '/matches' + qs({ orgId: org, page, channel }),
        { signal: ctrl.signal, timeoutMs: 15000 },
      );
      if (ctrl.signal.aborted) return;
      if (response.ok) {
        setData(response.data);
        setError('');
        const status = response.data.job?.status;
        if (page > 0 && !response.data.rows.length) setPage(0);
        const delivering = response.data.rows.some(row => Object.values(row.deliveries).some(d => d.status === 'queued' || d.status === 'sending'));
        if (status === 'ranking' || status === 'queued' || delivering) timer = setTimeout(read, 3000);
      } else {
        setData(null);
        setError(response.error);
        if (response.status === 0 || response.status >= 500) timer = setTimeout(read, 12000);
      }
    };
    void read();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [org, id, page, version, channel]);
  const ranking = data?.job?.status === 'queued' || data?.job?.status === 'ranking';
  const act = async (action: 'send' | 'resend' | 'rerun', candidateId?: string) => {
    if (busy || !data) return;
    setBusy(true);
    setMessage('');
    const r = await api('/api/recruitment/requisitions/' + id + '/matches' + qs({ orgId: org }), {
      method: 'POST', json: { action, candidateId, revision: data.job?.revision ?? null, ...(action === 'rerun' ? {} : {channel}) },
    });
    if (!r.ok) setMessage(r.error);
    else {
      setMessage(action === 'rerun' ? 'AI analysis queued.' : channelLabels[channel] + ' application links queued.');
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
        </div>
      </div>
      {error && <div className="flex flex-wrap items-center gap-3">
        <p role="alert">{error}</p>
        <button type="button" className={K_BTN} onClick={() => { setError(''); setVersion(v => v + 1); }}>
          Retry fetching matches
        </button>
      </div>}
      {message && <p role="status">{message}</p>}
      {!error && <p role="status" className="text-sm text-text-secondary">
        {!data ? 'Loading matches…' : ranking ? data.job?.last_error || (data.job?.status === 'queued' ? 'Finding résumés that match the position filters…' : `Reviewed ${data.progress.reviewed} of ${data.progress.total} résumés · ${data.total} above 80%.`)
          : !data.open ? 'An open position is required to run matching or send applications.'
          : !data.job ? 'Run the AI analysis to find matching candidates.'
          : data.total ? data.total + ' scored above 80%.'
          : 'No candidates scored above 80%.'}
      </p>}
      {!error && (!data || ranking) && <progress aria-label="Résumé analysis progress" className="block h-2 w-full accent-primary"
        value={data?.job?.status === 'ranking' && data.progress.total > 0 ? data.progress.reviewed : undefined} max={data?.progress.total || 1} />}
      {data?.open && <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">Send via
          <select className={K_BTN} value={channel} disabled={busy} onChange={event => {
            setChannel(event.target.value as MatchChannel); setData(null); setPage(0); setMessage('');
          }}>
            {Object.entries(channelLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        {(ranking || data.unsent > 0) && <button type="button" onClick={() => void act('send')} disabled={busy || !data.unsent} className={K_BTN_PRIMARY}>
          <Send size={15} />{ranking ? 'Send to available matches' : data.unsent === data.total ? 'Send to all matches' : 'Send to new matches'}
        </button>}
        {data.resendable > 0 && <button type="button" onClick={() => void act('resend')} disabled={busy} className={K_BTN}>Resend to previous recipients</button>}
      </div>}
      {data?.rows.map((r) => (
        <div key={r.id} className="flex flex-wrap items-center gap-3 border-t border-border py-2 text-sm">
          <button type="button" className="flex-1 text-left font-semibold text-primary underline underline-offset-2"
            aria-label={`Open profile for ${r.name}`} onClick={() => void profile.show(r.applicationId, false, data.positionId)}>{r.name}</button>
          <span className="rounded-full bg-emerald-500/15 px-2 py-1 font-bold text-emerald-700 dark:text-emerald-300">
            {r.score}%
          </span>
          {Object.entries(r.deliveries).map(([kind,d]) => d.status && <small key={kind}>{kind === 'email' ? 'Email' : 'WhatsApp'} · {d.status}{d.reason && ' · ' + d.reason}</small>)}
          {data.open && r.unsent && <button type="button" disabled={busy} className={K_BTN} aria-label={`Send application to ${r.name}`}
            onClick={() => void act('send', r.id)}>Send application</button>}
          {data.open && r.resendable && <button type="button" disabled={busy} className={K_BTN} aria-label={`Resend application to ${r.name}`}
            onClick={() => void act('resend', r.id)}>Resend application</button>}
        </div>
      ))}
      {data && data.total > 40 && (
        <div className="flex justify-between">
          <button disabled={!page || busy} className={K_BTN} onClick={() => { setData(null); setPage(page - 1); }}>
            Previous
          </button>
          <button disabled={busy || (page + 1) * 40 >= data.total} className={K_BTN} onClick={() => { setData(null); setPage(page + 1); }}>
            Next
          </button>
        </div>
      )}
      {profile.drawer}
    </section>
  );
}
