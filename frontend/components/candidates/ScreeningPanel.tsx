'use client';

import { useDraftState } from './useDraftState';
import React, { useEffect, useState } from 'react';
import { Check, ClipboardList, MoreHorizontal, Pencil, Plus, Trash2, Send } from 'lucide-react';
import type { ChecklistItem, ScreeningView } from '@/backend/lib/candidates/screening';
import type { ApplicationField } from '@/backend/lib/candidates/outreach-settings';
import type { CandidateRecord } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { formatDate } from './format';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, INPUT, LABEL, Spinner, Tag, useUi, WELL } from './ui';

export default function ScreeningPanel({ orgId, record, onChanged, currentPositionId, onSendApplication, onMoved }: {
    onMoved?: () => void;
    orgId: string; record: CandidateRecord; onChanged?: () => void; currentPositionId?: string;
    onSendApplication?: (positionId: string) => void;
}) {
    const [error, setError] = useState('');
    const [data, setData] = useState<{ candidateId: string; questions: ApplicationField[]; views: ScreeningView[] } | null>(null);
    const [nonce, setNonce] = useState(0);
    const [positionId, setPositionId] = useState('');

    const [showJd, setShowJd] = useState(false);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ questions: ApplicationField[]; views: ScreeningView[] }>(`/api/candidates/screening${qs({ orgId, candidateId: record.candidateId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            setError(res.ok ? '' : res.error);
            if (res.ok) setData({ candidateId: record.candidateId, ...res.data });
        });
        return () => ctrl.abort();
    }, [orgId, record.candidateId, nonce]);
    const d = data?.candidateId === record.candidateId ? data : null;
    if (error) return <p role="alert">{error} <button className={BTN_GHOST} onClick={() => setNonce(n => n + 1)}>Retry</button></p>;
    if (!d || !d.views.length) return null;
    const view = d.views.find(v => v.positionId === (positionId || currentPositionId)) ?? d.views[0];
    return (
        <section className={`${WELL} space-y-3 px-4 py-3`} aria-label="Screening">
            <div className="flex flex-wrap items-center gap-2">
                <ClipboardList className="h-4 w-4 text-text-secondary" aria-hidden />
                <h3 className="text-sm font-semibold text-text-primary">Screening call</h3>
                {d.views.length > 1 ? (
                    <select aria-label="Position" value={view.positionId} onChange={e => { setPositionId(e.target.value); setShowJd(false); }} className="h-8 rounded-lg border border-border bg-surface px-2 text-sm">
                        {d.views.map(v => <option key={v.positionId} value={v.positionId}>{v.positionTitle}</option>)}
                    </select>
                ) : <span className="text-sm text-text-secondary">{view.positionTitle}</span>}
                {(view.completedAt || view.review) && <Tag tone="success">Screening complete</Tag>}
            </div>
            <Checklist key={JSON.stringify([view.memberId, view.stage, view.version])} view={view} fields={view.questions ?? d.questions}
                orgId={orgId} applicationId={record.id} onSaved={moved => {
                    setNonce(n => n + 1); onChanged?.(); if (moved) onMoved?.();
                }} />
            {view.jd && (
                <div>
                    <button type="button" onClick={() => setShowJd(v => !v)} className={`${BTN_GHOST} h-7 px-0 text-sm`}>{showJd ? 'Hide the job description' : 'Show the job description'}</button>
                    {showJd && <p className="mt-1 max-h-72 overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-text-secondary">{view.jd}</p>}
                </div>
            )}

            <ScreeningReviewForm key={`${record.id}/${view.positionId}/${view.review?.at ?? ''}`} orgId={orgId} record={record} view={view}
                onSendApplication={onSendApplication} onSaved={() => { setNonce(n => n + 1); onChanged?.(); }} />
        </section>
    );
}

/**
 * The screening call's questions (owner 2026-12-15, design option 5): short answer fields two to a row, a thin progress
 * bar, a ··· menu on each question to rename or remove it, and "Add question" as the last tile. Typing an answer ticks
 * the question as asked; the tick can still be set or cleared by hand.
 */
function Checklist({view, fields, orgId, applicationId, onSaved}: {
    view: ScreeningView; fields: ApplicationField[]; orgId: string; applicationId: string; onSaved: (moved: boolean) => void;
}) {
    const { notify } = useUi();
    const [items, setItems] = useState<ChecklistItem[]>(() => view.checklist ?? fields.map(q => {
        const answer = String(view.screening?.answers?.[q.id] ?? '');
        return { id: q.id, label: q.label, answer, asked: Boolean(answer) };
    }));
    const [menu, setMenu] = useState<string | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [adding, setAdding] = useState(false);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    const [remark, setRemark] = useState('');
    const [destination, setDestination] = useState('');
    const choices = view.nextStages ?? [];
    const next = choices.length === 1 ? choices[0] : choices.find(s => s.key === destination);
    const writable = view.open && !!view.screeningStage && view.stage === view.screeningStage;
    const asked = items.filter(i => i.asked).length;
    const update = (id: string, patch: Partial<ChecklistItem>) => setItems(all => all.map(i => i.id === id ? {...i, ...patch} : i));
    // A click outside an open ··· menu closes it.
    useEffect(() => {
        if (!menu) return;
        const close = (e: PointerEvent) => { if (!(e.target as Element | null)?.closest?.('[data-question-menu]')) setMenu(null); };
        document.addEventListener('pointerdown', close);
        return () => document.removeEventListener('pointerdown', close);
    }, [menu]);
    const addQuestion = () => {
        const label = draft.trim();
        if (!label) return;
        setItems(all => [...all, {id: crypto.randomUUID(), label, asked: false, answer: ''}]);
        setDraft('');
        setAdding(false);
    };
    const move = async (stage: string) => api('/api/candidates/positions/' + view.positionId + '/members/' + view.memberId,
        {method: 'PATCH', json: {orgId, stage, expectedStage: view.stage, remark: remark.trim() || undefined}});
    async function start() {
        if (!view.screeningStage) return;
        setBusy(true);
        const result = await move(view.screeningStage);
        setBusy(false);
        if (result.ok) onSaved(true); else notify(result.error, 'error');
    }
    async function save(complete: boolean) {
        setBusy(true);
        const saved = await api('/api/candidates/screening', {json: {orgId, applicationId, positionId: view.positionId,
            action: 'save_checklist', items, version: view.version, complete}});
        if (!saved.ok) { setBusy(false); notify(saved.error, 'error'); return; }
        const moved = complete && next ? await move(next.key) : null;
        setBusy(false);
        notify(moved && !moved.ok ? 'Checklist saved. ' + moved.error : 'Screening saved.', moved && !moved.ok ? 'error' : 'success');
        onSaved(moved?.ok === true);
    }
    return <fieldset aria-label="Screening checklist" disabled={busy} className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
            <span className={LABEL}>Screening questions</span>
            {items.length > 0 && <span className="ml-auto rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-bold text-primary-dark dark:text-primary">
                {asked} of {items.length} asked
            </span>}
            {writable && items.length > 0 && <button type="button" disabled={asked === items.length}
                className={`${BTN_GHOST} h-8 text-xs font-semibold disabled:opacity-50`}
                onClick={() => setItems(all => all.map(item => ({ ...item, asked: true })))}>
                <Check className="size-4" aria-hidden />Tick all
            </button>}
        </div>
        {items.length > 0 && <div role="progressbar" aria-label="Screening progress" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={asked}
            className="h-1.5 overflow-hidden rounded-full bg-border/60">
            <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{width: `${Math.round(100 * asked / items.length)}%`}} />
        </div>}
        <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
            {items.map(item => <div key={item.id} className="flex min-w-0 flex-col gap-1.5">
                <div className="flex min-h-7 items-center gap-2">
                    <button type="button" disabled={!writable} aria-pressed={item.asked} aria-label={'Asked: ' + item.label}
                        onClick={() => update(item.id, {asked: !item.asked})}
                        className="-ml-0.5 inline-flex shrink-0 items-center justify-center rounded-full p-0.5 disabled:cursor-default">
                        {/* The small circle sits inside the button, so the phone's 44px tap size does not stretch it. */}
                        <span className={`inline-flex size-5 items-center justify-center rounded-full transition-colors ${item.asked ? 'bg-primary text-white' : 'bg-surface text-transparent ring-2 ring-inset ring-border'}`}>
                            <Check className="size-3" strokeWidth={3.2} aria-hidden />
                        </span>
                    </button>
                    {writable && renaming === item.id
                        ? <input className={`${INPUT} h-8 flex-1 font-semibold`} aria-label="Question text" value={item.label} maxLength={500} autoFocus
                            onChange={e => update(item.id, {label: e.target.value})} onBlur={() => setRenaming(null)}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); setRenaming(null); } }} />
                        : <label htmlFor={'screening-answer-' + item.id} className="min-w-0 flex-1 text-sm font-semibold text-text-primary">{item.label || 'Untitled question'}</label>}
                    {writable && <div className="relative shrink-0" data-question-menu onKeyDown={e => { if (e.key === 'Escape') setMenu(null); }}>
                        <button type="button" className={`${BTN_GHOST} size-8 px-0`} aria-label={'More for ' + item.label} aria-haspopup="menu"
                            aria-expanded={menu === item.id} onClick={() => setMenu(m => m === item.id ? null : item.id)}><MoreHorizontal className="size-4" aria-hidden /></button>
                        {menu === item.id && <div role="menu" className="absolute right-0 top-9 z-20 flex w-48 flex-col rounded-xl bg-surface p-1.5 shadow-[0_0_0_1px_var(--color-border),0_10px_28px_rgba(15,23,42,.14)]">
                            <button type="button" role="menuitem" className={`${BTN_GHOST} justify-start`} onClick={() => { setRenaming(item.id); setMenu(null); }}>
                                <Pencil className="size-4" aria-hidden />Rename question</button>
                            <button type="button" role="menuitem" className={`${BTN_GHOST} justify-start`}
                                onClick={() => { setItems(all => all.filter(i => i.id !== item.id)); setMenu(null); }}>
                                <Trash2 className="size-4 text-error" aria-hidden /><span className="text-error">Remove question</span></button>
                        </div>}
                    </div>}
                </div>
                {writable
                    ? <input id={'screening-answer-' + item.id} className={INPUT} aria-label={'Answer to ' + item.label} placeholder="Answer"
                        value={item.answer} maxLength={4000} onChange={e => {
                            const answer = e.target.value;
                            update(item.id, {answer, asked: answer.trim() ? true : item.asked});
                        }} />
                    : <p className="whitespace-pre-wrap pl-7 text-sm text-text-secondary">{item.answer || '—'}</p>}
            </div>)}
            {writable && !adding && <button type="button" disabled={items.length >= 100} onClick={() => setAdding(true)}
                className="flex min-h-[4.25rem] items-center justify-center gap-2 rounded-xl border-[1.5px] border-dashed border-border bg-surface text-sm font-bold text-primary transition-colors hover:border-primary hover:bg-primary/5 disabled:opacity-50">
                <Plus className="size-4" aria-hidden />Add question</button>}
        </div>
        {writable && adding && <div className="flex flex-wrap items-center gap-2">
            <input className={`${INPUT} min-w-60 flex-1`} aria-label="New question" placeholder="Type the question, then press Enter" value={draft}
                maxLength={500} autoFocus onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addQuestion(); } if (e.key === 'Escape') { setAdding(false); setDraft(''); } }} />
            <button type="button" className={BTN_PRIMARY} disabled={!draft.trim()} onClick={addQuestion}>Add</button>
            <button type="button" className={BTN_GHOST} onClick={() => { setAdding(false); setDraft(''); }}>Cancel</button>
        </div>}
        {writable && choices.length > 1 && <label className="grid gap-1 text-sm">After screening
            <select className={INPUT} value={destination} onChange={e => setDestination(e.target.value)}>
                <option value="">Choose next stage</option>{choices.map(s => <option key={s.key} value={s.key}>{s.name}</option>)}
            </select></label>}
        {view.open && ((view.stage === 'sourced' && view.startNeedsRemark) || (writable && next?.needsRemark)) &&
            <label className="block text-sm">Stage change remark<input className={INPUT} value={remark} maxLength={4000}
                onChange={e => setRemark(e.target.value)} /></label>}
        {writable && <div className="flex flex-wrap gap-2 border-t border-border pt-3">
            <button type="button" className={BTN_SECONDARY} disabled={items.some(i => !i.label.trim())} onClick={() => void save(false)}>Save checklist</button>
            <button type="button" className={BTN_PRIMARY} disabled={items.some(i => !i.label.trim()) || (choices.length > 1 && !next) || (next?.needsRemark && !remark.trim())}
                onClick={() => void save(true)}><Check className="size-4" aria-hidden />Mark screening done</button>
        </div>}
        {view.open && view.stage === 'sourced' && view.screeningStage &&
            <button type="button" className={BTN_SECONDARY} disabled={view.startNeedsRemark && !remark.trim()} onClick={() => void start()}>Start screening</button>}
    </fieldset>;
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
        notify('Screening note saved.', 'success');
        onSaved();
    };
    return <form onSubmit={event => void save(event)} className="space-y-3 border-t border-border pt-3" aria-label="Recruiter screening review">
        <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">Recruiter screening review</p>
            {view.review ? <Tag tone="success">Completed</Tag> : <Tag tone="warn">Screening note missing</Tag>}
        </div>
        <label className={`${LABEL} block`}>Screening review note <span className="font-normal text-text-secondary">(optional)</span>
            <textarea className={`${INPUT} mt-1 min-h-20`} maxLength={4000} value={note} onChange={e => setNote(e.target.value)} />
        </label>
        {view.review && <p className="text-xs text-text-tertiary">Reviewed {formatDate(view.review.at)}{view.review.byName ? ` by ${view.review.byName}` : ''}</p>}
        <div className="flex flex-wrap gap-2">
            <button type="submit" className={BTN_SECONDARY} disabled={busy || !note.trim()}>{busy ? <Spinner /> : null}Save screening note</button>
            {onSendApplication && <button type="button" className={BTN_SECONDARY} onClick={() => onSendApplication(view.positionId)}>
                <Send className="h-4 w-4" aria-hidden />Send job application
            </button>}
        </div>
    </form>;
}
