'use client';

import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown, CircleHelp, FileSpreadsheet, FileText, Mail, MapPin, MessageCircle, PanelRightOpen, Phone, Sparkles, UserPlus } from 'lucide-react';
import { NO_QUALIFICATION } from '@/backend/lib/candidates/filters';
import { originLabel, recordOrigin, type CandidateRecord, type RecordStatus, type SearchResult } from '@/backend/lib/candidates/types';
import { telHref, whatsappHref } from './export-csv';
import { formatInr, formatMonths, formatNotice } from './format';
import { BlacklistedTag } from './Remarks';
import { CopyButton, Dropdown, EASE_PATIENT, initials, Marked, NUM_SM, Spinner, STATUS_OPTIONS, Tag } from './ui';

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

/*
 * Ranked against a JD (owner 2026-12-17): the card keeps a small overview and shows the AI's read in one line plus a
 * box per JD requirement; the quick view (and the card's own "Why this match" on a narrow screen) has the breakdown.
 */
type Fit = NonNullable<SearchResult['fit']>;
type Met = Fit['checks'][number]['met'];
const MET_ORDER: Record<Met, number> = { yes: 0, partly: 1, no: 2 };

/** Strong / Good / Weak from the match percent, with its text colour (teal, blue, amber; no traffic-light green). */
export function matchBand(percent: number): { label: string; tone: string } {
    if (percent >= 85) return { label: 'Strong match', tone: 'text-primary-dark dark:text-primary-light' };
    if (percent >= 65) return { label: 'Good match', tone: 'text-blue-700 dark:text-blue-300' };
    return { label: 'Weak match', tone: 'text-amber-700 dark:text-amber-300' };
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** "7 of 8 met, 1 partly". */
export function metCount(fit: Fit): string {
    const yes = fit.checks.filter(c => c.met === 'yes').length;
    const partly = fit.checks.filter(c => c.met === 'partly').length;
    return `${yes} of ${fit.checks.length} met${partly ? `, ${partly} partly` : ''}`;
}

/** The one thing to check first: a must-have not shown, else one only partly shown. */
function firstGap(fit: Fit): { label: string; title: string } | null {
    const order = [...fit.checks].sort((a, b) => Number(b.must) - Number(a.must) || MET_ORDER[b.met] - MET_ORDER[a.met]);
    const gap = order.find(c => c.met !== 'yes');
    if (!gap) return null;
    return { label: `${gap.met === 'no' ? 'Not shown' : 'Partly'}: ${lowerFirst(gap.text)}`, title: `${gap.must ? 'Must-have' : 'Preferred'} · ${gap.text}: ${gap.met === 'no' ? 'not shown in the resume' : 'only partly shown'}` };
}

/** Inside the JD's range or not, for the colour of the relevant years. */
function inRange(fit: Fit): boolean | null {
    if (fit.relevantYears === null || (fit.minYears === null && fit.maxYears === null)) return null;
    return (fit.minYears === null || fit.relevantYears >= fit.minYears) && (fit.maxYears === null || fit.relevantYears <= fit.maxYears);
}

function rangeText(fit: Fit): string {
    if (fit.minYears !== null && fit.maxYears !== null) return `${fit.minYears}–${fit.maxYears}`;
    if (fit.minYears !== null) return `${fit.minYears}+`;
    if (fit.maxYears !== null) return `up to ${fit.maxYears}`;
    return '';
}

const BOX: Record<Met, string> = {
    yes: 'bg-primary',
    partly: 'bg-amber-400 dark:bg-amber-300',
    no: 'border-2 border-rose-300 bg-surface dark:border-rose-400/60',
};

/** A small box per JD requirement: filled when the resume shows it, amber when partly, outlined when not. */
export function RequirementBoxes({ fit }: { fit: Fit }) {
    return (
        <span className="inline-flex items-center gap-x-2" title="JD requirements checked against the resume">
            <span className="whitespace-nowrap text-xs font-semibold tabular-nums text-text-primary">{metCount(fit)}</span>
            <span className="flex w-[88px] gap-x-0.5" role="img" aria-label={`JD requirements: ${metCount(fit)}`}>
                {fit.checks.map(c => <span key={c.id} title={`${c.text}: ${c.met === 'yes' ? 'shown' : c.met === 'partly' ? 'partly shown' : 'not shown'}`} className={`h-2.5 min-w-0 flex-1 rounded-[3px] ${BOX[c.met]}`} />)}
            </span>
        </span>
    );
}

const MARK: Record<Met, { sign: string; cls: string; sr: string }> = {
    yes: { sign: '✓', cls: 'bg-primary text-white', sr: 'Shown' },
    partly: { sign: '–', cls: 'bg-amber-500 text-white dark:bg-amber-400 dark:text-amber-950', sr: 'Partly shown' },
    no: { sign: '×', cls: 'border-2 border-rose-300 bg-surface text-rose-700 dark:border-rose-400/60 dark:text-rose-300', sr: 'Not shown' },
};

/**
 * Why a JD ranking placed the candidate there (owner 2026-12-17): how the score adds up, each requirement with its
 * resume quote (shown first), the relevant years against the JD's range, and what to ask on the call.
 */
export function FitDetails({ result, fit }: { result: SearchResult; fit: Fit }) {
    const total = Math.round(result.matchPercent ?? 0);
    // Points per criterion, the last one taking the rounding so the rows add up to the score shown.
    const points = result.criteria.map(c => Math.round((c.score * c.weight) / 100));
    if (points.length) points[points.length - 1] += total - points.reduce((a, b) => a + b, 0);
    const checks = [...fit.checks].sort((a, b) => MET_ORDER[a.met] - MET_ORDER[b.met] || Number(b.must) - Number(a.must));
    const asks = [...fit.checks].filter(c => c.met !== 'yes').sort((a, b) => Number(b.must) - Number(a.must) || MET_ORDER[b.met] - MET_ORDER[a.met]).slice(0, 2);
    const range = rangeText(fit);
    const fits = inRange(fit);
    return (
        <div className="flex flex-col gap-y-4">
            {fit.verdict && <p className="rounded-xl bg-accent-light/60 px-3 py-2 text-[13px] leading-relaxed text-text-primary dark:bg-accent/10">{fit.verdict}</p>}
            {result.criteria.length > 0 && (
                <div className="rounded-xl bg-surface-elevated px-4 py-3">
                    <p className={`${SECTION_TITLE} mb-2`}>How the {total} adds up</p>
                    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 text-[13px]">
                        {result.criteria.map((c, i) => (
                            <React.Fragment key={c.key}>
                                <dt className="min-w-0 truncate text-text-primary">{c.label} <span className="tabular-nums text-text-secondary">{Math.round(c.score)} × {Math.round(c.weight)}%</span></dt>
                                <dd className={`${NUM_SM} text-right text-text-primary`}>{points[i]}</dd>
                            </React.Fragment>
                        ))}
                    </dl>
                </div>
            )}
            <div>
                <p className={`${SECTION_TITLE} mb-1`}>JD requirements in the resume <span className="font-normal text-text-secondary">· {metCount(fit)}</span></p>
                <ul>
                    {checks.map(c => (
                        <li key={c.id} className="flex gap-x-2.5 border-t border-border-subtle py-2 first:border-t-0">
                            <span aria-hidden className={`mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${MARK[c.met].cls}`}>{MARK[c.met].sign}</span>
                            <span className="min-w-0">
                                <span className="block text-[13px] leading-snug text-text-primary"><span className="sr-only">{MARK[c.met].sr}: </span>{c.text}{!c.must && <span className="ml-1.5 text-[11px] font-medium text-text-secondary">preferred</span>}</span>
                                <span className="block break-words text-xs italic leading-snug text-text-secondary">{c.met === 'no' ? 'Not in the resume' : c.evidence ? `“${c.evidence}”` : 'Shown in the resume'}</span>
                            </span>
                        </li>
                    ))}
                </ul>
            </div>
            {(fit.relevantYears !== null || range) && (
                <p className="text-[13px] text-text-primary">
                    <span className="font-semibold">Experience</span>{' '}
                    <span className={fits === false ? 'font-semibold text-amber-700 dark:text-amber-300' : fits ? 'font-semibold text-primary-dark dark:text-primary-light' : ''}>
                        {fit.relevantYears === null ? 'relevant years not clear from the resume' : `about ${fit.relevantYears} yrs of ${fit.experienceIn}`}
                    </span>
                    {range && <span className="text-text-secondary"> · JD asks {range}</span>}
                </p>
            )}
            {asks.length > 0 && (
                <div className="rounded-xl bg-amber-50 px-4 py-3 dark:bg-amber-400/10">
                    <p className={`${SECTION_TITLE} mb-1.5`}>Ask on the call</p>
                    <ul className="space-y-1 text-[13px] text-text-primary">
                        {asks.map(c => <li key={c.id}>{c.met === 'no' ? `Any experience with ${lowerFirst(c.text)}?` : `How much hands-on ${lowerFirst(c.text)}?`}</li>)}
                    </ul>
                </div>
            )}
        </div>
    );
}

/** The match breakdown: the JD checks when ranked against a JD, else the criteria with reasons and what to check. */
export function WhyThisMatch({ result, stacked = false }: { result: SearchResult; stacked?: boolean }) {
    return result.fit ? <FitDetails result={result} fit={result.fit} /> : <MatchDetails result={result} stacked={stacked} />;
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

/** Skills shown on a card before "+N more" (before an AI ranking; a ranked card shows the keyword hits only). */
const CARD_SKILLS = 4;
/** Keyword hits shown on a ranked card before "+N more". */
const CARD_HITS = 4;

/** A small square icon link on the card (call, WhatsApp, email, open). */
const ICON_BTN = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-border-subtle bg-surface text-text-secondary transition-[background-color,color,transform] duration-200 hover:-translate-y-px hover:bg-surface-elevated hover:text-text-primary';
const ICON_OFF = 'inline-flex h-8 w-8 shrink-0 cursor-not-allowed items-center justify-center rounded-[9px] border border-border-subtle bg-surface-elevated text-text-tertiary';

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
    const hasDetails = result.criteria.length > 0 || result.reasons.length > 0 || result.missing.length > 0 || !!result.fit;
    const ranked = result.matchPercent !== null;
    const fit = ranked ? result.fit ?? null : null;
    const band = ranked ? matchBand(result.matchPercent as number) : null;
    const resumeSummary = x?.resumeSummary ?? null;
    // The one line under the facts (owner 2026-12-17): the AI's own sentence against a JD, else the line the ranking
    // wrote, else the remark HR wrote. Clamped to one line; the full text is in the tooltip and the quick view.
    const note = (fit?.verdict || result.summary)?.trim() || null;
    const education = highestQualification(x);
    const skills = x?.skills ?? [];
    const hits = r.keywordHits ?? [];
    const gap = fit ? firstGap(fit) : null;
    const fitsRange = fit ? inRange(fit) : null;
    // Ranked: the first few keyword hits only (the quick view has them all). Not ranked: the hits, then a few skills.
    const shownHits = ranked ? hits.slice(0, CARD_HITS) : hits;
    const shownSkills = ranked ? [] : skills.slice(0, CARD_SKILLS);
    const hiddenChips = hits.length - shownHits.length + skills.length - shownSkills.length;
    const whatsapp = r.phone ? whatsappHref(r.phone) : null;
    const contacted = r.lastContactedAt ? new Date(r.lastContactedAt).toLocaleDateString('en-IN') : 'never';
    const changed = `Last changed by ${r.updatedByName ?? 'System'} · ${new Date(r.updatedAt).toLocaleString('en-IN')}`;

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
                    className="mt-3 h-4 w-4 shrink-0 cursor-pointer rounded accent-primary"
                />
                <span className="hidden sm:inline-flex"><RoundAvatar name={r.fullName} /></span>

                <div className="flex min-w-0 flex-1 flex-col gap-y-2">
                    {/* Who: the name, the status and the tags, then the role and place on one line */}
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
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
                            <p className="mt-0.5 flex min-w-0 items-center gap-x-1.5 text-[13px] text-text-secondary">
                                {where && <span className="truncate" title={where}>{where}</span>}
                                {where && r.location && <span aria-hidden className="text-text-tertiary">·</span>}
                                {r.location && <span className="inline-flex shrink-0 items-center gap-x-1 whitespace-nowrap"><MapPin className="h-3 w-3 text-text-tertiary" aria-hidden />{r.location}</span>}
                            </p>
                        )}
                    </div>

                    {/* The overview on one wrapping line, dots between (owner 2026-12-17) */}
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-text-secondary [&>span+span]:before:mr-2 [&>span+span]:before:text-text-tertiary [&>span+span]:before:content-['·']">
                        {r.totalExpMonths !== null && <span><b className="font-semibold tabular-nums text-text-primary">{formatMonths(r.totalExpMonths)}</b> total{r.inferred?.includes('totalExpMonths') && <WorkedOut />}</span>}
                        {fit && fit.relevantYears !== null
                            ? <span title={rangeText(fit) ? `${fit.experienceIn}, the JD asks ${rangeText(fit)} yrs` : fit.experienceIn} className={fitsRange === false ? 'font-semibold text-amber-700 dark:text-amber-300' : fitsRange ? 'font-semibold text-primary-dark dark:text-primary-light' : ''}>{fit.relevantYears} yrs relevant</span>
                            : r.relevantExpMonths !== null && <span><b className="font-semibold tabular-nums text-text-primary">{formatMonths(r.relevantExpMonths)}</b> relevant</span>}
                        <span>{r.noticePeriodDays === null ? 'Notice unknown' : `${formatNotice(r.noticePeriodDays)} notice`}</span>
                        {(r.currentInhand !== null || r.expectedInhand !== null) && (
                            <span title={r.currentInhand !== null && r.expectedInhand !== null ? 'In-hand per month, current to expected' : r.expectedInhand !== null ? 'Expected in-hand per month' : 'In-hand per month'} className="tabular-nums">
                                {r.currentInhand !== null && formatInr(r.currentInhand)}{r.currentInhand !== null && r.expectedInhand !== null && ' → '}{r.expectedInhand !== null && formatInr(r.expectedInhand)} / mo
                            </span>
                        )}
                        {education && <span className="max-w-[260px] truncate" title={education}>{education}</span>}
                        {r.role && <span className="max-w-[200px] truncate" title={`Sourced for ${r.role}`}>For <span className="font-medium text-primary-dark dark:text-primary-light">{r.role}</span></span>}
                        <span title={changed}>Contacted: {contacted}{r.incomplete ? ' · Incomplete profile' : ''}</span>
                    </p>

                    {/* The AI's one line when ranked (else the remark), cut to one line; the full text is in the tooltip */}
                    {note && (
                        <p className={`flex min-w-0 items-center gap-x-2 rounded-[10px] px-2.5 py-1.5 text-[13px] ${ranked ? 'bg-accent-light/60 text-text-primary dark:bg-accent/10' : 'bg-surface-elevated text-text-secondary'}`} title={note}>
                            {ranked && <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent-dark dark:text-accent" aria-hidden />}
                            <span className="min-w-0 truncate">{note}</span>
                        </p>
                    )}
                    {/* Not ranked: the resume line around the keywords (a ranked card has the evidence in the quick view) */}
                    {!ranked && (r.resumeSnippet || resumeSummary) && (
                        <p className={`${MARK_TINT} truncate rounded-[10px] bg-surface-elevated px-2.5 py-1.5 text-[13px] text-text-primary`} title={r.resumeSnippet ? r.resumeSnippet.map(p => p.text).join('') : resumeSummary ?? undefined}>
                            <span className="mr-1.5 text-xs font-semibold text-text-secondary">From the resume</span>
                            {r.resumeSnippet ? <Marked parts={r.resumeSnippet} /> : resumeSummary}
                        </p>
                    )}

                    {/* The evidence row: the JD boxes and the first gap when ranked against a JD, then the keyword hits */}
                    {(fit || shownHits.length > 0 || shownSkills.length > 0) && (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                            {fit && <RequirementBoxes fit={fit} />}
                            {gap && <span title={gap.title} className="inline-flex h-[22px] max-w-[240px] items-center rounded-full bg-amber-50 px-2 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-200 dark:bg-amber-400/15 dark:text-amber-200 dark:ring-amber-400/25"><span className="truncate">{gap.label}</span></span>}
                            {fit && (shownHits.length > 0 || shownSkills.length > 0) && <span aria-hidden className="h-4 w-px bg-border" />}
                            {(shownHits.length > 0 || shownSkills.length > 0) && (
                                <ul aria-label="Keyword matches and skills" className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                                    {shownHits.map(hit => (
                                        <li key={`hit-${hit.text}`} className={CHIP_HIT} title={`${hit.text}: found ${hit.where === 'both' ? 'on the record and in the resume' : hit.where === 'resume' ? 'in the resume' : 'on the record'}`}>
                                            <Check className="h-3 w-3 shrink-0" strokeWidth={3} aria-hidden />{hit.text}
                                        </li>
                                    ))}
                                    {shownSkills.map(skill => <li key={skill} className={CHIP}>{skill}</li>)}
                                    {hiddenChips > 0 && <li className="px-1 text-xs font-medium text-text-secondary">+{hiddenChips}</li>}
                                </ul>
                            )}
                        </div>
                    )}

                    <AnimatePresence initial={false}>
                        {open && hasDetails && !onFocus && (
                            <motion.div
                                id={detailsId}
                                initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                                transition={{ duration: 0.36, ease: EASE_PATIENT }}
                                className="overflow-hidden"
                            >
                                <div className="flex flex-col gap-y-3 pt-1">
                                    <WhyThisMatch result={result} />
                                    {(r.phone || r.email) && (
                                        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-text-primary">
                                            {r.phone && <span className="inline-flex items-center gap-x-1 tabular-nums">{r.phone}<CopyButton value={r.phone} label="phone number" /></span>}
                                            {r.email && <span className="inline-flex min-w-0 items-center gap-x-1"><span className="truncate">{r.email}</span><CopyButton value={r.email} label="email" /></span>}
                                        </p>
                                    )}
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>

                {/* Right: the match (ring, band, rank) when ranked, then the quick ways to reach the person and open them */}
                <div className="flex shrink-0 flex-col items-end gap-y-2">
                    {ranked && band && (
                        <div className="flex flex-col items-center gap-y-0.5">
                            <MatchRing percent={result.matchPercent as number} size={48} />
                            <span className={`whitespace-nowrap text-[11px] font-semibold ${band.tone}`}>{band.label} · #{result.rank}</span>
                        </div>
                    )}
                    <div className="flex items-center gap-x-1">
                        {r.phone
                            ? <a href={telHref(r.phone)} className={ICON_BTN} aria-label={`Call ${r.fullName} on ${r.phone}`} title={`Call ${r.phone}`}><Phone className="h-3.5 w-3.5" aria-hidden /></a>
                            : <span className={ICON_OFF} title="No phone number on record" aria-disabled="true"><Phone className="h-3.5 w-3.5" aria-hidden /></span>}
                        {whatsapp
                            ? <a href={whatsapp} target="_blank" rel="noopener noreferrer" className={ICON_BTN} aria-label={`WhatsApp ${r.fullName} (opens in a new tab)`} title="WhatsApp"><MessageCircle className="h-3.5 w-3.5" aria-hidden /></a>
                            : <span className={ICON_OFF} title="No mobile number on record" aria-disabled="true"><MessageCircle className="h-3.5 w-3.5" aria-hidden /></span>}
                        {r.email
                            ? <a href={`mailto:${r.email}`} className={ICON_BTN} aria-label={`Email ${r.fullName} at ${r.email}`} title={`Email ${r.email}`}><Mail className="h-3.5 w-3.5" aria-hidden /></a>
                            : <span className={ICON_OFF} title="No email on record" aria-disabled="true"><Mail className="h-3.5 w-3.5" aria-hidden /></span>}
                        <button type="button" onClick={() => onOpen(r)} className={ICON_BTN} aria-label={`Open the full profile of ${r.fullName}`} title="Open the full profile with the resume"><PanelRightOpen className="h-3.5 w-3.5" aria-hidden /></button>
                    </div>
                    {hasDetails && !onFocus && (
                        <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-controls={detailsId} className="inline-flex items-center gap-x-1 rounded-sm text-xs font-semibold text-primary-dark hover:underline dark:text-primary-light">
                            {open ? 'Hide details' : 'Why this match'}
                            <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden />
                        </button>
                    )}
                </div>
            </div>
        </article>
    );
}
