'use client';

import ScreeningQuestionsDialog from './ScreeningQuestionsDialog';
import { useDraftState } from './useDraftState';
import React, { useEffect, useState } from 'react';
import { ClipboardList, Pencil, Send } from 'lucide-react';
import type { ScreeningView } from '@/backend/lib/candidates/screening';
import type { ApplicationField } from '@/backend/lib/candidates/outreach-settings';
import type { CandidateRecord } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { formatDate } from './format';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, INPUT, LABEL, Spinner, Tag, useUi, WELL } from './ui';

/*
 * The screening screen (owner 2026-11-24, 23 Nov meeting: "on the HR screen the JD and questionnaire should be shown,
 * with a button to record the call"). For each position the candidate is in: the job description, HR's screening
 * questions, and the candidate's answers once they reply to the WhatsApp. The call itself: record it on your phone and
 * upload it just below (option A; a calling service that records on its own comes later).
 */

const STATUS: Record<NonNullable<ScreeningView['screening']>['status'], { label: string; tone: 'info' | 'success' | 'warn' | 'neutral' }> = {
    sending: { label: 'Sending', tone: 'info' }, sent: { label: 'Waiting for answers', tone: 'info' }, failed: { label: 'Not sent', tone: 'warn' },
    answered: { label: 'Ready for review', tone: 'success' }, no_response: { label: 'No response', tone: 'neutral' },
};

