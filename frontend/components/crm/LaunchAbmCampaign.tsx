'use client';

import React from 'react';
import Papa from 'papaparse';
import { Rocket, AlertTriangle, Loader2, CheckCircle2, Info, Upload, Search, FileText, Sparkles, Play, ChevronDown, ExternalLink } from 'lucide-react';
import AbmCsvGuide from '@/frontend/components/crm/AbmCsvGuide';
import PlaceAutocompleteInput from '@/frontend/components/crm/PlaceAutocompleteInput';
import AbmRequestDetail, { type RequestDetail } from '@/frontend/components/crm/AbmRequestDetail';
import AbmIcpEditor from '@/frontend/components/crm/AbmIcpEditor';
import { ReviewBadge } from '@/frontend/components/crm/AbmCampaignReview';
import { defaultIcp, isReviewStatus, type AbmIcp } from '@/frontend/lib/crm/abmIcp';
import {
    OUTREACH_BANDS,
    estimateCredits,
    normaliseCsvRows,
    NON_CREDIT_WARNINGS,
    CREDIT_ASSUMPTIONS,
    MAX_CSV_ROWS,
    CUSTOM_MAX,
    type OutreachBand,
    type CsvParseResult,
} from '@/frontend/lib/crm/abmOutreach';

/**
 * "Launch ABM campaign" — the CRM-side entry point for an outbound run.
 *
 * Submitting saves a DRAFT with its ICP. It does not source leads, spend
 * credits or message anyone; see app/api/crm/abm/campaigns/route.ts. The
 * draft is reviewed and approved by another CRM admin on its own page, and
 * only then can it be run.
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
    lead_source?: string;
    csv_row_count?: number | null;
    csv_filename?: string | null;
    intent?: string | null;
    review_status?: string | null;
    status_detail?: string | null;
    started_at?: string | null;
    completed_at?: string | null;
    outreach_max?: number;
    result?: { make_execution_id?: string | null; leads_sent?: number } | null;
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
    const [icp, setIcp] = React.useState<AbmIcp>(() => defaultIcp());
    const [icpNote, setIcpNote] = React.useState<string | null>(null);
    const [campaignName, setCampaignName] = React.useState('');
    const [propertyId, setPropertyId] = React.useState('');
    const [targetArea, setTargetArea] = React.useState('');
    const [band, setBand] = React.useState<OutreachBand | ''>('');
    const [customCount, setCustomCount] = React.useState('');

    // 'oppora' = scrape leads (spends credits). 'csv' = bring your own file.
    const [leadSource, setLeadSource] = React.useState<'oppora' | 'csv'>('oppora');
    const [csvName, setCsvName] = React.useState('');
    // Emails are opt-in: they cost credits per address found, and the 8-day
    // sequence never sends one. LinkedIn and the phone are what matter.
    const [fetchEmails, setFetchEmails] = React.useState(false);
    const [csvRows, setCsvRows] = React.useState<Record<string, unknown>[]>([]);
    const [csvParsed, setCsvParsed] = React.useState<CsvParseResult | null>(null);
    const [csvError, setCsvError] = React.useState<string | null>(null);
    const fileRef = React.useRef<HTMLInputElement | null>(null);

    const [showHelp, setShowHelp] = React.useState(false);
    const [showCsvGuide, setShowCsvGuide] = React.useState(false);
    const [openDetail, setOpenDetail] = React.useState<string | null>(null);
    const [running, setRunning] = React.useState<string | null>(null);
    const [runMsg, setRunMsg] = React.useState<{ id: string; text: string; ok: boolean } | null>(null);
    const [drafting, setDrafting] = React.useState(false);
    const [draftError, setDraftError] = React.useState<string | null>(null);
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

    const usingCsv = leadSource === 'csv';
    const customNum = customCount.trim() === '' ? null : Number(customCount);
    const customValid =
        band !== 'custom' ||
        (customNum !== null && Number.isInteger(customNum) && customNum >= 1 && customNum <= CUSTOM_MAX);
    // A CSV spends no Oppora credits, so no estimate is shown for it.
    const estimate = !usingCsv && band ? estimateCredits(band, customNum, { emails: fetchEmails }) : null;
    const csvReady = usingCsv && (csvParsed?.leads.length || 0) > 0;
    const canSubmit =
        campaignName.trim().length > 0 &&
        !submitting &&
        (usingCsv ? csvReady : band !== '' && customValid);

    function handleFile(file: File | undefined) {
        setCsvError(null);
        setCsvParsed(null);
        setCsvRows([]);
        setCsvName('');
        if (!file) return;

        setCsvName(file.name);
        Papa.parse<Record<string, unknown>>(file, {
            header: true,
            skipEmptyLines: true,
            complete: (res) => {
                const rows = (res.data || []).filter(Boolean);
                if (rows.length === 0) {
                    setCsvError('That file has no rows.');
                    return;
                }
                if (rows.length > MAX_CSV_ROWS) {
                    setCsvError(`That file has ${rows.length} rows. The limit is ${MAX_CSV_ROWS}.`);
                    return;
                }
                const parsed = normaliseCsvRows(rows);
                if (parsed.leads.length === 0) {
                    setCsvError(
                        'No usable rows. Each row needs a name, a company, and at least one of phone, email or LinkedIn URL.'
                    );
                    setCsvParsed(parsed);
                    return;
                }
                setCsvRows(rows);
                setCsvParsed(parsed);
            },
            error: (err) => setCsvError(err.message || 'Could not read that file.'),
        });
    }

    async function runRequest(r: CampaignRequest) {
        setRunning(r.id);
        setRunMsg(null);
        try {
            const res = await fetch(`/api/crm/abm/campaigns/${r.id}/run`, { method: 'POST' });
            const body = await res.json();
            if (!res.ok) {
                setRunMsg({ id: r.id, ok: false, text: body?.detail ? `${body.error}: ${body.detail}` : body?.error || `Failed (${res.status})` });
                return;
            }
            setRunMsg({
                id: r.id,
                ok: true,
                text: `Imported ${body.imported ?? 0} of ${body.leads_sent} into ABM${body.intake?.duplicates ? `, ${body.intake.duplicates} already there` : ''}. The 8-day sequence has started for them.`,
            });
            load();
        } catch (e) {
            setRunMsg({ id: r.id, ok: false, text: e instanceof Error ? e.message : 'Could not start the run' });
        } finally {
            setRunning(null);
        }
    }

    /** Turn the prompt into a structured ICP the user then edits. */
    async function buildIcp() {
        setDrafting(true);
        setDraftError(null);
        setIcpNote(null);
        try {
            const res = await fetch('/api/crm/abm/assist', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    mode: 'icp',
                    prompt: intent.trim(),
                    campaign_name: campaignName.trim() || undefined,
                    property_name: properties.find((p) => p.id === propertyId)?.name,
                    target_area: targetArea.trim() || undefined,
                    size: usingCsv
                        ? `${csvParsed?.leads.length ?? 0} from an uploaded list`
                        : band === 'custom' ? String(customNum ?? '') : band || undefined,
                }),
            });
            const body = await res.json();
            if (!res.ok) {
                setDraftError(body?.detail ? `${body.error}: ${body.detail}` : body?.error || `Failed (${res.status})`);
                return;
            }
            if (body.icp) {
                setIcp(body.icp);
                setIcpNote(
                    Array.isArray(body.dropped) && body.dropped.length
                        ? `ICP built. Dropped ${body.dropped.join(', ')}: not an industry Oppora recognises. Check every section below before saving.`
                        : 'ICP built from your description. Check every section below before saving.'
                );
            }
        } catch (e) {
            setDraftError(e instanceof Error ? e.message : 'Could not build the ICP');
        } finally {
            setDrafting(false);
        }
    }

    async function submit() {
        setSubmitting(true);
        setSubmitError(null);
        try {
            const res = await fetch('/api/crm/abm/campaigns', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    intent: intent.trim() || undefined,
                    icp: usingCsv ? undefined : icp,
                    campaign_name: campaignName.trim(),
                    target_property_id: propertyId || undefined,
                    target_area: targetArea.trim() || undefined,
                    lead_source: leadSource,
                    outreach_band: usingCsv ? undefined : band,
                    outreach_custom: !usingCsv && band === 'custom' ? customNum : undefined,
                    fetch_emails: usingCsv ? undefined : fetchEmails,
                    csv_rows: usingCsv ? csvRows : undefined,
                    csv_filename: usingCsv ? csvName : undefined,
                }),
            });
            const body = await res.json();
            if (!res.ok) {
                setSubmitError(body?.detail ? `${body.error}: ${body.detail}` : body?.error || `Failed (${res.status})`);
                return;
            }
            setJustQueued(body.request);
            setIntent(''); setIcp(defaultIcp()); setIcpNote(null); setCampaignName(''); setPropertyId(''); setTargetArea(''); setBand('');
            setCustomCount('');
            setCsvRows([]); setCsvParsed(null); setCsvName(''); setCsvError(null);
            if (fileRef.current) fileRef.current.value = '';
            load();
        } catch (e) {
            setSubmitError(e instanceof Error ? e.message : 'Could not save the draft');
        } finally {
            setSubmitting(false);
        }
    }

    if (loading) {
        return (
            <div className="bg-surface rounded-2xl border border-border p-8 text-center">
                <Loader2 className="w-5 h-5 text-text-secondary mx-auto animate-spin" />
            </div>
        );
    }

    if (loadError) {
        return (
            <div className="bg-surface rounded-2xl border border-border p-6 flex gap-3">
                <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" />
                <div>
                    <p className="text-sm font-bold text-text-primary">Could not load the launch form</p>
                    <p className="text-xs text-text-primary mt-1">{loadError}</p>
                </div>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <div className="bg-surface rounded-2xl border border-border overflow-hidden">
                <div className="px-5 py-4 border-b border-border bg-gradient-to-r from-violet-50 to-indigo-50 dark:from-violet-950/20 dark:to-indigo-950/20 flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-violet-400 to-indigo-500 flex items-center justify-center shrink-0 shadow-md shadow-violet-500/25">
                        <Rocket className="w-4 h-4 text-white" />
                    </div>
                    <div className="min-w-0 mr-auto">
                        <h2 className="text-sm font-black text-text-primary">Launch an ABM campaign</h2>
                        <p className="text-xs text-text-secondary">
                            Describe who to reach, check the ICP, save a draft for review
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={() => setShowHelp((v) => !v)}
                        aria-expanded={showHelp}
                        aria-label="What does the ABM Tracker do?"
                        className={`w-7 h-7 rounded-full border transition-colors inline-flex items-center justify-center text-xs font-black shrink-0 ${
                            showHelp
                                ? 'bg-violet-500 border-violet-500 text-white'
                                : 'border-border bg-surface text-text-secondary hover:text-violet-600 hover:border-violet-400'
                        }`}
                    >
                        i
                    </button>
                </div>

                {showHelp && (
                    <div className="px-5 py-4 border-b border-border bg-surface-elevated text-xs text-text-primary space-y-2">
                        <p>
                            <span className="font-bold text-text-primary">ABM, account-based marketing,</span> is
                            outbound aimed at a named list of companies rather than at whoever fills in a form.
                            You pick the companies, it finds the decision makers, and it works them across
                            several channels on a fixed schedule.
                        </p>
                        <p>
                            <span className="font-bold text-text-primary">The 8-day sequence:</span> day 1 a
                            LinkedIn connection request, day 2 a WhatsApp intro, day 3 onward a LinkedIn message
                            once the invite is accepted, days 4 to 5 a phone call, day 6 a follow-up on both
                            channels, day 8 a final message, then the lead is parked for 60 days. A reply on any
                            channel stops every channel immediately.
                        </p>
                        <p>
                            <span className="font-bold text-text-primary">This page</span> is where you start one
                            and watch it. The table below shows every person being contacted, how far through the
                            sequence they are, which channels have been used, and who replied.
                        </p>
                        <p>
                            <span className="font-bold text-text-primary">Tracking it:</span> each person has six
                            progress squares, one per planned touch, which turn green as each is sent. Hover one to see
                            its day and channel. The Day column shows where they are in the 8 days, replies sort to the
                            top automatically, and the search and campaign filter narrow the list once you are running
                            more than one campaign.
                        </p>
                        <p>
                            <span className="font-bold text-text-primary">Two ways to get leads in:</span> let Oppora
                            find them, which spends credits, or upload your own CSV, which spends none. Choose Upload a
                            CSV below and press the small <span className="font-black">i</span> next to the file field
                            for the exact column format and a downloadable template.
                        </p>
                        <p className="text-text-secondary">
                            Nobody on the Do Not Contact list is ever messaged, and a refusal adds them to it
                            permanently.
                        </p>
                    </div>
                )}

                {!ready && (
                    <div className="px-5 py-4 bg-amber-50 dark:bg-amber-950/20 border-b border-border flex gap-3">
                        <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                        <p className="text-xs text-text-primary">{notReadyReason}</p>
                    </div>
                )}

                <div className="p-5 space-y-4">
                    <div>
                        <div className="flex items-center gap-2 mb-1.5">
                            <label htmlFor="abm-intent" className="block text-xs font-bold text-text-primary uppercase tracking-wider">
                                Who do you want to reach?
                            </label>
                            <button
                                type="button"
                                onClick={buildIcp}
                                disabled={drafting || (!intent.trim() && !campaignName.trim() && !targetArea.trim())}
                                title="Turn this description into the filters below"
                                className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded-lg bg-gradient-to-r from-violet-500 to-indigo-600 text-white shadow-sm shadow-violet-500/25 hover:from-violet-600 hover:to-indigo-700 disabled:opacity-50 transition-all"
                            >
                                {drafting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                                {drafting ? 'Building…' : 'Build the ICP'}
                            </button>
                        </div>
                        <textarea
                            id="abm-intent"
                            rows={3}
                            maxLength={500}
                            value={intent}
                            onChange={(e) => setIntent(e.target.value)}
                            placeholder="e.g. Founders and COOs of 20 to 80 person SaaS and fintech startups in Mumbai who are hiring and outgrowing their coworking space. They need 15 to 60 desks. Skip agencies and anyone in government."
                            className="w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/30 resize-y"
                        />
                        <p className="text-xs text-text-primary mt-1">
                            Say as much as you know: company size or desks needed, the roles to reach, sectors, where they are,
                            who to leave out, and why they would move now. <strong>Build the ICP</strong> turns it into exact
                            search filters below, which you then check and correct.
                        </p>
                        {draftError && (
                            <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">{draftError}</p>
                        )}
                    </div>

                    <div>
                        <span className="block text-xs font-bold text-text-primary uppercase tracking-wider mb-1.5">
                            Where do the leads come from?
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => { setLeadSource('oppora'); }}
                                className={`text-left p-4 rounded-xl border-2 transition-all duration-150 ${
                                    !usingCsv
                                        ? 'border-violet-400 bg-gradient-to-br from-violet-50 to-indigo-50 dark:from-violet-950/30 dark:to-indigo-950/20 shadow-sm'
                                        : 'border-border bg-surface-elevated hover:border-text-tertiary'
                                }`}
                            >
                                <span className="flex items-center gap-2">
                                    <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                                        !usingCsv ? 'bg-gradient-to-br from-violet-400 to-indigo-500 shadow-sm shadow-violet-500/25' : 'bg-surface border border-border'
                                    }`}>
                                        <Search className={`w-3.5 h-3.5 ${!usingCsv ? 'text-white' : 'text-text-secondary'}`} />
                                    </span>
                                    <span className="text-sm font-bold text-text-primary">Find them with Oppora</span>
                                </span>
                                <span className="block text-xs text-text-primary mt-1">
                                    Scrapes matching decision makers. Spends credits.
                                </span>
                            </button>
                            <button
                                type="button"
                                onClick={() => { setLeadSource('csv'); }}
                                className={`text-left p-4 rounded-xl border-2 transition-all duration-150 ${
                                    usingCsv
                                        ? 'border-emerald-400 bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-emerald-950/30 dark:to-teal-950/20 shadow-sm'
                                        : 'border-border bg-surface-elevated hover:border-text-tertiary'
                                }`}
                            >
                                <span className="flex items-center gap-2">
                                    <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                                        usingCsv ? 'bg-gradient-to-br from-emerald-400 to-teal-500 shadow-sm shadow-emerald-500/25' : 'bg-surface border border-border'
                                    }`}>
                                        <Upload className={`w-3.5 h-3.5 ${usingCsv ? 'text-white' : 'text-text-secondary'}`} />
                                    </span>
                                    <span className="text-sm font-bold text-text-primary">Upload a CSV</span>
                                </span>
                                <span className="block text-xs text-text-primary mt-1">
                                    Your own list. Nothing is scraped, no credits used.
                                </span>
                            </button>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label htmlFor="abm-name" className="block text-xs font-bold text-text-primary uppercase tracking-wider mb-1.5">
                                Campaign <span className="text-rose-500">*</span>
                            </label>
                            <input
                                id="abm-name"
                                type="text"
                                value={campaignName}
                                onChange={(e) => setCampaignName(e.target.value)}
                                placeholder="Andheri ABM"
                                maxLength={120}
                                className="w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/30"
                            />
                            <p className="text-xs text-text-secondary mt-1">
                                Just a label for this run. Target wherever you like; the area and property
                                fields below are what actually scope it.
                            </p>
                            <div className="flex gap-1.5 mt-1.5">
                                {PRESETS.map((p) => (
                                    <button
                                        key={p}
                                        type="button"
                                        onClick={() => setCampaignName(p)}
                                        className="text-xs font-semibold px-2 py-0.5 rounded-lg bg-surface-elevated border border-border text-text-primary hover:text-text-primary transition-colors"
                                    >
                                        {p}
                                    </button>
                                ))}
                            </div>
                        </div>

                        <div>
                            <label htmlFor="abm-property" className="block text-xs font-bold text-text-primary uppercase tracking-wider mb-1.5">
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
                                <p className="text-xs text-text-secondary mt-1">No active properties found for this org.</p>
                            )}
                        </div>

                        <div>
                            <label htmlFor="abm-area" className="block text-xs font-bold text-text-primary uppercase tracking-wider mb-1.5">
                                Target area
                            </label>
                            <PlaceAutocompleteInput
                                id="abm-area"
                                value={targetArea}
                                onChange={setTargetArea}
                                placeholder="Andheri East, MIDC, Marol…"
                            />
                        </div>

                        {!usingCsv ? (
                            <div>
                                <label htmlFor="abm-band" className="block text-xs font-bold text-text-primary uppercase tracking-wider mb-1.5">
                                    How many people <span className="text-rose-500">*</span>
                                </label>
                                <select
                                    id="abm-band"
                                    value={band}
                                    onChange={(e) => { setBand(e.target.value as OutreachBand | ''); }}
                                    className="w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/30"
                                >
                                    <option value="">Select a range…</option>
                                    {OUTREACH_BANDS.map((b) => (
                                        <option key={b.value} value={b.value}>{b.label}</option>
                                    ))}
                                    <option value="custom">Custom number…</option>
                                </select>
                                {band === 'custom' && (
                                    <div className="mt-2">
                                        <input
                                            type="number"
                                            min={1}
                                            max={CUSTOM_MAX}
                                            step={1}
                                            value={customCount}
                                            onChange={(e) => { setCustomCount(e.target.value); }}
                                            placeholder={`Exact number, 1 to ${CUSTOM_MAX}`}
                                            className={`w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/30 ${
                                                customValid ? 'border-border' : 'border-rose-400'
                                            }`}
                                        />
                                        {!customValid && (
                                            <p className="text-xs text-rose-500 mt-1">
                                                Enter a whole number between 1 and {CUSTOM_MAX}.
                                            </p>
                                        )}
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div>
                                <div className="flex items-center gap-2 mb-1.5">
                                    <label htmlFor="abm-csv" className="block text-xs font-bold text-text-primary uppercase tracking-wider">
                                        Lead file <span className="text-rose-500">*</span>
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => setShowCsvGuide((v) => !v)}
                                        aria-expanded={showCsvGuide}
                                        aria-label="What format should the CSV be in?"
                                        className={`w-5 h-5 rounded-full border transition-colors inline-flex items-center justify-center text-[11px] font-black ${
                                            showCsvGuide
                                                ? 'bg-emerald-500 border-emerald-500 text-white'
                                                : 'border-border bg-surface text-text-secondary hover:text-emerald-600 hover:border-emerald-400'
                                        }`}
                                    >
                                        i
                                    </button>
                                    <span className="text-[11px] text-text-secondary">format &amp; how to track</span>
                                </div>
                                <input
                                    id="abm-csv"
                                    ref={fileRef}
                                    type="file"
                                    accept=".csv,text/csv"
                                    onChange={(e) => handleFile(e.target.files?.[0])}
                                    className="w-full text-xs text-text-primary file:mr-3 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-surface-elevated file:text-text-primary hover:file:bg-border cursor-pointer"
                                />
                                <p className="text-xs text-text-secondary mt-1">
                                    Up to {MAX_CSV_ROWS} rows. The count comes from the file, so no range is needed.
                                </p>
                            </div>
                        )}
                    </div>

                    {usingCsv && showCsvGuide && <AbmCsvGuide />}

                    {usingCsv && csvError && (
                        <div className="rounded-xl border border-rose-300/60 bg-rose-50 dark:bg-rose-950/20 p-3 flex gap-2.5">
                            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                            <div className="min-w-0">
                                <p className="text-xs text-text-primary">{csvError}</p>
                                {csvParsed && csvParsed.skipped.length > 0 && (
                                    <p className="text-xs text-text-secondary mt-1">
                                        First problems: {csvParsed.skipped.slice(0, 3).map((s) => `row ${s.row} (${s.reason})`).join(', ')}
                                    </p>
                                )}
                            </div>
                        </div>
                    )}

                    {usingCsv && csvParsed && csvParsed.leads.length > 0 && (
                        <div className="rounded-xl border border-border bg-surface-elevated p-4">
                            <div className="flex items-start gap-2.5">
                                <FileText className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-bold text-text-primary">
                                        {csvParsed.leads.length} usable {csvParsed.leads.length === 1 ? 'lead' : 'leads'} in {csvName}
                                    </p>
                                    <p className="text-xs text-text-primary mt-1">
                                        Columns read: {csvParsed.mapped.join(', ') || 'none recognised'}
                                    </p>
                                    {csvParsed.unmapped.length > 0 && (
                                        <p className="text-xs text-text-secondary mt-0.5">
                                            Ignored: {csvParsed.unmapped.join(', ')}
                                        </p>
                                    )}
                                    {csvParsed.skipped.length > 0 && (
                                        <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                                            {csvParsed.skipped.length} row{csvParsed.skipped.length === 1 ? '' : 's'} skipped:{' '}
                                            {csvParsed.skipped.slice(0, 3).map((s) => `row ${s.row} (${s.reason})`).join(', ')}
                                            {csvParsed.skipped.length > 3 ? ', …' : ''}
                                        </p>
                                    )}
                                    <p className="text-xs text-text-secondary mt-2">
                                        No Oppora credits are used for an uploaded list, and the Oppora discovery
                                        step is skipped entirely.
                                    </p>
                                </div>
                            </div>
                        </div>
                    )}

                    {estimate && (
                        <div className="rounded-xl border border-amber-300/60 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/20 p-4">
                            <div className="flex items-start gap-2.5">
                                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-bold text-text-primary">
                                        This will use about {estimate.credits} Oppora credits
                                    </p>
                                    <label className="mt-2.5 flex items-start gap-2 cursor-pointer select-none">
                                        <input
                                            type="checkbox"
                                            checked={fetchEmails}
                                            onChange={(e) => setFetchEmails(e.target.checked)}
                                            className="mt-0.5 h-3.5 w-3.5 rounded border-border accent-amber-600"
                                        />
                                        <span className="text-xs text-text-primary leading-snug">
                                            <span className="font-bold">Also look up email addresses</span> — charged per
                                            address found, and the sequence never sends email, so leave this off unless
                                            you need the column. LinkedIn and the phone are found either way.
                                        </span>
                                    </label>
                                    <ul className="mt-2 space-y-0.5">
                                        {estimate.breakdown.map((row) => (
                                            <li key={row.label} className="text-xs text-text-primary flex justify-between gap-3">
                                                <span>
                                                    {row.label}
                                                    {!row.confirmed && <span className="text-text-secondary"> (assumed rate)</span>}
                                                </span>
                                                <span className="font-mono tabular-nums">{row.credits}</span>
                                            </li>
                                        ))}
                                    </ul>
                                    <p className="text-xs text-text-secondary mt-2">
                                        An upper-bound estimate against the top of the range, not a quote. Only the
                                        discovery rate of {CREDIT_ASSUMPTIONS.discoveryCreditsPerPage} credits per page is
                                        confirmed; the per-lead lookup rates are assumptions in
                                        <span className="font-mono"> frontend/lib/crm/abmOutreach.ts</span>. Lookups that
                                        find nothing are not charged, so the real figure is usually lower.
                                    </p>
                                    <ul className="mt-2 space-y-0.5">
                                        {NON_CREDIT_WARNINGS.map((w) => (
                                            <li key={w} className="text-xs text-text-primary">• {w}</li>
                                        ))}
                                    </ul>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* The quota warnings apply to an uploaded list too: those people
                        still enter the sequence. Only the credit cost differs. */}
                    {usingCsv && csvReady && (
                        <div className="rounded-xl border border-amber-300/60 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/20 p-4 flex gap-2.5">
                            <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                            <div>
                                <p className="text-sm font-bold text-text-primary">No credits, but still outbound</p>
                                <ul className="mt-1.5 space-y-0.5">
                                    {NON_CREDIT_WARNINGS.map((w) => (
                                        <li key={w} className="text-xs text-text-primary">• {w}</li>
                                    ))}
                                </ul>
                            </div>
                        </div>
                    )}

                    {!usingCsv && (
                        <div className="rounded-2xl border border-violet-200 dark:border-violet-900/50 p-4 sm:p-5">
                            <div className="mb-4">
                                <h3 className="text-sm font-black text-text-primary">Ideal customer profile</h3>
                                <p className="text-xs text-text-secondary mt-0.5">
                                    These are the exact filters Oppora searches with. They start from our house ICP for a managed
                                    office; change anything that does not fit this campaign.
                                </p>
                                {icpNote && <p className="text-xs font-bold text-violet-700 dark:text-violet-300 mt-2">{icpNote}</p>}
                            </div>
                            <AbmIcpEditor value={icp} onChange={setIcp} />
                        </div>
                    )}

                    <div className="rounded-xl border border-border bg-surface-elevated p-3 flex gap-2.5">
                        <Info className="w-4 h-4 text-blue-500 shrink-0 mt-0.5" />
                        <p className="text-xs text-text-primary">
                            Saving creates a draft. Nothing is searched, charged or sent. Open the draft, send it for review,
                            and once another CRM admin approves it the <strong>Run campaign</strong> button appears below the ICP.
                        </p>
                    </div>

                    {submitError && (
                        <div className="rounded-xl border border-rose-300/60 bg-rose-50 dark:bg-rose-950/20 p-3 flex gap-2.5">
                            <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                            <p className="text-xs text-text-primary">{submitError}</p>
                        </div>
                    )}

                    {justQueued && (
                        <div className="rounded-xl border border-emerald-300/60 bg-emerald-50 dark:bg-emerald-950/20 p-3 flex gap-2.5">
                            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                            <p className="text-xs text-text-primary">
                                Draft saved: <a href={`/crm/abm/requests/${justQueued.id}`} className="font-bold text-text-primary underline">{justQueued.campaign_name}</a>.
                                Open it and press <strong>Send for review</strong>. Nothing has been searched or sent.
                            </p>
                        </div>
                    )}

                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            disabled={!canSubmit || submitting}
                            onClick={submit}
                            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-violet-500 to-indigo-600 text-white text-sm font-bold shadow-md shadow-violet-500/25 disabled:opacity-40 disabled:cursor-not-allowed disabled:shadow-none hover:from-violet-600 hover:to-indigo-700 transition-all inline-flex items-center gap-2"
                        >
                            {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            {submitting ? 'Saving…' : 'Save draft'}
                        </button>
                        {!usingCsv && estimate && (
                            <span className="text-xs text-text-secondary">
                                Running it later will use about {estimate.credits} Oppora credits.
                            </span>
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
                                <tr className="text-[11px] text-text-secondary uppercase tracking-wider">
                                    <th className="text-left font-bold py-2.5 px-4">Campaign</th>
                                    <th className="text-left font-bold py-2.5 px-4">Property</th>
                                    <th className="text-left font-bold py-2.5 px-4">Area</th>
                                    <th className="text-left font-bold py-2.5 px-4">Source</th>
                                    <th className="text-left font-bold py-2.5 px-4">People</th>
                                    <th className="text-right font-bold py-2.5 px-4">Est. credits</th>
                                    <th className="text-left font-bold py-2.5 px-4">Status</th>
                                    <th className="text-left font-bold py-2.5 px-4">Requested</th>
                                    <th className="text-right font-bold py-2.5 px-4">Action</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                                {requests.map((r) => (
                                  <React.Fragment key={r.id}>
                                    <tr className="hover:bg-surface-elevated transition-colors">
                                        <td className="py-2.5 px-4">
                                            <a href={`/crm/abm/requests/${r.id}`} title="Open this run: every contact scraped, with full details"
                                                className="font-bold text-text-primary hover:text-violet-700 dark:hover:text-violet-300 hover:underline">
                                                {r.campaign_name}
                                            </a>
                                        </td>
                                        <td className="py-2.5 px-4 text-text-primary">{r.target_property_name || '—'}</td>
                                        <td className="py-2.5 px-4 text-text-primary">{r.target_area || '—'}</td>
                                        <td className="py-2.5 px-4 text-text-primary text-xs">
                                            {r.lead_source === 'csv' ? 'CSV upload' : 'Oppora'}
                                        </td>
                                        <td className="py-2.5 px-4 text-text-primary">
                                            {r.lead_source === 'csv' ? (r.csv_row_count ?? '—') : r.outreach_band}
                                        </td>
                                        <td className="py-2.5 px-4 text-right text-text-primary font-mono tabular-nums">
                                            {r.estimated_credits ?? '—'}
                                        </td>
                                        <td className="py-2.5 px-4">
                                            <button
                                                type="button"
                                                onClick={() => setOpenDetail(openDetail === r.id ? null : r.id)}
                                                aria-expanded={openDetail === r.id}
                                                title="What does this status mean, and where has it reached?"
                                                className={`text-[11px] font-black px-2 py-0.5 rounded inline-flex items-center gap-1 hover:ring-2 hover:ring-primary/30 transition-all cursor-pointer ${STATUS_STYLES[r.status] || STATUS_STYLES.cancelled}`}
                                            >
                                                {r.status}
                                                <ChevronDown className={`w-2.5 h-2.5 transition-transform ${openDetail === r.id ? 'rotate-180' : ''}`} />
                                            </button>
                                            {isReviewStatus(r.review_status) && r.review_status !== 'approved' && (
                                                <span className="ml-1.5 align-middle"><ReviewBadge status={r.review_status} /></span>
                                            )}
                                        </td>
                                        <td className="py-2.5 px-4 text-text-secondary text-xs">
                                            {new Date(r.requested_at).toLocaleDateString()}
                                        </td>
                                        <td className="py-2.5 px-4 text-right">
                                            {['queued', 'failed', 'running', 'sourcing'].includes(r.status) && (r.review_status ?? 'approved') === 'approved' ? (
                                                <button
                                                    type="button"
                                                    disabled={running === r.id}
                                                    onClick={() => runRequest(r)}
                                                    title={r.status === 'running' || r.status === 'sourcing'
                                                        ? 'Import the leads this run already found into ABM. Nothing is scraped or charged again.'
                                                        : r.lead_source === 'csv'
                                                            ? 'Import these leads straight into ABM'
                                                            : 'Find leads with Oppora, then import them into ABM. This spends Oppora credits.'}
                                                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold rounded-lg bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-sm shadow-emerald-500/25 hover:from-emerald-600 hover:to-teal-700 disabled:opacity-50 transition-all"
                                                >
                                                    {running === r.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                                                    {running === r.id
                                                        ? (r.lead_source === 'csv' || r.status !== 'queued' ? 'Importing…' : 'Finding…')
                                                        : r.status === 'running' || r.status === 'sourcing'
                                                            ? 'Import now'
                                                            : r.status === 'failed'
                                                                ? 'Retry'
                                                                : (r.lead_source === 'csv' ? 'Run intake' : 'Find & run')}
                                                </button>
                                            ) : null}
                                            <a
                                                href={`/crm/abm/requests/${r.id}`}
                                                title="Every contact in this run, with full details and live progress"
                                                className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold rounded-lg border border-border bg-surface text-text-primary hover:border-violet-400 hover:bg-surface-elevated transition-colors ${['queued', 'failed', 'running', 'sourcing'].includes(r.status) && (r.review_status ?? 'approved') === 'approved' ? 'ml-1.5' : ''}`}
                                            >
                                                {(r.review_status ?? 'approved') === 'approved' ? 'Open' : 'Review'} <ExternalLink className="w-3 h-3" />
                                            </a>
                                        </td>
                                    </tr>
                                    {openDetail === r.id && (
                                        <tr>
                                            <td colSpan={9} className="px-4 pb-3">
                                                <AbmRequestDetail request={r as RequestDetail} />
                                            </td>
                                        </tr>
                                    )}
                                    {runMsg?.id === r.id && (
                                        <tr>
                                            <td colSpan={9} className="px-4 pb-2.5">
                                                <p className={`text-xs ${runMsg.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                                                    {runMsg.text}
                                                </p>
                                            </td>
                                        </tr>
                                    )}
                                  </React.Fragment>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
}
