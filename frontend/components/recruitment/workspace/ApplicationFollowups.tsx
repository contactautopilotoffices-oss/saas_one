'use client';

import { useEffect, useState } from 'react';
import { Phone, Settings2 } from 'lucide-react';
import { api, qs } from '@/frontend/components/candidates/api';
import { Dialog, INPUT } from '@/frontend/components/candidates/ui';
import { BTN, BTN_PRI, GLASS, H2, INK2 } from './hub-ui';

type Item = { id: string; full_name: string; position: string | null; phone: string | null; due_at: string; submitted_at: string | null };
type Rule = { enabled: boolean; minutes: number; recipients: string[]; channels: string[] };
type Data = { items: Item[]; total: number; waiting: number; submitted: number; rule: Rule; canConfigure: boolean; history: (Pick<Item, 'id' | 'full_name' | 'position' | 'submitted_at'> & { notified_at: string })[] };
const route = '/api/candidates/application-reminders';
const date = (s: string) => new Date(s).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
function overdue(due: string) {
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(due)) / 60000));
    return minutes < 60 ? minutes + ' min overdue' : Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm overdue';
}

export default function ApplicationFollowups({ orgId }: { orgId: string }) {
    const [data, setData] = useState<Data | null>(null), [page, setPage] = useState(0), [refresh, setRefresh] = useState(0);
    const [editing, setEditing] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
    const [linked, setLinked] = useState<Item | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        let running = false;
        const load = async () => {
            if (running || document.hidden) return;
            running = true;
            const result = await api<Data>(route + qs({ orgId, page }), { signal: controller.signal });
            if (!controller.signal.aborted) {
                if (result.ok) { setData(result.data); setError(''); if (page && page * 5 >= result.data.total) setPage(Math.max(0, Math.ceil(result.data.total / 5) - 1)); }
                else setError(result.error);
            }
            const id = new URLSearchParams(window.location.search).get('applicationReminder');
            if (id && !controller.signal.aborted) {
                const item = await api<{ item: Item | null }>(route + qs({ orgId, id }), { signal: controller.signal });
                if (!controller.signal.aborted && item.ok) setLinked(item.data.item);
            }
            running = false;
        };
        void load();
        const timer = setInterval(load, 15000);
        window.addEventListener('focus', load); document.addEventListener('visibilitychange', load);
        return () => { controller.abort(); clearInterval(timer); window.removeEventListener('focus', load); document.removeEventListener('visibilitychange', load) };
    }, [orgId, page, refresh]);
    async function call(item: Item) {
        const result = await api<{ item: Item | null }>(route + qs({ orgId, id: item.id }));
        if (!result.ok) { setError(result.error); return }
        const current = result.data.item;
        if (current?.submitted_at) setMessage(current.full_name + ' · Submitted');
        else if (current?.phone) window.location.href = 'tel:' + current.phone.replace(/[^+0-9]/g, '');
        else setMessage('Phone unavailable');
        setRefresh(n => n + 1);
    }
    const callButton = (item: Item) => item.phone ? <button className={BTN} onClick={() => void call(item)} aria-label={'Call ' + item.full_name + ' at ' + item.phone}><Phone size={15} />{item.phone}</button> : <span className={INK2}>Phone unavailable</span>;
    return <section id="application-follow-up" className={GLASS + ' p-5'} aria-label="Applications to follow up">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className={H2}>Applications to follow up {data && <span className="text-text-secondary">· {data.total}</span>}</h2>
            {data?.canConfigure && <button className={BTN} onClick={() => setEditing(true)}><Settings2 size={15} />Reminder settings</button>}</div>
        {data && <p className={'mt-1 text-sm ' + INK2}>{data.waiting} within deadline · {data.submitted} submitted</p>}
        {linked && !data?.items.some(item => item.id === linked.id) && <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-surface-elevated p-3"><strong>{linked.full_name}</strong>{linked.submitted_at ? 'Submitted' : callButton(linked)}</div>}
        {error && <p role="alert" className="mt-3 text-sm text-error">{error} <button className="underline" onClick={() => setRefresh(n => n + 1)}>Retry</button></p>}
        {message && <p role="status" className="mt-2 text-sm">{message}</p>}
        {!data && !error && <p role="status" className={INK2}>Loading…</p>}
        {data && <>{!data.total && <p className={'mt-2 text-sm ' + INK2}>No overdue applications.</p>}
            {data.items.map(item => <div key={item.id} className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                <div><strong>{item.full_name}</strong><p className={'text-sm ' + INK2}>{item.position ?? 'General application'}</p></div>
                <div className="flex flex-wrap items-center gap-3"><span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-900">{overdue(item.due_at)}</span>{callButton(item)}</div>
            </div>)}
            {data.total > 5 && <div className="mt-3 flex items-center justify-end gap-2 text-sm"><button className={BTN} disabled={!page} onClick={() => setPage(n => n - 1)}>Previous</button>{page + 1} / {Math.ceil(data.total / 5)}<button className={BTN} disabled={(page + 1) * 5 >= data.total} onClick={() => setPage(n => n + 1)}>Next</button></div>}
            {!!data.history.length && <details className="mt-4 border-t border-border pt-3 text-sm"><summary className="cursor-pointer font-semibold">Recent reminders</summary>
                {data.history.map(row => <div key={row.id} className="mt-2 flex flex-wrap justify-between gap-2"><span>{row.full_name} · {row.position ?? 'General application'}</span><span className={INK2}>{date(row.notified_at)} · {row.submitted_at ? 'Submitted' : 'Overdue'}</span></div>)}</details>}
            {editing && <ReminderSettings orgId={orgId} initial={data.rule} onClose={() => setEditing(false)} onSave={() => { setEditing(false); setRefresh(n => n + 1); setMessage('Reminder settings saved') }} />}</>}
    </section>;
}

