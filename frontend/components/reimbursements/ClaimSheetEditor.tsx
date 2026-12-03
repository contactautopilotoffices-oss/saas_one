'use client';

import React, { useState, useMemo } from 'react';
import { Plus, Trash2, Upload, FileSpreadsheet, Send, Save, Paperclip, X, AlertTriangle, Columns3 } from 'lucide-react';
import {
    ReimbSettings,
    ReimbItem,
    CustomColumnDef,
    OrgMember,
    AI_CHECK_META,
    inr,
    parseTabularExpenseText,
} from './types';

interface ClaimSheetEditorProps {
    orgId: string;
    settings: ReimbSettings;
    members: OrgMember[];
    initialClaimId?: string | null;
    initialTitle?: string;
    initialManagerId?: string;
    initialItems?: ReimbItem[];
    initialCustomColumns?: CustomColumnDef[];
    onSaved: () => void;
    onCancel: () => void;
}

const emptyRow = (settings: ReimbSettings): ReimbItem => ({
    expense_date: new Date().toISOString().slice(0, 10),
    category: settings.categories[0] || 'Misc',
    description: '',
    property_name: '',
    payment_mode: settings.payment_modes[0] || 'UPI',
    amount: '',
    bill_url: null,
    bill_name: null,
    signed_url: null,
    custom_fields: {},
});

