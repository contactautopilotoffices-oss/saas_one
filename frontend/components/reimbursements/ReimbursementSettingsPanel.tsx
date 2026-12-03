'use client';

import React, { useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { ReimbSettings, ReimbColumnDef } from './types';

interface Props {
    orgId: string;
    settings: ReimbSettings;
    onSaved: (updated: ReimbSettings) => void;
}

export default function ReimbursementSettingsPanel({ orgId, settings, onSaved }: Props) {
    const [categoriesText, setCategoriesText] = useState(settings.categories.join(', '));
    const [modesText, setModesText] = useState(settings.payment_modes.join(', '));
    const [billAbove, setBillAbove] = useState(String(settings.bill_required_above ?? 0));
    const [allowCustom, setAllowCustom] = useState(settings.allow_custom_columns);
    const [columns, setColumns] = useState<ReimbColumnDef[]>(settings.columns);
    const [newColLabel, setNewColLabel] = useState('');
    const [newColType, setNewColType] = useState<'text' | 'number' | 'date'>('text');
    const [saving, setSaving] = useState(false);
    const [msg, setMsg] = useState<string | null>(null);

    const addOrgColumn = () => {
        const label = newColLabel.trim();
        if (!label) return;
        const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `col_${Date.now()}`;
        if (columns.some((c) => c.key === key)) return;
        setColumns((prev) => [...prev, { key, label, type: newColType, enabled: true, required: false, system: false }]);
        setNewColLabel('');
    };

    const handleSave = async () => {
        setSaving(true);
        setMsg(null);
        try {
            const categories = categoriesText.split(',').map((s) => s.trim()).filter(Boolean);
            const payment_modes = modesText.split(',').map((s) => s.trim()).filter(Boolean);
            const res = await fetch('/api/reimbursements/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    organization_id: orgId,
                    categories,
                    payment_modes,
                    bill_required_above: Number(billAbove || 0),
                    allow_custom_columns: allowCustom,
                    columns,
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to save settings');
            onSaved(data.settings);
            setMsg('Settings saved');
        } catch (err) {
            setMsg(err instanceof Error ? err.message : 'Failed to save');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="bg-surface border border-border rounded-2xl p-5 space-y-5 shadow-sm max-w-3xl">
            <div>
                <h2 className="text-base font-extrabold">Reimbursement Configuration</h2>
                <p className="text-xs text-text-secondary">Configure categories, bill rules, and Excel sheet columns for your organization.</p>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
                <div>
                    <label className="block text-xs font-bold text-text-secondary mb-1">Categories (comma-separated)</label>
                    <input
                        type="text"
                        value={categoriesText}
                        onChange={(e) => setCategoriesText(e.target.value)}
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-xl"
                    />
                </div>
                <div>
                    <label className="block text-xs font-bold text-text-secondary mb-1">Payment Modes (comma-separated)</label>
                    <input
                        type="text"
                        value={modesText}
                        onChange={(e) => setModesText(e.target.value)}
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-xl"
                    />
                </div>
                <div>
                    <label className="block text-xs font-bold text-text-secondary mb-1">
                        Require Bill Proof Above (Rs.) — 0 = optional
                    </label>
                    <input
                        type="number"
                        min="0"
                        value={billAbove}
                        onChange={(e) => setBillAbove(e.target.value)}
                        className="w-full px-3 py-2 text-xs bg-background border border-border rounded-xl"
                    />
                </div>
                <div className="flex items-center gap-2 pt-5">
                    <input
                        id="allow-custom-cols"
                        type="checkbox"
                        checked={allowCustom}
                        onChange={(e) => setAllowCustom(e.target.checked)}
                        className="rounded border-border"
                    />
                    <label htmlFor="allow-custom-cols" className="text-xs font-bold">
                        Allow employees to add custom columns while filling sheet
                    </label>
                </div>
            </div>

            <div className="space-y-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-text-secondary">Sheet Columns</h3>
                <div className="border border-border rounded-xl divide-y divide-border">
                    {columns.map((col, idx) => (
                        <div key={col.key} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                            <div className="flex items-center gap-2.5">
                                <input
                                    type="checkbox"
                                    checked={col.enabled}
                                    disabled={col.required}
                                    onChange={(e) =>
                                        setColumns((prev) =>
                                            prev.map((c, i) => (i === idx ? { ...c, enabled: e.target.checked } : c)),
                                        )
                                    }
                                />
                                <input
                                    type="text"
                                    value={col.label}
                                    onChange={(e) =>
                                        setColumns((prev) =>
                                            prev.map((c, i) => (i === idx ? { ...c, label: e.target.value } : c)),
                                        )
                                    }
                                    className="px-2 py-1 bg-background border border-border rounded-lg font-semibold"
                                />
                                <span className="text-text-tertiary uppercase text-[10px]">{col.type}</span>
                            </div>
                            {!col.system && (
                                <button
                                    type="button"
                                    onClick={() => setColumns((prev) => prev.filter((_, i) => i !== idx))}
                                    className="text-text-tertiary hover:text-red-600"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>
                    ))}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2">
                    <input
                        type="text"
                        value={newColLabel}
                        onChange={(e) => setNewColLabel(e.target.value)}
                        placeholder="New default column name (e.g. PAX, From-To)"
                        className="px-3 py-1.5 text-xs bg-background border border-border rounded-xl flex-1 min-w-[200px]"
                    />
                    <select
                        value={newColType}
                        onChange={(e) => setNewColType(e.target.value as 'text' | 'number' | 'date')}
                        className="px-2.5 py-1.5 text-xs bg-background border border-border rounded-xl"
                    >
                        <option value="text">Text</option>
                        <option value="number">Number</option>
                        <option value="date">Date</option>
                    </select>
                    <button
                        type="button"
                        onClick={addOrgColumn}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-bold border border-border rounded-xl bg-surface-elevated hover:bg-background"
                    >
                        <Plus className="w-3.5 h-3.5" />
                        Add Column
                    </button>
                </div>
            </div>

            {msg && <p className="text-xs font-semibold text-primary">{msg}</p>}

            <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-primary text-white rounded-xl hover:opacity-90 disabled:opacity-50"
            >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Settings'}
            </button>
        </div>
    );
}
