'use client';

import React, { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import type { HmPosition } from '@/backend/lib/candidates/hiring-manager';
import { api, qs } from '@/frontend/components/candidates/api';
import { formatDate } from '@/frontend/components/candidates/format';
import { BTN_PRIMARY, BTN_SECONDARY, CARD, Dialog, INPUT, LABEL, Tag, WELL } from '@/frontend/components/candidates/ui';

/*
 * Owner 2026-11-24 (product safety): on the Hiring requests page, the candidates for the roles you asked for (or head):
 * where each one stands, the interviews, the panel's scorecards and their assignment. No salary figures and no AI
 * score: HR keeps those, so your view of the candidate stays your own.
 */
const REC: Record<string, string> = { proceed: 'Proceed', hold: 'Hold', reject: 'Reject' };

export default function HiringManagerCandidates({ orgId, refreshVersion = 0 }: { orgId: string; refreshVersion?: number }) {
    const [positions, setPositions] = useState<HmPosition[] | null>(null);
    const [departments, setDepartments] = useState<{ department: string; open: number; waiting: number; onHold: number }[]>([]);
    const [reload, setReload] = useState(0);
    const [review, setReview] = useState<{ positionId: string; candidate: HmPosition['candidates'][number] } | null>(null);
    const [warning, setWarning] = useState('');
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ positions: HmPosition[]; departments?: typeof departments }>(`/api/recruitment/hiring-manager${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (!ctrl.signal.aborted) { setPositions(res.ok ? res.data.positions : []); setDepartments(res.ok ? res.data.departments ?? [] : []); }
        });
        return () => ctrl.abort();
    }, [orgId, reload, refreshVersion]);
    if (!positions?.length && !departments.length) return null;
    return (
        <section className="mt-6 space-y-3" aria-label="Candidates for your roles">
            {!!positions?.length && <div>
                <h2 className="flex items-center gap-2 font-display text-base font-semibold text-text-primary"><Users className="h-4 w-4" aria-hidden />Candidates for your roles</h2>
                <p className="text-xs text-text-secondary">Where each candidate stands, the interviews, the panel&rsquo;s scorecards and their assignment. Salary figures stay with HR.</p>
            </div>}
            {warning && <p role="status" className="rounded-lg bg-warning/15 px-3 py-2 text-sm text-text-primary">{warning}</p>}
            {departments.map(d => <div key={d.department} className={`${CARD} px-4 py-3`}>
                <h2 className="font-semibold">{d.department} hiring</h2>
                <p className="text-sm text-text-secondary">{d.open} approved · {d.waiting} awaiting approval · {d.onHold} on hold</p>
            </div>)}
            {positions?.map(p => (
                <div key={p.id} className={`${CARD} space-y-2 px-4 py-3`}>
                    <p className="text-sm font-semibold text-text-primary">{p.title}<span className="font-normal text-text-secondary">{[p.requisitionNo, p.location].filter(Boolean).map(x => ` · ${x}`).join('')}</span> <Tag tone={p.status === 'open' ? 'info' : 'neutral'}>{p.status === 'open' ? 'Open' : 'Closed'}</Tag></p>
                    {!p.candidates.length && <p className="text-sm text-text-secondary">No candidates in this role yet.</p>}
                    {p.candidates.map(c => (
                        <details key={c.memberId} className={`${WELL} px-3 py-2`}>
                            <summary className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                                <span className="font-semibold text-text-primary">{c.name}</span>
                                <Tag tone="info">{c.stageName}</Tag>
                                <span className="text-xs text-text-secondary">{[c.currentDesignation, c.currentOrganization].filter(Boolean).join(' at ')}{c.totalExpYears != null ? ` · ${c.totalExpYears} yrs` : ''}</span>
                            </summary>
                            <div className="mt-2 space-y-2 text-sm">
                                <p className="text-xs text-text-secondary">{[c.location, c.noticePeriodDays != null ? `${c.noticePeriodDays} days' notice` : null].filter(Boolean).join(' · ')}</p>
                                {c.interviews.map((iv, k) => (
                                    <div key={k}>
                                        <p className="font-medium text-text-primary">{iv.round ?? 'Interview'} · {formatDate(iv.at)} · {iv.status}</p>
                                        {iv.scorecards.map((s, j) => <p key={j} className="text-xs text-text-secondary">{s.panelName ?? 'Panel'}: {s.overall ?? '—'}/5 · {s.recommendation ? REC[s.recommendation] ?? s.recommendation : '—'}{s.comments ? ` · “${s.comments}”` : ''}</p>)}
                                    </div>
                                ))}
                                {c.assignment && (
                                    <p className="text-xs text-text-secondary">Assignment “{c.assignment.title}”: {c.assignment.status === 'submitted' ? `submitted ${c.assignment.submittedAt ? formatDate(c.assignment.submittedAt) : ''}` : 'waiting'}
                                        {c.assignment.submissionLink && <> · <a href={c.assignment.submissionLink} target="_blank" rel="noopener noreferrer" className="text-primary underline">their work</a></>}</p>
                                )}
                                {p.status === 'open' && <button type="button" className={BTN_SECONDARY} onClick={() => setReview({ positionId: p.id, candidate: c })}>Record review</button>}
                            </div>
                        </details>
                    ))}
                </div>
            ))}
            {review && <ManagerReview orgId={orgId} {...review} onClose={() => setReview(null)}
                onSaved={noteMissing => {
                    setWarning(noteMissing ? `${review.candidate.name} moved forward. Screening note hasn’t been saved.` : '');
                    setReview(null);
                    setReload(n => n + 1);
                }} />}
        </section>
    );
}

