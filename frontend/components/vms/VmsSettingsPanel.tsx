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
    aadhaar_secure_qr: 'Aadhaar QR (offline scan)', driving_licence: 'Driving licence', pan: 'PAN card',
    passport: 'Passport', voter_id: 'Voter ID', company_id: 'Company ID', other: 'Other photo ID',
};

const MODES: Array<{ key: Settings['mode']; name: string; text: string }> = [
    { key: 'SIMPLE', name: 'Simple', text: 'No face recognition. The checks below decide who gets in.' },
    { key: 'HYBRID', name: 'Hybrid', text: 'Face match offered to returning visitors who agree. Optional.' },
    { key: 'SMART', name: 'Smart', text: 'Face match used where visitors have enrolled. Never lets anyone in on its own.' },
];

function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
    return (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3.5 border-t border-slate-100 first:border-t-0">
            <div className="min-w-0">
                <p className="text-[15px] font-bold text-slate-900">{title}</p>
                {hint && <p className="text-[13px] text-slate-500 mt-0.5">{hint}</p>}
            </div>
            <div className="shrink-0">{children}</div>
        </div>
    );
}

function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
    return (
        <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
            className={`relative w-[46px] h-7 rounded-full transition-colors ${on ? 'bg-primary-dark' : 'bg-slate-200'}`}>
            <span className={`absolute top-[3px] left-[3px] w-[22px] h-[22px] bg-white rounded-full shadow transition-transform ${on ? 'translate-x-[18px]' : ''}`} />
        </button>
    );
}

