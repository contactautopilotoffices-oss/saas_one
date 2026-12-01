'use client';

import React from 'react';
import { Target, Building2, TrendingUp, MessageSquare, AlertCircle, PhoneCall, Rocket, RefreshCw } from 'lucide-react';
import LaunchAbmCampaign from '@/frontend/components/crm/LaunchAbmCampaign';
import AbmStatTile from '@/frontend/components/crm/AbmStatTile';
import AbmOutreachPanel, { type AbmPerson } from '@/frontend/components/crm/AbmOutreachPanel';
import AbmAccountsPanel, { type AbmAccount } from '@/frontend/components/crm/AbmAccountsPanel';
import AbmRepliesPanel from '@/frontend/components/crm/AbmRepliesPanel';
import AbmCallsPanel from '@/frontend/components/crm/AbmCallsPanel';
import AbmCadencePlaybook from '@/frontend/components/crm/AbmCadencePlaybook';
import AbmMessagesPanel from '@/frontend/components/crm/AbmMessagesPanel';
import { isTestLead } from '@/frontend/components/crm/AbmOutreachPanel';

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
    organization_count?: number;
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

    const [refreshing, setRefreshing] = React.useState(false);
    const [highlight, setHighlight] = React.useState<string | null>(null);

    const load = React.useCallback(async (isRefresh: boolean) => {
        if (isRefresh) setRefreshing(true);
        try {
            const res = await fetch('/api/crm/abm', { cache: 'no-store' });
            const body = await res.json();
            if (!res.ok) {
                setError(body?.error || `Request failed (${res.status})`);
            } else {
                setError(null);
                setData(body as AbmResponse);
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Request failed');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, []);

    React.useEffect(() => { load(false); }, [load]);

    // A call notification links here with ?call=<lead id>. Bring that row
    // into view so the person lands on the call they were told about.
    React.useEffect(() => {
        const id = new URLSearchParams(window.location.search).get('call');
        if (!id || !data) return;
        setHighlight(id);
        document.getElementById(`abm-call-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, [data]);

    const totals = data?.totals;
    const accounts = data?.accounts || [];
    const people = data?.people || [];
    const realPeople = people.filter((p) => !isTestLead(p));
    const callsDue = realPeople.filter((p) => p.call?.state === 'due').length;
    const myCallsDue = realPeople.filter((p) => p.call?.state === 'due' && p.owned_by_me).length;
    const repliesWaiting = realPeople.filter((p) => p.replied_at && !p.called_at).length;

    return (
        <div className="space-y-6">
            {/* Hero. Dark on purpose: it is the one fixed landmark on a long
                page, and the three figures in it are the only ones that mean
                "do something today". */}
            <header className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-indigo-950 to-violet-950 text-white shadow-xl shadow-indigo-950/20">
                <div className="pointer-events-none absolute -top-24 -right-16 w-80 h-80 rounded-full bg-violet-500/25 blur-3xl" aria-hidden="true" />
                <div className="pointer-events-none absolute -bottom-28 left-1/3 w-72 h-72 rounded-full bg-orange-500/15 blur-3xl" aria-hidden="true" />

                <div className="relative p-5 sm:p-7">
                    <div className="flex flex-wrap items-start gap-4">
                        <div className="w-12 h-12 rounded-2xl bg-white/10 ring-1 ring-white/20 flex items-center justify-center shrink-0 backdrop-blur">
                            <Target className="w-6 h-6 text-white" />
                        </div>
                        <div className="min-w-0 mr-auto">
                            <p className="text-[11px] font-black uppercase tracking-[0.2em] text-violet-200">Account-based outbound</p>
                            <h1 className="text-3xl font-black tracking-tight leading-tight mt-0.5 text-white">ABM Tracker</h1>
                            <p className="text-sm text-slate-200 mt-1.5 max-w-xl leading-relaxed">
                                Every lead runs the same 8-day sequence across LinkedIn, WhatsApp and one phone call.
                                The messages send themselves. The call is yours.
                            </p>
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={() => load(true)}
                                disabled={refreshing || loading}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 ring-1 ring-white/20 text-xs font-bold text-white hover:bg-white/15 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
                            >
                                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                                Refresh
                            </button>
                            <a
                                href="#abm-launch"
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white text-slate-900 text-xs font-black whitespace-nowrap hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                            >
                                <Rocket className="w-3.5 h-3.5" />
                                Launch a campaign
                            </a>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-6">
                        <a
                            href="#abm-calls"
                            className={`rounded-2xl p-4 ring-1 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                                callsDue > 0 ? 'bg-orange-500 ring-orange-300/60 hover:bg-orange-400' : 'bg-white/5 ring-white/15 hover:bg-white/10'
                            }`}
                        >
                            <p className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-widest text-white/90">
                                <PhoneCall className="w-3.5 h-3.5" /> Calls due now
                            </p>
                            <p className="text-4xl font-black tabular-nums leading-none mt-2">{loading ? '–' : callsDue}</p>
                            <p className="text-xs text-white/90 mt-1.5">
                                {callsDue === 0 ? 'Nobody is waiting on a call' : myCallsDue > 0 ? `${myCallsDue} assigned to you` : 'None assigned to you'}
                            </p>
                        </a>
                        <div className="rounded-2xl p-4 bg-white/5 ring-1 ring-white/15">
                            <p className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-widest text-white/90">
                                <MessageSquare className="w-3.5 h-3.5" /> Replies waiting
                            </p>
                            <p className="text-4xl font-black tabular-nums leading-none mt-2">{loading ? '–' : repliesWaiting}</p>
                            <p className="text-xs text-white/90 mt-1.5">Replied, not yet called</p>
                        </div>
                        <div className="rounded-2xl p-4 bg-white/5 ring-1 ring-white/15">
                            <p className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-widest text-white/90">
                                <Target className="w-3.5 h-3.5" /> Live in sequence
                            </p>
                            <p className="text-4xl font-black tabular-nums leading-none mt-2">{loading ? '–' : totals?.in_sequence ?? 0}</p>
                            <p className="text-xs text-white/90 mt-1.5">Being worked right now</p>
                        </div>
                    </div>
                </div>
            </header>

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
                            <code className="mx-1 px-1 py-0.5 rounded bg-surface-elevated font-mono text-xs">ABM_SUPABASE_URL_ABM</code>
                            and
                            <code className="mx-1 px-1 py-0.5 rounded bg-surface-elevated font-mono text-xs">ABM_SUPABASE_SERVICE_ROLE_KEY_ABM</code>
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

                    {/* Only a real problem when more than one org shares the
                        database. On a single-org deployment it filters nothing
                        out, so it is a footnote, not a warning. */}
                    {data.tenant_scoped === false && (data.organization_count ?? 1) > 1 && (
                        <div className="bg-surface rounded-2xl border border-amber-400/70 dark:border-amber-700 p-5 flex gap-3.5">
                            <AlertCircle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                            <div>
                                <p className="text-sm font-black text-text-primary">
                                    Leads are not separated by organization
                                </p>
                                <p className="text-sm text-text-primary mt-1.5">
                                    This deployment has {data.organization_count} organizations, but the ABM database has
                                    no <span className="font-mono text-xs">organization_id</span> column, so everyone who
                                    can open this page sees every lead in it. Applying{' '}
                                    <span className="font-mono text-xs">20261126000001_abm_outbound_system.sql</span> to the
                                    ABM database adds the column and separates them.
                                </p>
                            </div>
                        </div>
                    )}

                    <div id="abm-calls" className="scroll-mt-6">
                        <AbmCallsPanel
                            people={people as AbmPerson[]}
                            onLogged={() => load(true)}
                            highlightId={highlight}
                        />
                    </div>

                    <AbmRepliesPanel people={people as AbmPerson[]} />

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

                </>
            )}

            {/* Shown in every state: the rules and the launch form do not
                depend on the lead data having loaded. */}
            <AbmCadencePlaybook />

            <AbmMessagesPanel people={people as AbmPerson[]} />

            <div id="abm-launch" className="scroll-mt-6">
                <LaunchAbmCampaign />
            </div>

            {!loading && !error && data?.configured && (
                <>
                    <AbmAccountsPanel accounts={accounts as AbmAccount[]} totalLeads={totals?.leads ?? 0} />

                    <AbmOutreachPanel people={people as AbmPerson[]} />

                    {/* The single-org case: say it once, quietly, at the bottom. */}
                    {data.tenant_scoped === false && (data.organization_count ?? 1) <= 1 && (
                        <p className="text-xs text-text-secondary">
                            ABM runs in its own database, which has no organization column. With one organization here
                            that separates nothing, so every lead is shown. It would matter if a second organization
                            started using this CRM.
                        </p>
                    )}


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
