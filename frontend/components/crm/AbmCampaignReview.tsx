'use client';

import React from 'react';
import { Loader2, Save, Send, CheckCircle2, Undo2, Play, MessageSquareWarning, ShieldCheck, FileEdit } from 'lucide-react';
import AbmIcpEditor, { IcpSummary, IcpChecks } from '@/frontend/components/crm/AbmIcpEditor';
import {
    sanitizeIcp, defaultIcp, icpBlocked, canEditDraft, REVIEW_LABELS,
    type AbmIcp, type ReviewStatus,
} from '@/frontend/lib/crm/abmIcp';

/**
 * Draft, review, then run.
 *
 * Every campaign starts as a draft. Its ICP is edited here, sent for review,
 * and approved or sent back by a CRM admin who did not write it. The Run
 * button only appears below an approved ICP, because running is what spends
 * Oppora credits and starts messaging real people.
 */

export interface ReviewInfo {
    status: ReviewStatus;
    submitted_by_name: string | null;
    reviewed_by_name: string | null;
    is_author: boolean;
    can_review: boolean;
}

const BADGE: Record<ReviewStatus, string> = {
    draft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
    in_review: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
    changes_requested: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200',
    approved: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
};

export function ReviewBadge({ status }: { status: ReviewStatus }) {
    return <span className={`text-[11px] font-black px-2 py-0.5 rounded ${BADGE[status]}`}>{REVIEW_LABELS[status]}</span>;
}

