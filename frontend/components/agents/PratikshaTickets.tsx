'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { PratikshaTicketReview } from '@/backend/lib/agents/pratikshaTickets';
import PratikshaSettings from './PratikshaSettings';

interface ReviewPage {
    properties: { id: string; name: string }[];
    propertyId: string;
    queue: string;
    page: number;
    pageSize: number;
    total: number;
    validation: 'unknown' | 'enabled' | 'disabled' | 'default';
    checkedAt: string;
    reviewWindowMinutes: number;
    tickets: PratikshaTicketReview[];
    mode: 'off' | 'review' | 'live' | 'mixed';
    background: { ticket_id: string; checked_at: string; review: { reason: string; nextCheckAt: string | null; decision?: { action: string; reason: string; error?: string } } }[];
}

const styles = {
    neutral: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
    normal: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    warning: 'bg-amber-500/10 text-amber-800 dark:text-amber-300',
    danger: 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
};

const validationLabels = {
    unknown: 'unverified', enabled: 'enabled', disabled: 'disabled', default: 'enabled by workflow default',
};

const dateFormatter = new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata', timeZoneName: 'short',
});

function formatDate(value: string | null) {
    const time = Date.parse(value ?? '');
    return Number.isFinite(time) ? dateFormatter.format(time) : 'Unavailable';
}

const control = 'rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground disabled:opacity-50';

export default function PratikshaTickets({ orgId }: { orgId: string }) {
    const [propertyId, setPropertyId] = useState('');
    const [queue, setQueue] = useState('work');
    const [page, setPage] = useState(1);
    const [refresh, setRefresh] = useState(0);
    const [result, setResult] = useState<ReviewPage | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        const timer = window.setInterval(() => {
            if (!document.hidden) setRefresh(value => value + 1);
        }, 60_000);
        return () => window.clearInterval(timer);
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const query = new URLSearchParams({ org_id: orgId, page: String(page), queue });
        if (propertyId) query.set('property_id', propertyId);
        async function load() {
            setLoading(true);
            setError(null);
            try {
                const response = await fetch(`/api/agents/pratiksha/tickets?${query}`, { signal: controller.signal });
                const body = await response.json();
                if (!response.ok) throw new Error(body.error || 'Could not load ticket review.');
                if (!controller.signal.aborted) setResult(body);
            } catch (err) {
                if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load ticket review.');
            } finally {
                if (!controller.signal.aborted) setLoading(false);
            }
        }
        void load();
        return () => controller.abort();
    }, [orgId, propertyId, page, queue, refresh]);

    const current = !error && result && result.page === page && result.queue === queue
        && (!propertyId || result.propertyId === propertyId) ? result : null;
    const lastPage = current ? Math.max(1, Math.ceil(current.total / current.pageSize)) : 1;

    return (
        <section className="space-y-4" aria-label="Pratiksha ticket review">
            <header className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h2 className="text-lg font-black text-slate-900 dark:text-white">Ticket review</h2>
                    <p className="mt-1 text-sm text-text-secondary">Property controls decide whether Pratiksha reviews tickets or sends push follow-ups.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2 text-sm text-text-secondary">
                        Property
                        <select className={control} value={propertyId || result?.propertyId || ''} disabled={!result} onChange={event => {
                            setPropertyId(event.target.value);
                            setPage(1);
                        }}>
                            {!result && <option value="">Loading properties</option>}
                            <option value="all">All properties</option>
                            {result?.properties.map(property => <option key={property.id} value={property.id}>{property.name}</option>)}
                        </select>
                    </label>
                    <label className="flex items-center gap-2 text-sm text-text-secondary">
                        Queue
                        <select className={control} value={queue} onChange={event => {
                            setQueue(event.target.value);
                            setPage(1);
                        }}>
                            <option value="work">Needs work</option>
                            <option value="validation">Awaiting validation</option>
                            <option value="all">All active</option>
                        </select>
                    </label>
                    <button type="button" className={control} disabled={loading} onClick={() => setRefresh(value => value + 1)}>Refresh</button>
                </div>
            </header>
            <PratikshaSettings orgId={orgId} onSaved={() => setRefresh(value => value + 1)} />

            {loading && !current && <p role="status" className="text-sm text-text-secondary">Reading current ticket records…</p>}
            {error && <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-700 dark:text-rose-300">{error}</p>}
            {current && (
                <>
                    <p className="text-sm font-medium text-foreground">{current.mode === 'mixed' ? 'Showing configured and unconfigured properties.' : current.mode === 'off' ? 'Pratiksha is off for this property.' : `Pratiksha is in ${current.mode} mode for this property.`}</p>
                    <p className="text-sm text-text-secondary">
                        {current.total} {current.total === 1 ? 'ticket' : 'tickets'} in this queue · Tenant validation {validationLabels[current.validation]} · {current.reviewWindowMinutes}-minute review window · Checked {formatDate(current.checkedAt)}
                    </p>
                    {!current.tickets.length && <p className="text-sm text-text-secondary">{current.total === 0 ? 'No tickets in this queue.' : 'This page is empty. Go back to the previous page.'}</p>}
                    {current.tickets.map(ticket => <TicketReview key={ticket.id} ticket={ticket} background={current.background.find(item => item.ticket_id === ticket.id)?.review} />)}
                    {(lastPage > 1 || page > 1) && (
                        <nav aria-label="Ticket review pages" className="flex items-center justify-between gap-2">
                            <button type="button" className={control} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                            <span className="text-sm text-text-secondary">Page {page} of {lastPage}</span>
                            <button type="button" className={control} disabled={page >= lastPage} onClick={() => setPage(page + 1)}>Next</button>
                        </nav>
                    )}
                </>
            )}
        </section>
    );
}

