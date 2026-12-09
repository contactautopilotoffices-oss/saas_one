'use client';

/**
 * Public visitor registration (/visitor/register/<token>). No login.
 * Confirms details, verifies the mobile with a code when the property asks for it,
 * records consent, then shows the pass (or "waiting for your host").
 * Registering does not check the visitor in.
 */
import React, { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { Loader2, CheckCircle2, CalendarClock, Building2, ShieldCheck, Clock } from 'lucide-react';

type Info = {
    state: string; closed: string | null; property_name: string; host_name: string; visitor_name: string; company: string | null;
    purpose: string | null; visit_date: string; expected_arrival_at: string | null; mobile_masked: string; has_email: boolean;
    otp_required: boolean; registered: boolean;
};

async function call(token: string, body?: unknown) {
    const res = await fetch(`/api/visitor/register/${token}`, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
}

export default function RegisterPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = use(params);
    const [info, setInfo] = useState<Info | null>(null);
    const [loadErr, setLoadErr] = useState('');
    const [form, setForm] = useState({ full_name: '', email: '', company: '' });
    const [consent, setConsent] = useState(false);
    const [otp, setOtp] = useState<{ id: string; sentTo: string; testCode?: string } | null>(null);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const [result, setResult] = useState<{ state: string; pass_path?: string | null } | null>(null);

    useEffect(() => {
        call(token).then((d: Info) => {
            setInfo(d);
            setForm({ full_name: d.visitor_name, email: '', company: d.company || '' });
        }).catch(e => setLoadErr(e.message));
    }, [token]);

    const sendCode = async (prefer?: 'email') => {
        setBusy(true); setErr('');
        try {
            const d = await call(token, { action: 'send_otp', prefer, email: form.email || undefined });
            setOtp({ id: d.challenge_id, sentTo: d.sent_to, testCode: d.test_code });
        } catch (e) { setErr(e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(false); }
    };

    const submit = async () => {
        setBusy(true); setErr('');
        try {
            const d = await call(token, { action: 'submit', ...form, consent, challenge_id: otp?.id, code });
            setResult(d);
        } catch (e) { setErr(e instanceof Error ? e.message : 'Something went wrong'); } finally { setBusy(false); }
    };

    const shell = (children: React.ReactNode) => (
        <main className="min-h-screen bg-[#FAFBFC] px-4 py-5 sm:py-10">
            <div className="w-full max-w-md mx-auto space-y-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-7 w-auto" />
                {children}
            </div>
        </main>
    );
    const card = 'rounded-[22px] border border-slate-200 bg-white p-5 space-y-3';
    const input = 'w-full min-h-[48px] px-4 rounded-xl border border-slate-200 bg-white text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary/30';
    const label = 'flex flex-col gap-1.5 text-[13px] font-bold text-slate-600';

    if (loadErr) return shell(<p className={`${card} text-center text-slate-700`}>{loadErr}</p>);
    if (!info) return shell(<div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>);
    if (info.closed && !result) {
        const text: Record<string, string> = {
            expired: 'This invitation has expired. Ask your host to send a new one.',
            cancelled: 'This visit has been cancelled.', rejected: 'This visit was not approved.', arrived: 'You have already checked in for this visit.',
        };
        return shell(<p className={`${card} text-center text-slate-700`}>{text[info.closed] || 'This invitation can no longer be used.'}</p>);
    }

    const when = new Date(`${info.visit_date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const time = info.expected_arrival_at ? new Date(info.expected_arrival_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : null;
    const done = result?.state || (info.registered ? info.state : null);
    const stepsDone = done ? 3 : (info.otp_required ? (code.length === 6 ? 2 : otp ? 1 : 0) : 1) + (form.full_name ? 1 : 0);

    return shell(
        <>
            <div className="rounded-3xl bg-primary-dark p-5 text-white space-y-2.5">
                <p className="text-xs font-bold uppercase tracking-[0.06em] text-white/85">You&apos;re invited</p>
                <h1 className="font-display text-[22px] leading-snug !text-white">{info.host_name} is expecting you</h1>
                <div className="space-y-1 text-sm text-white/90">
                    <p className="flex items-center gap-2"><CalendarClock className="w-4 h-4" /> {when}{time ? ` · ${time}` : ''}</p>
                    <p className="flex items-center gap-2"><Building2 className="w-4 h-4" /> {info.property_name}</p>
                </div>
            </div>

            <ol aria-label="Progress" className="grid grid-cols-3 gap-1.5">
                {[0, 1, 2].map(i => <li key={i} className={`h-[5px] rounded-full ${i < Math.min(3, stepsDone) ? 'bg-primary-dark' : 'bg-slate-200'}`} />)}
            </ol>

            {done ? (
                <div className={`${card} text-center py-8`}>
                    {done === 'PENDING_APPROVAL' ? (
                        <>
                            <Clock className="w-12 h-12 text-amber-500 mx-auto" />
                            <p className="font-display text-xl text-slate-900">Thanks — waiting for your host</p>
                            <p className="text-sm text-slate-600">You will get your visitor pass on WhatsApp or email once your host approves.</p>
                        </>
                    ) : (
                        <>
                            <CheckCircle2 className="w-12 h-12 text-emerald-600 mx-auto" />
                            <p className="font-display text-xl text-slate-900">You&apos;re registered</p>
                            <p className="text-sm text-slate-600">Show your pass at the entrance on the day. Security will check you in.</p>
                            {result?.pass_path && (
                                <Link href={result.pass_path} className="inline-flex min-h-[52px] items-center px-6 rounded-2xl bg-primary-dark text-white font-bold">Open my pass</Link>
                            )}
                            {!result?.pass_path && <p className="text-xs text-slate-500">Your pass was also sent to you on WhatsApp / email.</p>}
                        </>
                    )}
                </div>
            ) : (
                <>
                    {info.otp_required && (
                        <section className={card}>
                            <h2 className="font-display text-[17px] text-slate-900 flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-primary-dark" /> Confirm your number</h2>
                            {!otp ? (
                                <>
                                    <p className="text-sm text-slate-600">We&apos;ll send a 6-digit code on WhatsApp to {info.mobile_masked}.</p>
                                    <button onClick={() => sendCode()} disabled={busy} className="w-full min-h-[48px] rounded-xl bg-primary-dark text-white text-[15px] font-bold disabled:opacity-50">Send me a code</button>
                                </>
                            ) : (
                                <>
                                    <p className="text-sm text-slate-600">Code sent to {otp.sentTo}.{otp.testCode && <span className="text-amber-800"> Test code: {otp.testCode}</span>}</p>
                                    <input aria-label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
                                        className="w-full min-h-[56px] rounded-xl border-2 border-primary-light text-center font-display text-2xl tracking-[0.5em] focus:outline-none focus:ring-2 focus:ring-primary/30" />
                                    <button onClick={() => sendCode('email')} disabled={busy || !(form.email || info.has_email)} className="min-h-[40px] text-[13px] font-bold text-primary-dark disabled:text-slate-400">Send by email instead</button>
                                </>
                            )}
                        </section>
                    )}

                    <section className={card}>
                        <h2 className="font-display text-[17px] text-slate-900">Your details</h2>
                        <label className={label}>Full name<input value={form.full_name} onChange={e => setForm({ ...form, full_name: e.target.value })} className={input} /></label>
                        <label className={label}>Company <input placeholder="Optional" value={form.company} onChange={e => setForm({ ...form, company: e.target.value })} className={input} /></label>
                        <label className={label}>Email <input type="email" placeholder="Optional — for your pass" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className={input} /></label>
                        {!info.otp_required && <p className="text-[13px] text-slate-500">Mobile: {info.mobile_masked}</p>}
                    </section>

                    <label className="flex items-start gap-3 px-1 text-[13px] leading-relaxed text-slate-600">
                        <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-0.5 w-5 h-5 shrink-0 accent-[#5A737A]" />
                        <span>I agree that {info.property_name} may use my name, mobile and visit details to manage my visit and building security. They are kept only as long as the property&apos;s retention policy allows.</span>
                    </label>

                    {err && <p role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-800">{err}</p>}
                    <button onClick={submit} disabled={busy || !consent || !form.full_name || (info.otp_required && code.length !== 6)}
                        className="w-full min-h-[54px] rounded-2xl bg-primary-dark text-white text-[17px] font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Get my visitor pass
                    </button>
                </>
            )}
        </>,
    );
}
