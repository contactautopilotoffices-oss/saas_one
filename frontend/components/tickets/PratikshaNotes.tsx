'use client';

import { useEffect, useRef, useState } from 'react';

type Note = { id: string; agent_key: string; kind: string; body: string; evidence: { source?: string; messageId?: string }[]; created_at: string };
type Response = { mode: string; checkedAt: string | null; current: { reason?: string; decision?: { action: string; reason: string }; nextCheckAt?: string; sla?: { label: string }; owner?: string; followUp?: string; blockers?: { label: string; owner: string; reportedBy?: string; source: string }[]; vendorNote?: string | null; comments?: { id: string; comment: string; created_at: string }[] } | null; notes: Note[]; outreach: { id: string; status: string; message: string; created_at: string }[] };

export default function PratikshaNotes({ ticketId, orgId, initiallyOpen = false }: { ticketId: string; orgId: string; initiallyOpen?: boolean }) {
    const [open, setOpen] = useState(initiallyOpen);
    const [data, setData] = useState<Response | null>(null);
    const [error, setError] = useState<string | null>(null);
    const closeRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!open) return;
        const previous = document.activeElement as HTMLElement | null;
        closeRef.current?.focus();
        const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
        document.addEventListener('keydown', onKey);
        return () => { document.removeEventListener('keydown', onKey); previous?.focus(); };
    }, [open]);
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        fetch(`/api/agents/pratiksha/tickets/${encodeURIComponent(ticketId)}/notes?org_id=${encodeURIComponent(orgId)}`, { signal: controller.signal })
            .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error); return body; })
            .then(setData).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load notes.'); });
        return () => controller.abort();
    }, [open, ticketId, orgId]);
    return <>
        <button type="button" onClick={() => setOpen(true)} className="rounded-lg border border-teal-500/30 bg-teal-500/10 px-3 py-2 text-sm font-semibold text-teal-600 dark:text-teal-300">Pratiksha notes</button>
        {open && <div className="fixed inset-0 z-[90] flex justify-end bg-black/50" onMouseDown={event => { if (event.target === event.currentTarget) setOpen(false); }}>
            <section role="dialog" aria-modal="true" aria-label="Pratiksha ticket notes" className="h-full w-full max-w-xl overflow-y-auto bg-white p-5 text-slate-900 shadow-xl dark:bg-[#161b22] dark:text-white">
                <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-black">Pratiksha notes</h2><button ref={closeRef} type="button" onClick={() => setOpen(false)} className="rounded-lg border border-border px-3 py-2 text-sm">Close</button></div>
                {error && <p role="alert" className="mt-4 text-sm text-rose-600">{error}</p>}
                {!data && !error && <p role="status" className="mt-4 text-sm">Loading notes…</p>}
                {data && <>
                    <p className="mt-2 text-sm text-slate-500">Property mode: {data.mode} · {data.checkedAt ? `Last checked ${new Date(data.checkedAt).toLocaleString('en-IN')}` : 'No background review yet'}</p>
                    {data.current && <div className="mt-4 rounded-xl border border-teal-500/20 bg-teal-500/5 p-4 text-sm">
                        <strong>Current assessment</strong><p className="mt-1">{data.current.reason}</p>
                        <p className="mt-2">SLA: {data.current.sla?.label ?? 'Unverified'} · Responsible: {data.current.owner ?? 'Unverified'}</p>
                        {!!data.current.blockers?.length && <ul className="mt-2 list-disc pl-5">{data.current.blockers.map((blocker, index) => <li key={index}>{blocker.label} · {blocker.reportedBy} · Responsible: {blocker.owner} · Source: {blocker.source}</li>)}</ul>}
                        {data.current.vendorNote && <p className="mt-2">Vendor request: {data.current.vendorNote}</p>}
                        {data.current.comments?.[0] && <p className="mt-2">Latest ticket comment: {data.current.comments[0].comment}</p>}
                        {data.current.followUp && <p className="mt-2">Next follow-up: {data.current.followUp}</p>}
                        <p>Next check: {data.current.nextCheckAt ? new Date(data.current.nextCheckAt).toLocaleString('en-IN') : 'Not scheduled'}</p>
                    </div>}
                    {data.outreach.some(item => item.status === 'ambiguous') && <p role="status" className="mt-3 rounded-lg bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">A push outcome needs review. Pratiksha will not resend it automatically.</p>}
                    <ol className="mt-4 space-y-3">{data.notes.map(note => <li key={note.id} className="rounded-xl border border-slate-100 p-3 text-sm dark:border-[#30363d]">
                        <p className="font-semibold capitalize">{note.agent_key} · {note.kind === 'push_sent' ? 'Notification recorded' : note.kind.replaceAll('_', ' ')} · {new Date(note.created_at).toLocaleString('en-IN')}</p>
                        <p className="mt-1 whitespace-pre-wrap break-words">{note.body}</p>
                        {note.evidence.length > 0 && <p className="mt-1 break-all text-xs text-slate-500">Sources: {note.evidence.map(item => item.source || item.messageId).filter(Boolean).join(', ')}</p>}
                    </li>)}</ol>
                    {!data.notes.length && <p className="mt-4 text-sm text-slate-500">No Pratiksha notes yet.</p>}
                </>}
            </section>
        </div>}
    </>;
}
