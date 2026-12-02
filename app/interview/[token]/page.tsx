'use client';

import React, { use, useEffect, useRef, useState } from 'react';
import type { PublicInterview } from '@/backend/lib/candidates/interview-page';
import { ArrowUpRight, BookOpen, BriefcaseBusiness, Building2, CalendarCheck, Check, ClipboardList, Clock3, Coins, FileText, Globe2, MapPin, Network, Star, Video, X } from 'lucide-react';
import { FormDocument, PublicFormPage, readFormDocumentFact } from '@/frontend/components/recruitment/PublicFormPage';

/**
 * A candidate's interview page: /interview/<token> (owner 2026-11-24). No sign-in; the link is the key. The role, when,
 * how to join or where to come, HR's guidelines, the job description, the company profile, and "Will you attend?".
 * Listed in proxy.ts as a public route.
 */
export default function InterviewPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = use(params);
    const [page, setPage] = useState<PublicInterview | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [askNo, setAskNo] = useState(false);
    const [note, setNote] = useState('');

    useEffect(() => {
        let cancelled = false;
        void fetch(`/api/public/interview/${encodeURIComponent(token)}`, { cache: 'no-store' }).then(async res => {
            const data = await res.json().catch(() => null);
            if (cancelled) return;
            if (!res.ok || !data?.when) { setLoadError(data?.error ?? 'This interview link is not valid.'); return; }
            setPage(data as PublicInterview);
        }).catch(() => { if (!cancelled) setLoadError('The page could not be opened. Check your connection and try again.'); });
        return () => { cancelled = true; };
    }, [token]);

    const answer = async (value: 'yes' | 'no') => {
        if (!page || busy) return;
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/public/interview/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer: value, note: value === 'no' ? note : undefined }) });
            const data = await res.json().catch(() => null);
            if (!res.ok) { setError(data?.error ?? 'Your answer could not be saved. Please try again.'); return; }
            setPage(p => p && { ...p, rsvp: data.rsvp });
            setAskNo(false);
        } catch {
            setError('Your answer could not be saved. Check your connection and try again.');
        } finally {
            setBusy(false);
        }
    };

    const showGuidelines = page && page.guidelines.length > 0 && page.status === 'scheduled';
    const open = page && page.status === 'scheduled' && !page.past;
    return (
        <PublicFormPage company={page?.companyName} title="Interview invitation" className="rf-invite">
            <div className="rf-column">
                {!page && !loadError && <p className="rf-status" role="status">Loading your invitation…</p>}
                {loadError && <div className="rf-status" role="alert"><h1>Link not valid</h1><p className="rf-sub">{loadError}</p></div>}
                {page && (
                    <>
                        <section className="rf-card rf-invite-hero">
                            <div className="rf-invite-intro">
                                <div>
                                    <p className="rf-kicker">{[page.round ? `${page.round} interview` : 'Interview', page.online ? 'Video call' : 'In person'].join(' · ')}</p>
                                    <h1>{page.role || 'Your interview'}</h1>
                                    {page.firstName && <p className="rf-sub">Hello {page.firstName}.</p>}
                                </div>
                                {page.joinUrl && <div className="rf-invite-join">
                                    <a href={page.joinUrl} className="rf-primary"><Video size={18} aria-hidden />Join the video call</a>
                                    <p>Join a few minutes early. The call is recorded.</p>
                                </div>}
                            </div>
                            {page.status === 'cancelled' && <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">This interview was cancelled. The recruiter will be in touch.</p>}
                            <div className="rf-invite-meta">
                                <span><CalendarCheck size={17} aria-hidden />{page.when}</span>
                                {!page.online && page.venue && <span className="whitespace-pre-wrap"><MapPin size={17} aria-hidden />{page.venue}</span>}
                            </div>
                        </section>

                        <div className={open || showGuidelines ? 'rf-columns' : 'rf-column'}>
                            {(open || showGuidelines) && <div className="rf-column rf-invite-aside">
                                {open && (
                                    <section className="rf-card" aria-labelledby="interview-rsvp-heading">
                                        <h2 id="interview-rsvp-heading" className="rf-invite-heading"><span className="rf-invite-icon"><CalendarCheck size={21} aria-hidden /></span>Will you attend?</h2>
                                        {page.rsvp && <p role="status" className="mt-2 text-sm text-slate-600">{page.rsvp === 'yes' ? 'Attendance confirmed.' : 'The recruiter will be in touch.'} You can change your answer.</p>}
                                        {!askNo ? (
                                            <div className="mt-3 grid grid-cols-2 gap-2">
                                                <button type="button" onClick={() => void answer('yes')} disabled={busy} aria-pressed={page.rsvp === 'yes'} className="rf-primary"><Check size={17} aria-hidden />Yes, I will attend</button>
                                                <button type="button" onClick={() => setAskNo(true)} disabled={busy} aria-pressed={page.rsvp === 'no'} className="rf-secondary">No, I cannot</button>
                                            </div>
                                        ) : (
                                            <div className="mt-3 space-y-2">
                                                <label htmlFor="rsvp-note" className="text-sm font-semibold text-slate-800">Tell us why, or a better time (optional)</label>
                                                <textarea id="rsvp-note" value={note} onChange={e => setNote(e.target.value)} rows={3} maxLength={500} className="block w-full rounded-xl border border-slate-300 px-3 py-2 text-[15px]" />
                                                <div className="flex gap-2">
                                                    <button type="button" onClick={() => setAskNo(false)} className="rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-700 ring-1 ring-slate-300">Back</button>
                                                    <button type="button" onClick={() => void answer('no')} disabled={busy} className="flex-1 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60">{busy ? 'Sending…' : 'Send: I cannot attend'}</button>
                                                </div>
                                            </div>
                                        )}

                                        {error && <p role="alert" className="mt-2 text-sm text-rose-700">{error}</p>}
                                    </section>
                                )}
                                {showGuidelines && (
                                    <section className="rf-card rf-invite-preparation">
                                        <h2 className="rf-invite-heading"><span className="rf-invite-icon"><ClipboardList size={21} aria-hidden /></span>Before the interview</h2>
                                        <ul className="rf-invite-checklist">{page.guidelines.map((g, i) => <li key={i}><Check size={15} aria-hidden />{g}</li>)}</ul>
                                    </section>
                                )}
                            </div>}
                            <InterviewRole page={page} />
                        </div>
                    </>
                )}
            </div>
        </PublicFormPage>
    );
}

