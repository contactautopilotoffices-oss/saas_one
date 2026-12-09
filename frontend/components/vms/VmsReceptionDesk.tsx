'use client';

/**
 * Reception desk: who is waiting, who is inside, who is expected today.
 * New walk-in, scan a visitor pass, approve / let in / check out / close.
 * The manual paths (walk-in form, typing a checkout code) always work, whatever
 * else is switched on.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, QrCode, Loader2, RefreshCw, LogOut, Check, X as XIcon, DoorOpen, KeyRound } from 'lucide-react';
import { api, fmtTime, STATE_LABEL, errorText } from './vmsApi';
import VmsWalkIn, { type DeskSettings } from './VmsWalkIn';
import UniversalQRScannerModal, { type QRScanResult } from '@/frontend/components/shared/UniversalQRScannerModal';

type Visit = { id: string; visitor_id: string; name: string; mobile: string | null; coming_from: string | null; category: string; whom_to_meet: string; checkin_time: string; visit_state: string; approval_status: string | null; source: string | null };
type Expected = { id: string; visitor_name: string; company: string | null; expected_arrival_at: string | null; state: string; guest_count: number };
type Board = { waiting: Visit[]; inside: Visit[]; expected: Expected[]; counts: { today: number; checked_out: number; inside: number } };
type PassCheck = { invitation: { id: string; visitor_name: string; company: string | null; host_name: string | null; expected_arrival_at: string | null; guest_count: number; otp_verified: boolean }; can_admit: boolean; problem: string | null };

export default function VmsReceptionDesk({ propertyId }: { propertyId: string }) {
    const [board, setBoard] = useState<Board | null>(null);
    const [settings, setSettings] = useState<DeskSettings | null>(null);
    const [walkIn, setWalkIn] = useState(false);
    const [scanning, setScanning] = useState(false);
    const [pass, setPass] = useState<{ raw: string; check: PassCheck } | null>(null);
    const [codeOut, setCodeOut] = useState('');
    const [err, setErr] = useState('');
    const [info, setInfo] = useState('');
    const [busyId, setBusyId] = useState<string | null>(null);

    const load = useCallback(() => {
        api<Board>(`/api/vms/${propertyId}/board`).then(setBoard).catch(e => setErr(e.message));
    }, [propertyId]);

    useEffect(() => {
        api(`/api/vms/${propertyId}/settings`).then(d => setSettings(d.settings)).catch(e => setErr(e.message));
        load();
        const t = setInterval(load, 20_000);
        return () => clearInterval(t);
    }, [propertyId, load]);

    const act = async (visit: Visit, action: string) => {
        let reason: string | undefined;
        if (action === 'close') {
            reason = window.prompt('Why is this visit being closed?') || undefined;
            if (!reason) return;
        }
        if (action === 'admit' && visit.approval_status !== 'approved') {
            reason = window.prompt('Not approved yet. Reason to let them in anyway?') || undefined;
            if (!reason) return;
        }
        setBusyId(visit.id); setErr('');
        try {
            await api(`/api/vms/${propertyId}/visits/${visit.id}`, { method: 'PATCH', body: { action, reason } });
            load();
        } catch (e) { setErr(errorText(e)); } finally { setBusyId(null); }
    };

    const onScan = async (r: QRScanResult) => {
        setScanning(false);
        const raw = 'raw' in r ? r.raw : r.value;
        setErr('');
        try {
            const check = await api<PassCheck>(`/api/vms/${propertyId}/scan`, { body: { pass: raw, action: 'check' } });
            setPass({ raw, check });
        } catch (e) { setErr(errorText(e)); }
    };

    const admitPass = async () => {
        if (!pass) return;
        let override: string | undefined;
        if (!pass.check.can_admit) {
            override = window.prompt('Outside the pass time. Reason to let them in?') || undefined;
            if (!override) return;
        }
        try {
            const d = await api(`/api/vms/${propertyId}/scan`, { body: { pass: pass.raw, action: 'admit', override_reason: override } });
            setInfo(`${pass.check.invitation.visitor_name} ${d.needs_approval ? 'is waiting for security approval' : 'is checked in'}${d.checkout_code ? ` · checkout code ${d.checkout_code}` : ''}`);
            setPass(null);
            load();
        } catch (e) { setErr(errorText(e)); }
    };

    const checkoutByCode = async () => {
        setErr('');
        try {
            const d = await api(`/api/vms/${propertyId}/checkout`, { body: { code: codeOut } });
            setInfo(`${d.name} checked out.`);
            setCodeOut('');
            load();
        } catch (e) { setErr(errorText(e)); }
    };

    const card = 'bg-white border border-slate-100 rounded-3xl p-5 shadow-sm';

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => setWalkIn(true)} disabled={!settings}
                    className="flex items-center gap-2 px-5 py-3 rounded-2xl bg-emerald-600 text-white font-bold shadow-sm disabled:opacity-50"><Plus className="w-5 h-5" /> New walk-in</button>
                <button onClick={() => setScanning(true)}
                    className="flex items-center gap-2 px-5 py-3 rounded-2xl bg-slate-900 text-white font-bold"><QrCode className="w-5 h-5" /> Scan visitor pass</button>
                <div className="flex items-center gap-2">
                    <input aria-label="Checkout code" placeholder="Checkout code" value={codeOut} onChange={e => setCodeOut(e.target.value.toUpperCase())} maxLength={9}
                        className="w-36 px-3 py-3 rounded-2xl border border-slate-200 text-sm font-mono" />
                    <button onClick={checkoutByCode} disabled={codeOut.replace(/[^A-Z0-9]/g, '').length !== 8}
                        className="flex items-center gap-1 px-4 py-3 rounded-2xl bg-white border border-slate-200 text-sm font-bold disabled:opacity-50"><KeyRound className="w-4 h-4" /> Check out</button>
                </div>
                <button onClick={load} aria-label="Refresh" className="ml-auto p-3 rounded-2xl bg-white border border-slate-200"><RefreshCw className="w-4 h-4" /></button>
            </div>

            {err && <p role="alert" className="p-3 rounded-xl bg-rose-50 text-rose-800 text-sm">{err}</p>}
            {info && <p role="status" className="p-3 rounded-xl bg-emerald-50 text-emerald-800 text-sm">{info}</p>}

            {pass && (
                <div className={`${card} border-slate-300`}>
                    <p className="text-xs font-bold text-slate-500">Visitor pass</p>
                    <p className="text-lg font-black">{pass.check.invitation.visitor_name}{pass.check.invitation.company ? ` · ${pass.check.invitation.company}` : ''}</p>
                    <p className="text-sm text-slate-600">To meet {pass.check.invitation.host_name || '—'} · expected {fmtTime(pass.check.invitation.expected_arrival_at)}
                        {pass.check.invitation.guest_count > 0 && ` · +${pass.check.invitation.guest_count} guest(s)`}
                        {pass.check.invitation.otp_verified && ' · mobile verified'}</p>
                    {pass.check.problem && <p className="text-sm text-amber-700 mt-1">{pass.check.problem.replace(/_/g, ' ')}</p>}
                    <div className="flex gap-2 mt-3">
                        <button onClick={admitPass} disabled={!!pass.check.problem && !['too_early', 'too_late'].includes(pass.check.problem)}
                            className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-50">Let in</button>
                        <button onClick={() => setPass(null)} className="px-4 py-2 rounded-xl bg-slate-100 text-sm font-bold">Cancel</button>
                    </div>
                </div>
            )}

            {!board ? <div className="flex items-center gap-2 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div> : (
                <div className="grid lg:grid-cols-3 gap-6">
                    <section className={card} aria-label="Waiting">
                        <h3 className="font-black text-slate-900 mb-3">Waiting ({board.waiting.length})</h3>
                        {board.waiting.length === 0 && <p className="text-sm text-slate-400">Nobody waiting.</p>}
                        <ul className="space-y-3">
                            {board.waiting.map(v => (
                                <li key={v.id} className="p-3 rounded-2xl bg-amber-50/60 border border-amber-100">
                                    <p className="font-bold text-slate-900">{v.name} <span className="text-xs text-slate-500 font-mono">{v.visitor_id}</span></p>
                                    <p className="text-xs text-slate-600">To meet {v.whom_to_meet} · {STATE_LABEL[v.visit_state] || v.visit_state}
                                        {v.approval_status === 'approved' && <span className="text-emerald-700 font-bold"> · approved</span>}
                                        {v.approval_status === 'rejected' && <span className="text-rose-700 font-bold"> · rejected</span>}</p>
                                    <div className="flex flex-wrap gap-2 mt-2">
                                        {v.approval_status !== 'approved' && v.approval_status !== 'rejected' && (
                                            <>
                                                <button onClick={() => act(v, 'approve')} disabled={busyId === v.id} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-white border flex items-center gap-1"><Check className="w-3.5 h-3.5" /> Approve</button>
                                                <button onClick={() => act(v, 'reject')} disabled={busyId === v.id} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-white border flex items-center gap-1 text-rose-700"><XIcon className="w-3.5 h-3.5" /> Reject</button>
                                            </>
                                        )}
                                        {v.approval_status !== 'rejected' && (
                                            <button onClick={() => act(v, 'admit')} disabled={busyId === v.id} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-emerald-600 text-white flex items-center gap-1"><DoorOpen className="w-3.5 h-3.5" /> Let in</button>
                                        )}
                                        <button onClick={() => act(v, 'close')} disabled={busyId === v.id} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-white border">Close</button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    </section>

                    <section className={card} aria-label="Inside now">
                        <h3 className="font-black text-slate-900 mb-3">Inside now ({board.inside.length})</h3>
                        {board.inside.length === 0 && <p className="text-sm text-slate-400">Nobody inside.</p>}
                        <ul className="divide-y divide-slate-100">
                            {board.inside.map(v => (
                                <li key={v.id} className="py-2.5 flex items-center justify-between gap-2">
                                    <div className="min-w-0">
                                        <p className="font-bold text-slate-900 truncate">{v.name}</p>
                                        <p className="text-xs text-slate-500 truncate">{v.visitor_id} · in {fmtTime(v.checkin_time)} · {v.whom_to_meet}</p>
                                    </div>
                                    <button onClick={() => act(v, 'checkout')} disabled={busyId === v.id} aria-label={`Check out ${v.name}`}
                                        className="shrink-0 text-xs font-bold px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 flex items-center gap-1"><LogOut className="w-3.5 h-3.5" /> Out</button>
                                </li>
                            ))}
                        </ul>
                    </section>

                    <section className={card} aria-label="Expected today">
                        <h3 className="font-black text-slate-900 mb-3">Expected today ({board.expected.length})</h3>
                        {board.expected.length === 0 && <p className="text-sm text-slate-400">No invitations for today.</p>}
                        <ul className="divide-y divide-slate-100">
                            {board.expected.map(x => (
                                <li key={x.id} className="py-2.5">
                                    <p className="font-bold text-slate-900">{x.visitor_name}{x.guest_count > 0 && <span className="text-xs text-slate-500"> +{x.guest_count}</span>}</p>
                                    <p className="text-xs text-slate-500">{fmtTime(x.expected_arrival_at)} · {STATE_LABEL[x.state] || x.state}{x.company ? ` · ${x.company}` : ''}</p>
                                </li>
                            ))}
                        </ul>
                    </section>
                </div>
            )}
            {board && <p className="text-xs text-slate-500">Today: {board.counts.today} visitors · {board.counts.checked_out} checked out</p>}

            {walkIn && settings && <VmsWalkIn propertyId={propertyId} settings={settings} onClose={() => setWalkIn(false)} onDone={load} />}
            {scanning && <UniversalQRScannerModal title="Scan the visitor's pass" onResult={onScan} onClose={() => setScanning(false)} />}
        </div>
    );
}