function ReminderSettings({ orgId, initial, onClose, onSave }: { orgId: string; initial: Rule; onClose: () => void; onSave: () => void }) {
    const [rule, setRule] = useState(initial), [unit, setUnit] = useState(initial.minutes % 60 === 0 ? 60 : 1);
    const [value, setValue] = useState(String(initial.minutes / unit)), [error, setError] = useState(''), [busy, setBusy] = useState(false);
    function choices(key: 'recipients' | 'channels', labels: Record<string, string>) {
        return Object.entries(labels).map(([id, label]) => <label key={id} className="flex items-center gap-2 py-1"><input type="checkbox" checked={rule[key].includes(id)} onChange={e => setRule({ ...rule, [key]: e.target.checked ? [...rule[key], id] : rule[key].filter(v => v !== id) })} />{label}</label>);
    }
    async function save() {
        if (!rule.recipients.length || !rule.channels.length) { setError('Choose at least one recipient and channel.'); return }
        setBusy(true);
        const result = await api(route, { method: 'PUT', json: { orgId, rule: { ...rule, minutes: Number(value) * unit } } });
        setBusy(false); if (result.ok) onSave(); else setError(result.error);
    }
    return <Dialog open onClose={() => { if (!busy) onClose() }} labelId="application-reminder-settings" title="Reminder settings" size="sm">
        <form className="space-y-4 text-sm" onSubmit={e => { e.preventDefault(); void save() }}>
            <label className="flex items-center gap-2"><input type="checkbox" checked={rule.enabled} onChange={e => setRule({ ...rule, enabled: e.target.checked })} />Enable notifications</label>
            <fieldset><legend className="mb-1 font-semibold">Time from invitation</legend><div className="flex gap-2"><input required type="number" min="1" max={Math.floor(525600 / unit)} step="1" aria-label="Time limit" className={INPUT} value={value} onChange={e => setValue(e.target.value)} />
                <select className={INPUT} aria-label="Time unit" value={unit} onChange={e => setUnit(Number(e.target.value))}><option value={60}>Hours</option><option value={1}>Minutes</option></select></div></fieldset>
            <fieldset><legend className="font-semibold">Recipients</legend>{choices('recipients', { recruiter: 'Assigned recruiter', sender: 'Invitation sender', team: 'HR team' })}
                {rule.recipients.includes('recruiter') && !rule.recipients.includes('team') && <p className={'mt-1 text-xs ' + INK2}>If no recruiter is assigned, notify the sender. If both are unavailable, notify the HR team.</p>}</fieldset>
            <fieldset><legend className="font-semibold">Channels</legend>{choices('channels', { app: 'In-app', email: 'Email' })}</fieldset>
            {error && <p role="alert" className="text-error">{error}</p>}
            <div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={onClose} className={BTN}>Cancel</button><button disabled={busy} className={BTN_PRI}>{busy ? 'Saving…' : 'Save'}</button></div>
        </form></Dialog>;
}
