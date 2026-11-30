'use client';

import React from 'react';
import { Rocket, AlertTriangle, Loader2, CheckCircle2, Info } from 'lucide-react';
import {
    OUTREACH_BANDS,
    estimateCredits,
    NON_CREDIT_WARNINGS,
    CREDIT_ASSUMPTIONS,
    type OutreachBand,
} from '@/frontend/lib/crm/abmOutreach';

/**
 * "Launch ABM campaign" — the CRM-side entry point for an outbound run.
 *
 * Submitting QUEUES a request. It does not source leads, spend credits or
 * message anyone; see app/api/crm/abm/campaigns/route.ts. The button and the
 * warning both say so, because "launch" would overstate what happens.
 */

interface PropertyOption { id: string; name: string; code?: string | null }

interface CampaignRequest {
    id: string;
    campaign_name: string;
    target_property_name: string | null;
    target_area: string | null;
    outreach_band: string;
    estimated_credits: number | null;
    status: string;
    requested_at: string;
}

// Starting points for the name field. Free text, so anywhere else is fine too.
const PRESETS = ['Andheri ABM', 'Bangalore ABM'];

const STATUS_STYLES: Record<string, string> = {
    queued: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
    sourcing: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300',
    running: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
    completed: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
    failed: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300',
    cancelled: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

export default function LaunchAbmCampaign() {
    const [loading, setLoading] = React.useState(true);
    const [ready, setReady] = React.useState(true);
    const [notReadyReason, setNotReadyReason] = React.useState<string | null>(null);
    const [properties, setProperties] = React.useState<PropertyOption[]>([]);
    const [requests, setRequests] = React.useState<CampaignRequest[]>([]);
    const [loadError, setLoadError] = React.useState<string | null>(null);

    const [intent, setIntent] = React.useState('');
    const [campaignName, setCampaignName] = React.useState('');
    const [propertyId, setPropertyId] = React.useState('');
    const [targetArea, setTargetArea] = React.useState('');
    const [band, setBand] = React.useState<OutreachBand | ''>('');

    const [confirming, setConfirming] = React.useState(false);
    const [submitting, setSubmitting] = React.useState(false);
    const [submitError, setSubmitError] = React.useState<string | null>(null);
    const [justQueued, setJustQueued] = React.useState<CampaignRequest | null>(null);

    const load = React.useCallback(async () => {
        try {
            const res = await fetch('/api/crm/abm/campaigns', { cache: 'no-store' });
            const body = await res.json();
            if (!res.ok) {
                setLoadError(body?.error || `Request failed (${res.status})`);
                return;
            }
            setReady(body.ready !== false);
            setNotReadyReason(body.reason || null);
            setProperties(body.properties || []);
            setRequests(body.requests || []);
        } catch (e) {
            setLoadError(e instanceof Error ? e.message : 'Request failed');
        } finally {
            setLoading(false);
        }
    }, []);

    React.useEffect(() => { load(); }, [load]);

    const estimate = band ? estimateCredits(band) : null;
    const canSubmit = campaignName.trim().length > 0 && band !== '' && !submitting;

    async function submit() {
        setSubmitting(true);
        setSubmitError(null);
        try {
            const res = await fetch('/api/crm/abm/campaigns', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    intent: intent.trim() || undefined,
                    campaign_name: campaignName.trim(),
                    target_property_id: propertyId || undefined,
                    target_area: targetArea.trim() || undefined,
                    outreach_band: band,
                }),
            });
            const body = await res.json();
            if (!res.ok) {
                setSubmitError(body?.detail ? `${body.error}: ${body.detail}` : body?.error || `Failed (${res.status})`);
                return;
            }
            setJustQueued(body.request);
            setConfirming(false);
            setIntent(''); setCampaignName(''); setPropertyId(''); setTargetArea(''); setBand('');
            load();
        } catch (e) {
            setSubmitError(e instanceof Error ? e.message : 'Failed to queue');
        } finally {
            setSubmitting(false);
        }
    }

    if (loading) {
        return (
            <div className="bg-surface rounded-2xl border border-border p-8 text-center">
                <Loader2 className="w-5 h-5 text-text-tertiary mx-auto animate-spin" />
            </div>
        );
    }

    if (loadError) {
        return (
            <div className="bg-surface rounded-2xl border border-border p-6 flex gap-3">
                <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                <div>
                    <p className="text-sm font-bold text-text-primary">Could not load the launch form</p>
                    <p className="text-xs text-text-secondary mt-1">{loadError}</p>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="bg-surface rounded-2xl border border-border overflow-hidden">
                <div className="px-5 py-3.5 border-b border-border flex items-center gap-2">
                    <Rocket className="w-4 h-4 text-violet-500" />
                    <h2 className="text-sm font-black text-text-primary">Launch an ABM campaign</h2>
                </div>

                {!ready && (
                    <div className="px-5 py-4 bg-amber-50 dark:bg-amber-950/20 border-b border-border flex gap-3">
                        <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                        <p className="text-xs text-text-secondary">{notReadyReason}</p>
                    </div>
                )}

                <div className="p-5 space-y-4">
                    <div>
                        <label htmlFor="abm-intent" className="block text-[11px] font-bold text-text-secondary uppercase tracking-wider mb-1.5">
                            What do you want to run?
                        </label>
                        <input
                            id="abm-intent"
                            type="text"
                            value={intent}
                            onChange={(e) => setIntent(e.target.value)}
                            placeholder="e.g. Andheri campaign for growing companies near SEEPZ"
                            className="w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-primary/30"
                        />
                        <p className="text-[11px] text-text-tertiary mt-1">
                            One line, in your own words. Stored with the request for context.
                        </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label htmlFor="abm-name" className="block text-[11px] font-bold text-text-secondary uppercase tracking-wider mb-1.5">
                                Campaign <span className="text-rose-500">*</span>
                            </label>
                            <input
                                id="abm-name"
                                type="text"
                                value={campaignName}
                                onChange={(e) => setCampaignName(e.target.value)}
                                placeholder="Andheri ABM"
                                maxLength={120}
                                className="w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-primary/30"
                            />
                            <div className="flex gap-1.5 mt-1.5">
                                {PRESETS.map((p) => (
                                    <button
                                        key={p}
                                        type="button"
                                        onClick={() => setCampaignName(p)}
                                        className="text-[11px] font-semibold px-2 py-0.5 rounded-lg bg-surface-elevated border border-border text-text-secondary hover:text-text-primary transition-colors"
                                    >
                                        {p}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div>
                            <label htmlFor="abm-property" className="block text-[11px] font-bold text-text-secondary uppercase tracking-wider mb-1.5">
                                Property you are selling
                            </label>
                            <select
                                id="abm-property"
                                value={propertyId}
                                onChange={(e) => setPropertyId(e.target.value)}
                                className="w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
                            >
                                <option value="">No specific property</option>
                                {properties.map((p) => (
                                    <option key={p.id} value={p.id}>{p.name}{p.code ? ` (${p.code})` : ''}</option>
                                ))}
                            </select>
                            {properties.length === 0 && (
                                <p className="text-[11px] text-text-tertiary mt-1">No active properties found for this org.</p>
                            )}
                        </div>

                        <div>
                            <label htmlFor="abm-area" className="block text-[11px] font-bold text-text-secondary uppercase tracking-wider mb-1.5">
                                Target area
                            </label>
                            <input
                                id="abm-area"
                                type="text"
                                value={targetArea}
                                onChange={(e) => setTargetArea(e.target.value)}
                                placeholder="Andheri East, MIDC, Marol…"
                                className="w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-primary/30"
                            />
                        </div>

                        <div>
                            <label htmlFor="abm-band" className="block text-[11px] font-bold text-text-secondary uppercase tracking-wider mb-1.5">
                                How many people <span className="text-rose-500">*</span>
                            </label>
                            <select
                                id="abm-band"
                                value={band}
                                onChange={(e) => { setBand(e.target.value as OutreachBand | ''); setConfirming(false); }}
                                className="w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
                            >
                                <option value="">Select a range…</option>
                                {OUTREACH_BANDS.map((b) => (
                                    <option key={b.value} value={b.value}>{b.label}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {estimate && (
                        <div className="rounded-xl border border-amber-300/60 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/20 p-4">
                            <div className="flex items-start gap-2.5">
                                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-bold text-text-primary">
                                        This will use about {estimate.credits} Oppora credits
                                    </p>
                                    <ul className="mt-2 space-y-0.5">
                                        {estimate.breakdown.map((row) => (
                                            <li key={row.label} className="text-[11px] text-text-secondary flex justify-between gap-3">
                                                <span>
                                                    {row.label}
                                                    {!row.confirmed && <span className="text-text-tertiary"> (assumed rate)</span>}
                                                </span>
                                                <span className="font-mono tabular-nums">{row.credits}</span>
                                            </li>
                                        ))}
                                    </ul>
                                    <p className="text-[11px] text-text-tertiary mt-2">
                                        An upper-bound estimate against the top of the range, not a quote. Only the
                                        discovery rate of {CREDIT_ASSUMPTIONS.discoveryCreditsPerPage} credits per page is
                                        confirmed; the per-lead email and phone rates are assumptions in
                                        <span className="font-mono"> frontend/lib/crm/abmOutreach.ts</span>. Lookups that
                                        find nothing are not charged, so the real figure is usually lower.
                                    </p>
                                    <ul className="mt-2 space-y-0.5">
                                        {NON_CREDIT_WARNINGS.map((w) => (
                                            <li key={w} className="text-[11px] text-text-secondary">• {w}</li>
                                        ))}
                                    </ul>
                                </div>
                            </div>
                        </div>
                    )}

                    <div className="rounded-xl border border-border bg-surface-elevated p-3 flex gap-2.5">
                        <Info className="w-4 h-4 text-blue-500 shrink-0 mt-0.5" />
                        <p className="text-[11px] text-text-secondary">
                            Queuing records the request. It does not source leads, spend credits or message
                            anyone yet — that is a separate step.
                        </p>
                    </div>

                    {submitError && (
                        <div className="rounded-xl border border-rose-300/60 bg-rose-50 dark:bg-rose-950/20 p-3 flex gap-2.5">
                            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                            <p className="text-xs text-text-secondary">{submitError}</p>
                        </div>
                    )}

                    {justQueued && (
                        <div className="rounded-xl border border-emerald-300/60 bg-emerald-50 dark:bg-emerald-950/20 p-3 flex gap-2.5">
                            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                            <p className="text-xs text-text-secondary">
                                Queued <span className="font-bold text-text-primary">{justQueued.campaign_name}</span> for{' '}
                                {justQueued.outreach_band} people. Nothing has been sent.
                            </p>
                        </div>
                    )}

                    <div className="flex items-center gap-2">
                        {!confirming ? (
                            <button
                                type="button"
                                disabled={!canSubmit}
                                onClick={() => setConfirming(true)}
                                className="px-4 py-2 rounded-xl bg-primary text-text-inverse text-sm font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:opacity-90 transition-opacity"
                            >
                                Queue campaign
                            </button>
                        ) : (
                            <>
                                <button
                                    type="button"
                                    disabled={submitting}
                                    onClick={submit}
                                    className="px-4 py-2 rounded-xl bg-amber-500 text-white text-sm font-bold disabled:opacity-40 hover:opacity-90 transition-opacity inline-flex items-center gap-2"
                                >
                                    {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                    {submitting ? 'Queuing…' : `Confirm, use ~${estimate?.credits ?? 0} credits`}
                                </button>
                                <button
                                    type="button"
                                    disabled={submitting}
                                    onClick={() => setConfirming(false)}
                                    className="px-3 py-2 rounded-xl text-sm font-semibold text-text-secondary hover:text-text-primary transition-colors"
                                >
                                    Cancel
                                </button>
                            </>
                        )}
                    </div>
                </div>
            </div>

            {requests.length > 0 && (
                <div className="bg-surface rounded-2xl border border-border overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-border">
                        <h2 className="text-sm font-black text-text-primary">Recent requests</h2>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-[10px] text-text-tertiary uppercase tracking-wider">
                                    <th className="text-left font-bold py-2.5 px-4">Campaign</th>
                                    <th className="text-left font-bold py-2.5 px-4">Property</th>
                                    <th className="text-left font-bold py-2.5 px-4">Area</th>
                                    <th className="text-left font-bold py-2.5 px-4">People</th>
                                    <th className="text-right font-bold py-2.5 px-4">Est. credits</th>
                                    <th className="text-left font-bold py-2.5 px-4">Status</th>
                                    <th className="text-left font-bold py-2.5 px-4">Requested</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                                {requests.map((r) => (
                                    <tr key={r.id} className="hover:bg-surface-elevated transition-colors">
                                        <td className="py-2.5 px-4 font-bold text-text-primary">{r.campaign_name}</td>
                                        <td className="py-2.5 px-4 text-text-secondary">{r.target_property_name || '—'}</td>
                                        <td className="py-2.5 px-4 text-text-secondary">{r.target_area || '—'}</td>
                                        <td className="py-2.5 px-4 text-text-secondary">{r.outreach_band}</td>
                                        <td className="py-2.5 px-4 text-right text-text-secondary font-mono tabular-nums">
                                            {r.estimated_credits ?? '—'}
                                        </td>
                                        <td className="py-2.5 px-4">
                                            <span className={`text-[10px] font-black px-2 py-0.5 rounded ${STATUS_STYLES[r.status] || STATUS_STYLES.cancelled}`}>
                                                {r.status}
                                            </span>
                                        </td>
                                        <td className="py-2.5 px-4 text-text-tertiary text-xs">
                                            {new Date(r.requested_at).toLocaleDateString()}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
}
