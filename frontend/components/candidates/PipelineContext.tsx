'use client';

import React, { useEffect, useState } from 'react';
import { Briefcase, Check, CircleHelp, Info, Star, X } from 'lucide-react';
import { positionFit, type FitVerdict } from '@/backend/lib/candidates/position-fit';
import { boardColumns, CANDIDATE_APPROVAL_STAGES, canManuallyMoveStage, findStage, connectedMove, nextChoices, reasonNeeded, rejectStageFor, stageGroups, unlistedStage, withReason, type StageDef } from '@/backend/lib/candidates/stage-list';
import type { CandidateRecord, Interview, Position, PositionMember, Stage, StageNotification } from '@/backend/lib/candidates/types';
import { workflowStages } from '@/backend/lib/candidates/pipeline-workflow';
import { useWorkflowBoard } from './PipelineWorkflows';
import { api, qs } from './api';
import { formatDate } from './format';
import { ReadMore } from './CandidateOverview';
import { ScheduleInterviewForm } from './InterviewScheduler';
import { OutreachBody } from './OutreachPanel';
import { BTN_DANGER_FILLED, REMARK_MAX } from './Remarks';
import { StageChip, StageOptions, useRejectionReasons, useStages } from './stage-ui';
import { Dialog, BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, CARD, INPUT, Spinner, Tag, useUi, WELL } from './ui';

/*
 * The candidate's panel opened from the Pipeline tab (owner 2026-11-17). The panel knows the position it was opened
 * from: a strip at the top shows the stage there and moves it, with the quick actions a recruiter uses at each step
 * (schedule an interview, shortlist, reject, write a round's feedback, remove from the position), and arrows walk
 * through the people the panel was opened among. Every action is one click on a named button and lands in the
 * history, filed under the position.
 * Owner 2026-11-19: the stages are HR's list (Configurations); the quick buttons are "Next round" (the next column's
 * first status) and "Reject" (this round's rejected status).
 */

export interface PipelineContext {
    position: Position;
    stages?: StageDef[];
    workflowRounds?: string[];
    member: PositionMember;
    /** 1-based place among the people the panel walks through, and how many there are. */
    index: number;
    total: number;
    /** "Screening", or "this position" from the table. */
    scopeLabel: string;
    onPrev: (() => void) | null;
    onNext: (() => void) | null;
    /** The stage changed (or a note was saved): the board refetches. */
    onMoved: () => void;
    /** The person left the position. */
    onRemoved: () => void;
}

function moveStage(orgId: string, { position, member }: PipelineContext, stage: Stage, why: string | null) {
    return api<{ member: PositionMember; notification?: StageNotification | null; screening?: { status: string; note: string | null } | null }>(`/api/candidates/positions/${encodeURIComponent(position.id)}/members/${encodeURIComponent(member.id)}`, { method: 'PATCH', json: { orgId, stage, expectedStage: member.stage, ...(why ? { remark: why } : {}) } });
}

