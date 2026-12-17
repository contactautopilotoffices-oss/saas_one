'use client';

import React from 'react';
import { Briefcase, Clock, FileText, GraduationCap, Mail, MapPin, MessageCircle, PanelRightOpen, Phone, Sparkles, X } from 'lucide-react';
import { EDUCATION_TYPES, NO_QUALIFICATION } from '@/backend/lib/candidates/filters';
import type { CandidateRecord, RecordStatus, SearchResult } from '@/backend/lib/candidates/types';
import { telHref, whatsappHref } from './export-csv';
import { formatDate, formatInr, formatMonths, formatNotice } from './format';
import { CHIP, FOCUS_IN, MARK_TINT, MatchRing, OriginTag, Pill, RoundAvatar, SECTION_TITLE, STATUS_PILL, WhyThisMatch, WorkedOut } from './ResultCard';
import { BlacklistedTag } from './Remarks';
import { BTN_PRIMARY, CopyButton, Dropdown, Marked, Spinner, STATUS_OPTIONS } from './ui';

/*
 * Revamp (owner 2026-11-30, after the reference reels): the same quick view in the new skin: the avatar inside the
 * match ring, three tinted tiles to reach the person, the facts as small tiles instead of a long list of rows, and the
 * "Open full profile" button pinned at the foot. Every link, row and section is the one that was there before.
 */

/** A tile to reach the person: a tinted icon over a label; lifts on hover. */
const REACH = 'group inline-flex min-w-0 flex-col items-center justify-center gap-y-1.5 rounded-[14px] border border-border-subtle bg-surface px-1.5 py-2.5 text-[13px] font-semibold text-text-primary transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-transparent hover:shadow-[var(--w-shadow-hover)]';
const REACH_OFF = 'inline-flex min-w-0 cursor-not-allowed flex-col items-center justify-center gap-y-1.5 rounded-[14px] border border-border-subtle bg-surface-elevated px-1.5 py-2.5 text-[13px] font-semibold text-text-tertiary';
const REACH_ICON = 'flex h-9 w-9 items-center justify-center rounded-xl transition-transform duration-300 ease-[var(--w-ease-patient)] group-hover:scale-110 group-hover:-rotate-6';

/**
 * Reaching the person: a link each, so the phone, WhatsApp or the mail app opens. Nothing is sent or logged from here.
 * A way that has no number or address on record is shown switched off, with the reason.
 */
