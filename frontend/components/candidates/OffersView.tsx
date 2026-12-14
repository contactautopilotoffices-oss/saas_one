'use client';
import type { MessageEdits, MessagePreview } from '@/backend/lib/candidates/message-edits';
import { MessagePreviewEditor } from './MessagePreviewEditor';
import {ProviderActions} from './ProviderConnections';

import { useDraftState } from './useDraftState';
import LastChanged from './LastChanged';
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { BadgeIndianRupee, Check, ClipboardCheck, Link2, Phone, Send, X } from 'lucide-react';
import type { OutreachSettings } from '@/backend/lib/candidates/outreach-settings';
import { OFFER_STATUS_LABELS, RECOMMENDATION_LABELS, type CandidateRecord, type Interview, type Offer, type OfferHandover } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { formatDate } from './format';
import { Dialog, Spinner, useUi } from './ui';
import { EmptyBlock, K_BTN, K_BTN_DANGER, K_BTN_GHOST, K_BTN_GHOST_DANGER, K_BTN_PRIMARY, K_AREA, K_CARD, K_FIELD, K_LABEL, K_WELL, Loading, PageHeader, type PillTone, Segmented, StatusPill } from './page-kit';

/*
 * Selection and the offer, to joining (owner 2026-11-21; spec Stages 7-9, screen 11 "Offer screen"). On a candidate:
 * the combined scorecard per position and the manager selection requirement. In the
 * Recruitment tab "Offers": every offer, where it stands, and the next step for whoever may take it: the HR Head and the
 * Director approve; HR edits the letter and releases it (blocked while a blank is unfilled), records the answer, logs
 * the calls until joining, and marks joined or dropped. Nothing is decided by the app.
 */

const lpa = (v: number | null) => (v === null ? '—' : `₹${(v / 100_000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} LPA`);
const LEVEL: Record<NonNullable<Offer['currentLevel']>, string> = { hiring_manager: 'the hiring manager', hod: 'the department head', hr_head: 'the HR Head', director: 'the Director' };
const inr = (v: number) => `₹${Math.round(v).toLocaleString('en-IN')}`;
const TONE: Record<Offer['status'], PillTone> = { pending: 'amber', approved: 'blue', rejected: 'red', released: 'blue', accepted: 'green', declined: 'red', joined: 'green', dropped: 'grey', withdrawn: 'grey' };
const OPEN: Offer['status'][] = ['pending', 'approved', 'released', 'accepted'];
const INPUT = `${K_FIELD} w-full`;

