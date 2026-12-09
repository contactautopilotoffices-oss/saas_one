'use client';

/**
 * Reception walk-in: mobile first (finds returning visitors), then details, then
 * whatever this property requires (OTP / ID / photo). Missing steps can be overridden
 * by reception with a written reason, which is logged on the visit.
 */
import React, { useState } from 'react';
import { X, Loader2, Search, ShieldCheck, ScanLine, Camera, CheckCircle2, AlertTriangle } from 'lucide-react';
import { api, newIdempotencyKey, errorText } from './vmsApi';
import HostAutoComplete from './HostAutoComplete';
import CameraCapture from './CameraCapture';
import UniversalQRScannerModal, { type QRScanResult } from '@/frontend/components/shared/UniversalQRScannerModal';

export interface DeskSettings {
    otp: { when: string };
    photo: 'off' | 'optional' | 'required';
    id_verification: { mode: string; methods: string[] };
    categories: Array<{ key: string; label: string; id_required: boolean; host_approval: boolean; security_approval: boolean }>;
    approval: { host: string; security: string };
}

const ID_LABELS: Record<string, string> = {
    aadhaar_secure_qr: 'Aadhaar (scan QR)', driving_licence: 'Driving licence', pan: 'PAN', passport: 'Passport',
    voter_id: 'Voter ID', company_id: 'Company ID', other: 'Other',
};

type Lookup = { profile: null | { visitor_code: string; total_visits: number; needs_review: boolean; id_verification_status: string }; full_name: string | null; company: string | null; open_visit: null | { visitor_id: string }; otp_required: boolean; history: Array<{ property_name: string | null; checkin_time: string | null }> };