export function ContactActions({ record: r }: { record: CandidateRecord }) {
    const whatsapp = r.phone ? whatsappHref(r.phone) : null;
    return (
        <div className="space-y-2.5">
            <div className="grid grid-cols-3 gap-x-2 gap-y-2">
                {r.phone
                    ? <a href={telHref(r.phone)} aria-label={`Call ${r.fullName}`} className={REACH}><span className={`${REACH_ICON} bg-green-50 text-green-800 dark:bg-green-400/15 dark:text-green-200`}><Phone className="h-[17px] w-[17px]" aria-hidden /></span>Call</a>
                    : <span className={REACH_OFF} title="No phone number on record" aria-disabled="true"><span className={`${REACH_ICON} bg-surface`}><Phone className="h-[17px] w-[17px]" aria-hidden /></span>Call</span>}
                {whatsapp
                    ? <a href={whatsapp} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${r.fullName} (opens in a new tab)`} className={REACH}><span className={`${REACH_ICON} bg-primary/10 text-primary-dark dark:text-primary`}><MessageCircle className="h-[17px] w-[17px]" aria-hidden /></span>WhatsApp</a>
                    : <span className={REACH_OFF} title="No mobile number on record" aria-disabled="true"><span className={`${REACH_ICON} bg-surface`}><MessageCircle className="h-[17px] w-[17px]" aria-hidden /></span>WhatsApp</span>}
                {r.email
                    ? <a href={`mailto:${r.email}`} aria-label={`Email ${r.fullName}`} className={REACH}><span className={`${REACH_ICON} bg-blue-50 text-blue-800 dark:bg-blue-400/15 dark:text-blue-200`}><Mail className="h-[17px] w-[17px]" aria-hidden /></span>Email</a>
                    : <span className={REACH_OFF} title="No email on record" aria-disabled="true"><span className={`${REACH_ICON} bg-surface`}><Mail className="h-[17px] w-[17px]" aria-hidden /></span>Email</span>}
            </div>
            {(r.phone || r.email) && (
                <div className="divide-y divide-border-subtle rounded-[14px] bg-surface-elevated px-3 text-sm">
                    {r.phone && <p className="flex h-10 items-center justify-between gap-x-2"><span className="inline-flex min-w-0 items-center gap-x-2.5 tabular-nums text-text-primary"><Phone className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden />{r.phone}</span><CopyButton value={r.phone} label="phone number" /></p>}
                    {r.email && <p className="flex h-10 items-center justify-between gap-x-2"><span className="inline-flex min-w-0 items-center gap-x-2.5 text-text-primary" title={r.email}><Mail className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden /><span className="truncate">{r.email}</span></span><CopyButton value={r.email} label="email" /></p>}
                </div>
            )}
        </div>
    );
}

/** One fact as a small tile: a grey label over a bold value. */
function Tile({ label, icon: Icon, children }: { label: string; icon?: React.ComponentType<{ className?: string }>; children: React.ReactNode }) {
    return (
        <div className="min-w-0 rounded-xl border border-border-subtle px-3 py-2">
            <dt className="flex items-center gap-x-1 text-[11px] text-text-secondary">{Icon && <Icon className="h-3 w-3 shrink-0 text-text-tertiary" aria-hidden />}{label}</dt>
            <dd className="mt-0.5 break-words text-[13px] font-semibold tabular-nums text-text-primary">{children}</dd>
        </div>
    );
}

/**
 * The quick view beside the result list on a wide screen (owner 2026-11-11, redesign): the candidate whose card was
 * clicked, without leaving the list. It is closed until a card is clicked, and has its own close button, so the list
 * has the full width the rest of the time. Calling, WhatsApp and email are plain links (nothing is logged yet). "Open
 * full profile" is the workspace with the resume beside the details. A row with no value is left out.
 */
export default function QuickView({ result, onOpen, onStatus, statusBusy, onClose }: {
    result: SearchResult;
    onOpen: (record: CandidateRecord) => void;
    onStatus: (record: CandidateRecord, status: RecordStatus) => void;
    statusBusy: boolean;
    onClose: () => void;
}) {
    const r = result.record;
    const x = r.extras;
    const ranked = result.matchPercent !== null;
    const hasMatch = result.criteria.length > 0 || result.reasons.length > 0 || result.missing.length > 0 || !!result.fit;
    const qualifications = x ? [x.ugQualification, x.pgQualification, x.ppgQualification].filter(q => q && q.toLowerCase() !== NO_QUALIFICATION) : [];
    const education = [qualifications.join(', '), x?.institute, x?.degreeYear, EDUCATION_TYPES.find(t => t.id === x?.educationType)?.label].filter(Boolean).join(' · ');
    const role = [r.currentDesignation, r.currentOrganization].filter(Boolean).join(' at ');
    const roleWorkedOut = r.inferred?.includes('currentDesignation') || r.inferred?.includes('currentOrganization');

    return (
        <aside aria-label={`Quick view: ${r.fullName}`} className={`${FOCUS_IN} recruitment-rise flex max-h-[calc(100dvh/var(--app-zoom,1)-6rem)] flex-col overflow-hidden rounded-[20px] border border-border-subtle bg-surface shadow-[var(--w-shadow)]`}>
            <div className="flex flex-col gap-y-4 overflow-y-auto overscroll-contain px-5 pb-3 pt-4">
                <div className="flex items-center gap-x-2">
                    <p className="text-[11px] font-semibold uppercase tracking-[.05em] text-text-secondary">Quick view</p>
                    <button type="button" onClick={onClose} aria-label="Close the quick view" title="Close" className="ml-auto -mr-2 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-border-subtle text-text-secondary transition-colors hover:bg-muted hover:text-text-primary">
                        <X className="h-4 w-4" aria-hidden />
                    </button>
                </div>

                <div className="flex items-center gap-x-3.5">
                    {ranked
                        ? <MatchRing percent={result.matchPercent as number} size={64} />
                        : <RoundAvatar name={r.fullName} size="xl" />}
                    <div className="min-w-0 flex-1">
                        <h2 className="break-words font-display text-lg font-bold leading-snug tracking-[-0.01em] text-text-primary">{r.fullName}</h2>
                        <p className="break-words text-[13px] text-text-secondary">
                            {role || <span className="text-text-secondary">No current role on record</span>}
                            {role && roleWorkedOut && <WorkedOut what="the latest employer" />}
                        </p>
                        {r.location && <p className="mt-0.5 inline-flex items-center gap-x-1 text-xs text-text-secondary"><MapPin className="h-3 w-3 text-text-tertiary" aria-hidden />{r.location}</p>}
                    </div>
                    {ranked && (
                        <div className="shrink-0 text-right">
                            <p className="font-display text-xl font-bold leading-none tabular-nums text-primary-dark dark:text-primary">{Math.round(result.matchPercent as number)}%</p>
                            <p className="mt-0.5 text-[11px] text-text-secondary">match</p>
                        </div>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
                    <span className={`inline-flex ${STATUS_PILL}`}>
                        <Dropdown variant="pill" value={r.status} options={STATUS_OPTIONS} onChange={s => onStatus(r, s)} label={`Status of ${r.fullName}`} />
                    </span>
                    {statusBusy && <Spinner className="h-3.5 w-3.5 text-text-tertiary" />}
                    {r.hasResume === true && <Pill tone="green" icon={FileText}>Resume</Pill>}
                    {r.blacklisted && <BlacklistedTag entry={r.blacklist} />}
                    {r.hasResume === false && <Pill tone="amber">No resume</Pill>}
                    <OriginTag record={r} />
                </div>

                <ContactActions record={r} />

                {ranked && hasMatch && (
                    <section aria-label="Why this match">
                        <p className={`${SECTION_TITLE} mb-2 flex items-center gap-x-1.5`}><Sparkles className="h-3.5 w-3.5 text-accent-dark dark:text-accent" aria-hidden />Why this match</p>
                        <WhyThisMatch result={result} stacked />
                    </section>
                )}

                <section aria-label="Details">
                    <p className={`${SECTION_TITLE} mb-2`}>Details</p>
                    <dl className="grid grid-cols-2 gap-2">
                    {r.role && <Tile label="Role sourced for" icon={Briefcase}>{r.role}</Tile>}
                    {r.totalExpMonths !== null && <Tile label="Total experience" icon={Briefcase}>{formatMonths(r.totalExpMonths)}{r.inferred?.includes('totalExpMonths') && <WorkedOut />}</Tile>}
                    {r.relevantExpMonths !== null && <Tile label="Relevant experience" icon={Briefcase}>{formatMonths(r.relevantExpMonths)}</Tile>}
                    {r.noticePeriodDays !== null && <Tile label="Notice period" icon={Clock}>{formatNotice(r.noticePeriodDays)}</Tile>}
                    {r.currentInhand !== null && <Tile label="Current in-hand / month">{formatInr(r.currentInhand)}</Tile>}
                    {r.expectedInhand !== null && <Tile label="Expected in-hand / month">{formatInr(r.expectedInhand)}</Tile>}
                    {x?.industry && <Tile label="Industry">{x.industry}</Tile>}
                    {x && x.preferredLocations.length > 0 && <Tile label="Would move to" icon={MapPin}>{x.preferredLocations.join(', ')}</Tile>}
                    {r.sourcingDate && <Tile label="Sourced">{formatDate(r.sourcingDate)}{r.candidateSource ? ` · ${r.candidateSource}` : ''}</Tile>}
                    </dl>
                    {education && (
                        <dl className="mt-2"><Tile label="Education" icon={GraduationCap}>{education}</Tile></dl>
                    )}
                </section>

                {x && x.skills.length > 0 && (
                    <section aria-label="Skills">
                        <p className={`${SECTION_TITLE} mb-1.5`}>Skills</p>
                        <ul className="flex flex-wrap gap-x-1.5 gap-y-1.5">
                            {x.skills.map(skill => <li key={skill} className={CHIP}>{skill}</li>)}
                        </ul>
                    </section>
                )}

                {r.remark && (
                    <section aria-label="Remark">
                        <p className={`${SECTION_TITLE} mb-1.5`}>Remark</p>
                        <p className="whitespace-pre-wrap break-words rounded-xl bg-amber-50 px-3 py-2.5 text-[13px] text-text-primary dark:bg-amber-400/10">{r.remark}</p>
                    </section>
                )}

                {(r.resumeSnippet || x?.resumeSummary) && (
                    <section aria-label="From the resume">
                        <p className={`${SECTION_TITLE} mb-1.5`}>From the resume</p>
                        {x?.resumeSummary && <p className="text-[13px] leading-relaxed text-text-secondary">{x.resumeSummary}</p>}
                        {r.resumeSnippet && <p className={`${MARK_TINT} mt-2 rounded-xl bg-surface-elevated px-3 py-2 text-[13px] leading-relaxed text-text-primary`}><Marked parts={r.resumeSnippet} /></p>}
                    </section>
                )}
            </div>

            <div className="shrink-0 bg-gradient-to-t from-surface via-surface to-transparent px-4 pb-4 pt-3">
                <button type="button" onClick={() => onOpen(r)} className={`${BTN_PRIMARY} h-11 w-full rounded-[14px]`}><PanelRightOpen className="h-4 w-4" />Open full profile and resume</button>
            </div>
        </aside>
    );
}