/** On a candidate: consolidated panel feedback and offers; the hiring manager starts approval from their review. */
export function CandidateOffers({ orgId, record, interviews }: { orgId: string; record: CandidateRecord; interviews: Interview[] }) {
    const [offers, setOffers] = useState<Offer[] | null>(null);
    const [nonce, setNonce] = useState(0);
    const [managerOrg, setManagerOrg] = useState<string | null>(null);
    const canManage = managerOrg === orgId;
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ offers: Offer[]; canManageOffers: boolean }>(`/api/candidates/offers${qs({ orgId, candidateId: record.candidateId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            setOffers(res.ok ? res.data.offers : []);
            setManagerOrg(res.ok && res.data.canManageOffers ? orgId : null);
        });
        return () => ctrl.abort();
    }, [orgId, record.candidateId, nonce]);

    // The combined scorecard: every submitted card, per position.
    const positions = [...new Map(interviews.filter(i => i.positionId).map(i => [i.positionId!, i.positionTitle ?? 'Position'])).entries()];
    const cardsFor = (positionId: string) => interviews.filter(i => i.positionId === positionId).flatMap(i => (i.scorecards ?? []).filter(c => c.submittedAt).map(c => ({ ...c, round: i.round })));
    if (!positions.length && !offers?.length) return null;
    return (
        <section className={`${K_CARD} px-4 py-3`} aria-label="Selection and offer">
            <p className="flex items-center gap-x-1.5 text-sm font-semibold text-text-primary"><BadgeIndianRupee className="h-4 w-4" aria-hidden />Selection and offer</p>
            {positions.map(([positionId, title]) => {
                const cards = cardsFor(positionId);
                const avg = cards.length ? Math.round((cards.reduce((n, c) => n + (c.overall ?? 0), 0) / cards.length) * 10) / 10 : null;
                const live = offers?.some(o => o.positionId === positionId && ['pending', 'approved', 'released', 'accepted', 'rejected'].includes(o.status));
                return (
                    <div key={positionId} className={`${K_WELL} mt-2 px-3 py-2.5`}>
                        <p className="text-sm font-semibold text-text-primary">{title}</p>
                        <p className="text-xs text-text-secondary">{cards.length ? `Combined scorecard: ${avg}/5 over ${cards.length} card${cards.length === 1 ? '' : 's'} · ${cards.map(c => `${c.round ?? 'Round'}: ${c.recommendation ? RECOMMENDATION_LABELS[c.recommendation] : '—'}`).join(' · ')}` : 'No scorecard submitted yet.'}</p>
                        {!live && <p className="mt-2 text-sm text-text-secondary">Complete the required interviews and record final selection. HR can send the approval request from the candidate’s Approval &amp; Offer tab at Pending Approval.</p>}
                    </div>
                );
            })}
            {offers === null ? <Loading>Loading offers</Loading>
                : offers.map(o => <OfferCard key={o.id} orgId={orgId} offer={o} canManage={canManage} onChanged={() => setNonce(n => n + 1)} compact />)}
        </section>
    );
}

/** The Recruitment tab "Offers": every offer, newest first, with the next step for whoever may take it. */
export default function OffersView({ orgId }: { orgId: string }) {
    const [today, setToday] = useState('');
    const [offers, setOffers] = useState<Offer[] | null>(null);
    const [error, setError] = useState('');
    const [nonce, setNonce] = useState(0);
    const [filter, setFilter] = useState<'open' | 'all' | 'mine'>('open');
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [managerOrg, setManagerOrg] = useState<string | null>(null);
    const canManage = managerOrg === orgId;
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ offers: Offer[]; canManageOffers: boolean }>(`/api/candidates/offers${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            setManagerOrg(res.ok && res.data.canManageOffers ? orgId : null);
            if (!res.ok) { setError(res.error); setOffers([]); return; }
            setError('');
            setToday(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10));
            setOffers(res.data.offers);
        });
        return () => ctrl.abort();
    }, [orgId, nonce]);
    const { notify } = useUi();
    const [handoverState, setHandoverState] = useState<{ orgId: string; rows: OfferHandover[] | null; error: string } | null>(null);
    const handovers = handoverState?.orgId === orgId ? handoverState.rows : null;
    const handoverError = handoverState?.orgId === orgId ? handoverState.error : '';
    const [handoverBusy, setHandoverBusy] = useState<string | null>(null);
    useEffect(() => {
        if (!canManage) return;
        const ctrl = new AbortController();
        void api<{ handovers: OfferHandover[] }>(`/api/candidates/offers${qs({ orgId, handovers: '1' })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            setHandoverState({ orgId, rows: res.ok ? res.data.handovers : null, error: res.ok ? '' : res.error });
        });
        return () => ctrl.abort();
    }, [orgId, nonce, canManage]);
    const shown = (offers ?? []).filter(o => filter === 'all' || (filter === 'mine' ? o.canDecide : OPEN.includes(o.status)));
    const activeId = shown.some(o => o.id === selectedId) ? selectedId : shown[0]?.id;
    const mine = (offers ?? []).filter(o => o.canDecide).length;
    const open = (offers ?? []).filter(o => OPEN.includes(o.status)).length;
    const ready = (handovers ?? []).filter(h => h.status === 'pending' && (h.onboardingCase === undefined || h.onboardingCase?.status === 'open')).length;
    const missingHandovers = handovers === null ? [] : (offers ?? []).filter(o => {
        if (o.status !== 'accepted' && o.status !== 'joined') return false;
        const handover = handovers.find(h => h.offerId === o.id);
        return !handover || handover.onboardingCase === null && !!o.joiningDate && o.joiningDate <= today;
    });
    const retry = async (offerId: string) => {
        setHandoverBusy(offerId);
        const res = await api<{ ok: true }>('/api/candidates/offers', { method: 'PATCH', json: { orgId, action: 'retry_handover', offerId } });
        setHandoverBusy(null);
        if (!res.ok) { notify(res.error, 'error'); return; }
        notify('Handover ready for onboarding', 'success');
        setNonce(n => n + 1);
    };
    const sub = offers === null ? 'From selection to joining' : [
        `${open} in progress`, `${offers.length} in all`,
        ...(mine ? [`${mine} waiting for your approval`] : []),
        ...(ready ? [`${ready} ready for onboarding`] : []),
    ].join(' · ');
    return (
        <div className="space-y-5">
            <PageHeader title="Offers" sub={sub}
                actions={<Segmented label="Which offers" value={filter} onChange={setFilter} options={[{ value: 'open', label: 'In progress' }, { value: 'mine', label: 'My approvals' }, { value: 'all', label: 'All' }]} />} />
            {error && <p role="alert" className={`${K_CARD} px-4 py-3 text-sm text-error`}>{error}</p>}
            {canManage && handoverError && <p role="alert" className={`${K_CARD} px-4 py-3 text-sm text-error`}>Could not load onboarding handovers: {handoverError}</p>}
            {canManage && missingHandovers.map(o => <div key={o.id} role="alert" className={`${K_CARD} flex flex-wrap items-center gap-3 px-4 py-3 text-sm`}>
                <span>{o.candidateName}&rsquo;s onboarding preparation needs a retry.</span>
                <button type="button" disabled={handoverBusy === o.id} onClick={() => void retry(o.id)} className={K_BTN}>{handoverBusy === o.id && <Spinner />}Retry handover</button>
            </div>)}
            <div className="recruitment-queue" aria-label="Offer priorities">
                <button type="button" onClick={() => setFilter('mine')} aria-pressed={filter === 'mine'}><strong>{offers ? mine : '—'}</strong><span>Waiting for your approval</span></button>
                <button type="button" onClick={() => setFilter('open')} aria-pressed={filter === 'open'}><strong>{offers ? open : '—'}</strong><span>In progress</span></button>
                {canManage && <button type="button" onClick={() => document.getElementById('offer-handovers')?.scrollIntoView({ block: 'start' })}><strong>{ready}</strong><span>Ready for onboarding</span></button>}
            </div>
            {canManage && <div id="offer-handovers"><Handovers orgId={orgId} handovers={handovers ?? []} onChanged={() => setNonce(n => n + 1)} /></div>}
            {offers === null ? <Loading />
                : (
                    <div className={`${K_CARD} overflow-hidden`}>
                        {shown.length === 0
                            ? <EmptyBlock icon={BadgeIndianRupee} title={offers.length ? 'Nothing in progress' : 'No offers yet'}>{offers.length ? 'Switch to All to see the closed ones.' : 'Final selection under Hiring requests starts offer approval.'}</EmptyBlock>
                            : <div className="grid items-start lg:grid-cols-[300px_minmax(0,1fr)]">
                                <nav aria-label="Offer list" className="max-h-[640px] overflow-y-auto border-b border-border px-3 py-3 lg:border-b-0 lg:border-r">{shown.map(o => <button type="button" key={o.id} aria-pressed={activeId === o.id} onClick={() => setSelectedId(o.id)} className={`mb-2 w-full rounded-xl px-4 py-4 text-left ${activeId === o.id ? 'bg-surface-elevated ring-1 ring-primary/30' : 'hover:bg-muted'}`}><span className="block font-semibold">{o.candidateName}</span><span className="mb-2 block text-sm text-text-secondary">{o.positionTitle}</span><StatusPill tone={TONE[o.status]}>{OFFER_STATUS_LABELS[o.status]}</StatusPill></button>)}</nav>
                                <div className="min-w-0">{shown.map(o => <div key={o.id} hidden={activeId !== o.id}><OfferCard orgId={orgId} offer={o} canManage={canManage} onChanged={() => setNonce(n => n + 1)} /></div>)}</div>
                            </div>}
                    </div>
                )}
        </div>
    );
}

function OfferCard({ orgId, offer: o, canManage, onChanged, compact = false }: { orgId: string; offer: Offer; canManage: boolean; onChanged: () => void; compact?: boolean }) {
    const { notify } = useUi();
    const [busy, setBusy] = useState(false);
    const [step, setStep] = useState<null | 'reject' | 'revise' | 'letter' | 'declined' | 'accepted' | 'dropped' | 'contact' | 'joining_date'>(null);
    const [contactOutcome, setContactOutcome] = useState('reached');
    const [breakupOpen, setBreakupOpen] = useState(false);
    const rows = Object.entries(o.breakup ?? {});
    const [text,setText,clearText]=useDraftState(`${orgId}:offer:${o.id}:text`,'');
    const [date,setDate,clearDate]=useDraftState(`${orgId}:offer:${o.id}:date`,o.joiningDate??'');
    const [letter,setLetter,clearLetter]=useDraftState(`${orgId}:offer:${o.id}:letter`,o.letter??'');
    const [letterPdf, setLetterPdf] = useState<File | null>(null);
    const letterPath = `/api/candidates/offers/${encodeURIComponent(o.id)}${qs({ orgId })}`;
    const uploadLetter = async () => {
        if (!letterPdf || busy) return;
        if (!/\.pdf$/i.test(letterPdf.name) || letterPdf.size > 4 * 1024 * 1024) { notify('Choose a PDF up to 4 MB.', 'error'); return; }
        setBusy(true);
        const form = new FormData();
        form.set('file', letterPdf);
        const res = await api<{ offer: Offer }>(letterPath, { method: 'POST', form });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        setLetterPdf(null);
        notify('Offer letter PDF attached', 'success');
        clearText();clearDate();clearLetter();
        onChanged();
    };
    const act = async (json: Record<string, unknown>, done: string) => {
        setBusy(true);
        const res = await api<{ offer: Offer }>(`/api/candidates/offers/${encodeURIComponent(o.id)}`, { method: 'PATCH', json: { orgId, ...json } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        notify(done, 'success');
        setStep(null); setText('');
        clearText();clearDate();clearLetter();
        onChanged();
    };
    const box = (label: string, required: boolean, submit: () => void, cta: string, danger = false, withDate = false) => (
        <div className={`${K_WELL} mt-2 space-y-2 px-3 py-2.5`}>
            {withDate && <label className="block text-xs text-text-secondary">Joining date<input type="date" value={date} onChange={e => setDate(e.target.value)} className={`${INPUT} mt-1 sm:max-w-[200px]`} /></label>}
            <label className="block text-xs text-text-secondary">{label}{required ? ' *' : ' (optional)'}<input value={text} onChange={e => setText(e.target.value)} maxLength={1000} className={`${INPUT} mt-1`} autoFocus /></label>
            <div className="flex gap-2"><button type="button" onClick={() => setStep(null)} disabled={busy} className={K_BTN}>Back</button><button type="button" onClick={submit} disabled={busy || (required && !text.trim()) || (withDate && !date)} className={danger ? K_BTN_DANGER : K_BTN_PRIMARY}>{busy && <Spinner />}{cta}</button></div>
        </div>
    );
    return (
        <div className={compact ? `${K_WELL} mt-2 px-4 py-3` : 'px-4 py-4 transition-colors hover:bg-surface-elevated/50 sm:px-5'}>
            <LastChanged orgId={orgId} table="recruitment_offers" id={o.id} version={o.status}/>
            {!o.managedLoi && ((o.status === 'approved' && !o.releaseFromProfile) || ['released','accepted'].includes(o.status)) && <ProviderActions orgId={orgId} id={o.id} kind="offer"/>}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {!compact && <span className="text-[15px] font-semibold text-text-primary">{o.candidateName}</span>}
                <span className="text-sm text-text-secondary">{o.positionTitle ?? 'Position'}{o.requisitionNo ? ` · ${o.requisitionNo}` : ''}</span>
                <StatusPill tone={TONE[o.status]}>{OFFER_STATUS_LABELS[o.status]}</StatusPill>
                {o.canDecide && <StatusPill tone="amber">Your approval</StatusPill>}
            </div>
            <p className="mt-1 text-sm text-text-primary">
                <span className="font-semibold">{lpa(o.proposedCtc)}</span>
                <span className="text-text-secondary"> · band {lpa(o.bandMin)} to {lpa(o.bandMax)}</span>
                {o.variancePct !== null && <span className="font-semibold text-red-700 dark:text-red-400"> · {o.variancePct}% above the band</span>}
                <span className="text-text-secondary"> · joining {o.joiningDate ? formatDate(o.joiningDate) : '—'}</span>
            </p>
            {o.status === 'pending' && <p className="text-xs text-text-secondary">Waiting on {o.currentApproverName ?? (o.currentLevel ? LEVEL[o.currentLevel] : 'the approver')}{o.currentLevel === 'hiring_manager' ? ' (hiring manager)' : ''}{o.needsDirector && o.currentLevel !== 'director' ? ', then the Director' : ''}.</p>}
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                <span>Salary breakup: {rows.length ? rows.map(([k, v]) => `${k} ${inr(v)}`).join(' · ') : 'not given yet'}</span>
                {canManage && !o.releaseFromProfile && (o.status === 'pending' || o.status === 'approved') && <button type="button" onClick={() => setBreakupOpen(true)} className={K_BTN_GHOST}>{rows.length ? 'Edit' : 'Add the breakup'}</button>}
            </div>
            {o.publicUrl && o.status === 'released' && (
                <p className="text-xs text-text-secondary"><button type="button" onClick={() => { void navigator.clipboard.writeText(o.publicUrl ?? '').then(() => notify('The letter page link is copied', 'success'), () => undefined); }} className="inline-flex items-center gap-1 rounded font-semibold text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"><Link2 className="h-3.5 w-3.5" />Copy the candidate&rsquo;s letter page</button> · they accept or decline there</p>
            )}
            {o.respondedVia === 'candidate' && <p className="text-xs text-text-secondary">Answered by the candidate on the letter page.</p>}
            {o.responseReason && <p className="text-xs text-text-secondary">“{o.responseReason}”</p>}
            {o.status === 'accepted' && <p className="text-xs text-text-secondary">Last contact {o.lastContactAt ? formatDate(o.lastContactAt) : '—'} · call at least once a week until joining.</p>}

            {/* The next step */}
            {o.canDecide && !step && (
                <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" onClick={() => void act({ action: 'decide', approvalRevision: o.approvalRevision, expectedLevel: o.currentLevel, decision: 'approve' }, 'Approval recorded')} disabled={busy} className={K_BTN_PRIMARY}>{busy && <Spinner />}<Check className="h-4 w-4" />Approve</button>
                    <button type="button" onClick={() => setStep('revise')} disabled={busy} className={K_BTN}>Ask to revise</button>
                    <button type="button" onClick={() => setStep('reject')} disabled={busy} className={K_BTN_GHOST_DANGER}><X className="h-4 w-4" />Reject</button>
                </div>
            )}
            {step === 'reject' && box('Reason', true, () => void act({ action: 'decide', approvalRevision: o.approvalRevision, expectedLevel: o.currentLevel, decision: 'reject', reason: text }, 'Rejected'), 'Reject', true)}
            {step === 'revise' && box('What to revise', true, () => void act({ action: 'decide', approvalRevision: o.approvalRevision, expectedLevel: o.currentLevel, decision: 'revise', reason: text }, 'Sent back to revise'), 'Send back')}

            {canManage && o.status === 'rejected' && !step && <button type="button" onClick={() => setBreakupOpen(true)} className={K_BTN_PRIMARY}>Revise offer</button>}
            {o.letterFileName && <a className="inline-block max-w-full break-all text-sm font-medium text-primary underline-offset-2 hover:underline" href={letterPath}>{o.letterFileName}</a>}

            {canManage && o.status === 'approved' && o.releaseFromProfile && <p className="mt-2 text-sm text-text-secondary">Send the LOI from the candidate’s Approval &amp; Offer tab at Salary Discussion Completed.</p>}
            {canManage && o.status === 'approved' && !o.releaseFromProfile && !step && (
                <div className="mt-2 space-y-2">
                    <div className={`${K_WELL} flex flex-wrap items-end gap-2 px-3 py-2.5`}>
                        <label className="min-w-0 flex-1 text-sm font-medium text-text-primary">Offer letter PDF
                            <input key={o.letterFileName ?? 'no-pdf'} type="file" accept="application/pdf,.pdf" disabled={busy} onChange={e => setLetterPdf(e.target.files?.[0] ?? null)} className="mt-1 block w-full rounded-md border border-border p-1.5 text-xs file:mr-2 file:rounded-md file:border-0 file:bg-surface-elevated file:px-2 file:py-1" />
                        </label>
                        <button type="button" onClick={() => void uploadLetter()} className={K_BTN} disabled={busy || !letterPdf}>{o.letterFileName ? 'Replace PDF' : 'Attach PDF'}</button>
                    </div>
                    {o.letterGaps.length > 0 && <p role="status" className="text-xs font-medium text-red-700 dark:text-red-400">The letter has blanks to fill before release: {o.letterGaps.join(', ')}.</p>}
                    <div className="flex flex-wrap gap-2">
                        <button type="button" onClick={() => { setLetter(o.letter ?? ''); setDate(o.joiningDate ?? ''); setStep('letter'); }} className={K_BTN}>Check the letter</button>
                        <button type="button" onClick={() => void act({ action: 'release' }, 'Released: the letter was emailed to the candidate')} disabled={busy || o.letterGaps.length > 0} className={K_BTN_PRIMARY} title={o.letterGaps.length ? 'Fill the blanks in the letter first' : undefined}>{busy && <Spinner />}<Send className="h-4 w-4" />Release the offer</button>
                    </div>
                </div>
            )}
            {step === 'letter' && (
                <div className={`${K_WELL} mt-2 space-y-2 px-3 py-2.5`}>
                    <label className="block text-xs text-text-secondary">Joining date<input type="date" value={date} onChange={e => setDate(e.target.value)} className={`${INPUT} mt-1 sm:max-w-[200px]`} /></label>
                    <label className={K_LABEL} htmlFor={`letter-${o.id}`}>The letter (anything still in {'{{…}}'} blocks the release)</label>
                    <textarea id={`letter-${o.id}`} rows={12} value={letter} onChange={e => setLetter(e.target.value)} className={`${K_AREA} font-mono text-[13px]`} />
                    <div className="flex gap-2"><button type="button" onClick={() => setStep(null)} disabled={busy} className={K_BTN}>Back</button><button type="button" onClick={() => void act({ action: 'letter', letter, joiningDate: date || null }, 'Letter saved')} disabled={busy} className={K_BTN_PRIMARY}>{busy && <Spinner />}Save the letter</button></div>
                </div>
            )}

            {canManage && o.status === 'released' && !step && (
                <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" onClick={() => setStep('accepted')} className={K_BTN_PRIMARY}><Check className="h-4 w-4" />Accepted</button>
                    <button type="button" onClick={() => setStep('declined')} className={K_BTN_GHOST_DANGER}>Declined</button>
                </div>
            )}
            {step === 'accepted' && box('Note', false, () => void act({ action: 'response', response: 'accepted', reason: text || undefined, joiningDate: date }, 'Accepted: weekly contact reminders start'), 'Record acceptance', false, true)}
            {step === 'declined' && box('Why did they decline?', true, () => void act({ action: 'response', response: 'declined', reason: text }, 'Declined: recorded'), 'Record', true)}

            {canManage && o.status === 'accepted' && !step && (
                <div className="mt-2 flex flex-wrap gap-2">
                    <JoiningMessage orgId={orgId} offerId={o.id}/>
                    <button type="button" onClick={() => setStep('contact')} className={K_BTN}><Phone className="h-4 w-4" />Log a call</button>
                    <button type="button" onClick={() => { setDate(o.joiningDate ?? ''); setStep('joining_date'); }} className={K_BTN}>Change joining date</button>
                    <button type="button" onClick={() => void act({ action: 'joining', outcome: 'joined' }, 'Joined')} disabled={busy} className={K_BTN_PRIMARY}>{busy && <Spinner />}Joined</button>
                    <button type="button" onClick={() => setStep('dropped')} className={K_BTN_GHOST_DANGER}>Did not join</button>
                </div>
            )}
            {step === 'contact' && <><label className="mt-2 block text-sm">Contact outcome<select value={contactOutcome} onChange={e => setContactOutcome(e.target.value)} className={INPUT}><option value="reached">Candidate responded</option><option value="no_response">No response</option></select></label>{box('Contact notes', false, () => void act({ action: 'contact', note: text || undefined, outcome: contactOutcome }, 'Contact logged'), 'Log the call')}</>}
            {step === 'joining_date' && box('Reason for changing the joining date', true, () => void act({ action: 'joining_date', joiningDate: date, reason: text }, 'Joining date changed; handover and reminders updated'), 'Save joining date', false, true)}
            {step === 'dropped' && box('Why are they not joining?', true, () => void act({ action: 'joining', outcome: 'dropped', reason: text }, 'Dropped: the position is open again; the HR Head and Director are told'), 'Record', true)}

            {breakupOpen && <BreakupEditor orgId={orgId} offer={o} onClose={() => setBreakupOpen(false)} onSaved={() => { setBreakupOpen(false); onChanged(); }} />}
            {!compact && o.events.length > 0 && (
                <details className="mt-2 text-xs text-text-secondary">
                    <summary className="cursor-pointer rounded font-medium text-text-secondary hover:text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">History</summary>
                    <ol className="mt-1 space-y-0.5 pl-4">{o.events.map((e, k) => <li key={k}>{formatDate(e.at)} · {e.action.replace(/_/g, ' ')}{e.byName ? ` · ${e.byName}` : ''}{e.reason ? `: “${e.reason}”` : ''}</li>)}</ol>
                </details>
            )}
        </div>
    );
}

/** Owner 2026-11-24: the salary breakup (annexure). Saving starts the approval again from the first approver. */
function BreakupEditor({ orgId, offer, onClose, onSaved }: { orgId: string; offer: Offer; onClose: () => void; onSaved: () => void }) {
    const { notify } = useUi();
    const [cfg, setCfg] = useState<OutreachSettings['offer'] | null>(null);
    const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(offer.breakup ?? {}).map(([k, v]) => [k, String(v)])));
    const [ctc, setCtc] = useState(String(offer.proposedCtc / 100_000));
    const revising = offer.status === 'rejected';
    const [joining, setJoining] = useState(offer.joiningDate ?? '');
    const [note, setNote] = useState(offer.selectedNote ?? '');
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ settings: OutreachSettings }>(`/api/candidates/outreach/settings${qs({ orgId })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted && res.ok) setCfg(res.data.settings.offer); });
        return () => ctrl.abort();
    }, [orgId]);
    const n = (k: string) => { const v = Number(values[k]); return Number.isFinite(v) ? v : 0; };
    const gross = (cfg?.earnings ?? []).reduce((t, k) => t + n(k), 0);
    const ded = (cfg?.deductions ?? []).reduce((t, k) => t + n(k), 0);
    const benefits = (cfg?.benefits ?? []).reduce((t, k) => t + n(k), 0);
    const annual = gross * 12 + benefits;
    const save = async () => {
        const breakup: Record<string, number> = {};
        for (const [k, v] of Object.entries(values)) if (v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) >= 0) breakup[k] = Math.round(Number(v));
        const proposedCtc = Math.round(Number(ctc) * 100_000);
        if (!(proposedCtc > 0)) { notify('Give the CTC in lakhs per year.', 'error'); return; }
        setBusy(true);
        const res = await api<{ offer: Offer }>(`/api/candidates/offers/${encodeURIComponent(offer.id)}`, { method: 'PATCH', json: { orgId, action: revising ? 'revise_offer' : 'breakup', breakup, proposedCtc, approvalRevision: offer.approvalRevision, ...(revising ? { joiningDate: joining || null, note } : {}) } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        notify(`Saved. Approval starts again with ${res.data.offer.currentApproverName ?? 'the first approver'}.`, 'success');
        onSaved();
    };
    const field = (k: string) => (
        <label key={k} className="flex items-center justify-between gap-3 text-sm"><span className="text-text-secondary">{k}</span>
            <input type="number" min={0} step={100} value={values[k] ?? ''} onChange={e => setValues(v => ({ ...v, [k]: e.target.value }))} className={`${K_FIELD} w-36 text-right`} /></label>
    );
    return (
        <Dialog open onClose={onClose} title={`${revising ? 'Revise offer' : 'Salary breakup'} · ${offer.candidateName}`} labelId={`breakup-${offer.id}`} size="lg"
            description={revising ? 'Review the comments, make your changes and send this offer through its approval chain again.' : 'Enter monthly earnings and deductions and annual benefits in rupees. Saving sends the updated offer for approval.'}
            footer={<button type="button" onClick={() => void save()} disabled={busy || !cfg} className={K_BTN_PRIMARY}>{busy && <Spinner />}Save and send for approval</button>}>
            {!cfg ? <div className="flex justify-center py-6"><Spinner /></div> : (
                <div className="space-y-4">
                    <label className="block text-sm"><span className={K_LABEL}>Offer CTC (lakhs per year)</span><input type="number" min={0} step={0.1} value={ctc} onChange={e => setCtc(e.target.value)} className={`${INPUT} mt-1 sm:max-w-[200px]`} /></label>
                    {revising && <>
                        {offer.responseReason && <p className={`${K_WELL} px-3 py-2 text-sm`}><strong>Approver’s reason</strong><br />{offer.responseReason}</p>}
                        <label className="block text-sm"><span className={K_LABEL}>Joining date</span><input type="date" value={joining} onChange={e => setJoining(e.target.value)} className={`${INPUT} mt-1 sm:max-w-[200px]`} /></label>
                        <label className="block text-sm"><span className={K_LABEL}>Note to approvers</span><textarea value={note} onChange={e => setNote(e.target.value)} maxLength={2000} rows={3} className={`${K_AREA} mt-1`} /></label>
                    </>}
                    <div className="grid gap-4 sm:grid-cols-3">
                        <div className="space-y-2"><p className="text-sm font-semibold">Earnings (per month)</p>{cfg.earnings.map(field)}<p className="text-sm font-semibold">Gross {inr(gross)}</p></div>
                        <div className="space-y-2"><p className="text-sm font-semibold">Deductions (per month)</p>{cfg.deductions.map(field)}<p className="text-sm font-semibold">Net {inr(gross - ded)}</p></div>
                        <div className="space-y-2"><p className="text-sm font-semibold">Benefits (per year)</p>{cfg.benefits.map(field)}</div>
                    </div>
                    <p className={`text-sm ${Math.abs(annual - Number(ctc) * 100_000) > 1000 && gross > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-text-secondary'}`}>Gross × 12 + benefits = {inr(annual)} a year{gross > 0 ? ` (the CTC is ${lpa(Math.round(Number(ctc) * 100_000))})` : ''}. Change the rows in Recruitment → Outreach → Assignment &amp; offer.</p>
                </div>
            )}
        </Dialog>
    );
}

