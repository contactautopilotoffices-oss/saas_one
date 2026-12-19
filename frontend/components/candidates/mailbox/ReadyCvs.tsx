'use client';

import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Eye, Mail, RefreshCw, UserPlus, X } from 'lucide-react';
import type { ReadyCv } from '@/backend/lib/candidates/mailbox';
import type { CandidateInput, CandidateRecord } from '@/backend/lib/candidates/types';
import RecordForm from '../RecordForm';
import { api, qs } from '../api';
import { Spinner } from '../ui';
import { formatDateShort } from '../format';
import { IconButton } from './parts';

/*
 * Owner 2026-12-17: every CV that arrived by email and is waiting to become a candidate, in one list, so HR can add
 * many at once instead of opening each email. One-at-a-time review stays available on every row and in each email.
 * Adding goes through the same publish step as before, so the duplicate check still stops a person being added twice.
 */

type Filter = 'all' | 'new' | 'check' | 'added';
type Outcome = { tone: 'check' | 'error'; note: string };
const ENDPOINT = '/api/candidates/email';
const str = (v: unknown) => typeof v === 'string' ? v : '';
const fileHref = (orgId: string, fileId: string, inline: boolean) => `/api/candidates/resumes/${encodeURIComponent(fileId)}${qs({ orgId, inline })}`;
const experience = (v: unknown) => typeof v === 'number' && v > 0 ? `${Math.floor(v / 12)} yr${v >= 24 ? 's' : ''}${v % 12 ? ` ${v % 12} m` : ''}` : '';

