'use client';

import React from 'react';
import { Target, Building2, TrendingUp, MessageSquare, AlertCircle } from 'lucide-react';
import LaunchAbmCampaign from '@/frontend/components/crm/LaunchAbmCampaign';
import AbmStatTile from '@/frontend/components/crm/AbmStatTile';
import AbmOutreachPanel, { type AbmPerson } from '@/frontend/components/crm/AbmOutreachPanel';
import AbmAccountsPanel, { type AbmAccount } from '@/frontend/components/crm/AbmAccountsPanel';

/**
 * ABM Tracker — account-based outbound.
 *
 * Reads /api/crm/abm, which federates to the ABM project's own Supabase
 * (see docs/abm/CRM_ALIGNMENT.md). The columns mirror what ABM actually
 * tracks: stage, day in the 8-day sequence, channel touches and reply intent.
 */

interface AbmTotals {
    leads: number;
    companies: number;
    in_sequence: number;
    replied: number;
    interested: number;
    visits_booked: number;
    truncated: boolean;
}

interface AbmResponse {
    configured: boolean;
    reason?: string;
    tenant_scoped?: boolean;
    unassigned_leads?: number;
    organization_id?: string;
    totals: AbmTotals | null;
    accounts: AbmAccount[];
    people?: AbmPerson[];
}

export default function AbmTrackerPage() {
    const [data, setData] = React.useState<AbmResponse | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [loading, setLoading] = React.useState(true);

    React.useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const res = await fetch('/api/crm/abm', { cache: 'no-store' });
                const body = await res.json();
                if (cancelled) return;
                if (!res.ok) {
                    setError(body?.error || `Request failed (${res.status})`);
                } else {
                    setData(body as AbmResponse);
                }
            } catch (e) {
                if (!cancelled) setError(e instanceof Error ? e.message : 'Request failed');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, []);

    const totals = data?.totals;
    const accounts = data?.accounts || [];
    const people = data?.people || [];

    return (
        <div className="space-y-6">
            <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-violet-400 to-indigo-500 flex items-center justify-center shrink-0 shadow-lg shadow-violet-500/30">
                    <Target className="w-6 h-6 text-white" />
                </div>
                <div className="min-w-0">
                    <h1 className="text-2xl font-black text-text-primary tracking-tight leading-tight">
                        ABM Tracker
                    </h1>
                    <p className="text-sm text-text-primary mt-0.5">
                        Account-based outbound, across LinkedIn, WhatsApp and phone over 8 days
                    </p>
                </div>
            </div>

            <LaunchAbmCampaign />

            {loading && (
                <div className="bg-surface rounded-2xl border border-border p-8 text-center">
                    <p className="text-sm text-text-primary">Loading ABM accounts…</p>
                </div>
            )}

            {!loading && error && (
                <div className="bg-surface rounded-2xl border border-border p-6 flex gap-3">
                    <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                    <div>
                        <p className="text-sm font-bold text-text-primary">Could not load ABM data</p>
                        <p className="text-xs text-text-primary mt-1">{error}</p>
                    </div>
                </div>
            )}

            {!loading && !error && data && !data.configured && (
                <div className="bg-surface rounded-2xl border border-border p-6 flex gap-3">
                    <AlertCircle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                    <div>
                        <p className="text-sm font-bold text-text-primary">ABM is not connected yet</p>
                        <p className="text-xs text-text-primary mt-1">
                            The ABM outbound system runs in its own database. This deployment needs
                            <code className="mx-1 px-1 py-0.5 rounded bg-surface-elevated font-mono text-xs">ABM_SUPABASE_URL</code>
                            and
                            <code className="mx-1 px-1 py-0.5 rounded bg-surface-elevated font-mono text-xs">ABM_SUPABASE_SERVICE_ROLE_KEY</code>
                            before accounts appear here. See <span className="font-mono text-xs">docs/abm/CRM_ALIGNMENT.md</span>.
                        </p>
                    </div>
                </div>
            )}

            {!loading && !error && data?.configured && (
                <>
                    {/* Scoping is on but nothing carries an org yet: the state
                        immediately after applying the port migration. */}
                    {data.tenant_scoped !== false && (data.unassigned_leads ?? 0) > 0 && (
                        <div className="bg-surface rounded-2xl border border-amber-400/70 dark:border-amber-700 p-5 flex gap-3.5">
                            <AlertCircle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                            <div className="min-w-0">
                                <p className="text-sm font-black text-text-primary">
                                    {data.unassigned_leads} lead{data.unassigned_leads === 1 ? '' : 's'} are not
                                    assigned to an organization
                                </p>
                                <p className="text-sm text-text-primary mt-1.5">
                                    Organization scoping is switched on, so only leads belonging to this org appear
                                    here. These were imported before the column existed, so they belong to nobody and
                                    are hidden. Run this once in the ABM database to claim them:
                                </p>
                                <pre className="mt-2.5 p-3 rounded-lg bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto">
{`update abm_leads
set organization_id = '${data.organization_id}'
where organization_id is null;`}
                                </pre>
                            </div>
                        </div>
                    )}

                    {data.tenant_scoped === false && (
                        <div className="bg-surface rounded-2xl border border-amber-300/60 dark:border-amber-800/60 p-4 flex gap-3">
                            <AlertCircle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                            <div>
                                <p className="text-sm font-bold text-text-primary">Not filtered by organization</p>
                                <p className="text-xs text-text-primary mt-1">
                                    This ABM database has no <span className="font-mono text-xs">organization_id</span> column,
                                    so every lead in it is shown regardless of org. That is the standalone ABM project&apos;s
                                    original schema. Applying{' '}
                                    <span className="font-mono text-xs">20261126000001_abm_outbound_system.sql</span>{' '}
                                    adds the column and turns scoping on.
                                </p>
                            </div>
                        </div>
                    )}

                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                        <AbmStatTile
                            icon={Building2} tone="blue"
                            value={totals?.companies ?? 0} label="Target accounts"
                            hint={`${totals?.leads ?? 0} contacts in total`}
                        />
                        <AbmStatTile
                            icon={Target} tone="violet"
                            value={totals?.in_sequence ?? 0} label="Live in sequence"
                            hint="Not yet replied or stopped"
                        />
                        <AbmStatTile
                            icon={MessageSquare} tone="amber"
                            value={totals?.replied ?? 0} label="Replied"
                            hint={`${totals?.interested ?? 0} said they are interested`}
                        />
                        <AbmStatTile
                            icon={TrendingUp} tone="emerald"
                            value={totals?.visits_booked ?? 0} label="Visits booked"
                            hint="The outcome that matters"
                        />
                    </div>

                    <AbmAccountsPanel accounts={accounts as AbmAccount[]} totalLeads={totals?.leads ?? 0} />

                    <AbmOutreachPanel people={people as AbmPerson[]} />


                    {totals?.truncated && (
                        <p className="text-xs text-text-secondary">
                            Showing the first 2000 contacts. Narrow by campaign to see the rest.
                        </p>
                    )}
                </>
            )}
        </div>
    );
}
