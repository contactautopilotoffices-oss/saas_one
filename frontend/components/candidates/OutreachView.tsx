'use client';

import { useDraftState } from './useDraftState';
import IntegrationFiles from './IntegrationFiles';
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Copy, ExternalLink, FileText, Inbox, Link2, PanelRightOpen, Plus, RotateCcw, Send, Trash2 } from 'lucide-react';
import type { ApplicationEntry } from '@/backend/lib/candidates/applications';
import type { CampaignSendEntry, CampaignSummary } from '@/backend/lib/candidates/outreach-campaigns';
import {
    fillTemplate, WORKFLOW_EMAILS, APPLICATION_FIELD_TYPES, REQUIRED_TARGETS, hasApplicationChoices, isScorecardWhatsAppTemplate,
    type ApplicationField, type ApplicationTarget, type OutreachSettings, type OutreachTemplate, type Placeholder,
} from '@/backend/lib/candidates/outreach-settings';
import type { Position } from '@/backend/lib/candidates/types';
import { BriefAttachmentField, uploadBrief } from './BriefAttachmentField';
import { api, qs } from './api';
import { formatDate } from './format';
import { CopyButton, Drawer, Spinner, useUi } from './ui';
import { useCandidateProfile } from './useCandidateProfile';
import {
    EmptyBlock, K_AREA, K_BTN, K_BTN_GHOST, K_BTN_GHOST_DANGER, K_BTN_PRIMARY, K_CARD, K_FIELD, K_ICON_BTN, K_ICON_BTN_DANGER, K_LABEL, K_WELL,
    Loading, PageHeader, type PillTone, SelectPill, StatusPill,
} from './page-kit';

/*
 * Recruitment → Outreach (owner 2026-11-24, from the 23 Nov HR meeting): bulk and automatic outreach and the job
 * application form, all HR's to configure ("keep it configurable"):
 *   Sends            : every bulk or automatic send, with each person's result.
 *   Applications     : the forms candidates submitted; a position's link for job postings.
 *   Application form : the questions (and where each answer goes on the record).
 *   Templates        : the WhatsApp (Meta-approved, through AiSensy) and email messages, with placeholders.
 *   Automatic        : what happens when a hiring request is approved.
 */

type Section = 'sends' | 'applications' | 'form' | 'screening' | 'invitation' | 'offer' | 'sources' | 'headcount' | 'deadlines' | 'templates' | 'auto' | 'integrations';
const SECTIONS: { id: Section; label: string }[] = [
    { id: 'sends', label: 'Sends' }, { id: 'applications', label: 'Applications' }, { id: 'form', label: 'Application form' },
    { id: 'screening', label: 'Screening & interviews' }, { id: 'invitation', label: 'Interview invitation' }, { id: 'offer', label: 'Assignment & offer' }, { id: 'templates', label: 'Templates' }, { id: 'auto', label: 'Automatic' },
    { id: 'deadlines', label: 'Deadlines' },
    { id: 'sources', label: 'Sources' },
    { id: 'headcount', label: 'Headcount plan' },{id:'integrations',label:'Integrations'},
];
const TYPE_LABELS: Record<ApplicationField['type'], string> = { text: 'Short answer', textarea: 'Paragraph', number: 'Number', email: 'Email', phone: 'Mobile number', select: 'Dropdown', radio: 'Multiple choice', checkbox: 'Checkboxes', date: 'Date', file: 'File (resume)' };
const STATUS_TONE: Record<CampaignSummary['status'], PillTone> = { queued: 'amber', sending: 'blue', done: 'green', cancelled: 'grey' };
const SEND_TONE: Record<CampaignSendEntry['status'], PillTone> = { queued: 'amber', sending: 'blue', sent: 'green', failed: 'red', unknown: 'amber', skipped: 'grey' };
const INPUT = `${K_FIELD} w-full`;
const CHECK = 'h-4 w-4 accent-primary';
const H = 'text-[15px] font-semibold text-text-primary';

interface SettingsResponse { settings: OutreachSettings; placeholders: Record<Placeholder, string>; targets: Record<ApplicationTarget, string> }

export default function OutreachView({ orgId, onSearch }: { orgId: string; onSearch?: () => void }) {
    const [section, setSection] = useState<Section>('sends');
    return (
        <div className="space-y-5">
            <PageHeader title="Outreach" sub="Bulk and automatic sends, applications, the application form and the message templates" />
            <div className="recruitment-workbench">
            <nav className="recruitment-section-nav" aria-label="Outreach sections">
                {SECTIONS.map(item => <button key={item.id} type="button" aria-pressed={section === item.id} onClick={() => setSection(item.id)}>{item.label}</button>)}
            </nav>
            <div className="min-w-0 space-y-4">
            {section === 'sends' && <div className="recruitment-hero"><h2 className="text-xl font-semibold">Reach the right people</h2><p className="mt-2 text-sm text-text-secondary">Build a shortlist, choose a message, and review every recipient before sending.</p>{onSearch && <button type="button" className={`${K_BTN_PRIMARY} mt-4`} onClick={onSearch}>Choose candidates</button>}</div>}
            {section === 'sends' && <SendsPanel orgId={orgId} />}
            {section === 'applications' && <ApplicationsPanel orgId={orgId} />}
            {section==='integrations' && <IntegrationFiles orgId={orgId}/>}
            {section !== 'integrations' && section !== 'sends' && section !== 'applications' && <SettingsPanel key={orgId} orgId={orgId} section={section} />}
            </div></div>
        </div>
    );
}

// Sends ----------------------------------------------------------------------------------------------------------------

