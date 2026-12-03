'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import { Plus, Receipt, Settings2, CheckSquare, IndianRupee, RefreshCw, Layers } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import ClaimSheetEditor from './ClaimSheetEditor';
import ClaimReviewTable from './ClaimReviewTable';
import ReimbursementSettingsPanel from './ReimbursementSettingsPanel';
import CostMappingPanel from './CostMappingPanel';
import {
    ReimbClaim,
    ReimbItem,
    ReimbSettings,
    OrgMember,
    CLAIM_STATUS_META,
    inr,
} from './types';

type Tab = 'mine' | 'approvals' | 'accounts' | 'all' | 'cost_mapping' | 'settings';

export default function ReimbursementsWorkspace() {
    const params = useParams();
    const searchParams = useSearchParams();
    const router = useRouter();
    const { user, membership, isLoading: authLoading } = useAuth();
    const orgId = (params?.orgId as string) || membership?.organization_id || membership?.org_id || '';

    const [tab, setTab] = useState<Tab>('mine');
    const [settings, setSettings] = useState<ReimbSettings | null>(null);
    const [perms, setPerms] = useState({ isAdmin: false, canPay: false });
    const [members, setMembers] = useState<OrgMember[]>([]);
    const [claims, setClaims] = useState<ReimbClaim[]>([]);
    const [loading, setLoading] = useState(true);
    const [openingClaim, setOpeningClaim] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Editor / Detail state
    const [editingNew, setEditingNew] = useState(false);
    const [editingDraft, setEditingDraft] = useState<{ claim: ReimbClaim; items: ReimbItem[] } | null>(null);
    const [selectedDetail, setSelectedDetail] = useState<{ claim: ReimbClaim; items: ReimbItem[] } | null>(null);

    const loadSettingsAndMembers = useCallback(async () => {
        if (!orgId) return;
        const [sRes, mRes] = await Promise.all([
            fetch(`/api/reimbursements/settings?org_id=${encodeURIComponent(orgId)}`),
            fetch(`/api/reimbursements/claims?org_id=${encodeURIComponent(orgId)}&view=mine&include_members=1`),
        ]);
        const sData = await sRes.json();
        if (sRes.ok && sData.settings) {
            setSettings(sData.settings);
            setPerms(sData.permissions || { isAdmin: false, canPay: false });
        }
        const mData = await mRes.json();
        if (mRes.ok && Array.isArray(mData.members)) {
            setMembers(mData.members);
        }
    }, [orgId]);

    const loadClaims = useCallback(async (activeTab: Tab) => {
        if (!orgId || activeTab === 'settings' || activeTab === 'cost_mapping') return;
        setLoading(true);
        setError(null);
        try {
            const res = await fetch(`/api/reimbursements/claims?org_id=${encodeURIComponent(orgId)}&view=${activeTab}`);
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to load claims');
            setClaims(data.claims || []);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load claims');
        } finally {
            setLoading(false);
        }
    }, [orgId]);

    useEffect(() => {
        loadSettingsAndMembers();
    }, [loadSettingsAndMembers]);

    useEffect(() => {
        loadClaims(tab);
    }, [tab, loadClaims]);

    // Preserve deep link across login if user opens WhatsApp/Email link while signed out
    useEffect(() => {
        if (!authLoading && !user && typeof window !== 'undefined') {
            const target = `${window.location.pathname}${window.location.search}`;
            router.replace(`/login?redirect=${encodeURIComponent(target)}`);
        }
    }, [authLoading, user, router]);

    // Deep-link ?claim=<id> from omnichannel notifications (auto-switches to right tab)
    useEffect(() => {
        const claimId = searchParams?.get('claim');
        if (!orgId || !claimId || !user?.id) return;
        let cancelled = false;
        setOpeningClaim(true);
        fetch(`/api/reimbursements/claims/${encodeURIComponent(claimId)}?org_id=${encodeURIComponent(orgId)}`)
            .then((r) => r.json())
            .then((data) => {
                if (cancelled || !data?.claim) return;
                const c = data.claim as ReimbClaim;
                if (c.manager_id === user.id && c.status !== 'draft') setTab('approvals');
                else if (c.employee_id === user.id) setTab('mine');
                else setTab('accounts');

                if (c.status === 'draft' && c.employee_id === user.id) {
                    setEditingDraft({ claim: c, items: data.items || [] });
                } else {
                    setSelectedDetail({ claim: c, items: data.items || [] });
                }
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setOpeningClaim(false);
            });
        return () => { cancelled = true; };
    }, [orgId, searchParams, user?.id]);

    const openClaim = async (c: ReimbClaim) => {
        setError(null);
        const res = await fetch(`/api/reimbursements/claims/${c.id}?org_id=${encodeURIComponent(orgId)}`);
        const data = await res.json();
        if (!res.ok) {
            setError(data.error || 'Failed to open claim');
            return;
        }
        if (data.claim.status === 'draft' && data.claim.employee_id === user?.id) {
            setEditingDraft({ claim: data.claim, items: data.items || [] });
        } else {
            setSelectedDetail({ claim: data.claim, items: data.items || [] });
        }
    };

    const refreshSelected = async () => {
        if (!selectedDetail) return;
        const res = await fetch(`/api/reimbursements/claims/${selectedDetail.claim.id}?org_id=${encodeURIComponent(orgId)}`);
        const data = await res.json();
        if (res.ok) setSelectedDetail({ claim: data.claim, items: data.items || [] });
        loadClaims(tab);
    };

    return (
        <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-xl font-black text-text-primary flex items-center gap-2">
                        <Receipt className="w-5 h-5 text-primary" />
                        Reimbursements
                    </h1>
                    <p className="text-xs text-text-secondary mt-0.5">
                        Excel-like expense claims, line-by-line manager review, and accounts payout.
                    </p>
                </div>

                {!editingNew && !editingDraft && !selectedDetail && (
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => loadClaims(tab)}
                            className="p-2 border border-border rounded-xl hover:bg-surface-elevated"
                            title="Refresh"
                        >
                            <RefreshCw className="w-4 h-4 text-text-secondary" />
                        </button>
                        <button
                            type="button"
                            onClick={() => { setTab('mine'); setEditingNew(true); }}
                            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-primary text-white rounded-xl hover:opacity-90"
                        >
                            <Plus className="w-4 h-4" />
                            New Reimbursement Claim
                        </button>
                    </div>
                )}
            </div>

            {/* Tabs */}
            {!editingNew && !editingDraft && !selectedDetail && (
                <div className="flex flex-wrap gap-1 border-b border-border">
                    <button
                        type="button"
                        onClick={() => setTab('mine')}
                        className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${
                            tab === 'mine' ? 'border-primary text-primary' : 'border-transparent text-text-secondary hover:text-text-primary'
                        }`}
                    >
                        My Claims
                    </button>
                    <button
                        type="button"
                        onClick={() => setTab('approvals')}
                        className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${
                            tab === 'approvals' ? 'border-primary text-primary' : 'border-transparent text-text-secondary hover:text-text-primary'
                        }`}
                    >
                        <CheckSquare className="w-3.5 h-3.5" />
                        Manager Review
                    </button>
                    {(perms.canPay || perms.isAdmin) && (
                        <button
                            type="button"
                            onClick={() => setTab('accounts')}
                            className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${
                                tab === 'accounts' ? 'border-primary text-primary' : 'border-transparent text-text-secondary hover:text-text-primary'
                            }`}
                        >
                            <IndianRupee className="w-3.5 h-3.5" />
                            Accounts Payout
                        </button>
                    )}
                    {(perms.canPay || perms.isAdmin) && (
                        <button
                            type="button"
                            onClick={() => setTab('all')}
                            className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${
                                tab === 'all' ? 'border-primary text-primary' : 'border-transparent text-text-secondary hover:text-text-primary'
                            }`}
                        >
                            All Claims
                        </button>
                    )}
                    {(perms.canPay || perms.isAdmin) && (
                        <button
                            type="button"
                            onClick={() => setTab('cost_mapping')}
                            className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${
                                tab === 'cost_mapping' ? 'border-primary text-primary' : 'border-transparent text-text-secondary hover:text-text-primary'
                            }`}
                        >
                            <Layers className="w-3.5 h-3.5" />
                            Cost Mapping
                        </button>
                    )}
                    {(perms.canPay || perms.isAdmin) && (
                        <button
                            type="button"
                            onClick={() => setTab('settings')}
                            className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-bold border-b-2 transition-colors ${
                                tab === 'settings' ? 'border-primary text-primary' : 'border-transparent text-text-secondary hover:text-text-primary'
                            }`}
                        >
                            <Settings2 className="w-3.5 h-3.5" />
                            Configure Flow
                        </button>
                    )}
                </div>
            )}

            {error && (
                <div className="px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/20 text-red-600 text-xs font-semibold">
                    {error}
                </div>
            )}

            {/* Editor (New or Draft) */}
            {(editingNew || editingDraft) && settings && (
                <ClaimSheetEditor
                    orgId={orgId}
                    settings={settings}
                    members={members}
                    initialClaimId={editingDraft?.claim.id}
                    initialTitle={editingDraft?.claim.title || ''}
                    initialManagerId={editingDraft?.claim.manager_id || ''}
                    initialItems={editingDraft?.items}
                    initialCustomColumns={editingDraft?.claim.custom_columns || []}
                    onCancel={() => { setEditingNew(false); setEditingDraft(null); }}
                    onSaved={() => {
                        setEditingNew(false);
                        setEditingDraft(null);
                        loadClaims(tab);
                    }}
                />
            )}

            {/* Review / Detail Table */}
            {selectedDetail && settings && user && (
                <ClaimReviewTable
                    orgId={orgId}
                    claim={selectedDetail.claim}
                    items={selectedDetail.items}
                    settings={settings}
                    currentUserId={user.id}
                    canPay={perms.canPay}
                    isAdmin={perms.isAdmin}
                    onBack={() => { setSelectedDetail(null); loadClaims(tab); }}
                    onRefresh={refreshSelected}
                />
            )}

            {/* Cost Mapping */}
            {!editingNew && !editingDraft && !selectedDetail && tab === 'cost_mapping' && settings && (
                <CostMappingPanel
                    orgId={orgId}
                    settings={settings}
                    onSettingsUpdated={(rules) => setSettings((prev) => (prev ? { ...prev, cost_mappings: rules } : prev))}
                />
            )}

            {/* Settings */}
            {!editingNew && !editingDraft && !selectedDetail && tab === 'settings' && settings && (
                <ReimbursementSettingsPanel
                    orgId={orgId}
                    settings={settings}
                    onSaved={(updated) => setSettings(updated)}
                />
            )}

            {/* Claims List */}
            {!editingNew && !editingDraft && !selectedDetail && tab !== 'settings' && tab !== 'cost_mapping' && (
                <div className="bg-surface border border-border rounded-2xl overflow-hidden shadow-sm">
                    {(loading || openingClaim) ? (
                        <div className="p-8 text-center text-xs text-text-secondary">
                            {openingClaim ? 'Opening reimbursement claim...' : 'Loading claims...'}
                        </div>
                    ) : claims.length === 0 ? (
                        <div className="p-10 text-center space-y-2">
                            <p className="text-sm font-bold text-text-primary">No reimbursement claims here yet</p>
                            <p className="text-xs text-text-secondary">
                                {tab === 'mine'
                                    ? 'Click "New Reimbursement Claim" to fill the Excel-like expense sheet or paste your CSV.'
                                    : tab === 'approvals'
                                        ? 'Claims assigned to you for approval will appear here.'
                                        : 'Manager-approved claims ready for payout will appear here.'}
                            </p>
                        </div>
                    ) : (
                        <>
                        <div className="hidden md:block overflow-x-auto">
                            <table className="w-full text-xs">
                                <thead>
                                    <tr className="bg-surface-elevated border-b border-border text-left text-[11px] font-bold uppercase tracking-wider text-text-secondary">
                                        <th className="px-4 py-3">Claim #</th>
                                        <th className="px-4 py-3">Title</th>
                                        <th className="px-4 py-3">Employee</th>
                                        <th className="px-4 py-3">Manager</th>
                                        <th className="px-4 py-3 text-right">Claimed</th>
                                        <th className="px-4 py-3 text-right">Approved</th>
                                        <th className="px-4 py-3">Status</th>
                                        <th className="px-4 py-3">UTR</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-border">
                                    {claims.map((c) => {
                                        const st = CLAIM_STATUS_META[c.status] || CLAIM_STATUS_META.draft;
                                        return (
                                            <tr
                                                key={c.id}
                                                onClick={() => openClaim(c)}
                                                className="hover:bg-surface-elevated/50 cursor-pointer transition-colors"
                                            >
                                                <td className="px-4 py-3 font-mono font-bold text-primary">{c.claim_number}</td>
                                                <td className="px-4 py-3 font-semibold text-text-primary">{c.title}</td>
                                                <td className="px-4 py-3 text-text-secondary">{c.employee?.full_name || c.employee?.email || '—'}</td>
                                                <td className="px-4 py-3 text-text-secondary">{c.manager?.full_name || c.manager?.email || '—'}</td>
                                                <td className="px-4 py-3 text-right font-mono font-bold">{inr(c.total_claimed)}</td>
                                                <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700">{inr(c.total_approved)}</td>
                                                <td className="px-4 py-3">
                                                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold border ${st.cls}`}>
                                                        {st.label}
                                                    </span>
                                                </td>
                                                <td className="px-4 py-3 font-mono text-text-secondary">{c.utr_number || '—'}</td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        <div className="md:hidden divide-y divide-border">
                            {claims.map((c) => {
                                const st = CLAIM_STATUS_META[c.status] || CLAIM_STATUS_META.draft;
                                return (
                                    <div key={c.id} onClick={() => openClaim(c)} className="p-3.5 space-y-1.5 cursor-pointer hover:bg-surface-elevated/50">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="font-mono font-bold text-xs text-primary">{c.claim_number}</span>
                                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${st.cls}`}>{st.label}</span>
                                        </div>
                                        <div className="font-bold text-sm text-text-primary">{c.title}</div>
                                        <div className="flex items-center justify-between text-xs text-text-secondary">
                                            <span>{c.employee?.full_name || c.employee?.email || '—'} → {c.manager?.full_name || '—'}</span>
                                            <span className="font-mono font-bold text-text-primary">{inr(c.total_claimed)}</span>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                        </>
                    )}
                </div>
            )}
        </div>
    );
}