function ManagerReview({ orgId, positionId, candidate, onClose, onSaved }: {
    orgId: string; positionId: string; candidate: HmPosition['candidates'][number]; onClose: () => void; onSaved: (screeningNoteMissing: boolean) => void;
}) {
    const [decision, setDecision] = useState('feedback');
    const [note, setNote] = useState('');
    const [amount, setAmount] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const propose = decision === 'select' && (candidate.reviewStage ?? candidate.stage) === 'final_select';
    const save = async () => {
        setBusy(true); setError('');
        const res = await api<{ ok: true; screeningNoteMissing: boolean }>('/api/recruitment/hiring-manager', { json: {
            orgId, positionId, memberId: candidate.memberId, expectedStage: candidate.stage, decision, note,
            ...(propose && amount ? { proposedCtc: Number(amount) } : {}),
        } });
        setBusy(false);
        if (res.ok) onSaved(res.data.screeningNoteMissing); else setError(res.error);
    };
    return <Dialog open onClose={() => { if (!busy) onClose(); }} title={`Review ${candidate.name}`} labelId="hiring-manager-review"
        footer={<button type="button" className={BTN_PRIMARY} disabled={busy || decision !== 'select' && !note.trim() || propose && (!amount || Number(amount) <= 0)} onClick={() => void save()}>{propose ? 'Select and move to Pending Approval' : 'Save review'}</button>}>
        <div className="space-y-3">
            <label className="block"><span className={LABEL}>Decision</span>
                <select value={decision} onChange={e => setDecision(e.target.value)} className={`${INPUT} mt-1 w-full`}>
                    <option value="feedback">Record feedback</option>
                    {candidate.canDecide && <><option value="select">Select</option><option value="hold">Hold</option><option value="reject">Reject</option></>}
                </select>
            </label>
            <label className="block"><span className={LABEL}>{decision === 'reject' ? 'Reason' : 'Feedback'}</span>
                <textarea value={note} maxLength={500} onChange={e => setNote(e.target.value)} className={`${INPUT} mt-1 w-full`} rows={3} />
            </label>
            {propose && <label className="block"><span className={LABEL}>Proposed annual CTC (₹, required)</span>
                <input type="number" min={1} value={amount} onChange={e => setAmount(e.target.value)} className={`${INPUT} mt-1 w-full`} />
            </label>}
            {error && <p role="alert" className="text-sm text-error">{error}</p>}
        </div>
    </Dialog>;
}