export default function ScreeningPanel({ orgId, record, onChanged, currentPositionId, onSendApplication }: {
    orgId: string; record: CandidateRecord; onChanged?: () => void; currentPositionId?: string;
    onSendApplication?: (positionId: string) => void;
}) {
    const { notify } = useUi();
    const [data, setData] = useState<{ candidateId: string; questions: ApplicationField[]; views: ScreeningView[] } | null>(null);
    const [nonce, setNonce] = useState(0);
    const [positionId, setPositionId] = useState('');
    const [busy, setBusy] = useState(false);
    const [editing,setEditing] = useState(false);
    const [showJd, setShowJd] = useState(false);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ questions: ApplicationField[]; views: ScreeningView[] }>(`/api/candidates/screening${qs({ orgId, candidateId: record.candidateId })}`, { signal: ctrl.signal }).then(res => {
            if (!ctrl.signal.aborted && res.ok) setData({ candidateId: record.candidateId, ...res.data });
        });
        return () => ctrl.abort();
    }, [orgId, record.candidateId, nonce]);
    const d = data?.candidateId === record.candidateId ? data : null;
    const views = d?.views.filter(v => v.stage !== 'sourced') ?? [];
    if (!d || !views.length) return null;
    const view = views.find(v => v.positionId === (positionId || currentPositionId)) ?? views[0];
    const active = ['screening_pending','screening'].includes(view.stage ?? '') && !view.review;
    const s = view.screening;
    const send = async () => {
        setBusy(true);
        const res = await api<{ result: { status: string; note: string | null } }>('/api/candidates/screening', { json: { orgId, applicationId: record.id, positionId: view.positionId, action:s && s.status !== "failed" ? "resend" : undefined } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        notify(res.data.result.status === 'sent' ? 'Screening questions sent on WhatsApp' : (res.data.result.note ?? 'Not sent'), res.data.result.status === 'sent' ? 'success' : 'info');
        setNonce(n => n + 1);
        onChanged?.();
    };
    return (
        <section className={`${WELL} space-y-3 px-4 py-3`} aria-label="Screening">
            {editing && <ScreeningQuestionsDialog orgId={orgId} positionId={view.positionId} positionTitle={view.positionTitle} initial={view.editor} onSaved={()=>setNonce(n=>n+1)} onClose={()=>setEditing(false)}/>}
            <div className="flex flex-wrap items-center gap-2">
                <span className="grid size-9 place-items-center rounded-xl bg-primary/15 text-primary"><ClipboardList className="size-5" aria-hidden /></span>
                <h3 className="font-display text-lg font-bold text-text-primary">Screening call</h3>
                {views.length > 1 ? (
                    <select aria-label="Position" value={view.positionId} onChange={e => { setPositionId(e.target.value); setShowJd(false); }} className="h-8 rounded-lg border border-border bg-surface px-2 text-sm">
                        {views.map(v => <option key={v.positionId} value={v.positionId}>{v.positionTitle}</option>)}
                    </select>
                ) : <span className="text-sm text-text-secondary">{view.positionTitle}</span>}
                {view.review ? <Tag tone="success">Screening complete</Tag> : s && <Tag tone={STATUS[s.status].tone}>{STATUS[s.status].label}</Tag>}
                {active && <button type="button" title="Edit questions for this position" aria-label="Edit screening questions" className={BTN_GHOST} onClick={()=>setEditing(true)}><Pencil className="h-4 w-4"/></button>}
                {active && (!s || ['failed','sent','no_response'].includes(s.status)) && <button type="button" onClick={() => void send()} disabled={busy} className={`${BTN_SECONDARY} ml-auto h-8`}>{busy ? <Spinner /> : <Send className="h-3.5 w-3.5" />}{s && s.status !== 'failed' ? 'Resend screening questions' : 'Send screening questions'}</button>}
            </div>
            {s?.error && <p role="alert" className="text-xs text-warning">{s.error}</p>}
            {s?.sentAt && <p className="text-xs text-text-tertiary">Sent {formatDate(s.sentAt)}{s.sentByName ? ` by ${s.sentByName}` : ''}{s.answeredAt ? ` · answered ${formatDate(s.answeredAt)}` : ''}</p>}

            <div>
                <p className={LABEL}>{s?.status === 'answered' ? 'Candidate answers' : 'Screening questions'}</p>
                <ol className="mt-2 grid gap-2 text-sm sm:grid-cols-2">
                    {(view.questions ?? d.questions).map((q, i) => {
                        const a = s?.answers?.[q.id];
                        return (
                            <li key={q.id} className="flex gap-2 rounded-xl border border-border bg-surface p-3">
                                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-bold tabular-nums text-primary">{i + 1}</span>
                                <span className="min-w-0 flex-1"><strong className="block text-text-primary">{q.label}</strong><span className="mt-1 block text-text-secondary">{a === undefined || a === null || a === '' ? 'Not answered' : Array.isArray(a) ? a.join(', ') : String(a)}</span></span>
                            </li>
                        );
                    })}
                </ol>
            </div>
            {view.jd && (
                <div>
                    <button type="button" onClick={() => setShowJd(v => !v)} className={`${BTN_GHOST} h-7 px-0 text-sm`}>{showJd ? 'Hide the job description' : 'Show the job description'}</button>
                    {showJd && <div className="mt-2 max-h-80 space-y-2 overflow-y-auto rounded-xl border border-border bg-surface p-4 text-sm leading-relaxed">{view.jd.split(/\n+/).filter(Boolean).map((line,i) => {
                        const label = /^([^:]{1,35}):\s*(.*)$/.exec(line);
                        return label ? <p key={i}><strong className="text-primary">{label[1]} </strong>{label[2]}</p> : line.length < 50 ? <h4 key={i} className="font-semibold text-primary">{line}</h4> : <p key={i}>{line}</p>;
                    })}</div>}
                </div>
            )}
            <p className="text-xs text-text-secondary">Record the call on your phone (its call recorder), then upload it below: the transcript, sentiment and the facts heard come back here.</p>
            {(active || view.review) && <ScreeningReviewForm key={`${record.id}/${view.positionId}/${view.review?.at ?? ''}`} orgId={orgId} record={record} view={view}
                onSendApplication={onSendApplication} onSaved={() => { setNonce(n => n + 1); onChanged?.(); }} />}
        </section>
    );
}

function ScreeningReviewForm({ orgId, record, view, onSaved, onSendApplication }: {
    orgId: string; record: CandidateRecord; view: ScreeningView; onSaved: () => void; onSendApplication?: (positionId: string) => void;
}) {
    const { notify } = useUi();
    const [note,setNote,clearnote]=useDraftState(`${orgId}:screening:${view.positionId}:${record.id}:note`,view.review?.note ?? '');
    const [busy, setBusy] = useState(false);
    const save = async (event: React.FormEvent) => {
        event.preventDefault();
        setBusy(true);
        const res = await api('/api/candidates/screening', { json: { orgId, applicationId: record.id, positionId: view.positionId,
            action: 'complete_review', note } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        clearnote();
        notify('Screening marked complete.', 'success');
        onSaved();
    };
    return <form onSubmit={event => void save(event)} className="space-y-3 border-t border-border pt-3" aria-label="Recruiter screening review">
        <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">Recruiter screening review</p>
            {view.review ? <Tag tone="success">Completed</Tag> : <Tag tone="warn">Awaiting recruiter review</Tag>}
        </div>
        <label className={`${LABEL} block`}>Screening review note <span className="font-normal text-text-secondary">(optional)</span>
            <textarea className={`${INPUT} mt-1 min-h-20`} maxLength={4000} readOnly={!!view.review} value={note} onChange={e => setNote(e.target.value)} />
        </label>
        {view.review && <p className="text-xs text-text-tertiary">Reviewed {formatDate(view.review.at)}{view.review.byName ? ` by ${view.review.byName}` : ''}</p>}
        <div className="flex flex-wrap gap-2">
            {!view.review && <button type="submit" className={BTN_PRIMARY} disabled={busy}>{busy ? <Spinner /> : null}Mark screening complete</button>}
            {onSendApplication && <button type="button" className={BTN_SECONDARY} onClick={() => onSendApplication(view.positionId)}>
                <Send className="h-4 w-4" aria-hidden />Send job application
            </button>}
        </div>
    </form>;
}
