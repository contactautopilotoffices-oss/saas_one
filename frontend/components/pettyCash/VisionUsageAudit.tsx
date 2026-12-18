'use client';

import { SkeletonList } from '@/frontend/components/ui/Skeleton';
import { useEffect, useState, useMemo } from 'react';
import {
    Sparkles,
    RefreshCw,
    Search,
    ChevronDown,
    ChevronUp,
    ExternalLink,
    ShieldCheck,
    CheckCircle2,
    Clock,
    ArrowUpRight
} from 'lucide-react';
import { inr } from '@/frontend/lib/pettyCash/roles';
import { pcCached, pcLoad } from './workflowTypes';

interface ScanItem {
    id: string;
    createdAt: string;
    actorName: string;
    fileName?: string;
    tokens: number;
    model: string;
    confidence?: number;
    extractedAmount?: number | null;
}

interface RequestUsage {
    requestId: string;
    requestNo: string;
    requesterName: string;
    status: string;
    amountRequested: number;
    scanCount: number;
    totalTokens: number;
    promptTokens: number;
    completionTokens: number;
    latestScanAt: string;
    models: string[];
    scans: ScanItem[];
}

interface VisionUsageResponse {
    ok: boolean;
    summary: {
        total_scans: number;
        total_tokens: number;
        prompt_tokens: number;
        completion_tokens: number;
        estimated_cost_inr: number;
        model_breakdown: Record<string, { count: number; tokens: number }>;
    };
    per_request: RequestUsage[];
    recent_scans: Array<{
        id: string;
        requestId?: string;
        requestNo: string;
        actorName: string;
        createdAt: string;
        model: string;
        tokens: number;
        fileName?: string;
        confidence?: number;
        extractedAmount?: number | null;
    }>;
}