export function MoveToCallsDialog({ orgId, ctx, name, onCancel, onMoved }: {
    orgId: string; ctx: PipelineContext; name: string; onCancel: () => void; onMoved: () => void;
}) {
    const { notify, reportError } = useUi();
    const list = useStages(orgId);
    const board = useWorkflowBoard(orgId, ctx.stages ? undefined : ctx.position.id, 0, 0);
    const applied = board?.data?.applied;
    const stages = ctx.stages ?? (board?.data && list ? applied ? workflowStages(applied.steps, list.stages) : list.stages : []);
    const choices = nextChoices(stages, ctx.member.stage);
    const [selected, select] = useState('');
    const target = choices.find(s => s.key === selected) ?? choices[0];
    const [remark, setRemark] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const required = target && (target.needsRemark || reasonNeeded(stages, ctx.member.stage, target.key) === 'back');
    const move = async () => {
        if (busy || !target || (required && !remark.trim())) return;
        setBusy(true);
        setError('');
        const res = await moveStage(orgId, ctx, target.key, remark.trim() || null);
        if (!res.ok) {
            setBusy(false);
            setError(res.error);
            if (res.noAccess) reportError(res);
            return;
        }
        if (res.data.screening?.note) notify(res.data.screening.note, 'error');
        onMoved();
    };
    return <Dialog open labelId="move-for-calls" title={target ? 'Move to ' + target.name + '?' : 'Open Calls'}
        onClose={() => { if (!busy) onCancel(); }}
        footer={<>
            <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={onCancel}>Cancel</button>
            {target && <button type="button" className={BTN_PRIMARY} disabled={busy || (required && !remark.trim())} onClick={move}>
                {busy ? <Spinner /> : null}Move &amp; Open Calls
            </button>}
        </>}>
        {target ? <div className="space-y-4 text-sm">
            <p className="leading-6 text-text-secondary"><strong className="text-text-primary">{name}</strong> is in {findStage(stages, ctx.member.stage)?.name ?? 'Sourced'} for {ctx.position.title}. Move this candidate to {target.name} to open Calls.</p>
            {choices.length > 1 && <label className="block font-medium">Next stage
                <select className={INPUT+' mt-1'} value={target.key} disabled={busy} onChange={e=>{select(e.target.value);setError('');}}>
                    {choices.map(s=><option key={s.key} value={s.key}>{s.name}</option>)}
                </select>
            </label>}
            {required && <label className="block font-medium">Remark (required)
                <textarea rows={3} maxLength={REMARK_MAX} className={INPUT+' mt-1'} disabled={busy} value={remark} onChange={e=>setRemark(e.target.value)}/>
            </label>}
            {error && <p role="alert" className="text-error">{error}</p>}
        </div> : <p role="status">{board?.error || (!stages.length ? 'Loading hiring stages…' : 'No next stage is available. Check the hiring workflow for this position.')}</p>}
    </Dialog>;
}

const daysSince = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));

type Form = null | { kind: 'move'; stage: Stage } | { kind: 'interview' } | { kind: 'feedback' } | { kind: 'remove' } | { kind: 'told'; stage: Stage; notification: StageNotification };

const RECOMMENDATIONS = [['move_ahead', 'Move ahead'], ['hold', 'Hold'], ['reject', 'Reject']] as const;

/**
 * The strip at the top of the panel, and the one form it has open at a time. `onHistory`: an entry was written (the
 * Activity tab refetches). The panel itself shows `ctx`'s previous / next and `member.score` (owner 2026-11-25).
 */
