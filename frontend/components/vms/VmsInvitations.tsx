'use client';

/**
 * Invitations: hosts (tenants, employees) invite visitors; reception sees all of them.
 * Registering never checks a visitor in — reception scans the pass on the day.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Loader2, Send, Check, X as XIcon, Ban, Copy } from 'lucide-react';
import { api, fmtDate, fmtTime, STATE_LABEL, errorText } from './vmsApi';

type Inv = { id: string; visitor_name: string; mobile_e164: string; company: string | null; visit_date: string; expected_arrival_at: string | null; state: string; approval_status: string; guest_count: number };
type Cat = { key: string; label: string };

const todayStr = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

export default function VmsInvitations({ propertyId, isStaff }: { propertyId: string; isStaff: boolean }) {
    const [rows, setRows] = useState<Inv[] | null>(null);
    const [cats, setCats] = useState<Cat[]>([]);
    const [enabled, setEnabled] = useState(true);
    const [open, setOpen] = useState(false);
    const [form, setForm] = useState({ visitor_name: '', mobile: '', email: '', company: '', purpose: '', category: 'visitor', visit_date: todayStr(), time: '', guests: '' });
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const [link, setLink] = useState<{ url: string; sent: { whatsapp: boolean; email: boolean } } | null>(null);
    const [scope, setScope] = useState<'mine' | 'all'>(isStaff ? 'all' : 'mine');

    const load = useCallback(() => {
        api<{ invitations: Inv[] }>(`/api/vms/${propertyId}/invitations?scope=${scope}`).then(d => setRows(d.invitations)).catch(e => { setErr(e.message); setRows([]); });
    }, [propertyId, scope]);

    useEffect(() => {
        api(`/api/vms/${propertyId}/settings`).then(d => {
            setCats(d.settings.categories);
            setEnabled(!!d.settings.journeys.pre_registration);
            setForm(f => ({ ...f, category: d.settings.categories[0]?.key || 'visitor' }));
        }).catch(() => undefined);
        load();
    }, [propertyId, load]);

    const create = async () => {
        setBusy(true); setErr('');
        try {
            const arrival = form.time ? new Date(`${form.visit_date}T${form.time}:00+05:30`).toISOString() : undefined;
            const guests = form.guests.split(',').map(s => s.trim()).filter(Boolean).map(name => ({ name }));
            const d = await api(`/api/vms/${propertyId}/invitations`, {
                body: { visitor_name: form.visitor_name, mobile: form.mobile, email: form.email || undefined, company: form.company || undefined,
                    purpose: form.purpose || undefined, category: form.category, visit_date: form.visit_date, expected_arrival_at: arrival, guests },
            });
            setLink({ url: d.register_url, sent: d.sent });
            setOpen(false);
            setForm(f => ({ ...f, visitor_name: '', mobile: '', email: '', company: '', purpose: '', guests: '' }));
            load();
        } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
    };

    const act = async (id: string, action: string) => {
        let reason: string | undefined;
        if (action === 'reject' || action === 'cancel') {
            reason = window.prompt(action === 'reject' ? 'Reason for rejecting (sent to the visitor, optional)' : 'Reason for cancelling (optional)') ?? undefined;
            if (reason === undefined) return;
        }
        setErr('');
        try {
            const d = await api(`/api/vms/${propertyId}/invitations/${id}`, { method: 'PATCH', body: { action, reason } });
            if (d.register_url) setLink({ url: d.register_url, sent: d.sent });
            load();
        } catch (e) { setErr(errorText(e)); }
    };

    const input = 'w-full px-3 py-2.5 rounded-xl border border-slate-200 text-sm';

    if (!enabled && !isStaff) return <p className="text-sm text-slate-500 p-6">Inviting visitors is not switched on for this property.</p>;

    return (
        <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => setOpen(o => !o)} disabled={!enabled}
                    className="flex items-center gap-2 px-5 py-3 rounded-2xl bg-primary text-white font-bold disabled:opacity-50"><Plus className="w-5 h-5" /> Invite a visitor</button>
                {!enabled && <p className="text-xs text-amber-700">Pre-registration is off in Settings.</p>}
                {isStaff && (
                    <select aria-label="Show" value={scope} onChange={e => setScope(e.target.value as 'mine' | 'all')} className="ml-auto px-3 py-2 rounded-xl border border-slate-200 text-sm">
                        <option value="all">All invitations</option><option value="mine">Mine</option>
                    </select>
                )}
            </div>

            {link && (
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 space-y-1">
                    <p>Invitation sent{link.sent.whatsapp ? ' on WhatsApp' : ''}{link.sent.email ? `${link.sent.whatsapp ? ' and' : ''} by email` : ''}.
                        {!link.sent.whatsapp && !link.sent.email && ' Nothing could be sent automatically — share this link with the visitor:'}</p>
                    <div className="flex items-center gap-2">
                        <code className="text-xs break-all bg-white/70 px-2 py-1 rounded">{link.url}</code>
                        <button aria-label="Copy link" onClick={() => navigator.clipboard?.writeText(link.url)} className="p-1.5"><Copy className="w-4 h-4" /></button>
                    </div>
                </div>
            )}

            {open && (
                <div className="bg-white border border-slate-100 rounded-3xl p-5 shadow-sm grid sm:grid-cols-2 gap-3">
                    <input aria-label="Visitor name" placeholder="Visitor name" value={form.visitor_name} onChange={e => setForm({ ...form, visitor_name: e.target.value })} className={input} />
                    <input aria-label="Mobile" inputMode="tel" placeholder="Mobile number" value={form.mobile} onChange={e => setForm({ ...form, mobile: e.target.value })} className={input} />
                    <input aria-label="Email" type="email" placeholder="Email (optional)" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className={input} />
                    <input aria-label="Company" placeholder="Company (optional)" value={form.company} onChange={e => setForm({ ...form, company: e.target.value })} className={input} />
                    <input aria-label="Visit date" type="date" min={todayStr()} value={form.visit_date} onChange={e => setForm({ ...form, visit_date: e.target.value })} className={input} />
                    <input aria-label="Arrival time" type="time" value={form.time} onChange={e => setForm({ ...form, time: e.target.value })} className={input} />
                    <select aria-label="Visitor type" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} className={input}>
                        {cats.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                    </select>
                    <input aria-label="Purpose" placeholder="Purpose (optional)" value={form.purpose} onChange={e => setForm({ ...form, purpose: e.target.value })} className={input} />
                    <input aria-label="Guests" placeholder="Guests coming along (names, comma separated)" value={form.guests} onChange={e => setForm({ ...form, guests: e.target.value })} className={`${input} sm:col-span-2`} />
                    <button onClick={create} disabled={busy || !form.visitor_name || !form.mobile}
                        className="sm:col-span-2 py-3 rounded-2xl bg-slate-900 text-white font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Send invitation
                    </button>
                </div>
            )}

            {err && <p role="alert" className="p-3 rounded-xl bg-rose-50 text-rose-800 text-sm">{err}</p>}

            <div className="bg-white border border-slate-100 rounded-3xl shadow-sm overflow-hidden">
                {rows === null ? <div className="p-6 flex items-center gap-2 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
                    : rows.length === 0 ? <p className="p-6 text-sm text-slate-400">No upcoming invitations.</p> : (
                        <ul className="divide-y divide-slate-100">
                            {rows.map(r => (
                                <li key={r.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <div>
                                        <p className="font-bold text-slate-900">{r.visitor_name} <span className="text-xs text-slate-400">{r.mobile_e164}</span></p>
                                        <p className="text-xs text-slate-500">{fmtDate(r.visit_date)} {r.expected_arrival_at ? `· ${fmtTime(r.expected_arrival_at)}` : ''} · {STATE_LABEL[r.state] || r.state}
                                            {r.guest_count > 0 && ` · +${r.guest_count}`}{r.company ? ` · ${r.company}` : ''}</p>
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        {r.state === 'PENDING_APPROVAL' && (
                                            <>
                                                <button onClick={() => act(r.id, 'approve')} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-emerald-600 text-white flex items-center gap-1"><Check className="w-3.5 h-3.5" /> Approve</button>
                                                <button onClick={() => act(r.id, 'reject')} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-white border text-rose-700 flex items-center gap-1"><XIcon className="w-3.5 h-3.5" /> Reject</button>
                                            </>
                                        )}
                                        {['INVITED', 'REGISTRATION_COMPLETED'].includes(r.state) && (
                                            <button onClick={() => act(r.id, 'resend')} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-white border flex items-center gap-1"><Send className="w-3.5 h-3.5" /> Resend</button>
                                        )}
                                        {['INVITED', 'REGISTRATION_COMPLETED', 'PENDING_APPROVAL', 'READY_FOR_ARRIVAL'].includes(r.state) && (
                                            <button onClick={() => act(r.id, 'cancel')} className="text-xs font-bold px-3 py-1.5 rounded-lg bg-white border flex items-center gap-1"><Ban className="w-3.5 h-3.5" /> Cancel</button>
                                        )}
                                    </div>
                                </li>
                            ))}
                        </ul>
                    )}
            </div>
        </div>
    );
}