export default function VmsWalkIn({ propertyId, settings, onClose, onDone }: { propertyId: string; settings: DeskSettings; onClose: () => void; onDone: () => void }) {
    const [mobile, setMobile] = useState('');
    const [lookup, setLookup] = useState<Lookup | null>(null);
    const [form, setForm] = useState({ name: '', company: '', email: '', purpose: '', whom: '', category: settings.categories[0]?.key || 'visitor' });
    const [hostId, setHostId] = useState<string | null>(null);
    const [otp, setOtp] = useState<{ id: string; sentTo: string; code: string; verified: boolean; testCode?: string } | null>(null);
    const [idCheck, setIdCheck] = useState<{ id: string; label: string } | null>(null);
    const [idMethod, setIdMethod] = useState(settings.id_verification.methods[0] || 'other');
    const [idLast4, setIdLast4] = useState('');
    const [consent, setConsent] = useState(false);
    const [scanning, setScanning] = useState(false);
    const [camera, setCamera] = useState(false);
    const [photo, setPhoto] = useState<{ url: string; blob: Blob } | null>(null);
    const [override, setOverride] = useState('');
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const [done, setDone] = useState<{ visitor_id: string; code: string | null; needsApproval: boolean } | null>(null);
    const [key] = useState(newIdempotencyKey);

    const cat = settings.categories.find(c => c.key === form.category);
    const otpNeeded = !!lookup?.otp_required;
    const idNeeded = settings.id_verification.mode === 'required' || (settings.id_verification.mode === 'required_by_category' && !!cat?.id_required);
    const idOffered = settings.id_verification.mode !== 'off';
    const missing = [
        otpNeeded && !otp?.verified ? 'mobile code' : null,
        idNeeded && !idCheck ? 'ID check' : null,
        settings.photo === 'required' && !photo ? 'photo' : null,
    ].filter(Boolean) as string[];

    const run = async (fn: () => Promise<void>) => {
        setBusy(true); setErr('');
        try { await fn(); } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
    };

    const doLookup = () => run(async () => {
        const d = await api<Lookup>(`/api/vms/${propertyId}/lookup?mobile=${encodeURIComponent(mobile)}`);
        setLookup(d);
        setForm(f => ({ ...f, name: d.full_name || f.name, company: d.company || f.company }));
    });

    const sendOtp = (prefer?: 'email') => run(async () => {
        const d = await api(`/api/vms/${propertyId}/otp`, { body: { action: 'send', mobile, email: form.email || undefined, prefer } });
        setOtp({ id: d.challenge_id, sentTo: d.sent_to, code: '', verified: false, testCode: d.test_code });
    });
    const verifyOtp = () => run(async () => {
        if (!otp) return;
        await api(`/api/vms/${propertyId}/otp`, { body: { action: 'verify', mobile, challenge_id: otp.id, code: otp.code } });
        setOtp({ ...otp, verified: true });
    });

    const submitId = (qrText?: string) => run(async () => {
        if (!consent) throw new Error('Tick the consent box first.');
        const d = await api(`/api/vms/${propertyId}/id-verify`, {
            body: { mobile, name: form.name, method: idMethod, consent: true, qr_text: qrText, last4: idLast4 || undefined },
        });
        const label = `${d.result === 'verified' ? 'Verified' : d.result === 'failed' ? 'FAILED' : 'Sighted'} · ${ID_LABELS[idMethod] || idMethod}${d.masked_ref ? ` ${d.masked_ref}` : ''}${d.name_match && d.name_match !== 'not_checked' ? ` · name ${d.name_match}` : ''}`;
        if (d.result === 'failed') throw new Error(d.note || 'ID check failed.');
        setIdCheck({ id: d.id_verification_id, label });
        if (d.note) setErr(d.note);
    });

    const onScan = (r: QRScanResult) => {
        setScanning(false);
        const raw = 'raw' in r ? r.raw : r.value;
        void submitId(raw);
    };

    const submit = () => run(async () => {
        if (missing.length && override.trim().length < 4) throw new Error(`Still needed: ${missing.join(', ')}. Complete it or write a reason to override.`);
        const d = await api(`/api/vms/${propertyId}/walk-in`, {
            headers: { 'Idempotency-Key': key },
            body: {
                name: form.name, mobile, email: form.email || undefined, company: form.company || undefined,
                category: form.category, purpose: form.purpose || undefined, whom_to_meet: form.whom, host_id: hostId,
                otp_challenge_id: otp?.verified ? otp.id : undefined, id_verification_id: idCheck?.id,
                photo_will_upload: !!photo, override_reason: missing.length ? override : undefined,
            },
        });
        if (photo && d.visit?.visitor_id) {
            const fd = new FormData();
            fd.append('file', photo.blob, `${d.visit.visitor_id}.webp`);
            fd.append('visitor_id', d.visit.visitor_id);
            await fetch(`/api/vms/${propertyId}/photos`, { method: 'POST', body: fd }).catch(() => undefined);
        }
        setDone({ visitor_id: d.visit.visitor_id, code: d.checkout_code ?? null, needsApproval: !!d.needs_approval });
        onDone();
    });

    const input = 'w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-[15px] text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary/30';
    const label = 'flex flex-col gap-1.5 text-[13px] font-bold text-slate-600';
    const card = 'rounded-[20px] border border-slate-200 p-4 space-y-3';

    // Steps shown on the left rail; each one is done when its part of the form is.
    const steps: Array<{ label: string; note: string; done: boolean; show: boolean }> = [
        { label: 'Mobile number', note: lookup ? (lookup.profile ? 'Returning visitor found' : 'New visitor') : 'Finds returning visitors', done: !!lookup, show: true },
        { label: 'One-time code', note: otp?.verified ? 'Verified' : 'WhatsApp, email backup', done: !!otp?.verified, show: otpNeeded },
        { label: 'Details & ID', note: idNeeded ? 'ID needed for this type' : 'ID optional', done: !!form.name && !!form.whom && (!idNeeded || !!idCheck), show: true },
        { label: 'Photo', note: settings.photo === 'required' ? 'Needed' : 'Optional', done: !!photo, show: settings.photo !== 'off' },
        { label: 'Host & pass', note: 'Approval, then checkout code', done: !!done, show: true },
    ];
    const visibleSteps = steps.filter(s => s.show);
    const current = visibleSteps.findIndex(s => !s.done);
    const rules = [
        settings.otp.when === 'never' ? 'No mobile code' : 'Mobile code on WhatsApp, email backup',
        settings.photo === 'off' ? 'No photo' : settings.photo === 'required' ? 'Photo needed' : 'Photo optional',
        settings.id_verification.mode === 'off' ? 'No ID check' : settings.id_verification.mode === 'required' ? 'ID for everyone' : settings.id_verification.mode === 'required_by_category' ? 'ID for some visitor types' : 'ID optional',
        settings.approval.host === 'off' ? 'No host approval' : 'Host approves',
    ];

    return (
        <div className="fixed inset-0 z-50 bg-slate-900/55 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="New walk-in visitor">
            <div className="bg-white w-full sm:max-w-4xl max-h-[95vh] overflow-hidden rounded-t-[28px] sm:rounded-[28px] shadow-2xl flex flex-col md:flex-row">
                <aside className="hidden md:flex md:w-[260px] shrink-0 flex-col gap-5 bg-[#F4F7F8] p-6 overflow-y-auto">
                    <div>
                        <p className="text-xs font-bold uppercase tracking-[0.08em] text-secondary-dark">Reception desk</p>
                        <h2 className="font-display text-[22px] text-slate-900 mt-1">New walk-in</h2>
                    </div>
                    <ol className="space-y-1">
                        {visibleSteps.map((s, i) => {
                            const now = i === current;
                            return (
                                <li key={s.label} className={`flex items-center gap-3 rounded-2xl px-3 py-2.5 ${now ? 'bg-white' : ''}`} aria-current={now ? 'step' : undefined}>
                                    <span className={`w-7 h-7 shrink-0 rounded-full text-[13px] font-bold flex items-center justify-center ${s.done ? 'bg-emerald-600 text-white' : now ? 'bg-primary-dark text-white' : 'bg-slate-200 text-slate-600'}`}>{s.done ? '✓' : i + 1}</span>
                                    <span className="min-w-0">
                                        <span className={`block text-[15px] font-bold ${s.done || now ? 'text-slate-900' : 'text-slate-600'}`}>{s.label}</span>
                                        <span className="block text-xs text-slate-500">{s.note}</span>
                                    </span>
                                </li>
                            );
                        })}
                    </ol>
                    <div className="mt-auto rounded-2xl border border-slate-200 bg-white p-3.5 text-[13px] leading-relaxed text-slate-600">
                        <p className="text-sm font-bold text-slate-900 mb-1">Rules for this property</p>
                        {rules.join(' · ')}
                    </div>
                </aside>

                <section className="flex-1 min-w-0 overflow-y-auto p-6 sm:p-8 space-y-5">
                    <div className="flex items-center justify-between md:justify-end">
                        <h2 className="md:hidden font-display text-xl text-slate-900">New walk-in</h2>
                        <button onClick={onClose} aria-label="Close" className="w-11 h-11 rounded-xl border border-slate-200 flex items-center justify-center hover:bg-slate-50"><X className="w-5 h-5 text-slate-600" /></button>
                    </div>

                    {done ? (
                        <div className="text-center space-y-4 py-8">
                            <CheckCircle2 className="w-14 h-14 text-emerald-600 mx-auto" />
                            <p className="font-display text-2xl text-slate-900">{done.needsApproval ? 'Waiting for approval' : 'Checked in'}</p>
                            <p className="text-sm text-slate-500">Visitor {done.visitor_id}</p>
                            {done.needsApproval && <p className="text-sm text-slate-600">The host has been asked. Let the visitor in from the desk once approved.</p>}
                            {done.code && (
                                <div className="mx-auto max-w-xs rounded-2xl bg-[#F4F7F8] p-4">
                                    <p className="text-xs font-bold text-slate-500">Checkout code — tell the visitor</p>
                                    <p className="font-display text-3xl tracking-[0.12em] text-primary-dark mt-1">{done.code}</p>
                                </div>
                            )}
                            <button onClick={onClose} className="min-h-[48px] px-8 rounded-2xl bg-primary-dark text-white font-bold">Done</button>
                        </div>
                    ) : (
                        <>
                            <div className={label}>
                                <label htmlFor="wi-mobile">Mobile number</label>
                                <div className="flex gap-2">
                                    <input id="wi-mobile" inputMode="tel" value={mobile} onChange={e => { setMobile(e.target.value); setLookup(null); setOtp(null); }}
                                        onKeyDown={e => { if (e.key === 'Enter' && mobile.replace(/\D/g, '').length >= 10) void doLookup(); }}
                                        placeholder="98765 43210" className={input} />
                                    <button onClick={doLookup} disabled={busy || mobile.replace(/\D/g, '').length < 10}
                                        className="min-h-[44px] px-5 rounded-xl bg-slate-900 text-white text-sm font-bold flex items-center gap-1.5 disabled:opacity-50">
                                        {busy && !lookup ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />} Find
                                    </button>
                                </div>
                            </div>

                            {lookup && (
                                <>
                                    {lookup.open_visit && (
                                        <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">Already inside as {lookup.open_visit.visitor_id}. Check them out first.</p>
                                    )}
                                    {lookup.profile ? (
                                        <div className="flex items-center gap-3.5 rounded-[18px] border border-[#CFE3DA] bg-[#EEF5F2] px-4 py-3.5">
                                            <span className="w-11 h-11 shrink-0 rounded-2xl bg-white text-emerald-800 font-bold flex items-center justify-center">
                                                {(lookup.full_name || '?').split(/\s+/).slice(0, 2).map(p => p[0]?.toUpperCase()).join('')}
                                            </span>
                                            <div className="min-w-0">
                                                <p className="text-[15px] font-bold text-slate-900">Welcome back{lookup.full_name ? `, ${lookup.full_name}` : ''}</p>
                                                <p className="text-[13px] text-slate-600">{lookup.profile.visitor_code} · {lookup.profile.total_visits} earlier visit{lookup.profile.total_visits === 1 ? '' : 's'}
                                                    {lookup.profile.needs_review && <span className="text-amber-800"> · name differs from an earlier visit — check</span>}</p>
                                            </div>
                                        </div>
                                    ) : <p className="rounded-2xl bg-slate-50 px-4 py-3 text-sm text-slate-600">New visitor — fill in their details.</p>}

                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                                        <label className={label}>Full name<input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={input} /></label>
                                        <label className={label}>Company <input placeholder="Optional" value={form.company} onChange={e => setForm({ ...form, company: e.target.value })} className={input} /></label>
                                        <label className={label}>Email <input type="email" placeholder="Optional, used as code backup" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className={input} /></label>
                                        <label className={label}>Purpose <input placeholder="Optional" value={form.purpose} onChange={e => setForm({ ...form, purpose: e.target.value })} className={input} /></label>
                                    </div>

                                    <fieldset className="space-y-2">
                                        <legend className="text-[13px] font-bold text-slate-600 mb-2">Visitor type</legend>
                                        <div className="flex flex-wrap gap-2">
                                            {settings.categories.map(c => {
                                                const on = form.category === c.key;
                                                return (
                                                    <button key={c.key} type="button" aria-pressed={on} onClick={() => setForm({ ...form, category: c.key })}
                                                        className={`min-h-[40px] px-4 rounded-xl border text-sm font-bold ${on ? 'border-primary-dark bg-primary-dark text-white' : 'border-slate-200 bg-white text-slate-900 hover:bg-slate-50'}`}>{c.label}</button>
                                                );
                                            })}
                                        </div>
                                    </fieldset>

                                    <div className={label}>
                                        <span>Who are they meeting?</span>
                                        <HostAutoComplete propertyId={propertyId} value={form.whom} onChange={v => setForm(f => ({ ...f, whom: v }))} onSelectHostId={setHostId} />
                                    </div>

                                    {otpNeeded && (
                                        <div className={card}>
                                            <p className="font-display text-base text-slate-900 flex items-center gap-2"><ShieldCheck className="w-4 h-4 text-primary-dark" /> Mobile code
                                                {otp?.verified && <span className="text-sm font-bold text-emerald-700">· verified</span>}</p>
                                            {!otp ? (
                                                <button onClick={() => sendOtp()} disabled={busy} className="min-h-[44px] px-5 rounded-xl bg-primary-dark text-white text-sm font-bold">Send code on WhatsApp</button>
                                            ) : !otp.verified && (
                                                <>
                                                    <p className="text-[13px] text-slate-500">Sent to {otp.sentTo}.{otp.testCode && <span className="text-amber-800"> Test code: {otp.testCode}</span>}</p>
                                                    <div className="flex gap-2">
                                                        <input aria-label="Code" inputMode="numeric" maxLength={6} value={otp.code} onChange={e => setOtp({ ...otp, code: e.target.value.replace(/\D/g, '') })}
                                                            className={`${input} text-center font-display text-xl tracking-[0.4em]`} />
                                                        <button onClick={verifyOtp} disabled={busy || otp.code.length !== 6} className="min-h-[44px] px-5 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50">Verify</button>
                                                    </div>
                                                    <button onClick={() => sendOtp('email')} disabled={busy || !form.email} className="text-[13px] font-bold text-primary-dark disabled:text-slate-400">Send to email instead</button>
                                                </>
                                            )}
                                        </div>
                                    )}

                                    {idOffered && (
                                        <div className={card}>
                                            <div className="flex flex-wrap items-center gap-2.5">
                                                <p className="font-display text-base text-slate-900">ID check</p>
                                                <span className={`rounded-lg px-2 py-0.5 text-xs font-bold ${idNeeded ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>{idNeeded ? 'Needed for this visitor type' : 'Optional'}</span>
                                                {!idCheck && settings.id_verification.methods.length > 1 && (
                                                    <select aria-label="ID type" value={idMethod} onChange={e => setIdMethod(e.target.value)}
                                                        className="ml-auto min-h-[40px] rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700">
                                                        {settings.id_verification.methods.map(m => <option key={m} value={m}>{ID_LABELS[m] || m}</option>)}
                                                    </select>
                                                )}
                                            </div>
                                            {idCheck ? (
                                                <div className="flex items-center gap-3.5 rounded-2xl bg-[#F2F7F5] p-3.5">
                                                    <span className="w-11 h-11 shrink-0 rounded-full bg-emerald-600 flex items-center justify-center"><CheckCircle2 className="w-6 h-6 text-white" /></span>
                                                    <div>
                                                        <p className="text-[15px] font-bold text-slate-900">{idCheck.label}</p>
                                                        <p className="text-[13px] text-slate-600">Only the last 4 digits and the result are kept.</p>
                                                    </div>
                                                </div>
                                            ) : (
                                                <>
                                                    <label className="flex items-start gap-2.5 text-[13px] text-slate-600">
                                                        <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} className="mt-0.5 w-4 h-4 accent-[#5A737A]" />
                                                        The visitor agreed to an ID check. Only the last 4 digits and the result are kept.
                                                    </label>
                                                    {idMethod === 'aadhaar_secure_qr' ? (
                                                        <button onClick={() => setScanning(true)} disabled={!consent || busy}
                                                            className="min-h-[44px] px-5 rounded-xl border border-primary-light bg-[#F4F7F8] text-primary-dark text-sm font-bold flex items-center gap-2 disabled:opacity-50"><ScanLine className="w-4 h-4" /> Scan Aadhaar QR</button>
                                                    ) : (
                                                        <div className="flex gap-2">
                                                            <input aria-label="Last 4" placeholder="Last 4 characters (optional)" maxLength={4} value={idLast4} onChange={e => setIdLast4(e.target.value)} className={input} />
                                                            <button onClick={() => submitId()} disabled={!consent || busy} className="min-h-[44px] px-5 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50">ID seen</button>
                                                        </div>
                                                    )}
                                                </>
                                            )}
                                        </div>
                                    )}

                                    {settings.photo !== 'off' && (
                                        <div className={card}>
                                            <p className="font-display text-base text-slate-900">Photo <span className="text-sm font-semibold text-slate-500">{settings.photo === 'required' ? '· needed' : '· optional'}</span></p>
                                            {photo ? (
                                                <div className="flex items-center gap-3">
                                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                                    <img src={photo.url} alt="Visitor" className="w-24 h-24 rounded-2xl object-cover" />
                                                    <button onClick={() => { setPhoto(null); setCamera(true); }} className="text-[13px] font-bold text-primary-dark">Retake</button>
                                                </div>
                                            ) : camera ? (
                                                <CameraCapture onCapture={(url, blob) => { setPhoto({ url, blob }); setCamera(false); }} onCancel={() => setCamera(false)} />
                                            ) : (
                                                <button onClick={() => setCamera(true)} className="min-h-[44px] px-5 rounded-xl bg-slate-100 text-sm font-bold text-slate-800 flex items-center gap-2"><Camera className="w-4 h-4" /> Take photo</button>
                                            )}
                                        </div>
                                    )}

                                    {missing.length > 0 && (
                                        <div className="rounded-2xl bg-amber-50 p-4 space-y-2">
                                            <p className="text-[13px] font-bold text-amber-900 flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" /> Still needed: {missing.join(', ')}</p>
                                            <label className="flex flex-col gap-1.5 text-[13px] font-semibold text-amber-900">Desk override — saved with your name
                                                <input placeholder="Why are you letting them in without it?" value={override} onChange={e => setOverride(e.target.value)} className={input} />
                                            </label>
                                        </div>
                                    )}

                                    <div className="flex flex-wrap items-center gap-3 pt-1">
                                        <button onClick={onClose} className="min-h-[48px] px-5 rounded-2xl border border-slate-200 bg-white text-[15px] font-bold text-slate-900">Cancel</button>
                                        <button onClick={submit} disabled={busy || !form.name || !form.whom || !!lookup.open_visit}
                                            className="ml-auto min-h-[48px] px-7 rounded-2xl bg-primary-dark text-white text-[15px] font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                                            {busy && <Loader2 className="w-4 h-4 animate-spin" />} Check in
                                        </button>
                                    </div>
                                </>
                            )}
                            {err && <p role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-800">{err}</p>}
                        </>
                    )}
                </section>
            </div>
            {scanning && <UniversalQRScannerModal title="Scan the QR on the Aadhaar card" onResult={onScan} onClose={() => setScanning(false)} />}
        </div>
    );
}