export function PipelineStrip({ orgId, record, ctx, onHistory, tab }: {
    orgId: string; record: CandidateRecord; ctx: PipelineContext; onHistory: () => void;
    /** The panel's tab: switching to another closes the open form (owner 2026-11-20). */
    tab?: string;
}) {
    const { notify, reportError } = useUi();
    const { position, member } = ctx;
    const stageList = useStages(orgId);
    const stages = ctx.stages ?? stageList?.stages ?? [];
    const rejectionReasons = useRejectionReasons(orgId);
    const [reason, setReason] = useState('');
    const here: StageDef = findStage(stages, member.stage) ?? unlistedStage(member.stage);
    const stageOf = (key: Stage): StageDef => findStage(stages, key) ?? unlistedStage(key);
    const choices = nextChoices(stages, member.stage);
    const reject = rejectStageFor(stages, member.stage);
    const [form, setForm] = useState<Form>(null);
    // Owner 2026-11-20: "when i clicked on some other tab, the add feedback form did not close"
    const [seenTab, setSeenTab] = useState(tab);
    if (tab !== seenTab) { setSeenTab(tab); setForm(null); }
    const [busy, setBusy] = useState(false);
    const [remark, setRemark] = useState('');
    const open = (next: Form) => { setRemark(''); setReason(''); setForm(f => (f && next && f.kind === next.kind && (f.kind !== 'move' || (next.kind === 'move' && f.stage === next.stage)) ? null : next)); };
    const first = record.fullName.split(' ')[0];
    const days = daysSince(member.stageChangedAt);

    const saveMove = async (stage: Stage) => {
        const target = stageOf(stage);
        // Owner 2026-11-21 (spec): a rejection takes a reason from HR's list; a move back a round needs a remark.
        const need = reasonNeeded(stages, member.stage, stage);
        if (need === 'reject' && !reason) return;
        const why = need === 'reject' ? withReason(reason, remark) : remark.trim() || null;
        if ((target.needsRemark || need === 'back') && !why) return;
        setBusy(true);
        const res = await moveStage(orgId, ctx, stage, why);
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        if (res.data.screening?.note) notify(res.data.screening.note, 'error');
        else notify(`${record.fullName} → ${target.name}`, 'success');
        onHistory();
        ctx.onMoved();
        setForm(res.data.notification && !record.blacklisted ? { kind: 'told', stage, notification: res.data.notification } : null);
    };
    const remove = async () => {
        setBusy(true);
        const res = await api<{ ok: true }>(`/api/candidates/positions/${encodeURIComponent(position.id)}/members/${encodeURIComponent(member.id)}`, { method: 'DELETE', json: { orgId, ...(remark.trim() ? { remark: remark.trim() } : {}) } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        notify(`${record.fullName} removed from ${position.title}`, 'success');
        setForm(null);
        onHistory();
        ctx.onRemoved();
    };

    const quick = (label: string, next: Form, extra = '') => (
        <button type="button" onClick={() => open(next)} aria-expanded={!!form && !!next && form.kind === next.kind && (form.kind !== 'move' || (next.kind === 'move' && form.stage === next.stage))}
            className={`${BTN_SECONDARY} h-8 rounded-lg px-2.5 text-xs ${extra}`}>{label}</button>
    );

    return (
        // Owner 2026-11-25 (reference layout): the strip is the "Hiring process" card: where the person is, the stepper of
        // the board's columns, and "Move stage" at the top right. Previous / next sit at the top of the panel, and the
        // ratings in the panel's "Candidate score" card.
        <section aria-labelledby="pipe-hiring-title" className={`${CARD} px-4 py-4`}>
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1">
                    <h3 id="pipe-hiring-title" className="text-sm font-semibold text-text-primary">Hiring process</h3>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
                        <span className="min-w-0 truncate font-semibold text-text-primary" title={position.title}>{position.title}{position.location ? <span className="font-normal text-text-secondary"> · {position.location}</span> : null}</span>
                        <StageChip stage={here} />
                        <span title={`Since ${formatDate(member.stageChangedAt)}`}>{days} {days === 1 ? 'day' : 'days'} in this stage{member.stageChangedByName ? ` · moved by ${member.stageChangedByName}` : ''}</span>
                    </p>
                </div>
                <label htmlFor="pipe-move" className="sr-only">Move stage</label>
                <select id="pipe-move" value="" disabled={busy} onChange={e => { if (e.target.value) open({ kind: 'move', stage: e.target.value as Stage }); }}
                    className="h-9 shrink-0 cursor-pointer rounded-xl border border-primary bg-surface px-3 text-[13px] font-bold text-text-primary outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60">
                    <option value="">Move stage…</option>
                    <StageOptions groups={stageGroups(stages).map(g => ({ ...g, stages: g.stages.filter(x => x.key !== member.stage && connectedMove(stages,member.stage,x.key) && canManuallyMoveStage(member.stage, x.key)) })).filter(g => g.stages.length)} />
                </select>
            </div>
            {member.remark && <p className="mt-1.5 text-xs italic text-text-secondary">“{member.remark}”</p>}

            {/* Owner 2026-11-25: where the person is in the hiring process (the board's columns), filled up to here. */}
            {(() => {
                const cols = boardColumns(stages, x => x.key === member.stage);
                const at = cols.findIndex(c => c.stages.some(x => x.key === member.stage));
                const rejected = here.kind === 'rejected';
                return cols.length > 1 && at >= 0 ? (
                    <ol aria-label="Hiring process stages" className="mt-3.5 flex gap-x-1.5">
                        {cols.map((c, i) => (
                            <li key={c.name} aria-current={i === at ? 'step' : undefined} className="min-w-0 flex-1">
                                <span aria-hidden className={`block h-2 rounded-full ${i < at ? 'bg-primary' : i === at ? (rejected ? 'bg-error' : 'bg-primary') : 'bg-muted'}`} />
                                <span className={`mt-1.5 block truncate text-xs ${i === at ? 'font-semibold text-text-primary' : i < at ? 'text-text-secondary' : 'text-text-tertiary'}`} title={c.name}>{c.name}{i === at && rejected ? ' (rejected)' : ''}</span>
                            </li>
                        ))}
                    </ol>
                ) : null;
            })()}

            <div className="mt-3.5 flex flex-wrap items-center gap-1.5 border-t border-border-subtle pt-3">
                {quick('Schedule interview', { kind: 'interview' })}
                {choices.map(s => <React.Fragment key={s.key}>{quick(`Next: ${s.name}`, { kind: 'move', stage: s.key })}</React.Fragment>)}
                {reject && reject.key !== member.stage && quick(`Reject${reject.name.toLowerCase() === 'rejected' ? '' : ` (${reject.name})`}`, { kind: 'move', stage: reject.key })}
                {quick('Add feedback', { kind: 'feedback' })}
                <button type="button" onClick={() => open({ kind: 'remove' })} aria-expanded={form?.kind === 'remove'} className="ml-auto inline-flex h-8 items-center rounded-lg px-2.5 text-xs font-semibold text-error hover:bg-error/[.08]">Remove from position</button>
            </div>

            {form?.kind === 'move' && (
                <div className={`${WELL} mt-3 px-3 py-3`}>
                    <p className="text-sm font-semibold text-text-primary">Move {first} to {stageOf(form.stage).name}</p>
                    {reasonNeeded(stages, member.stage, form.stage) === 'reject' && (
                        <>
                            <label htmlFor="pipe-move-reason" className="mt-2 block text-xs font-medium text-text-secondary">Reason <span className="text-error">*</span></label>
                            <select id="pipe-move-reason" value={reason} onChange={e => setReason(e.target.value)} className={`${INPUT} mt-1`}>
                                <option value="">Pick a reason…</option>
                                {rejectionReasons.map(r => <option key={r} value={r}>{r}</option>)}
                            </select>
                        </>
                    )}
                    <label htmlFor="pipe-move-remark" className="mt-2 block text-xs font-medium text-text-secondary">{reasonNeeded(stages, member.stage, form.stage) === 'reject' ? 'Note' : 'Remark'} {stageOf(form.stage).needsRemark || reasonNeeded(stages, member.stage, form.stage) === 'back' ? <span className="text-error">*</span> : '(optional)'}</label>
                    <textarea rows={4} id="pipe-move-remark" value={remark} onChange={e => setRemark(e.target.value)} maxLength={REMARK_MAX} autoFocus
                        placeholder={stageOf(form.stage).kind === 'rejected' ? 'Why, in one line (kept in the history, not sent)' : 'Why, if it helps the next person'} className={`${INPUT} mt-1`}
                        onKeyDown={e => { if (e.key === 'Enter') void saveMove(form.stage); }} />
                    <div className="mt-2.5 flex justify-end gap-x-2">
                        <button type="button" onClick={() => setForm(null)} disabled={busy} className={BTN_GHOST}>Cancel</button>
                        <button type="button" onClick={() => void saveMove(form.stage)} disabled={busy || ((stageOf(form.stage).needsRemark || reasonNeeded(stages, member.stage, form.stage) === 'back') && !remark.trim()) || (reasonNeeded(stages, member.stage, form.stage) === 'reject' && !reason)} className={stageOf(form.stage).kind === 'rejected' ? BTN_DANGER_FILLED : BTN_PRIMARY}>{busy && <Spinner />}Move to {stageOf(form.stage).name}</button>
                    </div>
                </div>
            )}

            {form?.kind === 'told' && (
                <div className={`${WELL} @container mt-3 px-3 py-3`}>
                    <p className="mb-2 text-sm font-semibold text-text-primary">{first} is now {stageOf(form.stage).name}. Notify {first}?</p>
                    <OutreachBody orgId={orgId} record={record} positionId={position.id} stage={stageOf(form.stage)} notification={form.notification}
                        onSent={() => { setForm(null); onHistory(); ctx.onMoved(); }} onSkip={() => setForm(null)} />
                </div>
            )}

            {form?.kind === 'interview' && (
                <ScheduleInterviewForm orgId={orgId} record={record} position={position} member={member} stages={stages} workflowRounds={ctx.workflowRounds} onCancel={() => setForm(null)}
                    onSaved={(moved) => {
                        onHistory();
                        ctx.onMoved();
                        const message = moved ? `Interview scheduled · ${first} moved to ${moved}.` : 'Interview scheduled.';
                        notify(message, 'success');
                    }} />
            )}

            {form?.kind === 'feedback' && (
                <FeedbackForm orgId={orgId} record={record} position={position} stages={stages} onCancel={() => setForm(null)}
                    onSaved={() => { setForm(null); onHistory(); notify('Feedback saved', 'success'); }} />
            )}

            {form?.kind === 'remove' && (
                <div className={`${WELL} mt-3 px-3 py-3 ring-1 ring-inset ring-error/30`}>
                    <p className="text-sm font-semibold text-text-primary">Remove {first} from {position.title}?</p>
                    <p className="mt-0.5 text-xs text-text-secondary">The record stays in the database and in searches; the history keeps that {first} was here.</p>
                    <textarea rows={4} value={remark} onChange={e => setRemark(e.target.value)} maxLength={REMARK_MAX} placeholder="Why (optional)" aria-label="Why (optional)" className={`${INPUT} mt-2`} />
                    <div className="mt-2.5 flex justify-end gap-x-2">
                        <button type="button" onClick={() => setForm(null)} disabled={busy} className={BTN_GHOST}>Keep</button>
                        <button type="button" onClick={() => void remove()} disabled={busy} className={BTN_DANGER_FILLED}>{busy && <Spinner />}Remove</button>
                    </div>
                </div>
            )}
        </section>
    );
}

/** One round's feedback: the round, a 1–5 rating, a recommendation and the notes. */
function FeedbackForm({ orgId, record, position, stages, onCancel, onSaved }: { orgId: string; record: CandidateRecord; position: Position; stages: StageDef[]; onCancel: () => void; onSaved: () => void }) {
    const { notify, reportError } = useUi();
    const [round, setRound] = useState('');
    const [interviewRounds, setInterviewRounds] = useState<string[] | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ interviews: Interview[] }>(`/api/candidates/interviews${qs({ orgId, candidateId: record.candidateId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            setInterviewRounds(res.ok ? res.data.interviews.filter(i => i.positionId === position.id && i.status !== 'cancelled' && i.status !== 'no_show').map(i => i.round || 'Interview') : []);
        });
        return () => ctrl.abort();
    }, [orgId, record.candidateId, position.id]);
    const configured = stages.filter(stage => stage.kind === 'progress' && !stage.hidden && stage.column && !['sourced', 'offer', 'joined', ...CANDIDATE_APPROVAL_STAGES].includes(stage.key))
        .map(stage => stage.column!.split(' · ')[0].trim().slice(0, 60));
    const rounds = [...new Set([...(interviewRounds ?? []), ...configured])];
    const [rating, setRating] = useState(0);
    const [recommendation, setRecommendation] = useState<(typeof RECOMMENDATIONS)[number][0] | null>(null);
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const ready = round.trim() && rating > 0 && recommendation && note.trim();
    const save = async () => {
        if (!ready) return;
        setBusy(true);
        const res = await api<{ actions: unknown[] }>(`/api/candidates/${encodeURIComponent(record.id)}/actions`, {
            json: { orgId, note: { kind: 'feedback', positionId: position.id, round: round.trim(), rating, recommendation, note: note.trim() } },
        });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        onSaved();
    };
    return (
        <div className={`${WELL} mt-3 px-3 py-3`}>
            <p className="text-sm font-semibold text-text-primary">Interview feedback</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                <label className="block text-xs font-medium text-text-secondary">Interview round
                    <select value={round} onChange={e => setRound(e.target.value)} className={`${INPUT} mt-1`} required>
                        <option value="">{interviewRounds === null ? 'Loading interview rounds…' : 'Choose the round'}</option>
                        {rounds.map(name => <option key={name}>{name}</option>)}
                        {interviewRounds !== null && !rounds.length && <option>Interview</option>}
                    </select>
                </label>
                <div className="text-xs font-medium text-text-secondary">
                    <span id="pipe-fb-rating">Rating</span>
                    <div role="radiogroup" aria-labelledby="pipe-fb-rating" className="mt-1 flex h-11 items-center gap-x-0.5">
                        {[1, 2, 3, 4, 5].map(n => (
                            <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} of 5`} onClick={() => setRating(n)} className="rounded-md p-1 hover:bg-surface-elevated">
                                <Star className={`h-5 w-5 ${n <= rating ? 'fill-amber-400 text-amber-500' : 'text-text-tertiary'}`} />
                            </button>
                        ))}
                    </div>
                </div>
            </div>
            <div role="radiogroup" aria-label="Recommendation" className="mt-2 flex flex-wrap gap-1.5">
                {RECOMMENDATIONS.map(([id, label]) => (
                    <button key={id} type="button" role="radio" aria-checked={recommendation === id} onClick={() => setRecommendation(id)}
                        className={`${BTN_SECONDARY} h-8 rounded-lg px-3 text-xs ${recommendation === id ? (id === 'reject' ? 'ring-[1.5px] ring-inset ring-error' : 'ring-[1.5px] ring-inset ring-primary') : ''}`}>{label}</button>
                ))}
            </div>
            <label htmlFor="pipe-fb-note" className="mt-2 block text-xs font-medium text-text-secondary">Feedback <span className="text-error">*</span></label>
            <textarea id="pipe-fb-note" rows={3} value={note} onChange={e => setNote(e.target.value)} maxLength={REMARK_MAX} placeholder="Strengths, gaps, what the next round should check"
                className={`${INPUT} mt-1 h-auto min-h-[72px] resize-y py-2 leading-relaxed`} />
            <p className="mt-1.5 text-xs text-text-tertiary">Appears with the candidate’s remarks and in Activity.</p>
            <div className="mt-2.5 flex justify-end gap-x-2">
                <button type="button" onClick={onCancel} disabled={busy} className={BTN_GHOST}>Cancel</button>
                <button type="button" onClick={() => void save()} disabled={busy || !ready} className={BTN_PRIMARY}>{busy && <Spinner />}Save feedback</button>
            </div>
        </div>
    );
}

