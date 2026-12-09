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
        <main className="min-h-screen bg-[#ebf5f4] flex items-center justify-center p-4">
            <div className="bg-white rounded-3xl shadow-xl w-full max-w-md p-6 sm:p-8 space-y-5">{children}</div>
        </main>
    );

    if (loadErr) return shell(<p className="text-center text-slate-700">{loadErr}</p>);
    if (!info) return shell(<div className="flex justify-center"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>);
    if (info.closed && !result) {
        const text: Record<string, string> = {
            expired: 'This invitation has expired. Ask your host to send a new one.',
            cancelled: 'This visit has been cancelled.', rejected: 'This visit was not approved.', arrived: 'You have already checked in for this visit.',
        };
        return shell(<p className="text-center text-slate-700">{text[info.closed] || 'This invitation can no longer be used.'}</p>);
    }

    const when = new Date(`${info.visit_date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const time = info.expected_arrival_at ? new Date(info.expected_arrival_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : null;
    const done = result?.state || (info.registered ? info.state : null);

    return shell(
        <>
            <div>
                <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">Visitor registration</p>
                <h1 className="text-2xl font-black text-slate-900 mt-1">{info.property_name}</h1>
                <div className="mt-3 space-y-1 text-sm text-slate-600">
                    <p className="flex items-center gap-2"><Building2 className="w-4 h-4" /> Host: {info.host_name}</p>
                    <p className="flex items-center gap-2"><CalendarClock className="w-4 h-4" /> {when}{time ? ` · ${time}` : ''}</p>
                </div>
            </div>

            {done ? (
                <div className="text-center space-y-3 py-4">
                    {done === 'PENDING_APPROVAL' ? (
                        <>
                            <Clock className="w-12 h-12 text-amber-500 mx-auto" />
                            <p className="font-black text-lg">Thanks — waiting for your host</p>
                            <p className="text-sm text-slate-600">You will get your visitor pass on WhatsApp or email once your host approves.</p>
                        </>
                    ) : (
                        <>
                            <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto" />
                            <p className="font-black text-lg">You&apos;re registered</p>
                            <p className="text-sm text-slate-600">Show your pass at reception on the day. Reception will check you in.</p>
                            {result?.pass_path && (
                                <Link href={result.pass_path} className="inline-block px-5 py-3 rounded-2xl bg-slate-900 text-white font-bold">Open my pass</Link>
                            )}
                            {!result?.pass_path && <p className="text-xs text-slate-500">Your pass was also sent to you on WhatsApp / email.</p>}
                        </>
                    )}
                </div>
            ) : (
                <>
                    <div className="space-y-3">
                        <input aria-label="Full name" placeholder="Full name" value={form.full_name} onChange={e => setForm({ ...form, full_name: e.target.value })}
                            className="w-full px-4 py-3 rounded-2xl border border-slate-200" />
                        <input aria-label="Company" placeholder="Company (optional)" value={form.company} onChange={e => setForm({ ...form, company: e.target.value })}
                            className="w-full px-4 py-3 rounded-2xl border border-slate-200" />
                        <input aria-label="Email" type="email" placeholder="Email (optional)" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })}
                            className="w-full px-4 py-3 rounded-2xl border border-slate-200" />
                        <p className="text-xs text-slate-500">Mobile: {info.mobile_masked}</p>
                    </div>

                    {info.otp_required && (
                        <div className="p-4 rounded-2xl bg-slate-50 space-y-2">
                            <p className="text-sm font-bold flex items-center gap-2"><ShieldCheck className="w-4 h-4" /> Confirm your mobile</p>
                            {!otp ? (
                                <button onClick={() => sendCode()} disabled={busy} className="px-4 py-2 rounded-xl bg-primary text-white text-sm font-bold">Send me a code</button>
                            ) : (
                                <>
                                    <p className="text-xs text-slate-500">Code sent to {otp.sentTo}.{otp.testCode && <span className="text-amber-700"> Test code: {otp.testCode}</span>}</p>
                                    <input aria-label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
                                        className="w-full text-center text-2xl font-black tracking-[0.4em] py-2 rounded-xl border border-slate-200" />
                                    <button onClick={() => sendCode('email')} disabled={busy || !(form.email || info.has_email)} className="text-xs font-bold text-primary disabled:text-slate-400">Send to my email instead</button>
                                </>
                            )}
                        </div>
                    )}

                    <label className="flex items-start gap-3 text-xs text-slate-600">
                        <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-0.5" />
                        <span>I agree that {info.property_name} may use my name, mobile and visit details to manage my visit and building security. They are kept only as long as the property&apos;s retention policy allows.</span>
                    </label>

                    {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
                    <button onClick={submit} disabled={busy || !consent || !form.full_name || (info.otp_required && code.length !== 6)}
                        className="w-full py-3.5 rounded-2xl bg-emerald-600 text-white font-black flex items-center justify-center gap-2 disabled:opacity-50">
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Complete registration
                    </button>
                </>
            )}
        </>,
    );
}
