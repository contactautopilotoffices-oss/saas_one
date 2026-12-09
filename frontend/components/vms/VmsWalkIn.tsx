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

    const input = 'w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30';

    return (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-label="New walk-in visitor">
            <div className="bg-white w-full sm:max-w-lg max-h-[95vh] overflow-y-auto rounded-t-3xl sm:rounded-3xl p-6 space-y-5">
                <div className="flex items-center justify-between">
                    <h2 className="text-lg font-black text-slate-900">New walk-in</h2>
                    <button onClick={onClose} aria-label="Close" className="p-2 rounded-xl hover:bg-slate-100"><X className="w-5 h-5" /></button>
                </div>

                {done ? (
                    <div className="text-center space-y-3 py-6">
                        <CheckCircle2 className="w-12 h-12 text-emerald-500 mx-auto" />
                        <p className="text-lg font-black">{done.needsApproval ? 'Waiting for approval' : 'Checked in'} · {done.visitor_id}</p>
                        {done.needsApproval && <p className="text-sm text-slate-600">The host has been asked. Let the visitor in from the desk once approved.</p>}
                        {done.code && (
                            <div className="p-4 rounded-2xl bg-slate-50">
                                <p className="text-xs text-slate-500">Checkout code (tell the visitor)</p>
                                <p className="text-2xl font-black tracking-widest font-mono">{done.code}</p>
                            </div>
                        )}
                        <button onClick={onClose} className="px-5 py-2.5 rounded-xl bg-slate-900 text-white font-bold">Done</button>
                    </div>
                ) : (
                    <>
                        <div>
                            <label className="text-xs font-bold text-slate-500" htmlFor="wi-mobile">Mobile number</label>
                            <div className="flex gap-2 mt-1">
                                <input id="wi-mobile" inputMode="tel" value={mobile} onChange={e => { setMobile(e.target.value); setLookup(null); setOtp(null); }}
                                    placeholder="98765 43210" className={input} />
                                <button onClick={doLookup} disabled={busy || mobile.replace(/\D/g, '').length < 10}
                                    className="px-4 rounded-xl bg-slate-900 text-white text-sm font-bold flex items-center gap-1 disabled:opacity-50">
                                    <Search className="w-4 h-4" /> Next
                                </button>
                            </div>
                        </div>

                        {lookup && (
                            <>
                                {lookup.open_visit && (
                                    <p className="p-3 rounded-xl bg-amber-50 text-amber-900 text-sm">Already inside as {lookup.open_visit.visitor_id}. Check them out first.</p>
                                )}
                                {lookup.profile ? (
                                    <p className="text-xs text-slate-600 p-3 rounded-xl bg-slate-50">
                                        Returning visitor {lookup.profile.visitor_code} · {lookup.profile.total_visits} visit(s)
                                        {lookup.profile.needs_review && <span className="text-amber-700"> · name differs from an earlier visit — check</span>}
                                    </p>
                                ) : <p className="text-xs text-slate-500">New visitor.</p>}

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <input aria-label="Name" placeholder="Full name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={input} />
                                    <input aria-label="Company" placeholder="Company (optional)" value={form.company} onChange={e => setForm({ ...form, company: e.target.value })} className={input} />
                                    <input aria-label="Email" type="email" placeholder="Email (optional)" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className={input} />
                                    <select aria-label="Visitor type" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} className={input}>
                                        {settings.categories.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                                    </select>
                                </div>
                                <HostAutoComplete propertyId={propertyId} value={form.whom} onChange={v => setForm(f => ({ ...f, whom: v }))} onSelectHostId={setHostId} />
                                <input aria-label="Purpose" placeholder="Purpose (optional)" value={form.purpose} onChange={e => setForm({ ...form, purpose: e.target.value })} className={input} />

                                {otpNeeded && (
                                    <div className="p-4 rounded-2xl border border-slate-200 space-y-2">
                                        <p className="text-sm font-bold flex items-center gap-2"><ShieldCheck className="w-4 h-4" /> Mobile code {otp?.verified && <span className="text-emerald-600">· verified</span>}</p>
                                        {!otp ? (
                                            <button onClick={() => sendOtp()} disabled={busy} className="px-4 py-2 rounded-xl bg-primary text-white text-sm font-bold">Send code</button>
                                        ) : !otp.verified && (
                                            <>
                                                <p className="text-xs text-slate-500">Sent to {otp.sentTo}.{otp.testCode && <span className="text-amber-700"> Test code: {otp.testCode}</span>}</p>
                                                <div className="flex gap-2">
                                                    <input aria-label="Code" inputMode="numeric" maxLength={6} value={otp.code} onChange={e => setOtp({ ...otp, code: e.target.value.replace(/\D/g, '') })} className={input} />
                                                    <button onClick={verifyOtp} disabled={busy || otp.code.length !== 6} className="px-4 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50">Verify</button>
                                                </div>
                                                <button onClick={() => sendOtp('email')} disabled={busy || !form.email} className="text-xs font-bold text-primary disabled:text-slate-400">Send to email instead</button>
                                            </>
                                        )}
                                    </div>
                                )}

                                {idOffered && (
                                    <div className="p-4 rounded-2xl border border-slate-200 space-y-2">
                                        <p className="text-sm font-bold">ID check {idNeeded ? '(required)' : '(optional)'}</p>
                                        {idCheck ? <p className="text-sm text-emerald-700">{idCheck.label}</p> : (
                                            <>
                                                <select aria-label="ID type" value={idMethod} onChange={e => setIdMethod(e.target.value)} className={input}>
                                                    {settings.id_verification.methods.map(m => <option key={m} value={m}>{ID_LABELS[m] || m}</option>)}
                                                </select>
                                                <label className="flex items-start gap-2 text-xs text-slate-600">
                                                    <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
                                                    The visitor agreed to an ID check. Only the last 4 digits and the result are kept.
                                                </label>
                                                {idMethod === 'aadhaar_secure_qr' ? (
                                                    <button onClick={() => setScanning(true)} disabled={!consent || busy}
                                                        className="px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-bold flex items-center gap-2 disabled:opacity-50"><ScanLine className="w-4 h-4" /> Scan Aadhaar QR</button>
                                                ) : (
                                                    <div className="flex gap-2">
                                                        <input aria-label="Last 4" placeholder="Last 4 characters (optional)" maxLength={4} value={idLast4} onChange={e => setIdLast4(e.target.value)} className={input} />
                                                        <button onClick={() => submitId()} disabled={!consent || busy} className="px-4 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50">Seen</button>
                                                    </div>
                                                )}
                                            </>
                                        )}
                                    </div>
                                )}

                                {settings.photo !== 'off' && (
                                    <div className="p-4 rounded-2xl border border-slate-200 space-y-2">
                                        <p className="text-sm font-bold">Photo {settings.photo === 'required' ? '(required)' : '(optional)'}</p>
                                        {photo ? (
                                            // eslint-disable-next-line @next/next/no-img-element
                                            <img src={photo.url} alt="Visitor" className="w-24 h-24 rounded-xl object-cover" />
                                        ) : camera ? (
                                            <CameraCapture onCapture={(url, blob) => { setPhoto({ url, blob }); setCamera(false); }} onCancel={() => setCamera(false)} />
                                        ) : (
                                            <button onClick={() => setCamera(true)} className="px-4 py-2 rounded-xl bg-slate-100 text-sm font-bold flex items-center gap-2"><Camera className="w-4 h-4" /> Take photo</button>
                                        )}
                                    </div>
                                )}

                                {missing.length > 0 && (
                                    <div className="space-y-1">
                                        <p className="text-xs text-amber-700 flex items-center gap-1"><AlertTriangle className="w-3.5 h-3.5" /> Still needed: {missing.join(', ')}</p>
                                        <input aria-label="Override reason" placeholder="Or write why you are letting them in without it" value={override} onChange={e => setOverride(e.target.value)} className={input} />
                                    </div>
                                )}

                                <button onClick={submit} disabled={busy || !form.name || !form.whom || !!lookup.open_visit}
                                    className="w-full py-3 rounded-2xl bg-emerald-600 text-white font-black flex items-center justify-center gap-2 disabled:opacity-50">
                                    {busy && <Loader2 className="w-4 h-4 animate-spin" />} Check in
                                </button>
                            </>
                        )}
                        {err && <p role="alert" className="text-sm text-rose-700">{err}</p>}
                    </>
                )}
            </div>
            {scanning && <UniversalQRScannerModal title="Scan the QR on the Aadhaar card" onResult={onScan} onClose={() => setScanning(false)} />}
        </div>
    );
}