const ROLE_FACTS = [
    ['Company', Building2], ['Website', Globe2], ['Job Title', BriefcaseBusiness], ['Location', MapPin],
    ['Reporting To', Network], ['Employment Type', Clock3], ['Experience', Star], ['Industry', Building2], ['Compensation', Coins],
] as const;

function InterviewRole({ page }: { page: PublicInterview }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const facts = new Map<string, string>();
    for (const line of page.jd?.split(/\r?\n/) ?? []) {
        const match = readFormDocumentFact(line);
        if (match && !facts.has(match[1].toLowerCase())) facts.set(match[1].toLowerCase(), match[2]);
    }
    const fallback: Record<string, string | null> = { Company: page.companyName, 'Job Title': page.role, Location: page.location };
    const fullText = [page.summary, page.jd].filter(Boolean).join('\n\n');
    return <section className="rf-card" aria-labelledby="interview-role-heading">
        <h2 id="interview-role-heading" className="rf-invite-heading"><span className="rf-invite-icon"><FileText size={21} aria-hidden /></span>About the role</h2>
        {(page.summary || page.jd) && <div className="rf-invite-preview">
            <button type="button" onClick={() => dialog.current?.showModal()} className="rf-invite-jd" aria-haspopup="dialog"><BookOpen size={19} aria-hidden />Read the job description<ArrowUpRight size={17} aria-hidden /></button>
            {page.summary && <div className="rf-invite-summary"><p>{page.summary}</p></div>}
            <dialog ref={dialog} className="rf-invite-dialog" aria-labelledby="interview-jd-heading">
                <header><h2 id="interview-jd-heading">Job description</h2><button type="button" className="rf-secondary" aria-label="Close job description" onClick={() => dialog.current?.close()}><X size={19} aria-hidden /></button></header>
                <div className="rf-invite-dialog-body"><FormDocument text={fullText} /></div>
            </dialog>
        </div>}
        <dl className="rf-invite-facts">
            {ROLE_FACTS.map(([label, Icon]) => {
                const value = facts.get(label.toLowerCase()) || fallback[label];
                if (!value) return null;
                return <div key={label} className={label === 'Compensation' ? 'rf-wide' : undefined}>
                    <dt><span className="rf-invite-icon"><Icon size={18} aria-hidden /></span>{label}</dt>
                    <dd>{label === 'Website' && /^https?:\/\/[^\s]+$/i.test(value)
                        ? <a href={value} target="_blank" rel="noopener noreferrer" className="rf-link">{value}</a> : value}</dd>
                </div>;
            })}
        </dl>
        {page.companyProfileUrl && <a href={page.companyProfileUrl} target="_blank" rel="noopener noreferrer" className="rf-link rf-invite-company">Our company profile <ArrowUpRight size={16} aria-hidden /></a>}
    </section>;
}