function Select<T extends string>({ value, options, onChange, label }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; label: string }) {
    return (
        <select aria-label={label} value={value} onChange={e => onChange(e.target.value as T)}
            className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-800">
            {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
    );
}

function Section({ title, hint, children, className = '' }: { title: string; hint?: string; children: React.ReactNode; className?: string }) {
    return (
        <section className={`bg-white border border-slate-200 rounded-3xl p-5 sm:p-6 ${className}`}>
            <h3 className="font-display text-lg text-slate-900">{title}</h3>
            {hint && <p className="text-sm text-slate-600 mt-0.5">{hint}</p>}
            <div className="mt-3">{children}</div>
        </section>
    );
}

const numInput = 'w-24 min-h-[40px] px-3 rounded-xl border border-slate-200 text-sm';

export default function VmsSettingsPanel({ propertyId }: { propertyId: string }) {
    const [s, setS] = useState<Settings | null>(null);
    const [limited, setLimited] = useState<string[]>([]);
    const [channels, setChannels] = useState<{ whatsapp_otp: boolean; aadhaar_certificate: boolean } | null>(null);
    const [saving, setSaving] = useState(false);
    const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
    const [kiosks, setKiosks] = useState<Kiosk[]>([]);
    const [pairing, setPairing] = useState<{ code: string; expires_at: string } | null>(null);
    const [kioskLabel, setKioskLabel] = useState('Entrance tablet');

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
        if (!window.confirm('Remove this tablet? It will stop working at once.')) return;
        await api(`/api/vms/${propertyId}/kiosks?id=${id}`, { method: 'DELETE' }).catch(e => setMsg({ ok: false, text: e.message }));
        loadKiosks();
    };
    const kioskUrl = typeof window !== 'undefined' ? `${window.location.origin}/kiosk/${propertyId}?pair=1` : '';
    const activeTablets = kiosks.filter(k => !k.revoked_at);

    return (
        <div className="space-y-5 max-w-6xl">
            <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1 min-w-[240px]">
                    <p className="text-xs font-bold uppercase tracking-[0.08em] text-secondary-dark">This property only</p>
                    <h2 className="font-display text-[28px] text-slate-900">Visitor settings</h2>
                </div>
                <p className="text-[13px] text-slate-500">Rules set by your organisation can&apos;t be loosened here.</p>
            </div>

            {limited.length > 0 && (
                <div className="flex gap-3 p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-sm">
                    <AlertTriangle className="w-5 h-5 shrink-0" />
                    <div>{limited.map(l => <p key={l}>{l}</p>)}</div>
                </div>
            )}

            <Section title="Face recognition" hint="Face is opt-in per visitor and never lets anyone in on its own.">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {MODES.map(m => {
                        const on = s.mode === m.key;
                        return (
                            <button key={m.key} type="button" aria-pressed={on} onClick={() => set('mode', m.key)}
                                className={`text-left rounded-[18px] border-2 p-4 ${on ? 'border-primary-dark bg-[#F4F7F8]' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                                <span className="block font-display text-base text-slate-900">{m.name}</span>
                                <span className="block text-[13px] leading-relaxed text-slate-600 mt-1">{m.text}</span>
                            </button>
                        );
                    })}
                </div>
                {s.mode !== 'SIMPLE' && (
                    <div className="mt-3">
                        <Row title="Recognise returning visitors"><Toggle label="Recognition" on={s.face.recognition} onChange={v => set('face', { ...s.face, recognition: v })} /></Row>
                        <Row title="Offer enrolment (with consent)"><Toggle label="Enrolment" on={s.face.enrollment} onChange={v => set('face', { ...s.face, enrollment: v })} /></Row>
                    </div>
                )}
            </Section>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <Section title="Ways in">
                    <Row title="Walk-ins at the desk" hint="Reception or security adds the visitor.">
                        <Toggle label="Walk-in" on={s.journeys.walk_in} onChange={v => set('journeys', { ...s.journeys, walk_in: v })} />
                    </Row>
                    <Row title="Invitations" hint="Host sends a link; the visitor registers and gets a QR pass.">
                        <Toggle label="Pre-registration" on={s.journeys.pre_registration} onChange={v => set('journeys', { ...s.journeys, pre_registration: v })} />
                    </Row>
                    <Row title="Returning visitors" hint="Details filled in from their last visit. Never lets them in on its own.">
                        <Toggle label="Returning lookup" on={s.journeys.returning_lookup} onChange={v => set('journeys', { ...s.journeys, returning_lookup: v })} />
                    </Row>
                    <Row title="Self check-in on the entrance tablet" hint="Off when a guard runs the desk on the tablet.">
                        <Toggle label="Self check-in" on={s.journeys.kiosk_self_checkin} onChange={v => set('journeys', { ...s.journeys, kiosk_self_checkin: v })} />
                    </Row>
                </Section>

                <Section title="Checks at the door">
                    <Row title="Mobile code (OTP)" hint={channels && !channels.whatsapp_otp ? 'WhatsApp template not set up yet — codes go by email only.' : 'WhatsApp first, email if WhatsApp fails.'}>
                        <Select label="OTP" value={s.otp.when} onChange={v => set('otp', { ...s.otp, when: v })}
                            options={[['never', 'Off'], ['new_visitors', 'New visitors only'], ['every_visit', 'Every visit']]} />
                    </Row>
                    <Row title="Send codes by">
                        <div className="flex gap-4">
                            {(['whatsapp', 'email'] as const).map(c => (
                                <label key={c} className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                                    <input type="checkbox" className="w-4 h-4 accent-[#5A737A]" checked={s.otp.channels.includes(c)}
                                        onChange={e => {
                                            const next = e.target.checked ? [...s.otp.channels, c] : s.otp.channels.filter(x => x !== c);
                                            if (next.length) set('otp', { ...s.otp, channels: next });
                                        }} /> {c === 'whatsapp' ? 'WhatsApp' : 'Email'}
                                </label>
                            ))}
                        </div>
                    </Row>
                    <Row title="Photo" hint="Taken at the desk or on the tablet.">
                        <Select label="Photo" value={s.photo} onChange={v => set('photo', v)} options={[['off', 'Off'], ['optional', 'Optional'], ['required', 'Needed']]} />
                    </Row>
                    <Row title="ID check" hint="Voluntary unless you require it. Only the last 4 digits are kept.">
                        <Select label="ID check" value={s.id_verification.mode} onChange={v => set('id_verification', { ...s.id_verification, mode: v })}
                            options={[['off', 'Off'], ['optional', 'Optional'], ['required_by_category', 'By visitor type'], ['required', 'Everyone']]} />
                    </Row>
                    {s.id_verification.mode !== 'off' && (
                        <div className="pt-3 border-t border-slate-100">
                            <p className="text-[13px] font-bold text-slate-600 mb-2">ID types the desk accepts</p>
                            <div className="flex flex-wrap gap-2">
                                {Object.entries(ID_LABELS).map(([k, l]) => {
                                    const on = s.id_verification.methods.includes(k);
                                    return (
                                        <button key={k} type="button" aria-pressed={on}
                                            onClick={() => {
                                                const next = on ? s.id_verification.methods.filter(x => x !== k) : [...s.id_verification.methods, k];
                                                if (next.length) set('id_verification', { ...s.id_verification, methods: next });
                                            }}
                                            className={`min-h-[36px] px-3 rounded-xl border text-[13px] font-bold ${on ? 'border-primary-dark bg-[#EEF3F4] text-primary-dark' : 'border-slate-200 bg-white text-slate-500'}`}>{l}</button>
                                    );
                                })}
                            </div>
                            {s.id_verification.methods.includes('aadhaar_secure_qr') && channels && !channels.aadhaar_certificate && (
                                <p className="mt-2 text-[13px] text-amber-800">The UIDAI certificate is not installed yet, so Aadhaar scans are recorded as “sighted”, not “verified”.</p>
                            )}
                        </div>
                    )}
                </Section>
            </div>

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

            <Section title="Visitor types" hint="What each type needs before they are let in. “By visitor type” above uses these ticks.">
                <div className="overflow-x-auto">
                    <table className="w-full min-w-[560px] text-sm">
                        <thead><tr className="text-left text-xs uppercase tracking-wider text-slate-500">
                            <th className="py-2.5 pr-2 font-bold">Type</th>
                            <th className="px-2 font-bold text-center">Host approves</th>
                            <th className="px-2 font-bold text-center">Security approves</th>
                            <th className="px-2 font-bold text-center">ID needed</th>
                            <th />
                        </tr></thead>
                        <tbody>
                            {s.categories.map((c, i) => (
                                <tr key={i} className="border-t border-slate-100">
                                    <td className="py-2.5 pr-2">
                                        <input aria-label="Visitor type name" value={c.label} maxLength={40}
                                            onChange={e => {
                                                const label = e.target.value;
                                                const key = c.key || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
                                                set('categories', s.categories.map((x, j) => j === i ? { ...x, label, key } : x));
                                            }}
                                            className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 font-bold text-slate-900" />
                                    </td>
                                    {(['host_approval', 'security_approval', 'id_required'] as const).map(f => (
                                        <td key={f} className="px-2 text-center">
                                            <Toggle label={`${c.label}: ${f.replace('_', ' ')}`} on={c[f]}
                                                onChange={v => set('categories', s.categories.map((x, j) => j === i ? { ...x, [f]: v } : x))} />
                                        </td>
                                    ))}
                                    <td className="text-right">
                                        {s.categories.length > 1 && (
                                            <button aria-label={`Remove ${c.label}`} onClick={() => set('categories', s.categories.filter((_, j) => j !== i))}
                                                className="w-10 h-10 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 flex items-center justify-center"><Trash2 className="w-4 h-4" /></button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <button onClick={() => set('categories', [...s.categories, { key: `type_${s.categories.length + 1}`, label: 'New type', host_approval: false, security_approval: false, id_required: false }])}
                    className="mt-3 min-h-[40px] px-3.5 rounded-xl border border-slate-200 flex items-center gap-1.5 text-sm font-bold text-slate-900"><Plus className="w-4 h-4" /> Add type</button>
            </Section>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <Section title="Entrance tablet" hint="The tablet at the gate. A guard can sign in on it, or visitors can check themselves in.">
                    <ul className="space-y-2">
                        {activeTablets.length === 0 && <li className="text-sm text-slate-500">No tablet set up yet.</li>}
                        {activeTablets.map(k => (
                            <li key={k.id} className="flex items-center gap-3 rounded-2xl bg-slate-50 px-4 py-3">
                                <span className={`w-2.5 h-2.5 rounded-full ${k.paired_at ? 'bg-emerald-600' : 'bg-amber-500'}`} />
                                <div className="min-w-0 flex-1">
                                    <p className="text-[15px] font-bold text-slate-900">{k.label}</p>
                                    <p className="text-[13px] text-slate-500">{k.paired_at ? `Set up · last seen ${fmtTime(k.last_seen_at)}` : 'Waiting for the code'}</p>
                                </div>
                                <button onClick={() => revoke(k.id)} className="min-h-[36px] px-3 rounded-xl border border-slate-200 bg-white text-[13px] font-bold text-rose-700">Remove</button>
                            </li>
                        ))}
                    </ul>
                    <div className="flex flex-col sm:flex-row gap-2 pt-3">
                        <input value={kioskLabel} onChange={e => setKioskLabel(e.target.value)} maxLength={60} aria-label="Tablet name"
                            className="flex-1 min-h-[44px] px-3.5 rounded-xl border border-slate-200 text-sm" />
                        <button onClick={newPairing} className="min-h-[44px] flex items-center justify-center gap-2 px-4 rounded-xl bg-slate-900 text-white text-sm font-bold">
                            <Tablet className="w-4 h-4" /> Set up a new tablet
                        </button>
                    </div>
                    {pairing && (
                        <div className="mt-3 p-4 rounded-2xl bg-[#F2F7F5] border border-[#CFE3DA] text-sm text-slate-800">
                            <p>On the tablet, open <span className="font-mono break-all">{kioskUrl}</span> and type:</p>
                            <p className="font-display text-3xl tracking-[0.3em] text-primary-dark my-2">{pairing.code}</p>
                            <p className="text-[13px] text-slate-600">Works until {fmtTime(pairing.expires_at)}. Shown only once.</p>
                        </div>
                    )}
                    <div className="mt-2">
                        <Row title="Only the set-up tablet can check visitors in" hint="Turn on after setting up the tablet. Other screens then stop working.">
                            <Toggle label="Require set-up tablet" on={s.kiosk.require_pairing} onChange={v => set('kiosk', { require_pairing: v })} />
                        </Row>
                    </div>
                </Section>

                <Section title="Timing and data">
                    <Row title="Invitation link valid for" hint="Hours">
                        <input type="number" min={1} max={720} value={s.timing.invite_expiry_hours} aria-label="Invite expiry hours"
                            onChange={e => set('timing', { ...s.timing, invite_expiry_hours: Math.max(1, Number(e.target.value) || 1) })} className={numInput} />
                    </Row>
                    <Row title="Pass works from" hint="Minutes before the arrival time">
                        <input type="number" min={0} max={1440} value={s.timing.early_minutes} aria-label="Early minutes"
                            onChange={e => set('timing', { ...s.timing, early_minutes: Math.max(0, Number(e.target.value) || 0) })} className={numInput} />
                    </Row>
                    <Row title="Pass works until" hint="Minutes after the arrival time">
                        <input type="number" min={0} max={1440} value={s.timing.late_minutes} aria-label="Late minutes"
                            onChange={e => set('timing', { ...s.timing, late_minutes: Math.max(0, Number(e.target.value) || 0) })} className={numInput} />
                    </Row>
                    <Row title="Show visits from the organisation's other properties">
                        <Toggle label="Cross-property" on={s.data.cross_property_lookup} onChange={v => set('data', { ...s.data, cross_property_lookup: v })} />
                    </Row>
                </Section>
            </div>

            <div className="sticky bottom-4 flex flex-wrap items-center justify-end gap-3 rounded-2xl bg-white/90 backdrop-blur border border-slate-200 p-3">
                {msg && (
                    <p role="status" className={`mr-auto text-sm font-semibold flex items-center gap-1.5 ${msg.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {msg.ok && <CheckCircle2 className="w-4 h-4" />} {msg.text}
                    </p>
                )}
                <button onClick={save} disabled={saving}
                    className="min-h-[46px] flex items-center gap-2 px-6 rounded-2xl bg-primary-dark text-white text-[15px] font-bold disabled:opacity-60">
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save changes
                </button>
            </div>
        </div>
    );
}