function TicketReview({ ticket, background }: { ticket: PratikshaTicketReview & { propertyName?: string }; background?: ReviewPage['background'][number]['review'] }) {
    return (
        <article className="rounded-xl border border-slate-100 bg-white p-4 dark:border-[#30363d] dark:bg-[#161b22]">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <Link href={`/tickets/${encodeURIComponent(ticket.id)}`} className="text-sm font-semibold text-primary hover:underline">
                        {ticket.number || 'Open ticket'}
                    </Link>
                    <h3 className="break-words font-semibold text-slate-900 dark:text-white">{ticket.title}</h3>
                    <p className="text-xs capitalize text-text-secondary">{ticket.propertyName} · {ticket.status.replaceAll('_', ' ')}{ticket.priority ? ` · ${ticket.priority}` : ''}{ticket.internal ? ' · Internal' : ''}</p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${styles[ticket.sla.tone]}`}>{ticket.sla.label}</span>
            </div>
            {background && <p className="mt-3 rounded-lg bg-teal-500/10 p-3 text-sm text-foreground">Pratiksha: {background.reason} · Next check {background.nextCheckAt ? formatDate(background.nextCheckAt) : 'not scheduled'}. {background.decision?.error && 'AI review needs attention.'}</p>}
            <Link className="mt-2 inline-block text-sm font-semibold text-teal-600 hover:underline dark:text-teal-300" href={`/tickets/${encodeURIComponent(ticket.id)}?pratiksha=1`}>Open Pratiksha notes</Link>

            <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                <div><dt className="font-medium text-foreground">Why it’s open</dt><dd className="text-text-secondary">{ticket.reason}</dd></div>
                <div><dt className="font-medium text-foreground">Responsible person</dt><dd className="text-text-secondary">{ticket.owner}{ticket.owner !== ticket.assignee && ` · Ticket assignee: ${ticket.assignee}`}</dd></div>
                <div><dt className="font-medium text-foreground">Recorded SLA</dt><dd className="text-text-secondary">
                    {ticket.deadline ? formatDate(ticket.deadline) : 'No deadline recorded'}
                    {ticket.hours !== null && ` · ${ticket.hours} stored hours`}
                    {ticket.breachRecorded && ' · Breach flag set'}
                </dd></div>
                <div><dt className="font-medium text-foreground">Next follow-up</dt><dd className="text-text-secondary">
                    {ticket.followUp}{ticket.followUpAt && ` Suggested ${formatDate(ticket.followUpAt)}.`}
                </dd></div>
            </dl>

            {(ticket.blockers.length > 0 || ticket.pauseReason || ticket.vendorNote) && (
                <div className="mt-3 text-sm">
                    <h4 className="font-medium text-foreground">Blockers and pauses</h4>
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-text-secondary">
                        {ticket.blockers.map((blocker, index) => <li key={index}>{blocker.label} · {blocker.owner}</li>)}
                        {ticket.pauseReason && <li>SLA pause · {ticket.pauseReason}</li>}
                        {ticket.vendorNote && <li>Vendor request · {ticket.vendorNote}</li>}
                    </ul>
                </div>
            )}

            {ticket.comments[0] && <p className="mt-3 line-clamp-2 break-words text-sm text-text-secondary"><span className="font-medium text-foreground">Latest comment · </span>{ticket.comments[0].comment}</p>}
            <details className="mt-3 text-sm text-text-secondary">
                <summary className="cursor-pointer font-medium text-foreground">Recent ticket evidence</summary>
                <div className="mt-2 space-y-2">
                    {ticket.comments.map(comment => <p key={comment.id} className="whitespace-pre-wrap break-words">
                        <span className="font-medium">{formatDate(comment.created_at)}{comment.is_internal ? ' · Internal note' : ' · Comment'}</span>{'\n'}{comment.comment}
                    </p>)}
                    {ticket.activity.map(event => <p key={event.id} className="break-words">
                        {formatDate(event.created_at)} · {event.action.replaceAll('_', ' ')}{event.new_value && ` · ${event.new_value}`}
                    </p>)}
                    {!ticket.comments.length && !ticket.activity.length && <p>No recent comments or activity are recorded.</p>}
                </div>
            </details>
        </article>
    );
}
