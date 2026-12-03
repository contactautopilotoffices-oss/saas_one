'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { BadgeIndianRupee, Briefcase, CalendarDays, ChevronLeft, ChevronRight, Code2, GraduationCap, MapPin, Star, TrendingUp, UserRound, Wallet } from 'lucide-react';
import type { ApplicationEntry } from '@/backend/lib/candidates/applications';
import { DEFENCE_OPTIONS, EDUCATION_TYPES, NO_QUALIFICATION } from '@/backend/lib/candidates/filters';
import { RECOMMENDATION_LABELS, SCORECARD_SKILLS, type CandidateRecord, type Position, type Scorecard, type ScorecardInterview } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { formatDateTime, formatInr, formatMonths, formatNotice } from './format';
import { RoundAvatar } from './ResultCard';
import { BTN_GHOST, BTN_SECONDARY, CARD, INPUT, Tag } from './ui';

export function ReadMore({ text, label }: { text: string; label: string }) {
    const id = useId();
    const content = useRef<HTMLDivElement>(null);
    const [expanded, setExpanded] = useState(false);
    const [overflow, setOverflow] = useState(false);
    useEffect(() => {
        const element = content.current;
        if (!element || expanded) return;
        const measure = () => setOverflow(element.scrollHeight > element.clientHeight + 1);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [text, expanded]);

    return (
        <>
            <div ref={content} id={id} className={`whitespace-pre-wrap [overflow-wrap:anywhere] ${expanded ? '' : 'line-clamp-3'}`}>{text}</div>
            {(overflow || expanded) && (
                <button type="button" aria-controls={id} aria-expanded={expanded} aria-label={`${expanded ? 'Read less' : 'Read more'} about ${label}`}
                    onClick={() => setExpanded(!expanded)} className="mt-1 block rounded text-xs font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary">
                    {expanded ? 'Read less' : 'Read more'}
                </button>
            )}
        </>
    );
}

function DetailValue({ label, value }: { label: string; value: string | null | undefined }) {
    if (!value?.trim()) return null;
    return (
        <div className="min-w-0">
            <dt className="text-xs text-text-secondary">{label}</dt>
            <dd className="mt-0.5 text-sm font-medium text-text-primary"><ReadMore label={label} text={value} /></dd>
        </div>
    );
}

export function CandidateOverviewDetails({ record, onViewPositions }: { record: CandidateRecord; onViewPositions: () => void }) {
    const { extras, customFields } = record;
    const [showSkills, setShowSkills] = useState(false);
    const skillsId = useId();
    const detailsTitleId = useId();
    const skills = extras?.skills ?? [];
    const education = [extras?.ugQualification, extras?.pgQualification, extras?.ppgQualification]
        .filter(value => value && value.toLowerCase() !== NO_QUALIFICATION).join(', ');
    const annual = (amount: number | null | undefined) => amount == null ? null : `₹${(amount / 100_000).toLocaleString('en-IN', { maximumFractionDigits: 2 })} LPA`;
    const monthly = (amount: number | null | undefined) => amount == null ? null : `${formatInr(amount)} / month`;
    const expectedMin = customFields?.expectedInhandMin;
    const expectedMax = customFields?.expectedInhandMax;
    const expected = monthly(record.expectedInhand) ?? (typeof expectedMax === 'number'
        ? typeof expectedMin === 'number' ? `${formatInr(expectedMin)}–${formatInr(expectedMax)} / month` : `Up to ${monthly(expectedMax)}`
        : null);
    const metrics = [
        { label: 'Current annual CTC', value: annual(record.currentAnnualCtc), icon: BadgeIndianRupee, color: 'bg-sky-500/10 text-sky-700 dark:text-sky-300' },
        { label: 'Expected annual CTC', value: annual(record.expectedAnnualCtc), icon: TrendingUp, color: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
        { label: 'Current in-hand', value: monthly(record.currentInhand), icon: Wallet, color: 'bg-violet-500/10 text-violet-700 dark:text-violet-300' },
        { label: 'Expected in-hand', value: expected, icon: Wallet, color: 'bg-violet-500/10 text-violet-700 dark:text-violet-300' },
        { label: 'Notice period', value: record.noticePeriodDays == null ? null : `${formatNotice(record.noticePeriodDays)}${extras?.servingNotice ? ' · serving' : ''}`, icon: CalendarDays, color: 'bg-orange-500/10 text-orange-700 dark:text-orange-300' },
    ].filter(metric => metric.value != null);
    const primaryFacts = [
        ['Graduation year', extras?.degreeYear?.toString()],
        ['Preferred locations', extras?.preferredLocations?.join(', ')],
        ['Relevant experience', record.relevantExpMonths == null ? null : formatMonths(record.relevantExpMonths)],
    ] as const;
    const secondaryFacts = [
        ['Profile status', record.incomplete ? 'Incomplete · add a phone number or email' : null],
        ['Alternate phone', record.alternatePhone],
        ['State', record.state],
        ['Willing to relocate', record.willingToRelocate == null ? null : record.willingToRelocate ? 'Yes' : 'No'],
        ['Date of birth', record.dateOfBirth],
        ['Last working day', record.lastWorkingDay],
        ['Certifications', record.certifications?.join(', ')],
        ['Career break', extras?.careerBreak == null ? null : extras.careerBreak ? 'Yes' : 'No'],
        ['Defence background', DEFENCE_OPTIONS.find(option => option.id === extras?.defenceBackground)?.label],
        ['Reason for job change', typeof customFields?.jobChangeReason === 'string' ? customFields.jobChangeReason : null],
        ['Work schedule availability', typeof customFields?.workSchedule === 'string' ? customFields.workSchedule : null],
    ] as const;
    const hasEducation = education || extras?.institute || extras?.industry || extras?.educationType;

    return (
        <section className={`${CARD} @container space-y-4 p-4 @lg:p-5`} aria-labelledby={detailsTitleId}>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={detailsTitleId} className="flex items-center gap-2 text-base font-semibold"><UserRound className="h-5 w-5 text-primary" aria-hidden />Candidate details</h3>
                <button type="button" onClick={onViewPositions} className={`${BTN_GHOST} text-primary`}>View positions<ChevronRight className="h-4 w-4" aria-hidden /></button>
            </div>
            <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-primary/10 bg-gradient-to-br from-primary/10 via-sky-500/10 to-indigo-500/10 px-4 py-4 @lg:gap-4">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                    <RoundAvatar name={record.fullName} size="xl" />
                    <div className="min-w-0">
                        <p className="break-words font-display text-lg font-bold text-text-primary @lg:text-xl">{record.fullName}</p>
                        {record.currentDesignation && <div className="text-sm text-text-secondary"><ReadMore label="current designation" text={record.currentDesignation} /></div>}
                        {record.location && <p className="mt-1 flex items-center gap-1 text-xs text-text-secondary"><MapPin className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />{record.location}</p>}
                    </div>
                </div>
                {record.totalExpMonths != null && <div className="flex shrink-0 items-center gap-2 rounded-xl border border-primary/10 bg-surface/60 px-3 py-2">
                    <Briefcase className="h-5 w-5 text-primary" aria-hidden />
                    <div><p className="text-xs text-text-secondary">Overall experience</p><p className="font-semibold">{formatMonths(record.totalExpMonths)}</p></div>
                </div>}
            </div>
            {!!metrics.length && <dl className="grid grid-cols-2 gap-2 @lg:grid-cols-3 @3xl:grid-cols-4">
                {metrics.map(({ label, value, icon: Icon, color }) => <div key={label} className={`flex min-w-0 items-center gap-2 rounded-xl px-3 py-3 ${color}`}>
                    <span className="shrink-0 rounded-full bg-surface/65 p-2" aria-hidden><Icon className="h-4 w-4" /></span>
                    <div className="min-w-0">
                        <dt className="text-xs text-text-secondary">{label}</dt>
                        <dd className="mt-0.5 break-words text-sm font-bold text-text-primary">{value}</dd>
                    </div>
                </div>)}
            </dl>}
            {(hasEducation || skills.length > 0) && <div className={`grid items-start gap-3 ${hasEducation && skills.length > 0 ? '@xl:grid-cols-2' : ''}`}>
                {hasEducation && <section className="min-w-0 rounded-2xl border border-border-subtle bg-surface-elevated/60 p-3" aria-label="Education and industry">
                    <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold"><GraduationCap className="h-4 w-4 text-primary" aria-hidden />Education &amp; industry</h4>
                    <dl className="grid items-start gap-3 @md:grid-cols-2">
                        <DetailValue label="Industry" value={extras?.industry} />
                        <DetailValue label="Education" value={education} />
                        <DetailValue label="Institute" value={extras?.institute} />
                        <DetailValue label="Education type" value={EDUCATION_TYPES.find(option => option.id === extras?.educationType)?.label} />
                    </dl>
                </section>}
                {!!skills.length && <section className="min-w-0 rounded-2xl border border-border-subtle bg-surface-elevated/60 p-3" aria-label="Skills">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <h4 className="flex items-center gap-2 text-sm font-semibold"><Code2 className="h-4 w-4 text-primary" aria-hidden />Skills</h4>
                        {skills.length > 8 && <button type="button" aria-controls={skillsId} aria-expanded={showSkills} onClick={() => setShowSkills(!showSkills)} className={`${BTN_GHOST} text-primary`}>
                            {showSkills ? 'Show fewer' : `View all ${skills.length} skills`}
                        </button>}
                    </div>
                    <ul id={skillsId} className="flex flex-wrap gap-1.5">
                        {(showSkills ? skills : skills.slice(0, 8)).map(skill => <li key={skill} className="max-w-full rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium [overflow-wrap:anywhere]">{skill}</li>)}
                    </ul>
                </section>}
            </div>}
            {[primaryFacts, secondaryFacts].map((facts, group) => facts.some(([, value]) => value?.trim()) && (
                <dl key={group} className="grid items-start gap-3 rounded-2xl border border-border-subtle bg-surface-elevated/60 px-3 py-3 @lg:grid-cols-2 @xl:grid-cols-3">
                    {facts.map(([label, value]) => <DetailValue key={label} label={label} value={value} />)}
                </dl>
            ))}
        </section>
    );
}

export function CandidateApplications({ orgId, candidateId, nonce }: { orgId: string; candidateId: string; nonce: number }) {
    const detailsId = useId();
    const [open, setOpen] = useState(false);
    const [page, setPage] = useState(1);
    const [state, setState] = useState<{ applications: ApplicationEntry[]; total: number; error?: string } | null>(null);
    useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        void api<{ applications: ApplicationEntry[]; total: number }>(`/api/candidates/applications${qs({ orgId, candidateId, page })}`, { signal: controller.signal }).then(result => {
            if (!controller.signal.aborted) setState(result.ok ? result.data : { applications: [], total: 0, error: result.error });
        });
        return () => controller.abort();
    }, [open, orgId, candidateId, page, nonce]);
    const changePage = (next: number) => { setState(null); setPage(next); };

    return (
        <section className={`${CARD} space-y-3 px-4 py-3`} aria-label="Job applications">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Job applications</h3>
                <button type="button" className={BTN_SECONDARY} aria-expanded={open} aria-controls={detailsId}
                    onClick={() => { if (!open) changePage(1); setOpen(!open); }}>{open ? 'Hide application details' : 'View application details'}</button>
            </div>
            <div id={detailsId} hidden={!open}>
                {!state && <p role="status" className="text-sm text-text-secondary">Loading applications…</p>}
                {state?.error && <p role="alert" className="text-sm text-error">{state.error}</p>}
                {state && !state.error && !state.total && <p className="text-sm text-text-secondary">This candidate hasn’t submitted an application yet.</p>}
                {state?.applications.map((application, index) => (
                    <details key={application.id} open={index === 0} className="mb-2 rounded-lg border border-border px-3 py-2">
                        <summary className="cursor-pointer text-sm font-semibold">
                            {application.positionTitle ?? 'Job application'} · {formatDateTime(application.createdAt)}
                        </summary>
                        <dl className="mt-3 space-y-2">
                            {Object.entries(application.answers).filter(([, value]) => value != null && value !== '').map(([id, value]) =>
                                <div key={id}>
                                    <dt className="text-xs text-text-secondary">{application.questionLabels[id] ?? id.replaceAll('_', ' ')}</dt>
                                    <dd className="text-sm"><ReadMore label={application.questionLabels[id] ?? id.replaceAll('_', ' ')} text={Array.isArray(value) ? value.join('\n') : String(value)} /></dd>
                                </div>,
                            )}
                            {application.resumeName && <div><dt className="text-xs text-text-secondary">Attached resume</dt><dd className="break-words text-sm">{application.resumeName}</dd></div>}
                        </dl>
                    </details>
                ))}
                {state && state.total > 30 && <div className="mt-3 flex gap-2">
                    <button type="button" className={BTN_SECONDARY} disabled={page === 1} onClick={() => changePage(page - 1)}>Previous</button>
                    <button type="button" className={BTN_SECONDARY} disabled={page * 30 >= state.total} onClick={() => changePage(page + 1)}>Next</button>
                </div>}
            </div>
        </section>
    );
}

