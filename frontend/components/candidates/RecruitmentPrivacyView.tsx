'use client';

import { useEffect, useState } from 'react';
import type { CandidateConsent } from '@/backend/lib/candidates/candidate-consent';
import type { RetentionPolicy } from '@/backend/lib/candidates/retention';
import { RECORD_STATUSES, STATUS_LABELS } from '@/backend/lib/candidates/types';
import { indiaDay } from '@/backend/lib/candidates/workdays';
import { api, qs } from './api';
import { formatDate } from './format';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, CARD, Dialog, INPUT, LABEL, Spinner, WELL } from './ui';

const endpoint = '/api/candidates/privacy';
const basisOptions = ['Applied directly', 'Referral', 'Job portal', 'Consultant', 'Existing database'];
type Review = { id: string; name: string; month?: string };
type Queue = { month: string | null; total: number; rows: { id: string; name: string; status: string; at: string }[] };

function ReviewDialog({ orgId, review, onClose, onSaved, locked = false }: {
    orgId: string; review: Review; onClose: () => void; onSaved: () => void; locked?: boolean;
}) {
    const [decision, setDecision] = useState(review.month ? 'keep' : locked ? 'archive' : 'verify');
    const [basis, setBasis] = useState('');
    const [date, setDate] = useState('');
    const [evidence, setEvidence] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const save = async () => {
        setBusy(true); setError('');
        const res = await api<{ ok: true }>(endpoint, {
            method: 'PATCH', json: { orgId, candidateId: review.id, decision, month: review.month,
                ...(decision === 'verify' ? { basis, date, evidence } : {}) },
        });
        setBusy(false);
        if (res.ok) onSaved(); else setError(res.error);
    };
    return <Dialog open onClose={() => { if (!busy) onClose(); }} title={`Review ${review.name}`} labelId="recruitment-privacy-review" size="md"
        footer={<button type="button" className={BTN_PRIMARY} disabled={busy || decision === 'verify' && (!basis || !date || !evidence.trim())} onClick={() => void save()}>
            {busy && <Spinner />}Save decision
        </button>}>
        <div className="space-y-3">
            <label className="block"><span className={LABEL}>Decision</span>
                <select className={`${INPUT} mt-1 w-full`} value={decision} onChange={e => setDecision(e.target.value)}>
                    {review.month ? <option value="keep">Keep in the database</option> : !locked && <option value="verify">Verify the basis for use</option>}
                    <option value="archive">Archive the record</option>
                    {!review.month && !locked && <option value="do_not_contact">Permanently block contact</option>}
                </select>
            </label>
            {decision === 'verify' && <>
                <label className="block"><span className={LABEL}>Basis for use</span><select className={`${INPUT} mt-1 w-full`} value={basis} onChange={e => setBasis(e.target.value)}>
                    <option value="">Choose the recorded basis</option>{basisOptions.map(b => <option key={b}>{b}</option>)}
                </select></label>
                <label className="block"><span className={LABEL}>Date recorded</span><input type="date" max={indiaDay(new Date())} className={`${INPUT} mt-1 w-full`} value={date} onChange={e => setDate(e.target.value)} /></label>
                <label className="block"><span className={LABEL}>Evidence for this decision</span><textarea maxLength={500} rows={3} className={`${INPUT} mt-1 w-full`} value={evidence} onChange={e => setEvidence(e.target.value)} /></label>
            </>}
            {decision === 'do_not_contact' && <p className="text-sm text-error">This removes the candidate from searches, blocks outreach, and closes their recruitment links permanently.</p>}
            {decision === 'archive' && <p className="text-sm text-text-secondary">Archived profiles are excluded from recruitment searches and outreach. Their records are kept for review.</p>}
            {error && <p role="alert" className="text-sm text-error">{error}</p>}
        </div>
    </Dialog>;
}

export function CandidateConsentPanel({ orgId, candidateId, name }: { orgId: string; candidateId: string; name: string }) {
    const [data, setData] = useState<{ candidate: CandidateConsent; canReview: boolean } | null>(null);
    const [editing, setEditing] = useState(false);
    const [version, setVersion] = useState(0);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ candidate: CandidateConsent; canReview: boolean }>(endpoint + qs({ orgId, candidateId }), { signal: ctrl.signal })
            .then(res => { if (!ctrl.signal.aborted) setData(res.ok ? res.data : null); });
        return () => ctrl.abort();
    }, [orgId, candidateId, version]);
    if (data?.candidate?.id !== candidateId) return null;
    const p = data.candidate;
    return <section className={`${WELL} space-y-1 px-3 py-2 text-sm`} aria-label="Candidate consent">
        <p className="font-semibold">Consent and contact</p>
        <p>{p.do_not_contact_at ? 'Do not contact' : p.consent_status === 'verified' ? [p.consent_basis, p.consent_at && formatDate(p.consent_at)].filter(Boolean).join(' · ')
            : p.consent_status === 'archived' ? 'Archived' : 'Awaiting consent review'}</p>
        {data.canReview && <button type="button" className={BTN_GHOST} onClick={() => setEditing(true)}>Review consent and contact</button>}
        {editing && <ReviewDialog orgId={orgId} review={{ id: candidateId, name }} locked={!!p.do_not_contact_at}
            onClose={() => setEditing(false)} onSaved={() => { setEditing(false); setVersion(v => v + 1); }} />}
    </section>;
}

