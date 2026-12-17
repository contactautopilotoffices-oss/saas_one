'use client';
import {leadershipCopy,type Audience} from '@/backend/lib/candidates/leadership-copy';
import { MessagePreviewEditor } from './MessagePreviewEditor';
import type { MessageEdits } from '@/backend/lib/candidates/message-edits';
import { positionDesignation } from '@/backend/lib/candidates/position-designation';
import { guidelinesLine, type OutreachSettings } from '@/backend/lib/candidates/outreach-settings';
import ScorecardChannels from './ScorecardChannels';
import { useReviewerAccess, type ReviewerOption as Person } from './useReviewerAccess';
import {ProviderActions} from './ProviderConnections';

import { useDraftState } from './useDraftState';
import LastChanged from './LastChanged';
import React, { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { CalendarClock, Check, Copy, Mic, Search, Video, X } from 'lucide-react';
import { defaultInterviewRound, findStage, interviewRoundOptions, stageGroups, type StageDef } from '@/backend/lib/candidates/stage-list';
import { INTERVIEW_MODE_LABELS, INTERVIEW_MODES, INTERVIEW_STATUS_LABELS, RECOMMENDATION_LABELS, type CandidateRecord, type Interview, type InterviewMode, type InterviewSend, type Position, type PositionMember } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { updateInterview } from './interview-updates';
import CallInsightsView from './CallInsightsView';
import { CandidateOffers } from './OffersView';
import { REMARK_MAX } from './Remarks';
import { StageOptions } from './stage-ui';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, CARD, INPUT, LABEL, Spinner, Tag, useUi, WELL } from './ui';
import { FormGroup, K_FORM_LABEL } from './page-kit';
import { InterviewWhenPicker } from './InterviewWhenPicker';

// The Meeting Assistant's call and recorder, loaded only when opened (they bring the video library with them).
const VideoCall = dynamic(() => import('@/frontend/components/task-manager/meetings/VideoCall'), { ssr: false });
const MeetingRecorder = dynamic(() => import('@/frontend/components/task-manager/meetings/MeetingRecorder'), { ssr: false });
const MeetingReview = dynamic(() => import('@/frontend/components/task-manager/meetings/MeetingReview'), { ssr: false });

/*
 * Schedule interview (owner 2026-11-19; HRMS meeting: "generate meeting links directly within the platform", "both
 * physical and online meeting scheduling in one flow", invites "also sent to the respective hiring managers,
 * potentially via WhatsApp copy-link sharing"). Online makes the Meeting Assistant's video call (one link for
 * everyone); in person names the venue (owner: no hybrid). Invites go only where HR ticks.
 * Owner 2026-11-19, "it must be within the recruitment tab": the candidate's Interviews tab (InterviewsList) joins the
 * call ("Join call") and records an in-person interview ("Record interview") over the Recruitment page, and shows the
 * notes after; HR never goes to the Meeting Assistant, where these meetings are not listed.
 */

