'use client';

/**
 * Shown on /kiosk/<property>?pair=1. Reception enters the 6-digit code from
 * Visitor Management → Settings → Kiosk tablets; the tablet keeps the device token.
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

    return (
        <div className="fixed inset-0 z-[60] bg-slate-900/70 flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Pair this tablet">
            <div className="bg-white rounded-3xl p-8 w-full max-w-sm text-center space-y-4">
                <Tablet className="w-10 h-10 mx-auto text-primary" />
                {paired && !code ? (
                    <>
                        <p className="font-black text-lg">This tablet is paired.</p>
                        <button onClick={() => { setKioskToken(propertyId, null); setPaired(false); }} className="text-sm font-bold text-rose-600">Forget pairing on this tablet</button>
                        <button onClick={() => setShow(false)} className="block w-full py-3 rounded-2xl bg-slate-900 text-white font-bold">Continue</button>
                    </>
                ) : paired ? (
                    <p className="font-black text-lg flex items-center justify-center gap-2"><CheckCircle2 className="w-6 h-6 text-emerald-500" /> Paired</p>
                ) : (
                    <>
                        <p className="font-black text-lg">Pair this tablet</p>
                        <p className="text-sm text-slate-500">Enter the 6-digit code shown in Visitor Management → Settings.</p>
                        <input aria-label="Pairing code" inputMode="numeric" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
                            className="w-full text-center text-3xl font-black tracking-[0.4em] py-3 rounded-2xl border border-slate-200" />
                        {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
                        <button onClick={pair} disabled={busy || code.length !== 6} className="w-full py-3 rounded-2xl bg-primary text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Pair
                        </button>
                        <button onClick={() => setShow(false)} className="text-sm text-slate-500">Skip</button>
                    </>
                )}
            </div>
        </div>
    );
}