export default function RecruitmentPrivacyView({ orgId }: { orgId: string }) {
    const [kind, setKind] = useState<'consent' | 'retention'>('consent');
    const [month, setMonth] = useState(() => indiaDay(new Date()).slice(0, 7));
    const [page, setPage] = useState(1);
    const [version, setVersion] = useState(0);
    const [queue, setQueue] = useState<Queue | null>(null);
    const [policy, setPolicy] = useState<RetentionPolicy>({});
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const [review, setReview] = useState<Review | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ policy: RetentionPolicy; queue: Queue }>(endpoint + qs({ orgId, kind, page, month }), { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (res.ok) { setPolicy(res.data.policy); setQueue(res.data.queue); setError(''); } else setError(res.error);
        });
        return () => ctrl.abort();
    }, [orgId, kind, month, page, version]);
    const save = async () => {
        setBusy(true); setError(''); setNotice('');
        const res = await api<{ policy: RetentionPolicy }>(endpoint, { method: 'PATCH', json: { orgId, action: 'policy', policy } });
        setBusy(false);
        if (res.ok) { setPolicy(res.data.policy); setNotice('Retention periods saved.'); } else setError(res.error);
    };
    return <section className={`${CARD} space-y-4 p-4`} aria-label="Recruitment privacy">
        <div className="flex flex-wrap gap-2">
            <button type="button" className={kind === 'consent' ? BTN_PRIMARY : BTN_SECONDARY} onClick={() => { setKind('consent'); setPage(1); setQueue(null); }} disabled={kind === 'consent'}>Consent review</button>
            <button type="button" className={kind === 'retention' ? BTN_PRIMARY : BTN_SECONDARY} onClick={() => { setKind('retention'); setPage(1); setQueue(null); }} disabled={kind === 'retention'}>Retention review</button>
        </div>
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {kind === 'retention' && <>
            <div className={`${WELL} space-y-3 p-3`}>
                <h3 className="font-semibold">Retention periods in days</h3>
                <p className="text-sm text-text-secondary">Leave a status blank until HR sets its period. The monthly review lists inactive records. HR decides whether to keep or archive them.</p>
                <div className="grid gap-2 sm:grid-cols-3">
                    {RECORD_STATUSES.map(status => <label key={status} className="block"><span className={LABEL}>{STATUS_LABELS[status]}</span>
                        <input className={`${INPUT} mt-1 w-full`} type="number" min={1} max={36500} value={policy[status] ?? ''} onChange={e => {
                            const value = e.target.value;
                            setPolicy(current => { const next = { ...current }; if (value) next[status] = Number(value); else delete next[status]; return next; });
                        }} />
                    </label>)}
                </div>
                <button type="button" className={BTN_PRIMARY} disabled={busy || !queue} onClick={() => void save()}>Save retention periods</button>
            </div>
            <label className="block"><span className={LABEL}>Review month</span><input type="month" className={`${INPUT} ml-2`} value={month} onChange={e => {
                if (e.target.value) { setMonth(e.target.value); setPage(1); setQueue(null); }
            }} /></label>
        </>}
        {kind === 'consent' && <p className="text-sm text-text-secondary">Verify a candidate’s recorded basis for reuse or archive their profile.</p>}
        {!queue ? error ? null : <Spinner /> : !queue.rows.length ? <p className="text-sm text-text-secondary">No candidates need review on this page.</p> : <ul className="divide-y divide-border">
            {queue.rows.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span><span className="font-semibold">{row.name}</span> · {kind === 'retention' ? STATUS_LABELS[row.status as keyof typeof STATUS_LABELS] ?? row.status : 'Pending'} · {formatDate(row.at)}</span>
                <button type="button" className={BTN_SECONDARY} onClick={() => setReview({ id: row.id, name: row.name, month: queue.month ?? undefined })}>Review</button>
            </li>)}
        </ul>}
        {queue && (queue.total > 50 || page > 1) && <div className="flex gap-2">
            <button type="button" className={BTN_GHOST} disabled={page === 1} onClick={() => setPage(p => p - 1)}>Previous</button>
            <button type="button" className={BTN_GHOST} disabled={page * 50 >= queue.total} onClick={() => setPage(p => p + 1)}>Next</button>
        </div>}
        {review && <ReviewDialog orgId={orgId} review={review} onClose={() => setReview(null)}
            onSaved={() => { setReview(null); setVersion(v => v + 1); setNotice('Privacy decision recorded.'); }} />}
    </section>;
}