/** Tomorrow at 11:00, local, as a datetime-local input wants it. */
function tomorrowAt11(): string {
    const d = new Date(Date.now() + 86_400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T11:00`;
}

/** "Fri, 21 Nov, 11:00 am": the form's India time, shown back. */
export function interviewWhen(local: string): string {
    const d = new Date(`${local}:00+05:30`);
    if (!Number.isFinite(d.getTime())) return local;
    return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

function CopyLink({ url }: { url: string }) {
    const { notify } = useUi();
    const copy = async () => {
        try { await navigator.clipboard.writeText(url); notify('Link copied', 'success'); } catch { notify('Copy did not work: select the link and copy it.', 'error'); }
    };
    return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
            <input readOnly value={url} onFocus={e => e.currentTarget.select()} aria-label="The interview's link" className={`${INPUT} h-9 min-w-0 flex-1 font-mono text-xs`} />
            <button type="button" onClick={() => void copy()} className={`${BTN_SECONDARY} h-9 px-3`}><Copy className="h-4 w-4" />Copy</button>
        </div>
    );
}

export function ScheduleInterviewForm({ orgId, record, position, member, stages, workflowRounds, onCancel, onSaved }: {
    orgId: string; record: CandidateRecord; position: Position; member: PositionMember; stages: StageDef[]; workflowRounds?: string[];
    onCancel: () => void;
    /** The interview was made (the history and the board refetch). `moved` is the stage's name when they were moved too. */
    onSaved: (moved: string | null) => void;
}) {
    const { notify, reportError } = useUi();
    const roundOptions = workflowRounds ?? interviewRoundOptions(position.interviewRounds);
    const roundListId = React.useId();
    const [draftRound,setRound,clearround]=useDraftState(`${orgId}:interview:${member.id}:${member.stage}:round`,() => position.interviewRounds?.[0] ?? defaultInterviewRound(stages, member.stage,position.interviewRounds));
    const round=workflowRounds && !workflowRounds.includes(draftRound) ? workflowRounds[0]??'' : draftRound;
    const [at,setAt,clearat]=useDraftState(`${orgId}:interview:${member.id}:at`,tomorrowAt11);
    const [mode,setMode,clearmode]=useDraftState<InterviewMode>(`${orgId}:interview:${member.id}:mode`,'online');
    const [venue,setVenue,clearvenue]=useDraftState(`${orgId}:interview:${member.id}:venue`,'');
    const [picked, setPicked, clearPicked] = useDraftState<string[]>(`${orgId}:interview:${member.id}:panel`, []);
    const [query, setQuery] = useState('');
    const [showDirectory, setShowDirectory] = useState(false);
    const [directoryError, setDirectoryError] = useState('');
    const [directoryRevision, setDirectoryRevision] = useState(0);
    const [note,setNote,clearnote]=useDraftState(`${orgId}:interview:${member.id}:note`,'');
    const [moveTo,setMoveTo,clearmoveTo]=useDraftState(`${orgId}:interview:${member.id}:moveTo`,'');
    const canWhatsApp = !!record.phone && !record.blacklisted;
    const canEmail = !!record.email && !record.blacklisted;
    const [toWhatsApp, setToWhatsApp, clearToWhatsApp] = useDraftState(`${orgId}:interview:${member.id}:toWhatsApp`, canWhatsApp);
    const [toEmail, setToEmail, clearToEmail] = useDraftState(`${orgId}:interview:${member.id}:toEmail`, canEmail);
    const [panelWhatsApp, setPanelWhatsApp, clearPanelWhatsApp] = useDraftState(`${orgId}:interview:${member.id}:panelWhatsApp`, true);
    // Owner 2026-12-17: the planned length (minutes), linked to the start and end in the picker; a clash can be booked anyway.
    const [length, setLength, clearLength] = useDraftState(`${orgId}:interview:${member.id}:length`, 60);
    const [anyway, setAnyway] = useState(false);
    const [clash, setClash] = useState<string | null>(null);
    const [toInterviewers, setToInterviewers, clearToInterviewers] = useDraftState(`${orgId}:interview:${member.id}:toInterviewers`, true);
    const [saving, setBusy] = useState(false);
    const [done, setDone] = useState<{ interview: Interview; sent: InterviewSend[]; moved: string | null } | null>(null);

    const [settings,setSettings]=useState<OutreachSettings|null>(null);
    const [edits,setEdits]=useState<MessageEdits>({});
    const invite=settings?.templates.find(t=>t.id===settings.interview.inviteTemplateId && t.channel==='whatsapp');
    const emailInvite=settings?.templates.find(t=>t.id==='email_interview_invite' && t.channel==='email');
    const { people, setPeople, choose, activating } = useReviewerAccess(orgId);
    const busy = saving || activating;
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{settings:OutreachSettings}>('/api/candidates/outreach/settings'+qs({orgId}),{signal:ctrl.signal}).then(res=>{
            if(res.ok && !ctrl.signal.aborted)setSettings(res.data.settings);
        });
        void api<{ people: Person[] }>(`/api/candidates/interviews${qs({ orgId, people: '1' })}`, { signal: ctrl.signal }).then(res => {
            if (!ctrl.signal.aborted) setPeople(res.ok ? res.data.people : []);
        });
        return () => ctrl.abort();
    }, [orgId, directoryRevision, setPeople]);
    const shown = useMemo(() => {
        const q = query.trim().toLowerCase();
        const list = people ?? [];
        return q ? list.filter(p => p.name.toLowerCase().includes(q) || (p.department ?? '').toLowerCase().includes(q)) : list;
    }, [people, query]);
    const choices = stageGroups(stages).map(g => ({ ...g, stages: g.stages.filter(x => x.key !== member.stage && !x.needsRemark) })).filter(g => g.stages.length);
    const [previewChannel,previewVia]=useState('Email');
    const [notifyLeaders,tick]=useState(true);
    const [audience,setAudience]=useState<{people:Audience[];department:string;title:string}|null>(null);
    const [loadError,setLoadError]=useState('');
    useEffect(()=>{
        const ctrl=new AbortController();
        setAudience(null);setLoadError('');
        void api<NonNullable<typeof audience>>('/api/candidates/interviews'+qs({orgId,leadership:position.id}),{signal:ctrl.signal}).then(res=>{
            if(!ctrl.signal.aborted){if(res.ok)setAudience(res.data);else setLoadError(res.error)}
        });
        return ()=>ctrl.abort();
    },[orgId,position.id]);
    const recipients=audience?.people??[];
    const leadershipCount=notifyLeaders?recipients.reduce((n,p)=>n+1+Number(p.email)+Number(p.whatsapp),0):0;
    const preview=leadershipCopy('Scheduled',record.fullName,audience?.title??position.title,audience?.department??'',round,at,picked.map(id=>people?.find(p=>p.id===id)?.name).filter(Boolean).join(', '),mode,venue);
    const first = record.fullName.split(' ')[0];
    const save = async () => {
        if (!at || !round.trim() || busy) return;
        setBusy(true);
        const res = await api<{ interview: Interview; sent: InterviewSend[] }>('/api/candidates/interviews', {
            json: {
                orgId, leadershipIds:notifyLeaders?recipients.map(p=>p.id):[], applicationId: record.id, positionId: position.id, round: round.trim(), at, durationMinutes: length, bookAnyway: anyway && !!clash, mode, edits,
                ...(venue.trim() ? { venue: venue.trim() } : {}), interviewerIds: [...picked], ...(note.trim() ? { note: note.trim() } : {}),
                ...(moveTo ? { moveTo } : {}), notify: { whatsapp: toWhatsApp && canWhatsApp, email: toEmail && canEmail, interviewers: toInterviewers, panelWhatsApp },
            },
        });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        const moved = moveTo ? findStage(stages, moveTo)?.name ?? null : null;
        clearPicked(); clearToWhatsApp(); clearToEmail(); clearPanelWhatsApp(); clearToInterviewers(); clearLength(); setAnyway(false);
        clearround();clearat();clearmode();clearvenue();clearnote();clearmoveTo();
        setDone({ ...res.data, moved });
        onSaved(moved);
    };

    if (done) {
        const failed = done.sent.filter(s => !s.ok);
        return (
            <div className={`${WELL} mt-3 space-y-3 px-3 py-3`}>
                <p className="flex items-center gap-x-2 text-sm font-semibold text-text-primary"><Check className="h-4 w-4 text-green-700" aria-hidden />Interview scheduled: {done.interview?.round ?? round}, {interviewWhen(at)}{done.moved ? ` · moved to ${done.moved}` : ''}</p>
                {done.interview?.joinUrl && (
                    <div>
                        <p className={LABEL}>The link, for everyone: interviewers go straight in, {first} waits to be let in</p>
                        <div className="mt-1.5"><CopyLink url={done.interview.joinUrl} /></div>
                    </div>
                )}
                {done.sent.length > 0 && (
                    <ul className="space-y-1">
                        {done.sent.map((s, i) => (
                            <li key={i} className="flex items-start gap-x-2 text-sm">
                                {s.ok ? <Check className="mt-0.5 h-4 w-4 shrink-0 text-green-700" aria-hidden /> : <X className="mt-0.5 h-4 w-4 shrink-0 text-red-700" aria-hidden />}
                                <span className="text-text-primary">{s.channel === 'whatsapp' ? 'WhatsApp' : 'Email'} to {s.name}{s.to === 'interviewer' ? ' (interviewer)' : ''}{s.ok ? ' sent' : ' not sent'}{s.note ? <span className="text-text-secondary">: {s.note}</span> : null}</span>
                            </li>
                        ))}
                    </ul>
                )}
                {failed.length > 0 && <p className="text-xs text-text-secondary">Share the link above by hand where a message did not go.</p>}
                <div className="flex justify-end"><button type="button" onClick={onCancel} className={BTN_PRIMARY}>Done</button></div>
            </div>
        );
    }

    // Phase 4 (owner 2026-11-30): the scheduler as a white card of three groups (when and how · who · the invite), the same
    // shape as the other Recruitment forms. Every field, rule and button is the one from before.
    return (
        <div className="mt-3 space-y-3 rounded-2xl bg-surface px-4 py-4 ring-1 ring-inset ring-border-subtle">
            <p className="flex items-center gap-x-2 text-[15px] font-semibold text-text-primary"><CalendarClock className="h-4 w-4 text-primary" aria-hidden />Schedule an interview</p>
            <FormGroup step={1} title="When and how">
            <div className="grid gap-2">
                <label className="block sm:max-w-[calc(50%-0.25rem)]"><span className={K_FORM_LABEL}>Round</span>
                    {workflowRounds || position.interviewRounds?.length ? <select value={round} onChange={e => setRound(e.target.value)} className={`${INPUT} mt-1`}>{roundOptions.map(r => <option key={r}>{r}</option>)}</select> : <>
                        <input list={roundListId} value={round} onChange={e => setRound(e.target.value)} maxLength={60} placeholder="L1" className={`${INPUT} mt-1`} />
                        <datalist id={roundListId}>{roundOptions.map(r => <option key={r} value={r} />)}</datalist>
                    </>}
                </label>
                <InterviewWhenPicker orgId={orgId} applicationId={record.id} positionId={position.id} panel={picked} holidays={settings?.holidays ?? []}
                    at={at} onAt={setAt} length={length} onLength={setLength} anyway={anyway} onAnyway={setAnyway} onClash={setClash} />
            </div>
            <div role="radiogroup" aria-label="How" className="mt-2 grid gap-1.5 sm:grid-cols-2">
                {INTERVIEW_MODES.map(m => (
                    <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
                        className={`${BTN_SECONDARY} h-auto min-h-10 justify-start whitespace-normal px-3 py-2 text-left text-xs ${mode === m ? 'ring-[1.5px] ring-inset ring-primary' : ''}`}>
                        {m === 'online' ? <Video className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <Mic className="h-3.5 w-3.5 shrink-0" aria-hidden />}{INTERVIEW_MODE_LABELS[m]}
                    </button>
                ))}
            </div>
            <p className="mt-1 text-xs text-text-tertiary">
                {mode === 'online'
                    ? 'Join the video call from the candidate’s Interviews tab. Signed-in panel members can admit the candidate and guests. The recording and notes appear in Interviews.'
                    : 'No video call. When it starts, press “Record interview” in the candidate’s Interviews tab; the notes show there after.'}
            </p>
            {mode === 'in_person' && (
                <label className="mt-2 block"><span className={K_FORM_LABEL}>Where</span>
                    <input value={venue} onChange={e => setVenue(e.target.value)} maxLength={200} placeholder="e.g. Autopilot Offices, 3rd floor meeting room, Vadodara" className={`${INPUT} mt-1`} />
                </label>
            )}
            </FormGroup>

            <FormGroup step={2} title="Who" hint={picked.length > 0 ? `${picked.length} picked` : 'up to 10 interviewers'}>
            <div>
                <p className={K_FORM_LABEL}>Interviewers</p>
                {picked.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1.5">
                        {[...picked].map(id => {
                            const p = people?.find(x => x.id === id);
                            return <button key={id} type="button" onClick={() => setPicked(ids => ids.filter(value => value !== id))} className="inline-flex h-7 items-center gap-x-1 rounded-full bg-surface px-2.5 text-xs font-semibold text-text-primary ring-1 ring-inset ring-border-subtle hover:ring-error" aria-label={`Remove ${p?.name ?? 'interviewer'}`}>{p?.name ?? '…'}<X className="h-3 w-3" aria-hidden /></button>;
                        })}
                    </div>
                )}
                <div className="relative mt-1.5">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary" aria-hidden />
                    <input value={query} onFocus={() => setShowDirectory(true)} onKeyDown={e => { if (e.key === 'Escape') setShowDirectory(false); }}
                        onChange={e => { setQuery(e.target.value); setShowDirectory(true); }} placeholder="Search by name or department" aria-label="Search the interviewers" className={`${INPUT} pl-9`} />
                </div>
                {directoryError && <div role="alert">{directoryError} <button type="button" className={BTN_GHOST} onClick={() => setDirectoryRevision(n => n + 1)}>Retry</button></div>}
                {showDirectory && !directoryError && (
                    <ul className="mt-1 max-h-48 overflow-y-auto rounded-xl bg-surface ring-1 ring-inset ring-border">
                        {shown.map(p => {
                            const on = picked.includes(p.id);
                            return (
                                <li key={p.id}>
                                    <button type="button" disabled={busy || (!on && picked.length >= 10)} onClick={() => void choose(p, () => { setPicked(ids => on ? ids.filter(id => id !== p.id) : [...ids, p.id]); setQuery(''); setShowDirectory(false); })}
                                        className="flex w-full items-center gap-x-2 px-3 py-2 text-left text-sm hover:bg-surface-elevated">
                                        <span className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${on ? 'border-primary bg-primary text-white' : 'border-border'}`}>{on && <Check className="h-3 w-3" />}</span>
                                        <span className="min-w-0 flex-1 break-words font-medium text-text-primary">{p.name}{p.guest ? ' · Guest scorecard link' : p.inactiveRole && ' · Inactive'}</span>
                                        {p.department && <span className="shrink-0 text-xs text-text-tertiary">{p.department}</span>}
                                    </button>
                                </li>
                            );
                        })}
                        {!shown.length && <li className="px-3 py-2 text-sm text-text-tertiary">{people === null ? 'Loading Employee Directory…' : 'No matching employees found in the Employee Directory.'}</li>}
                    </ul>
                )}
            </div>
            </FormGroup>

            <FormGroup step={3} title="The invite">
            <label className="block"><span className={K_FORM_LABEL}>Note <span className="font-medium normal-case tracking-normal text-text-tertiary">· optional, for the interviewers and the history</span></span>
                <textarea rows={4} value={note} onChange={e => setNote(e.target.value)} maxLength={REMARK_MAX} placeholder="What this round should check" className={`${INPUT} mt-1`} />
            </label>
            {choices.length > 0 && (
                <label className="mt-2 block"><span className={K_FORM_LABEL}>Also move to <span className="font-medium normal-case tracking-normal text-text-tertiary">· optional</span></span>
                    <select value={moveTo} onChange={e => setMoveTo(e.target.value)} className={`${INPUT} mt-1`}>
                        <option value="">Keep at {findStage(stages, member.stage)?.name ?? 'this stage'}</option>
                        <StageOptions groups={choices} />
                    </select>
                </label>
            )}

            <fieldset className="mt-3">
                <legend className={K_FORM_LABEL}>Send the invite</legend>
                {/* Owner 2026-12-17: one row per recipient, one pill per channel (filled when on, greyed with the reason when not possible). */}
                <div className="mt-1.5 space-y-1.5">
                    {[
                        { who: first, hint: 'the candidate', pills: [
                            { label: 'WhatsApp', on: toWhatsApp && canWhatsApp, set: setToWhatsApp, off: canWhatsApp ? null : record.blacklisted ? 'Blacklisted' : 'No mobile number' },
                            { label: 'Email', on: toEmail && canEmail, set: setToEmail, off: canEmail ? null : record.blacklisted ? 'Blacklisted' : 'No email address' },
                        ] },
                        { who: 'Interviewers', hint: picked.length ? `${picked.length} on the panel` : 'pick them above', pills: [
                            { label: 'WhatsApp', on: panelWhatsApp && picked.length > 0, set: setPanelWhatsApp, off: picked.length ? null : 'Pick interviewers above' },
                            { label: 'Email', on: toInterviewers && picked.length > 0, set: setToInterviewers, off: picked.length ? null : 'Pick interviewers above' },
                        ] },
                    ].map(row => (
                        <div key={row.who} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl bg-surface-elevated px-3 py-2">
                            <span className="min-w-0 flex-1 text-sm font-semibold text-text-primary">{row.who} <span className="text-xs font-normal text-text-tertiary">· {row.hint}</span></span>
                            {row.pills.map(p => (
                                <button key={p.label} type="button" disabled={!!p.off} aria-pressed={p.on} title={p.off ?? undefined} onClick={() => p.set(!p.on)}
                                    className={`inline-flex h-8 items-center gap-x-1 rounded-full px-3 text-xs font-semibold ${p.off ? 'cursor-not-allowed bg-muted text-text-tertiary ring-1 ring-dashed ring-border'
                                        : p.on ? 'bg-primary text-white' : 'bg-surface text-text-primary ring-1 ring-inset ring-border'}`}>
                                    {p.on && <Check className="h-3.5 w-3.5" aria-hidden />}{p.label}{p.off && <span className="font-normal">· {p.off}</span>}
                                </button>
                            ))}
                        </div>
                    ))}
                </div>
                <div className="mt-3 rounded-xl border border-border p-3 text-sm">
                    <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={notifyLeaders} onChange={e=>tick(e.target.checked)}/>Notify department leadership for this round</label>
                    <p className="mt-1 text-xs text-text-secondary">{loadError||(!audience?'Checking recipients…':recipients.map(p=>p.name).join(', ')||'No active recipients. Check the department in HR Configs.')}</p>
                    {notifyLeaders&&recipients.length>0&&<details className="mt-2"><summary className="cursor-pointer font-semibold">Preview leadership messages</summary>
                      {recipients.map(p=><p key={p.id} className="text-xs mt-2">{p.name} · {['In-app',p.email&&'Email',p.whatsapp&&'WhatsApp'].filter(Boolean).join(' · ')}</p>)}
                      <div className="mt-3 flex flex-wrap gap-2">{['Email','WhatsApp','In-app'].map(channel=><button type="button" key={channel} className={previewChannel===channel?BTN_PRIMARY:BTN_GHOST} aria-pressed={previewChannel===channel} onClick={()=>previewVia(channel)}>{channel}</button>)}</div>
                      <div className="mt-2 space-y-1 bg-surface-elevated p-3 rounded-lg" aria-live="polite">
                        {previewChannel==='WhatsApp'?<>
                          <b>WhatsApp template details</b>
                          {recipients.filter(p=>p.whatsapp).map(p=><p key={p.id}>{preview.whatsapp(p.name,'[Secure link]').join(' · ')}</p>)}
                          {!recipients.some(p=>p.whatsapp)&&<p>No valid mobile numbers.</p>}
                        </>:previewChannel==='Email'&&!recipients.some(p=>p.email)?'No email addresses.':<><b>{preview.title}</b>{previewChannel==='In-app'?<p>{preview.details.slice(0,500)}</p>:<>{preview.rows.map(([label,value])=><p key={label}>{label} · {value}</p>)}<strong>{preview.link}</strong><p>Sign in to view the full details, CV and job description.</p></>}</>}
                      </div>
                      <p className="mt-2 text-xs">The secure link is generated when scheduled. Includes rescheduling, cancellations and a report once AI analysis and all scorecards are ready.</p>
                    </details>}
                </div>
                <p className="mt-1.5 text-xs text-text-secondary">
                    {(() => {
                        const count = leadershipCount + (toWhatsApp && canWhatsApp ? 1 : 0) + (toEmail && canEmail ? 1 : 0) + (picked.length ? ((panelWhatsApp ? 1 : 0) + (toInterviewers ? 1 : 0)) * picked.length : 0);
                        return count ? `${count} ${count === 1 ? 'message' : 'messages'} will go out.` : 'No messages will go out.';
                    })()}
                </p>
                <p className="mt-1 text-xs text-text-tertiary">You also get the link to copy or share on WhatsApp once it is scheduled.</p>
                {!!picked.length&&(panelWhatsApp||toInterviewers)&&<details className="mt-3 text-sm">
                    <summary className="cursor-pointer font-semibold">Preview interviewer invites</summary>
                    <p>{preview.details}</p>
                    {toInterviewers&&<p>Email · Interview: {record.fullName} · {round} · {interviewWhen(at)} · Personal scorecard link {note&&' · '+note}</p>}
                    {panelWhatsApp&&<p>WhatsApp · {record.fullName} · {position.title} · {round} · {interviewWhen(at)} · {mode==='online'?'[Video link]':venue}</p>}
                </details>}
                {settings && ((toWhatsApp && canWhatsApp) || (toEmail && canEmail)) && <details className="mt-3">
                    <summary className="cursor-pointer text-sm font-semibold">Review candidate invite</summary>
                    <MessagePreviewEditor edits={edits} onChange={setEdits} preview={{
                        whatsappTemplate:toWhatsApp && canWhatsApp ? invite : null,
                        emailTemplate:toEmail && canEmail && emailInvite ? {subject:emailInvite.subject ?? '',body:emailInvite.body} : null,
                        values:{first_name:first,full_name:record.fullName,role:positionDesignation(position),company:settings.companyName,
                            round,interview_time:interviewWhen(at),location:venue,interview_page:'[Interview details]',company_profile:settings.companyProfileUrl,
                            guidelines:guidelinesLine(mode==='online'?settings.interview.guidelinesOnline:settings.interview.guidelinesInPerson)},
                    }}/></details>}
            </fieldset>
            </FormGroup>

            <div className="flex justify-end gap-x-2">
                <button type="button" onClick={onCancel} disabled={busy} className={BTN_GHOST}>Cancel</button>
                <button type="button" onClick={() => void save()} disabled={busy || (notifyLeaders&&!audience) || !at || !round.trim() || (mode === 'in_person' && !venue.trim()) || (!!clash && !anyway)} title={clash && !anyway ? 'Pick a free time, or use Book anyway' : undefined} className={BTN_PRIMARY}>{busy && <Spinner />}Schedule interview</button>
            </div>
        </div>
    );
}