/** Owner 2026-11-24: accepted offers, ready for onboarding (HRMS), with everything collected. */
function Handovers({ orgId, handovers, onChanged }: { orgId: string; handovers: OfferHandover[]; onChanged: () => void }) {
    const { notify } = useUi();
    const [busy, setBusy] = useState<string | null>(null);
    const pending = handovers.filter(h => h.status === 'pending');
    if (!handovers.length) return null;
    const take = async (id: string) => {
        setBusy(id);
        const res = await api<{ ok: true }>('/api/candidates/offers', { method: 'PATCH', json: { orgId, handoverId: id } });
        setBusy(null);
        if (!res.ok) { notify(res.error, 'error'); return; }
        notify('Marked as taken by onboarding', 'success');
        onChanged();
    };
    return (
        <section className={`${K_CARD} space-y-2 px-4 py-4 sm:px-5`} aria-label="Handovers to onboarding">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-[15px] font-semibold text-text-primary"><ClipboardCheck className="h-4 w-4 text-primary" aria-hidden />Preboarding and onboarding ({pending.length})</p>
                <Link className={K_BTN} href={`/${orgId}/recruitment?view=onboarding`}>Open Onboarding</Link>
            </div>
            {handovers.map(h => {
                const snap = h.snapshot as { candidate?: { email?: string | null; phone?: string | null }; department?: string | null };
                return (
                    <div key={h.id} className={`${K_WELL} flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm`}>
                        <span className="font-semibold text-text-primary">{h.candidateName}</span>
                        <span className="text-text-secondary">{[h.positionTitle, snap.department].filter(Boolean).join(' · ')}</span>
                        <span className="text-text-secondary">joining {h.joiningDate ? formatDate(h.joiningDate) : '—'}</span>
                        {h.onboardingCase ? <span className="text-xs font-medium">Onboarding case {h.onboardingCase.id.slice(0, 8)} · {h.onboardingCase.status}</span> : h.onboardingCase === null && <span className="text-xs text-text-secondary">Onboarding case opens on the joining date</span>}
                        <span className="text-xs text-text-tertiary">{[snap.candidate?.email, snap.candidate?.phone].filter(Boolean).join(' · ')}</span>
                        {h.status === 'pending' ? <button type="button" onClick={() => void take(h.id)} disabled={busy === h.id || h.onboardingCase === null || !!h.onboardingCase && h.onboardingCase.status !== 'open'} className={`${K_BTN} ml-auto`}>{busy === h.id && <Spinner />}Taken by onboarding</button>
                            : <span className="text-xs text-text-secondary">Taken by {h.takenByName ?? 'onboarding'}{h.takenAt ? ` · ${formatDate(h.takenAt)}` : ''}</span>}
                    </div>
                );
            })}
        </section>
    );
}

