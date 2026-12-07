'use client';

import { useEffect, useState } from 'react';

type Mode = 'off' | 'review' | 'live';
type Config = { mode: Mode; push_enabled: boolean; follow_up_minutes: number; stale_hours: number; max_push_per_ticket: number };
type Property = { id: string; name: string; config: Config };

export default function PratikshaSettings({ orgId, onSaved }: { orgId: string; onSaved?: () => void }) {
    const [properties, setProperties] = useState<Property[]>([]);
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saved, setSaved] = useState<string | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        fetch(`/api/agents/pratiksha/config?org_id=${encodeURIComponent(orgId)}`, { signal: controller.signal })
            .then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error); return body; })
            .then(body => setProperties(body.properties))
            .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load settings.'); });
        return () => controller.abort();
    }, [orgId]);
    const change = (id: string, update: Partial<Config>) => setProperties(current => current.map(property =>
        property.id === id ? { ...property, config: { ...property.config, ...update } } : property));
    const save = async (property: Property) => {
        setBusy(property.id); setError(null); setSaved(null);
        try {
            const response = await fetch(`/api/agents/pratiksha/config?org_id=${encodeURIComponent(orgId)}`, {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ propertyId: property.id, mode: property.config.mode, pushEnabled: property.config.push_enabled,
                    followUpMinutes: property.config.follow_up_minutes, staleHours: property.config.stale_hours,
                    maxPushPerTicket: property.config.max_push_per_ticket }),
            });
            const body = await response.json();
            if (!response.ok) throw new Error(body.error || 'Could not save settings.');
            setSaved(property.name);
            onSaved?.();
        } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not save settings.'); }
        finally { setBusy(null); }
    };
    return (
        <details className="rounded-xl border border-slate-100 bg-white p-4 dark:border-[#30363d] dark:bg-[#161b22]">
            <summary className="cursor-pointer font-semibold text-slate-900 dark:text-white">Select properties for Pratiksha</summary>
            <p className="mt-2 text-sm text-text-secondary">Off stops monitoring. Review saves notes and drafts. Live can send push follow-ups when the agent is live. Email and WhatsApp are not enabled here.</p>
            {error && <p role="alert" className="mt-2 text-sm text-rose-600">{error}</p>}
            {saved && <p role="status" className="mt-2 text-sm text-emerald-600">Saved {saved}.</p>}
            <div className="mt-4 space-y-3">
                {properties.map(property => <div key={property.id} className="rounded-lg border border-border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <strong className="text-sm text-foreground">{property.name}</strong>
                        <label className="text-sm text-text-secondary">Mode <select aria-label={`${property.name} mode`} className="ml-2 rounded-lg border border-border bg-background p-2 text-foreground" value={property.config.mode} onChange={event => change(property.id, { mode: event.target.value as Mode })}>
                            <option value="off">Off</option><option value="review">Review</option><option value="live">Live</option>
                        </select></label>
                    </div>
                    <div className="mt-3 flex flex-wrap items-end gap-3 text-sm text-text-secondary">
                        <label className="flex items-center gap-2"><input type="checkbox" checked={property.config.push_enabled} onChange={event => change(property.id, { push_enabled: event.target.checked })} /> Allow push follow-ups</label>
                        <label>Follow up after (minutes)<input className="ml-2 w-20 rounded-lg border border-border bg-background p-2 text-foreground" type="number" min="15" max="1440" value={property.config.follow_up_minutes} onChange={event => change(property.id, { follow_up_minutes: Number(event.target.value) })} /></label>
                        <label>Long open after (hours)<input className="ml-2 w-20 rounded-lg border border-border bg-background p-2 text-foreground" type="number" min="1" max="720" value={property.config.stale_hours} onChange={event => change(property.id, { stale_hours: Number(event.target.value) })} /></label>
                        <label>Push limit per ticket<input className="ml-2 w-16 rounded-lg border border-border bg-background p-2 text-foreground" type="number" min="1" max="10" value={property.config.max_push_per_ticket} onChange={event => change(property.id, { max_push_per_ticket: Number(event.target.value) })} /></label>
                        <button type="button" disabled={busy === property.id} onClick={() => void save(property)} className="rounded-lg bg-teal-600 px-3 py-2 font-semibold text-white disabled:opacity-50">Save</button>
                    </div>
                </div>)}
                {!properties.length && !error && <p className="text-sm text-text-secondary">Loading property controls…</p>}
            </div>
        </details>
    );
}
