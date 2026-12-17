'use client';

import React, { useEffect, useState } from 'react';
import { Bookmark, Trash2 } from 'lucide-react';
import type { AuditEntry } from '@/backend/lib/candidates/audit';
import type { MessageEntry } from '@/backend/lib/candidates/messages';
import type { SearchFilters } from '@/backend/lib/candidates/filters';
import type { SavedSearch } from '@/backend/lib/candidates/privacy';
import { ARCHIVE_ERASURE_BATCH, type ArchiveErasureResult, type CandidateRecord, type Position } from '@/backend/lib/candidates/types';
import { api, qs, type ApiResult } from './api';
import { formatDate } from './format';
import { BTN_DANGER_FILLED } from './Remarks';
import { BTN_GHOST, CARD, Dialog, INPUT, LABEL, Spinner, useUi } from './ui';

/*
 * Product safety (owner 2026-11-24): saved searches, "remove this person's data" on a request, and the audit log.
 */

/** A recruiter's own named searches: save the current filters, or load one. */
export function SavedSearches({ orgId, filters, onLoad }: { orgId: string; filters: SearchFilters; onLoad: (f: SearchFilters) => void }) {
    const { notify } = useUi();
    const [list, setList] = useState<SavedSearch[]>([]);
    const [nonce, setNonce] = useState(0);
    const [naming, setNaming] = useState<string | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ searches: SavedSearch[] }>(`/api/candidates/saved-searches${qs({ orgId })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted && res.ok) setList(res.data.searches); });
        return () => ctrl.abort();
    }, [orgId, nonce]);
    const save = async () => {
        if (!naming?.trim()) return;
        const res = await api<{ search: SavedSearch }>('/api/candidates/saved-searches', { json: { orgId, name: naming, filters } });
        if (!res.ok) { notify(res.error, 'error'); return; }
        notify(`Saved "${res.data.search.name}"`, 'success');
        setNaming(null);
        setNonce(n => n + 1);
    };
    const remove = async (id: string) => {
        const res = await api<{ ok: true }>('/api/candidates/saved-searches', { method: 'DELETE', json: { orgId, id } });
        if (!res.ok) { notify(res.error, 'error'); return; }
        setNonce(n => n + 1);
    };
    return (
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <Bookmark className="h-3.5 w-3.5 text-text-tertiary" aria-hidden />
            {list.map(s => (
                <span key={s.id} className="inline-flex items-center rounded-lg bg-surface-elevated pl-2.5 ring-1 ring-inset ring-border-subtle">
                    <button type="button" onClick={() => onLoad(s.filters)} className="h-7 text-[13px] font-medium text-text-primary">{s.name}</button>
                    <button type="button" aria-label={`Remove ${s.name}`} onClick={() => void remove(s.id)} className="h-7 w-7 text-text-tertiary hover:text-error"><Trash2 className="mx-auto h-3 w-3" /></button>
                </span>
            ))}
            {naming === null ? (
                <button type="button" onClick={() => setNaming('')} className={`${BTN_GHOST} h-7 px-2 text-[13px]`}>Save this search</button>
            ) : (
                <span className="inline-flex items-center gap-1">
                    <input aria-label="Name of the search" autoFocus value={naming} onChange={e => setNaming(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setNaming(null); }} maxLength={80} placeholder="Name" className={`${INPUT} h-7 w-40 text-[13px]`} />
                    <button type="button" onClick={() => void save()} disabled={!naming.trim()} className={`${BTN_GHOST} h-7 px-2 text-[13px]`}>Save</button>
                    <button type="button" onClick={() => setNaming(null)} className={`${BTN_GHOST} h-7 px-2 text-[13px]`}>Cancel</button>
                </span>
            )}
        </div>
    );
}

export const ERASE_CANDIDATE_LABEL = 'Permanently erase candidate data';

export function RemoveDataButton({ orgId, record, onRemoved }: { orgId: string; record: CandidateRecord; onRemoved: () => void }) {
    const [open, setOpen] = useState(false);
    return <>
        <button type="button" onClick={() => setOpen(true)} className="inline-flex h-9 items-center rounded-xl px-3 text-[13px] font-semibold text-text-secondary hover:bg-error/[.08] hover:text-error">{ERASE_CANDIDATE_LABEL}</button>
        {open && <EraseCandidateDialog orgId={orgId} candidate={record} onClose={() => setOpen(false)} onErased={onRemoved} />}
    </>;
}

type ErasureTarget = { candidate: CandidateRecord; recordIds?: never } | { candidate?: never; recordIds: string[] };

export function EraseCandidateDialog({ orgId, candidate, recordIds, onClose, onErased }: ErasureTarget & { orgId: string; onClose: () => void; onErased: () => void }) {
    const { notify } = useUi();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [remaining, setRemaining] = useState(recordIds);
    const [error, setError] = useState('');
    const [progress, setProgress] = useState(0);
    const remove = async () => {
        setBusy(true);
        setError('');
        setProgress(0);
        if (candidate) {
            const res = await api('/api/candidates/remove-data', { json: { orgId, candidateId: candidate.candidateId, reason } });
            setBusy(false);
            if (!res.ok) { setError(res.error); return; }
            notify('Candidate data erased', 'success');
            onClose();
            onErased();
            return;
        }
        const ids = remaining ?? [];
        const retry: string[] = [];
        let firstError = '';
        for (let offset = 0; offset < ids.length; offset += ARCHIVE_ERASURE_BATCH) {
            const res = await api<{ results: ArchiveErasureResult[] }>('/api/candidates/remove-data', {
                json: { orgId, recordIds: ids.slice(offset, offset + ARCHIVE_ERASURE_BATCH), reason },
            });
            if (!res.ok) {
                retry.push(...ids.slice(offset));
                firstError ||= res.error;
                break;
            }
            for (const result of res.data.results) {
                if (!result.error) continue;
                retry.push(result.recordId);
                firstError ||= result.error;
            }
            setProgress(Math.min(offset + ARCHIVE_ERASURE_BATCH, ids.length));
        }
        const erased = ids.length - retry.length;
        setBusy(false);
        setRemaining(retry);
        if (erased) {
            notify(`${erased} ${erased === 1 ? 'profile' : 'profiles'} erased`, 'success');
            onErased();
        }
        if (!retry.length) { onClose(); return; }
        setError(`${retry.length} ${retry.length === 1 ? 'profile still needs' : 'profiles still need'} attention. ${firstError}`);
    };
    const subject = candidate ? candidate.fullName : `${remaining?.length ?? 0} archived ${remaining?.length === 1 ? 'profile' : 'profiles'}`;
    return (
        <Dialog open onClose={() => { if (!busy) onClose(); }} title={`Permanently erase ${subject}?`} labelId="candidate-erasure" size="sm"
            description="Permanently removes the candidate profiles, résumés and recruitment activity, including interviews, approvals and offers. Old recruitment links stop working."
            footer={<><button type="button" onClick={onClose} disabled={busy} className={BTN_GHOST}>Cancel</button>
                <button type="button" onClick={() => void remove()} disabled={busy || !reason.trim()} className={BTN_DANGER_FILLED}>{busy && <Spinner />}{error ? 'Finish removal' : ERASE_CANDIDATE_LABEL}</button></>}>
            <label className={LABEL} htmlFor="candidate-erasure-reason">Reason for erasure</label>
            <textarea rows={4} id="candidate-erasure-reason" value={reason} onChange={e => setReason(e.target.value)} disabled={busy} maxLength={500} className={`${INPUT} mt-1`} />
            {busy && remaining && <p role="status" className="mt-2 text-sm">Processed {progress} of {remaining.length}</p>}
            {error && <p role="alert" className="mt-2 text-sm text-error">{error}</p>}
        </Dialog>
    );
}

export function ClearActivityButton({ orgId, record, onCleared }: { orgId: string; record: CandidateRecord; onCleared: () => void }) {
    const { notify } = useUi();
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [preview, setPreview] = useState<ApiResult<{ positions: Pick<Position, 'id' | 'title' | 'location'>[] }> | null>(null);
    const [previewVersion, setPreviewVersion] = useState(0);
    const [error, setError] = useState('');
    const endpoint = `/api/candidates/${encodeURIComponent(record.id)}/actions`;
    const positions = preview?.ok ? preview.data.positions : null;

    useEffect(() => {
        if (!open) return;
        const ctrl = new AbortController();
        void api<{ positions: Pick<Position, 'id' | 'title' | 'location'>[] }>(endpoint, {
            json: { orgId, action: 'preview_reset' }, signal: ctrl.signal,
        }).then(res => { if (!ctrl.signal.aborted) setPreview(res); });
        return () => ctrl.abort();
    }, [endpoint, open, orgId, previewVersion]);

    const reloadPositions = () => {
        setPreview(null);
        setPreviewVersion(version => version + 1);
    };
    const clear = async () => {
        if (!positions) return;
        setBusy(true);
        setError('');
        const res = await api<{ cleared: number }>(endpoint, {
            json: { orgId, action: 'reset', positionIds: positions.map(position => position.id) },
        });
        setBusy(false);
        if (!res.ok) {
            setError(res.error);
            if (res.status === 409) reloadPositions();
            return;
        }
        setOpen(false);
        notify('Activity cleared. Candidate is ready to start again.', 'success');
        onCleared();
    };
    return <>
        <button type="button" onClick={() => { setPreview(null); setError(''); setOpen(true); }} className="inline-flex h-9 items-center rounded-xl px-3 text-[13px] font-semibold text-text-secondary hover:bg-error/[.08] hover:text-error">Clear activity…</button>
        <Dialog open={open} onClose={() => { if (!busy) setOpen(false); }} title={`Clear ${record.fullName}’s activity?`} labelId={`clear-${record.id}`} size="sm"
            description="This permanently clears recruitment history, including interviews, assignments, approvals and offers. It closes old recruitment links and sets the candidate back to New. Their profile and attached résumés are kept."
            footer={<><button type="button" className={BTN_GHOST} disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
                <button type="button" className={BTN_DANGER_FILLED} disabled={busy || !positions} onClick={() => void clear()}>
                    {busy && <Spinner />}{positions?.length ? 'Clear activity and remove from positions' : 'Clear activity'}
                </button></>}>
            {error && <p role="alert" className="mb-2 text-sm text-error">{error}</p>}
            {!preview && <p role="status" className="text-sm text-text-secondary">Loading positions…</p>}
            {preview && !preview.ok && <>
                <p role="alert" className="text-sm text-error">{preview.error}</p>
                <button type="button" onClick={reloadPositions} className={`${BTN_GHOST} mt-2`}>Reload positions</button>
            </>}
            {positions && (positions.length ? <>
                <p className="text-sm font-semibold text-text-primary">Positions to remove</p>
                <ul aria-label="Positions to remove" className="mt-1 list-disc space-y-1 pl-5 text-sm text-text-secondary">
                    {positions.map(position => <li key={position.id}>{position.title}{position.location && ` · ${position.location}`}</li>)}
                </ul>
            </> : <p className="text-sm text-text-secondary">This candidate is currently in no positions.</p>)}
        </Dialog>
    </>;
}

const ACTION_LABELS: Record<string, string> = {
    export: 'Export', ctc_edit: 'Salary changed', offer_edit: 'Offer CTC changed', breakup_edit: 'Breakup changed', merge: 'Merge', removal: 'Data removed',
    delete: 'Record deleted', hard_delete: 'Deleted permanently', activity_reset: 'Candidate activity cleared', document_view: 'Document opened', assignment_view: 'Assignment file opened', handover_taken: 'Handover taken',
    privacy_review: 'Privacy review', search: 'Candidate search', resume_download: 'Résumé download',
    stage_change: 'Stage changed', approval: 'Approval action', offer_event: 'Offer event', permission_change: 'Permission changed', record_change: 'Record changed',
};

/** The audit log: who exported, changed a salary or an offer, removed data, opened a document. */
export function AuditLog({ orgId }: { orgId: string }) {
    const [data, setData] = useState<{ entries: AuditEntry[]; total: number } | null>(null);
    const [page, setPage] = useState(1);
    const [action, setAction] = useState('');
    const [month, setMonth] = useState('');
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ entries: AuditEntry[]; total: number }>(`/api/candidates/audit${qs({ orgId, page, action: action || undefined, month: month || undefined })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted) setData(res.ok ? res.data : { entries: [], total: 0 }); });
        return () => ctrl.abort();
    }, [orgId, page, action, month]);
    const show = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${typeof x === 'object' ? JSON.stringify(x) : String(x)}`).join(', ') : String(v));
    return (
        <section className={`${CARD} space-y-2 px-4 py-3`} aria-label="Audit log">
            <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-base font-semibold text-text-primary">Audit log</h2>
                <label className="ml-auto text-xs">Monthly export activity <input type="month" className={`${INPUT} h-8 w-auto`} value={month} onChange={e => { setMonth(e.target.value); setAction(''); setPage(1); }} /></label>
                <select aria-label="Which actions" value={action} onChange={e => { setAction(e.target.value); setPage(1); }} disabled={!!month} className={`${INPUT} h-8 w-auto text-sm`}>
                    <option value="">Everything</option>{Object.entries(ACTION_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <a className={BTN_GHOST} href={`/api/candidates/audit${qs({ orgId, download: '1', action: action || undefined, month: month || undefined })}`}>Export to Excel</a>
            </div>
            {!data ? <Spinner /> : !data.entries.length ? <p className="text-sm text-text-secondary">Nothing logged yet.</p> : (
                <ol className="space-y-1 text-sm">
                    {data.entries.map(e => (
                        <li key={e.id} className="flex flex-wrap gap-x-2">
                            <span className="tabular-nums text-text-tertiary">{formatDate(e.at)}</span>
                            <span className="font-medium text-text-primary">{e.user ?? 'Someone'}</span>
                            <span className="text-text-secondary">{ACTION_LABELS[e.action] ?? e.action}{e.detail ? `: ${e.detail}` : ''}</span>
                            {(e.before !== null || e.after !== null) && <span className="text-xs text-text-tertiary">{e.before !== null ? `was ${show(e.before)}` : ''}{e.after !== null ? ` · ${show(e.after)}` : ''}</span>}
                        </li>
                    ))}
                </ol>
            )}
            {data && data.total > 50 && (
                <div className="flex gap-2">
                    <button type="button" disabled={page === 1} onClick={() => setPage(p => p - 1)} className={`${BTN_GHOST} h-8`}>Newer</button>
                    <button type="button" disabled={page * 50 >= data.total} onClick={() => setPage(p => p + 1)} className={`${BTN_GHOST} h-8`}>Older</button>
                </div>
            )}
        </section>
    );
}

/** Owner 2026-11-24: every message to or from the candidate, in one list (WhatsApp and email). */
export function MessageLog({ orgId, record }: { orgId: string; record: CandidateRecord }) {
    const [data, setData] = useState<{ id: string; messages: MessageEntry[] } | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ messages: MessageEntry[] }>(`/api/candidates/messages${qs({ orgId, candidateId: record.candidateId })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted && res.ok) setData({ id: record.candidateId, messages: res.data.messages }); });
        return () => ctrl.abort();
    }, [orgId, record.candidateId]);
    const list = data?.id === record.candidateId ? data.messages : null;
    if (!list?.length) return null;
    return (
        <details className="mt-4 rounded-xl bg-surface-elevated px-4 py-3" open>
            <summary className="cursor-pointer text-sm font-semibold text-text-primary">Messages ({list.length})</summary>
            <ol className="mt-2 space-y-1.5 text-sm">
                {list.map(m => (
                    <li key={m.id} className="flex flex-wrap items-baseline gap-x-2">
                        <span className="tabular-nums text-xs text-text-tertiary">{formatDate(m.at)}</span>
                        <span className="text-xs font-semibold text-text-secondary">{m.channel === 'whatsapp' ? 'WhatsApp' : 'Email'} {m.direction === 'in' ? '←' : '→'}</span>
                        {m.to && <span className="break-all text-text-secondary">{m.to}</span>}
                        <span className="text-text-primary">{m.what}</span>{m.content&&<details className="text-xs"><summary>Message{m.templateId?` · ${m.templateId}`:''}</summary><p className="whitespace-pre-wrap break-words">{m.content}</p></details>}
                        {m.status !== 'failed' && <span className="text-xs text-text-secondary">{m.status}</span>}
                        {m.status === 'failed' && <span className="text-xs text-error">not sent{m.error ? `: ${m.error}` : ''}</span>}
                        {m.by && <span className="text-xs text-text-tertiary">by {m.by}</span>}
                    </li>
                ))}
            </ol>
        </details>
    );
}