function JoiningMessage({orgId,offerId}:{orgId:string;offerId:string}){
 const {notify}=useUi();const [open,setOpen]=useState(false),[kind,setKind]=useState('prejoining'),[venue,setVenue]=useState(''),[contact,setContact]=useState(''),[preview,setPreview]=useState(''),[busy,setBusy]=useState(false);
 const [editor,setEditor]=useState<MessagePreview|null>(null),[edits,setEdits]=useState<MessageEdits>({});
 const send=async(review:boolean)=>{setBusy(true);const r=await api<{preview?:string;editor?:MessagePreview;sent?:boolean}>(`/api/candidates/offers/${offerId}`,{method:'PATCH',json:{orgId,action:'joining_message',kind,venue,contact,preview:review,edits:review?undefined:edits}});setBusy(false);if(!r.ok){notify(r.error,'error');return;}if(review){setPreview(r.data.preview??'');setEditor(r.data.editor??null);setEdits({});}else{setOpen(false);setPreview('');notify('Joining message sent','success');}};
 return <><button className={K_BTN} onClick={()=>setOpen(true)}>Send joining message</button><Dialog open={open} onClose={()=>!busy&&setOpen(false)} title="Joining message" labelId={`joining-message-${offerId}`} footer={<button className={K_BTN_PRIMARY} disabled={busy} onClick={()=>void send(!preview)}>{preview?'Send this message':'Review message'}</button>}>
 <label className={K_LABEL}>Message type<select className={INPUT} value={kind} onChange={e=>{setKind(e.target.value);setPreview('');}}><option value="prejoining">Pre-joining WhatsApp</option><option value="joining_instructions">Joining instructions email</option></select></label>
 <label className={K_LABEL}>Joining venue<input className={INPUT} value={venue} onChange={e=>{setVenue(e.target.value);setPreview('');}}/></label>
 <label className={K_LABEL}>Recruiter contact<input className={INPUT} value={contact} onChange={e=>{setContact(e.target.value);setPreview('');}}/></label>{preview && (editor ? <MessagePreviewEditor preview={editor} edits={edits} onChange={setEdits} disabled={busy}/> : <p className="whitespace-pre-wrap">{preview}</p>)}
 </Dialog></>;
}
