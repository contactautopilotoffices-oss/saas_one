'use client';

/**
 * What the desk sees after scanning a visitor pass: who it is, whether the pass can be
 * used right now, and one button to let them in. Too early / too late can be let in
 * with a written reason; every other problem cannot (the server checks again).
 */
import React from 'react';
import { CheckCircle2, AlertTriangle, XCircle, X, Loader2 } from 'lucide-react';
import { fmtTime } from './vmsApi';

export type PassCheck = {
    invitation: { id: string; visitor_name: string; company: string | null; host_name: string | null; expected_arrival_at: string | null; guest_count: number; otp_verified: boolean };
    can_admit: boolean;
    problem: string | null;
};

const PROBLEM: Record<string, string> = {
    too_early: 'Too early for this pass',
    too_late: 'The pass time has passed',
    already_used: 'This pass has already been used',
    invited: 'Visitor has not registered yet',
    registration_completed: 'Visitor has not finished registering',
    pending_approval: 'Waiting for the host to approve',
    cancelled: 'Cancelled by the host',
    rejected: 'This visit was not approved',
    expired: 'This pass has expired',
};

export default function VmsScanResult({ check, busy, onAdmit, onClose }: { check: PassCheck; busy: boolean; onAdmit: () => void; onClose: () => void }) {
    const inv = check.invitation;
    const soft = check.problem === 'too_early' || check.problem === 'too_late';
    const tone = !check.problem ? 'ok' : soft ? 'warn' : 'bad';
    const head = {
        ok: { Icon: CheckCircle2, ring: 'bg-emerald-600', text: 'text-emerald-800', label: 'Pass is valid' },
        warn: { Icon: AlertTriangle, ring: 'bg-amber-500', text: 'text-amber-800', label: PROBLEM[check.problem || ''] || 'Check this pass' },
        bad: { Icon: XCircle, ring: 'bg-rose-600', text: 'text-rose-800', label: PROBLEM[check.problem || ''] || 'This pass cannot be used' },
    }[tone];

    const facts = [
        ['Meeting', inv.host_name || '—'],
        ['Expected', fmtTime(inv.expected_arrival_at)],
        ['Company', inv.company || '—'],
        ['People on this pass', String(1 + (inv.guest_count || 0))],
    ];

    return (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="vms-scan-title">
            <div className="w-full sm:max-w-lg max-h-[95vh] overflow-y-auto bg-white rounded-t-[28px] sm:rounded-[28px] shadow-2xl p-6 sm:p-7 space-y-5">
                <div className="flex items-center gap-3">
                    <span className={`w-12 h-12 rounded-full ${head.ring} flex items-center justify-center shrink-0`}>
                        <head.Icon className="w-6 h-6 text-white" />
                    </span>
                    <div className="min-w-0">
                        <p className={`text-xs font-bold uppercase tracking-wider ${head.text}`}>{head.label}</p>
                        <h2 id="vms-scan-title" className="font-display text-2xl text-slate-900 truncate">{inv.visitor_name}</h2>
                    </div>
                    <button onClick={onClose} aria-label="Close" className="ml-auto w-11 h-11 shrink-0 rounded-xl border border-slate-200 flex items-center justify-center hover:bg-slate-50">
                        <X className="w-5 h-5 text-slate-600" />
                    </button>
                </div>

                <dl className="grid grid-cols-2 gap-3">
                    {facts.map(([k, v]) => (
                        <div key={k} className="rounded-2xl bg-slate-50 px-4 py-3">
                            <dt className="text-xs font-bold text-slate-500">{k}</dt>
                            <dd className="mt-0.5 text-[15px] font-bold text-slate-900 truncate">{v}</dd>
                        </div>
                    ))}
                </dl>

                <ul className="rounded-2xl border border-slate-200 divide-y divide-slate-100">
                    <li className="flex items-center gap-3 px-4 py-3 text-sm font-semibold">
                        <span className={`w-5 h-5 rounded-full text-[11px] font-bold text-white flex items-center justify-center ${inv.otp_verified ? 'bg-emerald-600' : 'bg-slate-400'}`}>{inv.otp_verified ? '✓' : '–'}</span>
                        Mobile verified <span className="ml-auto text-xs font-medium text-slate-500">{inv.otp_verified ? 'by code' : 'not checked'}</span>
                    </li>
                    <li className="flex items-center gap-3 px-4 py-3 text-sm font-semibold">
                        <span className={`w-5 h-5 rounded-full text-[11px] font-bold text-white flex items-center justify-center ${check.problem ? (soft ? 'bg-amber-500' : 'bg-rose-600') : 'bg-emerald-600'}`}>{check.problem ? '!' : '✓'}</span>
                        Pass can be used now <span className="ml-auto text-xs font-medium text-slate-500">{check.problem ? (PROBLEM[check.problem] || check.problem.replace(/_/g, ' ')) : 'yes'}</span>
                    </li>
                </ul>

                {soft && <p className="text-sm text-amber-800 bg-amber-50 rounded-2xl px-4 py-3">You can still let them in. You will be asked for a reason, which is saved on the visit.</p>}

                <div className="flex flex-wrap gap-3">
                    <button onClick={onAdmit} disabled={busy || (!!check.problem && !soft)}
                        className="flex-1 min-w-[200px] min-h-[52px] rounded-2xl bg-primary-dark text-white text-base font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                        {busy && <Loader2 className="w-4 h-4 animate-spin" />} {soft ? 'Let in anyway' : 'Let in'}
                    </button>
                    <button onClick={onClose} className="min-h-[52px] px-5 rounded-2xl border border-slate-200 bg-white text-[15px] font-bold text-slate-900">Not now</button>
                </div>
            </div>
        </div>
    );
}
