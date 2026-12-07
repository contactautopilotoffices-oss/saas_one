'use client';

import { useEffect, useState } from 'react';
import VendorJobAccess from './VendorJobAccess';
import { POSTING_CHANNELS, type JobPosting, type PositionSourcing } from '@/backend/lib/candidates/sourcing-types';
import type { FilterResponse } from '@/backend/lib/candidates/filters';
import type { Position } from '@/backend/lib/candidates/types';
import { INDIA_OFFSET } from '@/backend/lib/candidates/workdays';
import { api, qs } from './api';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, Dialog, INPUT, LABEL, Spinner, WELL } from './ui';

const date = (at: string) => new Date(at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const statusText = {
    no_approval: 'No approved requisition linked', due: 'First post due', overdue: 'JD posting overdue',
    on_time: 'First post recorded on time', posted_late: 'First post recorded late',
};
const nowLocal = () => new Date(Date.now() + INDIA_OFFSET).toISOString().slice(0, 16);

export default function SourcingDialog({ orgId, position, onClose, onAdded }: {
    orgId: string; position: Position; onClose: () => void; onAdded: () => void;
}) {
    const endpoint = `/api/candidates/positions/${position.id}/sourcing`;
    const [state, setState] = useState<PositionSourcing | null>(null);
    const [matches, setMatches] = useState<FilterResponse | null>(null);
    const [added, setAdded] = useState<string[]>([]);
    const [channel, setChannel] = useState<JobPosting['channel']>('job_portal');
    const [channelDetail, setChannelDetail] = useState('');
    const [text, setText] = useState('');
    const [url, setUrl] = useState('');
    const [applyUrl, setApplyUrl] = useState('');
    const [postedAt, setPostedAt] = useState(nowLocal);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [reload, setReload] = useState(0);
    const writable = position.status === 'open' && !busy;

    useEffect(() => {
        const ctrl = new AbortController();
        void api<PositionSourcing>(endpoint + qs({ orgId }), { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (res.ok) setState(res.data); else setError(res.error);
        });
        return () => ctrl.abort();
    }, [endpoint, orgId, reload]);

    const save = async (action: 'search' | 'complete' | 'draft' | 'record') => {
        setBusy(true); setError(''); setNotice('');
        const res = await api<{ sourcing?: PositionSourcing; matches?: FilterResponse; postText?: string; applicationUrl?: string }>(
            endpoint, { json: { orgId, action, channel, channelDetail, postText: text, postUrl: url, postedAt: `${postedAt}:00+05:30` } },
        );
        setBusy(false);
        if (!res.ok) { setError(res.error); return; }
        if (res.data.sourcing) setState(res.data.sourcing);
        if (res.data.matches) setMatches(res.data.matches);
        if (res.data.postText) { setText(res.data.postText); setApplyUrl(res.data.applicationUrl ?? ''); }
        if (action === 'record') { setUrl(''); setNotice('Posting recorded.'); }
    };
    const add = async (applicationId: string) => {
        setBusy(true); setError('');
        const res = await api<{ added: number; skipped: number }>(`/api/candidates/positions/${position.id}/members`,
            { json: { orgId, applicationIds: [applicationId], fromDatabase: true } });
        setBusy(false);
        if (!res.ok) { setError(res.error); return; }
        setAdded(ids => [...ids, applicationId]);
        setNotice(res.data.added ? 'Added to the pipeline.' : 'This candidate is already in the pipeline.');
        if (res.data.added) onAdded();
    };
    const copy = async (value: string, message: string) => {
        try { await navigator.clipboard.writeText(value); setNotice(message); } catch { setError('Clipboard unavailable. Select and copy the text.'); }
    };
    const clearChannelLink = () => {
        if (applyUrl) {
            setText(current => current.replace(`\n\nApply here\n${applyUrl}`, '').split(applyUrl).join(''));
            setApplyUrl('');
        }
    };

    return <Dialog open onClose={onClose} title="Sourcing and job postings" description={position.title} size="xl" labelId="position-sourcing-title">
        <div className="space-y-4">
            {error && <p role="alert" className="text-sm text-error">{error}</p>}
            {notice && <p role="status" className="text-sm text-text-secondary">{notice}</p>}
            {!state ? error ? <button type="button" className={BTN_SECONDARY} onClick={() => { setError(''); setReload(n => n + 1); }}>Retry</button> : <Spinner /> : <>
                <section className={`${WELL} space-y-3 p-4`} aria-label="Candidate database search">
                    <h3 className="font-semibold">Candidate database</h3>
                    <p className="text-sm text-text-secondary">{state.completedAt ? `Sourcing completed ${date(state.completedAt)}`
                        : state.searchedAt ? `${state.matchCount ?? 0} matches found · Searched ${date(state.searchedAt)}`
                            : 'Search the database before marking sourcing done.'}</p>
                    <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={!writable} onClick={() => void save('search')} className={BTN_SECONDARY}>Search the database</button>
                        <button type="button" disabled={!writable || !state.searchedAt || !!state.completedAt} onClick={() => void save('complete')} className={BTN_PRIMARY}>Mark sourcing done</button>
                    </div>
                    {matches && (matches.records.length ? <ul className="divide-y divide-border">
                        {matches.records.map(record => <li key={record.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                            <span className="min-w-0"><strong className="block text-sm">{record.fullName}</strong><span className="text-xs text-text-secondary">{[record.currentDesignation, record.location].filter(Boolean).join(' · ')}</span></span>
                            <button type="button" disabled={!writable || added.includes(record.id)} className={BTN_GHOST} onClick={() => void add(record.id)}>{added.includes(record.id) ? 'In pipeline' : 'Add to pipeline'}</button>
                        </li>)}
                        {matches.total > matches.records.length && <li className="pt-2 text-xs text-text-secondary">Showing {matches.records.length} of {matches.total} matches. Use Search to browse the full list.</li>}
                    </ul> : <p className="text-sm text-text-secondary">No candidates match these filters. You can continue sourcing externally.</p>)}
                </section>

                <VendorJobAccess orgId={orgId} id={position.id} canShare={!!state.searchedAt && writable}/>
                <section className={`${WELL} space-y-3 p-4`} aria-label="Job posting">
                    <div><h3 className="font-semibold">Job posting</h3><p className="text-sm text-text-secondary">{statusText[state.postingStatus]} · {state.postingDueAt ? `Deadline ${date(state.postingDueAt)} IST` : `Target ${state.postingDays} working days from approval`}</p></div>
                    {!state.searchedAt && <p className="text-sm text-text-secondary">Search the candidate database above before preparing an external job post.</p>}
                    <fieldset disabled={!writable || !state.searchedAt} className="space-y-3">
                        <div className="grid gap-2 sm:grid-cols-2">
                            <label className={LABEL}>Channel<select className={`${INPUT} mt-1 w-full`} value={channel} onChange={e => { setChannel(e.target.value as JobPosting['channel']); clearChannelLink(); }}>
                                {!state.channels[channel] && <option value={channel}>Choose a channel</option>}
                                {Object.entries(state.channels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                            </select></label>
                            <label className={LABEL}>Portal, referral source, or consultant<input className={`${INPUT} mt-1 w-full`} maxLength={150} value={channelDetail} onChange={e => { setChannelDetail(e.target.value); clearChannelLink(); }} /></label>
                        </div>
                        <button type="button" className={BTN_SECONDARY} onClick={() => void save('draft')}>{text ? 'Regenerate draft' : 'Draft job post and application link'}</button>
                        <label className={`${LABEL} block`}>Post text<textarea rows={6} maxLength={20_000} className={`${INPUT} mt-1 w-full`} value={text} onChange={e => setText(e.target.value)} /></label>
                        <div className="flex flex-wrap gap-2">
                            <button type="button" disabled={!text.trim()} className={BTN_GHOST} onClick={() => void copy(text, 'Job post copied.')}>Copy job post</button>
                            {applyUrl && <button type="button" className={BTN_GHOST} onClick={() => void copy(applyUrl, 'Application link copied.')}>Copy application link</button>}
                        </div>
                        <div className="grid gap-2 sm:grid-cols-2">
                            <label className={LABEL}>Posted at (India time)<input type="datetime-local" max={nowLocal()} className={`${INPUT} mt-1 w-full`} value={postedAt} onChange={e => setPostedAt(e.target.value)} /></label>
                            <label className={LABEL}>Published URL (optional)<input type="url" maxLength={2000} className={`${INPUT} mt-1 w-full`} value={url} onChange={e => setUrl(e.target.value)} /></label>
                        </div>
                        <button type="button" disabled={!text.trim() || !postedAt} className={BTN_PRIMARY} onClick={() => void save('record')}>Record published post</button>
                    </fieldset>
                    {state.postings.length > 0 && <ul className="divide-y divide-border">
                        {state.postings.map(post => <li key={post.id} className="py-2 text-sm">
                            <details><summary>{[post.channelLabel ?? state.channels[post.channel] ?? (POSTING_CHANNELS as Record<string, string>)[post.channel] ?? post.channel, post.channelDetail, date(post.postedAt), post.jdVersion === null ? null : `JD version ${post.jdVersion}`].filter(Boolean).join(' · ')}</summary>
                                {post.postUrl && <a href={post.postUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">Open published post</a>}
                                <p className="mt-1 whitespace-pre-wrap break-words text-text-secondary">{post.postText}</p>
                            </details>
                        </li>)}
                    </ul>}
                </section>
            </>}
        </div>
    </Dialog>;
}
