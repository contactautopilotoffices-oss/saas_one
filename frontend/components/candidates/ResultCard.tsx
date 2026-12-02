'use client';

import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { BadgeIndianRupee, Briefcase, Check, ChevronDown, CircleHelp, Clock, FileSpreadsheet, FileText, Mail, MapPin, PanelRightOpen, Phone, Sparkles, UserPlus } from 'lucide-react';
import { NO_QUALIFICATION } from '@/backend/lib/candidates/filters';
import { originLabel, recordOrigin, type CandidateRecord, type RecordStatus, type SearchResult } from '@/backend/lib/candidates/types';
import { telHref } from './export-csv';
import { formatInr, formatMonths, formatNotice } from './format';
import { BlacklistedTag } from './Remarks';
import { BTN_GHOST, CopyButton, Dropdown, EASE_PATIENT, initials, Marked, NUM_SM, Spinner, STATUS_OPTIONS, Tag } from './ui';

/*
 * Revamp (owner 2026-11-30, after the reference reels): the same card content in the new skin: a round avatar, the
 * name beside the status pill, facts with small icons, teal-tinted chips for the keywords that matched, and the AI
 * match as a ring that fills in. Every control keeps its job.
 */

/** Score bar fill. The bar length carries the value; colour stays the brand primary (no traffic-light fills). */
export function CriterionBar({ label, score, weight }: { label: string; score: number; weight: number }) {
    const pct = Math.max(0, Math.min(100, Math.round(score)));
    return (
        <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1.5">
            <span className="truncate text-sm font-medium text-text-primary">{label}</span>
            <span className="text-xs text-text-tertiary">
                <span className={`${NUM_SM} text-text-primary`}>{pct}</span>
                <span className="tabular-nums"> · weight {Math.round(weight)}%</span>
            </span>
            <span className="col-span-2 h-2 overflow-hidden rounded-full bg-border-subtle" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${label} score`}>
                <span className="block h-full rounded-full bg-primary transition-[width] duration-700 ease-[var(--w-ease-patient)]" style={{ width: `${pct}%` }} />
            </span>
        </li>
    );
}

/** Why AI placed a candidate where it did: the score per criterion, what supports it, and what HR should check. */
export function MatchDetails({ result, stacked = false }: { result: SearchResult; stacked?: boolean }) {
    return (
        <div className={`grid gap-x-4 gap-y-4 ${stacked ? '' : 'md:grid-cols-2'}`}>
            {result.criteria.length > 0 && (
                <div className={`rounded-xl bg-surface-elevated px-4 py-4 ${stacked ? '' : 'md:col-span-2'}`}>
                    <p className={`${SECTION_TITLE} mb-3`}>Score by criterion</p>
                    <ul className={`grid gap-x-8 gap-y-4 ${stacked ? '' : 'sm:grid-cols-2'}`}>
                        {result.criteria.map(c => <CriterionBar key={c.key} label={c.label} score={c.score} weight={c.weight} />)}
                    </ul>
                </div>
            )}
            {result.reasons.length > 0 && (
                <div className="min-w-0 rounded-xl bg-accent-light/60 px-4 py-3 dark:bg-accent/10">
                    <p className={`${SECTION_TITLE} mb-2 flex items-center gap-x-1.5`}><Sparkles className="h-3.5 w-3.5 text-accent-dark dark:text-accent" aria-hidden />Why it fits</p>
                    <ul className="space-y-2">
                        {result.reasons.map((x, i) => (
                            <li key={i} className="flex gap-x-2 gap-y-2 text-sm text-text-primary">
                                <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
                                <span className="min-w-0 break-words">{x}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {result.missing.length > 0 && (
                <div className="min-w-0 rounded-xl bg-surface-elevated px-4 py-3">
                    <p className={`${SECTION_TITLE} mb-2`}>Check:</p>
                    <ul className="space-y-2">
                        {result.missing.map((x, i) => (
                            <li key={i} className="flex gap-x-2 gap-y-2 text-sm text-text-primary">
                                <CircleHelp className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
                                <span className="min-w-0 break-words"><span className="sr-only">Check: </span>{x}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
}

/** Visible keyboard focus inside the card and the quick view (the workspace's one action colour). */
export const FOCUS_IN = '[&_:is(a,button,input,select):focus-visible]:outline-2 [&_:is(a,button,input,select):focus-visible]:outline-offset-2 [&_:is(a,button,input,select):focus-visible]:outline-primary';

/** Search keywords inside a resume line: a light amber tint (with its dark-mode pair) over the shared <Marked> marks. */
export const MARK_TINT = '[&_mark]:bg-amber-100 [&_mark]:text-amber-950 dark:[&_mark]:bg-amber-300/20 dark:[&_mark]:text-amber-50';

/** A small bordered button for the card's own actions ("Open", "Why this match"), as on the search toolbar. */
export const BTN_SMALL = 'inline-flex h-8 shrink-0 items-center gap-x-1.5 rounded-[10px] border border-border bg-surface px-3 text-[13px] font-semibold text-text-primary transition-[background-color,transform] duration-200 hover:-translate-y-px hover:bg-surface-elevated';

/** The status select as a small bordered pill (the shared Dropdown's pill is borderless). */
export const STATUS_PILL = '[&>button]:bg-surface [&>button]:ring-1 [&>button]:ring-inset [&>button]:ring-border';

/** A skill: small grey chip. */
export const CHIP = 'inline-flex h-6 items-center rounded-[7px] bg-surface-elevated px-2 text-xs font-medium text-text-secondary';
/** A skill or keyword that matched the search: the same chip in a light teal. */
export const CHIP_HIT = 'inline-flex h-6 items-center gap-x-1 rounded-[7px] bg-primary/10 px-2 text-xs font-semibold text-primary-dark dark:text-primary';

/** Section title in the quick view and the match details. */
export const SECTION_TITLE = 'text-[13px] font-semibold text-text-primary';

const PILL_TONE = {
    green: 'bg-green-50 text-green-800 ring-green-200 dark:bg-green-400/15 dark:text-green-200 dark:ring-green-400/25',
    amber: 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-400/15 dark:text-amber-200 dark:ring-amber-400/25',
    grey: 'bg-surface-elevated text-text-secondary ring-border',
} as const;

/** A small rounded tag on the card: light tint, dark text of the same family, a hairline ring. */
export function Pill({ tone = 'grey', icon: Icon, title, children }: {
    tone?: keyof typeof PILL_TONE; icon?: React.ComponentType<{ className?: string }>; title?: string; children: React.ReactNode;
}) {
    return (
        <span title={title} className={`inline-flex h-[22px] max-w-full items-center gap-x-1 whitespace-nowrap rounded-full px-2 text-xs font-semibold ring-1 ring-inset ${PILL_TONE[tone]}`}>
            {Icon && <Icon className="h-3 w-3 shrink-0" aria-hidden />}
            <span className="truncate">{children}</span>
        </span>
    );
}

const ROUND_AVATAR = { md: 'h-10 w-10 text-sm', lg: 'h-12 w-12 text-base', xl: 'h-[52px] w-[52px] text-[17px]' } as const;

/** Initials in a round tinted disc; the tint follows the name, so a list reads as different people at a glance. */
const AVATAR_TINTS = [
    'bg-primary/10 text-primary-dark dark:bg-primary/20 dark:text-primary-light',
    'bg-accent-light text-accent-dark dark:bg-accent/20 dark:text-accent',
    'bg-secondary-light text-secondary-dark dark:bg-secondary/20 dark:text-orange-200',
    'bg-pink-50 text-pink-800 dark:bg-pink-400/15 dark:text-pink-200',
    'bg-green-50 text-green-800 dark:bg-green-400/15 dark:text-green-200',
    'bg-blue-50 text-blue-800 dark:bg-blue-400/15 dark:text-blue-200',
] as const;
const tintOf = (name: string) => AVATAR_TINTS[[...name].reduce((n, ch) => n + ch.charCodeAt(0), 0) % AVATAR_TINTS.length];

export function RoundAvatar({ name, size = 'md' }: { name: string; size?: keyof typeof ROUND_AVATAR }) {
    return (
        <span aria-hidden className={`${ROUND_AVATAR[size]} ${tintOf(name)} inline-flex shrink-0 select-none items-center justify-center rounded-full font-display font-bold`}>
            {initials(name)}
        </span>
    );
}

/**
 * The AI match as a ring that fills in to the percentage (owner 2026-11-30 revamp). The number sits inside. Colour
 * stays the brand primary; the ring length carries the value.
 */
export function MatchRing({ percent, size = 52, caption }: { percent: number; size?: number; caption?: React.ReactNode }) {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    const stroke = size >= 60 ? 5 : 4.5;
    const r = (size - stroke) / 2;
    const length = 2 * Math.PI * r;
    return (
        <div className="flex shrink-0 flex-col items-center gap-y-0.5">
            <div className="relative" style={{ width: size, height: size }}>
                <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`AI match ${pct} percent`}>
                    <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border-subtle)" strokeWidth={stroke} />
                    <circle
                        className="recruitment-ring"
                        cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--primary)" strokeWidth={stroke} strokeLinecap="round"
                        strokeDasharray={length} strokeDashoffset={length * (1 - pct / 100)} transform={`rotate(-90 ${size / 2} ${size / 2})`}
                        style={{ '--ring-length': length } as React.CSSProperties}
                    />
                </svg>
                <span aria-hidden className="absolute inset-0 flex items-center justify-center font-display font-bold tabular-nums text-text-primary" style={{ fontSize: size >= 60 ? 17 : 14 }}>{pct}</span>
            </div>
            {caption && <span className="text-[11px] font-medium text-text-secondary">{caption}</span>}
        </div>
    );
}

/** One fact: a small grey icon, then the value (the label stays for the screen reader and the tooltip). */
function Fact({ icon: Icon, label, children }: { icon: React.ComponentType<{ className?: string }>; label: string; children: React.ReactNode }) {
    return (
        <span className="inline-flex min-w-0 items-center gap-x-1.5 whitespace-nowrap text-[13px] text-text-secondary" title={label}>
            <Icon className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden />
            <span className="sr-only">{label}: </span>
            <span className="font-semibold tabular-nums text-text-primary">{children}</span>
        </span>
    );
}

/** Where the record came from: the sheet, an uploaded resume, or typed in (owner 2026-11-11). */
export function OriginTag({ record }: { record: CandidateRecord }) {
    if (record.hasJobApplication) return <JobApplicationTag />;
    const origin = recordOrigin(record);
    const label = originLabel(record);
    return <Pill icon={origin === 'sheet' ? FileSpreadsheet : origin === 'resume' ? FileText : UserPlus} title={label}>{label}</Pill>;
}

export function JobApplicationTag() {
    return <Tag icon={FileText} tone="info" title="Submitted a job application form">Job application</Tag>;
}

/** Skills shown on a card before "+N more". */
const CARD_SKILLS = 7;

/** The highest degree on record with where it is from ("MBA · University of Mumbai"); null when the resume gave none. */
export function highestQualification(x: CandidateRecord['extras']): string | null {
    if (!x) return null;
    const degree = [x.ppgQualification, x.pgQualification, x.ugQualification].find(q => q && q.toLowerCase() !== NO_QUALIFICATION) ?? null;
    return degree ? [degree, x.institute].filter(Boolean).join(' · ') : null;
}

/**
 * Beside a value that was worked out from the employers on the resume, not stated on it (owner 2026-11-11): HR sees
 * at a glance that it is a reading of the dates, and the tooltip says so in full.
 */
export function WorkedOut({ what = 'the employment dates' }: { what?: string }) {
    return <span className="ml-1 whitespace-nowrap text-[11px] font-medium text-text-secondary" title={`Worked out from ${what} on the resume; the resume does not state it. Edit the candidate to correct it.`}>worked out</span>;
}

/**
 * One search result. Owner 2026-11-15: the same content as before in about half the height: the facts on one line
 * (label and value side by side), education and "sourced for" on the next, skills and where the keywords matched on
 * one row, the remark and the resume line each clamped to one line, and the status, phone and email on the last.
 * A click anywhere on the card opens the quick view; the controls inside keep their own job.
 */
export default function ResultCard({
    result, onStatus, statusBusy, onOpen, blankFields = [], checked, onCheck, focused = false, onFocus,
}: {
    result: SearchResult;
    onStatus: (record: CandidateRecord, status: RecordStatus) => void;
    statusBusy: boolean;
    /** Opens the candidate's workspace (resume beside the details). */
    onOpen: (record: CandidateRecord) => void;
    /** Filtered fields this record has no value for (shown through "blank details"). */
    blankFields?: string[];
    checked: boolean;
    onCheck: (record: CandidateRecord, on: boolean) => void;
    /** This card is the one shown in the quick view. */
    focused?: boolean;
    /** Given while the quick view is on screen: the name shows the candidate there instead of opening the workspace. */
    onFocus?: (record: CandidateRecord) => void;
}) {
    const [open, setOpen] = useState(false);
    const r = result.record;
    const x = r.extras;
    const detailsId = `cand-details-${r.id}`;
    const where = [r.currentDesignation, r.currentOrganization].filter(Boolean).join(' @ ');
    const hasDetails = result.criteria.length > 0 || result.reasons.length > 0 || result.missing.length > 0;
    const ranked = result.matchPercent !== null;
    const resumeSummary = x?.resumeSummary ?? null;
    // The line under the facts: AI's sentence when ranked, else the remark HR wrote.
    const note = result.summary?.trim() || null;
    const education = highestQualification(x);
    const skills = x?.skills ?? [];
    const hits = r.keywordHits ?? [];
    const hasFacts = r.totalExpMonths !== null || r.relevantExpMonths !== null || r.noticePeriodDays !== null || r.currentInhand !== null || r.expectedInhand !== null;

    const onCardClick = onFocus
        ? (e: React.MouseEvent<HTMLElement>) => {
            if ((e.target as HTMLElement).closest('a, button, input, select, textarea, label, [role="listbox"]')) return;
            if (window.getSelection()?.toString()) return;
            onFocus(r);
        }
        : undefined;

    return (
        <article
            aria-current={focused ? 'true' : undefined}
            onClick={onCardClick}
            className={`recruitment-rise rounded-[18px] bg-surface px-4 py-4 shadow-[var(--w-shadow)] transition-[box-shadow,transform] duration-[360ms] ease-[var(--w-ease-patient)] motion-reduce:transition-none sm:px-5 ${FOCUS_IN} ${onFocus ? 'cursor-pointer hover:-translate-y-0.5 hover:shadow-[var(--w-shadow-hover)]' : 'hover:shadow-[var(--w-shadow-hover)]'} ${focused ? 'shadow-[0_0_0_2px_var(--primary),0_10px_28px_-8px_rgba(8,127,156,.25)] hover:shadow-[0_0_0_2px_var(--primary),0_10px_28px_-8px_rgba(8,127,156,.25)]' : ''}`}
        >
            <div className="flex items-start gap-x-3">
                <input
                    type="checkbox"
                    checked={checked}
                    onChange={e => onCheck(r, e.target.checked)}
                    aria-label={`Select ${r.fullName}`}
                    className="mt-[15px] h-4 w-4 shrink-0 cursor-pointer rounded accent-primary"
                />
                <span className="hidden sm:inline-flex"><RoundAvatar name={r.fullName} size="lg" /></span>

                <div className="flex min-w-0 flex-1 flex-col gap-y-2.5">
                    {/* Who, the status, the tags, the role line; the match ring on the right when AI has ranked */}
                    <div className="flex items-start gap-x-4">
                        <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                                <h3 className="min-w-0 font-display text-base font-bold leading-snug text-text-primary">
                                    <button type="button" onClick={() => (onFocus ? onFocus(r) : onOpen(r))} className="max-w-full break-words rounded-sm text-left underline-offset-[3px] transition-colors hover:text-primary-dark hover:underline dark:hover:text-primary" title={onFocus ? 'Show in the quick view' : 'Open the full profile'}>
                                        {r.fullName}
                                    </button>
                                </h3>
                                <span className={`inline-flex ${STATUS_PILL}`}>
                                    <Dropdown variant="pill" value={r.status} options={STATUS_OPTIONS} onChange={s => onStatus(r, s)} label={`Status of ${r.fullName}`} />
                                </span>
                                {statusBusy && <Spinner className="h-3.5 w-3.5 text-text-tertiary" />}
                                {r.hasResume === true && <Pill tone="green" icon={FileText}>Resume</Pill>}
                                {r.hasResume === false && <Pill tone="amber">No resume</Pill>}
                                <OriginTag record={r} />
                                {r.blacklisted && <BlacklistedTag entry={r.blacklist} />}
                                {blankFields.length > 0 && <Pill tone="amber">Missing {blankFields.join(', ')}</Pill>}
                            </div>
                            {(where || r.location) && (
                                <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-text-secondary">
                                    {where && <span className="truncate" title={where}>{where}</span>}
                                    {r.location && <span className="inline-flex items-center gap-x-1 whitespace-nowrap"><MapPin className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden />{r.location}</span>}
                                </p>
                            )}
                        </div>
                        {ranked && <MatchRing percent={result.matchPercent as number} caption={`rank ${result.rank}`} />}
                    </div>

                    {/* The facts on one wrapping row */}
                    {hasFacts && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                            {r.totalExpMonths !== null && <Fact icon={Briefcase} label="Total experience">{formatMonths(r.totalExpMonths)}{r.inferred?.includes('totalExpMonths') && <WorkedOut />}</Fact>}
                            {r.relevantExpMonths !== null && <Fact icon={Briefcase} label="Relevant experience">{formatMonths(r.relevantExpMonths)} <span className="font-normal text-text-secondary">relevant</span></Fact>}
                            {r.noticePeriodDays !== null && <Fact icon={Clock} label="Notice period">{formatNotice(r.noticePeriodDays)}</Fact>}
                            {(r.currentInhand !== null || r.expectedInhand !== null) && (
                                <Fact icon={BadgeIndianRupee} label={r.currentInhand !== null && r.expectedInhand !== null ? 'In-hand per month, current to expected' : r.expectedInhand !== null ? 'Expected in-hand per month' : 'In-hand per month'}>
                                    {r.currentInhand !== null && formatInr(r.currentInhand)}
                                    {r.currentInhand !== null && r.expectedInhand !== null && <span className="px-1 font-normal text-text-tertiary" aria-label="to">→</span>}
                                    {r.expectedInhand !== null && formatInr(r.expectedInhand)}
                                    <span className="ml-1 font-normal text-text-secondary">/ mo</span>
                                </Fact>
                            )}
                        </div>
                    )}

                    {/* Education and the position sourced for, a grey label each */}
                    {(education || r.role) && (
                        <div className="flex flex-col gap-y-0.5 text-sm">
                            {education && <p className="flex min-w-0 items-baseline gap-x-1.5"><span className="shrink-0 text-xs text-text-tertiary">Education</span><span className="truncate text-text-primary" title={education}>{education}</span></p>}
                            {r.role && <p className="flex min-w-0 items-baseline gap-x-1.5"><span className="shrink-0 text-xs text-text-tertiary">Sourced for</span><span className="truncate font-medium text-primary-dark dark:text-primary-light" title={r.role}>{r.role}</span></p>}
                        </div>
                    )}

                    {/* Skills and where the keywords matched */}
                    {(skills.length > 0 || hits.length > 0) && (
                        <ul aria-label="Skills and keyword matches" className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
                            {hits.map(hit => (
                                <li key={`hit-${hit.text}`} className={CHIP_HIT} title={`${hit.text}: found ${hit.where === 'both' ? 'on the record and in the resume' : hit.where === 'resume' ? 'in the resume' : 'on the record'}`}>
                                    <Check className="h-3 w-3 shrink-0" strokeWidth={3} aria-hidden />
                                    {hit.text}<span className="font-medium opacity-70"> · {hit.where === 'both' ? 'record + resume' : hit.where}</span>
                                </li>
                            ))}
                            {skills.slice(0, CARD_SKILLS).map(skill => <li key={skill} className={CHIP}>{skill}</li>)}
                            {skills.length > CARD_SKILLS && <li className="px-1 text-xs font-medium text-text-secondary">+{skills.length - CARD_SKILLS} more</li>}
                        </ul>
                    )}

                    {/* The remark (or AI's sentence), and the resume line around the keywords, one line each */}
                    {note && (
                        <p className={`flex items-start gap-x-2 rounded-xl px-3 py-2 text-[13px] ${ranked ? 'bg-accent-light/60 text-text-primary dark:bg-accent/10' : 'text-text-secondary'}`} title={note}>
                            {ranked && <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-dark dark:text-accent" aria-hidden />}
                            <span className="min-w-0 truncate">{ranked && <span className="font-semibold">Why it fits: </span>}{note}</span>
                        </p>
                    )}
                    {(r.resumeSnippet || resumeSummary) && (
                        <p className={`${MARK_TINT} truncate rounded-xl bg-surface-elevated px-3 py-2 text-[13px] text-text-primary`} title={r.resumeSnippet ? r.resumeSnippet.map(p => p.text).join('') : resumeSummary ?? undefined}>
                            <span className="mr-1.5 text-xs font-semibold text-text-secondary">From the resume</span>
                            {r.resumeSnippet ? <Marked parts={r.resumeSnippet} /> : resumeSummary}
                        </p>
                    )}

                    <p className="text-xs text-text-tertiary">Last changed by {r.updatedByName??'System'} · {new Date(r.updatedAt).toLocaleString('en-IN')} · Last contacted: {r.lastContactedAt ? new Date(r.lastContactedAt).toLocaleDateString('en-IN') : 'Never'}{r.incomplete ? ' · Incomplete profile' : ''}</p>
                    {/* Contact and the card's actions, under a hairline */}
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border-subtle pt-3">
                        {r.phone && (
                            <span className="inline-flex items-center gap-x-1">
                                <Phone className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden />
                                <a href={telHref(r.phone)} aria-label={`Call ${r.fullName} on ${r.phone}`} className="inline-flex items-center rounded-sm text-[13px] tabular-nums text-text-primary underline-offset-2 hover:text-primary-dark hover:underline dark:hover:text-primary-light">{r.phone}</a>
                                <CopyButton value={r.phone} label="phone number" />
                            </span>
                        )}
                        {r.email && (
                            <span className="inline-flex min-w-0 max-w-full items-center gap-x-1 sm:max-w-[280px]">
                                <Mail className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden />
                                <a href={`mailto:${r.email}`} aria-label={`Email ${r.fullName} at ${r.email}`} className="inline-flex min-w-0 items-center rounded-sm text-[13px] text-text-primary underline-offset-2 hover:text-primary-dark hover:underline dark:hover:text-primary-light"><span className="truncate">{r.email}</span></a>
                                <CopyButton value={r.email} label="email" />
                            </span>
                        )}
                        <span className="ml-auto inline-flex items-center gap-x-2">
                            {hasDetails && !onFocus && (
                                <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-controls={detailsId} className={`${BTN_GHOST} h-8`}>
                                    {open ? 'Hide details' : 'Why this match'}
                                    <ChevronDown className={`h-4 w-4 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden />
                                </button>
                            )}
                            <button type="button" onClick={() => onOpen(r)} aria-label={`Open the full profile of ${r.fullName}`} className={BTN_SMALL} title="Open the full profile with the resume"><PanelRightOpen className="h-4 w-4" aria-hidden />Open</button>
                        </span>
                    </div>

                    <AnimatePresence initial={false}>
                        {open && hasDetails && !onFocus && (
                            <motion.div
                                id={detailsId}
                                initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.36, ease: EASE_PATIENT }}
                                className="overflow-hidden"
                            >
                                <div className="pt-1"><MatchDetails result={result} /></div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </div>
        </article>
    );
}
