'use client';

/**
 * Shown on /kiosk/<property>?pair=1. Reception enters the 6-digit code from
 * Visitor Management → Settings → Entrance tablet; the tablet keeps the device token.
 */
import React, { useEffect, useState } from 'react';
import { Tablet, CheckCircle2, Loader2 } from 'lucide-react';
import { api, getKioskToken, setKioskToken, errorText } from './vmsApi';

export default function KioskPairing({ propertyId }: { propertyId: string }) {
    const [show, setShow] = useState(false);
    const [paired, setPaired] = useState(false);
    const [code, setCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');

    useEffect(() => {
        setShow(new URLSearchParams(window.location.search).has('pair'));
        setPaired(!!getKioskToken(propertyId));
    }, [propertyId]);

    if (!show) return null;

    const pair = async () => {
        setBusy(true); setErr('');
        try {
            const d = await api(`/api/vms/${propertyId}/kiosks/pair`, { body: { code } });
            setKioskToken(propertyId, d.token);
            setPaired(true);
            window.history.replaceState(null, '', window.location.pathname);
            setTimeout(() => setShow(false), 1500);
        } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
    };

    const press = (k: string) => setCode(c => (k === 'del' ? c.slice(0, -1) : (c + k).slice(0, 6)));

    return (
        <div className="fixed inset-0 z-[60] bg-[#EBF5F4] overflow-y-auto" role="dialog" aria-modal="true" aria-label="Set up the entrance tablet">
            <div className="min-h-full max-w-5xl mx-auto px-6 py-8 sm:px-12 flex flex-col gap-8">
                <div className="flex items-center">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-9 w-auto" />
                    <button onClick={() => setShow(false)} className="ml-auto min-h-[44px] px-4 text-sm font-bold text-slate-600">Skip</button>
                </div>

                <div className="flex-1 flex flex-col lg:flex-row items-center gap-10">
                    <div className="flex-1 space-y-4">
                        <span className="inline-block rounded-full bg-white px-3 py-1.5 text-xs font-bold uppercase tracking-[0.08em] text-secondary-dark">One-time setup</span>
                        <h1 className="font-display text-4xl sm:text-[44px] leading-tight text-slate-900">Set up the entrance tablet</h1>
                        <p className="text-lg text-slate-600 max-w-md">Done once. Ask reception for the code.</p>
                        <ol className="space-y-3 pt-2">
                            {['Reception opens Visitor settings → Entrance tablet', 'They tap “Set up a new tablet” and read out 6 digits', 'Type the digits here. The code works for 10 minutes'].map((t, i) => (
                                <li key={t} className="flex items-center gap-3.5 text-base font-semibold text-slate-800">
                                    <span className="w-8 h-8 shrink-0 rounded-full bg-white text-primary-dark font-bold flex items-center justify-center">{i + 1}</span>{t}
                                </li>
                            ))}
                        </ol>
                    </div>

                    <div className="w-full max-w-[440px] rounded-[32px] bg-white p-8 shadow-[0_20px_40px_rgba(0,0,0,0.08)] space-y-5">
                        {paired && !code ? (
                            <div className="text-center space-y-4">
                                <Tablet className="w-10 h-10 mx-auto text-primary-dark" />
                                <p className="font-display text-xl text-slate-900">This tablet is already set up.</p>
                                <button onClick={() => setShow(false)} className="w-full min-h-[56px] rounded-2xl bg-primary-dark text-white text-[17px] font-bold">Continue</button>
                                <button onClick={() => { setKioskToken(propertyId, null); setPaired(false); }} className="min-h-[44px] text-sm font-bold text-rose-700">Forget setup on this tablet</button>
                            </div>
                        ) : paired ? (
                            <p className="font-display text-2xl text-slate-900 flex items-center justify-center gap-2 py-10"><CheckCircle2 className="w-7 h-7 text-emerald-600" /> All set</p>
                        ) : (
                            <>
                                <label htmlFor="pair-code" className="font-display text-lg text-slate-900">Setup code</label>
                                <input id="pair-code" inputMode="numeric" autoComplete="off" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                                    placeholder="Type or tap the 6 digits"
                                    className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 text-center text-base tracking-[0.3em] focus:outline-none focus:ring-2 focus:ring-primary/30" />
                                <div className="grid grid-cols-6 gap-2" aria-hidden="true">
                                    {Array.from({ length: 6 }, (_, i) => (
                                        <span key={i} className={`h-16 rounded-2xl border-2 bg-slate-50 flex items-center justify-center font-display text-3xl text-slate-900 ${i === code.length ? 'border-primary-dark' : 'border-slate-200'}`}>{code[i] || ''}</span>
                                    ))}
                                </div>
                                <div className="grid grid-cols-3 gap-2">
                                    {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map((k, i) => k ? (
                                        <button key={k} type="button" onClick={() => press(k)} aria-label={k === 'del' ? 'Delete' : k}
                                            className="h-[52px] rounded-2xl bg-slate-100 text-[22px] font-bold text-slate-900 active:bg-slate-200">{k === 'del' ? '⌫' : k}</button>
                                    ) : <span key={`blank-${i}`} />)}
                                </div>
                                {err && <p role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-800">{err}</p>}
                                <button onClick={pair} disabled={busy || code.length !== 6} className="w-full min-h-[56px] rounded-2xl bg-primary-dark text-white text-[17px] font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                                    {busy && <Loader2 className="w-5 h-5 animate-spin" />} Finish setup
                                </button>
                            </>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
