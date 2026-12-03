'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Trash2, Save, RefreshCw, Sparkles } from 'lucide-react';
import { CostMappingRule, ReimbSettings, inr } from './types';

interface Props {
    orgId: string;
    settings: ReimbSettings;
    onSettingsUpdated: (rules: CostMappingRule[]) => void;
}

interface BreakdownRow {
    cost_center: string;
    gl_code: string;
    total: number;
    count: number;
}

export default function CostMappingPanel({ orgId, settings, onSettingsUpdated }: Props) {
    const [rules, setRules] = useState<CostMappingRule[]>(settings.cost_mappings || []);
    const [breakdown, setBreakdown] = useState<BreakdownRow[]>([]);
    const [unmapped, setUnmapped] = useState({ count: 0, amount: 0 });
    const [aiUsage, setAiUsage] = useState({ checked_count: 0, tokens: 0, cost_usd: 0 });
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [msg, setMsg] = useState<string | null>(null);

    const loadData = useCallback(async () => {
        setLoading(true);
        try {
            const res = await fetch(`/api/reimbursements/cost-mapping?org_id=${encodeURIComponent(orgId)}`);
            const data = await res.json();
            if (res.ok) {
                setRules(data.cost_mappings || []);
                setBreakdown(data.breakdown || []);
                setUnmapped(data.unmapped || { count: 0, amount: 0 });
                setAiUsage(data.ai_usage || { checked_count: 0, tokens: 0, cost_usd: 0 });
            }
        } finally {
            setLoading(false);
        }
    }, [orgId]);

    useEffect(() => {
        loadData();
    }, [loadData]);

    const addRule = () => {
        setRules((prev) => [
            ...prev,
            {
                id: `rule_${Date.now()}`,
                category: settings.categories[0] || 'Misc',
                property_name: '',
                cost_center: '',
                gl_code: '',
                department: '',
            },
        ]);
    };

    const updateRule = (idx: number, patch: Partial<CostMappingRule>) => {
        setRules((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
    };

    const saveRules = async (applyToExisting: boolean) => {
        setSaving(true);
        setMsg(null);
        try {
            const res = await fetch('/api/reimbursements/cost-mapping', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    organization_id: orgId,
                    cost_mappings: rules,
                    apply_to_existing: applyToExisting,
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to save mapping');
            onSettingsUpdated(data.cost_mappings || []);
            setMsg(
                applyToExisting
                    ? `Saved & applied mapping to ${data.updated_items || 0} existing rows.`
                    : 'Cost mapping rules saved.',
            );
            await loadData();
        } catch (err) {
            setMsg(err instanceof Error ? err.message : 'Failed to save');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="space-y-5">
            {/* Rules Table */}
            <div className="bg-surface border border-border rounded-2xl p-5 space-y-4 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h2 className="text-base font-extrabold">Cost Mapping Rules</h2>
                        <p className="text-xs text-text-secondary">
                            Map each expense Category (and optional Property/Site) to a Cost Center & GL Code.
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <button
                            type="button"
                            onClick={loadData}
                            className="p-2 border border-border rounded-xl hover:bg-surface-elevated"
                            title="Refresh"
                        >
                            <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                        <button
                            type="button"
                            onClick={addRule}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold border border-border rounded-xl bg-surface-elevated hover:bg-background"
                        >
                            <Plus className="w-3.5 h-3.5" />
                            Add Mapping Rule
                        </button>
                    </div>
                </div>

                <div className="overflow-x-auto border border-border rounded-xl">
                    <table className="w-full text-xs border-collapse">
                        <thead>
                            <tr className="bg-surface-elevated border-b border-border text-left text-[11px] font-bold uppercase tracking-wider text-text-secondary">
                                <th className="px-3 py-2.5 border-r border-border">Category</th>
                                <th className="px-3 py-2.5 border-r border-border">Property / Site (blank = All)</th>
                                <th className="px-3 py-2.5 border-r border-border">Cost Center</th>
                                <th className="px-3 py-2.5 border-r border-border">GL / Account Code</th>
                                <th className="px-3 py-2.5 border-r border-border">Department</th>
                                <th className="px-2 py-2.5 w-10"></th>
                            </tr>
                        </thead>
                        <tbody>
                            {rules.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className="px-4 py-6 text-center text-text-secondary">
                                        No mapping rules yet. Click &ldquo;Add Mapping Rule&rdquo; to map categories to Cost Centers &amp; GL codes.
                                    </td>
                                </tr>
                            ) : (
                                rules.map((r, idx) => (
                                    <tr key={r.id} className="border-b border-border last:border-b-0">
                                        <td className="p-0 border-r border-border">
                                            <select
                                                value={r.category}
                                                onChange={(e) => updateRule(idx, { category: e.target.value })}
                                                className="w-full px-2.5 py-2 bg-transparent focus:outline-none"
                                            >
                                                {settings.categories.map((c) => (
                                                    <option key={c} value={c}>{c}</option>
                                                ))}
                                            </select>
                                        </td>
                                        <td className="p-0 border-r border-border">
                                            <input
                                                type="text"
                                                value={r.property_name || ''}
                                                onChange={(e) => updateRule(idx, { property_name: e.target.value })}
                                                placeholder="All sites"
                                                className="w-full px-2.5 py-2 bg-transparent focus:outline-none"
                                            />
                                        </td>
                                        <td className="p-0 border-r border-border">
                                            <input
                                                type="text"
                                                value={r.cost_center}
                                                onChange={(e) => updateRule(idx, { cost_center: e.target.value })}
                                                placeholder="e.g. CC-OPS-BLR"
                                                className="w-full px-2.5 py-2 bg-transparent focus:outline-none font-semibold"
                                            />
                                        </td>
                                        <td className="p-0 border-r border-border">
                                            <input
                                                type="text"
                                                value={r.gl_code}
                                                onChange={(e) => updateRule(idx, { gl_code: e.target.value })}
                                                placeholder="e.g. 51020-Travel"
                                                className="w-full px-2.5 py-2 bg-transparent focus:outline-none font-mono"
                                            />
                                        </td>
                                        <td className="p-0 border-r border-border">
                                            <input
                                                type="text"
                                                value={r.department || ''}
                                                onChange={(e) => updateRule(idx, { department: e.target.value })}
                                                placeholder="Operations"
                                                className="w-full px-2.5 py-2 bg-transparent focus:outline-none"
                                            />
                                        </td>
                                        <td className="px-2 py-1 text-center">
                                            <button
                                                type="button"
                                                onClick={() => setRules((prev) => prev.filter((_, i) => i !== idx))}
                                                className="text-text-tertiary hover:text-red-600"
                                            >
                                                <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>

                {msg && <p className="text-xs font-semibold text-primary">{msg}</p>}

                <div className="flex flex-wrap gap-2">
                    <button
                        type="button"
                        disabled={saving}
                        onClick={() => saveRules(false)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold border border-border rounded-xl bg-surface-elevated hover:bg-background"
                    >
                        <Save className="w-3.5 h-3.5" />
                        Save Rules
                    </button>
                    <button
                        type="button"
                        disabled={saving}
                        onClick={() => saveRules(true)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-primary text-white rounded-xl hover:opacity-90 disabled:opacity-50"
                    >
                        Save &amp; Apply to Existing Claims
                    </button>
                </div>
            </div>

            {/* Live Cost Breakdown + AI Usage */}
            <div className="grid md:grid-cols-3 gap-4">
                <div className="md:col-span-2 bg-surface border border-border rounded-2xl p-5 space-y-3 shadow-sm">
                    <div className="flex items-center justify-between">
                        <h3 className="text-sm font-extrabold">Approved &amp; Paid Spend by Cost Center</h3>
                        {unmapped.count > 0 && (
                            <span className="text-xs font-semibold text-amber-700">
                                Unmapped: {unmapped.count} rows ({inr(unmapped.amount)})
                            </span>
                        )}
                    </div>
                    {loading ? (
                        <p className="text-xs text-text-secondary">Loading breakdown...</p>
                    ) : breakdown.length === 0 ? (
                        <p className="text-xs text-text-secondary">No mapped approved/paid transactions yet.</p>
                    ) : (
                        <table className="w-full text-xs border-collapse">
                            <thead>
                                <tr className="border-b border-border text-left text-[11px] font-bold uppercase text-text-secondary">
                                    <th className="py-2">Cost Center</th>
                                    <th className="py-2">GL Code</th>
                                    <th className="py-2 text-right">Rows</th>
                                    <th className="py-2 text-right">Total</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border">
                                {breakdown.map((b) => (
                                    <tr key={`${b.cost_center}|${b.gl_code}`}>
                                        <td className="py-2 font-semibold">{b.cost_center}</td>
                                        <td className="py-2 font-mono text-text-secondary">{b.gl_code || '—'}</td>
                                        <td className="py-2 text-right">{b.count}</td>
                                        <td className="py-2 text-right font-mono font-bold text-primary">{inr(b.total)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </div>

                <div className="bg-surface border border-border rounded-2xl p-5 space-y-2 shadow-sm">
                    <h3 className="text-sm font-extrabold flex items-center gap-1.5">
                        <Sparkles className="w-4 h-4 text-primary" />
                        AI Bill Check Cost
                    </h3>
                    <p className="text-xs text-text-secondary">Vision AI verification usage across uploaded bills.</p>
                    <div className="pt-2 space-y-1.5 text-xs">
                        <div className="flex justify-between">
                            <span className="text-text-secondary">Bills Scanned</span>
                            <span className="font-bold">{aiUsage.checked_count}</span>
                        </div>
                        <div className="flex justify-between">
                            <span className="text-text-secondary">Total Tokens</span>
                            <span className="font-mono font-bold">{aiUsage.tokens.toLocaleString()}</span>
                        </div>
                        <div className="flex justify-between">
                            <span className="text-text-secondary">Estimated API Cost</span>
                            <span className="font-mono font-bold text-primary">${aiUsage.cost_usd.toFixed(4)}</span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
