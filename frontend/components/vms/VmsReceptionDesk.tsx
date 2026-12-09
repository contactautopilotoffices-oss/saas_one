'use client';

/**
 * Reception desk: who is waiting, who is inside, who is expected today.
 * New walk-in, scan a visitor pass, approve / let in / check out / close.
 * The manual paths (walk-in form, typing a checkout code) always work, whatever
 * else is switched on.
 *
 * Wide screens get the three-column desk. Tablets (a guard at the gate) get big
 * action buttons on the left and one list at a time on the right.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, QrCode, Loader2, RefreshCw, LogOut, UserPlus } from 'lucide-react';
import { api, fmtTime, STATE_LABEL, errorText } from './vmsApi';
import VmsWalkIn, { type DeskSettings } from './VmsWalkIn';
import VmsScanResult, { type PassCheck } from './VmsScanResult';
import UniversalQRScannerModal, { type QRScanResult } from '@/frontend/components/shared/UniversalQRScannerModal';

type Visit = { id: string; visitor_id: string; name: string; mobile: string | null; coming_from: string | null; category: string; whom_to_meet: string; checkin_time: string; visit_state: string; approval_status: string | null; source: string | null };
type Expected = { id: string; visitor_name: string; company: string | null; expected_arrival_at: string | null; state: string; guest_count: number };
type Board = { waiting: Visit[]; inside: Visit[]; expected: Expected[]; counts: { today: number; checked_out: number; inside: number } };
type ListKey = 'waiting' | 'expected' | 'inside';

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0]?.toUpperCase()).join('') || '?';
const waited = (iso: string) => {
    const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
    return m < 1 ? 'just now' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
const statusLine = (v: Visit) =>
    v.approval_status === 'approved' ? 'Approved — ready to let in'
        : v.approval_status === 'rejected' ? 'Rejected'
            : v.visit_state === 'PENDING_APPROVAL' ? 'Waiting for approval'
                : STATE_LABEL[v.visit_state] || v.visit_state;
const EXPECTED_TONE: Record<string, string> = {
    READY_FOR_ARRIVAL: 'bg-emerald-50 text-emerald-800', REGISTRATION_COMPLETED: 'bg-emerald-50 text-emerald-800',
    PENDING_APPROVAL: 'bg-amber-50 text-amber-800', INVITED: 'bg-slate-100 text-slate-700',
};

function useWide() {
    const [wide, setWide] = useState(true);
    useEffect(() => {
        const mq = window.matchMedia('(min-width: 1280px)');
        const on = () => setWide(mq.matches);
        on();
        mq.addEventListener('change', on);
        return () => mq.removeEventListener('change', on);
    }, []);
    return wide;
}

export default function VmsReceptionDesk({ propertyId }: { propertyId: string }) {
    const [board, setBoard] = useState<Board | null>(null);
    const [settings, setSettings] = useState<DeskSettings | null>(null);
    const [walkIn, setWalkIn] = useState(false);
    const [scanning, setScanning] = useState(false);
    const [pass, setPass] = useState<{ raw: string; check: PassCheck } | null>(null);
    const [passBusy, setPassBusy] = useState(false);
    const [codeOut, setCodeOut] = useState('');
    const [err, setErr] = useState('');
    const [info, setInfo] = useState('');
    const [busyId, setBusyId] = useState<string | null>(null);
    const [list, setList] = useState<ListKey>('waiting');
    const wide = useWide();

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
        setPassBusy(true);
        try {
            const d = await api(`/api/vms/${propertyId}/scan`, { body: { pass: pass.raw, action: 'admit', override_reason: override } });
            setInfo(`${pass.check.invitation.visitor_name} ${d.needs_approval ? 'is waiting for security approval' : 'is checked in'}${d.checkout_code ? ` · checkout code ${d.checkout_code}` : ''}`);
            setPass(null);
            load();
        } catch (e) { setErr(errorText(e)); } finally { setPassBusy(false); }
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

    const codeReady = codeOut.replace(/[^A-Z0-9]/g, '').length === 8;
    const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });

    // ── list items (shared by both layouts) ────────────────────────────────
    const waitingCard = (v: Visit, big = false) => {
        const decided = v.approval_status === 'approved' || v.approval_status === 'rejected';
        const btn = big ? 'min-h-[52px] px-5 text-[15px]' : 'min-h-[40px] px-4 text-sm';
        return (
            <li key={v.id} className={`rounded-[18px] bg-white ${big ? 'border border-amber-100 p-4' : 'p-4 shadow-[0_6px_18px_rgba(146,64,14,0.07)]'} space-y-3`}>
                <div className="flex items-center gap-3">
                    <span className={`${big ? 'w-[52px] h-[52px] text-base' : 'w-11 h-11 text-sm'} shrink-0 rounded-2xl bg-[#EEF3F4] text-primary-dark font-bold flex items-center justify-center`}>{initials(v.name)}</span>
                    <div className="min-w-0 flex-1">
                        <p className={`${big ? 'text-lg' : 'text-base'} font-bold text-slate-900 truncate`}>{v.name}</p>
                        <p className="text-sm text-slate-500 truncate">Meeting {v.whom_to_meet || '—'}{v.category ? ` · ${v.category}` : ''}</p>
                    </div>
                    <span className="shrink-0 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-800">{waited(v.checkin_time)}</span>
                </div>
                <div className={`flex ${big ? 'flex-wrap items-center' : 'flex-col'} gap-2`}>
                    <p className={`${big ? 'flex-1 min-w-[160px]' : ''} text-sm font-semibold ${v.approval_status === 'approved' ? 'text-emerald-700' : v.approval_status === 'rejected' ? 'text-rose-700' : 'text-amber-800'}`}>{statusLine(v)}</p>
                    <div className="flex flex-wrap gap-2">
                        {!decided && (
                            <button onClick={() => act(v, 'approve')} disabled={busyId === v.id} className={`${btn} flex-1 rounded-xl bg-primary-dark font-bold text-white disabled:opacity-50`}>Approve</button>
                        )}
                        {v.approval_status === 'approved' && (
                            <button onClick={() => act(v, 'admit')} disabled={busyId === v.id} className={`${btn} flex-1 rounded-xl bg-primary-dark font-bold text-white disabled:opacity-50`}>Let in</button>
                        )}
                        {!decided && (
                            <button onClick={() => act(v, 'reject')} disabled={busyId === v.id} className={`${btn} rounded-xl border border-slate-200 bg-white font-bold text-rose-700 disabled:opacity-50`}>Reject</button>
                        )}
                        {!decided && (
                            <button onClick={() => act(v, 'admit')} disabled={busyId === v.id} className={`${btn} rounded-xl border border-slate-200 bg-white font-bold text-slate-700 disabled:opacity-50`}>Let in anyway</button>
                        )}
                        <button onClick={() => act(v, 'close')} disabled={busyId === v.id} className={`${btn} rounded-xl font-bold text-slate-500 hover:text-slate-800 disabled:opacity-50`}>Close</button>
                    </div>
                </div>
            </li>
        );
    };

    const insideRow = (v: Visit, big = false) => (
        <li key={v.id} className={`flex items-center gap-3 rounded-2xl bg-white ${big ? 'border border-slate-100 p-4' : 'px-3.5 py-3'}`}>
            <span className={`${big ? 'w-12 h-12' : 'w-10 h-10'} shrink-0 rounded-xl bg-[#E3EFEA] text-emerald-800 text-sm font-bold flex items-center justify-center`}>{initials(v.name)}</span>
            <div className="min-w-0 flex-1">
                <p className={`${big ? 'text-base' : 'text-[15px]'} font-bold text-slate-900 truncate`}>{v.name}</p>
                <p className="text-sm text-slate-500 truncate">{v.whom_to_meet || '—'} · in {fmtTime(v.checkin_time)}</p>
            </div>
            <button onClick={() => act(v, 'checkout')} disabled={busyId === v.id} aria-label={`Check out ${v.name}`}
                className={`shrink-0 ${big ? 'min-h-[48px] px-4' : 'min-h-[36px] px-3'} rounded-xl border border-emerald-200 bg-white text-sm font-bold text-emerald-800 flex items-center gap-1.5 disabled:opacity-50`}>
                <LogOut className="w-4 h-4" /> Check out
            </button>
        </li>
    );

    const expectedRow = (x: Expected, big = false) => (
        <li key={x.id} className={`flex items-center gap-3 rounded-2xl bg-white ${big ? 'border border-slate-100 p-4' : 'px-3.5 py-3'}`}>
            <span className="min-w-[56px] text-center font-display text-[15px] text-slate-900">{fmtTime(x.expected_arrival_at)}</span>
            <div className="min-w-0 flex-1 border-l border-slate-200 pl-3">
                <p className="text-[15px] font-bold text-slate-900 truncate">{x.visitor_name}{x.guest_count > 0 ? ` +${x.guest_count}` : ''}</p>
                <p className="text-sm text-slate-500 truncate">{x.company || '—'}</p>
            </div>
            <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${EXPECTED_TONE[x.state] || 'bg-slate-100 text-slate-700'}`}>{STATE_LABEL[x.state] || x.state}</span>
        </li>
    );

    const empty = (text: string) => <li className="px-2 py-6 text-center text-sm text-slate-500">{text}</li>;

    const alerts = (
        <>
            {err && <p role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-800">{err}</p>}
            {info && <p role="status" className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{info}</p>}
        </>
    );

    const checkoutForm = (
        <form onSubmit={e => { e.preventDefault(); if (codeReady) void checkoutByCode(); }}
            className="flex flex-wrap items-center gap-3 rounded-[20px] border border-slate-200 bg-white p-3 pl-5">
            <label htmlFor="vms-code-out" className="text-sm font-bold text-slate-600">Check out by code</label>
            <input id="vms-code-out" placeholder="XXXX-XXXX from the visitor's pass or message" value={codeOut} maxLength={9}
                onChange={e => setCodeOut(e.target.value.toUpperCase())}
                className="min-h-[44px] flex-1 min-w-[220px] rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-[15px] tracking-wider focus:outline-none focus:ring-2 focus:ring-primary/30" />
            <button type="submit" disabled={!codeReady} className="min-h-[44px] rounded-xl bg-slate-900 px-5 text-sm font-bold text-white disabled:opacity-50">Check out</button>
        </form>
    );

    const modals = (
        <>
            {walkIn && settings && <VmsWalkIn propertyId={propertyId} settings={settings} onClose={() => setWalkIn(false)} onDone={load} />}
            {scanning && <UniversalQRScannerModal title="Scan the visitor's pass" onResult={onScan} onClose={() => setScanning(false)} />}
            {pass && <VmsScanResult check={pass.check} busy={passBusy} onAdmit={admitPass} onClose={() => setPass(null)} />}
        </>
    );

    if (!board) {
        return <div className="flex items-center gap-2 p-6 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…{alerts}</div>;
    }

    // ── tablet / guard layout ──────────────────────────────────────────────
    if (!wide) {
        const tabs: Array<{ key: ListKey; label: string; n: number }> = [
            { key: 'waiting', label: 'Waiting', n: board.waiting.length },
            { key: 'expected', label: 'Expected', n: board.expected.length },
            { key: 'inside', label: 'Inside', n: board.inside.length },
        ];
        return (
            <div className="space-y-4">
                {alerts}
                <div className="flex flex-col md:flex-row gap-5">
                    <div className="md:w-[340px] md:shrink-0 grid grid-cols-2 md:grid-cols-1 gap-4 content-start">
                        <button onClick={() => setScanning(true)}
                            className="col-span-2 md:col-span-1 min-h-[180px] rounded-[28px] bg-primary-dark p-6 text-left text-white shadow-[0_18px_36px_rgba(90,115,122,0.3)] flex flex-col gap-2">
                            <span className="w-14 h-14 rounded-2xl bg-white/15 flex items-center justify-center"><QrCode className="w-8 h-8" /></span>
                            <span className="mt-auto font-display text-[26px]">Scan pass</span>
                            <span className="text-sm text-white/85">Invited visitors and check-outs.</span>
                        </button>
                        <button onClick={() => setWalkIn(true)} disabled={!settings}
                            className="min-h-[110px] rounded-3xl border border-slate-200 bg-white p-5 text-left flex items-center gap-4 disabled:opacity-50">
                            <span className="w-14 h-14 shrink-0 rounded-2xl bg-[#EEF3F4] flex items-center justify-center"><UserPlus className="w-7 h-7 text-primary-dark" /></span>
                            <span><span className="block font-display text-xl text-slate-900">New walk-in</span><span className="text-sm text-slate-500">Mobile, code, photo</span></span>
                        </button>
                        <div className="col-span-2 md:col-span-1 grid grid-cols-2 gap-3">
                            <div className="rounded-[20px] bg-[#F2F7F5] px-4 py-3">
                                <p className="font-display text-3xl text-emerald-800">{board.counts.inside}</p>
                                <p className="text-sm font-bold text-emerald-800">Inside now</p>
                            </div>
                            <div className="rounded-[20px] bg-slate-100 px-4 py-3">
                                <p className="font-display text-3xl text-slate-700">{board.counts.checked_out}</p>
                                <p className="text-sm font-bold text-slate-700">Left today</p>
                            </div>
                        </div>
                    </div>

                    <section className="flex-1 min-w-0 rounded-[28px] border border-slate-200 bg-white p-4 sm:p-5 space-y-4">
                        <div role="tablist" aria-label="Visitors" className="grid grid-cols-3 gap-1.5 rounded-2xl bg-slate-100 p-1.5">
                            {tabs.map(t => (
                                <button key={t.key} role="tab" aria-selected={list === t.key} onClick={() => setList(t.key)}
                                    className={`min-h-[48px] rounded-xl text-base font-bold ${list === t.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}>
                                    {t.label} <span className={`ml-1 rounded-full px-2 py-0.5 text-xs ${list === t.key && t.key === 'waiting' && t.n ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-700'}`}>{t.n}</span>
                                </button>
                            ))}
                        </div>
                        <ul className="space-y-3">
                            {list === 'waiting' && (board.waiting.length ? board.waiting.map(v => waitingCard(v, true)) : empty('Nobody waiting.'))}
                            {list === 'expected' && (board.expected.length ? board.expected.map(x => expectedRow(x, true)) : empty('No invitations for today.'))}
                            {list === 'inside' && (board.inside.length ? board.inside.map(v => insideRow(v, true)) : empty('Nobody inside.'))}
                        </ul>
                        <button onClick={load} className="mx-auto flex min-h-[44px] items-center gap-2 px-4 text-sm font-bold text-slate-500"><RefreshCw className="w-4 h-4" /> Refresh</button>
                    </section>
                </div>
                {checkoutForm}
                {modals}
            </div>
        );
    }

    // ── desktop layout ─────────────────────────────────────────────────────
    const stats = [
        { value: board.waiting.length, label: 'Waiting', sub: 'need approval or ID', cls: 'bg-amber-100 text-amber-800' },
        { value: board.counts.inside, label: 'Inside now', sub: 'checked in', cls: 'bg-[#E3EFEA] text-emerald-800' },
        { value: board.expected.length, label: 'Expected', sub: 'invited for today', cls: 'bg-[#EEF3F4] text-primary-dark' },
        { value: board.counts.checked_out, label: 'Checked out', sub: 'today', cls: 'bg-slate-100 text-slate-700' },
    ];

    return (
        <div className="space-y-5">
            <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1 min-w-[260px]">
                    <p className="text-xs font-bold uppercase tracking-[0.08em] text-secondary-dark">{today}</p>
                    <h2 className="font-display text-[28px] text-slate-900">Reception desk</h2>
                </div>
                <button onClick={load} aria-label="Refresh" className="w-11 h-11 rounded-2xl border border-slate-200 bg-white flex items-center justify-center"><RefreshCw className="w-4 h-4" /></button>
                <button onClick={() => setScanning(true)} className="min-h-[44px] flex items-center gap-2 rounded-2xl border border-slate-300 bg-white px-5 text-[15px] font-bold text-slate-900"><QrCode className="w-5 h-5" /> Scan pass</button>
                <button onClick={() => setWalkIn(true)} disabled={!settings}
                    className="min-h-[44px] flex items-center gap-2 rounded-2xl bg-primary-dark px-5 text-[15px] font-bold text-white shadow-[0_8px_20px_rgba(90,115,122,0.28)] disabled:opacity-50"><Plus className="w-5 h-5" /> New walk-in</button>
            </div>

            {alerts}

            <div className="grid grid-cols-4 gap-3.5">
                {stats.map(s => (
                    <div key={s.label} className="flex items-center gap-3.5 rounded-[20px] border border-slate-200 bg-white px-5 py-4">
                        <span className={`w-12 h-12 shrink-0 rounded-2xl font-display text-xl flex items-center justify-center ${s.cls}`}>{s.value}</span>
                        <span><span className="block text-[15px] font-bold text-slate-900">{s.label}</span><span className="text-sm text-slate-500">{s.sub}</span></span>
                    </div>
                ))}
            </div>

            {checkoutForm}

            <div className="grid grid-cols-3 gap-4 items-start">
                <section aria-labelledby="vms-col-wait" className="rounded-3xl border border-[#F3E2C0] bg-[#FFF8EB] p-4 space-y-3">
                    <h3 id="vms-col-wait" className="flex items-center gap-2.5 px-1 text-base text-slate-900"><span className="w-2.5 h-2.5 rounded-full bg-amber-600" /> Waiting at desk <span className="ml-auto text-sm font-bold text-amber-800">{board.waiting.length}</span></h3>
                    <ul className="space-y-3">{board.waiting.length ? board.waiting.map(v => waitingCard(v)) : empty('Nobody waiting.')}</ul>
                </section>
                <section aria-labelledby="vms-col-in" className="rounded-3xl border border-[#D6E6DF] bg-[#F2F7F5] p-4 space-y-2.5">
                    <h3 id="vms-col-in" className="flex items-center gap-2.5 px-1 text-base text-slate-900"><span className="w-2.5 h-2.5 rounded-full bg-emerald-600" /> Inside now <span className="ml-auto text-sm font-bold text-emerald-800">{board.inside.length}</span></h3>
                    <ul className="space-y-2.5">{board.inside.length ? board.inside.map(v => insideRow(v)) : empty('Nobody inside.')}</ul>
                </section>
                <section aria-labelledby="vms-col-exp" className="rounded-3xl border border-slate-200 bg-[#F4F6F9] p-4 space-y-2.5">
                    <h3 id="vms-col-exp" className="flex items-center gap-2.5 px-1 text-base text-slate-900"><span className="w-2.5 h-2.5 rounded-full bg-slate-500" /> Expected today <span className="ml-auto text-sm font-bold text-slate-600">{board.expected.length}</span></h3>
                    <ul className="space-y-2.5">{board.expected.length ? board.expected.map(x => expectedRow(x)) : empty('No invitations for today.')}</ul>
                </section>
            </div>
            <p className="text-xs text-slate-500">Today: {board.counts.today} visitors · {board.counts.checked_out} checked out</p>
            {modals}
        </div>
    );
}
