'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Truck, Plus, Search, Mail, Phone, CheckCircle2, AlertCircle, Loader2, Edit2, X, Save } from 'lucide-react';

export interface RequisitionVendor {
    id: string;
    organization_id: string;
    vendor_name: string;
    contact_name?: string | null;
    contact_email?: string | null;
    contact_phone?: string | null;
    whatsapp_number?: string | null;
    is_requisition_vendor?: boolean;
    is_active: boolean;
    notes?: string | null;
}

export default function RequisitionVendorsTab({ organizationId }: { organizationId: string }) {
    const [vendors, setVendors] = useState<RequisitionVendor[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [search, setSearch] = useState('');
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

    const [showForm, setShowForm] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [vendorName, setVendorName] = useState('');
    const [contactName, setContactName] = useState('');
    const [contactEmail, setContactEmail] = useState('');
    const [whatsappNumber, setWhatsappNumber] = useState('');

    const notify = (message: string, type: 'success' | 'error' = 'success') => {
        setToast({ message, type });
        setTimeout(() => setToast(null), 3500);
    };

    const fetchVendors = useCallback(async () => {
        if (!organizationId) return;
        setLoading(true);
        try {
            const res = await fetch(`/api/procurement/requisition-vendors?organization_id=${organizationId}&include_inactive=true`);
            const data = await res.json();
            if (res.ok) setVendors(data.vendors || []);
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    }, [organizationId]);

    useEffect(() => {
        fetchVendors();
    }, [fetchVendors]);

    const resetForm = () => {
        setEditingId(null);
        setVendorName('');
        setContactName('');
        setContactEmail('');
        setWhatsappNumber('');
        setShowForm(false);
    };

    const startEdit = (v: RequisitionVendor) => {
        setEditingId(v.id);
        setVendorName(v.vendor_name || '');
        setContactName(v.contact_name || '');
        setContactEmail(v.contact_email || '');
        setWhatsappNumber(v.whatsapp_number || v.contact_phone || '');
        setShowForm(true);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!vendorName.trim()) return;
        setSaving(true);
        try {
            const method = editingId ? 'PATCH' : 'POST';
            const payload = {
                ...(editingId ? { id: editingId } : {}),
                organization_id: organizationId,
                vendor_name: vendorName.trim(),
                contact_name: contactName.trim() || vendorName.trim(),
                contact_email: contactEmail.trim() || null,
                whatsapp_number: whatsappNumber.trim() || null,
                contact_phone: whatsappNumber.trim() || null,
                is_requisition_vendor: true,
            };
            const res = await fetch('/api/procurement/requisition-vendors', {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to save vendor');
            notify(editingId ? 'Vendor updated' : 'Vendor onboarded');
            resetForm();
            fetchVendors();
        } catch (err: any) {
            notify(err.message || 'Save failed', 'error');
        } finally {
            setSaving(false);
        }
    };

    const toggleActive = async (v: RequisitionVendor) => {
        try {
            const res = await fetch('/api/procurement/requisition-vendors', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: v.id,
                    organization_id: organizationId,
                    is_active: !v.is_active,
                }),
            });
            if (!res.ok) throw new Error('Update failed');
            fetchVendors();
        } catch (err: any) {
            notify(err.message, 'error');
        }
    };

    const filtered = useMemo(() => {
        const q = search.toLowerCase();
        return vendors.filter(
            v =>
                (v.vendor_name || '').toLowerCase().includes(q) ||
                (v.contact_email || '').toLowerCase().includes(q) ||
                (v.whatsapp_number || v.contact_phone || '').toLowerCase().includes(q)
        );
    }, [vendors, search]);

    return (
        <div className="space-y-5">
            <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400">
                        <Truck className="w-5 h-5" />
                    </div>
                    <div>
                        <h1 className="text-lg font-bold text-slate-900 dark:text-white">Requisition Vendors</h1>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                            Onboard vendors with email &amp; WhatsApp number, then assign them to items in Manage Items Master.
                        </p>
                    </div>
                </div>

                <button
                    onClick={() => { resetForm(); setShowForm(true); }}
                    className="h-9 px-4 inline-flex items-center gap-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold cursor-pointer"
                >
                    <Plus className="w-4 h-4" />
                    <span>Onboard Vendor</span>
                </button>
            </div>

            {toast && (
                <div className={`p-3 rounded-xl text-xs font-bold flex items-center gap-2 ${toast.type === 'success' ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'}`}>
                    {toast.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
                    <span>{toast.message}</span>
                </div>
            )}

            {showForm && (
                <form onSubmit={handleSubmit} className="bg-sky-50/70 dark:bg-sky-950/20 rounded-2xl p-5 border border-sky-200 dark:border-sky-800 space-y-4">
                    <div className="flex items-center justify-between">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-sky-900 dark:text-sky-200">
                            {editingId ? 'Edit Vendor' : 'Onboard New Requisition Vendor'}
                        </h3>
                        <button type="button" onClick={resetForm} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                            <X className="w-4 h-4" />
                        </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <input
                            type="text"
                            required
                            placeholder="Vendor Name *"
                            value={vendorName}
                            onChange={e => setVendorName(e.target.value)}
                            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
                        />
                        <input
                            type="text"
                            placeholder="Contact Person (optional)"
                            value={contactName}
                            onChange={e => setContactName(e.target.value)}
                            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                        />
                        <input
                            type="email"
                            placeholder="Email Address"
                            value={contactEmail}
                            onChange={e => setContactEmail(e.target.value)}
                            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                        />
                        <input
                            type="text"
                            placeholder="WhatsApp Number (e.g. 9876543210)"
                            value={whatsappNumber}
                            onChange={e => setWhatsappNumber(e.target.value)}
                            className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                        />
                    </div>
                    <div className="flex justify-end gap-2">
                        <button type="button" onClick={resetForm} className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer">
                            Cancel
                        </button>
                        <button type="submit" disabled={saving} className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer">
                            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                            <span>{editingId ? 'Update Vendor' : 'Save Vendor'}</span>
                        </button>
                    </div>
                </form>
            )}

            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="p-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
                    <div className="relative flex-1 max-w-sm">
                        <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                        <input
                            type="text"
                            placeholder="Search vendor name, email, WhatsApp..."
                            value={search}
                            onChange={e => setSearch(e.target.value)}
                            className="w-full pl-9 pr-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs"
                        />
                    </div>
                    <span className="text-xs text-slate-500 font-semibold">{filtered.length} vendors</span>
                </div>

                {loading ? (
                    <div className="p-10 flex items-center justify-center text-xs text-slate-500 gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" /> Loading vendors...
                    </div>
                ) : filtered.length === 0 ? (
                    <div className="p-10 text-center text-xs text-slate-500">No vendors found. Click &quot;Onboard Vendor&quot; to add one.</div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-xs text-left">
                            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 uppercase text-[11px] font-bold border-b border-slate-200 dark:border-slate-700">
                                <tr>
                                    <th className="py-3 px-4">Vendor Name</th>
                                    <th className="py-3 px-4">Email</th>
                                    <th className="py-3 px-4">WhatsApp</th>
                                    <th className="py-3 px-4 text-center">Status</th>
                                    <th className="py-3 px-4 text-right">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                                {filtered.map(v => (
                                    <tr key={v.id} className={!v.is_active ? 'opacity-50' : ''}>
                                        <td className="py-3 px-4 font-bold text-slate-900 dark:text-white">
                                            {v.vendor_name}
                                            {v.contact_name && v.contact_name !== v.vendor_name && (
                                                <span className="block text-[11px] font-normal text-slate-400">{v.contact_name}</span>
                                            )}
                                        </td>
                                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                                            {v.contact_email ? (
                                                <span className="inline-flex items-center gap-1"><Mail className="w-3.5 h-3.5 text-slate-400" /> {v.contact_email}</span>
                                            ) : '—'}
                                        </td>
                                        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                                            {(v.whatsapp_number || v.contact_phone) ? (
                                                <span className="inline-flex items-center gap-1"><Phone className="w-3.5 h-3.5 text-emerald-500" /> {v.whatsapp_number || v.contact_phone}</span>
                                            ) : '—'}
                                        </td>
                                        <td className="py-3 px-4 text-center">
                                            <button
                                                onClick={() => toggleActive(v)}
                                                className={`px-2.5 py-1 rounded-full text-[10px] font-bold cursor-pointer ${
                                                    v.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'
                                                }`}
                                            >
                                                {v.is_active ? 'Active' : 'Inactive'}
                                            </button>
                                        </td>
                                        <td className="py-3 px-4 text-right">
                                            <button
                                                onClick={() => startEdit(v)}
                                                className="p-1.5 rounded-lg text-slate-500 hover:text-sky-600 hover:bg-sky-50 cursor-pointer"
                                                title="Edit Vendor"
                                            >
                                                <Edit2 className="w-3.5 h-3.5" />
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