function SendsPanel({ orgId }: { orgId: string }) {
    const { notify } = useUi();
    const [list, setList] = useState<CampaignSummary[] | null>(null);
    const [nonce, setNonce] = useState(0);
    const [openId, setOpenId] = useState<string | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ campaigns: CampaignSummary[] }>(`/api/candidates/outreach/campaigns${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { notify(res.error, 'error'); setList([]); return; }
            setList(res.data.campaigns);
        });
        return () => ctrl.abort();
    }, [orgId, nonce, notify]);
    return (
        <section className={`${K_CARD} overflow-hidden`} aria-label="Sends">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-3 sm:px-5">
                <div className="min-w-0">
                    <h2 className={H}>Sends{list ? <span className="ml-2 text-sm font-normal tabular-nums text-text-tertiary">{list.length}</span> : null}</h2>
                    <p className="text-sm text-text-tertiary">Start one from Search: tick the candidates, then <span className="font-semibold text-text-secondary">Send message</span>.</p>
                </div>
                <button type="button" onClick={() => setNonce(n => n + 1)} className={`${K_BTN} ml-auto`}><RotateCcw className="h-4 w-4" aria-hidden />Refresh</button>
            </div>
            {!list ? <div className="px-5"><Loading /></div>
                : !list.length ? <EmptyBlock icon={Send} title="Nothing sent yet">Bulk WhatsApp and email sends, and the automatic ones after a hiring request is approved, appear here.</EmptyBlock>
                    : (
                        <ul className="divide-y divide-border">
                            {list.map(c => (
                                <li key={c.id}>
                                    <button type="button" onClick={() => setOpenId(c.id)} className="flex min-h-[52px] w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left transition-colors hover:bg-surface-elevated focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:px-5">
                                        <span className="min-w-0 flex-1 basis-64">
                                            <span className="flex flex-wrap items-center gap-2">
                                                <span className="font-semibold text-text-primary">{c.positionTitle ?? 'No position'}</span>
                                                <StatusPill tone={STATUS_TONE[c.status]}>{c.status === 'sending' ? 'Sending' : c.status === 'queued' ? 'Queued' : c.status === 'done' ? 'Done' : 'Stopped'}</StatusPill>
                                                {c.source === 'auto' && <StatusPill tone="teal">Automatic</StatusPill>}
                                            </span>
                                            <span className="block text-xs text-text-tertiary">{[c.whatsappTemplateName && `WhatsApp: ${c.whatsappTemplateName}`, c.emailTemplateName && `Email: ${c.emailTemplateName}`, `${c.total} ${c.total === 1 ? 'person' : 'people'}`, c.createdByName, formatDate(c.createdAt)].filter(Boolean).join(' · ')}</span>
                                        </span>
                                        <span className="text-sm tabular-nums text-text-secondary"><span className="font-semibold text-green-700 dark:text-green-400">{c.counts.sent}</span> sent{c.counts.failed + c.counts.unknown ? <> · <span className="font-semibold text-red-700 dark:text-red-400">{c.counts.failed + c.counts.unknown}</span> failed</> : null}{c.counts.skipped ? ` · ${c.counts.skipped} skipped` : ''}{c.counts.queued + c.counts.sending ? ` · ${c.counts.queued + c.counts.sending} waiting` : ''}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
            <CampaignDrawer orgId={orgId} id={openId} onClose={() => setOpenId(null)} onChanged={() => setNonce(n => n + 1)} />
        </section>
    );
}

function CampaignDrawer({ orgId, id, onClose, onChanged }: { orgId: string; id: string | null; onClose: () => void; onChanged: () => void }) {
    const { notify } = useUi();
    const [state, setState] = useState<{ campaign: CampaignSummary; sends: CampaignSendEntry[] } | null>(null);
    const [nonce, setNonce] = useState(0);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (!id) return;
        const ctrl = new AbortController();
        void api<{ campaign: CampaignSummary; sends: CampaignSendEntry[] }>(`/api/candidates/outreach/campaigns/${encodeURIComponent(id)}${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (!ctrl.signal.aborted && res.ok) setState(res.data);
        });
        return () => ctrl.abort();
    }, [id, orgId, nonce]);
    const s = state && state.campaign.id === id ? state : null;
    const act = async (action: 'continue' | 'cancel') => {
        if (!id) return;
        setBusy(true);
        const res = await api<{ waiting?: string }>(`/api/candidates/outreach/campaigns/${encodeURIComponent(id)}`, { json: { orgId, action } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        if (res.data.waiting === 'hours') notify('Automatic sends go out between 9 am and 7 pm IST, Monday to Saturday.', 'info');
        setNonce(n => n + 1);
        onChanged();
    };
    const open = s && (s.campaign.status === 'queued' || s.campaign.status === 'sending');
    return (
        <Drawer open={!!id} onClose={onClose} labelId="campaign-title" title={s ? (s.campaign.positionTitle ?? 'Send') : 'Send'}
            footer={open ? <>
                <button type="button" onClick={() => void act('cancel')} disabled={busy} className={`${K_BTN_GHOST_DANGER} mr-auto`}>Stop the rest</button>
                <button type="button" onClick={() => void act('continue')} disabled={busy} className={K_BTN_PRIMARY}>{busy ? <Spinner /> : <Send className="h-4 w-4" />}Send the next ones</button>
            </> : undefined}>
            {!s ? <Loading /> : (
                <ul className="divide-y divide-border">
                    {s.sends.map(x => (
                        <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                            <span className="min-w-0 flex-1 font-medium text-text-primary">{x.name}</span>
                            <span className="text-xs text-text-tertiary">{x.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}</span>
                            <StatusPill tone={SEND_TONE[x.status]}>{x.status === 'unknown' ? 'Not confirmed' : x.status[0].toUpperCase() + x.status.slice(1)}</StatusPill>
                            {x.reason && <p className="basis-full text-xs text-text-secondary">{x.reason}</p>}
                        </li>
                    ))}
                </ul>
            )}
        </Drawer>
    );
}

// Applications ---------------------------------------------------------------------------------------------------------

function ApplicationsPanel({ orgId }: { orgId: string }) {
    const { notify } = useUi();
    const profile = useCandidateProfile(orgId);
    const [openingProfile, setOpeningProfile] = useState(false);
    const [data, setData] = useState<{ applications: ApplicationEntry[]; total: number; form: OutreachSettings['applicationForm'] } | null>(null);
    const [positions, setPositions] = useState<Pick<Position, 'id' | 'title' | 'location'>[]>([]);
    const [positionId, setPositionId] = useState('');
    const [page, setPage] = useState(1);
    const [openId, setOpenId] = useState<string | null>(null);
    const [linkFor, setLinkFor] = useState('');
    const [link, setLink] = useState<string | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ positions: typeof positions }>(`/api/candidates/positions${qs({ orgId, view: 'picker' })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted && res.ok) setPositions(res.data.positions); });
        return () => ctrl.abort();
    }, [orgId]);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<NonNullable<typeof data>>(`/api/candidates/applications${qs({ orgId, positionId, page })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { notify(res.error, 'error'); return; }
            setData(res.data);
        });
        return () => ctrl.abort();
    }, [orgId, positionId, page, notify]);
    const makeLink = async () => {
        const res = await api<{ link: { url: string } }>('/api/candidates/applications', { json: { orgId, action: 'open-link', positionId: linkFor || null } });
        if (!res.ok) { notify(res.error, 'error'); return; }
        setLink(res.data.link.url);
    };
    const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); notify('Link copied', 'success'); } catch { notify('Copy it from the box.', 'info'); } };
    const openResume = async (id: string) => {
        const tab = window.open('about:blank', '_blank');
        const res = await api<{ url: string }>(`/api/candidates/applications${qs({ orgId, resume: id })}`);
        if (!res.ok) { tab?.close(); notify(res.error, 'error'); return; }
        if (tab) tab.location.href = res.data.url;
    };
    const current = data?.applications.find(a => a.id === openId) ?? null;
    const openProfile = async (entry: ApplicationEntry) => {
        const id = entry.applicationId ?? entry.candidateId;
        if (!id) return;
        setOpeningProfile(true);
        let opened = await profile.show(id, !entry.applicationId, entry.positionId, !!entry.applicationId && !!entry.candidateId);
        if (!opened && entry.applicationId && entry.candidateId) opened = await profile.show(entry.candidateId, true, entry.positionId);
        setOpeningProfile(false);
        if (opened) setOpenId(null);
    };
    return (
        <div className="space-y-4">
            <section className={`${K_CARD} px-4 py-4 sm:px-5`} aria-label="Link for job postings">
                <h2 className={H}>A link for job postings</h2>
                <p className="mt-0.5 text-sm text-text-secondary">One link per position, to paste in a LinkedIn or portal post. Everyone who applies through it lands in that position&apos;s pipeline. (WhatsApp and email outreach give each person their own link.)</p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                    <SelectPill label="Position for the link" value={linkFor} onChange={v => { setLinkFor(v); setLink(null); }} className="min-w-[220px] max-w-full">
                        <option value="">General (no position)</option>
                        {positions.map(p => <option key={p.id} value={p.id}>{p.title}{p.location ? ` · ${p.location}` : ''}</option>)}
                    </SelectPill>
                    <button type="button" onClick={() => void makeLink()} className={K_BTN}><Link2 className="h-4 w-4" />Get the link</button>
                </div>
                {link && (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                        <input readOnly value={link} aria-label="Application link" className={`${K_FIELD} min-w-0 flex-1 font-mono text-xs`} onFocus={e => e.currentTarget.select()} />
                        <button type="button" onClick={() => void copy(link)} className={K_BTN}><Copy className="h-4 w-4" />Copy</button>
                        <a href={link} target="_blank" rel="noopener noreferrer" className={K_BTN_GHOST}><ExternalLink className="h-4 w-4" />Open</a>
                    </div>
                )}
            </section>
            <section className={`${K_CARD} overflow-hidden`} aria-label="Applications received">
                <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 sm:px-5">
                    <h2 className={H}>Applications received{data ? <span className="ml-2 text-sm font-normal tabular-nums text-text-tertiary">{data.total}</span> : null}</h2>
                    <SelectPill label="Filter by position" value={positionId} onChange={v => { setPositionId(v); setPage(1); }} className="ml-auto min-w-[180px] max-w-full">
                        <option value="">All positions</option>
                        {positions.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}
                    </SelectPill>
                </div>
                {!data ? <div className="px-5"><Loading /></div>
                    : !data.applications.length ? <EmptyBlock icon={Inbox} title="No applications yet">Applications from the form&apos;s links appear here, and the person is added (or updated) in Candidates.</EmptyBlock>
                        : (
                            <ul className="divide-y divide-border">
                                {data.applications.map(a => (
                                    <li key={a.id}>
                                        <button type="button" onClick={() => setOpenId(a.id)} className="flex min-h-[52px] w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left transition-colors hover:bg-surface-elevated focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:px-5">
                                            <span className="min-w-0 flex-1 basis-56"><span className="font-semibold text-text-primary">{a.name}</span><span className="block truncate text-xs text-text-tertiary">{[a.positionTitle ?? 'General', a.email, a.phone].filter(Boolean).join(' · ')}</span></span>
                                            {a.hasResume && <StatusPill tone="grey">Resume</StatusPill>}
                                            <span className="text-xs text-text-tertiary">{formatDate(a.createdAt)}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                {data && data.total > 30 && (
                    <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
                        <button type="button" disabled={page <= 1} onClick={() => setPage(p => p - 1)} className={K_BTN}>Newer</button>
                        <button type="button" disabled={page * 30 >= data.total} onClick={() => setPage(p => p + 1)} className={K_BTN}>Older</button>
                    </div>
                )}
            </section>
            <Drawer open={!!current} onClose={() => { if (!openingProfile) setOpenId(null); }} labelId="application-title" title={current?.name ?? 'Application'} subtitle={current ? `${current.positionTitle ?? 'General'} · ${formatDate(current.createdAt)}` : undefined}
                footer={current && <div className="flex flex-wrap justify-end gap-2">
                    {current.hasResume && <button type="button" onClick={() => void openResume(current.id)} className={K_BTN}><FileText className="h-4 w-4" />Open the resume</button>}
                    {(current.applicationId || current.candidateId) && <button type="button" onClick={() => void openProfile(current)} disabled={openingProfile} className={K_BTN_PRIMARY}>
                        {openingProfile ? <Spinner /> : <PanelRightOpen className="h-4 w-4" />}Open candidate profile
                    </button>}
                </div>}>
                {current && data && (
                    <dl className="space-y-3 text-sm">
                        {data.form.fields.filter(f => f.type !== 'file').map(f => {
                            const answer = current.answers[f.id];
                            return <div key={f.id}>
                                <dt className={K_LABEL}>{f.label}</dt>
                                <dd className="mt-0.5 break-words text-text-primary">
                                    <span className="whitespace-pre-wrap">{Array.isArray(answer) ? answer.join('\n') : answer === '' ? '—' : answer ?? '—'}</span>
                                    {f.target === 'email' && current.email && <CopyButton value={current.email} label="email address" />}
                                    {f.target === 'phone' && current.phone && <CopyButton value={current.phone} label="phone number" />}
                                </dd>
                            </div>;
                        })}
                    </dl>
                )}
            </Drawer>
            {profile.drawer}
        </div>
    );
}

// Settings: form, templates, automatic ----------------------------------------------------------------------------------

const DEADLINE_LABELS: Record<keyof OutreachSettings['deadlines'], string> = {
    requisitionApproval: 'Complete the whole hiring-request approval chain',
    screening: 'First screening reminder',
    shortlist: 'Escalate if the interview has not been booked',
    feedback: 'Collect panel feedback',
    selection: 'Make the final selection decision',
    offerApproval: 'Escalate a pending LOI approval',
    offerRelease: 'Remind HR to release an approved LOI',
    jdPosting: 'Post the JD after requisition approval',
    firstProfiles: 'Add the first five candidate profiles',
    vacancyEscalation: 'Escalate an open vacancy to the Director',
};

const APPROVAL_TIMING_LABELS: Record<keyof OutreachSettings['requisitionTiming'], string> = {
 releaseEscalationDays:'Approved offer release escalation (days)', contactEscalationDays:'No joining contact escalation (days)',contactReminderDays:'Joining contact reminder (days)',candidateOfferReminderHours:'Candidate offer reminder interval (hours)',offerResponseEscalationDays:'Offer response escalation (days)',scorecardFirstReminderHours:'First feedback reminder (hours)',scorecardEscalationHours:'Feedback escalation (hours)',screeningFirstReminderHours:'First screening reminder (hours)',screeningSecondReminderHours:'Second screening reminder (hours)',interviewReminderHours:'Interview reminder (hours before)',interviewFinalReminderHours:'Final interview reminder (hours before)',interviewMarkHours:'Attendance prompt (hours after)',interviewMarkEscalationHours:'Attendance escalation (hours after)',
    firstReminderHours: 'First approval reminder (working hours)', secondReminderHours: 'Second approval reminder (working hours)',
    escalationHours: 'Approval escalation (working hours)', hodDecisionHours: 'HR may take over from department head (working hours)',
    firstHoldDays: 'First hold reminder (working days)', secondHoldDays: 'Second hold reminder (working days)',
    holdEscalationDays: 'Hold escalation (working days)', offerReminderHours: 'First offer approval reminder (working hours)', unassignedHours: 'Escalate an unassigned recruiter (working hours)',
};

function SettingsPanel({ orgId, section }: { orgId: string; section: Exclude<Section, 'sends' | 'applications' | 'integrations'> }) {
    const { notify } = useUi();
    const [meta, setMeta] = useState<Omit<SettingsResponse, 'settings'> | null>(null);
    const [saved, setSaved] = useState<OutreachSettings | null>(null);
    const [draft,setDraft,clearDraft]=useDraftState<OutreachSettings|null>(`${orgId}:outreach-settings`,null);
    const [files, setFiles] = useState<Record<string, File | undefined>>({});
    const setFile = (id: string, file: File | null) => setFiles(f => ({ ...f, [id]: file ?? undefined }));
    const [busy, setBusy] = useState(false);
    const [holiday, setHoliday] = useState('');
    useEffect(() => {
        const ctrl = new AbortController();
        void api<SettingsResponse>(`/api/candidates/outreach/settings${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { notify(res.error, 'error'); return; }
            setFiles({});
            setMeta({ placeholders: res.data.placeholders, targets: res.data.targets });
            setSaved(res.data.settings);
            setDraft(d=>d??res.data.settings);
        });
        return () => ctrl.abort();
    }, [orgId, notify,setDraft]);
    const dirty = useMemo(() => !!saved && !!draft && (draft.assignment.library.some(t => files[t.id]) || JSON.stringify(saved) !== JSON.stringify(draft)), [saved, draft, files]);
    const badDeadline = !!draft && Object.entries(draft.deadlines).some(([id, days]) => !Number.isInteger(days) || days < (id === 'shortlist' ? 2 : 1) || days > 365);
    const save = async () => {
        if (!draft || badDeadline) return;
        setBusy(true);
        const library = [];
        for (const template of draft.assignment.library) {
            const file = files[template.id];
            if (!file) { library.push(template); continue; }
            const upload = await uploadBrief(orgId, file);
            if (!upload.ok) { setBusy(false); notify(upload.error, 'error'); return; }
            library.push({ ...template, attachment: upload.data.attachment });
        }
        const settings = { ...draft, assignment: { ...draft.assignment, library } };
        const res = await api<{ settings: OutreachSettings }>('/api/candidates/outreach/settings', { method: 'PATCH', json: { orgId, settings } });
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); return; }
        setSaved(res.data.settings);
        setDraft(res.data.settings);clearDraft();
        setFiles({});
        notify('Saved', 'success');
    };
    if (!draft || !meta) return <Loading />;
    return (
        <fieldset disabled={busy} className="min-w-0 space-y-4 pb-16">
            {section === 'form' && <FormEditor value={draft.applicationForm} targets={meta.targets} onChange={applicationForm => setDraft(d => d && { ...d, applicationForm })} />}
            {section === 'screening' && <ScreeningEditor orgId={orgId} value={draft} targets={meta.targets} onChange={setDraft} />}
            {section === 'invitation' && <section className={`${K_CARD} space-y-4 px-4 py-4 sm:px-5`} aria-label="Interview invitation">
                <h2 className={H}>Interview invitation</h2>
                <p className="text-sm text-text-secondary">These details appear on candidate invitations. Edit the job description on the position.</p>
                <label className="block"><span className={K_LABEL}>Company name on invitations and messages</span><input value={draft.companyName} onChange={e => setDraft({ ...draft, companyName: e.target.value })} maxLength={120} className={INPUT} /></label>
                <label className="block"><span className={K_LABEL}>About the company</span><textarea value={draft.companyAbout ?? ''} onChange={e => setDraft({ ...draft, companyAbout: e.target.value })} maxLength={2000} rows={5} className={K_AREA} /></label>
                <label className="block"><span className={K_LABEL}>Company profile link</span><input value={draft.companyProfileUrl} onChange={e => setDraft({ ...draft, companyProfileUrl: e.target.value })} maxLength={500} placeholder="https://…" className={INPUT} /></label>
                <div className="grid gap-4 sm:grid-cols-2">
                    {([['guidelinesOnline', 'Video interview'], ['guidelinesInPerson', 'In-person interview']] as const).map(([key, label]) => <label key={key} className="block">
                        <span className={K_LABEL}>{label} guidelines, one per line</span>
                        <textarea value={draft.interview[key].join('\n')} onChange={e => setDraft({ ...draft, interview: { ...draft.interview, [key]: e.target.value.split('\n') } })} rows={5} className={K_AREA} />
                    </label>)}
                </div>
            </section>}
            {section === 'offer' && <OfferSettingsEditor value={draft} onChange={setDraft} files={files} setFile={setFile} />}
            {section === 'templates' && <TemplatesEditor value={draft.templates} placeholders={meta.placeholders} onChange={templates => setDraft(d => d && { ...d, templates })} />}
            {section === 'auto' && <AutoEditor value={draft} onChange={setDraft} />}
            {section === 'headcount' && <section className={`${K_CARD} space-y-4 p-4`} aria-label="Headcount plan">
                <h2 className={H}>Approved hiring openings</h2>
                <p className="text-sm text-text-secondary">Leave this off until the plan data is ready. Until then, managers declare plan status and HR confirms it as before. Enter remaining vacancies for recruitment, not total employee headcount.</p>
                <label className="flex items-center gap-2"><input type="checkbox" className={CHECK} checked={draft.headcountPlan.enabled}
                    onChange={e => setDraft(d => d && ({ ...d, headcountPlan: { ...d.headcountPlan, enabled: e.target.checked } }))} />Use the configured headcount plan</label>
                <p className="text-xs text-text-secondary">When enabled, the system matches role, department and location, and subtracts openings in requests approved since activation. Out-of-plan requests require Director approval. Disabling and re-enabling starts a new allocation period.</p>
                {draft.headcountPlan.activatedAt && <p className="text-xs text-text-secondary">Last activated: {formatDate(draft.headcountPlan.activatedAt)}</p>}
                {draft.headcountPlan.entries.map((entry, index) => <fieldset key={index} className={`${K_WELL} grid gap-3 p-3 sm:grid-cols-2`}>
                    <legend className="sr-only">Plan row {index + 1}</legend>
                    {(['role', 'department', 'location'] as const).map(key => <label key={key} className="block"><span className={K_LABEL}>{key === 'role' ? 'Role title' : key === 'department' ? 'Department' : 'Location'}</span>
                        <input className={INPUT} maxLength={key === 'role' ? 120 : 80} value={entry[key]} onChange={e => setDraft(d => d && ({ ...d, headcountPlan: { ...d.headcountPlan, entries: d.headcountPlan.entries.map((row, i) => i === index ? { ...row, [key]: e.target.value } : row) } }))} /></label>)}
                    <label className="block"><span className={K_LABEL}>Approved openings</span><input className={INPUT} type="number" min={0} max={100000} value={entry.openings}
                        onChange={e => { const openings = Number(e.target.value); setDraft(d => d && ({ ...d, headcountPlan: { ...d.headcountPlan, entries: d.headcountPlan.entries.map((row, i) => i === index ? { ...row, openings } : row) } })); }} /></label>
                    <button type="button" className={K_BTN_GHOST_DANGER} aria-label={`Remove plan row ${index + 1}`} onClick={() => setDraft(d => d && ({ ...d, headcountPlan: { ...d.headcountPlan, entries: d.headcountPlan.entries.filter((_, i) => i !== index) } }))}>Remove row</button>
                </fieldset>)}
                <button type="button" className={K_BTN} disabled={draft.headcountPlan.entries.length >= 200} onClick={() => setDraft(d => d && ({ ...d, headcountPlan: { ...d.headcountPlan, entries: [...d.headcountPlan.entries, { role: '', department: '', location: '', openings: 1 }] } }))}>Add plan row</button>
            </section>}
            {section === 'sources' && <section className={`${K_CARD} space-y-5 p-4`} aria-label="Source categories">
                <h2 className={H}>Sources and posting channels</h2>
                <p className="text-sm text-text-secondary">Names can be changed without changing existing records. Removing a category stops it appearing in new-entry menus; historical records remain.</p>
                {(['sources', 'postingChannels'] as const).map(group => <fieldset key={group} className="space-y-2">
                    <legend className="font-semibold">{group === 'sources' ? 'Candidate sources' : 'Job posting channels'}</legend>
                    {Object.entries(draft[group]).map(([key, label]) => <div key={key} className="flex items-center gap-2">
                        <label className="flex-1"><span className="sr-only">Category name</span><input className={INPUT} maxLength={120} value={label}
                            onChange={e => setDraft(d => d && ({ ...d, [group]: { ...d[group], [key]: e.target.value } }))} /></label>
                        <button type="button" className={K_BTN_GHOST_DANGER} disabled={Object.keys(draft[group]).length <= 1} aria-label={`Remove ${label || key}`}
                            onClick={() => setDraft(d => { if (!d) return d; const next = { ...d[group] }; delete next[key]; return { ...d, [group]: next }; })}><Trash2 className="h-4 w-4" /></button>
                    </div>)}
                    <button type="button" className={K_BTN} disabled={Object.keys(draft[group]).length >= 50}
                        onClick={() => setDraft(d => d && ({ ...d, [group]: { ...d[group], [`custom_${crypto.randomUUID().replaceAll('-', '')}`]: '' } }))}>Add {group === 'sources' ? 'source' : 'channel'}</button>
                </fieldset>)}
            </section>}
            {section === 'deadlines' && (
                <section className={`${K_CARD} space-y-4 px-4 py-3`} aria-labelledby="recruitment-deadlines-title">
                    <div>
                        <h2 id="recruitment-deadlines-title" className={H}>Recruitment deadlines in working days</h2>
                        <p className="mt-1 text-sm text-text-secondary">Monday to Saturday, India time.</p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        {(Object.keys(DEADLINE_LABELS) as (keyof OutreachSettings['deadlines'])[]).map(id => (
                            <label key={id} className="block">
                                <span className={K_LABEL}>{DEADLINE_LABELS[id]}</span>
                                <input type="number" min={id === 'shortlist' ? 2 : 1} max={365} value={draft.deadlines[id] || ''}
                                    onChange={e => { const days = Number(e.target.value); setDraft(d => d && { ...d, deadlines: { ...d.deadlines, [id]: days } }); }}
                                    className={`${INPUT} mt-1`} />
                            </label>
                        ))}
                    </div>
                    <h3 className="font-semibold">Hiring request approvals and reminders</h3>
                    <div className="grid gap-3 sm:grid-cols-2">
                        {(Object.keys(APPROVAL_TIMING_LABELS) as (keyof OutreachSettings['requisitionTiming'])[]).map(key => <label key={key} className="block">
                            <span className={K_LABEL}>{APPROVAL_TIMING_LABELS[key]}</span>
                            <input type="number" min={1} max={key.endsWith('Hours') ? 8760 : 365} className={`${INPUT} mt-1`} value={draft.requisitionTiming[key] || ''}
                                onChange={e => { const value = Number(e.target.value); setDraft(d => d && ({ ...d, requisitionTiming: { ...d.requisitionTiming, [key]: value } })); }} />
                        </label>)}
                    </div>
                    <p className="text-xs text-text-secondary">Reminder 1 must come before reminder 2, then escalation. The same order applies to hold reminders.</p>
                    <h3 className="font-semibold">Company holidays</h3>
                    <p className="text-sm text-text-secondary">Sundays and these dates are excluded from recruitment working days in India time. Changes apply to open deadlines and ageing calculations.</p>
                    <div className="flex gap-2"><input type="date" aria-label="Company holiday" className={INPUT} value={holiday} onChange={e => setHoliday(e.target.value)} />
                        <button type="button" className={K_BTN} disabled={!holiday || draft.holidays.includes(holiday)} onClick={() => { setDraft(d => d && ({ ...d, holidays: [...d.holidays, holiday].sort() })); setHoliday(''); }}>Add holiday</button></div>
                    <ul className="space-y-1">{draft.holidays.map(date => <li key={date} className="flex items-center gap-2"><span>{date}</span>
                        <button type="button" className={K_BTN_GHOST_DANGER} aria-label={`Remove holiday ${date}`} onClick={() => setDraft(d => d && ({ ...d, holidays: d.holidays.filter(value => value !== date) }))}><Trash2 className="h-4 w-4" /></button></li>)}</ul>
                    {badDeadline && <p role="status" className="text-sm text-error">Enter 1 to 365 working days. Interview escalation starts at 2 working days.</p>}
                </section>
            )}
            <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-border bg-surface/95 px-4 py-2.5 shadow-[0_8px_24px_-8px_rgba(16,24,40,0.18)] backdrop-blur">
                <span className="mr-auto">{dirty ? <StatusPill tone="amber">Unsaved changes</StatusPill> : <span className="text-sm text-text-tertiary">All changes saved</span>}</span>
                <button type="button" onClick={() => { setFiles({}); setDraft(saved); }} disabled={!dirty || busy} className={K_BTN}><RotateCcw className="h-4 w-4" />Discard</button>
                <button type="button" onClick={() => void save()} disabled={!dirty || busy || badDeadline} className={K_BTN_PRIMARY}>{busy && <Spinner />}Save</button>
            </div>
        </fieldset>
    );
}

const slug = (s: string, taken: string[]) => {
    const base = s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'question';
    let id = base;
    for (let i = 2; taken.includes(id); i += 1) id = `${base}_${i}`;
    return id;
};

/**
 * The questions of a form (the application form, or the screening questions): text, answer type, where the answer goes
 * on the record, required, order. `screening`: no file upload and no name / email / mobile (the person is known).
 */
function FieldsEditor({ fields, targets, onChange, screening = false }: { fields: ApplicationField[]; targets: Record<ApplicationTarget, string>; onChange: (f: ApplicationField[]) => void; screening?: boolean }) {
    const setField = (i: number, patch: Partial<ApplicationField>) => onChange(fields.map((f, j) => (j === i ? { ...f, ...patch } : f)));
    const move = (i: number, by: -1 | 1) => { const next = [...fields]; const [f] = next.splice(i, 1); next.splice(i + by, 0, f); onChange(next); };
    const used = fields.map(f => f.target).filter(Boolean);
    const locked = (f: ApplicationField) => !screening && !!f.target && REQUIRED_TARGETS.includes(f.target);
    const allowedTargets = (Object.keys(targets) as ApplicationTarget[]).filter(t => !screening || (t !== 'resume' && !REQUIRED_TARGETS.includes(t)));
    return (
        <>
            <ol className="space-y-2">
                {fields.map((f, i) => (
                    <li key={f.id} className={`${K_WELL} grid gap-2 px-3 py-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto] md:items-end`}>
                        <label className="block"><span className={K_LABEL}>Question</span><input value={f.label} onChange={e => setField(i, { label: e.target.value })} maxLength={200} className={`${INPUT} mt-1`} /></label>
                        <label className="block"><span className={K_LABEL}>Answer type</span>
                            <select value={f.type} disabled={locked(f) || f.target === 'resume'} onChange={e => setField(i, { type: e.target.value as ApplicationField['type'], ...(e.target.value === 'checkbox' ? { target: null } : {}) })} className={`${INPUT} mt-1`}>
                                {APPLICATION_FIELD_TYPES.filter(t => t !== 'file' || f.target === 'resume').map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                            </select>
                        </label>
                        <label className="block"><span className={K_LABEL}>Fills on the record</span>
                            <select value={f.target ?? ''} disabled={locked(f) || f.type === 'checkbox'} onChange={e => setField(i, { target: (e.target.value || null) as ApplicationTarget | null, ...(e.target.value === 'resume' ? { type: 'file' } : f.type === 'file' ? { type: 'text' } : {}) })} className={`${INPUT} mt-1`}>
                                <option value="">{screening ? 'Kept with the answers only' : 'Kept with the application only'}</option>
                                {allowedTargets.filter(t => t === f.target || !used.includes(t)).map(t => <option key={t} value={t}>{targets[t]}</option>)}
                            </select>
                        </label>
                        <div className="flex items-center gap-1">
                            <label className="mr-1 inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary"><input type="checkbox" checked={f.required} disabled={locked(f)} onChange={e => setField(i, { required: e.target.checked })} className={CHECK} />Required</label>
                            <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)} className={K_ICON_BTN}><ArrowUp className="h-4 w-4" /></button>
                            <button type="button" aria-label="Move down" disabled={i === fields.length - 1} onClick={() => move(i, 1)} className={K_ICON_BTN}><ArrowDown className="h-4 w-4" /></button>
                            <button type="button" aria-label={`Remove "${f.label}"`} disabled={locked(f)} onClick={() => onChange(fields.filter((_, j) => j !== i))} className={K_ICON_BTN_DANGER} title={locked(f) ? 'Always asked' : undefined}><Trash2 className="h-4 w-4" /></button>
                        </div>
                        <label className="block md:col-span-2"><span className={K_LABEL}>Hint (optional)</span><input value={f.help ?? ''} onChange={e => setField(i, { help: e.target.value || undefined })} maxLength={200} className={`${INPUT} mt-1`} /></label>
                        {hasApplicationChoices(f.type) && <label className="block md:col-span-2"><span className={K_LABEL}>Options, one per line</span><textarea rows={3} value={(f.options ?? []).join('\n')} onChange={e => setField(i, { options: e.target.value.split('\n') })} className={`${INPUT} mt-1`} /></label>}
                    </li>
                ))}
            </ol>
            <button type="button" onClick={() => onChange([...fields, { id: slug('question', fields.map(x => x.id)), label: '', type: 'text', required: false, target: null }])} className={K_BTN}><Plus className="h-4 w-4" />Add a question</button>
        </>
    );
}

function FormEditor({ value, targets, onChange }: { value: OutreachSettings['applicationForm']; targets: Record<ApplicationTarget, string>; onChange: (v: OutreachSettings['applicationForm']) => void }) {
    const set = (patch: Partial<OutreachSettings['applicationForm']>) => onChange({ ...value, ...patch });
    return (
        <section className={`${K_CARD} space-y-4 px-4 py-4 sm:px-5`} aria-label="Application form">
            <div>
                <h2 className={H}>Application form</h2>
                <p className="mt-0.5 text-sm text-text-secondary">The questions candidates answer from the link in WhatsApp, email or a job posting. &quot;Fills on the record&quot; puts the answer on the candidate&apos;s record (so Search finds it); other answers are kept with the application. Name, email and mobile are always asked.</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
                <label className="block"><span className={K_LABEL}>Title</span><input value={value.title} onChange={e => set({ title: e.target.value })} maxLength={120} className={`${INPUT} mt-1`} /></label>
                <label className="block"><span className={K_LABEL}>Thank-you message</span><textarea rows={4} value={value.thanks} onChange={e => set({ thanks: e.target.value })} maxLength={500} className={`${INPUT} mt-1`} /></label>
                <label className="block sm:col-span-2"><span className={K_LABEL}>Introduction</span><textarea value={value.intro} onChange={e => set({ intro: e.target.value })} rows={2} maxLength={1000} className={`${K_AREA} mt-1`} /></label>
            </div>
            <FieldsEditor fields={value.fields} targets={targets} onChange={fields => set({ fields })} />
            <label className="flex items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={value.allowEdits ?? false} onChange={e => set({ allowEdits: e.target.checked })} className="accent-primary" />
                Allow candidates to edit their response
            </label>
            <label className="block"><span className={K_LABEL}>Consent (the candidate must tick it)</span><textarea value={value.consentText} onChange={e => set({ consentText: e.target.value })} rows={2} maxLength={1000} className={`${K_AREA} mt-1`} /></label>
        </section>
    );
}

/**
 * Screening and interviews (owner 2026-11-24): the screening questions sent on WhatsApp when someone moves to the
 * screening stage, the interview invite and reminder templates and guidelines, the company profile link, and the
 * rejection email. "Keep it configurable": all of it is HR's.
 */
function ScreeningEditor({ orgId, value, targets, onChange }: { orgId: string; value: OutreachSettings; targets: Record<ApplicationTarget, string>; onChange: (v: OutreachSettings) => void }) {
    const s = value.screening;
    const iv = value.interview;
    const setS = (patch: Partial<OutreachSettings['screening']>) => onChange({ ...value, screening: { ...s, ...patch } });
    const setI = (patch: Partial<OutreachSettings['interview']>) => onChange({ ...value, interview: { ...iv, ...patch } });
    const [stages, setStages] = useState<{ key: string; name: string }[]>([]);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ stages: { key: string; name: string; hidden?: boolean }[] }>(`/api/candidates/stages${qs({ orgId })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted && res.ok) setStages(res.data.stages.filter(x => !x.hidden)); });
        return () => ctrl.abort();
    }, [orgId]);
    const wa = value.templates.filter(t => t.channel === 'whatsapp');
    const em = value.templates.filter(t => t.channel === 'email' && !WORKFLOW_EMAILS.some(workflow => workflow.id === t.id));
    const stageOptions = (current: string) => [...stages, ...(current && !stages.some(x => x.key === current) ? [{ key: current, name: current }] : [])];
    return (
        <div className="space-y-4">
            <section className={`${K_CARD} space-y-4 px-4 py-4 sm:px-5`} aria-label="Screening">
                <div>
                    <h2 className={H}>Screening questions</h2>
                    <p className="mt-0.5 text-sm text-text-secondary">When someone moves to the screening stage, they get a WhatsApp from the person who moved them, with their own link to these questions. Their answers fill their record and show on their Calls tab, beside the job description, for the screening call. No answer: a reminder at 24 h and 48 h, then &quot;No response&quot;.</p>
                </div>
                <label className="inline-flex items-center gap-2 text-sm font-semibold text-text-primary"><input type="checkbox" checked={s.enabled} onChange={e => setS({ enabled: e.target.checked })} className={CHECK} />Send the screening questions on the move</label>
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block"><span className={K_LABEL}>The stage that sends them</span>
                        <select value={s.stageKey} onChange={e => setS({ stageKey: e.target.value })} className={`${INPUT} mt-1`}>{stageOptions(s.stageKey).map(x => <option key={x.key} value={x.key}>{x.name}</option>)}</select>
                    </label>
                    <label className="block"><span className={K_LABEL}>WhatsApp template</span>
                        <select value={s.whatsappTemplateId} onChange={e => setS({ whatsappTemplateId: e.target.value })} className={`${INPUT} mt-1`}>{wa.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
                    </label>
                    <label className="block"><span className={K_LABEL}>Most questions per position (standard ones included)</span><input type="number" min={5} max={40} value={s.maxQuestions} onChange={e => setS({ maxQuestions: Math.max(5, Math.min(40, Number(e.target.value) || 25)) })} className={`${INPUT} mt-1`} /></label>
                    <label className="block"><span className={K_LABEL}>No answer after (hours, excluding Sundays)</span><input type="number" min={24} max={336} value={s.noResponseAfterHours} onChange={e => setS({ noResponseAfterHours: Math.max(24, Math.min(336, Number(e.target.value) || 72)) })} className={`${INPUT} mt-1`} /></label>
                    <p className="text-sm text-text-secondary">No response is flagged for HR review. The candidate stays in the current stage until a person decides.</p>
                    <label className="block sm:col-span-2"><span className={K_LABEL}>Introduction on the questions page</span><input value={s.intro} onChange={e => setS({ intro: e.target.value })} maxLength={1000} className={`${INPUT} mt-1`} /></label>
                </div>
                <FieldsEditor fields={s.fields} targets={targets} onChange={fields => setS({ fields })} screening />
            </section>
            <section className={`${K_CARD} space-y-4 px-4 py-4 sm:px-5`} aria-label="Interviews">
                <div>
                    <h2 className={H}>Interviews</h2>
                    <p className="mt-0.5 text-sm text-text-secondary">Each interview gets its own page for the candidate: the job description, your company profile, these guidelines, how to join (or the address), and &quot;Will you attend? Yes / No&quot;. The WhatsApp invite and the reminder (the day before) link to it. A &quot;No&quot; tells whoever booked the interview.</p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block"><span className={K_LABEL}>WhatsApp invite</span>
                        <select value={iv.inviteTemplateId} onChange={e => setI({ inviteTemplateId: e.target.value })} className={`${INPUT} mt-1`}><option value="">The standard invite</option>{wa.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
                    </label>
                    <label className="block"><span className={K_LABEL}>WhatsApp reminder (the day before)</span>
                        <select value={iv.reminderTemplateId} onChange={e => setI({ reminderTemplateId: e.target.value })} className={`${INPUT} mt-1`}><option value="">No WhatsApp reminder</option>{wa.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
                    </label>
                    <label className="block"><span className={K_LABEL}>WhatsApp scorecard after completion</span>
                        <select value={iv.scorecardTemplateId} onChange={e => setI({ scorecardTemplateId: e.target.value })} className={`${INPUT} mt-1`}>
                            <option value="">Email only</option>{wa.filter(isScorecardWhatsAppTemplate).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                        </select>
                    </label>
                </div>
            </section>
            <section className={`${K_CARD} space-y-3 px-4 py-4 sm:px-5`} aria-label="Rejection email">
                <h2 className={H}>Rejection email</h2>
                <p className="text-sm text-text-secondary">Offered after someone is moved to a rejected stage. HR presses Send; nothing goes on its own. Edit its wording under Templates.</p>
                <select aria-label="Rejection email template" value={value.rejectionEmailTemplateId} onChange={e => onChange({ ...value, rejectionEmailTemplateId: e.target.value })} className={`${INPUT} sm:max-w-md`}>
                    <option value="">Don&apos;t offer an email</option>{em.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
            </section>
        </div>
    );
}

/** Ready-made assignments, offer breakup rows, and approvals. */
function OfferSettingsEditor({ value, onChange, files, setFile }: {
    value: OutreachSettings; onChange: (v: OutreachSettings) => void;
    files: Record<string, File | undefined>; setFile: (id: string, file: File | null) => void;
}) {
    const a = value.assignment;
    const o = value.offer;
    const setA = (patch: Partial<OutreachSettings['assignment']>) => onChange({ ...value, assignment: { ...a, ...patch } });
    const setO = (patch: Partial<OutreachSettings['offer']>) => onChange({ ...value, offer: { ...o, ...patch } });
    const setLib = (i: number, patch: Partial<OutreachSettings['assignment']['library'][number]>) => setA({ library: a.library.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
    const wa = value.templates.filter(t => t.channel === 'whatsapp');
    const lines = (v: string) => v.split('\n').map(x => x.trim()).filter(Boolean);
    const rows = (label: string, list: string[], set: (v: string[]) => void) => (
        <label className="block"><span className={K_LABEL}>{label}, one per line</span><textarea value={list.join('\n')} onChange={e => set(lines(e.target.value).slice(0, 20))} rows={5} className={`${K_AREA} mt-1`} /></label>
    );
    return (
        <div className="space-y-4">
            <section className={`${K_CARD} space-y-4 px-4 py-4 sm:px-5`} aria-label="Assignments">
                <div>
                    <h2 className={H}>Assignments</h2>
                    <p className="mt-0.5 text-sm text-text-secondary">Ready-made assignments per department: HR picks one when sending (Candidate → Assignments) and can still edit it. The candidate gets a WhatsApp with their own page: the brief, any attached file or Drive link, the deadline, and where to submit. The AI score against the JD shows to HR only.</p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block"><span className={K_LABEL}>WhatsApp template</span>
                        <select value={a.whatsappTemplateId} onChange={e => setA({ whatsappTemplateId: e.target.value })} className={`${INPUT} mt-1`}>{wa.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
                    <label className="block"><span className={K_LABEL}>Working days to submit (default)</span><input type="number" min={1} max={30} value={a.defaultDueDays} onChange={e => setA({ defaultDueDays: Math.max(1, Math.min(30, Number(e.target.value) || 3)) })} className={`${INPUT} mt-1`} /></label>
                </div>
                <ol className="space-y-3">
                    {a.library.map((t, i) => (
                        <li key={t.id} className={`${K_WELL} grid gap-2 px-3 py-3 sm:grid-cols-2`}>
                            <input aria-label="Name" placeholder="Name (for HR)" value={t.name} onChange={e => setLib(i, { name: e.target.value })} maxLength={80} className={INPUT} />
                            <input aria-label="Department" placeholder="Department" value={t.department} onChange={e => setLib(i, { department: e.target.value })} maxLength={80} className={INPUT} />
                            <input aria-label="Title" placeholder="Title the candidate sees" value={t.title} onChange={e => setLib(i, { title: e.target.value })} maxLength={200} className={`${INPUT} sm:col-span-2`} />
                            <textarea aria-label="Brief" placeholder="The brief" value={t.brief} onChange={e => setLib(i, { brief: e.target.value })} rows={4} maxLength={8000} className={`${K_AREA} sm:col-span-2`} />
                            <textarea aria-label="Guidelines" placeholder="Guidelines (optional)" value={t.guidelines} onChange={e => setLib(i, { guidelines: e.target.value })} rows={2} maxLength={4000} className={`${K_AREA} sm:col-span-2`} />
                            <BriefAttachmentField name={files[t.id]?.name ?? t.attachment?.name} onChange={file => { setFile(t.id, file); if (!file) setLib(i, { attachment: null }); }} />
                            <input aria-label="Drive link" placeholder="Drive link (optional)" value={t.driveLink} onChange={e => setLib(i, { driveLink: e.target.value })} maxLength={500} className={INPUT} />
                            <div className="flex items-center gap-2">
                                <input aria-label="Days to submit" type="number" min={1} max={30} value={t.dueDays} onChange={e => setLib(i, { dueDays: Math.max(1, Math.min(30, Number(e.target.value) || 3)) })} className={`${K_FIELD} w-24`} /><span className="text-sm text-text-secondary">days</span>
                                <button type="button" aria-label={`Remove ${t.name}`} onClick={() => { setFile(t.id, null); setA({ library: a.library.filter((_, j) => j !== i) }); }} className={`${K_ICON_BTN_DANGER} ml-auto`}><Trash2 className="h-4 w-4" /></button>
                            </div>
                        </li>
                    ))}
                </ol>
                <button type="button" disabled={a.library.length >= 50} onClick={() => setA({ library: [...a.library, { id: slug('assignment', a.library.map(t => t.id)), name: 'New assignment', department: '', title: '', brief: '', guidelines: '', driveLink: '', dueDays: a.defaultDueDays }] })} className={K_BTN}><Plus className="h-4 w-4" />Add a ready-made assignment</button>
            </section>
            <section className={`${K_CARD} space-y-4 px-4 py-4 sm:px-5`} aria-label="Offer">
                <div>
                    <h2 className={H}>Offer: salary breakup and approvals</h2>
                    <p className="mt-0.5 text-sm text-text-secondary">The breakup (annexure) is approved before the candidate sees it: the hiring manager first (who raised the request), then the HR Head, then the Director. Once released, the candidate gets the letter of intent with the breakup by email and WhatsApp, and accepts or declines on its page.</p>
                </div>
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                    <label className="inline-flex items-center gap-2 text-sm font-semibold text-text-primary"><input type="checkbox" checked={o.hiringManagerApproves} onChange={e => setO({ hiringManagerApproves: e.target.checked })} className={CHECK} />The hiring manager approves first</label>
                    <label className="inline-flex items-center gap-2 text-sm font-semibold text-text-primary"><input type="checkbox" checked={o.directorAlways} onChange={e => setO({ directorAlways: e.target.checked })} className={CHECK} />Require Director approval for within-budget offers without a department head</label>
                </div>
                <label className="block sm:max-w-md"><span className={K_LABEL}>Letter of intent WhatsApp template</span>
                    <select value={o.loiTemplateId} onChange={e => setO({ loiTemplateId: e.target.value })} className={`${INPUT} mt-1`}>{wa.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
                <div className="grid gap-3 sm:grid-cols-3">
                    {rows('Earnings (per month)', o.earnings, earnings => setO({ earnings }))}
                    {rows('Deductions (per month)', o.deductions, deductions => setO({ deductions }))}
                    {rows('Benefits (per year)', o.benefits, benefits => setO({ benefits }))}
                </div>
            </section>
        </div>
    );
}

function TemplatesEditor({ value, placeholders, onChange }: { value: OutreachTemplate[]; placeholders: Record<Placeholder, string>; onChange: (v: OutreachTemplate[]) => void }) {
    const setT = (i: number, patch: Partial<OutreachTemplate>) => onChange(value.map((t, j) => (j === i ? { ...t, ...patch } : t)));
    const sample = { candidate_name: 'Alex Shah', full_name: 'Alex Shah', first_name: 'Alex', role: 'Facilities Manager', company: 'Example Company', reviewer_name: 'Jordan Rao', recruiter_name: 'Sam Patel', event_subject: 'Review requested · Facilities Manager', event_details: 'Department: Operations\nLocation: Bengaluru', decision: 'Approved', interview_time: '12 January, 10:30 am IST' };
    const preview = (text: string) => fillTemplate(text, Object.fromEntries(Object.keys(placeholders).map(key => [key, sample[key as keyof typeof sample] ?? (key.endsWith('link') || key.endsWith('page') ? 'https://example.com/review' : placeholders[key as Placeholder])]))).text;
    const keys = Object.keys(placeholders) as Placeholder[];
    const [selection, setSelection] = useState('');
    const i = Math.max(0, value.findIndex(template => template.id === selection));
    const t = value[i];
    const add = (channel: 'whatsapp' | 'email') => {
        const id = slug(channel === 'whatsapp' ? 'wa_template' : 'email_template', value.map(t => t.id));
        const template: OutreachTemplate = channel === 'whatsapp'
            ? { id, name: 'New WhatsApp template', channel, campaign: '', params: ['first_name'], body: 'Hello {{first_name}},' }
            : { id, name: 'New email template', channel, subject: '{{role}} at {{company}}', body: 'Hello {{first_name}},' };
        onChange([...value, template]);
        setSelection(id);
    };
    return (
        <section className={`${K_CARD} space-y-4 px-4 py-4 sm:px-5`} aria-label="Message templates">
            <div>
                <h2 className={H}>Message templates</h2>
                <details className="mt-2 text-sm text-text-secondary"><summary className="cursor-pointer">Available placeholders and WhatsApp settings</summary>
                    <p className="mt-2">Each message needs a value for every placeholder it uses. {keys.map(k => <code key={k} title={placeholders[k]} className="mr-1">{`{{${k}}}`}</code>)}</p>
                    <p className="mt-2">For WhatsApp, enter the campaign name and variables in the order approved in AiSensy.</p>
                </details>
            </div>
            <label className="block"><span className={K_LABEL}>Template to edit</span>
                <select className={INPUT} value={t?.id ?? ''} onChange={event => setSelection(event.target.value)}>
                    {(['email','whatsapp'] as const).map(channel => <optgroup key={channel} label={channel === 'email' ? 'Email' : 'WhatsApp'}>
                        {value.filter(item => item.channel === channel).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </optgroup>)}
                </select>
            </label>
            {t && <div key={t.id} className={`${K_WELL} space-y-2 px-3 py-3`}>
                <div className="flex flex-wrap items-center gap-2">
                    <StatusPill tone={t.channel === 'whatsapp' ? 'green' : 'blue'}>{t.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}</StatusPill>
                    <input aria-label="Template name" value={t.name} onChange={e => setT(i, { name: e.target.value })} maxLength={80} className={`${K_FIELD} min-w-0 flex-1`} />
                    {!WORKFLOW_EMAILS.some(system => system.id === t.id) && <button type="button" aria-label={`Remove ${t.name}`} onClick={() => onChange(value.filter((_, j) => j !== i))} className={K_ICON_BTN_DANGER}><Trash2 className="h-4 w-4" /></button>}
                </div>
                {t.channel === 'whatsapp' ? (
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                        <label className="block"><span className={K_LABEL}>AiSensy campaign name</span><input value={t.campaign ?? ''} onChange={e => setT(i, { campaign: e.target.value })} maxLength={120} placeholder="hr_candidate_job_opening_v1" className={`${INPUT} mt-1 font-mono`} /></label>
                        <div><span className={K_LABEL}>Variables in order</span>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                                {(t.params ?? []).map((p, j) => (
                                    <span key={j} className="inline-flex items-center gap-1">
                                        <span className="text-xs text-text-tertiary">{`{{${j + 1}}}`}</span>
                                        <select aria-label={`Variable ${j + 1}`} value={p} onChange={e => setT(i, { params: (t.params ?? []).map((x, k) => (k === j ? e.target.value as Placeholder : x)) })} className="h-8 rounded-lg border border-border bg-surface px-2 text-xs text-text-primary outline-none focus:border-primary focus:ring-2 focus:ring-primary/20">
                                            {keys.map(k => <option key={k} value={k}>{k}</option>)}
                                        </select>
                                        <button type="button" aria-label={`Remove variable ${j + 1}`} onClick={() => setT(i, { params: (t.params ?? []).filter((_, k) => k !== j) })} className="inline-flex h-6 w-6 items-center justify-center rounded text-text-tertiary hover:bg-red-50 hover:text-red-700 focus-visible:outline-2 focus-visible:outline-primary dark:hover:bg-red-500/10 dark:hover:text-red-400">×</button>
                                    </span>
                                ))}
                                {(t.params?.length ?? 0) < 10 && <button type="button" onClick={() => setT(i, { params: [...(t.params ?? []), 'first_name'] })} className={K_BTN_GHOST}><Plus className="h-3.5 w-3.5" />Variable</button>}
                            </div>
                        </div>
                    </div>
                ) : (
                    <label className="block"><span className={K_LABEL}>Subject</span><input value={t.subject ?? ''} onChange={e => setT(i, { subject: e.target.value })} maxLength={250} className={`${INPUT} mt-1`} /></label>
                )}
                {t.channel === 'email' && <label className="block"><span className={K_LABEL}>Button label</span><input className={INPUT} maxLength={80} placeholder="Use the default action label" value={t.buttonLabel ?? ''} onChange={e => setT(i, {buttonLabel:e.target.value})} /></label>}
                <label className="block"><span className={K_LABEL}>{t.channel === 'whatsapp' ? 'What the approved template says (preview)' : 'Message'}</span><textarea value={t.body} onChange={e => setT(i, { body: e.target.value })} rows={6} maxLength={5000} className={`${K_AREA} mt-1`} /></label>
                {t.channel === 'email' && <details><summary className="cursor-pointer text-sm font-semibold">Preview with sample details</summary>
                    <div className={K_WELL}><strong>{preview(t.subject ?? '')}</strong><p className="whitespace-pre-wrap">{preview(t.body)}</p>
                    <span className={K_BTN_PRIMARY}>{t.buttonLabel || 'Open details'}</span><p>https://example.com/recruitment/review</p></div></details>}
            </div>}
            <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => add('whatsapp')} className={K_BTN}><Plus className="h-4 w-4" />WhatsApp template</button>
                <button type="button" onClick={() => add('email')} className={K_BTN}><Plus className="h-4 w-4" />Email template</button>
            </div>
        </section>
    );
}

function AutoEditor({ value, onChange }: { value: OutreachSettings; onChange: (v: OutreachSettings) => void }) {
    const a = value.auto;
    const set = (patch: Partial<OutreachSettings['auto']>) => onChange({ ...value, auto: { ...a, ...patch } });
    const wa = value.templates.filter(t => t.channel === 'whatsapp');
    const em = value.templates.filter(t => t.channel === 'email' && !WORKFLOW_EMAILS.some(workflow => workflow.id === t.id));
    return (
        <section className={`${K_CARD} space-y-4 px-4 py-4 sm:px-5`} aria-label="Automatic outreach">
            <div>
                <h2 className={H}>When a hiring request is approved</h2>
                <p className="mt-0.5 text-sm text-text-secondary">Search the database for the new position (its skills and experience{a.matchLocation ? ', and its location' : ''}) and send the matches the job opening with their own application link. Blacklisted people, and anyone messaged about a job lately, are left out. Messages go between 9 am and 7 pm IST, Monday to Saturday.</p>
            </div>
            <label className="inline-flex items-center gap-2 text-sm font-semibold text-text-primary"><input type="checkbox" checked={a.enabled} onChange={e => set({ enabled: e.target.checked })} className={CHECK} />Contact matching candidates automatically</label>
            <div className="grid gap-3 sm:grid-cols-2">
                <label className="block"><span className={K_LABEL}>WhatsApp template</span>
                    <select value={a.whatsappTemplateId ?? ''} onChange={e => set({ whatsappTemplateId: e.target.value || null })} className={`${INPUT} mt-1`}>
                        <option value="">No WhatsApp</option>{wa.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                </label>
                <label className="block"><span className={K_LABEL}>Email template (needs Zoho Mail connected)</span>
                    <select value={a.emailTemplateId ?? ''} onChange={e => set({ emailTemplateId: e.target.value || null })} className={`${INPUT} mt-1`}>
                        <option value="">No email</option>{em.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                </label>
                <label className="block"><span className={K_LABEL}>At most this many people per request</span><input type="number" min={1} max={500} value={a.maxPerRequest} onChange={e => set({ maxPerRequest: Math.max(1, Math.min(500, Number(e.target.value) || 1)) })} className={`${INPUT} mt-1`} /></label>
                <label className="block"><span className={K_LABEL}>Skip anyone messaged in the last (days)</span><input type="number" min={0} max={365} value={a.skipContactedDays} onChange={e => set({ skipContactedDays: Math.max(0, Math.min(365, Number(e.target.value) || 0)) })} className={`${INPUT} mt-1`} /></label>
            </div>
            <label className="inline-flex items-center gap-2 text-sm text-text-primary"><input type="checkbox" checked={a.matchLocation} onChange={e => set({ matchLocation: e.target.checked })} className={CHECK} />Only people in the role&apos;s location (or willing to move there)</label>
        </section>
    );
}

/** The bulk send dialog's data, loaded once per opening. */