export default function ClaimSheetEditor({
    orgId,
    settings,
    members,
    initialClaimId,
    initialTitle = '',
    initialManagerId = '',
    initialItems,
    initialCustomColumns = [],
    onSaved,
    onCancel,
}: ClaimSheetEditorProps) {
    const [title, setTitle] = useState(initialTitle);
    const [managerId, setManagerId] = useState(initialManagerId);
    const [items, setItems] = useState<ReimbItem[]>(
        initialItems && initialItems.length ? initialItems : [emptyRow(settings)],
    );
    const [customCols, setCustomCols] = useState<CustomColumnDef[]>(initialCustomColumns);
    const [showColModal, setShowColModal] = useState(false);
    const [newColLabel, setNewColLabel] = useState('');
    const [newColType, setNewColType] = useState<'text' | 'number' | 'date'>('text');
    const [showPasteModal, setShowPasteModal] = useState(false);
    const [pasteText, setPasteText] = useState('');
    const [uploadingIdx, setUploadingIdx] = useState<number | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const activeSystemCols = useMemo(
        () => settings.columns.filter((c) => c.enabled),
        [settings.columns],
    );

    const totalAmount = useMemo(
        () => items.reduce((s, r) => s + (Number(r.amount) || 0), 0),
        [items],
    );

    const duplicateIndices = useMemo(() => {
        const seen = new Map<string, number>();
        const dups = new Set<number>();
        items.forEach((it, idx) => {
            const key = `${it.expense_date}|${Number(it.amount) || 0}|${it.description.trim().toLowerCase()}`;
            if (!it.description.trim() || !(Number(it.amount) > 0)) return;
            if (seen.has(key)) {
                dups.add(seen.get(key)!);
                dups.add(idx);
            } else {
                seen.set(key, idx);
            }
        });
        return dups;
    }, [items]);

    const updateRow = (idx: number, patch: Partial<ReimbItem>) => {
        setItems((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
    };

    const updateCustomField = (idx: number, key: string, value: string) => {
        setItems((prev) =>
            prev.map((r, i) =>
                i === idx ? { ...r, custom_fields: { ...(r.custom_fields || {}), [key]: value } } : r,
            ),
        );
    };

    const handleAddCustomColumn = () => {
        const label = newColLabel.trim();
        if (!label) return;
        const key = label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `col_${Date.now()}`;
        if (customCols.some((c) => c.key === key) || activeSystemCols.some((c) => c.key === key)) {
            setError(`Column "${label}" already exists`);
            return;
        }
        setCustomCols((prev) => [...prev, { key, label, type: newColType }]);
        setNewColLabel('');
        setNewColType('text');
        setShowColModal(false);
    };

    const handleRemoveCustomColumn = (key: string) => {
        setCustomCols((prev) => prev.filter((c) => c.key !== key));
    };

    const handleBillUpload = async (idx: number, file: File) => {
        setUploadingIdx(idx);
        setError(null);
        try {
            const row = items[idx];
            const fd = new FormData();
            fd.append('file', file);
            if (row?.amount) fd.append('expected_amount', String(row.amount));
            if (row?.expense_date) fd.append('expected_date', row.expense_date);
            const res = await fetch(`/api/reimbursements/upload?org_id=${encodeURIComponent(orgId)}`, {
                method: 'POST',
                body: fd,
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Upload failed');
            updateRow(idx, {
                bill_url: data.file_url,
                bill_name: data.file_name,
                bill_hash: data.bill_hash || null,
                ai_check: data.ai_check || null,
                signed_url: data.signed_url,
            });
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Upload failed');
        } finally {
            setUploadingIdx(null);
        }
    };

    const handleImportCsvText = (raw: string) => {
        const parsed = parseTabularExpenseText(raw, settings.categories);
        if (parsed.length === 0) {
            setError('Could not detect valid rows (need Date, Description, and positive Amount).');
            return;
        }
        setItems((prev) => {
            const nonEmpty = prev.filter((r) => r.description.trim() || Number(r.amount) > 0);
            return [...nonEmpty, ...parsed];
        });
        setPasteText('');
        setShowPasteModal(false);
        setError(null);
    };

    const handleCsvFile = async (file: File) => {
        const text = await file.text();
        handleImportCsvText(text);
    };

    const handleSave = async (submit: boolean) => {
        setError(null);
        if (!title.trim()) return setError('Please enter a claim title (e.g. "Nov 2026 Site Travel")');
        if (!managerId) return setError('Please assign a Manager');

        setSaving(true);
        try {
            const payload = {
                organization_id: orgId,
                title: title.trim(),
                manager_id: managerId,
                custom_columns: customCols,
                items: items.map((it) => ({
                    ...it,
                    amount: Number(it.amount || 0),
                })),
            };

            const url = initialClaimId
                ? `/api/reimbursements/claims/${initialClaimId}`
                : '/api/reimbursements/claims';
            const method = initialClaimId ? 'PATCH' : 'POST';
            const body = initialClaimId
                ? { ...payload, action: submit ? 'submit_draft' : 'update_draft' }
                : { ...payload, submit };

            const res = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to save claim');
            onSaved();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to save claim');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="bg-surface border border-border rounded-2xl p-4 sm:p-5 space-y-4 shadow-sm">
            {/* Top metadata bar */}
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-wrap gap-3 flex-1 min-w-[260px]">
                    <div className="flex-1 min-w-[220px]">
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-text-secondary mb-1">
                            Claim Title
                        </label>
                        <input
                            type="text"
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                            placeholder="e.g. Nov 2026 Travel & Site Expenses"
                            className="w-full px-3 py-2 text-sm bg-background border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/30"
                        />
                    </div>
                    <div className="w-full sm:w-64">
                        <label className="block text-[11px] font-bold uppercase tracking-wider text-text-secondary mb-1">
                            Assign Manager
                        </label>
                        <select
                            value={managerId}
                            onChange={(e) => setManagerId(e.target.value)}
                            className="w-full px-3 py-2 text-sm bg-background border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/30"
                        >
                            <option value="">Select manager...</option>
                            {members.map((m) => (
                                <option key={m.id} value={m.id}>
                                    {m.full_name} {m.role ? `(${m.role})` : ''}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-border rounded-xl bg-surface-elevated hover:bg-background cursor-pointer">
                        <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                        Import CSV
                        <input
                            type="file"
                            accept=".csv,.txt"
                            className="hidden"
                            onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) handleCsvFile(f);
                                e.target.value = '';
                            }}
                        />
                    </label>
                    <button
                        type="button"
                        onClick={() => setShowPasteModal(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-border rounded-xl bg-surface-elevated hover:bg-background"
                    >
                        Paste Excel / CSV
                    </button>
                    {settings.allow_custom_columns && (
                        <button
                            type="button"
                            onClick={() => setShowColModal(true)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-bold border border-primary/30 text-primary rounded-xl bg-primary/5 hover:bg-primary/10"
                        >
                            <Columns3 className="w-3.5 h-3.5" />
                            + Add Column
                        </button>
                    )}
                </div>
            </div>

            {error && (
                <div className="px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 text-xs font-semibold">
                    {error}
                </div>
            )}

            {settings.bill_required_above > 0 && (
                <p className="text-xs text-text-secondary">
                    Policy: Bill proof is required for any row ≥ <span className="font-bold">{inr(settings.bill_required_above)}</span>.
                </p>
            )}

            {/* Excel-like Spreadsheet Table */}
            <div className="overflow-x-auto border border-border rounded-xl">
                <table className="w-full text-xs border-collapse">
                    <thead>
                        <tr className="bg-surface-elevated border-b border-border text-left text-[11px] font-bold uppercase tracking-wider text-text-secondary">
                            <th className="px-2 py-2.5 border-r border-border w-9 text-center">#</th>
                            {activeSystemCols.map((col) => (
                                <th key={col.key} className="px-2.5 py-2.5 border-r border-border whitespace-nowrap">
                                    {col.label}
                                    {col.required && <span className="text-red-500 ml-0.5">*</span>}
                                </th>
                            ))}
                            {customCols.map((col) => (
                                <th key={col.key} className="px-2.5 py-2.5 border-r border-border whitespace-nowrap bg-primary/5">
                                    <div className="flex items-center justify-between gap-1.5">
                                        <span>{col.label}</span>
                                        <button
                                            type="button"
                                            onClick={() => handleRemoveCustomColumn(col.key)}
                                            className="text-text-tertiary hover:text-red-600"
                                            title="Remove column"
                                        >
                                            <X className="w-3 h-3" />
                                        </button>
                                    </div>
                                </th>
                            ))}
                            <th className="px-2 py-2.5 w-9 text-center"></th>
                        </tr>
                    </thead>
                    <tbody>
                        {items.map((row, idx) => {
                            const isDup = duplicateIndices.has(idx);
                            const needsBill =
                                settings.bill_required_above > 0 &&
                                Number(row.amount || 0) >= settings.bill_required_above &&
                                !row.bill_url;

                            return (
                                <tr
                                    key={idx}
                                    className={`border-b border-border last:border-b-0 hover:bg-surface-elevated/40 ${
                                        isDup ? 'bg-amber-500/5' : ''
                                    }`}
                                >
                                    <td className="px-2 py-1.5 border-r border-border text-center text-text-tertiary font-mono">
                                        <div className="flex items-center justify-center gap-0.5">
                                            {idx + 1}
                                            {isDup && (
                                                <span title="Possible duplicate (same date, amount & description)">
                                                    <AlertTriangle className="w-3 h-3 text-amber-500" />
                                                </span>
                                            )}
                                        </div>
                                    </td>

                                    {activeSystemCols.map((col) => {
                                        if (col.key === 'expense_date') {
                                            return (
                                                <td key={col.key} className="p-0 border-r border-border min-w-[130px]">
                                                    <input
                                                        type="date"
                                                        value={row.expense_date}
                                                        onChange={(e) => updateRow(idx, { expense_date: e.target.value })}
                                                        className="w-full px-2 py-1.5 bg-transparent focus:bg-primary/5 focus:outline-none"
                                                    />
                                                </td>
                                            );
                                        }
                                        if (col.key === 'category') {
                                            return (
                                                <td key={col.key} className="p-0 border-r border-border min-w-[125px]">
                                                    <select
                                                        value={row.category}
                                                        onChange={(e) => updateRow(idx, { category: e.target.value })}
                                                        className="w-full px-2 py-1.5 bg-transparent focus:bg-primary/5 focus:outline-none"
                                                    >
                                                        {settings.categories.map((c) => (
                                                            <option key={c} value={c}>{c}</option>
                                                        ))}
                                                    </select>
                                                </td>
                                            );
                                        }
                                        if (col.key === 'description') {
                                            return (
                                                <td key={col.key} className="p-0 border-r border-border min-w-[230px]">
                                                    <input
                                                        type="text"
                                                        value={row.description}
                                                        onChange={(e) => updateRow(idx, { description: e.target.value })}
                                                        placeholder="Paid to / Expense details"
                                                        className="w-full px-2 py-1.5 bg-transparent focus:bg-primary/5 focus:outline-none"
                                                    />
                                                </td>
                                            );
                                        }
                                        if (col.key === 'property_name') {
                                            return (
                                                <td key={col.key} className="p-0 border-r border-border min-w-[130px]">
                                                    <input
                                                        type="text"
                                                        value={row.property_name || ''}
                                                        onChange={(e) => updateRow(idx, { property_name: e.target.value })}
                                                        placeholder="Site / Property"
                                                        className="w-full px-2 py-1.5 bg-transparent focus:bg-primary/5 focus:outline-none"
                                                    />
                                                </td>
                                            );
                                        }
                                        if (col.key === 'payment_mode') {
                                            return (
                                                <td key={col.key} className="p-0 border-r border-border min-w-[100px]">
                                                    <select
                                                        value={row.payment_mode}
                                                        onChange={(e) => updateRow(idx, { payment_mode: e.target.value })}
                                                        className="w-full px-2 py-1.5 bg-transparent focus:bg-primary/5 focus:outline-none"
                                                    >
                                                        {settings.payment_modes.map((m) => (
                                                            <option key={m} value={m}>{m}</option>
                                                        ))}
                                                    </select>
                                                </td>
                                            );
                                        }
                                        if (col.key === 'amount') {
                                            return (
                                                <td key={col.key} className="p-0 border-r border-border min-w-[110px]">
                                                    <input
                                                        type="number"
                                                        step="0.01"
                                                        min="0"
                                                        value={row.amount}
                                                        onChange={(e) => updateRow(idx, { amount: e.target.value })}
                                                        placeholder="0.00"
                                                        className="w-full px-2 py-1.5 text-right font-mono bg-transparent focus:bg-primary/5 focus:outline-none"
                                                    />
                                                </td>
                                            );
                                        }
                                        if (col.key === 'bill') {
                                            return (
                                                <td key={col.key} className="px-2 py-1 border-r border-border min-w-[140px]">
                                                    {row.bill_url ? (
                                                        <div className="space-y-1">
                                                            <div className="flex items-center justify-between gap-1">
                                                                <a
                                                                    href={row.signed_url || '#'}
                                                                    target="_blank"
                                                                    rel="noopener noreferrer"
                                                                    className="inline-flex items-center gap-1 text-primary hover:underline truncate max-w-[105px]"
                                                                    title={row.bill_name || 'View bill'}
                                                                >
                                                                    <Paperclip className="w-3 h-3 shrink-0" />
                                                                    <span className="truncate">{row.bill_name || 'Bill'}</span>
                                                                </a>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => updateRow(idx, { bill_url: null, bill_name: null, bill_hash: null, ai_check: null, signed_url: null })}
                                                                    className="text-text-tertiary hover:text-red-600"
                                                                >
                                                                    <X className="w-3 h-3" />
                                                                </button>
                                                            </div>
                                                            {row.ai_check && row.ai_check.status !== 'skipped' && (
                                                                <span
                                                                    className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                                                        (AI_CHECK_META[row.ai_check.status] || AI_CHECK_META.skipped).cls
                                                                    }`}
                                                                    title={[row.ai_check.summary, ...(row.ai_check.flags || [])].filter(Boolean).join('\n')}
                                                                >
                                                                    {(AI_CHECK_META[row.ai_check.status] || AI_CHECK_META.skipped).label}
                                                                </span>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <label
                                                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                                                                needsBill
                                                                    ? 'border-amber-400 text-amber-700 bg-amber-50'
                                                                    : 'border-border text-text-secondary hover:bg-surface-elevated'
                                                            }`}
                                                        >
                                                            <Upload className="w-3 h-3" />
                                                            {uploadingIdx === idx ? 'Uploading...' : needsBill ? 'Bill Required' : 'Attach'}
                                                            <input
                                                                type="file"
                                                                accept="image/*,.pdf"
                                                                className="hidden"
                                                                disabled={uploadingIdx === idx}
                                                                onChange={(e) => {
                                                                    const f = e.target.files?.[0];
                                                                    if (f) handleBillUpload(idx, f);
                                                                    e.target.value = '';
                                                                }}
                                                            />
                                                        </label>
                                                    )}
                                                </td>
                                            );
                                        }
                                        // Org-configured extra column stored in custom_fields
                                        return (
                                            <td key={col.key} className="p-0 border-r border-border min-w-[120px]">
                                                <input
                                                    type={col.type === 'number' ? 'number' : col.type === 'date' ? 'date' : 'text'}
                                                    value={row.custom_fields?.[col.key] || ''}
                                                    onChange={(e) => updateCustomField(idx, col.key, e.target.value)}
                                                    className="w-full px-2 py-1.5 bg-transparent focus:bg-primary/5 focus:outline-none"
                                                />
                                            </td>
                                        );
                                    })}

                                    {/* User-added custom columns */}
                                    {customCols.map((col) => (
                                        <td key={col.key} className="p-0 border-r border-border min-w-[120px] bg-primary/[0.02]">
                                            <input
                                                type={col.type === 'number' ? 'number' : col.type === 'date' ? 'date' : 'text'}
                                                value={row.custom_fields?.[col.key] || ''}
                                                onChange={(e) => updateCustomField(idx, col.key, e.target.value)}
                                                placeholder={col.label}
                                                className="w-full px-2 py-1.5 bg-transparent focus:bg-primary/5 focus:outline-none"
                                            />
                                        </td>
                                    ))}

                                    <td className="px-1.5 py-1 text-center">
                                        <button
                                            type="button"
                                            disabled={items.length <= 1}
                                            onClick={() => setItems((prev) => prev.filter((_, i) => i !== idx))}
                                            className="text-text-tertiary hover:text-red-600 disabled:opacity-30"
                                            title="Delete row"
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                    <tfoot>
                        <tr className="bg-surface-elevated border-t border-border font-bold">
                            <td colSpan={activeSystemCols.length + customCols.length + 2} className="px-3 py-2">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setItems((prev) => [...prev, emptyRow(settings)])}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-bold text-primary hover:bg-primary/10 rounded-lg"
                                    >
                                        <Plus className="w-3.5 h-3.5" />
                                        Add Row
                                    </button>
                                    <div className="text-sm">
                                        Total ({items.length} {items.length === 1 ? 'row' : 'rows'}):{' '}
                                        <span className="font-mono text-primary">{inr(totalAmount)}</span>
                                    </div>
                                </div>
                            </td>
                        </tr>
                    </tfoot>
                </table>
            </div>

            {/* Footer actions */}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                    type="button"
                    onClick={onCancel}
                    disabled={saving}
                    className="px-4 py-2 text-xs font-bold border border-border rounded-xl hover:bg-surface-elevated"
                >
                    Cancel
                </button>
                <button
                    type="button"
                    onClick={() => handleSave(false)}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold border border-border rounded-xl bg-surface-elevated hover:bg-background"
                >
                    <Save className="w-3.5 h-3.5" />
                    Save Draft
                </button>
                <button
                    type="button"
                    onClick={() => handleSave(true)}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-xl bg-primary text-white hover:opacity-90 disabled:opacity-50"
                >
                    <Send className="w-3.5 h-3.5" />
                    {saving ? 'Submitting...' : 'Submit to Manager'}
                </button>
            </div>

            {/* Add Custom Column Modal */}
            {showColModal && (
                <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
                    <div className="bg-surface border border-border rounded-2xl p-5 w-full max-w-sm space-y-4 shadow-xl">
                        <h3 className="text-sm font-bold">Add Custom Column</h3>
                        <div className="space-y-3">
                            <div>
                                <label className="block text-xs font-bold text-text-secondary mb-1">Column Name</label>
                                <input
                                    type="text"
                                    value={newColLabel}
                                    onChange={(e) => setNewColLabel(e.target.value)}
                                    placeholder="e.g. PAX, UTR No., Vendor, Remarks"
                                    className="w-full px-3 py-2 text-sm bg-background border border-border rounded-xl"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-bold text-text-secondary mb-1">Type</label>
                                <select
                                    value={newColType}
                                    onChange={(e) => setNewColType(e.target.value as 'text' | 'number' | 'date')}
                                    className="w-full px-3 py-2 text-sm bg-background border border-border rounded-xl"
                                >
                                    <option value="text">Text</option>
                                    <option value="number">Number</option>
                                    <option value="date">Date</option>
                                </select>
                            </div>
                        </div>
                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setShowColModal(false)}
                                className="px-3 py-1.5 text-xs font-bold border border-border rounded-xl"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleAddCustomColumn}
                                className="px-3 py-1.5 text-xs font-bold bg-primary text-white rounded-xl"
                            >
                                Add Column
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Paste Excel / CSV Modal */}
            {showPasteModal && (
                <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
                    <div className="bg-surface border border-border rounded-2xl p-5 w-full max-w-xl space-y-3 shadow-xl">
                        <h3 className="text-sm font-bold">Paste from Excel or CSV</h3>
                        <p className="text-xs text-text-secondary">
                            Paste rows copied from Excel or your bank/card CSV (with Date, Description, Amount, Payment Mode).
                        </p>
                        <textarea
                            rows={8}
                            value={pasteText}
                            onChange={(e) => setPasteText(e.target.value)}
                            placeholder="Date,Description,Type,Amount Spent (Rs.),Payment Mode&#10;2026-08-24,Paid to JARINA BANO - TRAVEL AIRPORT TO HOME,Debit,1639,UPI"
                            className="w-full p-3 text-xs font-mono bg-background border border-border rounded-xl"
                        />
                        <div className="flex justify-end gap-2">
                            <button
                                type="button"
                                onClick={() => setShowPasteModal(false)}
                                className="px-3 py-1.5 text-xs font-bold border border-border rounded-xl"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={() => handleImportCsvText(pasteText)}
                                className="px-3 py-1.5 text-xs font-bold bg-primary text-white rounded-xl"
                            >
                                Import Rows
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