const STATUS_WORDS: Record<string, string> = {
    scheduled: 'Not started', live: 'In the call now', recording: 'Recording', uploaded: 'Writing the notes', transcribing: 'Writing the notes',
    identifying: 'Writing the notes', extracting: 'Writing the notes', ready: 'Notes ready', failed: 'Not recorded', discarded: 'Meeting deleted', deleted: 'Meeting deleted',
};

/** Over the Recruitment page: the call or the recorder, with nothing else around it. */
function Overlay({ dark, children }: { dark: boolean; children: React.ReactNode }) {
    return <div data-meeting-surface role="dialog" aria-label="Recruitment interview" aria-modal="true" className={`fixed inset-0 z-50 overflow-y-auto ${dark ? 'bg-zinc-950' : 'bg-surface px-4 py-6 sm:py-10'}`}>{children}</div>;
}

/** The candidate's Interviews tab: each interview, Join call / Record interview, its link while it is ahead, its analysis and notes once written. */
export function InterviewsList({ orgId, record, nonce, onRecord }: { orgId: string; record: CandidateRecord; nonce: number; onRecord?: (record: CandidateRecord) => void }) {
    const { notify, reportError } = useUi();
    const [reload, setReload] = useState(0);
    const [retrying, setRetrying] = useState<string | null>(null);
    const [opened, setOpened] = useState<null | { kind: 'call' | 'notes'; meetingId: string } | { kind: 'record'; meetingId: string; title: string; people: { id: string; name: string; department: string | null }[] }>(null);
    const [starting, setStarting] = useState<string | null>(null);
    const close = () => { setOpened(null); setReload(n => n + 1); };
    const retryAnalysis = async (callId: string) => {
        if (retrying) return;
        setRetrying(callId);
        const res = await api(`/api/candidates/calls/${encodeURIComponent(callId)}/retry`, { json: { orgId } });
        setRetrying(null);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        notify('Analysing the interview again', 'info');
        setReload(n => n + 1);
    };
    const record_ = async (i: Interview) => {
        if (starting) return;
        setStarting(i.id);
        const [res, people] = await Promise.all([
            api<{ meetingId: string; title: string }>('/api/candidates/interviews/record', { json: { orgId, candidateId: record.candidateId, interviewId: i.id } }),
            api<{ people: Person[] }>(`/api/candidates/interviews${qs({ orgId, people: '1' })}`),
        ]);
        setStarting(null);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        setOpened({ kind: 'record', meetingId: res.data.meetingId, title: res.data.title, people: (people.ok ? people.data.people : []).map(p => ({ id: p.id, name: p.name, department: p.department ?? null })) });
    };
    // `at`: when the list was loaded (the links of interviews more than 3 hours past are not shown)
    const [state, setState] = useState<{ id: string; list: Interview[]; error: string; at: number } | null>(null);
    const [open, setOpen] = useState<Record<string, boolean>>({});
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ interviews: Interview[] }>(`/api/candidates/interviews${qs({ orgId, candidateId: record.candidateId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (res.ok) setState({ id: record.candidateId, list: res.data.interviews, error: '', at: Date.now() });
            else { if (res.noAccess) reportError(res); setState({ id: record.candidateId, list: [], error: res.error, at: Date.now() }); }
        });
        return () => ctrl.abort();
    }, [orgId, record.candidateId, nonce, reload, reportError]);
    const list = state?.id === record.candidateId ? state.list : null;
    const processing = list?.some(i =>
        (i.meeting && ((i.status ?? 'scheduled') === 'scheduled' && i.meeting.status === 'live' || ['uploaded', 'transcribing', 'identifying', 'extracting'].includes(i.meeting.status))) ||
        (i.analysis && ['uploaded', 'transcribing', 'analysing'].includes(i.analysis.status)),
    ) ?? false;
    const awaitingAnalysis = list?.some(i => i.meeting?.status === 'ready' && !i.analysis);
    useEffect(() => {
        if (!awaitingAnalysis || opened) return;
        const timer = window.setInterval(() => setReload(n => n + 1), 10_000);
        const limit = window.setTimeout(() => window.clearInterval(timer), 120_000);
        return () => { window.clearInterval(timer); window.clearTimeout(limit); };
    }, [awaitingAnalysis, opened, record.candidateId]);
    useEffect(() => {
        if (!processing || opened) return;
        const timer = window.setInterval(() => setReload(n => n + 1), 10_000);
        return () => window.clearInterval(timer);
    }, [processing, opened]);
    if (opened?.kind === 'notes') {
        return <Overlay dark={false}><MeetingReview space="hr" meetingId={opened.meetingId} onBack={close} backLabel="Back to candidate"
            onContinueRecording={(meetingId, title) => setOpened({ kind: 'record', meetingId, title, people: [] })} /></Overlay>;
    }
    if (opened?.kind === 'call') {
        return <Overlay dark><VideoCall meetingId={opened.meetingId} onClose={close} notesWhere="in the candidate’s Interviews tab in Recruitment" /></Overlay>;
    }
    if (opened?.kind === 'record') {
        return (
            <Overlay dark={false}>
                <MeetingRecorder space="hr" meetingId={opened.meetingId} title={opened.title} people={opened.people} onDone={close} onBack={close} onDiscarded={close} />
            </Overlay>
        );
    }
    if (list === null) return <p className="flex items-center gap-x-2 text-sm text-text-tertiary"><Spinner className="h-3.5 w-3.5" />Loading</p>;
    if (state?.error) return <p role="alert" className="text-sm text-error">{state.error}</p>;
    if (!list.length) return <p className="text-sm text-text-tertiary">No interviews yet.</p>;
    return (
        <ul className="space-y-2.5">
            {list.map(i => {
                const ahead = Date.parse(`${i.at}:00+05:30`) > (state?.at ?? 0) - 3 * 3_600_000;
                if (i.kind === 'salary') return <li key={i.id} className={`${CARD} px-4 py-3`}>
                    <strong className="text-sm">Salary discussion · {interviewWhen(i.at)}</strong>
                    <p className="text-sm text-text-secondary">{i.positionTitle}</p>
                    {ahead && i.joinUrl && <a href={i.joinUrl} className={`${BTN_PRIMARY} mt-2`} target="_blank" rel="noreferrer">Join salary discussion</a>}
                </li>;
                const summary = i.meeting?.summary;
                const analysis = i.analysis ?? null;
                const analysisWorking = analysis && ['uploaded', 'transcribing', 'analysing'].includes(analysis.status);
                const scheduled = (i.status ?? 'scheduled') === 'scheduled';
                const meetingStatus = i.meeting?.status;
                const statusLabel = analysis?.status === 'done' && analysis.result
                    ? 'Analysis ready'
                    : analysisWorking
                        ? 'Analysing interview'
                        : analysis?.status === 'failed'
                            ? 'Analysis failed'
                            : meetingStatus && (scheduled || !['scheduled', 'live', 'recording'].includes(meetingStatus)) ? (STATUS_WORDS[meetingStatus] ?? meetingStatus) : null;
                const statusTone = analysis?.status === 'done' && analysis.result
                    ? 'text-green-800'
                    : analysis?.status === 'failed' || i.meeting?.status === 'failed'
                        ? 'text-red-800'
                        : i.meeting?.status === 'ready'
                            ? 'text-green-800'
                            : 'text-text-secondary';
                return (
                    <li key={i.id} className={`${CARD} px-4 py-3`}>
                        <LastChanged orgId={orgId} table="recruitment_interviews" id={i.id} version={i.status}/>
                        <ProviderActions orgId={orgId} id={i.id} kind="interview"/>
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <span className="text-sm font-semibold text-text-primary">{i.round ?? 'Interview'} · {interviewWhen(i.at)}</span>
                            <span className="text-xs text-text-secondary">{[i.positionTitle, i.mode && (INTERVIEW_MODE_LABELS as Record<string, string>)[i.mode], i.venue].filter(Boolean).join(' · ')}</span>
                            {statusLabel && <span className={`ml-auto text-xs font-semibold ${statusTone}`}>{statusLabel}</span>}
                        </div>
                        {(i.interviewers || i.byName) && <p className="mt-0.5 text-xs text-text-secondary">{i.interviewers ? `With ${i.interviewers}` : ''}{i.interviewers && i.byName ? ' · ' : ''}{i.byName ? `scheduled by ${i.byName}` : ''}</p>}
                        {i.note && <p className="mt-1 text-xs italic text-text-secondary">“{i.note}”</p>}
                        {i.meetingId && i.meeting && !['scheduled', 'live', 'recording', 'deleted', 'discarded'].includes(i.meeting.status) && (
                            <button type="button" className={`${BTN_SECONDARY} mt-2`} onClick={() => setOpened({ kind: 'notes', meetingId: i.meetingId! })}>Full notes and transcript</button>
                        )}
                        {scheduled && i.mode === 'online' && i.meetingId && ahead && (!i.meeting || i.meeting.status === 'scheduled' || i.meeting.status === 'live') && (
                            <div className="mt-2.5 space-y-2">
                                <button type="button" onClick={() => setOpened({ kind: 'call', meetingId: i.meetingId! })} className={BTN_PRIMARY}><Video className="h-4 w-4" />{i.meeting?.status === 'live' ? 'Join the call now' : 'Join call'}</button>
                                {i.joinUrl && <CopyLink url={i.joinUrl} />}
                            </div>
                        )}
                        {i.status !== 'cancelled' && i.status !== 'no_show' && i.mode === 'in_person' && (!i.meeting || ['recording', 'failed', 'deleted', 'discarded'].includes(i.meeting.status)) && (
                            <div className="mt-2.5">
                                <button type="button" onClick={() => void record_(i)} disabled={!!starting} className={BTN_PRIMARY}>
                                    {starting === i.id ? <Spinner /> : <Mic className="h-4 w-4" />}{i.meeting?.status === 'recording' ? 'Continue recording' : 'Record interview'}
                                </button>
                                <p className="mt-1 text-xs text-text-tertiary">Press it when the interview starts, with this laptop or phone in the room.</p>
                            </div>
                        )}
                        {!analysis && i.meeting?.status === 'ready' && <button type="button" className={BTN_GHOST}
                            onClick={() => setReload(n => n + 1)}>Check for AI analysis</button>}
                        {analysis?.status === 'failed' && (
                            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-error">
                                <span>{analysis.error ?? 'Could not analyse the interview.'}</span>
                                <button type="button" onClick={() => void retryAnalysis(analysis.id)} disabled={retrying === analysis.id} className="font-semibold text-primary-dark hover:underline disabled:opacity-50">
                                    {retrying === analysis.id ? 'Retrying…' : 'Retry analysis'}
                                </button>
                            </div>
                        )}
                        {summary && (
                            <details className="mt-2">
                                <summary className="cursor-pointer text-sm font-semibold text-primary-dark hover:underline">Meeting notes</summary>
                                <div className={`${WELL} mt-2 space-y-2 px-3 py-3 text-sm text-text-primary`}>
                                    <p className="whitespace-pre-line leading-relaxed">{summary.summary}</p>
                                    {summary.decisions.length > 0 && <div><p className={LABEL}>Decisions</p><ol className="mt-1 list-decimal space-y-0.5 pl-5">{summary.decisions.map((d, k) => <li key={k}>{d}</li>)}</ol></div>}
                                    {summary.openQuestions.length > 0 && <div><p className={LABEL}>Open questions</p><ol className="mt-1 list-decimal space-y-0.5 pl-5">{summary.openQuestions.map((d, k) => <li key={k}>{d}</li>)}</ol></div>}
                                </div>
                            </details>
                        )}
                        {analysis?.status === 'done' && analysis.result && (
                            <div className="mt-2">
                                <button type="button" onClick={() => setOpen(o => ({ ...o, [i.id]: !o[i.id] }))} aria-expanded={!!open[i.id]} className="text-sm font-semibold text-primary-dark hover:underline">
                                    {open[i.id] ? 'Hide interview analysis' : 'Read interview analysis'}
                                </button>
                                {open[i.id] && (
                                    <div className="mt-2 space-y-3">
                                        <CallInsightsView
                                            orgId={orgId}
                                            call={analysis}
                                            record={record}
                                            onApplied={(_updated, saved) => { if (saved) onRecord?.(saved); setReload(n => n + 1); }}
                                        />
                                        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-tertiary">
                                            <span>Advisory only: the AI never changes a status.</span>
                                            {analysis.language && <><span aria-hidden>·</span><span>{analysis.language}</span></>}
                                            {analysis.model && <><span aria-hidden>·</span><span>Model {analysis.model.replace(/^anthropic:/, '')}</span></>}
                                            <span aria-hidden>·</span>
                                            <button type="button" onClick={() => void retryAnalysis(analysis.id)} disabled={retrying === analysis.id} className="font-semibold text-primary-dark hover:underline disabled:opacity-50">
                                                {retrying === analysis.id ? 'Retrying…' : 'Read it again'}
                                            </button>
                                        </p>
                                    </div>
                                )}
                            </div>
                        )}
                        <InterviewFollowUp orgId={orgId} interview={i} onChanged={change => {
                            setState(current => current && { ...current, list: current.list.map(iv => iv.id === i.id ? { ...iv, ...change } : iv) });
                            setReload(n => n + 1);
                        }} />
                    </li>
                );
            })}
            <li><CandidateOffers orgId={orgId} record={record} interviews={list} /></li>
        </ul>
    );
}

/**
 * Owner 2026-11-21 (spec Stage 6): the interview's status (done, no-show, cancelled), moving it to a new time (the
 * candidate and the panel are told), and the panel's scorecards (HR sees them all; each interviewer fills theirs from
 * the link in their invite).
 */
function InterviewFollowUp({ orgId, interview: i, onChanged }: { orgId: string; interview: Interview; onChanged: (change: Partial<Pick<Interview, 'status' | 'statusReason'>>) => void }) {
    const { notify } = useUi();
    const [saving, setBusy] = useState(false);
    const [moving, setMoving] = useState(false);
    const [at, setAt] = useState(i.at);
    const [reason, setReason] = useState('');
    const [manualCopy, setManualCopy] = useState<{ id: string; url: string } | null>(null);
    const [adding, setAdding] = useState(false);
    const { people, setPeople, choose, activating } = useReviewerAccess(orgId);
    const busy = saving || activating;
    const [selected, setSelected] = useState('');
    const [scorecardChannels, setScorecardChannels] = useState<('email' | 'whatsapp')[]>(['email']);
    const [sentNow, setSentNow] = useState<Set<string>>(() => new Set());
    if (!i.followUpId) return null;
    const status = i.status ?? 'scheduled';
    const share = async (scorecardId: string, action: 'copy' | 'email' | 'invite' | 'whatsapp') => {
        setBusy(true);
        try {
            const res = await api<{ url?: string; email?: string; sent?: InterviewSend; sentByWhatsApp?: boolean }>('/api/candidates/interviews/follow-up', { json: { orgId, scorecardId, action } });
            if (!res.ok) { notify(res.error, 'error'); return; }
            if (res.data.sent) {
                const sent = res.data.sent;
                notify(sent.ok ? `Invite and scorecard sent to ${sent.name}` : sent.note ?? 'The invite could not be sent.', sent.ok ? 'success' : 'error');
                return;
            }
            if (res.data.url) {
                try {
                    await navigator.clipboard.writeText(res.data.url);
                    setManualCopy(null);
                    notify('Scorecard link copied', 'success');
                } catch {
                    setManualCopy({ id: scorecardId, url: res.data.url });
                    notify('Select and copy the scorecard link below.', 'info');
                }
            } else if (res.data.email || res.data.sentByWhatsApp) {
                setSentNow(prev => new Set(prev).add(scorecardId));
                notify(res.data.email ? `Scorecard link emailed to ${res.data.email}` : 'Scorecard link sent by WhatsApp', 'success');
            }
        } finally { setBusy(false); }
    };
    const patch = async (json: Record<string, unknown>, done: string) => {
        setBusy(true);
        const res = await updateInterview(orgId, i.followUpId!, json);
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        const delivery = res.data.told ? ` · ${res.data.told} sent` : '';
        const warning = res.data.scorecardWarning ?? res.data.warning;
        notify(`${done}${delivery}${warning ? ` · ${warning}` : ''}`, res.data.scorecardWarning ? 'error' : res.data.warning ? 'info' : 'success');
        setMoving(false); setReason('');
        onChanged(res.data.status ? { status: res.data.status, statusReason: typeof json.reason === 'string' ? json.reason : null } : {});
    };
    const openAdd = async () => {
        setAdding(true);
        setMoving(false);
        setSelected('');
        if (people) return;
        const res = await api<{ people: Person[] }>(`/api/candidates/interviews${qs({ orgId, people: 'organization', includeInactive: '1' })}`);
        if (res.ok) setPeople(res.data.people);
        else { setAdding(false); notify(res.error, 'error'); }
    };
    const add = async () => {
        if (!selected || busy) return;
        setBusy(true);
        try {
            const res = await updateInterview(orgId, i.followUpId!, { interviewerId: selected });
            if (!res.ok) { notify(res.error, 'error'); return; }
            const sent = res.data.sent;
            if (sent?.ok) notify(`${sent.name} added. Invite and scorecard sent.`, 'success');
            else notify(`${sent?.name ?? 'Interviewer'} added. ${sent?.note ?? 'Invite delivery could not be confirmed.'} Use Resend invite on their scorecard.`, 'error');
            setAdding(false);
            onChanged({});
        } finally { setBusy(false); }
    };
    const cards = i.scorecards ?? [];
    const submitted = cards.filter(c => c.submittedAt);
    const available = people?.filter(person => !i.interviewerIds?.includes(person.id));
    return (
        <div className="mt-2.5 border-t border-border-subtle pt-2.5">
            <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${status === 'done' ? 'bg-green-50 text-green-800' : status === 'scheduled' ? 'bg-surface-elevated text-text-secondary' : 'bg-muted text-slate-700'}`}>{INTERVIEW_STATUS_LABELS[status]}</span>
                {i.statusReason && <span className="text-xs text-text-secondary">“{i.statusReason}”</span>}
                {/* Owner 2026-11-24: the candidate's answer on their interview page */}
                {status === 'scheduled' && i.rsvp && <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${i.rsvp === 'yes' ? 'bg-green-50 text-green-800' : 'bg-rose-50 text-rose-800'}`} title={i.rsvpNote ?? undefined}>{i.rsvp === 'yes' ? 'Confirmed' : `Cannot attend${i.rsvpNote ? `: ${i.rsvpNote}` : ''}`}</span>}
                {status === 'scheduled' && (
                    <span className="ml-auto flex flex-wrap gap-1">
                        <ScorecardChannels selected={scorecardChannels} onChange={setScorecardChannels} disabled={busy} />
                        <button type="button" onClick={() => void patch({ status: 'done', scorecardChannels }, 'Marked done')} disabled={busy} title={scorecardChannels.length ? undefined : 'Marks the interview Done without sending scorecards; they are not mandatory unless sent later'} className={`${BTN_GHOST} h-8`}><Check className="h-4 w-4" />{scorecardChannels.length ? 'Done' : 'Done, no scorecard'}</button>
                        <button type="button" onClick={() => void patch({ status: 'no_show' }, 'Marked no-show')} disabled={busy} className={`${BTN_GHOST} h-8`}>No-show</button>
                        <button type="button" onClick={() => { setAdding(false); setMoving(m => !m); }} disabled={busy} className={`${BTN_GHOST} h-8`}><CalendarClock className="h-4 w-4" />Reschedule</button>
                        <button type="button" onClick={() => adding ? setAdding(false) : void openAdd()} disabled={busy} aria-expanded={adding} className={`${BTN_GHOST} h-8`}>Add interviewer</button>
                        <button type="button" onClick={() => { if (window.confirm('Cancel this interview and notify the candidate and panel?')) void patch({ status: 'cancelled', reason: reason || undefined }, 'Cancelled'); }} disabled={busy} className={`${BTN_GHOST} h-8 text-error`}><X className="h-4 w-4" />Cancel interview</button>
                    </span>
                )}
            </div>
            {moving && (
                <div className={`${WELL} mt-2 flex flex-wrap items-end gap-2 px-3 py-2.5`}>
                    <label className="text-xs text-text-secondary">New time (IST)<input type="datetime-local" value={at} onChange={e => setAt(e.target.value)} className={`${INPUT} mt-1 h-9`} /></label>
                    <label className="min-w-[160px] flex-1 text-xs text-text-secondary">Why (optional)<textarea rows={4} value={reason} onChange={e => setReason(e.target.value)} maxLength={300} className={`${INPUT} mt-1 h-9`} /></label>
                    <button type="button" onClick={() => void patch({ reschedule: at, reason: reason || undefined }, 'Moved')} disabled={busy || !at} className={BTN_PRIMARY}>{busy && <Spinner />}Move and tell everyone</button>
                </div>
            )}
            {status === 'scheduled' && adding && (
                <div className={`${WELL} mt-2 flex flex-wrap items-end gap-2 px-3 py-2.5`}>
                    <label className="min-w-[160px] flex-1 text-xs text-text-secondary">Interviewer
                        <select aria-label="Interviewer" value={selected} onChange={e => { const person = available?.find(p => p.id === e.target.value); if (person) void choose(person, () => setSelected(person.id)); else setSelected(''); }} disabled={busy || !available?.length} className={`${INPUT} mt-1 h-9`}>
                            <option value="">{!available ? 'Loading interviewers…' : available.length ? 'Choose an interviewer' : 'No additional interviewers'}</option>
                            {available?.map(person => <option key={person.id} value={person.id}>{person.name}{person.guest ? ' · Guest scorecard link' : person.inactiveRole ? ' · Inactive' : person.department ? ` · ${person.department}` : ''}</option>)}
                        </select>
                    </label>
                    <button type="button" onClick={() => void add()} disabled={busy || !selected} className={BTN_PRIMARY}>{busy && <Spinner />}Add and send invite</button>
                </div>
            )}
            {cards.length > 0 && (
                <div className="mt-2">
                    <p className={LABEL}>Scorecards · {submitted.length} of {cards.length} in · only sent scorecards are required</p>
                    <ul className="mt-1 space-y-1">
                        {cards.map(c => (
                            <li key={c.id} className="text-xs text-text-primary">
                                <span className="font-semibold">{c.panelName ?? 'Interviewer'}</span>{' · '}
                                {c.submittedAt ? <>{c.overall}/5 · {c.recommendation ? RECOMMENDATION_LABELS[c.recommendation] : '—'}{Object.keys(c.ratings).length > 0 && <span className="text-text-secondary"> ({Object.entries(c.ratings).map(([k, v]) => `${k} ${v}`).join(', ')})</span>}{c.comments && <span className="block italic text-text-secondary">“{c.comments}”</span>}</> : <>
                                    <span className="text-text-tertiary">{(c.requestedAt || sentNow.has(c.id)) ? 'Sent · awaiting feedback' : 'Not sent · not required'}</span>
                                    {(status === 'scheduled' || status === 'done') && <span className="ml-2 inline-flex flex-wrap gap-1">
                                        <button type="button" disabled={busy} className={BTN_GHOST} onClick={() => void share(c.id, 'copy')}>Copy scorecard link</button>
                                        <button type="button" disabled={busy} className={BTN_GHOST} onClick={() => void share(c.id, 'email')}>{(c.requestedAt || sentNow.has(c.id)) ? 'Resend by email' : 'Send by email'}</button>
                                        {status === 'done' && <button type="button" disabled={busy} className={BTN_GHOST} onClick={() => void share(c.id, 'whatsapp')}>{(c.requestedAt || sentNow.has(c.id)) ? 'Resend by WhatsApp' : 'Send by WhatsApp'}</button>}
                                        {status === 'scheduled' && <button type="button" disabled={busy} className={BTN_GHOST} onClick={() => void share(c.id, 'invite')}>Resend invite</button>}
                                    </span>}
                                    {manualCopy?.id === c.id && <input readOnly value={manualCopy.url} aria-label={`Scorecard link for ${c.panelName ?? 'interviewer'}`} onFocus={e => e.currentTarget.select()} className={`${INPUT} mt-1 w-full`} />}
                                </>}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
}
