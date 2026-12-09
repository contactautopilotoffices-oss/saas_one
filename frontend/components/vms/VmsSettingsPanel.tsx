'use client';

/**
 * Property Settings → Visitor Management. Every switch here is also enforced by the
 * server; the organisation floor can still turn things off (shown in amber).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Save, AlertTriangle, Plus, Trash2, Tablet, CheckCircle2 } from 'lucide-react';
import { api, fmtTime, errorText, ApiError } from './vmsApi';

type Settings = {
    mode: 'SIMPLE' | 'SMART' | 'HYBRID';
    journeys: { walk_in: boolean; pre_registration: boolean; qr_pass: boolean; kiosk_self_checkin: boolean; returning_lookup: boolean };
    otp: { when: 'never' | 'new_visitors' | 'every_visit'; channels: Array<'whatsapp' | 'email'> };
    photo: 'off' | 'optional' | 'required';
    id_verification: { mode: 'off' | 'optional' | 'required_by_category' | 'required'; methods: string[] };
    face: { recognition: boolean; enrollment: boolean };
    approval: { host: 'off' | 'required' | 'by_category'; security: 'off' | 'required' | 'by_category'; pre_registration: 'auto' | 'host'; timeout_min: number };
    categories: Array<{ key: string; label: string; host_approval: boolean; security_approval: boolean; id_required: boolean }>;
    timing: { invite_expiry_hours: number; early_minutes: number; late_minutes: number; max_visit_hours: number };
    kiosk: { require_pairing: boolean };
    data: { retention_months: number; cross_property_lookup: boolean };
};
type Kiosk = { id: string; label: string; paired_at: string | null; last_seen_at: string | null; revoked_at: string | null; pairing_expires_at: string | null };

const ID_LABELS: Record<string, string> = {
    aadhaar_secure_qr: 'Aadhaar Secure QR (offline scan)', driving_licence: 'Driving licence', pan: 'PAN card',
    passport: 'Passport', voter_id: 'Voter ID', company_id: 'Company ID', other: 'Other photo ID',
};

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
    return (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-4 border-b border-slate-100 last:border-0">
            <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900">{title}</p>
                {hint && <p className="text-xs text-slate-500 mt-0.5">{hint}</p>}
            </div>
            <div className="shrink-0">{children}</div>
        </div>
    );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
    return (
        <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
            className={`relative w-11 h-6 rounded-full transition-colors ${on ? 'bg-emerald-500' : 'bg-slate-300'}`}>
            <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow transition-transform ${on ? 'translate-x-5' : ''}`} />
        </button>
    );
}

function Select<T extends string>({ value, options, onChange, label }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string }) {
    return (
        <select aria-label={label} value={value} onChange={e => onChange(e.target.value as T)}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700">
            {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
    );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="bg-white border border-slate-100 rounded-3xl p-6 shadow-sm">
            <h3 className="text-base font-black text-slate-900 mb-1">{title}</h3>
            {children}
        </section>
    );
}

export default function VmsSettingsPanel({ propertyId }: { propertyId: string }) {
    const [s, setS] = useState<Settings | null>(null);
    const [limited, setLimited] = useState<string[]>([]);
    const [channels, setChannels] = useState<{ whatsapp_otp: boolean; aadhaar_certificate: boolean } | null>(null);
    const [saving, setSaving] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const [kiosks, setKiosks] = useState<Kiosk[]>([]);
    const [pairing, setPairing] = useState<{ code: string; expires_at: string } | null>(null);
    const [kioskLabel, setKioskLabel] = useState('Reception tablet');

    const loadKiosks = useCallback(() => {
        api<{ kiosks: Kiosk[] }>(`/api/vms/${propertyId}/kiosks`).then(d => setKiosks(d.kiosks)).catch(() => setKiosks([]));
    }, [propertyId]);

    useEffect(() => {
        api(`/api/vms/${propertyId}/settings`).then(d => {
            setS(d.stored_settings ?? d.settings);
            setLimited(d.limited_by_org ?? []);
            setChannels(d.channels ?? null);
        }).catch(e => setMsg({ ok: false, text: e.message }));
        loadKiosks();
    }, [propertyId, loadKiosks]);

    if (!s) {
        return <div className="flex items-center gap-2 text-slate-500 p-8"><Loader2 className="w-4 h-4 animate-spin" /> Loading settings…</div>;
    }
    const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS(prev => prev ? { ...prev, [k]: v } : prev);

    const save = async () => {
        setSaving(true); setMsg(null);
        try {
            const d = await api(`/api/vms/${propertyId}/settings`, { method: 'PUT', body: { settings: s } });
            setLimited(d.limited_by_org ?? []);
            setMsg({ ok: true, text: 'Saved. New rules apply to the next check-in.' });
        } catch (e) {
            const issues = e instanceof ApiError && Array.isArray(e.data.issues) ? (e.data.issues as string[]) : [];
            setMsg({ ok: false, text: [errorText(e), ...issues].join(' · ') });
        } finally { setSaving(false); }
    };

    const newPairing = async () => {
        try {
            const d = await api(`/api/vms/${propertyId}/kiosks`, { body: { label: kioskLabel } });
            setPairing({ code: d.pairing_code, expires_at: d.expires_at });
            loadKiosks();
        } catch (e) { setMsg({ ok: false, text: errorText(e) }); }
    };
    const revoke = async (id: string) => {
        if (!window.confirm('Unpair this tablet? It will stop working at once.')) return;
        await api(`/api/vms/${propertyId}/kiosks?id=${id}`, { method: 'DELETE' }).catch(e => setMsg({ ok: false, text: e.message }));
        loadKiosks();
    };
    const kioskUrl = typeof window !== 'undefined' ? `${window.location.origin}/kiosk/${propertyId}?pair=1` : '';

    return (
        <div className="space-y-6 max-w-4xl">
            {limited.length > 0 && (
                <div className="flex gap-3 p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-sm">
                    <AlertTriangle className="w-5 h-5 shrink-0" />
                    <div>{limited.map(l => <p key={l}>{l}</p>)}</div>
                </div>
            )}

            <Section title="How visitors come in">
                <Row title="Walk-in check-in at reception"><Toggle label="Walk-in" on={s.journeys.walk_in} onChange={v => set('journeys', { ...s.journeys, walk_in: v })} /></Row>
                <Row title="Self check-in on the kiosk tablet"><Toggle label="Kiosk" on={s.journeys.kiosk_self_checkin} onChange={v => set('journeys', { ...s.journeys, kiosk_self_checkin: v })} /></Row>
                <Row title="Pre-registration (invite a visitor)" hint="Hosts send a link; the visitor registers and gets a QR pass.">
                    <Toggle label="Pre-registration" on={s.journeys.pre_registration} onChange={v => set('journeys', { ...s.journeys, pre_registration: v })} />
                </Row>
                <Row title="Find returning visitors by mobile" hint="Fills in their details; never lets them in on its own.">
                    <Toggle label="Returning lookup" on={s.journeys.returning_lookup} onChange={v => set('journeys', { ...s.journeys, returning_lookup: v })} />
                </Row>
            </Section>

            <Section title="Verification">
                <Row title="Mobile OTP" hint={channels && !channels.whatsapp_otp ? 'WhatsApp OTP template is not set up yet — codes will go by email only.' : 'WhatsApp first, email if WhatsApp fails.'}>
                    <Select label="OTP" value={s.otp.when} onChange={v => set('otp', { ...s.otp, when: v })}
                        options={[['never', 'Off'], ['new_visitors', 'New visitors only'], ['every_visit', 'Every visit']]} />
                </Row>
                <Row title="Send codes by">
                    <div className="flex gap-3">
                        {(['whatsapp', 'email'] as const).map(c => (
                            <label key={c} className="flex items-center gap-2 text-sm font-semibold text-slate-700 capitalize">
                                <input type="checkbox" checked={s.otp.channels.includes(c)}
                                    onChange={e => {
                                        const next = e.target.checked ? [...s.otp.channels, c] : s.otp.channels.filter(x => x !== c);
                                        if (next.length) set('otp', { ...s.otp, channels: next });
                                    }} /> {c === 'whatsapp' ? 'WhatsApp' : 'Email'}
                            </label>
                        ))}
                    </div>
                </Row>
                <Row title="Visitor photo">
                    <Select label="Photo" value={s.photo} onChange={v => set('photo', v)} options={[['off', 'Off'], ['optional', 'Optional'], ['required', 'Required']]} />
                </Row>
                <Row title="ID check" hint="Voluntary for the visitor unless you require it. Only the last 4 digits are kept.">
                    <Select label="ID check" value={s.id_verification.mode} onChange={v => set('id_verification', { ...s.id_verification, mode: v })}
                        options={[['off', 'Off'], ['optional', 'Optional'], ['required_by_category', 'Required for some visitor types'], ['required', 'Required for everyone']]} />
                </Row>
                {s.id_verification.mode !== 'off' && (
                    <div className="grid sm:grid-cols-2 gap-2 py-3">
                        {Object.entries(ID_LABELS).map(([k, l]) => (
                            <label key={k} className="flex items-center gap-2 text-sm text-slate-700">
                                <input type="checkbox" checked={s.id_verification.methods.includes(k)}
                                    onChange={e => {
                                        const next = e.target.checked ? [...s.id_verification.methods, k] : s.id_verification.methods.filter(x => x !== k);
                                        if (next.length) set('id_verification', { ...s.id_verification, methods: next });
                                    }} /> {l}
                            </label>
                        ))}
                        {s.id_verification.methods.includes('aadhaar_secure_qr') && channels && !channels.aadhaar_certificate && (
                            <p className="sm:col-span-2 text-xs text-amber-700">The UIDAI certificate is not installed yet, so Aadhaar scans are recorded as “sighted”, not “verified”.</p>
                        )}
                    </div>
                )}
            </Section>

            <Section title="Approval">
                <Row title="Host approval for walk-ins">
                    <Select label="Host approval" value={s.approval.host} onChange={v => set('approval', { ...s.approval, host: v })}
                        options={[['off', 'Off'], ['required', 'Always'], ['by_category', 'By visitor type']]} />
                </Row>
                <Row title="Security approval">
                    <Select label="Security approval" value={s.approval.security} onChange={v => set('approval', { ...s.approval, security: v })}
                        options={[['off', 'Off'], ['required', 'Always'], ['by_category', 'By visitor type']]} />
                </Row>
                <Row title="Invited visitors" hint="Whether the host must approve after the visitor registers.">
                    <Select label="Invite approval" value={s.approval.pre_registration} onChange={v => set('approval', { ...s.approval, pre_registration: v })}
                        options={[['host', 'Host approves'], ['auto', 'Pass issued at once']]} />
                </Row>
            </Section>

            <Section title="Visitor types">
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-xs text-slate-500">
                            <th className="py-2 pr-2">Name</th><th className="px-2">Host approval</th><th className="px-2">Security approval</th><th className="px-2">ID required</th><th />
                        </tr></thead>
                        <tbody>
                            {s.categories.map((c, i) => (
                                <tr key={i} className="border-t border-slate-100">
                                    <td className="py-2 pr-2">
                                        <input aria-label="Visitor type name" value={c.label} maxLength={40}
                                            onChange={e => {
                                                const label = e.target.value;
                                                const key = c.key || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
                                                set('categories', s.categories.map((x, j) => j === i ? { ...x, label, key } : x));
                                            }}
                                            className="w-full px-2 py-1.5 rounded-lg border border-slate-200" />
                                    </td>
                                    {(['host_approval', 'security_approval', 'id_required'] as const).map(f => (
                                        <td key={f} className="px-2 text-center">
                                            <input type="checkbox" aria-label={f} checked={c[f]}
                                                onChange={e => set('categories', s.categories.map((x, j) => j === i ? { ...x, [f]: e.target.checked } : x))} />
                                        </td>
                                    ))}
                                    <td className="text-right">
                                        {s.categories.length > 1 && (
                                            <button aria-label="Remove type" onClick={() => set('categories', s.categories.filter((_, j) => j !== i))}
                                                className="p-1.5 text-slate-400 hover:text-rose-600"><Trash2 className="w-4 h-4" /></button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <button onClick={() => set('categories', [...s.categories, { key: `type_${s.categories.length + 1}`, label: 'New type', host_approval: false, security_approval: false, id_required: false }])}
                    className="mt-3 flex items-center gap-1 text-sm font-bold text-primary"><Plus className="w-4 h-4" /> Add visitor type</button>
                <p className="text-xs text-slate-500 mt-2">“By visitor type” rules above use these ticks.</p>
            </Section>

            <Section title="Face recognition">
                <Row title="Mode" hint="Simple = no face at all. Face is opt-in per visitor and never lets anyone in on its own.">
                    <Select label="Mode" value={s.mode} onChange={v => set('mode', v)} options={[['SIMPLE', 'Simple (no face)'], ['HYBRID', 'Hybrid (face optional)'], ['SMART', 'Smart']]} />
                </Row>
                {s.mode !== 'SIMPLE' && (
                    <>
                        <Row title="Recognise returning visitors"><Toggle label="Recognition" on={s.face.recognition} onChange={v => set('face', { ...s.face, recognition: v })} /></Row>
                        <Row title="Offer enrolment (with consent)"><Toggle label="Enrolment" on={s.face.enrollment} onChange={v => set('face', { ...s.face, enrollment: v })} /></Row>
                    </>
                )}
            </Section>

            <Section title="Timing and data">
                <Row title="Invitation link valid for (hours)">
                    <input type="number" min={1} max={720} value={s.timing.invite_expiry_hours} aria-label="Invite expiry hours"
                        onChange={e => set('timing', { ...s.timing, invite_expiry_hours: Math.max(1, Number(e.target.value) || 1) })}
                        className="w-24 px-3 py-2 rounded-xl border border-slate-200 text-sm" />
                </Row>
                <Row title="Pass works from (minutes before arrival time)">
                    <input type="number" min={0} max={1440} value={s.timing.early_minutes} aria-label="Early minutes"
                        onChange={e => set('timing', { ...s.timing, early_minutes: Math.max(0, Number(e.target.value) || 0) })}
                        className="w-24 px-3 py-2 rounded-xl border border-slate-200 text-sm" />
                </Row>
                <Row title="Pass works until (minutes after arrival time)">
                    <input type="number" min={0} max={1440} value={s.timing.late_minutes} aria-label="Late minutes"
                        onChange={e => set('timing', { ...s.timing, late_minutes: Math.max(0, Number(e.target.value) || 0) })}
                        className="w-24 px-3 py-2 rounded-xl border border-slate-200 text-sm" />
                </Row>
                <Row title="Show visits from other properties of the organisation">
                    <Toggle label="Cross-property" on={s.data.cross_property_lookup} onChange={v => set('data', { ...s.data, cross_property_lookup: v })} />
                </Row>
            </Section>

            <Section title="Kiosk tablets">
                <Row title="Only paired tablets may use the kiosk" hint="Turn on after pairing your tablets. Unpaired screens then stop working.">
                    <Toggle label="Require pairing" on={s.kiosk.require_pairing} onChange={v => set('kiosk', { require_pairing: v })} />
                </Row>
                <div className="flex flex-col sm:flex-row gap-2 py-3">
                    <input value={kioskLabel} onChange={e => setKioskLabel(e.target.value)} maxLength={60} aria-label="Tablet name"
                        className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-sm" />
                    <button onClick={newPairing} className="flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-slate-900 text-white text-sm font-bold">
                        <Tablet className="w-4 h-4" /> Pair a tablet
                    </button>
                </div>
                {pairing && (
                    <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900">
                        <p>On the tablet, open <span className="font-mono break-all">{kioskUrl}</span> and enter:</p>
                        <p className="text-3xl font-black tracking-[0.3em] my-2">{pairing.code}</p>
                        <p className="text-xs">Valid until {fmtTime(pairing.expires_at)}. Shown only once.</p>
                    </div>
                )}
                <ul className="divide-y divide-slate-100 mt-2">
                    {kiosks.map(k => (
                        <li key={k.id} className="flex items-center justify-between py-3 text-sm">
                            <div>
                                <p className="font-bold text-slate-800">{k.label}</p>
                                <p className="text-xs text-slate-500">
                                    {k.revoked_at ? 'Unpaired' : k.paired_at ? `Paired · last seen ${fmtTime(k.last_seen_at)}` : 'Waiting for code'}
                                </p>
                            </div>
                            {!k.revoked_at && (
                                <button onClick={() => revoke(k.id)} className="text-xs font-bold text-rose-600">Unpair</button>
                            )}
                        </li>
                    ))}
                </ul>
            </Section>

            <div className="sticky bottom-4 flex items-center gap-3">
                <button onClick={save} disabled={saving}
                    className="flex items-center gap-2 px-6 py-3 rounded-2xl bg-primary text-white font-bold shadow-lg disabled:opacity-60">
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save settings
                </button>
                {msg && (
                    <p role="status" className={`text-sm font-semibold flex items-center gap-1 ${msg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {msg.ok && <CheckCircle2 className="w-4 h-4" />} {msg.text}
                    </p>
                )}
            </div>
        </div>
    );
}