const VERDICT_ICON: Record<FitVerdict, React.ReactNode> = {
    meets: <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-success/15 text-green-800"><Check className="h-3 w-3" /></span>,
    off: <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-warning/15 text-amber-800"><X className="h-3 w-3" /></span>,
    unknown: <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-surface-elevated text-text-tertiary"><CircleHelp className="h-3 w-3" /></span>,
};
const VERDICT_WORD: Record<FitVerdict, string> = { meets: 'Meets', off: 'Doesn’t meet', unknown: 'Not recorded' };
const VERDICT_TONE = { meets: 'success', off: 'warn', unknown: 'neutral' } as const;

/** How the person compares with the position: experience, notice, expected pay, location; must-haves to check. */
export function PositionFitCard({ record, position }: { record: CandidateRecord; position: Position }) {
    const fit = positionFit(record, position);
    const missing = fit.checks.length - fit.known;
    const preferredLocations = record.extras?.preferredLocations?.join(', ');
    return (
        <section className={`${CARD} @container space-y-3 px-4 py-4 @lg:px-5`} aria-label={`Job fit for ${position.title}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span className="rounded-xl bg-primary/10 p-2.5 text-primary"><Briefcase className="h-5 w-5" aria-hidden /></span>
                    <div className="min-w-0">
                        <h3 className="text-base font-semibold">Job fit</h3>
                        <div className="text-sm text-text-secondary"><ReadMore label="position title" text={position.title} /></div>
                    </div>
                </div>
                <div className="flex shrink-0 flex-wrap gap-1.5">
                    {fit.known > 0 && <Tag tone={fit.met === fit.known && !missing ? 'success' : 'info'}>{fit.met} of {fit.known} checked requirements met</Tag>}
                    {missing > 0 && <Tag>{missing} not recorded</Tag>}
                </div>
            </div>
            {fit.checks.length === 0 ? (
                <p className="text-sm text-text-secondary">Set experience, notice period, salary budget, or location on this job to compare.</p>
            ) : (
                <ul className="divide-y divide-border-subtle border-y border-border-subtle">
                    {fit.checks.map(c => (
                        <li key={c.key} className="grid grid-cols-2 items-start gap-x-3 gap-y-2 py-3 text-sm @lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
                            <p className="flex min-w-0 items-center gap-1.5 font-semibold"><span aria-hidden>{VERDICT_ICON[c.verdict]}</span>{c.label}</p>
                            <div className="order-2 justify-self-end @lg:order-4"><Tag tone={VERDICT_TONE[c.verdict]}>{VERDICT_WORD[c.verdict]}</Tag></div>
                            <div className="order-3 min-w-0 @lg:order-2">
                                <p className="text-xs text-text-secondary">{c.key === 'salary' ? 'Job budget' : 'Job requirement'}</p>
                                <ReadMore label={`${c.label} requirement`} text={c.requirement} />
                            </div>
                            <div className="order-4 min-w-0 @lg:order-3">
                                <p className="text-xs text-text-secondary">{c.key === 'location' ? 'Candidate’s current city' : 'Candidate'}</p>
                                <ReadMore label={`${c.label} on the candidate profile`} text={c.candidate ?? 'Not recorded'} />
                                {c.key === 'location' && preferredLocations && <div className="mt-1 text-xs text-text-secondary">
                                    <p className="font-medium">Preferred locations</p>
                                    <ReadMore label="preferred locations for job fit" text={preferredLocations} />
                                </div>}
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {(fit.mustHaves.length > 0 || fit.education) && (
                <div className="flex items-start gap-2 rounded-xl bg-primary/8 px-3 py-3 text-sm">
                    <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                    <div className="min-w-0 space-y-1">
                        <p className="font-semibold">Verify in résumé</p>
                        <p className="text-xs text-text-secondary">Review these job requirements manually.</p>
                        {fit.mustHaves.length > 0 && <ReadMore label="skills to verify in the résumé" text={fit.mustHaves.join(' · ')} />}
                        {fit.education && <ReadMore label="education to verify in the résumé" text={`Education: ${fit.education}`} />}
                    </div>
                </div>
            )}
        </section>
    );
}
