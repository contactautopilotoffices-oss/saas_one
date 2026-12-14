'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import {
    ArrowLeft, RefreshCw, Download, RotateCcw, Loader2, Phone, Linkedin, Mail,
    CircleCheck, CircleDashed, CircleAlert, Clock, Users, Target, MessageSquare, Sparkles,
} from 'lucide-react';
import type { CsvLead } from '@/frontend/lib/crm/abmOutreach';
import AbmCampaignReview, { type ReviewInfo } from '@/frontend/components/crm/AbmCampaignReview';
import { ProspectSummary, ProspectSteps, HoldDialog, type ProspectPlan } from '@/frontend/components/crm/AbmProspectProgress';

/**
 * One campaign run, in full: every contact that was scraped or uploaded, with
 * every credential, and what has actually happened to each of them since.
 *
 * This page exists because the list view could only say "25 decision makers
 * found" and "running". The numbers here are read from the live ABM database
 * per contact, so "imported" and "replied" are facts, not hopes.
 */

interface LiveInfo {
    id: string;
    stage: string | null;
    score: string | null;
    replied_at: string | null;
    reply_intent: string | null;
    called_at: string | null;
    stopped_at: string | null;
    touches: { li_invited: boolean; wa_intro: boolean; wa_followup: boolean; wa_final: boolean };
    plan?: ProspectPlan;
    hold_note?: string | null;
}

type Contact = CsvLead & { n: number; imported: boolean; live: LiveInfo | null };

interface RunDetail {
    request: {
        id: string;
        campaign_name: string;
        intent: string | null;
        lead_source: string;
        outreach_band: string;
        outreach_min: number;
        outreach_max: number;
        target_property_name: string | null;
        target_area: string | null;
        estimated_credits: number | null;
        status: string;
        status_detail: string | null;
        requested_at: string;
        started_at: string | null;
        completed_at: string | null;
        csv_filename: string | null;
        owner_name: string | null;
        icp?: unknown;
        review_note?: string | null;
        reviewed_at?: string | null;
        result: {
            leads_sent?: number;
            oppora?: { found?: number; phones_found?: number; phones_pending?: number; creditsCharged?: number; creditsRemaining?: number };
            linkedin?: { ok?: boolean; enrolled?: number; url?: string; error?: string };
        } | null;
    };
    contacts: Contact[];
    review?: ReviewInfo;
    live: { configured: boolean; campaign_leads: number; imported: number; in_sequence: number; replied: number; linkedin_error?: string | null };
}

