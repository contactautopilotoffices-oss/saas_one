'use client';

/** Public visitor pass (/visitor/pass/<token>): the QR reception scans on arrival. */
import React, { use, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Loader2, CalendarClock, Building2 } from 'lucide-react';

type Pass = { qr: string; state: string; visitor_name: string; property_name: string; host_name: string; visit_date: string; expected_arrival_at: string | null; guest_count: number };

export default function PassPage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = use(params);
    const [pass, setPass] = useState<Pass | null>(null);
    const [err, setErr] = useState('');

    useEffect(() => {
        fetch(`/api/visitor/pass/${token}`, { cache: 'no-store' })
            .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || 'Pass not found'); setPass(d); })
            .catch(e => setErr(e.message));
    }, [token]);

    const usable = pass?.state === 'READY_FOR_ARRIVAL';
    const when = pass ? new Date(`${pass.visit_date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '';
    const time = pass?.expected_arrival_at ? new Date(pass.expected_arrival_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : null;

    return (
        <main className="min-h-screen bg-[#ebf5f4] flex items-center justify-center p-4">
            <div className="bg-white rounded-3xl shadow-xl w-full max-w-sm p-6 sm:p-8 text-center space-y-4">
                {err ? <p className="text-slate-700">{err}</p> : !pass ? <Loader2 className="w-6 h-6 animate-spin text-slate-400 mx-auto" /> : (
                    <>
                        <p className="text-xs font-bold text-slate-500 uppercase tracking-widest">Visitor pass</p>
                        <h1 className="text-2xl font-black text-slate-900">{pass.visitor_name}</h1>
                        <div className="text-sm text-slate-600 space-y-1">
                            <p className="flex items-center justify-center gap-2"><Building2 className="w-4 h-4" /> {pass.property_name} · {pass.host_name}</p>
                            <p className="flex items-center justify-center gap-2"><CalendarClock className="w-4 h-4" /> {when}{time ? ` · ${time}` : ''}</p>
                            {pass.guest_count > 0 && <p>+{pass.guest_count} guest(s)</p>}
                        </div>
                        {usable ? (
                            <>
                                <div className="inline-block p-4 bg-white rounded-2xl border border-slate-200">
                                    <QRCodeSVG value={pass.qr} size={220} level="M" aria-label="Visitor pass QR code" />
                                </div>
                                <p className="text-xs text-slate-500">Show this at reception. It works only on your visit day. Do not share it.</p>
                            </>
                        ) : (
                            <p className="text-sm font-bold text-slate-700">
                                {pass.state === 'ARRIVED' ? 'This pass has been used.' : 'This pass is not active.'}
                            </p>
                        )}
                    </>
                )}
            </div>
        </main>
    );
}
