'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
    Truck, Download, Send, Mail, MessageSquare, Loader2, RefreshCw,
    AlertTriangle, CheckCircle2, X, Building2, Plus, Trash2
} from 'lucide-react';

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

const VENDOR_EXCEL_BUCKETS: Array<{ label: string; defaultCategory: string; match: (cat: string) => boolean }> = [
    {
        label: 'Requisition Format - (Tea/Coffee) / Beverages',
        defaultCategory: 'Beverages',
        match: (c) => /beverage|tea|coffee|ccd/i.test(c),
    },
    {
        label: 'Requisition Format - Tissues',
        defaultCategory: 'Tissues',
        match: (c) => /tissue/i.test(c),
    },
    {
        label: 'Requisition Format - HK Materials',
        defaultCategory: 'HK Materials',
        match: (c) => !/beverage|tea|coffee|ccd|tissue/i.test(c),
    },
];

interface VendorDispatchPanelProps {
    organizationId: string;
    onClose?: () => void;
}

export default function VendorDispatchPanel({ organizationId, onClose }: VendorDispatchPanelProps) {
    const now = new Date();
    const [month, setMonth] = useState<number>(now.getMonth() + 1);
    const [year, setYear] = useState<number>(now.getFullYear());
    const [loading, setLoading] = useState(true);
    const [groups, setGroups] = useState<any[]>([]);
    const [unassigned, setUnassigned] = useState<any[]>([]);
    const [approvedCount, setApprovedCount] = useState<number>(0);
    const [selectedVendorId, setSelectedVendorId] = useState<string>('all');
    const [activeSiteByVendor, setActiveSiteByVendor] = useState<Record<string, number>>({});
    const [busyVendorId, setBusyVendorId] = useState<string | null>(null);
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

    const notify = (message: string, type: 'success' | 'error' = 'success') => {
        setToast({ message, type });
        setTimeout(() => setToast(null), 5000);
    };

    const fetchGroups = useCallback(async () => {
        if (!organizationId) return;
        setLoading(true);
        try {
            const res = await fetch(`/api/procurement/requisitions/vendor-dispatch?organization_id=${organizationId}&month=${month}&year=${year}`);
            const data = await res.json();
            if (res.ok) {
                setGroups(data.vendor_groups || []);
                setUnassigned(data.unassigned_items || []);
                setApprovedCount(Number(data.approved_requisitions_count) || 0);
            }
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    }, [organizationId, month, year]);

    useEffect(() => {
        fetchGroups();
    }, [fetchGroups]);

    const updateItemField = (vendorIdx: number, siteIdx: number, itemIdx: number, field: string, value: any) => {
        setGroups(prev => {
            const next = [...prev];
            const grp = { ...next[vendorIdx] };
            const sites = [...grp.sites];
            const site = { ...sites[siteIdx] };
            const items = [...site.items];
            items[itemIdx] = { ...items[itemIdx], [field]: field === 'qty' ? (Number(value) || 0) : value };
            site.items = items;
            sites[siteIdx] = site;
            grp.sites = sites;
            next[vendorIdx] = grp;
            return next;
        });
    };

    const addItemRow = (vendorIdx: number, siteIdx: number) => {
        setGroups(prev => {
            const next = [...prev];
            const grp = { ...next[vendorIdx] };
            const sites = [...grp.sites];
            const site = { ...sites[siteIdx] };
            site.items = [
                ...site.items,
                { category: 'HK Materials', name: '', brand: '', details: '', qty: 1, uom: 'Nos' },
            ];
            sites[siteIdx] = site;
            grp.sites = sites;
            next[vendorIdx] = grp;
            return next;
        });
    };

    const deleteItemRow = (vendorIdx: number, siteIdx: number, itemIdx: number) => {
        setGroups(prev => {
            const next = [...prev];
            const grp = { ...next[vendorIdx] };
            const sites = [...grp.sites];
            const site = { ...sites[siteIdx] };
            site.items = site.items.filter((_: any, i: number) => i !== itemIdx);
            sites[siteIdx] = site;
            grp.sites = sites;
            next[vendorIdx] = grp;
            return next;
        });
    };

    const handleDownload = async (grp: any) => {
        setBusyVendorId(grp.vendor.id);
        try {
            const res = await fetch('/api/procurement/requisitions/vendor-dispatch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    organization_id: organizationId,
                    vendor_id: grp.vendor.id,
                    month,
                    year,
                    sites: grp.sites,
                    download_only: true,
                }),
            });
            if (!res.ok) throw new Error('Download failed');
            const blob = await res.blob();
            const url = window.URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `Requisition_${grp.vendor.vendor_name.replace(/\s+/g, '_')}_${MONTH_NAMES[month - 1]}_${year}.xlsx`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.URL.revokeObjectURL(url);
        } catch (err: any) {
            notify(err.message || 'Download failed', 'error');
        } finally {
            setBusyVendorId(null);
        }
    };

    const handleDispatch = async (grp: any, sendEmail: boolean, sendWhatsapp: boolean) => {
        setBusyVendorId(grp.vendor.id);
        try {
            const res = await fetch('/api/procurement/requisitions/vendor-dispatch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    organization_id: organizationId,
                    vendor_id: grp.vendor.id,
                    month,
                    year,
                    sites: grp.sites,
                    send_email: sendEmail,
                    send_whatsapp: sendWhatsapp,
                }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Dispatch failed');
            notify(`${grp.vendor.vendor_name}: Email=${data.email_status}, WhatsApp=${data.whatsapp_status}`);
            fetchGroups();
        } catch (err: any) {
            notify(err.message || 'Dispatch failed', 'error');
        } finally {
            setBusyVendorId(null);
        }
    };

    return (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3 bg-sky-50/60 dark:bg-sky-950/20">
                <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-xl bg-sky-100 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300">
                        <Truck className="w-4 h-4" />
                    </div>
                    <div>
                        <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                            Vendor-Wise Approved Requisitions &amp; Dispatch
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Review, edit quantities/brands per site, and send Excel attachments via Email &amp; WhatsApp.
                        </p>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <select
                        value={selectedVendorId}
                        onChange={e => setSelectedVendorId(e.target.value)}
                        aria-label="Select assigned vendor"
                        className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold max-w-[240px]"
                    >
                        <option value="all">All Assigned Vendors ({groups.length})</option>
                        {groups.map(g => (
                            <option key={g.vendor.id} value={g.vendor.id}>
                                {g.vendor.vendor_name}
                            </option>
                        ))}
                    </select>
                    <select
                        value={month}
                        onChange={e => setMonth(Number(e.target.value))}
                        className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
                    >
                        {MONTH_NAMES.map((name, i) => (
                            <option key={name} value={i + 1}>{name}</option>
                        ))}
                    </select>
                    <select
                        value={year}
                        onChange={e => setYear(Number(e.target.value))}
                        className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold"
                    >
                        {[2026, 2027, 2028].map(y => (
                            <option key={y} value={y}>{y}</option>
                        ))}
                    </select>
                    <button
                        onClick={fetchGroups}
                        className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 hover:bg-slate-100 cursor-pointer"
                    >
                        <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                    </button>
                    {onClose && (
                        <button onClick={onClose} className="h-8 w-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer">
                            <X className="w-4 h-4" />
                        </button>
                    )}
                </div>
            </div>

            {toast && (
                <div className={`m-4 p-3 rounded-xl text-xs font-bold flex items-center gap-2 ${toast.type === 'success' ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'}`}>
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{toast.message}</span>
                </div>
            )}

            {loading ? (
                <div className="p-10 flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin" /> Loading approved vendor requisitions...
                </div>
            ) : (
                <div className="p-4 space-y-5">
                    {unassigned.length > 0 && (
                        <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                            <div>
                                <b>{unassigned.length} approved item(s)</b> have no vendor assigned yet in <b>Manage Items Master</b> (e.g. {unassigned.slice(0, 3).map(u => u.name).join(', ')}). Assign vendors to include them here.
                            </div>
                        </div>
                    )}

                    {groups.length === 0 ? (
                        <div className="py-10 text-center text-xs text-slate-500">
                            {approvedCount === 0
                                ? `No approved requisitions found for ${MONTH_NAMES[month - 1]} ${year} yet. Approve requisitions in Step 2 (Cumulative Sheet & Approval) first, then their vendor-assigned items will appear here.`
                                : `No vendor-assigned items found in the ${approvedCount} approved requisition(s) for ${MONTH_NAMES[month - 1]} ${year}.`}
                        </div>
                    ) : (
                        (selectedVendorId === 'all' ? groups : groups.filter(g => g.vendor.id === selectedVendorId)).map((grp) => {
                            const vIdx = groups.findIndex(g => g.vendor.id === grp.vendor.id);
                            const isBusy = busyVendorId === grp.vendor.id;
                            const totalItems = grp.sites.reduce((acc: number, s: any) => acc + s.items.length, 0);
                            return (
                                <div key={grp.vendor.id} className="rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                                    <div className="p-4 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-3">
                                        <div>
                                            <div className="flex flex-wrap items-center gap-2">
                                                <h3 className="text-sm font-black text-slate-900 dark:text-white">{grp.vendor.vendor_name}</h3>
                                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-800">
                                                    {grp.sites.length} site(s) · {totalItems} item(s)
                                                </span>
                                                {(() => {
                                                    const d = grp.last_dispatch;
                                                    const badgeStyle = (st?: string) =>
                                                        st === 'sent'
                                                            ? 'bg-emerald-100 text-emerald-700'
                                                            : st === 'failed'
                                                            ? 'bg-rose-100 text-rose-700'
                                                            : st?.startsWith('skipped_no_')
                                                            ? 'bg-amber-100 text-amber-700'
                                                            : 'bg-slate-100 text-slate-600';
                                                    const labelFor = (st?: string) =>
                                                        st === 'sent'
                                                            ? 'Sent'
                                                            : st === 'failed'
                                                            ? 'Failed'
                                                            : st === 'skipped_no_email'
                                                            ? 'No Email'
                                                            : st === 'skipped_no_phone'
                                                            ? 'No Phone'
                                                            : 'Not Sent';
                                                    return (
                                                        <>
                                                            <span
                                                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold inline-flex items-center gap-1 ${badgeStyle(d?.email_status)}`}
                                                                title={d?.email_error || undefined}
                                                            >
                                                                <Mail className="w-2.5 h-2.5" />
                                                                Email: {labelFor(d?.email_status)}
                                                            </span>
                                                            <span
                                                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold inline-flex items-center gap-1 ${badgeStyle(d?.whatsapp_status)}`}
                                                                title={d?.whatsapp_error || undefined}
                                                            >
                                                                <MessageSquare className="w-2.5 h-2.5" />
                                                                WhatsApp: {labelFor(d?.whatsapp_status)}
                                                            </span>
                                                            {d?.sent_at && (
                                                                <span className="text-[10px] font-medium text-slate-500">
                                                                    Last: {new Date(d.sent_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                                                                </span>
                                                            )}
                                                        </>
                                                    );
                                                })()}
                                            </div>
                                            <p className="text-[11px] text-slate-500 mt-0.5">
                                                Email: {grp.vendor.contact_email || '—'} · WhatsApp: {grp.vendor.whatsapp_number || grp.vendor.contact_phone || '—'}
                                            </p>
                                        </div>

                                        <div className="flex flex-wrap items-center gap-2">
                                            {grp.sites.some((s: any) => s.status === 'approved' || s.status === 'ordered') ? (
                                                <>
                                                    <button
                                                        onClick={() => handleDownload(grp)}
                                                        disabled={isBusy}
                                                        className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-bold inline-flex items-center gap-1.5 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                                                    >
                                                        <Download className="w-3.5 h-3.5 text-emerald-600" />
                                                        <span>Excel</span>
                                                    </button>
                                                    <button
                                                        onClick={() => handleDispatch(grp, true, false)}
                                                        disabled={isBusy || !grp.vendor.contact_email}
                                                        className="h-8 px-3 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                                                    >
                                                        <Mail className="w-3.5 h-3.5" />
                                                        <span>Email</span>
                                                    </button>
                                                    <button
                                                        onClick={() => handleDispatch(grp, false, true)}
                                                        disabled={isBusy || !(grp.vendor.whatsapp_number || grp.vendor.contact_phone)}
                                                        className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                                                    >
                                                        <MessageSquare className="w-3.5 h-3.5" />
                                                        <span>WhatsApp</span>
                                                    </button>
                                                    <button
                                                        onClick={() => handleDispatch(grp, true, true)}
                                                        disabled={isBusy}
                                                        className="h-8 px-3.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                                    >
                                                        {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                                                        <span>Submit to Vendor</span>
                                                    </button>
                                                </>
                                            ) : (
                                                <span className="px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 text-[11px] font-bold">
                                                    Awaiting Approver Approval
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    {(() => {
                                        const activeIdx = Math.min(activeSiteByVendor[grp.vendor.id] ?? 0, Math.max(0, grp.sites.length - 1));
                                        const site = grp.sites[activeIdx];
                                        if (!site) return null;
                                        const indexedItems = site.items.map((item: any, idx: number) => ({ item, idx }));
                                        return (
                                            <div>
                                                <div className="p-3 space-y-2.5">
                                                    <div className="flex items-center justify-between gap-2 bg-slate-100/80 dark:bg-slate-800/70 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700">
                                                        <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
                                                            <Building2 className="w-3.5 h-3.5 text-sky-600" />
                                                            <span>{grp.vendor.vendor_name} — {site.site_name} ({MONTH_NAMES[month - 1]} {year})</span>
                                                            {site.status && (
                                                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                                                    site.status === 'approved' || site.status === 'ordered'
                                                                        ? 'bg-emerald-100 text-emerald-700'
                                                                        : site.status === 'pending_approval'
                                                                        ? 'bg-amber-100 text-amber-700'
                                                                        : 'bg-white text-slate-600 border border-slate-200'
                                                                }`}>
                                                                    {String(site.status).replace(/_/g, ' ')}
                                                                </span>
                                                            )}
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={() => addItemRow(vIdx, activeIdx)}
                                                            className="h-7 px-2.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-bold inline-flex items-center gap-1 text-slate-700 dark:text-slate-200 cursor-pointer"
                                                        >
                                                            <Plus className="w-3 h-3" />
                                                            <span>Add Row</span>
                                                        </button>
                                                    </div>

                                                    <div className="overflow-x-auto space-y-3">
                                                        {VENDOR_EXCEL_BUCKETS.map(bucket => {
                                                            const bucketRows = indexedItems.filter(({ item }: any) => bucket.match(item.category || 'HK'));
                                                            if (bucketRows.length === 0) return null;
                                                            return (
                                                                <table key={bucket.label} className="w-full text-xs border-collapse border border-slate-700">
                                                                    <thead>
                                                                        <tr className="bg-[#DCE6F1] text-slate-950 font-bold">
                                                                            <th colSpan={7} className="py-1.5 px-2.5 text-center border border-slate-700 text-xs">
                                                                                {bucket.label}
                                                                            </th>
                                                                        </tr>
                                                                        <tr className="text-slate-950 font-bold text-[11px] text-center">
                                                                            <th className="py-1.5 px-2 w-10 bg-white border border-slate-700">#</th>
                                                                            <th className="py-1.5 px-2 bg-[#00B0F0] border border-slate-700">Product Name/Type</th>
                                                                            <th className="py-1.5 px-2 w-44 bg-[#56C271] border border-slate-700">Specific Brand if any</th>
                                                                            <th className="py-1.5 px-2 w-36 bg-white border border-slate-700">Color, Size</th>
                                                                            <th className="py-1.5 px-2 w-24 bg-white border border-slate-700">Qty</th>
                                                                            <th className="py-1.5 px-2 w-28 bg-[#F8CBAD] border border-slate-700">UOM</th>
                                                                            <th className="py-1.5 px-1 w-9 bg-slate-100 border border-slate-700" aria-label="Delete row" />
                                                                        </tr>
                                                                    </thead>
                                                                    <tbody>
                                                                        {bucketRows.map(({ item, idx: iIdx }: any, rowNum: number) => (
                                                                            <tr key={iIdx}>
                                                                                <td className="py-1 px-2 bg-white border border-slate-400 text-center text-slate-900 tabular-nums font-medium">
                                                                                    {rowNum + 1}
                                                                                </td>
                                                                                <td className="py-0.5 px-1 bg-[#00B0F0] border border-slate-400">
                                                                                    <input
                                                                                        type="text"
                                                                                        value={item.name || ''}
                                                                                        onChange={e => updateItemField(vIdx, activeIdx, iIdx, 'name', e.target.value)}
                                                                                        className="w-full min-w-[180px] px-1.5 py-1 bg-transparent focus:bg-white/90 focus:outline-none text-xs font-medium text-slate-950"
                                                                                    />
                                                                                </td>
                                                                                <td className="py-0.5 px-1 bg-[#56C271] border border-slate-400">
                                                                                    <input
                                                                                        type="text"
                                                                                        value={item.brand || ''}
                                                                                        onChange={e => updateItemField(vIdx, activeIdx, iIdx, 'brand', e.target.value)}
                                                                                        className="w-full px-1.5 py-1 bg-transparent focus:bg-white/90 focus:outline-none text-xs text-slate-950"
                                                                                    />
                                                                                </td>
                                                                                <td className="py-0.5 px-1 bg-white border border-slate-400">
                                                                                    <input
                                                                                        type="text"
                                                                                        value={item.details || ''}
                                                                                        onChange={e => updateItemField(vIdx, activeIdx, iIdx, 'details', e.target.value)}
                                                                                        className="w-full px-1.5 py-1 bg-transparent focus:bg-slate-50 focus:outline-none text-xs text-slate-900"
                                                                                    />
                                                                                </td>
                                                                                <td className="py-0.5 px-1 bg-white border border-slate-400">
                                                                                    <input
                                                                                        type="number"
                                                                                        min="0"
                                                                                        value={item.qty}
                                                                                        onChange={e => updateItemField(vIdx, activeIdx, iIdx, 'qty', e.target.value)}
                                                                                        className="w-full px-1.5 py-1 text-right tabular-nums bg-transparent focus:bg-slate-50 focus:outline-none text-xs font-bold text-slate-950"
                                                                                    />
                                                                                </td>
                                                                                <td className="py-0.5 px-1 bg-[#F8CBAD] border border-slate-400">
                                                                                    <input
                                                                                        type="text"
                                                                                        value={item.uom || ''}
                                                                                        onChange={e => updateItemField(vIdx, activeIdx, iIdx, 'uom', e.target.value)}
                                                                                        className="w-full px-1.5 py-1 text-center bg-transparent focus:bg-white/90 focus:outline-none text-xs text-slate-950"
                                                                                    />
                                                                                </td>
                                                                                <td className="py-0.5 px-1 bg-white border border-slate-400 text-center">
                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={() => deleteItemRow(vIdx, activeIdx, iIdx)}
                                                                                        className="inline-flex items-center justify-center w-6 h-6 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                                                                                        title="Delete row"
                                                                                        aria-label={`Delete ${item.name || 'row'}`}
                                                                                    >
                                                                                        <Trash2 className="w-3.5 h-3.5" />
                                                                                    </button>
                                                                                </td>
                                                                            </tr>
                                                                        ))}
                                                                    </tbody>
                                                                </table>
                                                            );
                                                        })}
                                                    </div>
                                                </div>

                                                {/* Excel-style bottom worksheet tabs (one tab per property/site) */}
                                                <div className="border-t border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 px-2 pt-1.5 flex items-center gap-1 overflow-x-auto">
                                                    {grp.sites.map((tabSite: any, tabIdx: number) => {
                                                        const isActiveTab = tabIdx === activeIdx;
                                                        return (
                                                            <button
                                                                key={tabSite.requisition_id || tabIdx}
                                                                type="button"
                                                                onClick={() => setActiveSiteByVendor(prev => ({ ...prev, [grp.vendor.id]: tabIdx }))}
                                                                className={`px-3 py-1.5 text-[11px] whitespace-nowrap transition-colors cursor-pointer border-r border-slate-300 dark:border-slate-700 ${
                                                                    isActiveTab
                                                                        ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 font-bold border-b-2 border-b-emerald-700'
                                                                        : 'bg-transparent text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700'
                                                                }`}
                                                            >
                                                                {tabSite.site_name}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        );
                                    })()}
                                </div>
                            );
                        })
                    )}
                </div>
            )}
        </div>
    );
}
