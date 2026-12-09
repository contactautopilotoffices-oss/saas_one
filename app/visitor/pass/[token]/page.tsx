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
        <main className="min-h-screen bg-[#EBF5F4] px-4 py-5 sm:py-10">
            <div className="w-full max-w-sm mx-auto space-y-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/autopilot-logo-new.png" alt="Autopilot" className="h-7 w-auto" />
                {err ? <p className="rounded-3xl bg-white p-6 text-center text-slate-700">{err}</p>
                    : !pass ? <div className="flex justify-center py-16"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div> : (
                        <>
                            <article className="rounded-[28px] bg-white shadow-[0_20px_40px_rgba(0,0,0,0.08)] overflow-hidden">
                                <div className="px-6 pt-5 pb-2 space-y-1.5">
                                    <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-bold uppercase tracking-[0.06em] ${usable ? 'bg-[#E3EFEA] text-emerald-800' : 'bg-slate-100 text-slate-700'}`}>
                                        {usable ? 'Pass ready' : pass.state === 'ARRIVED' ? 'Used' : 'Not active'}
                                    </span>
                                    <h1 className="font-display text-2xl text-slate-900">{pass.visitor_name}</h1>
                                    <p className="text-sm text-slate-600">Meeting {pass.host_name}{pass.guest_count > 0 ? ` · +${pass.guest_count} with you` : ''}</p>
                                </div>
                                {usable ? (
                                    <div className="flex justify-center px-6 pt-2 pb-5">
                                        <div className="rounded-[18px] border border-slate-200 p-3">
                                            <QRCodeSVG value={pass.qr} size={210} level="M" aria-label="Visitor pass QR code" />
                                        </div>
                                    </div>
                                ) : (
                                    <p className="px-6 pb-5 text-sm font-bold text-slate-700">
                                        {pass.state === 'ARRIVED' ? 'This pass has been used.' : 'This pass is not active.'}
                                    </p>
                                )}
                                <div className="mx-5 border-t-2 border-dashed border-slate-200" />
                                <dl className="grid grid-cols-2 gap-3.5 px-6 py-5">
                                    <div><dt className="text-xs font-bold text-slate-500">Date</dt><dd className="mt-0.5 text-[15px] font-bold text-slate-900 flex items-center gap-1.5"><CalendarClock className="w-4 h-4 text-slate-400" /> {when}</dd></div>
                                    <div><dt className="text-xs font-bold text-slate-500">Arrive</dt><dd className="mt-0.5 text-[15px] font-bold text-slate-900">{time || 'Any time'}</dd></div>
                                    <div className="col-span-2"><dt className="text-xs font-bold text-slate-500">Where</dt><dd className="mt-0.5 text-[15px] font-bold text-slate-900 flex items-center gap-1.5"><Building2 className="w-4 h-4 text-slate-400" /> {pass.property_name}</dd></div>
                                </dl>
                            </article>
                            {usable && (
                                <ul className="space-y-2 px-1 text-sm leading-relaxed text-slate-600">
                                    <li>Show the QR at the entrance. No need to fill anything in again.</li>
                                    <li>It works only on your visit day. Keep this page open or take a screenshot — don&apos;t share it.</li>
                                </ul>
                            )}
                        </>
                    )}
            </div>
        </main>
    );
}