export default function ReadyCvs({ orgId, onOpenEmail, onCount }: { orgId: string; onOpenEmail: (messageId: string) => void; onCount: (n: number) => void }) {
  const [items, setItems] = useState<ReadyCv[] | null>(null);
  const [error, setError] = useState('');
  const [nonce, setNonce] = useState(0);
  const [page,setPage]=useState(1),[total,setTotal]=useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [outcome, setOutcome] = useState<Record<string, Outcome>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [notice, setNotice] = useState('');
  const [review, setReview] = useState<ReadyCv | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    void api<{ items: ReadyCv[]; total:number; pending:number }>(`${ENDPOINT}${qs({ orgId, view: 'ready-cvs',page })}`, { signal: ctrl.signal }).then(r => {
      if (ctrl.signal.aborted) return;
      if (r.ok) {
        if(page>1&&!r.data.items.length) {setPage(page-1);return;}
        setTotal(r.data.total);setItems(r.data.items);setError('');
        onCount(r.data.pending);
      } else setError(r.error);
    });
    return () => ctrl.abort();
  }, [orgId, page, nonce, onCount]);

  const turnPage=(n:number)=>{setPage(n);setPicked(new Set());setFilter('all');setItems(null);setNotice('');};
  const status = (i: ReadyCv): Exclude<Filter, 'all'> => i.state === 'published' ? 'added' : outcome[i.id] ? 'check' : 'new';
  const all = items ?? [];
  const shown = all.filter(i => filter === 'all' || status(i) === filter);
  const open = all.filter(i => i.state === 'review');
  const selected = open.filter(i => picked.has(i.id));
  const pickable = shown.filter(i => i.state === 'review');
  const allOn = pickable.length > 0 && pickable.every(i => picked.has(i.id));
  const counts: Record<Filter, number> = { all: all.length, new: all.filter(i => status(i) === 'new').length, check: all.filter(i => status(i) === 'check').length, added: all.filter(i => status(i) === 'added').length };
  const toggle = (id: string) => setPicked(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const addMany = async (list: ReadyCv[]) => {
    setNotice(''); setProgress({ done: 0, total: list.length });
    let added = 0;
    const next: Record<string, Outcome> = {};
    for (const [n, cv] of list.entries()) {
      const r = await api<{ record: CandidateRecord }>(ENDPOINT, { json: { orgId, action: 'publish-profile', id: cv.id, version: cv.version, fields: cv.fields } });
      if (r.ok) added++;
      else next[cv.id] = { tone: r.status === 409 || /duplicate|already|same person|identity/i.test(r.error) ? 'check' : 'error', note: r.error };
      setProgress({ done: n + 1, total: list.length });
    }
    setOutcome(o => ({ ...Object.fromEntries(Object.entries(o).filter(([id]) => !list.some(c => c.id === id))), ...next }));
    setPicked(new Set()); setProgress(null);
    const left = list.length - added;
    setNotice(`${added} candidate profile${added === 1 ? '' : 's'} created.${left ? ` ${left} need a look first: open each to finish it.` : ''}`);
    setNonce(x => x + 1);
  };
  const dismiss = async (cv: ReadyCv) => {
    const r = await api(ENDPOINT, { json: { orgId, action: 'dismiss-profile', id: cv.id } });
    if (r.ok) { setNotice(`${str(cv.fields.fullName) || 'This CV'} will not be suggested again.`); setNonce(x => x + 1); } else setError(r.error);
  };
  const downloadSelected = () => {
    for (const cv of selected) if (cv.fileId) {
      const a = document.createElement('a'); a.href = fileHref(orgId, cv.fileId, false); a.rel = 'noopener'; a.download = cv.fileName ?? ''; document.body.appendChild(a); a.click(); a.remove();
    }
  };
  const busy = Boolean(progress);
  const withFiles = selected.filter(c => c.fileId).length;

  const CHIPS: [Filter, string][] = [['all', 'All'], ['new', 'New'], ['check', 'Check first'], ['added', 'Added']];
  const TONE: Record<Exclude<Filter, 'all'>, [string, string]> = {
    new: ['New', 'bg-primary/10 text-primary-dark dark:text-primary'],
    check: ['Check first', 'bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200'],
    added: ['Added', 'bg-surface-elevated text-text-secondary'],
  };

  return <section aria-label="Candidates ready to add" className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="flex flex-wrap items-center gap-3 px-5 pb-3 pt-5">
      <div className="min-w-0 flex-1">
        <h3 className="text-xl font-extrabold text-text-primary">Candidates ready to add</h3>
        <p className="mt-0.5 text-sm text-text-secondary">Waiting for review first, followed by candidates added in the last 30 days.</p>
      </div>
      <IconButton label="Refresh the list" disabled={busy} onClick={() => setNonce(x => x + 1)}><RefreshCw /></IconButton>
      <button type="button" disabled={!withFiles || busy} onClick={downloadSelected} className="inline-flex h-10 items-center gap-2 rounded-xl px-3.5 text-sm font-bold text-text-primary ring-1 ring-inset ring-border hover:bg-surface-elevated disabled:opacity-45">
        <Download className="h-4 w-4" aria-hidden />Download {selected.length || ''} CV{selected.length === 1 ? '' : 's'}
      </button>
      <button type="button" disabled={!selected.length || busy} onClick={() => void addMany(selected)} className="inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-extrabold text-white hover:bg-primary-dark disabled:opacity-45">
        {busy ? <Spinner className="h-4 w-4" /> : <UserPlus className="h-4 w-4" aria-hidden />}
        {busy ? `Adding ${progress!.done} of ${progress!.total}…` : `Add ${selected.length || ''} as candidates`}
      </button>
    </div>
    <div role="group" aria-label="Show" className="flex flex-wrap gap-2 px-5 pb-3">
      {total>50 && <span className="mr-auto flex items-center gap-1 text-sm text-text-secondary">
        <IconButton label="Previous profiles" disabled={busy||!items||page===1} onClick={()=>turnPage(page-1)}><ChevronLeft/></IconButton>
        {(page-1)*50+1}–{Math.min(total,page*50)} of {total}
        <IconButton label="Next profiles" disabled={busy||!items||page*50>=total} onClick={()=>turnPage(page+1)}><ChevronRight/></IconButton>
        On this page
      </span>}
      {CHIPS.map(([id, label]) => <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
        className={`h-8 rounded-full px-3.5 text-sm font-semibold ring-1 ring-inset ${filter === id ? 'bg-text-primary text-surface ring-text-primary' : 'bg-surface text-text-secondary ring-border hover:text-text-primary'}`}>
        {label} <span className="tabular-nums opacity-70">{counts[id]}</span>
      </button>)}
    </div>
    {error && <p role="alert" className="px-5 pb-2 text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>}
    {notice && <p role="status" className="px-5 pb-2 text-sm font-semibold text-text-primary">{notice}</p>}
    <div className="min-h-0 flex-1 overflow-auto px-5 pb-5">
      {!items && !error && <p className="flex items-center gap-2 py-8 text-sm text-text-secondary"><Spinner />Loading CVs…</p>}
      {items && !shown.length && <p className="py-10 text-center text-sm text-text-secondary">{filter === 'all' ? 'No CVs are waiting. Approved CVs appear here after processing.' : 'Nothing in this view.'}</p>}
      {shown.length > 0 && <table className="w-full min-w-[44rem] border-separate border-spacing-0 text-sm">
        <thead><tr className="text-left text-xs font-bold uppercase tracking-[0.05em] text-text-tertiary">
          <th className="w-10 border-b border-border py-2 pl-2"><input type="checkbox" aria-label="Select all new CVs on this page" checked={allOn} disabled={!pickable.length || busy}
            onChange={() => setPicked(p => { const n = new Set(p); for (const i of pickable) { if (allOn) n.delete(i.id); else n.add(i.id); } return n; })} className="h-4 w-4 accent-[#087f9c]" /></th>
          <th className="border-b border-border py-2">Candidate</th><th className="border-b border-border py-2">Role · experience</th>
          <th className="border-b border-border py-2">CV</th><th className="border-b border-border py-2">Status</th><th className="border-b border-border py-2 pr-2 text-right">Actions</th>
        </tr></thead>
        <tbody>{shown.map(cv => {
          const st = status(cv), on = picked.has(cv.id), name = str(cv.fields.fullName) || 'Name not found';
          const role = [str(cv.fields.currentDesignation), experience(cv.fields.totalExpMonths)].filter(Boolean).join(' · ');
          return <tr key={cv.id} className={on ? 'bg-primary/5' : ''}>
            <td className="border-b border-border-subtle py-3 pl-2 align-top"><input type="checkbox" aria-label={`Select ${name}`} checked={on} disabled={cv.state !== 'review' || busy} onChange={() => toggle(cv.id)} className="mt-0.5 h-4 w-4 accent-[#087f9c]" /></td>
            <td className="border-b border-border-subtle py-3 pr-3 align-top"><p className="font-bold text-text-primary">{name}</p><p className="truncate text-xs text-text-secondary" title={cv.subject}>{str(cv.fields.email) || cv.sender} · {formatDateShort(cv.receivedAt)}</p></td>
            <td className="border-b border-border-subtle py-3 pr-3 align-top text-text-secondary">{role || '—'}</td>
            <td className="border-b border-border-subtle py-3 pr-3 align-top">{cv.fileId ? <a href={fileHref(orgId, cv.fileId, true)} target="_blank" rel="noopener noreferrer" className="block max-w-48 truncate font-semibold text-primary underline-offset-2 hover:underline">{cv.fileName || 'Open CV'}</a> : <span className="text-text-tertiary">In the email text</span>}</td>
            <td className="border-b border-border-subtle py-3 pr-3 align-top"><span className={`rounded-md px-2 py-0.5 text-xs font-bold ${TONE[st][1]}`}>{TONE[st][0]}</span>
              {outcome[cv.id] && <p className="mt-1 max-w-56 text-xs text-text-secondary">{outcome[cv.id].note}</p>}</td>
            <td className="border-b border-border-subtle py-2 pr-1 text-right align-top"><span className="inline-flex">
              {cv.state === 'review' && <IconButton label="Review and add" disabled={busy} onClick={() => setReview(cv)}><Eye /></IconButton>}
              {cv.state === 'review' && <IconButton label="Add as candidate" disabled={busy} onClick={() => void addMany([cv])}><UserPlus /></IconButton>}
              <IconButton label="Open the email" onClick={() => onOpenEmail(cv.messageId)}><Mail /></IconButton>
              {cv.state === 'review' && <IconButton label="Not a candidate" disabled={busy} onClick={() => void dismiss(cv)}><X /></IconButton>}
            </span></td>
          </tr>;
        })}</tbody>
      </table>}
    </div>
    {review && <RecordForm key={`${review.id}:${review.version}`} orgId={orgId} record={null} open onClose={() => setReview(null)} title="Review CV before adding"
      draftKey={`email-profile:${review.id}:${review.version}`} initialInput={review.fields as Partial<CandidateInput>}
      create={async (fields: CandidateInput) => api<{ record: CandidateRecord }>(ENDPOINT, { json: { orgId, action: 'publish-profile', id: review.id, version: review.version, fields } })}
      onSaved={() => { setReview(null); setNotice('Candidate profile created.'); setNonce(x => x + 1); }} />}
  </section>;
}