export default function VisionUsageAudit({
    org,
    onOpenRequest
}: {
    org: string;
    onOpenRequest: (id: string) => void;
}) {
    // A visit already loaded this tab: show the kept metrics at once (cleared after any petty cash change or Refresh).
    const url = `/api/petty-cash/vision-usage?org_id=${org}`;
    const [data, setData] = useState<VisionUsageResponse | null>(() => pcCached<VisionUsageResponse>(url) ?? null);
    const [loading, setLoading] = useState(() => !pcCached(url));
    const [error, setError] = useState('');
    const [search, setSearch] = useState('');
    const [expandedRequest, setExpandedRequest] = useState<string | null>(null);

    const loadMetrics = async (force = false) => {
        const cached = force ? undefined : pcCached<VisionUsageResponse>(url);
        if (cached) {
            setData(cached);
            setLoading(false);
            return;
        }
        setLoading(true);
        setError('');
        try {
            const res = await pcLoad<VisionUsageResponse>(url);
            setData(res);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Failed to load Vision usage metrics');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void loadMetrics();
    }, [org]);

    const filteredRequests = useMemo(() => {
        if (!data?.per_request) return [];
        if (!search.trim()) return data.per_request;
        const q = search.toLowerCase().trim();
        return data.per_request.filter(
            r => r.requestNo.toLowerCase().includes(q) || r.requesterName.toLowerCase().includes(q)
        );
    }, [data?.per_request, search]);

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                        <span>AI audit & token usage</span>
                        <span className="pc-status" data-status="approved">Org Super Admin</span>
                    </div>
                    <h2 className="!text-[17px] mt-1">
                        Vision Model Tracking Per Request
                    </h2>
                    <p className="text-sm text-text-secondary mt-1">
                        Auditing multimodal OCR scans, token consumption, and model inference costs across all petty cash claims.
                    </p>
                </div>
                <button
                    type="button"
                    aria-label="Refresh metrics"
                    disabled={loading}
                    onClick={() => void loadMetrics(true)}
                    className="pc-icon-btn"
                >
                    <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
                </button>
            </div>

            {error && (
                <div role="alert" className="pc-alert">
                    {error}
                </div>
            )}

            {/* KPI Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="pc-panel pc-tile">
                    <p className="pc-tile-l">Total OCR scans</p>
                    <p className="pc-tile-v">{loading ? '…' : data?.summary.total_scans || 0}</p>
                    <p className="pc-tile-s">Across {data?.per_request.length || 0} petty cash requests</p>
                </div>
                <div className="pc-panel pc-tile">
                    <p className="pc-tile-l">Tokens consumed</p>
                    <p className="pc-tile-v">{loading ? '…' : (data?.summary.total_tokens || 0).toLocaleString()}</p>
                    <p className="pc-tile-s">Prompt {(data?.summary.prompt_tokens || 0).toLocaleString()} · Completion {(data?.summary.completion_tokens || 0).toLocaleString()}</p>
                </div>
                <div className="pc-panel pc-tile">
                    <p className="pc-tile-l">Primary vision model</p>
                    <p className="pc-tile-v !text-[20px] truncate">{Object.keys(data?.summary.model_breakdown || {})[0] || 'glm-5.3-flash'}</p>
                    <p className="pc-tile-s flex items-center gap-1"><ShieldCheck size={12} /> Active multimodal endpoint</p>
                </div>
                <div className="pc-panel pc-tile pc-tile-hero">
                    <p className="pc-tile-l">Est. inference cost</p>
                    <p className="pc-tile-v">{loading ? '…' : `₹${(data?.summary.estimated_cost_inr || 0).toFixed(2)}`}</p>
                    <p className="pc-tile-s">Calculated at ~₹0.04 / 1k tokens</p>
                </div>
            </div>

            {/* Per-Request Usage Table Card */}
            <div className="pc-panel p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-[#30363d]">
                    <div>
                        <span className="text-xs text-text-secondary">Per-request breakdown</span>
                        <h3 className="!text-[17px] text-slate-900 dark:text-white">
                            Vision AI Usage by Request
                        </h3>
                    </div>

                    <div className="relative min-w-[240px]">
                        <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            type="text"
                            placeholder="Search by Request No or Requester…"
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            className="pc-input !mt-0 !min-h-9 !py-1.5 !pl-9"
                        />
                    </div>
                </div>

                {loading ? (
                    <SkeletonList rows={5} columns={6} label="Loading usage breakdown per request…" />
                ) : filteredRequests.length === 0 ? (
                    <div className="py-12 text-center text-slate-400 space-y-1">
                        <Sparkles size={24} className="mx-auto opacity-40" />
                        <p className="text-sm font-bold">No Vision OCR scans recorded yet</p>
                        <p className="text-xs">When users upload receipts or payment screenshots, usage will be tracked here per request.</p>
                    </div>
                ) : (
                    <div className="divide-y divide-slate-100 dark:divide-[#30363d] overflow-x-auto">
                        <table className="w-full text-left text-xs">
                            <thead>
                                <tr className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                                    <th className="py-2.5 px-3">Request</th>
                                    <th className="py-2.5 px-3">Requester</th>
                                    <th className="py-2.5 px-3">Status</th>
                                    <th className="py-2.5 px-3 text-right">Scans</th>
                                    <th className="py-2.5 px-3 text-right">Total Tokens</th>
                                    <th className="py-2.5 px-3 text-right">Est. Cost</th>
                                    <th className="py-2.5 px-3">Latest Scan</th>
                                    <th className="py-2.5 px-3 text-center">Action</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-[#30363d]/60">
                                {filteredRequests.map(req => {
                                    const isExpanded = expandedRequest === req.requestId;
                                    const costInr = (req.totalTokens / 1000) * 0.04;
                                    const dateStr = new Date(req.latestScanAt).toLocaleDateString('en-IN', {
                                        day: 'numeric',
                                        month: 'short',
                                        hour: '2-digit',
                                        minute: '2-digit'
                                    });

                                    return (
                                        <>
                                            <tr key={req.requestId} className="hover:bg-slate-50/70 dark:hover:bg-[#21262d]/50 transition-colors">
                                                <td className="py-3 px-3 font-black text-slate-900 dark:text-white">
                                                    <button
                                                        type="button"
                                                        onClick={() => onOpenRequest(req.requestId)}
                                                        className="text-primary hover:underline font-black flex items-center gap-1"
                                                    >
                                                        {req.requestNo}
                                                        <ArrowUpRight size={12} />
                                                    </button>
                                                </td>
                                                <td className="py-3 px-3 font-semibold text-slate-800 dark:text-slate-200">
                                                    {req.requesterName}
                                                </td>
                                                <td className="py-3 px-3">
                                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                                        {req.status}
                                                    </span>
                                                </td>
                                                <td className="py-3 px-3 text-right font-black text-slate-900 dark:text-white tabular-nums">
                                                    {req.scanCount}
                                                </td>
                                                <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900 dark:text-white">
                                                    <span className="font-bold">{req.totalTokens.toLocaleString()}</span>
                                                    <span className="text-[10px] text-slate-400 block font-sans">
                                                        P: {req.promptTokens.toLocaleString()} / C: {req.completionTokens.toLocaleString()}
                                                    </span>
                                                </td>
                                                <td className="py-3 px-3 text-right font-black text-emerald-600 dark:text-emerald-400 tabular-nums">
                                                    ₹{costInr.toFixed(3)}
                                                </td>
                                                <td className="py-3 px-3 text-slate-500 text-[11px]">
                                                    {dateStr}
                                                </td>
                                                <td className="py-3 px-3 text-center">
                                                    <button
                                                        type="button"
                                                        onClick={() => setExpandedRequest(isExpanded ? null : req.requestId)}
                                                        className="p-1 rounded-lg hover:bg-slate-200 dark:hover:bg-[#30363d] text-slate-500"
                                                        title="Toggle scan details"
                                                    >
                                                        {isExpanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                                                    </button>
                                                </td>
                                            </tr>

                                            {/* Expanded Detailed Audit Log per Request */}
                                            {isExpanded && (
                                                <tr key={`${req.requestId}-details`} className="bg-slate-50/50 dark:bg-[#12161c]">
                                                    <td colSpan={8} className="p-4 space-y-2">
                                                        <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 dark:text-slate-300">
                                                            <span>Individual OCR Scans for {req.requestNo}:</span>
                                                            <span className="text-[10px] uppercase tracking-wider text-slate-400">
                                                                Model: {req.models.join(', ')}
                                                            </span>
                                                        </div>
                                                        <div className="space-y-1.5">
                                                            {req.scans.map((scan, idx) => (
                                                                <div
                                                                    key={scan.id || idx}
                                                                    className="p-2.5 rounded-xl bg-white dark:bg-[#161b22] border border-slate-200 dark:border-[#30363d] flex flex-wrap items-center justify-between gap-2 text-xs"
                                                                >
                                                                    <div className="flex items-center gap-2">
                                                                        <Sparkles size={13} className="text-primary" />
                                                                        <span className="font-semibold text-slate-900 dark:text-white">
                                                                            {scan.fileName || 'Receipt Image'}
                                                                        </span>
                                                                        {scan.extractedAmount && (
                                                                            <span className="px-1.5 py-0.2 rounded bg-emerald-500/10 text-emerald-600 font-bold text-[10px]">
                                                                                ₹{scan.extractedAmount}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div className="flex items-center gap-3 text-[11px] font-mono">
                                                                        <span className="text-slate-500">
                                                                            {scan.tokens} tokens
                                                                        </span>
                                                                        <span className="text-emerald-600 font-bold">
                                                                            {scan.confidence || 80}% confidence
                                                                        </span>
                                                                        <span className="text-slate-400 text-[10px] font-sans">
                                                                            {new Date(scan.createdAt).toLocaleTimeString('en-IN', { timeStyle: 'short' })}
                                                                        </span>
                                                                    </div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </td>
                                                </tr>
                                            )}
                                        </>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
