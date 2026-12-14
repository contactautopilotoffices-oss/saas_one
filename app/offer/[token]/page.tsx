'use client';

import React, { use, useEffect, useState } from 'react';
import type { PublicOffer } from '@/backend/lib/candidates/hiring';
import { JOINER_GENDERS, type JoinerField } from '@/backend/lib/candidates/joiner-details';
import { PublicFormPage } from '@/frontend/components/recruitment/PublicFormPage';

/**
 * A candidate's letter of intent: /offer/<token> (owner 2026-11-24). No sign-in; the link is the key. The letter, the
 * salary breakup, and Accept / Decline (a reason to decline). Listed in proxy.ts as a public route.
 */

const inr = (v: number) => `₹${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const FIELD = 'block w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-[15px] outline-none focus:border-slate-900';

export default function OfferPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = use(params);
    const [page, setPage] = useState<PublicOffer | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [declining, setDeclining] = useState(false);
    const [reason, setReason] = useState('');
    const [agree, setAgree] = useState(false);
    const [joiner, setJoiner] = useState({ dateOfBirth: '', gender: '', phone: '', currentAddress: '', permanentAddress: '', noticePeriodDays: '' });
    // Only the onboarding details Recruitment does not already hold are asked for.
    const needs: JoinerField[] = page?.needs ?? [];
    const asks = (f: JoinerField) => needs.includes(f);
    const detailsGiven = needs.every(f => joiner[f].trim() !== '');
    const setField = (key: keyof typeof joiner) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setJoiner(j => ({ ...j, [key]: e.target.value }));

    useEffect(() => {
        let cancelled = false;
        void fetch(`/api/public/offer/${encodeURIComponent(token)}`, { cache: 'no-store' }).then(async res => {
            const data = await res.json().catch(() => null);
            if (cancelled) return;
            if (!res.ok || !data?.status) { setLoadError(data?.error ?? 'This letter is not open.'); return; }
            setPage(data as PublicOffer);
        }).catch(() => { if (!cancelled) setLoadError('The page could not be opened. Check your connection and try again.'); });
        return () => { cancelled = true; };
    }, [token]);

    const answer = async (response: 'accepted' | 'declined') => {
        if (!page || busy) return;
        if (response === 'declined' && !reason.trim()) { setError('Please tell us why, in a line.'); return; }
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/public/offer/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ response, reason: response === 'declined' ? reason : undefined, joiner: response === 'accepted' && needs.length ? joiner : undefined }) });
            const data = await res.json().catch(() => null);
            if (!res.ok) { setError(data?.error ?? 'Your answer could not be saved. Please try again.'); return; }
            setPage(p => p && { ...p, status: data.status, answeredAt: new Date().toISOString() });
            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch {
            setError('Your answer could not be saved. Check your connection and try again.');
        } finally {
            setBusy(false);
        }
    };

    const group = (title: string, rows: [string, number][], total?: [string, number]) => rows.length ? (
        <tbody>
            <tr><th colSpan={2} className="pt-3 text-left text-sm font-semibold text-slate-900">{title}</th></tr>
            {rows.map(([k, v]) => <tr key={k}><td className="py-1 pr-4 text-slate-600">{k}</td><td className="py-1 text-right tabular-nums">{inr(v)}</td></tr>)}
            {total && <tr className="border-t border-slate-200"><td className="py-1 pr-4 font-semibold">{total[0]}</td><td className="py-1 text-right font-semibold tabular-nums">{inr(total[1])}</td></tr>}
        </tbody>
    ) : null;

    return (
        <PublicFormPage company={page?.companyName} title="Letter of intent">
            <div className="rf-stack">
                {!page && !loadError && <p role="status" className="rf-status">Loading your letter…</p>}
                {loadError && (
                    <div className="rf-status" role="alert">
                        <h1 className="text-lg font-bold">This letter is not open</h1>
                        <p className="mt-1 text-sm text-slate-600">{loadError}</p>
                    </div>
                )}
                {page && (
                    <>
                        {page.status !== 'open' && (
                            <div role="status" className={`rounded-2xl p-5 text-center shadow-sm ${page.status === 'accepted' ? 'bg-emerald-50 text-emerald-900' : 'bg-white'}`}>
                                <h1 className="text-lg font-bold">{page.status === 'accepted' ? 'You accepted the letter of intent' : page.status === 'declined' ? 'You declined the letter of intent' : 'This letter of intent is closed'}</h1>
                                <p className="mt-1 text-sm">{page.status === 'accepted' ? 'HR received your acceptance and will be in touch about the next steps.' : 'Thank you for letting us know.'}</p>
                            </div>
                        )}
                        <article className="rf-column">
                            <header className="rf-card rf-hero">
                                {page.role && <p className="rf-kicker">Letter of intent</p>}
                                <h1>{page.role || 'Letter of intent'}</h1>
                                <dl className="rf-facts">
                                    <div><dt>Cost to company</dt><dd>{page.ctc}</dd></div>
                                    {page.location && <div><dt>Location</dt><dd>{page.location}</dd></div>}
                                    {page.joiningDate && <div><dt>Joining date</dt><dd>{page.joiningDate}</dd></div>}
                                </dl>
                            </header>
                            <section className="rf-card"><h2>Your letter</h2>{page.letterFileName && <a href={`/api/public/offer/${encodeURIComponent(token)}?download=letter`} className="rf-secondary my-3 max-w-full break-all">Download offer letter PDF · {page.letterFileName}</a>}<div className="rf-document">{page.letter.split(/\r?\n\s*\r?\n/).map((p, i) => <p className="whitespace-pre-wrap" key={i}>{p}</p>)}</div></section>
                            {(page.breakup.earnings.length > 0 || page.breakup.deductions.length > 0 || page.breakup.benefits.length > 0 || page.breakup.other.length > 0) && (
                                <section className="rf-card">
                                    <h2 className="text-base font-bold">Salary breakup</h2>
                                    <table aria-label="Salary breakup" className="mt-1 w-full text-sm">
                                        {group('Earnings (per month)', page.breakup.earnings, ['Gross per month', page.breakup.gross])}
                                        {group('Deductions (per month)', page.breakup.deductions, [page.breakup.netLabel, page.breakup.net])}
                                        {group('Benefits (per year)', page.breakup.benefits)}
                                        {group('Annual bonuses', page.breakup.bonuses)}
                                        {group('Other', page.breakup.other)}
                                    </table>
                                </section>
                            )}
                        </article>
                        {page.status === 'open' && (
                            <section className="rf-card space-y-3" aria-label="Your answer">
                                <h2>Your response</h2>
                                {!declining ? (
                                    <>
                                        {needs.length > 0 && (
                                            <fieldset className="space-y-3" disabled={busy}>
                                                <legend className="text-sm font-semibold">Your details for onboarding</legend>
                                                <div className="grid gap-3 sm:grid-cols-2">
                                                    {asks('dateOfBirth') && <label className="grid gap-1 text-sm">Date of birth
                                                        <input type="date" required value={joiner.dateOfBirth} onChange={setField('dateOfBirth')} max={new Date().toISOString().slice(0, 10)} className={FIELD} autoComplete="bday" />
                                                    </label>}
                                                    {asks('gender') && <label className="grid gap-1 text-sm">Gender
                                                        <select required value={joiner.gender} onChange={setField('gender')} className={FIELD}>
                                                            <option value="" disabled>Choose</option>
                                                            {JOINER_GENDERS.map(g => <option key={g} value={g}>{g}</option>)}
                                                        </select>
                                                    </label>}
                                                    {asks('phone') && <label className="grid gap-1 text-sm">Mobile number
                                                        <input type="tel" required value={joiner.phone} onChange={setField('phone')} maxLength={20} className={FIELD} autoComplete="tel" />
                                                    </label>}
                                                    {asks('noticePeriodDays') && <label className="grid gap-1 text-sm">Notice period you are serving (days)
                                                        <input type="number" required min={0} max={365} inputMode="numeric" value={joiner.noticePeriodDays} onChange={setField('noticePeriodDays')} className={FIELD} />
                                                    </label>}
                                                </div>
                                                {asks('currentAddress') && <>
                                                    <label className="grid gap-1 text-sm">Current address
                                                        <textarea required rows={2} value={joiner.currentAddress} onChange={setField('currentAddress')} maxLength={500} className={FIELD} autoComplete="street-address" />
                                                    </label>
                                                    <label className="grid gap-1 text-sm">Permanent address, if different
                                                        <textarea rows={2} value={joiner.permanentAddress} onChange={setField('permanentAddress')} maxLength={500} className={FIELD} />
                                                    </label>
                                                </>}
                                            </fieldset>
                                        )}
                                        <label className="rf-consent flex items-start gap-3 text-sm">
                                            <input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} disabled={busy} className="mt-0.5 h-4 w-4 accent-slate-900" />
                                            <span>I have read the salary breakdown and accept the letter of intent.</span>
                                        </label>
                                        <div className="flex flex-wrap gap-2">
                                            <button type="button" disabled={busy || !agree || !detailsGiven} onClick={() => void answer('accepted')} className="rf-primary">{busy ? 'Saving…' : 'Accept letter of intent'}</button>
                                            <button type="button" disabled={busy} onClick={() => { setDeclining(true); setError(null); }} className="rf-secondary">Decline</button>
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        <label htmlFor="reason" className="text-sm font-semibold">Please tell us why</label>
                                        <textarea id="reason" rows={3} value={reason} onChange={e => setReason(e.target.value)} maxLength={1000} disabled={busy} className="block w-full rounded-xl border border-slate-300 px-3 py-2.5 text-[15px] outline-none focus:border-slate-900" />
                                        <button type="button" disabled={busy} onClick={() => void answer('declined')} className="rf-primary w-full">{busy ? 'Saving…' : 'Decline letter of intent'}</button>
                                        <button type="button" disabled={busy} onClick={() => setDeclining(false)} className="w-full text-sm text-slate-600 underline">Back</button>
                                    </>
                                )}
                                {error && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
                                <p className="text-center text-xs text-slate-400">Questions? Reply to the email this letter came with.</p>
                            </section>
                        )}
                    </>
                )}
            </div>
        </PublicFormPage>
    );
}
