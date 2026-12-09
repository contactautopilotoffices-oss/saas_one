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
    const [filter, setFilter] = useState('all');
    const [q, setQ] = useState('');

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

    const input = 'w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-[15px] text-slate-900 focus:outline-none focus:ring-2 focus:ring-primary/30';
    const label = 'flex flex-col gap-1.5 text-[13px] font-bold text-slate-600';
    const small = 'min-h-[36px] px-3 rounded-xl text-[13px] font-bold flex items-center gap-1.5';

    if (!enabled && !isStaff) return <p className="text-sm text-slate-500 p-6">Inviting visitors is not switched on for this property.</p>;

    const FILTERS: Array<{ key: string; label: string; states: string[] | null }> = [
        { key: 'all', label: 'All', states: null },
        { key: 'approval', label: 'Needs approval', states: ['PENDING_APPROVAL'] },
        { key: 'ready', label: 'Pass issued', states: ['READY_FOR_ARRIVAL', 'REGISTRATION_COMPLETED'] },
        { key: 'invited', label: 'Not registered yet', states: ['INVITED'] },
    ];
    const f = FILTERS.find(x => x.key === filter) || FILTERS[0];
    const needle = q.trim().toLowerCase();
    const digits = needle.replace(/\D/g, '');
    const shown = (rows || []).filter(r => (!f.states || f.states.includes(r.state))
        && (!needle || r.visitor_name.toLowerCase().includes(needle) || (!!digits && r.mobile_e164.includes(digits))));
    const tone = (s: string) => s === 'PENDING_APPROVAL' ? 'bg-amber-50 text-amber-800'
        : s === 'READY_FOR_ARRIVAL' || s === 'REGISTRATION_COMPLETED' ? 'bg-emerald-50 text-emerald-800'
            : s === 'ARRIVED' ? 'bg-indigo-50 text-indigo-800'
                : ['CANCELLED', 'REJECTED', 'EXPIRED'].includes(s) ? 'bg-rose-50 text-rose-800' : 'bg-slate-100 text-slate-700';

    return (
        <div className="flex flex-col xl:flex-row gap-6 items-start">
            <section className="flex-1 min-w-0 w-full space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                    <div className="flex-1 min-w-[200px]">
                        <p className="text-xs font-bold uppercase tracking-[0.08em] text-secondary-dark">Pre-registration</p>
                        <h2 className="font-display text-[28px] text-slate-900">Invitations</h2>
                    </div>
                    <button onClick={() => setOpen(o => !o)} disabled={!enabled}
                        className="xl:hidden min-h-[44px] flex items-center gap-2 px-5 rounded-2xl bg-primary-dark text-white text-[15px] font-bold disabled:opacity-50"><Plus className="w-5 h-5" /> Invite a visitor</button>
                </div>
                {!enabled && <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900">Pre-registration is off in Settings, so new invitations can&apos;t be sent.</p>}

                <div className="flex flex-wrap items-center gap-2">
                    {FILTERS.map(x => (
                        <button key={x.key} onClick={() => setFilter(x.key)} aria-pressed={filter === x.key}
                            className={`min-h-[40px] px-3.5 rounded-xl border text-sm font-bold ${filter === x.key ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-900'}`}>
                            {x.label}{rows ? <span className="ml-1 opacity-75">{(rows.filter(r => !x.states || x.states.includes(r.state))).length}</span> : null}
                        </button>
                    ))}
                    {isStaff && (
                        <select aria-label="Show" value={scope} onChange={e => setScope(e.target.value as 'mine' | 'all')} className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white text-sm font-semibold">
                            <option value="all">Everyone&apos;s</option><option value="mine">Mine</option>
                        </select>
                    )}
                    <input aria-label="Search invitations" placeholder="Search name or mobile" value={q} onChange={e => setQ(e.target.value)}
                        className="ml-auto min-h-[40px] min-w-[200px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm" />
                </div>

                {link && (
                    <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 space-y-1">
                        <p>Invitation sent{link.sent.whatsapp ? ' on WhatsApp' : ''}{link.sent.email ? `${link.sent.whatsapp ? ' and' : ''} by email` : ''}.
                            {!link.sent.whatsapp && !link.sent.email && ' Nothing could be sent automatically — share this link with the visitor:'}</p>
                        <div className="flex items-center gap-2">
                            <code className="text-xs break-all bg-white/70 px-2 py-1 rounded">{link.url}</code>
                            <button aria-label="Copy link" onClick={() => navigator.clipboard?.writeText(link.url)} className="p-2"><Copy className="w-4 h-4" /></button>
                        </div>
                    </div>
                )}
                {err && <p role="alert" className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-800">{err}</p>}

                <div className="rounded-3xl border border-slate-200 bg-white overflow-x-auto">
                    {rows === null ? <div className="p-6 flex items-center gap-2 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
                        : shown.length === 0 ? <p className="p-6 text-sm text-slate-500">{rows.length ? 'Nothing matches.' : 'No upcoming invitations.'}</p> : (
                            <table className="w-full min-w-[640px] border-collapse">
                                <thead>
                                    <tr className="text-left text-xs uppercase tracking-wider text-slate-500">
                                        <th className="px-5 py-3.5 font-bold">Visitor</th>
                                        <th className="px-3 py-3.5 font-bold">When</th>
                                        <th className="px-3 py-3.5 font-bold">Status</th>
                                        <th className="px-5 py-3.5 font-bold text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {shown.map(r => (
                                        <tr key={r.id} className="border-t border-slate-100">
                                            <td className="px-5 py-3.5">
                                                <p className="text-[15px] font-bold text-slate-900">{r.visitor_name}{r.guest_count > 0 ? ` + ${r.guest_count}` : ''}</p>
                                                <p className="text-[13px] text-slate-500">{r.mobile_e164}{r.company ? ` · ${r.company}` : ''}</p>
                                            </td>
                                            <td className="px-3 py-3.5">
                                                <p className="text-sm font-bold text-slate-900">{fmtDate(r.visit_date)}</p>
                                                <p className="text-[13px] text-slate-500">{r.expected_arrival_at ? fmtTime(r.expected_arrival_at) : 'Any time'}</p>
                                            </td>
                                            <td className="px-3 py-3.5"><span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold ${tone(r.state)}`}>{STATE_LABEL[r.state] || r.state}</span></td>
                                            <td className="px-5 py-3.5">
                                                <div className="flex flex-wrap justify-end gap-2">
                                                    {r.state === 'PENDING_APPROVAL' && (
                                                        <>
                                                            <button onClick={() => act(r.id, 'approve')} className={`${small} bg-primary-dark text-white`}><Check className="w-3.5 h-3.5" /> Approve</button>
                                                            <button onClick={() => act(r.id, 'reject')} className={`${small} border border-slate-200 bg-white text-rose-700`}><XIcon className="w-3.5 h-3.5" /> Reject</button>
                                                        </>
                                                    )}
                                                    {['INVITED', 'REGISTRATION_COMPLETED'].includes(r.state) && (
                                                        <button onClick={() => act(r.id, 'resend')} className={`${small} border border-slate-200 bg-white text-slate-900`}><Send className="w-3.5 h-3.5" /> Resend</button>
                                                    )}
                                                    {['INVITED', 'REGISTRATION_COMPLETED', 'PENDING_APPROVAL', 'READY_FOR_ARRIVAL'].includes(r.state) && (
                                                        <button onClick={() => act(r.id, 'cancel')} className={`${small} text-slate-500 hover:text-slate-800`}><Ban className="w-3.5 h-3.5" /> Cancel</button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        )}
                </div>
            </section>

            {enabled && (
                <aside aria-labelledby="inv-new" className={`${open ? 'flex' : 'hidden'} xl:flex w-full xl:w-[400px] shrink-0 flex-col gap-3.5 rounded-3xl border border-slate-200 bg-white p-6 shadow-[0_20px_40px_rgba(0,0,0,0.06)]`}>
                    <h3 id="inv-new" className="font-display text-[19px] text-slate-900">Invite a visitor</h3>
                    <p className="text-sm leading-relaxed text-slate-600">They get a link on WhatsApp (email if WhatsApp fails) to fill in their details before they come. Their pass arrives once it is ready.</p>
                    <label className={label}>Mobile number<input inputMode="tel" value={form.mobile} onChange={e => setForm({ ...form, mobile: e.target.value })} className={input} /></label>
                    <label className={label}>Name<input value={form.visitor_name} onChange={e => setForm({ ...form, visitor_name: e.target.value })} className={input} /></label>
                    <label className={label}>Email <input type="email" placeholder="Optional, used as backup" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className={input} /></label>
                    <div className="grid grid-cols-2 gap-3">
                        <label className={label}>Date<input type="date" min={todayStr()} value={form.visit_date} onChange={e => setForm({ ...form, visit_date: e.target.value })} className={input} /></label>
                        <label className={label}>Time<input type="time" value={form.time} onChange={e => setForm({ ...form, time: e.target.value })} className={input} /></label>
                        <label className={label}>Visitor type
                            <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} className={input}>
                                {cats.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                            </select>
                        </label>
                        <label className={label}>Company<input placeholder="Optional" value={form.company} onChange={e => setForm({ ...form, company: e.target.value })} className={input} /></label>
                    </div>
                    <label className={label}>Purpose<input placeholder="Optional" value={form.purpose} onChange={e => setForm({ ...form, purpose: e.target.value })} className={input} /></label>
                    <label className={label}>Others coming along<input placeholder="Names, separated by commas" value={form.guests} onChange={e => setForm({ ...form, guests: e.target.value })} className={input} /></label>
                    <button onClick={create} disabled={busy || !form.visitor_name || !form.mobile}
                        className="min-h-[50px] rounded-2xl bg-primary-dark text-white text-base font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} Send invitation
                    </button>
                </aside>
            )}
        </div>
    );
}