export default function AbmCampaignReview(props: {
    requestId: string;
    icp: unknown;
    leadSource: string;
    review: ReviewInfo;
    reviewNote: string | null;
    reviewedAt: string | null;
    /** Run status of the request: the Run button shows only while it is queued. */
    runStatus: string;
    onChanged: () => Promise<void> | void;
}) {
    const { requestId, review, runStatus } = props;
    const isCsv = props.leadSource === 'csv';
    const [icp, setIcp] = React.useState<AbmIcp>(() => (props.icp ? sanitizeIcp(props.icp) : isCsv ? sanitizeIcp(null) : defaultIcp()));
    const [dirty, setDirty] = React.useState(false);
    const [busy, setBusy] = React.useState<string | null>(null);
    const [msg, setMsg] = React.useState<{ ok: boolean; text: string } | null>(null);
    const [note, setNote] = React.useState('');

    const editable = canEditDraft(review.status);
    const hasRun = runStatus !== 'queued';

    const call = async (key: string, init: RequestInit, url = `/api/crm/abm/campaigns/${requestId}`) => {
        setBusy(key);
        setMsg(null);
        try {
            const res = await fetch(url, { headers: { 'content-type': 'application/json' }, ...init });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setMsg({ ok: false, text: [body?.error, body?.detail].filter(Boolean).join(': ') || `Failed (${res.status})` });
                return null;
            }
            return body;
        } catch (e) {
            setMsg({ ok: false, text: e instanceof Error ? e.message : 'Request failed' });
            return null;
        } finally {
            setBusy(null);
        }
    };

    const save = async () => {
        const ok = await call('save', { method: 'PATCH', body: JSON.stringify({ action: 'save_draft', icp }) });
        if (ok) { setDirty(false); setMsg({ ok: true, text: 'Draft saved.' }); await props.onChanged(); }
        return Boolean(ok);
    };

    const act = async (action: 'submit' | 'approve' | 'request_changes' | 'reopen') => {
        if (action === 'submit' && dirty && !(await save())) return;
        const ok = await call(action, { method: 'PATCH', body: JSON.stringify({ action, note: note.trim() || undefined }) });
        if (!ok) return;
        setNote('');
        setMsg({
            ok: true,
            text: action === 'submit' ? 'Sent for review. Another CRM admin has to approve it before it can run.'
                : action === 'approve' ? 'Approved. It can be run now.'
                : action === 'request_changes' ? 'Sent back to the author with your note.'
                : 'Back to draft. Edit it and send it for review again.',
        });
        await props.onChanged();
    };

    const run = async () => {
        const body = await call('run', { method: 'POST' }, `/api/crm/abm/campaigns/${requestId}/run`);
        if (body) {
            setMsg({ ok: true, text: `Imported ${body.imported ?? 0} of ${body.leads_sent ?? 0} into ABM. Their 8-day sequence has started.` });
            await props.onChanged();
        }
    };

    const btn = 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black disabled:opacity-50 transition-all';

    return (
        <section className="rounded-2xl border border-border bg-surface overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex flex-wrap items-center gap-3">
                <div className="mr-auto min-w-0">
                    <div className="flex items-center gap-2">
                        <h2 className="text-sm font-black text-text-primary">Ideal customer profile and review</h2>
                        <ReviewBadge status={review.status} />
                    </div>
                    <p className="text-xs text-text-secondary mt-0.5">
                        {review.status === 'approved'
                            ? `Approved${review.reviewed_by_name ? ` by ${review.reviewed_by_name}` : ''}${props.reviewedAt ? ` on ${new Date(props.reviewedAt).toLocaleDateString()}` : ''}.`
                            : review.status === 'in_review'
                                ? `Sent for review${review.submitted_by_name ? ` by ${review.submitted_by_name}` : ''}. A CRM admin other than the author approves it.`
                                : 'A draft. Nothing runs, and no credits are spent, until another CRM admin approves it.'}
                    </p>
                </div>
            </div>

            <div className="p-5 space-y-5">
                {review.status === 'changes_requested' && props.reviewNote && (
                    <div className="rounded-xl border border-rose-300/60 bg-rose-50 dark:bg-rose-950/20 p-3.5 flex gap-2.5">
                        <MessageSquareWarning className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                        <div className="text-xs text-text-primary">
                            <p className="font-black">{review.reviewed_by_name || 'The reviewer'} asked for changes</p>
                            <p className="mt-1 whitespace-pre-wrap">{props.reviewNote}</p>
                        </div>
                    </div>
                )}
                {review.status === 'approved' && props.reviewNote && (
                    <p className="text-xs text-text-primary"><span className="font-black">Reviewer&rsquo;s note:</span> {props.reviewNote}</p>
                )}

                {isCsv && (
                    <p className="text-xs text-text-primary rounded-xl border border-border bg-surface-elevated p-3">
                        This campaign uses an uploaded list, so the ICP does not change who is contacted. Fill it in anyway so the reviewer can check the list matches it.
                    </p>
                )}

                {!props.icp && !editable ? (
                    <p className="text-xs text-text-primary rounded-xl border border-border bg-surface-elevated p-3">
                        This campaign was created before ICPs and reviews existed, so it has no ICP on record.
                        {!isCsv && ' Its search used the old filter: decision makers in Mumbai.'}
                    </p>
                ) : editable ? (
                    <>
                        <AbmIcpEditor value={icp} onChange={(v) => { setIcp(v); setDirty(true); }} />
                        <div className="flex flex-wrap items-center gap-2">
                            <button type="button" onClick={save} disabled={busy !== null || !dirty}
                                className={`${btn} border border-border bg-surface text-text-primary hover:bg-surface-elevated`}>
                                {busy === 'save' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                                Save draft
                            </button>
                            <button type="button" onClick={() => act('submit')} disabled={busy !== null || (!isCsv && icpBlocked(icp))}
                                title={!isCsv && icpBlocked(icp) ? 'Fix the "Must fix" items first' : 'Send it to another CRM admin to approve'}
                                className={`${btn} bg-gradient-to-r from-violet-500 to-indigo-600 text-white shadow-md shadow-violet-500/25 hover:from-violet-600 hover:to-indigo-700`}>
                                {busy === 'submit' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                                Send for review
                            </button>
                            {dirty && <span className="text-xs text-amber-700 dark:text-amber-300 font-bold">Unsaved changes</span>}
                        </div>
                    </>
                ) : (
                    <>
                        <IcpSummary icp={icp} />
                        <div className="rounded-xl border border-border bg-surface-elevated p-4">
                            <p className="text-[11px] font-black uppercase tracking-wider text-text-secondary mb-2">ICP check</p>
                            <IcpChecks icp={icp} />
                        </div>
                    </>
                )}

                {review.status === 'in_review' && review.can_review && (
                    <div className="rounded-xl border border-amber-300/60 bg-amber-50/60 dark:bg-amber-950/10 p-4 space-y-3">
                        <p className="flex items-center gap-2 text-xs font-black text-text-primary"><ShieldCheck className="w-4 h-4 text-amber-600" /> Your review</p>
                        <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000}
                            placeholder="What should change? Required to send it back, optional to approve."
                            className="w-full px-3 py-2 text-sm rounded-xl bg-surface border border-border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/30" />
                        <div className="flex flex-wrap gap-2">
                            <button type="button" onClick={() => act('approve')} disabled={busy !== null || (!isCsv && icpBlocked(icp))}
                                className={`${btn} bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-500/25`}>
                                {busy === 'approve' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                                Approve
                            </button>
                            <button type="button" onClick={() => act('request_changes')} disabled={busy !== null || !note.trim()}
                                title={!note.trim() ? 'Write what should change first' : undefined}
                                className={`${btn} border border-rose-300 bg-surface text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/20`}>
                                {busy === 'request_changes' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileEdit className="w-3.5 h-3.5" />}
                                Send back with changes
                            </button>
                        </div>
                    </div>
                )}

                {review.status === 'in_review' && review.is_author && (
                    <p className="text-xs text-text-primary">Waiting for another CRM admin to review it. You cannot approve your own draft.</p>
                )}

                {!hasRun && (review.status === 'in_review' || review.status === 'approved') && (
                    <button type="button" onClick={() => act('reopen')} disabled={busy !== null}
                        className="inline-flex items-center gap-1.5 text-xs font-bold text-text-secondary hover:text-text-primary">
                        {busy === 'reopen' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Undo2 className="w-3.5 h-3.5" />}
                        Take it back to edit{review.status === 'approved' ? ' (it will need approving again)' : ''}
                    </button>
                )}

                {review.status === 'approved' && runStatus === 'queued' && (
                    <div className="rounded-xl border border-emerald-300/60 bg-emerald-50/60 dark:bg-emerald-950/10 p-4 flex flex-wrap items-center gap-3">
                        <p className="text-xs text-text-primary mr-auto">
                            {isCsv
                                ? 'Approved. Running imports the uploaded people into ABM and starts their 8-day sequence.'
                                : 'Approved. Running searches Oppora with this ICP (spends credits), imports the people into ABM, and starts their 8-day sequence, LinkedIn invites included.'}
                        </p>
                        <button type="button" onClick={run} disabled={busy !== null}
                            className={`${btn} bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-500/25 px-5 py-2.5 text-sm`}>
                            {busy === 'run' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                            {busy === 'run' ? 'Running…' : 'Run campaign'}
                        </button>
                    </div>
                )}

                {msg && <p className={`text-xs font-bold ${msg.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'}`}>{msg.text}</p>}
            </div>
        </section>
    );
}