function average(ratings: Array<number | null>) {
    const valid = ratings.filter((rating): rating is number => typeof rating === 'number' && rating >= 1 && rating <= 5);
    return valid.length ? valid.reduce((sum, rating) => sum + rating, 0) / valid.length : null;
}

export function CandidateScorecards({ orgId, candidateId, nonce, position }: {
    orgId: string; candidateId: string; nonce: number; position?: Pick<Position, 'id' | 'title' | 'interviewRounds'>;
}) {
    const [interviews, setInterviews] = useState<ScorecardInterview[] | null>(null);
    const [error, setError] = useState('');
    const [jobChoice, setJobChoice] = useState<string | null>(null);
    const [page, setPage] = useState(0);
    const touch = useRef<{ x: number; y: number } | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        const load = async () => {
            const result = await api<{ interviews: ScorecardInterview[] }>(`/api/candidates/interviews${qs({ orgId, candidateId, view: 'scorecards' })}`, { signal: controller.signal });
            if (controller.signal.aborted) return;
            if (result.ok) setInterviews(result.data.interviews);
            setError(result.ok ? '' : result.error);
        };
        void load();
        window.addEventListener('focus', load);
        return () => { controller.abort(); window.removeEventListener('focus', load); };
    }, [orgId, candidateId, nonce]);

    const byJob = new Map<string, { title: string; interviews: ScorecardInterview[] }>();
    for (const interview of interviews ?? []) {
        if ((interview.status === 'cancelled' || interview.status === 'no_show') && !interview.scorecards?.some(card => card.submittedAt)) continue;
        const jobId = interview.positionId ?? interview.positionTitle ?? '';
        const job = byJob.get(jobId) ?? { title: interview.positionTitle ?? 'Interviews without a position', interviews: [] };
        job.interviews.push(interview);
        byJob.set(jobId, job);
    }
    if (!position && !byJob.size && !error) return null;
    const jobId = position?.id ?? (jobChoice !== null && byJob.has(jobChoice) ? jobChoice : byJob.keys().next().value);
    const job = jobId === undefined ? undefined : byJob.get(jobId);
    const rounds = new Map<string, { label: string; cards: Scorecard[] }>();
    for (const label of position?.interviewRounds ?? []) rounds.set(label.toLowerCase(), { label, cards: [] });
    for (const interview of [...(job?.interviews ?? [])].sort((a, b) => a.at.localeCompare(b.at))) {
        const label = interview.round?.trim() || 'Interview';
        const key = label.toLowerCase();
        const round = rounds.get(key) ?? { label, cards: [] };
        round.cards.push(...(interview.scorecards ?? []).filter(card => card.submittedAt));
        rounds.set(key, round);
    }
    const roundPages = [...rounds.values()];
    const pages = [{ label: 'All rounds', cards: roundPages.flatMap(round => round.cards) }, ...roundPages];
    const index = Math.min(page, pages.length - 1);
    const current = pages[index];
    const step = (offset: number) => setPage(Math.max(0, Math.min(pages.length - 1, index + offset)));
    const score = average(current.cards.map(card => card.overall));
    const categories = new Map<string, number[]>();
    for (const card of current.cards) {
        for (const [skill, rating] of Object.entries(card.ratings ?? {})) {
            const ratings = categories.get(skill) ?? [];
            ratings.push(rating);
            categories.set(skill, ratings);
        }
    }
    const skills = [...new Set<string>([...SCORECARD_SKILLS, ...categories.keys()])];
    const cardRounds = new Map(roundPages.flatMap(round => round.cards.map(card => [card.id, round.label] as const)));

    return (
        <section className={`${CARD} @container touch-pan-y space-y-3 px-4 py-4`} aria-label="Interview feedback"
            onTouchStart={event => { const finger = event.touches[0]; touch.current = event.touches.length === 1 && finger ? { x: finger.clientX, y: finger.clientY } : null; }}
            onTouchCancel={() => { touch.current = null; }}
            onTouchEnd={event => {
                const start = touch.current;
                touch.current = null;
                const finger = event.changedTouches[0];
                if (!start || !finger) return;
                const dx = finger.clientX - start.x;
                if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(finger.clientY - start.y)) step(dx < 0 ? 1 : -1);
            }}>
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <h3 className="text-base font-semibold">Candidate rating</h3>
                    {!position && byJob.size > 1 ? (
                        <select aria-label="Position for candidate rating" value={jobId} onChange={event => { setJobChoice(event.target.value); setPage(0); }} className={`${INPUT} mt-1 max-w-full`}>
                            {[...byJob].map(([id, { title }]) => <option key={id} value={id}>{title}</option>)}
                        </select>
                    ) : (position?.title || job?.title) && <p className="mt-0.5 break-words text-xs text-text-secondary">{position?.title ?? job?.title}</p>}
                </div>
                {pages.length > 1 && <nav className="flex shrink-0 items-center gap-1" aria-label="Scorecard rounds">
                    <button type="button" className={BTN_GHOST} onClick={() => step(-1)} disabled={index === 0} aria-label="Previous scorecard round"><ChevronLeft className="h-4 w-4" aria-hidden /></button>
                    <span className="text-xs tabular-nums text-text-secondary">{index + 1} / {pages.length}</span>
                    <button type="button" className={BTN_GHOST} onClick={() => step(1)} disabled={index === pages.length - 1} aria-label="Next scorecard round"><ChevronRight className="h-4 w-4" aria-hidden /></button>
                </nav>}
            </div>
            {error && <p role="alert" className="text-sm text-error">{error}</p>}
            {!interviews && !error && <p role="status" className="text-sm text-text-secondary">Loading scorecards…</p>}
            {interviews && <div className="rounded-2xl border border-border-subtle bg-surface-elevated/50 p-3 @md:p-4">
                <p aria-live="polite" className="mb-3 text-sm font-semibold">{current.label}</p>
                {score === null ? <p className="text-sm text-text-secondary">Pending feedback</p> : (
                    <div className="grid items-start gap-4 @md:grid-cols-[8rem_minmax(0,1fr)]">
                        <div className="space-y-1 @md:border-r @md:border-border-subtle @md:pr-3">
                            <p className="font-display text-3xl font-bold tabular-nums">{score.toFixed(1)} <span className="text-sm font-medium text-text-secondary">/ 5</span></p>
                            <div className="relative inline-flex text-border" aria-hidden>
                                {[1, 2, 3, 4, 5].map(star => <Star key={star} className="h-4 w-4 shrink-0 fill-current" />)}
                                <div className="absolute inset-y-0 left-0 flex overflow-hidden text-amber-500" style={{ width: `${score * 20}%` }}>
                                    {[1, 2, 3, 4, 5].map(star => <Star key={star} className="h-4 w-4 shrink-0 fill-current" />)}
                                </div>
                            </div>
                            <p className="text-xs text-text-secondary">{current.cards.length} {current.cards.length === 1 ? 'scorecard' : 'scorecards'}</p>
                        </div>
                        <dl className="min-w-0 space-y-2">
                            {skills.map(skill => {
                                const rating = average(categories.get(skill) ?? []);
                                if (rating === null) return null;
                                return <div key={skill} className="grid grid-cols-[minmax(0,1fr)_2.5ch] items-center gap-x-3 gap-y-1 @md:grid-cols-[minmax(0,8rem)_minmax(0,1fr)_2.5ch]">
                                    <dt className="text-sm text-text-secondary">{skill}</dt>
                                    <dd className="contents">
                                        <span aria-hidden className="col-span-2 row-start-2 h-1.5 overflow-hidden rounded-full bg-border-subtle @md:col-span-1 @md:col-start-2 @md:row-start-auto">
                                            <span className="block h-full rounded-full bg-amber-400" style={{ width: `${rating * 20}%` }} />
                                        </span>
                                        <span className="col-start-2 row-start-1 text-right text-xs font-semibold tabular-nums @md:col-start-3 @md:row-start-auto">{rating.toFixed(1)}<span className="sr-only"> out of 5</span></span>
                                    </dd>
                                </div>;
                            })}
                        </dl>
                    </div>
                )}
            </div>}
            {current.cards.map(card => (
                <div key={card.id} className="space-y-2 border-t border-border-subtle pt-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                        <p className="mr-auto font-medium">{[index === 0 ? cardRounds.get(card.id) : null, card.panelName ?? 'Interviewer'].filter(Boolean).join(' · ')}</p>
                        {card.overall != null && <Tag>{card.overall}/5</Tag>}
                        {card.recommendation && <Tag tone={card.recommendation === 'proceed' ? 'success' : card.recommendation === 'hold' ? 'warn' : 'neutral'}>{RECOMMENDATION_LABELS[card.recommendation]}</Tag>}
                    </div>
                    <details>
                        <summary className="w-fit cursor-pointer text-xs font-semibold text-primary">View scorecard</summary>
                        <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                            {Object.entries(card.ratings).map(([skill, rating]) => <div key={skill}><dt className="text-xs text-text-secondary">{skill}</dt><dd>{rating}/5</dd></div>)}
                        </dl>
                        {card.comments && <div className="mt-2"><ReadMore label="scorecard comments" text={card.comments} /></div>}
                    </details>
                </div>
            ))}
        </section>
    );
}