const STATUS_STYLES: Record<string, string> = {
    queued: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
    sourcing: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-200',
    running: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200',
    completed: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
    failed: 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200',
    cancelled: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

const SCORE_STYLES: Record<string, string> = {
    HOT: 'bg-rose-500 text-white',
    WARM: 'bg-amber-400 text-amber-950',
    COLD: 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-200',
};

const STAGE_LABELS: Record<string, string> = {
    new: 'New', contacted: 'Contacted', replied: 'Replied', called: 'Called',
    visit_booked: 'Visit booked', proposal: 'Proposal', closed_won: 'Won',
    closed_lost: 'Lost', dnc: 'Do not contact',
};

function prettyPhone(phone: string | null | undefined): string {
    const d = (phone || '').replace(/[^0-9]/g, '');
    if (d.length === 12 && d.startsWith('91')) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
    return phone || '';
}

function when(iso: string | null | undefined): string {
    return iso ? new Date(iso).toLocaleString() : '—';
}

/** The contacts as a CSV file, built from exactly what the table shows. */
function exportCsv(name: string, contacts: Contact[]) {
    const esc = (v: unknown) => {
        const s = String(v ?? '');
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['name', 'designation', 'company', 'phone', 'linkedin_url', 'email', 'area', 'industry', 'score', 'icebreaker', 'imported', 'stage', 'replied'];
    const lines = contacts.map((c) => [
        [c.first_name, c.last_name].filter(Boolean).join(' '), c.designation, c.company, c.phone, c.linkedin_url,
        c.email, c.target_area, c.industry, c.score, c.why_now,
        c.imported ? 'yes' : 'no', c.live?.stage ?? '', c.live?.replied_at ? 'yes' : 'no',
    ].map(esc).join(','));
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-contacts.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
}

function Tile({ icon: Icon, value, label, tone }: { icon: React.ElementType; value: React.ReactNode; label: string; tone?: 'ok' | 'warn' }) {
    return (
        <div className="rounded-2xl border border-border bg-surface px-4 py-3.5 min-w-0">
            <p className="flex items-center gap-1.5 text-[10px] font-black uppercase tracking-widest text-text-secondary">
                <Icon className={`w-3.5 h-3.5 ${tone === 'ok' ? 'text-emerald-500' : tone === 'warn' ? 'text-amber-500' : ''}`} /> {label}
            </p>
            <p className="text-2xl font-black text-text-primary tabular-nums leading-none mt-1.5">{value}</p>
        </div>
    );
}

export default function AbmRunPage() {
    const { id } = useParams<{ id: string }>();
    const [data, setData] = React.useState<RunDetail | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [refreshing, setRefreshing] = React.useState(false);
    const [requeueing, setRequeueing] = React.useState(false);
    const [note, setNote] = React.useState<string | null>(null);
    const [importing, setImporting] = React.useState(false);
    const [openRows, setOpenRows] = React.useState<Set<number>>(new Set());
    const [dialog, setDialog] = React.useState<{ contact: Contact; action: 'pause' | 'stop' } | null>(null);
    const [holdBusy, setHoldBusy] = React.useState<string | null>(null);
    const [holdError, setHoldError] = React.useState<string | null>(null);

    const load = React.useCallback(async (isRefresh: boolean) => {
        if (isRefresh) setRefreshing(true);
        try {
            const res = await fetch(`/api/crm/abm/campaigns/${id}`, { cache: 'no-store' });
            const body = await res.json().catch(() => ({}));
            if (!res.ok || !body?.request) {
                // !request also catches a well-formed 200 that is not this
                // payload, which otherwise crashes the page instead of
                // showing an error.
                setError(body?.error || `Could not load this run (${res.status})`);
            } else {
                setError(null);
                setData({
                    ...body,
                    contacts: Array.isArray(body.contacts) ? body.contacts : [],
                    live: body.live ?? { configured: false, campaign_leads: 0, imported: 0, in_sequence: 0, replied: 0 },
                } as RunDetail);
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not load this run');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, [id]);

    React.useEffect(() => { load(false); }, [load]);

    const requeue = async () => {
        setRequeueing(true);
        setNote(null);
        try {
            const res = await fetch(`/api/crm/abm/campaigns/${id}`, {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: 'requeue' }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) setNote(body?.error || `Could not requeue (${res.status})`);
            else { setNote('Back in the queue. Press Find & run on the ABM tracker to run it again.'); await load(true); }
        } catch (e) {
            setNote(e instanceof Error ? e.message : 'Could not requeue');
        } finally {
            setRequeueing(false);
        }
    };

    const importNow = async () => {
        setImporting(true);
        setNote(null);
        try {
            const res = await fetch(`/api/crm/abm/campaigns/${id}/run`, { method: 'POST' });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) setNote([body?.error, body?.detail].filter(Boolean).join(': ') || `Import failed (${res.status})`);
            else setNote(`Imported ${body.imported ?? 0} of ${body.leads_sent ?? 0} into ABM${body.intake?.duplicates ? `, ${body.intake.duplicates} already there` : ''}. Their 8-day sequence has started.`);
            await load(true);
        } catch (e) {
            setNote(e instanceof Error ? e.message : 'Import failed');
        } finally {
            setImporting(false);
        }
    };

    const toggleRow = (n: number) => setOpenRows((prev) => {
        const next = new Set(prev);
        if (next.has(n)) next.delete(n); else next.add(n);
        return next;
    });

    // Pause, resume or stop one prospect. Resume needs no reason, so it goes
    // straight through; pause and stop open the popup first.
    const hold = async (c: Contact, action: 'pause' | 'resume' | 'stop', reason = '', alsoLinkedin = false) => {
        if (!c.live) return;
        setHoldBusy(c.live.id);
        setHoldError(null);
        try {
            const res = await fetch(`/api/crm/abm/leads/${c.live.id}/hold`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action, reason, also_linkedin: alsoLinkedin }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                const msg = body?.error || `Could not ${action} (${res.status})`;
                if (dialog) setHoldError(msg); else setNote(msg);
                return;
            }
            const who = [c.first_name, c.last_name].filter(Boolean).join(' ') || 'This prospect';
            const li = body?.linkedin as { done: boolean; note: string } | null;
            setNote(
                action === 'resume' ? `${who} is back in the sequence, on the same day it was paused.`
                    : action === 'pause' ? `${who} is paused. No WhatsApp or call reminders until you resume.`
                    : `${who} is stopped.${li ? li.done ? ' Added to Oppora\'s do-not-contact list for LinkedIn.' : ` LinkedIn was not stopped: ${li.note}` : ''}`
            );
            setDialog(null);
            await load(true);
        } catch (e) {
            const msg = e instanceof Error ? e.message : `Could not ${action}`;
            if (dialog) setHoldError(msg); else setNote(msg);
        } finally {
            setHoldBusy(null);
        }
    };

    if (loading) {
        return (
            <div className="p-8 text-center text-sm text-text-primary">
                <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" /> Loading this run…
            </div>
        );
    }
    if (error || !data) {
        return (
            <div className="max-w-xl mx-auto mt-10 rounded-2xl border border-border bg-surface p-6">
                <p className="flex gap-2 text-sm font-bold text-text-primary"><CircleAlert className="w-4 h-4 text-rose-500 mt-0.5" /> Could not load this run</p>
                <p className="text-xs text-text-primary mt-1.5">{error}</p>
                <Link href="/crm/abm" className="inline-flex items-center gap-1.5 mt-4 text-xs font-bold text-text-primary hover:underline">
                    <ArrowLeft className="w-3.5 h-3.5" /> Back to the ABM tracker
                </Link>
            </div>
        );
    }

    const r = data.request;
    const contacts = data.contacts;
    const withPhone = contacts.filter((c) => c.phone).length;
    const withLinkedin = contacts.filter((c) => c.linkedin_url).length;
    const oppora = r.result?.oppora;
    const linkedin = r.result?.linkedin;

    const steps: { label: string; state: 'done' | 'current' | 'todo' | 'blocked'; note: string }[] = [
        { label: 'Request recorded', state: 'done', note: `Saved ${when(r.requested_at)} by ${r.owner_name || 'a CRM admin'}. Nothing was sent at this point.` },
        {
            label: r.lead_source === 'csv' ? 'Leads uploaded' : 'Leads scraped with Oppora',
            state: contacts.length > 0 ? 'done' : r.status === 'failed' ? 'blocked' : 'todo',
            note: contacts.length > 0
                ? `${contacts.length} ${contacts.length === 1 ? 'contact' : 'contacts'}${r.lead_source === 'csv' ? ` from ${r.csv_filename || 'a CSV'}` : ''}, listed below with every detail.${oppora?.creditsCharged != null ? ` ${oppora.creditsCharged} Oppora credits charged.` : ''}`
                : 'Nothing attached yet. Running the request is what finds or imports the people.',
        },
        {
            label: 'Imported into ABM',
            state: data.live.imported > 0 ? 'done' : contacts.length > 0 && (r.status === 'running' || r.status === 'sourcing' || r.status === 'failed') ? 'blocked' : 'todo',
            note: data.live.configured
                ? data.live.imported === 0 && contacts.length > 0 && r.status !== 'queued'
                    ? `None of these ${contacts.length} are in the ABM database, so no message has gone to any of them. Press Import into ABM now above.`
                    : `${data.live.imported} of ${contacts.length} are in the ABM database now. Checked live, not assumed. abm_intake drops duplicates and anyone on the Do Not Contact list.`
                : 'The ABM database is not connected on this deployment, so this cannot be checked from here.',
        },
        {
            label: 'Sequence running',
            state: data.live.in_sequence > 0 ? 'done' : data.live.imported > 0 ? 'current' : 'todo',
            note: `${data.live.in_sequence} live in the 8-day sequence, ${data.live.replied} replied.${linkedin?.ok ? ` LinkedIn sequence launched for ${linkedin.enrolled ?? '?'} people.` : linkedin?.error ? ` LinkedIn not started: ${linkedin.error}` : ''}`,
        },
    ];

    return (
        <div className="space-y-5 max-w-[1500px] mx-auto">
            <Link href="/crm/abm" className="inline-flex items-center gap-1.5 text-xs font-bold text-text-secondary hover:text-text-primary">
                <ArrowLeft className="w-3.5 h-3.5" /> ABM tracker
            </Link>

            <header className="rounded-3xl border border-border bg-surface p-5 sm:p-6">
                <div className="flex flex-wrap items-start gap-3">
                    <div className="min-w-0 mr-auto">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className={`text-[11px] font-black px-2 py-0.5 rounded ${STATUS_STYLES[r.status] || STATUS_STYLES.cancelled}`}>{r.status}</span>
                            <span className="text-xs text-text-secondary">{r.lead_source === 'csv' ? 'CSV upload' : 'Oppora scrape'}</span>
                        </div>
                        <h1 className="text-2xl font-black text-text-primary tracking-tight mt-1.5">{r.campaign_name}</h1>
                        <p className="text-xs text-text-primary mt-1">
                            {[r.target_property_name, r.target_area].filter(Boolean).join(' · ') || 'No property or area set'}
                            {' · requested '}{when(r.requested_at)}
                            {r.owner_name ? ` by ${r.owner_name}` : ''}
                        </p>
                        {r.status_detail && <p className="text-xs text-text-secondary mt-1">Last update: {r.status_detail}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => load(true)}
                            disabled={refreshing}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border bg-surface text-xs font-bold text-text-primary hover:bg-surface-elevated disabled:opacity-60"
                        >
                            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
                        </button>
                        {contacts.length > 0 && (
                            <button
                                type="button"
                                onClick={() => exportCsv(r.campaign_name, contacts)}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-border bg-surface text-xs font-bold text-text-primary hover:bg-surface-elevated"
                            >
                                <Download className="w-3.5 h-3.5" /> Export CSV
                            </button>
                        )}
                        {(((r.status === 'running' || r.status === 'sourcing') && data.live.imported === 0) || r.status === 'failed') && contacts.length > 0 && (
                            <button
                                type="button"
                                onClick={importNow}
                                disabled={importing}
                                title="Import the leads this run already found. Nothing is scraped or charged again, and LinkedIn is not launched twice."
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white text-xs font-black shadow-md shadow-emerald-500/25 hover:brightness-110 disabled:opacity-60"
                            >
                                {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Target className="w-3.5 h-3.5" />}
                                Import {contacts.length} into ABM now
                            </button>
                        )}
                        {r.status === 'failed' && contacts.length === 0 && (
                            <button
                                type="button"
                                onClick={requeue}
                                disabled={requeueing}
                                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 text-white dark:bg-white dark:text-slate-900 text-xs font-black disabled:opacity-60"
                            >
                                {requeueing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                                Requeue
                            </button>
                        )}
                    </div>
                </div>
                {note && <p className="mt-3 text-xs font-bold text-text-primary">{note}</p>}
                {r.intent && (
                    <blockquote className="mt-4 border-l-2 border-violet-400 pl-3.5 text-sm text-text-primary italic leading-relaxed max-w-3xl">
                        &ldquo;{r.intent}&rdquo;
                    </blockquote>
                )}
            </header>

            {data.review && (
                <AbmCampaignReview
                    // Remount on a review change so the editor picks up the saved ICP.
                    key={`${data.review.status}-${r.reviewed_at ?? ''}`}
                    requestId={r.id}
                    icp={r.icp}
                    leadSource={r.lead_source}
                    review={data.review}
                    reviewNote={r.review_note ?? null}
                    reviewedAt={r.reviewed_at ?? null}
                    runStatus={r.status}
                    onChanged={() => load(true)}
                />
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
                <Tile icon={Users} value={contacts.length} label={r.lead_source === 'csv' ? 'Uploaded' : 'Scraped'} />
                <Tile icon={Phone} value={withPhone} label="With a phone" />
                <Tile icon={Linkedin} value={withLinkedin} label="With LinkedIn" />
                <Tile icon={Target} value={data.live.configured ? data.live.imported : '—'} label="Imported" tone="ok" />
                <Tile icon={Clock} value={data.live.configured ? data.live.in_sequence : '—'} label="In sequence" />
                <Tile icon={MessageSquare} value={data.live.configured ? data.live.replied : '—'} label="Replied" tone={data.live.replied > 0 ? 'ok' : undefined} />
            </div>

            {(oppora || linkedin) && (
                <div className="flex flex-wrap gap-x-6 gap-y-1.5 rounded-2xl border border-border bg-surface px-5 py-3.5 text-xs text-text-primary">
                    {oppora?.found != null && <span><span className="font-black">{oppora.found}</span> returned by Oppora</span>}
                    {oppora?.phones_found != null && <span><span className="font-black">{oppora.phones_found}</span> phones revealed{oppora.phones_pending ? `, ${oppora.phones_pending} pending` : ''}</span>}
                    {oppora?.creditsCharged != null && <span><span className="font-black">{oppora.creditsCharged}</span> credits charged</span>}
                    {oppora?.creditsRemaining != null && <span><span className="font-black">{oppora.creditsRemaining}</span> credits left</span>}
                    {linkedin?.ok && linkedin.url && (
                        <a href={linkedin.url} target="_blank" rel="noreferrer noopener" className="font-bold text-sky-700 dark:text-sky-300 hover:underline">
                            LinkedIn sequence in Oppora ({linkedin.enrolled ?? '?'} enrolled) ↗
                        </a>
                    )}
                </div>
            )}

            <section className="rounded-2xl border border-border bg-surface p-5">
                <h2 className="text-[11px] font-black uppercase tracking-widest text-text-secondary">Where this run has reached</h2>
                <ol className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    {steps.map((s) => (
                        <li key={s.label} className="flex gap-2.5">
                            {s.state === 'done' ? <CircleCheck className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                                : s.state === 'blocked' ? <CircleAlert className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                                : s.state === 'current' ? <Loader2 className="w-4 h-4 text-blue-500 shrink-0 mt-0.5 animate-spin motion-reduce:animate-none" />
                                : <CircleDashed className="w-4 h-4 text-text-secondary shrink-0 mt-0.5" />}
                            <span className="min-w-0">
                                <span className="block text-sm font-bold text-text-primary leading-snug">{s.label}</span>
                                <span className="block text-xs text-text-primary leading-relaxed mt-0.5">{s.note}</span>
                            </span>
                        </li>
                    ))}
                </ol>
            </section>

            <section className="rounded-2xl border border-border bg-surface overflow-hidden">
                <div className="px-5 py-3.5 border-b border-border flex items-baseline gap-3">
                    <h2 className="text-sm font-black text-text-primary">Every contact in this run</h2>
                    <p className="text-xs text-text-secondary">exactly as {r.lead_source === 'csv' ? 'uploaded' : 'scraped'}, with what has happened to each since</p>
                </div>
                {contacts.length === 0 ? (
                    <p className="px-5 py-8 text-sm text-text-primary text-center">
                        No contacts are attached yet. {r.status === 'queued' ? 'Press Find & run on the tracker to source them.' : ''}
                    </p>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-[11px] text-text-secondary uppercase tracking-wider bg-surface-elevated/60">
                                    <th className="text-right font-bold py-2.5 pl-4 pr-2">#</th>
                                    <th className="text-left font-bold py-2.5 px-3">Person</th>
                                    <th className="text-left font-bold py-2.5 px-3">Company</th>
                                    <th className="text-left font-bold py-2.5 px-3">Phone</th>
                                    <th className="text-left font-bold py-2.5 px-3">LinkedIn</th>
                                    <th className="text-left font-bold py-2.5 px-3">Email</th>
                                    <th className="text-left font-bold py-2.5 px-3">Icebreaker</th>
                                    <th className="text-left font-bold py-2.5 px-3">In ABM</th>
                                    <th className="text-left font-bold py-2.5 px-3 pr-4">Progress</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                                {contacts.map((c) => (
                                    <React.Fragment key={c.n}>
                                    <tr className="hover:bg-surface-elevated transition-colors align-top">
                                        <td className="py-2.5 pl-4 pr-2 text-right text-text-secondary tabular-nums text-xs">{c.n}</td>
                                        <td className="py-2.5 px-3 min-w-44">
                                            <span className="font-bold text-text-primary">{[c.first_name, c.last_name].filter(Boolean).join(' ')}</span>
                                            {c.score && (
                                                <span className={`ml-1.5 align-middle text-[10px] font-black px-1.5 py-0.5 rounded ${SCORE_STYLES[c.score] || SCORE_STYLES.COLD}`}>{c.score}</span>
                                            )}
                                            {c.designation && <span className="block text-xs text-text-secondary mt-0.5">{c.designation}</span>}
                                        </td>
                                        <td className="py-2.5 px-3 text-text-primary min-w-40">
                                            {c.company}
                                            {(c.industry || c.target_area) && (
                                                <span className="block text-xs text-text-secondary mt-0.5">{[c.industry, c.target_area].filter(Boolean).join(' · ')}</span>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-3 whitespace-nowrap">
                                            {c.phone ? (
                                                <a href={`tel:+${c.phone.replace(/[^0-9]/g, '')}`} className="font-mono text-xs text-text-primary tabular-nums hover:underline">
                                                    {prettyPhone(c.phone)}
                                                </a>
                                            ) : <span className="text-xs text-text-secondary">—</span>}
                                        </td>
                                        <td className="py-2.5 px-3">
                                            {c.linkedin_url ? (
                                                <a href={c.linkedin_url} target="_blank" rel="noreferrer noopener" title={c.linkedin_url}
                                                    className="inline-flex items-center gap-1 text-xs font-bold text-sky-700 dark:text-sky-300 hover:underline">
                                                    <Linkedin className="w-3.5 h-3.5" /> Profile ↗
                                                </a>
                                            ) : <span className="text-xs text-text-secondary">—</span>}
                                        </td>
                                        <td className="py-2.5 px-3 text-xs text-text-primary break-all max-w-48">
                                            {c.email ? (
                                                <span className="inline-flex items-center gap-1"><Mail className="w-3 h-3 text-text-secondary shrink-0" /> {c.email}</span>
                                            ) : <span className="text-text-secondary">—</span>}
                                        </td>
                                        <td className="py-2.5 px-3 text-xs text-text-primary max-w-52">
                                            {c.why_now ? (
                                                <span className="inline-flex items-start gap-1"><Sparkles className="w-3 h-3 text-violet-500 shrink-0 mt-0.5" /> {c.why_now}</span>
                                            ) : <span className="text-text-secondary">campaign default</span>}
                                        </td>
                                        <td className="py-2.5 px-3 whitespace-nowrap">
                                            {!data.live.configured ? <span className="text-xs text-text-secondary">—</span>
                                                : c.imported ? (
                                                    <span className="text-[11px] font-black px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                                                        {STAGE_LABELS[c.live?.stage || ''] || 'Imported'}
                                                    </span>
                                                ) : (
                                                    <span className="text-[11px] font-black px-2 py-0.5 rounded bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" title="Dropped by abm_intake as a duplicate or Do Not Contact, or intake has not run">
                                                        not imported
                                                    </span>
                                                )}
                                        </td>
                                        <td className="py-2.5 px-3 pr-4 text-xs text-text-primary whitespace-nowrap">
                                            {c.live?.plan ? (
                                                <ProspectSummary
                                                    plan={c.live.plan}
                                                    open={openRows.has(c.n)}
                                                    onToggle={() => toggleRow(c.n)}
                                                    busy={holdBusy === c.live.id}
                                                    onAction={(a) => {
                                                        if (a === 'resume') hold(c, 'resume');
                                                        else { setHoldError(null); setDialog({ contact: c, action: a }); }
                                                    }}
                                                />
                                            ) : c.live ? (
                                                c.live.replied_at
                                                    ? <span className="font-bold text-emerald-700 dark:text-emerald-400">replied{c.live.reply_intent ? `: ${c.live.reply_intent}` : ''}</span>
                                                    : <span className="text-text-secondary">in ABM</span>
                                            ) : <span className="text-text-secondary">not in ABM yet</span>}
                                        </td>
                                    </tr>
                                    {c.live?.plan && openRows.has(c.n) && (
                                        <tr>
                                            <td colSpan={9} className="p-0">
                                                <ProspectSteps plan={c.live.plan} holdNote={c.live.hold_note ?? null} linkedinError={data.live.linkedin_error ?? null} />
                                            </td>
                                        </tr>
                                    )}
                                    </React.Fragment>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            {dialog && (
                <HoldDialog
                    action={dialog.action}
                    name={[dialog.contact.first_name, dialog.contact.last_name].filter(Boolean).join(' ') || 'this prospect'}
                    hasLinkedin={Boolean(dialog.contact.linkedin_url)}
                    busy={holdBusy !== null}
                    error={holdError}
                    onCancel={() => { setDialog(null); setHoldError(null); }}
                    onConfirm={(reason, alsoLinkedin) => hold(dialog.contact, dialog.action, reason, alsoLinkedin)}
                />
            )}
        </div>
    );
}
