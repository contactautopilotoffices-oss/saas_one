'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createClient } from '@/frontend/utils/supabase/client';
import {
    FileText, Upload, CheckCircle2, Clock, Download, Filter,
    Building2, Calendar, Search, RefreshCw, Loader2, AlertCircle,
    Plus, FileSpreadsheet, Eye, UserCheck, X, ShieldCheck,
    DollarSign, User as UserIcon, ArrowRight, Send, ShoppingCart, Truck, PackageCheck, FileCheck2, Trash2,
    IndianRupee, MessageSquare, Pencil
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import ModalPortal from '../ui/ModalPortal';
import SiteRequisitionSheet from './SiteRequisitionSheet';
import ApproverRequisitionModal from './ApproverRequisitionModal';
import {
    siteVendorQuotation,
    siteEstimatedAmount,
    fileRevision,
    quoteBatchId,
    REPLACEABLE_STATUSES,
    canSiteEditRequisition,
    siteEditInfo,
    formatEditDateTime,
} from '@/backend/lib/procurement/requisition-approval.mjs';

import PropertyBudgetManagerModal from './PropertyBudgetManagerModal';
import BulkApproverUploadModal from './BulkApproverUploadModal';
import CumulativeApprovalSheet from './CumulativeApprovalSheet';
import VendorDispatchPanel from './VendorDispatchPanel';
import ApproverBatchSummaryView from './ApproverBatchSummaryView';
import ReplaceComparisonFileModal, { type ReplaceableUpload } from './ReplaceComparisonFileModal';
import MonthlyFeedbackFormModal from './MonthlyFeedbackFormModal';
import DeliveryChallanModal from './DeliveryChallanModal';
import { SHOW_LEGACY_PER_PROPERTY_CONTROLS } from './procurementFeatureFlags';
import RequisitionApproverSelect, { type RequisitionApprover } from './RequisitionApproverSelect';

interface Property {
    id: string;
    name: string;
    location?: string;
    organization_id?: string;
}

interface MonthlyRequisition {
    id: string;
    organization_id: string;
    property_id: string;
    floor_tag?: string;
    requisition_month: number;
    requisition_year: number;
    file_url: string;
    file_name: string;
    file_size_bytes?: number;
    notes?: string;
    site_notes?: string;
    status: string; // 'submitted' | 'uploaded' | 'acknowledged' | 'pending_approval' | 'approved' | 'rejected' | 'ordered'
    created_at: string;
    acknowledged_at?: string;
    uploaded_by?: string;
    acknowledged_by?: string;
    property?: { id: string; name: string };
    uploader?: { id: string; full_name?: string; email: string };
    acknowledger?: { id: string; full_name?: string; email: string };
    items?: any[];
    categories?: string[];
    total_estimated_amount?: number;
    total_items_count?: number;
    vendor_quotation?: any;
    approver_info?: any;
    po_info?: any;
    edit_info?: {
        is_edited?: boolean;
        edit_count?: number;
        edited_by_id?: string | null;
        edited_by_name?: string;
        edited_at?: string | null;
        previous_status?: string | null;
    } | null;
    edit_history?: any[];
    is_over_budget?: boolean;
    budget_limit?: number;
    over_budget_amount?: number;
    budget_breakdown?: any;
    /** From confirmed delivery challans; the status itself stays as approval / Issue PO need it. */
    delivery?: { state: 'none' | 'partial' | 'delivered'; items_ordered: number; items_complete: number; challans: number } | null;
}

interface MonthlyRequisitionsTabProps {
    user: any;
    organizationId?: string;
    propertyId?: string;
    userRole?: string;
    onNavigateToBudgets?: () => void;
    onNavigateToFeedback?: () => void;
}

const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];

export default function MonthlyRequisitionsTab({ user, organizationId, propertyId, userRole, onNavigateToBudgets, onNavigateToFeedback }: MonthlyRequisitionsTabProps) {
    const supabase = useMemo(() => createClient(), []);

    const [hasPropertyMembershipAdmin, setHasPropertyMembershipAdmin] = useState(false);
    const [requisitions, setRequisitions] = useState<MonthlyRequisition[]>([]);
    const [properties, setProperties] = useState<Property[]>([]);
    const [approverUsers, setApproverUsers] = useState<RequisitionApprover[]>([]);
    const [approversLoading, setApproversLoading] = useState(false);
    const [approversError, setApproversError] = useState('');
    const approverRequest = useRef(0);
    const approverOrganizationId = organizationId || user?.user_metadata?.organization_id || '';
    const [isLoading, setIsLoading] = useState(true);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [viewMode, setViewMode] = useState<'list' | 'create_sheet'>('list');

    const userRoleLower = (userRole || user?.user_metadata?.role || '').toLowerCase();

    // Permissions: support both org-level and property-membership-level property_admin
    const isPropertyAdmin =
        userRoleLower.includes('property_admin') ||
        userRoleLower.includes('property_manager') ||
        userRoleLower === 'property_admin' ||
        hasPropertyMembershipAdmin;

    const isProcurementRole =
        userRoleLower.includes('procurement') ||
        userRoleLower === 'org_super_admin' ||
        userRoleLower === 'ops_super_admin' ||
        userRoleLower === 'master_admin';

    const isSuperAdmin =
        userRoleLower === 'org_super_admin' ||
        userRoleLower === 'ops_super_admin' ||
        userRoleLower === 'master_admin';

    const isApproverOnly = isSuperAdmin && !userRoleLower.includes('procurement');
    const isProcurementTeam = userRoleLower.includes('procurement') || userRoleLower.includes('purchase');
    const [showAllPropertiesList, setShowAllPropertiesList] = useState<boolean>(() => !isApproverOnly);

    const canCreateRequisition = isPropertyAdmin || isSuperAdmin || isProcurementRole || properties.length > 0;
    const isExternalRole = ['tenant', 'tenant_user', 'tenant_admin', 'super_tenant', 'client', 'resident', 'vendor', 'maintenance_vendor'].includes(userRoleLower);
    const canEditAnyRequisition = Boolean(user?.id) && !isExternalRole;

    // Modals
    const [editingRequisition, setEditingRequisition] = useState<MonthlyRequisition | null>(null);
    const [approverModalReq, setApproverModalReq] = useState<MonthlyRequisition | null>(null);
    const [vendorQuoteModalReq, setVendorQuoteModalReq] = useState<MonthlyRequisition | null>(null);
    const [issuePoModalReq, setIssuePoModalReq] = useState<MonthlyRequisition | null>(null);
    const [challanModalReq, setChallanModalReq] = useState<MonthlyRequisition | null>(null);
    const [showBudgetManagerModal, setShowBudgetManagerModal] = useState<boolean>(false);
    const [isFeedbackModalOpen, setIsFeedbackModalOpen] = useState<boolean>(false);

    // Vendor Quote Modal Form State
    const [vendorName, setVendorName] = useState<string>('');
    const [vendorQuotedAmount, setVendorQuotedAmount] = useState<string>('');
    const [vendorNotes, setVendorNotes] = useState<string>('');
    const [selectedApproverId, setSelectedApproverId] = useState<string>('');
    const [vendorQuoteFile, setVendorQuoteFile] = useState<File | null>(null);
    const [isSubmittingVendorQuote, setIsSubmittingVendorQuote] = useState<boolean>(false);

    // Issue PO Modal Form State
    const [poNumber, setPoNumber] = useState<string>('');
    const [poVendorName, setPoVendorName] = useState<string>('');
    const [poAmount, setPoAmount] = useState<string>('');
    const [poExpectedDeliveryDate, setPoExpectedDeliveryDate] = useState<string>('');
    const [poNotes, setPoNotes] = useState<string>('');
    const [poFile, setPoFile] = useState<File | null>(null);
    const [isSubmittingPo, setIsSubmittingPo] = useState<boolean>(false);

    // Filters
    const [selectedPropertyFilter, setSelectedPropertyFilter] = useState<string>('all');
    const [selectedStatusFilter, setSelectedStatusFilter] = useState<string>('all');
    const [selectedMonthFilter, setSelectedMonthFilter] = useState<string>(() => String(new Date().getMonth() + 1));
    const [selectedYearFilter, setSelectedYearFilter] = useState<string>(() => String(new Date().getFullYear()));
    const [searchQuery, setSearchQuery] = useState<string>('');
    const [isExportingAll, setIsExportingAll] = useState<boolean>(false);
    const [showBulkApprovalModal, setShowBulkApprovalModal] = useState<boolean>(false);
    const [procurementStage, setProcurementStage] = useState<'list' | 'cumulative' | 'dispatch'>('list');
    const [editedCumulativeRows, setEditedCumulativeRows] = useState<any[] | null>(null);
    const [movingMonthReqId, setMovingMonthReqId] = useState<string | null>(null);
    const [moveMonthVal, setMoveMonthVal] = useState<number>(new Date().getMonth() + 1);
    const [moveYearVal, setMoveYearVal] = useState<number>(new Date().getFullYear());
    const [isMovingMonth, setIsMovingMonth] = useState<boolean>(false);
    // Replace Comparison File: opened from a row (target set) or from the toolbar (picker).
    const [showReplaceModal, setShowReplaceModal] = useState<boolean>(false);
    const [replaceTarget, setReplaceTarget] = useState<ReplaceableUpload | null>(null);
    const [isDragOver, setIsDragOver] = useState<boolean>(false);

    const handleDownloadAllPropertiesExcel = () => {
        const effectiveOrgId = organizationId || user?.user_metadata?.organization_id || properties[0]?.id;
        if (!effectiveOrgId && !organizationId) return;
        setIsExportingAll(true);
        try {
            const params = new URLSearchParams({
                organization_id: organizationId || user?.user_metadata?.organization_id || '',
            });
            if (selectedMonthFilter !== 'all') {
                params.set('requisition_month', selectedMonthFilter);
            }
            if (selectedYearFilter !== 'all') {
                params.set('requisition_year', selectedYearFilter);
            }
            if (selectedStatusFilter !== 'all') {
                params.set('status', selectedStatusFilter);
            }

            const exportUrl = `/api/procurement/requisitions/export-all?${params.toString()}`;
            
            const link = document.createElement('a');
            link.href = exportUrl;
            link.setAttribute('download', '');
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        } catch (err) {
            console.error('Error downloading all properties excel:', err);
        } finally {
            setTimeout(() => setIsExportingAll(false), 2500);
        }
    };

    // Load Properties
    const fetchProperties = useCallback(async () => {
        try {
            if (isSuperAdmin || isProcurementRole) {
                if (organizationId) {
                    try {
                        const propRes = await fetch(`/api/properties?organization_id=${organizationId}`);
                        if (propRes.ok) {
                            const propData = await propRes.json();
                            if (Array.isArray(propData) && propData.length > 0) {
                                const formatted = propData.map((p: any) => ({
                                    id: p.id,
                                    name: p.name,
                                    location: p.location || p.city || p.address || ''
                                }));
                                setProperties(formatted);
                                if (propertyId && formatted.some((p: any) => p.id === propertyId)) {
                                    setSelectedPropertyFilter(propertyId);
                                }
                                return;
                            }
                        }
                    } catch (e) {
                        console.warn('API property fetch fallback:', e);
                    }
                }

                let query = supabase.from('properties').select('id, name, location').order('name');
                if (organizationId) {
                    query = query.eq('organization_id', organizationId);
                }
                const { data } = await query;
                if (data && data.length > 0) {
                    setProperties(data);
                    if (propertyId && data.some(p => p.id === propertyId)) {
                        setSelectedPropertyFilter(propertyId);
                    }
                }
            } else if (user?.id) {
                const { data: memberships } = await supabase
                    .from('property_memberships')
                    .select('property_id, role, property:properties(id, name, location, organization_id)')
                    .eq('user_id', user.id)
                    .eq('is_active', true);

                if (memberships && memberships.length > 0) {
                    if (memberships.some((m: any) => m.role === 'property_admin' || m.role === 'property_manager' || m.role === 'manager')) {
                        setHasPropertyMembershipAdmin(true);
                    }
                    const userProps: Property[] = memberships
                        .map((m: any) => m.property)
                        .filter(Boolean);
                    const uniqueProps = Array.from(new Map(userProps.map(p => [p.id, p])).values());
                    setProperties(uniqueProps);
                    
                    // Set default selected property only if an explicit route propertyId was requested
                    if (propertyId && uniqueProps.some(p => p.id === propertyId)) {
                        setSelectedPropertyFilter(propertyId);
                    }
                } else if (propertyId) {
                    const { data: propData } = await supabase
                        .from('properties')
                        .select('id, name, location')
                        .eq('id', propertyId)
                        .maybeSingle();
                    if (propData) {
                        setProperties([propData]);
                        setSelectedPropertyFilter(propData.id);
                    }
                } else {
                    let query = supabase.from('properties').select('id, name, location').order('name');
                    if (organizationId) query = query.eq('organization_id', organizationId);
                    const { data } = await query;
                    if (data) setProperties(data);
                }
            }
        } catch (err) {
            console.error('Failed to fetch properties:', err);
        }
    }, [supabase, organizationId, propertyId, user?.id, isSuperAdmin, isProcurementRole]);

    // Load eligible approvers through an organization-authorized server lookup.
    const fetchApprovers = useCallback(async () => {
        const requestId = ++approverRequest.current;
        setApproverUsers([]);
        setApproversError('');
        if (!approverOrganizationId) {
            setSelectedApproverId('');
            setApproversLoading(false);
            setApproversError('Select an organization to load approvers.');
            return;
        }
        setApproversLoading(true);
        try {
            const response = await fetch(`/api/procurement/requisitions/approvers?organization_id=${encodeURIComponent(approverOrganizationId)}`, { cache: 'no-store' });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'Could not load approvers.');
            if (requestId !== approverRequest.current) return;
            const users: RequisitionApprover[] = data.approvers || [];
            setApproverUsers(users);
            setSelectedApproverId(prev => users.some(user => user.id === prev) ? prev : '');
        } catch (error) {
            if (requestId !== approverRequest.current) return;
            setSelectedApproverId('');
            setApproversError(error instanceof Error ? error.message : 'Could not load approvers. Please retry.');
        } finally {
            if (requestId === approverRequest.current) setApproversLoading(false);
        }
    }, [approverOrganizationId]);

    // Load Requisitions without jarring skeleton flicker
    const fetchRequisitions = useCallback(async (showSkeleton: boolean = false) => {
        if (showSkeleton || requisitions.length === 0) {
            setIsLoading(true);
        } else {
            setIsRefreshing(true);
        }
        try {
            const effectiveOrg = organizationId || user?.user_metadata?.organization_id || (properties[0] as any)?.organization_id || '';
            const params = new URLSearchParams();
            if (effectiveOrg) params.append('organization_id', effectiveOrg);
            
            // Strict scoping for Property Admins so they never see other properties
            if (selectedPropertyFilter !== 'all') {
                params.append('property_id', selectedPropertyFilter);
            } else if (propertyId) {
                params.append('property_id', propertyId);
            } else if (isPropertyAdmin && !isSuperAdmin && !isProcurementRole) {
                if (properties.length === 1) {
                    params.append('property_id', properties[0].id);
                } else if (properties.length > 1) {
                    params.append('property_ids', properties.map(p => p.id).join(','));
                }
            }

            if (selectedStatusFilter !== 'all') params.append('status', selectedStatusFilter);
            if (selectedMonthFilter !== 'all') params.append('requisition_month', selectedMonthFilter);
            if (selectedYearFilter !== 'all') params.append('requisition_year', selectedYearFilter);

            const res = await fetch(`/api/procurement/requisitions?${params.toString()}`);
            const data = await res.json();
            if (res.ok) {
                setRequisitions(data.requisitions || []);
            }
        } catch (err) {
            console.error('Error fetching requisitions:', err);
        } finally {
            setIsLoading(false);
            setIsRefreshing(false);
        }
    }, [organizationId, user?.user_metadata?.organization_id, selectedPropertyFilter, propertyId, isPropertyAdmin, isSuperAdmin, isProcurementRole, properties.length, selectedStatusFilter, selectedMonthFilter, selectedYearFilter, requisitions.length]);

    useEffect(() => {
        fetchProperties();
        fetchApprovers();
    }, [fetchProperties, fetchApprovers]);

    useEffect(() => {
        fetchRequisitions();
    }, [fetchRequisitions]);

    // A sent comparison file can be replaced until a PO is issued or an approved site receives a delivery.
    const canReplaceFile = (req: MonthlyRequisition) =>
        isProcurementRole && REPLACEABLE_STATUSES.includes(req.status) && Boolean(siteVendorQuotation(req)) &&
        !(req.status === 'approved' && (req.delivery?.challans || 0) > 0);

    const replaceableUploads = useMemo<ReplaceableUpload[]>(() => {
        const groups = new Map<string, { upload: ReplaceableUpload; sortKey: string; months: Set<string> }>();
        for (const req of requisitions) {
            if (!canReplaceFile(req)) continue;
            const quote = siteVendorQuotation(req) || {};
            const batchId = quoteBatchId(req);
            const key = batchId || req.id;
            const month = `${MONTH_NAMES[(req.requisition_month || 1) - 1]} ${req.requisition_year}`;
            const existing = groups.get(key);
            if (existing) {
                existing.upload.siteCount += 1;
                existing.months.add(month);
                existing.upload.revision = Math.max(existing.upload.revision, fileRevision(req));
                continue;
            }
            groups.set(key, {
                sortKey: String(quote.replaced_at || quote.uploaded_at || req.created_at || ''),
                months: new Set([month]),
                upload: {
                    key, batchId: batchId || undefined, requisitionId: batchId ? undefined : req.id,
                    label: batchId ? '' : `${req.property?.name || 'Property'} · ${month}`,
                    fileName: quote.file_name || '', siteCount: 1, revision: fileRevision(req)
                }
            });
        }
        return [...groups.values()]
            .sort((a, b) => b.sortKey.localeCompare(a.sortKey))
            .map(({ upload, months }) => upload.batchId
                ? { ...upload, label: `Multi-site upload · ${[...months].join(', ')}` }
                : upload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [requisitions, isProcurementRole]);

    const openReplaceForRow = (req: MonthlyRequisition) => {
        const batchId = quoteBatchId(req);
        setReplaceTarget(replaceableUploads.find(upload => upload.key === (batchId || req.id)) || {
            key: batchId || req.id, batchId: batchId || undefined, requisitionId: batchId ? undefined : req.id,
            label: req.property?.name || 'Property', fileName: siteVendorQuotation(req)?.file_name || '',
            siteCount: 1, revision: fileRevision(req)
        });
        setShowReplaceModal(true);
    };

    // Handle Vendor Quotation Submission
    const handleVendorQuotationSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!vendorQuoteModalReq) return;
        if (approversLoading || approversError || !approverUsers.some(user => user.id === selectedApproverId)) return;

        setIsSubmittingVendorQuote(true);
        try {
            const formData = new FormData();
            formData.append('vendor_name', 'Vendor Quote');
            formData.append('total_quoted_amount', String(vendorQuoteModalReq.total_estimated_amount || 0));
            formData.append('vendor_notes', vendorNotes);
            formData.append('target_approver_id', selectedApproverId);
            formData.append('action', 'submit_for_approval');
            if (vendorQuoteFile) {
                formData.append('quote_file', vendorQuoteFile);
            }

            const res = await fetch(`/api/procurement/requisitions/${vendorQuoteModalReq.id}`, {
                method: 'PATCH',
                body: formData
            });

            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to submit vendor quote');

            alert('✅ Vendor quotation submitted and sent to Approver for review via WhatsApp & Email!');
            setVendorQuoteModalReq(null);
            fetchRequisitions();
        } catch (err: any) {
            console.error('Quotation upload error:', err);
            alert(`Error: ${err.message}`);
        } finally {
            setIsSubmittingVendorQuote(false);
        }
    };

    const handleIssuePo = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!issuePoModalReq) return;

        if (!poNumber.trim()) {
            alert('Please enter a PO Number.');
            return;
        }

        setIsSubmittingPo(true);
        try {
            const formData = new FormData();
            formData.append('action', 'issue_po');
            formData.append('po_number', poNumber.trim());
            formData.append('vendor_name', poVendorName.trim() || issuePoModalReq.vendor_quotation?.vendor_name || 'Selected Vendor');
            formData.append('total_po_amount', poAmount || String(siteVendorQuotation(issuePoModalReq)?.total_quoted_amount ?? siteEstimatedAmount(issuePoModalReq)));
            formData.append('expected_delivery_date', poExpectedDeliveryDate);
            formData.append('po_notes', poNotes);
            if (poFile) {
                formData.append('po_file', poFile);
            }

            const res = await fetch(`/api/procurement/requisitions/${issuePoModalReq.id}`, {
                method: 'PATCH',
                body: formData
            });

            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to issue Purchase Order');

            alert(`✅ Purchase Order #${poNumber} issued successfully! Site team has been notified via WhatsApp & Email.`);
            setIssuePoModalReq(null);
            fetchRequisitions();
        } catch (err: any) {
            console.error('Error issuing PO:', err);
            alert(`Error: ${err.message}`);
        } finally {
            setIsSubmittingPo(false);
        }
    };

    const handleDeleteRequisition = async (req: MonthlyRequisition) => {
        const monthName = MONTH_NAMES[(req.requisition_month || 1) - 1];
        const confirmMsg = `Are you sure you want to delete the monthly requisition for ${req.property?.name || 'this property'} (${monthName} ${req.requisition_year})?\n\nThis action will delete the requisition sheet and cannot be undone.`;
        if (!window.confirm(confirmMsg)) return;

        try {
            const res = await fetch(`/api/procurement/requisitions/${req.id}`, {
                method: 'DELETE'
            });

            const data = await res.json();
            if (!res.ok) {
                throw new Error(data.error || 'Failed to delete requisition');
            }

            alert('✅ Requisition deleted successfully.');
            fetchRequisitions();
        } catch (err: any) {
            console.error('Error deleting requisition:', err);
            alert(`Error: ${err.message}`);
        }
    };

    // Filtered Requisitions
    const filteredRequisitions = useMemo(() => {
        return requisitions.filter(req => {
            if (searchQuery) {
                const q = searchQuery.toLowerCase();
                const propName = (req.property?.name || '').toLowerCase();
                const uploaderName = (req.uploader?.full_name || '').toLowerCase();
                const fileName = (req.file_name || '').toLowerCase();
                if (!propName.includes(q) && !uploaderName.includes(q) && !fileName.includes(q)) {
                    return false;
                }
            }
            return true;
        });
    }, [requisitions, searchQuery]);

    const formatFileSize = (bytes?: number) => {
        if (!bytes) return 'N/A';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
    };

    // If in Create / Edit Sheet mode, render the full-screen interactive dual-table sheet
    if (viewMode === 'create_sheet') {
        const effectivePropertyId = editingRequisition?.property_id || propertyId || (selectedPropertyFilter !== 'all' ? selectedPropertyFilter : properties[0]?.id);
        const effectiveOrgId = editingRequisition?.organization_id || organizationId || user?.user_metadata?.organization_id || (properties[0] as any)?.organization_id || '';
        return (
            <SiteRequisitionSheet
                key={`${user?.id}:${effectiveOrgId}:${editingRequisition?.id || 'create'}`}
                user={user}
                organizationId={effectiveOrgId}
                properties={properties}
                initialPropertyId={effectivePropertyId}
                editingRequisition={editingRequisition}
                onSubmitted={() => {
                    setEditingRequisition(null);
                    setViewMode('list');
                    fetchRequisitions();
                }}
                onCancel={() => {
                    setEditingRequisition(null);
                    setViewMode('list');
                }}
            />
        );
    }

    // If inspecting / reviewing a requisition in-body (retains sidebar, top header, and full width)
    if (approverModalReq) {
        return (
            <ApproverRequisitionModal
                isInline={true}
                isOpen={true}
                requisition={approverModalReq}
                allRequisitions={requisitions}
                currentUser={user}
                canEdit={canEditAnyRequisition}
                onEdit={(reqToEdit) => {
                    setApproverModalReq(null);
                    setEditingRequisition(reqToEdit);
                    setViewMode('create_sheet');
                }}
                onClose={() => setApproverModalReq(null)}
                onStatusUpdated={() => {
                    fetchRequisitions();
                    setApproverModalReq(null);
                }}
            />
        );
    }

    return (
        <div className="space-y-6">
            {/* Header Section */}
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 bg-white dark:bg-slate-800 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-xs">
                <div className="flex items-center gap-3 min-w-0">
                    <div className="p-2.5 bg-emerald-500/10 text-emerald-600 rounded-xl dark:bg-emerald-500/20 shrink-0">
                        <FileSpreadsheet className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                        <h1 className="text-lg font-bold text-slate-900 dark:text-white truncate">Monthly Material Requisitions</h1>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            Create, download, and track site requisitions, vendor quotes, and in-app approvals.
                        </p>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <button
                        onClick={() => fetchRequisitions(false)}
                        className="h-9 w-9 inline-flex items-center justify-center rounded-xl border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer shrink-0"
                        title="Refresh List"
                    >
                        <RefreshCw className={`w-3.5 h-3.5 ${isLoading || isRefreshing ? 'animate-spin' : ''}`} />
                    </button>

                    {isSuperAdmin && (
                        <button
                            onClick={() => setShowAllPropertiesList(v => !v)}
                            className={`h-9 px-3 inline-flex items-center gap-1.5 rounded-xl border font-bold text-xs whitespace-nowrap transition-all cursor-pointer shrink-0 ${
                                !showAllPropertiesList
                                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200/80 dark:border-slate-700 hover:bg-slate-200'
                            }`}
                            title="Switch between Approver Batch Summary (1 row per month) and full property list"
                        >
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span>{showAllPropertiesList ? 'Approver Batch View' : 'Show All Properties'}</span>
                        </button>
                    )}

                    {/* Per-property price/budget/export controls — superseded by the standard item master */}
                    {SHOW_LEGACY_PER_PROPERTY_CONTROLS && (isProcurementRole || isSuperAdmin) && (
                        <>
                            <button
                                onClick={handleDownloadAllPropertiesExcel}
                                disabled={isExportingAll}
                                className="h-9 px-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700 hover:bg-slate-200 font-bold text-xs whitespace-nowrap transition-all cursor-pointer disabled:opacity-60 shrink-0"
                                title="Download 1 consolidated Excel file containing all properties"
                            >
                                {isExportingAll ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-600 shrink-0" />
                                ) : (
                                    <Download className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                )}
                                <span>Export Master (.xlsx)</span>
                            </button>

                            <button
                                onClick={() => {
                                    if (onNavigateToBudgets) {
                                        onNavigateToBudgets();
                                    } else {
                                        const url = new URL(window.location.href);
                                        url.searchParams.set('subtab', 'site-budgets');
                                        url.searchParams.set('procurement_tab', 'site-budgets');
                                        window.location.href = url.pathname + '?' + url.searchParams.toString();
                                    }
                                }}
                                className="h-9 px-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700 hover:bg-slate-200 font-bold text-xs whitespace-nowrap transition-all cursor-pointer shrink-0"
                                title="Configure monthly requisition budgets per site/floor"
                            >
                                <IndianRupee className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                <span>Budgets</span>
                            </button>

                            <button
                                onClick={() => {
                                    const url = new URL(window.location.href);
                                    url.searchParams.set('tab', 'site-pricing');
                                    window.location.href = url.pathname + '?' + url.searchParams.toString();
                                }}
                                className="h-9 px-3 inline-flex items-center gap-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700 hover:bg-slate-200 font-bold text-xs whitespace-nowrap transition-all cursor-pointer shrink-0"
                                title="Configure contracted site-specific rates"
                            >
                                <DollarSign className="w-3.5 h-3.5 text-slate-700 shrink-0" />
                                <span>Site Prices</span>
                            </button>
                        </>
                    )}

                    {isPropertyAdmin && (
                        <button
                            onClick={() => setIsFeedbackModalOpen(true)}
                            className="h-9 px-3 inline-flex items-center gap-1.5 rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900/40 hover:bg-amber-500/20 font-bold text-xs whitespace-nowrap transition-all cursor-pointer shrink-0"
                            title="Submit monthly requisition feedback"
                        >
                            <FileText className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                            <span>Monthly Feedback</span>
                        </button>
                    )}

                    {canCreateRequisition && (
                        <button
                            onClick={() => {
                                setEditingRequisition(null);
                                setViewMode('create_sheet');
                            }}
                            className="h-9 px-4 inline-flex items-center gap-2 rounded-xl bg-primary hover:bg-primary/90 text-white font-black text-xs whitespace-nowrap transition-all shadow-md shadow-primary/20 hover:scale-[1.02] cursor-pointer shrink-0"
                        >
                            <Plus className="w-4 h-4 shrink-0" />
                            <span>Create Requisition</span>
                        </button>
                    )}
                </div>
            </div>

            {/* Clean 3-Step Procurement Workflow Switcher (Procurement team only) */}
            {isProcurementTeam && (
                <div className="flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900 p-1.5 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-2xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                        {[
                            { id: 'list' as const, label: '1. Site Requisitions', icon: FileText },
                            { id: 'cumulative' as const, label: '2. Cumulative Sheet & Approval', icon: FileSpreadsheet },
                            { id: 'dispatch' as const, label: '3. Vendor Dispatch', icon: Truck },
                        ].map(step => {
                            const Icon = step.icon;
                            const active = procurementStage === step.id;
                            return (
                                <button
                                    key={step.id}
                                    type="button"
                                    onClick={() => setProcurementStage(step.id)}
                                    className={`h-9 px-3.5 inline-flex items-center gap-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                                        active
                                            ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900 shadow-xs'
                                            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                    }`}
                                >
                                    <Icon className="w-3.5 h-3.5 shrink-0" />
                                    <span>{step.label}</span>
                                </button>
                            );
                        })}
                    </div>

                    {procurementStage === 'cumulative' && isProcurementRole && (
                        <button
                            type="button"
                            onClick={() => { setReplaceTarget(null); setShowReplaceModal(true); }}
                            className="h-8 px-3 inline-flex items-center gap-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 hover:bg-amber-100 font-bold text-xs cursor-pointer"
                            title="Replace comparison file for a batch already sent for approval"
                        >
                            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                            <span>Replace Comparison File</span>
                        </button>
                    )}
                </div>
            )}

            {procurementStage === 'cumulative' && isProcurementTeam && approverOrganizationId && (
                <CumulativeApprovalSheet
                    organizationId={approverOrganizationId}
                    onSendForApproval={(rows) => {
                        setEditedCumulativeRows(rows);
                        setShowBulkApprovalModal(true);
                    }}
                    onClose={() => setProcurementStage('list')}
                />
            )}

            {procurementStage === 'dispatch' && isProcurementTeam && approverOrganizationId && (
                <VendorDispatchPanel
                    organizationId={approverOrganizationId}
                    onClose={() => setProcurementStage('list')}
                />
            )}

            {(procurementStage === 'list' || !isProcurementTeam) && (
            <>
            {/* Quick Month & Year Selector Dropdown */}
            <div className="flex flex-wrap items-center gap-2">
                {(() => {
                    const now = new Date();
                    const curY = now.getFullYear();
                    const years = Array.from(new Set([curY - 1, curY, curY + 1, ...requisitions.map(r => Number(r.requisition_year)).filter(Boolean)])).sort((a, b) => b - a);
                    const currentValue = (selectedMonthFilter === 'all' || selectedYearFilter === 'all')
                        ? 'all'
                        : `${selectedYearFilter}-${selectedMonthFilter}`;
                    const options: { value: string; label: string }[] = [{ value: 'all', label: 'All Months' }];
                    years.forEach(y => {
                        for (let m = 12; m >= 1; m--) {
                            options.push({ value: `${y}-${m}`, label: `${MONTH_NAMES[m - 1]} ${y}` });
                        }
                    });
                    return (
                        <div className="inline-flex items-center gap-2">
                            <Calendar className="w-4 h-4 text-slate-400" />
                            <select
                                value={currentValue}
                                onChange={(e) => {
                                    const val = e.target.value;
                                    if (val === 'all') {
                                        setSelectedMonthFilter('all');
                                        setSelectedYearFilter('all');
                                    } else {
                                        const [y, m] = val.split('-');
                                        setSelectedYearFilter(y);
                                        setSelectedMonthFilter(m);
                                    }
                                }}
                                aria-label="Select requisition month"
                                className="px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-primary/20 cursor-pointer"
                            >
                                {options.map(opt => (
                                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                                ))}
                            </select>
                        </div>
                    );
                })()}
            </div>

            {/* Approver Decision Comment Banner (when approver left remarks in this month) */}
            {(() => {
                const withRemarks = requisitions.filter(
                    r => (r.status === 'approved' || r.status === 'rejected') && r.approver_info?.remarks
                );
                if (withRemarks.length === 0) return null;
                const latest = withRemarks[0];
                const isRejected = latest.status === 'rejected';
                return (
                    <div className={`p-3.5 rounded-2xl border text-xs flex items-start gap-2.5 ${
                        isRejected
                            ? 'bg-rose-50 border-rose-200 text-rose-900 dark:bg-rose-950/30 dark:border-rose-800 dark:text-rose-200'
                            : 'bg-emerald-50 border-emerald-200 text-emerald-900 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-200'
                    }`}>
                        <MessageSquare className="w-4 h-4 shrink-0 mt-0.5" />
                        <div>
                            <span className="font-bold">
                                Approver Comment ({latest.approver_info?.name || 'Approver'} · {latest.status.toUpperCase()}):
                            </span>{' '}
                            <span>&quot;{latest.approver_info.remarks}&quot;</span>
                        </div>
                    </div>
                );
            })()}

            {/* Segmented Status Tabs Bar */}
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-900 p-1 rounded-xl overflow-x-auto scrollbar-hide text-xs font-semibold">
                {[
                    { id: 'all', label: 'All Requisitions', count: requisitions.length },
                    { id: 'submitted', label: 'Submitted (Site)', count: requisitions.filter(r => r.status === 'submitted' || r.status === 'uploaded').length },
                    { id: 'pending_approval', label: 'Pending Approval', count: requisitions.filter(r => r.status === 'pending_approval' || r.status === 'acknowledged').length },
                    { id: 'rejected', label: 'Rejected', count: requisitions.filter(r => r.status === 'rejected').length },
                    { id: 'approved', label: 'Approved', count: requisitions.filter(r => r.status === 'approved').length },
                    { id: 'ordered', label: 'PO Issued / Ordered', count: requisitions.filter(r => r.status === 'ordered').length },
                ].map(st => {
                    const isActive = selectedStatusFilter === st.id;
                    return (
                        <button
                            key={st.id}
                            type="button"
                            onClick={() => setSelectedStatusFilter(st.id)}
                            className={`px-3 py-1.5 rounded-lg whitespace-nowrap transition-all cursor-pointer flex items-center gap-1.5 ${
                                isActive
                                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-bold shadow-2xs'
                                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                            }`}
                        >
                            <span>{st.label}</span>
                            <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                                isActive ? 'bg-primary/10 text-primary' : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-400'
                            }`}>
                                {st.count}
                            </span>
                        </button>
                    );
                })}
            </div>

            {/* Filter Bar with Expanded Search Input */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-800 p-3 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-2xs">
                <div className="flex flex-wrap items-center gap-3 flex-1">
                    {/* Search Input - Expanded Width */}
                    <div className="relative w-full sm:w-72 lg:w-80">
                        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                        <input
                            type="text"
                            placeholder="Search property, user..."
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            className="w-full pl-9 pr-3 py-2 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-primary/20 font-medium"
                        />
                        {searchQuery && (
                            <button
                                type="button"
                                onClick={() => setSearchQuery('')}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs"
                            >
                                ✕
                            </button>
                        )}
                    </div>

                    {/* Property Filter */}
                    {(!isSuperAdmin && !isProcurementRole && properties.length <= 1) ? (
                        <div className="flex items-center gap-2 py-2 px-3.5 bg-slate-50 dark:bg-slate-700/50 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-bold text-slate-800 dark:text-slate-200 shadow-2xs">
                            <Building2 className="w-3.5 h-3.5 text-primary shrink-0" />
                            <span className="truncate">{properties.find(p => p.id === (propertyId || selectedPropertyFilter))?.name || properties[0]?.name || 'Loading Property...'}</span>
                        </div>
                    ) : (
                        <select
                            value={selectedPropertyFilter}
                            onChange={e => setSelectedPropertyFilter(e.target.value)}
                            className="py-2 px-3 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-primary/20 font-medium cursor-pointer"
                        >
                            {(isSuperAdmin || isProcurementRole) && (
                                <option value="all">All Properties</option>
                            )}
                            {(!isSuperAdmin && !isProcurementRole && properties.length > 1) && (
                                <option value="all">All Assigned Properties</option>
                            )}
                            {properties.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                            ))}
                        </select>
                    )}

                    {/* Month Dropdown */}
                    <select
                        value={selectedMonthFilter}
                        onChange={e => setSelectedMonthFilter(e.target.value)}
                        className="py-2 px-3 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-primary/20 font-medium cursor-pointer"
                    >
                        <option value="all">All Months</option>
                        {MONTH_NAMES.map((month, idx) => (
                            <option key={idx + 1} value={String(idx + 1)}>{month}</option>
                        ))}
                    </select>

                    {/* Year Dropdown */}
                    <select
                        value={selectedYearFilter}
                        onChange={e => setSelectedYearFilter(e.target.value)}
                        className="py-2 px-3 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-primary/20 font-medium cursor-pointer"
                    >
                        <option value="all">All Years</option>
                        <option value="2025">2025</option>
                        <option value="2026">2026</option>
                        <option value="2027">2027</option>
                    </select>

                    {/* Active Filter Clear Tag */}
                    {(searchQuery || selectedPropertyFilter !== 'all' || selectedMonthFilter !== 'all' || selectedYearFilter !== 'all' || selectedStatusFilter !== 'all') && (
                        <button
                            type="button"
                            onClick={() => {
                                setSearchQuery('');
                                setSelectedPropertyFilter('all');
                                setSelectedMonthFilter('all');
                                setSelectedYearFilter('all');
                                setSelectedStatusFilter('all');
                            }}
                            className="px-2.5 py-1.5 rounded-lg text-xs font-bold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 hover:bg-rose-100 transition-colors flex items-center gap-1 cursor-pointer"
                        >
                            <span>Clear Filters</span>
                            <X className="w-3 h-3" />
                        </button>
                    )}
                </div>
            </div>

            {/* Approver Batch Summary (1 row per batch) OR Full Property List */}
            {!showAllPropertiesList && isSuperAdmin ? (
                <ApproverBatchSummaryView
                    requisitions={requisitions}
                    organizationId={approverOrganizationId}
                    onOpenRequisition={(req) => setApproverModalReq(req)}
                    onBatchActioned={() => fetchRequisitions(false)}
                />
            ) : (
            <div className="bg-white dark:bg-slate-800 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-xs overflow-hidden">
                {isLoading && requisitions.length === 0 ? (
                    <div className="p-4 space-y-3 animate-pulse">
                        <div className="h-10 bg-slate-100 dark:bg-slate-700/50 rounded-xl w-full mb-4" />
                        {[1, 2, 3, 4, 5].map((i) => (
                            <div key={`req-tbl-skeleton-${i}`} className="flex items-center justify-between py-3 px-4 border-b border-slate-100 dark:border-slate-700/40 last:border-0">
                                <div className="space-y-2 w-1/4">
                                    <div className="h-4 bg-slate-200 dark:bg-slate-700 rounded-md w-3/4" />
                                    <div className="h-3 bg-slate-100 dark:bg-slate-800 rounded-md w-1/2" />
                                </div>
                                <div className="h-4 bg-slate-100 dark:bg-slate-800 rounded-md w-24" />
                                <div className="h-5 bg-slate-200 dark:bg-slate-700 rounded-md w-32" />
                                <div className="h-4 bg-slate-100 dark:bg-slate-800 rounded-md w-24" />
                                <div className="h-6 bg-slate-200 dark:bg-slate-700 rounded-full w-20" />
                                <div className="h-8 bg-slate-100 dark:bg-slate-800 rounded-xl w-24" />
                            </div>
                        ))}
                    </div>
                ) : filteredRequisitions.length === 0 ? (
                    <div
                        onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
                        onDragLeave={() => setIsDragOver(false)}
                        onDrop={(e) => {
                            e.preventDefault();
                            setIsDragOver(false);
                            if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                                setShowBulkApprovalModal(true);
                            }
                        }}
                        className={`p-8 md:p-12 text-center border-2 border-dashed transition-all ${
                            isDragOver
                                ? 'border-primary bg-primary/5 dark:bg-primary/10'
                                : 'border-slate-200 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-900/30'
                        }`}
                    >
                        <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-primary/10 border border-primary/20 text-primary flex items-center justify-center shadow-xs">
                            <FileSpreadsheet className="w-7 h-7" />
                        </div>

                        <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1">
                            No Monthly Requisitions Found
                        </h3>
                        <p className="text-xs md:text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto mb-6">
                            Create a monthly requisition sheet for your property or drag & drop an existing Excel spreadsheet/vendor quote.
                        </p>

                        {/* Workflow Steps Guidance */}
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 max-w-xl mx-auto mb-6 text-left">
                            <div className="p-3 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                                <div className="text-[10px] font-black uppercase text-primary mb-0.5">Step 1</div>
                                <div className="text-xs font-bold text-slate-800 dark:text-slate-200">Build or Upload Sheet</div>
                                <div className="text-[11px] text-slate-500">Create online or upload Excel template</div>
                            </div>
                            <div className="p-3 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                                <div className="text-[10px] font-black uppercase text-sky-600 mb-0.5">Step 2</div>
                                <div className="text-xs font-bold text-slate-800 dark:text-slate-200">Attach Quotation</div>
                                <div className="text-[11px] text-slate-500">Add vendor pricing & select approver</div>
                            </div>
                            <div className="p-3 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                                <div className="text-[10px] font-black uppercase text-emerald-600 mb-0.5">Step 3</div>
                                <div className="text-xs font-bold text-slate-800 dark:text-slate-200">Approve & Issue PO</div>
                                <div className="text-[11px] text-slate-500">Generate PO and track material delivery</div>
                            </div>
                        </div>

                        {/* Action Buttons in Empty State */}
                        <div className="flex flex-wrap items-center justify-center gap-3">
                            {canCreateRequisition && (
                                <button
                                    onClick={() => {
                                        setEditingRequisition(null);
                                        setViewMode('create_sheet');
                                    }}
                                    className="px-5 py-2.5 rounded-xl bg-primary hover:bg-primary/90 text-white font-extrabold text-xs shadow-md shadow-primary/20 transition-all flex items-center gap-2 cursor-pointer"
                                >
                                    <Plus className="w-4 h-4" />
                                    <span>Create Requisition Sheet</span>
                                </button>
                            )}

                            {(isProcurementRole || isSuperAdmin) && (
                                <button
                                    onClick={handleDownloadAllPropertiesExcel}
                                    disabled={isExportingAll}
                                    className="px-4 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 text-xs font-bold transition-all flex items-center gap-2 cursor-pointer disabled:opacity-60"
                                >
                                    {isExportingAll ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <Download className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                                    <span>Download Master Sheet (.xlsx)</span>
                                </button>
                            )}
                        </div>
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm text-slate-600 dark:text-slate-300">
                            <thead className="bg-slate-50/90 dark:bg-slate-900/80 text-slate-500 dark:text-slate-400 uppercase text-[11px] tracking-wider font-bold border-b border-slate-200 dark:border-slate-700">
                                <tr>
                                    <th className="py-3.5 px-4 whitespace-nowrap">Center / Property</th>
                                    <th className="py-3.5 px-4 whitespace-nowrap">Period</th>
                                    <th className="py-3.5 px-4 whitespace-nowrap">Items & Estimated Amount</th>
                                    <th className="py-3.5 px-4 whitespace-nowrap">Requested By</th>
                                    <th className="py-3.5 px-4 whitespace-nowrap">Status</th>
                                    <th className="py-3.5 px-4 text-right whitespace-nowrap">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-700/50">
                                {filteredRequisitions.map(req => {
                                    const monthName = MONTH_NAMES[req.requisition_month - 1] || req.requisition_month;
                                    const itemsCount = req.total_items_count || req.items?.length || 0;
                                    const totalAmount = siteEstimatedAmount(req);
                                    const editInfo = siteEditInfo(req);
                                    const isEditableReq = canEditAnyRequisition && canSiteEditRequisition(req);

                                    return (
                                        <tr key={req.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-700/30 transition-colors">
                                            <td className="py-4 px-4 font-semibold text-slate-900 dark:text-white align-middle">
                                                <div className="flex items-center gap-2">
                                                    <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
                                                    <div>
                                                        <span>{req.property?.name || 'Property'}</span>
                                                        {req.floor_tag && req.floor_tag !== 'All Floors' && (
                                                            <span className="block text-[11px] font-bold text-emerald-600">
                                                                Floor: {req.floor_tag}
                                                            </span>
                                                        )}
                                                        {req.site_notes && (
                                                            <div className="flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-400 font-medium mt-1 truncate max-w-[220px]" title={`Creator note: ${req.site_notes}`}>
                                                                <MessageSquare className="w-3 h-3 text-amber-600 shrink-0" />
                                                                <span className="truncate italic">&quot;{req.site_notes}&quot;</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            </td>

                                            <td className="py-4 px-4 align-middle whitespace-nowrap">
                                                {movingMonthReqId === req.id ? (
                                                    <div className="flex items-center gap-1.5">
                                                        <select
                                                            value={moveMonthVal}
                                                            onChange={e => setMoveMonthVal(Number(e.target.value))}
                                                            className="h-7 px-1.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-semibold"
                                                        >
                                                            {MONTH_NAMES.map((mName, i) => (
                                                                <option key={mName} value={i + 1}>{mName.slice(0, 3)}</option>
                                                            ))}
                                                        </select>
                                                        <select
                                                            value={moveYearVal}
                                                            onChange={e => setMoveYearVal(Number(e.target.value))}
                                                            className="h-7 px-1.5 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-semibold"
                                                        >
                                                            {[2026, 2027, 2028].map(y => (
                                                                <option key={y} value={y}>{y}</option>
                                                            ))}
                                                        </select>
                                                        <button
                                                            type="button"
                                                            disabled={isMovingMonth}
                                                            onClick={async () => {
                                                                setIsMovingMonth(true);
                                                                try {
                                                                    const res = await fetch(`/api/procurement/requisitions/${req.id}`, {
                                                                        method: 'PATCH',
                                                                        headers: { 'Content-Type': 'application/json' },
                                                                        body: JSON.stringify({
                                                                            action: 'move_month',
                                                                            requisition_month: moveMonthVal,
                                                                            requisition_year: moveYearVal,
                                                                        }),
                                                                    });
                                                                    const data = await res.json();
                                                                    if (!res.ok) throw new Error(data.error || 'Failed to move month');
                                                                    setMovingMonthReqId(null);
                                                                    fetchRequisitions();
                                                                } catch (err: any) {
                                                                    alert(err.message || 'Failed to update month');
                                                                } finally {
                                                                    setIsMovingMonth(false);
                                                                }
                                                            }}
                                                            className="h-7 px-2 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold disabled:opacity-50 cursor-pointer"
                                                        >
                                                            {isMovingMonth ? '...' : 'Save'}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setMovingMonthReqId(null)}
                                                            className="h-7 px-1.5 rounded text-slate-500 hover:text-slate-800 text-[11px] cursor-pointer"
                                                        >
                                                            ✕
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <div className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                                                        <Calendar className="w-4 h-4 text-emerald-600 shrink-0" />
                                                        <span>{monthName} {req.requisition_year}</span>
                                                        {(isProcurementRole || isSuperAdmin) && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setMovingMonthReqId(req.id);
                                                                    setMoveMonthVal(req.requisition_month);
                                                                    setMoveYearVal(req.requisition_year);
                                                                }}
                                                                className="ml-1 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-[10px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
                                                                title="Move requisition to another month"
                                                            >
                                                                Move
                                                            </button>
                                                        )}
                                                    </div>
                                                )}
                                            </td>

                                            <td className="py-4 px-4 align-middle whitespace-nowrap">
                                                <div className="space-y-0.5">
                                                    <div className="flex items-center gap-2">
                                                        <span className="font-bold text-slate-900 dark:text-white">
                                                            ₹{totalAmount.toLocaleString('en-IN')}
                                                        </span>
                                                        {req.is_over_budget && (
                                                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-black uppercase whitespace-nowrap bg-rose-100 text-rose-800 border border-rose-200 dark:bg-rose-950 dark:text-rose-300 dark:border-rose-800 animate-pulse">
                                                                <AlertCircle className="w-3 h-3 text-rose-600 shrink-0" />
                                                                Over Budget (+₹{(req.over_budget_amount || 0).toLocaleString('en-IN')})
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-slate-500 font-medium flex items-center gap-2">
                                                        <span>{itemsCount} line items</span>
                                                        {req.budget_limit && req.budget_limit > 0 ? (
                                                            <span className="text-[11px] text-slate-400">
                                                                · Limit: ₹{req.budget_limit.toLocaleString('en-IN')}
                                                            </span>
                                                        ) : null}
                                                    </div>
                                                </div>
                                            </td>

                                            <td className="py-4 px-4 align-middle whitespace-nowrap">
                                                <div className="space-y-0.5">
                                                    <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                                                        {req.uploader?.full_name || req.uploader?.email || 'Site Admin'}
                                                    </div>
                                                    <div className="text-[11px] text-slate-400">
                                                        {new Date(req.created_at).toLocaleDateString('en-GB')}
                                                    </div>
                                                </div>
                                            </td>

                                            <td className="py-4 px-4 align-middle whitespace-nowrap">
                                                <div className="flex flex-col items-start gap-1">
                                                    <span className={`inline-flex items-center gap-1.5 h-6 px-2.5 rounded-lg text-[11px] font-black uppercase tracking-wider whitespace-nowrap shrink-0 ${
                                                        req.status === 'approved' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/80' :
                                                        req.status === 'ordered' ? 'bg-slate-100 text-slate-800 border border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700' :
                                                        req.status === 'rejected' ? 'bg-rose-50 text-rose-700 border border-rose-200/80 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/80' :
                                                        req.status === 'pending_approval' ? 'bg-slate-100 text-slate-700 border border-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' :
                                                        'bg-amber-50 text-amber-700 border border-amber-200/80 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/80'
                                                    }`}>
                                                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                                            req.status === 'approved' ? 'bg-emerald-500' :
                                                            req.status === 'ordered' ? 'bg-slate-700' :
                                                            req.status === 'rejected' ? 'bg-rose-500' :
                                                            req.status === 'pending_approval' ? 'bg-slate-500' :
                                                            'bg-amber-500'
                                                        }`} />
                                                        <span>
                                                            {req.status === 'ordered' ? 'PO Issued' :
                                                             req.status === 'pending_approval' ? 'Pending Approval' : req.status}
                                                        </span>
                                                    </span>
                                                    {editInfo && (
                                                        <div
                                                            className="inline-flex flex-col items-start gap-0.5 px-2 py-1 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-200 dark:border-indigo-800 text-[10px] leading-tight whitespace-normal max-w-[210px]"
                                                            title={`Edited ${editInfo.edit_count > 1 ? `(${editInfo.edit_count} times) ` : ''}by ${editInfo.edited_by_name}${editInfo.edited_at ? ` on ${formatEditDateTime(editInfo.edited_at)}` : ''}`}
                                                        >
                                                            <span className="inline-flex items-center gap-1 font-black uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                                                                <Pencil className="w-2.5 h-2.5 shrink-0" />
                                                                Edited{editInfo.edit_count > 1 ? ` #${editInfo.edit_count}` : ''}
                                                            </span>
                                                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                                                                By {editInfo.edited_by_name}
                                                            </span>
                                                            {editInfo.edited_at && (
                                                                <span className="text-slate-500 dark:text-slate-400 font-medium tabular-nums">
                                                                    {formatEditDateTime(editInfo.edited_at)}
                                                                </span>
                                                            )}
                                                        </div>
                                                    )}
                                                    {req.status === 'pending_approval' && siteVendorQuotation(req)?.is_reapproval && (
                                                        <span
                                                            className="inline-flex items-center h-5 px-2 rounded-md text-[10px] font-black uppercase tracking-wider whitespace-nowrap bg-amber-100 text-amber-800 border border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800"
                                                            title={siteVendorQuotation(req)?.reapproval_note || 'Comparison file was replaced after it was sent for approval'}
                                                        >
                                                            Re-approval · Rev {fileRevision(req)}
                                                        </span>
                                                    )}
                                                    {req.status === 'pending_approval' && req.approver_info?.name && (
                                                        <span className="text-[10px] font-medium text-slate-400 dark:text-slate-500 whitespace-nowrap truncate max-w-[140px]" title={req.approver_info.name}>
                                                            Approver: <strong className="text-slate-600 dark:text-slate-300 font-semibold">{req.approver_info.name}</strong>
                                                        </span>
                                                    )}
                                                    {(req.status === 'approved' || req.status === 'rejected' || req.status === 'ordered') && req.approver_info?.remarks && (
                                                        <span
                                                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold max-w-[200px] truncate ${
                                                                req.status === 'rejected'
                                                                    ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                                                    : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                            }`}
                                                            title={`${req.approver_info?.name || 'Approver'}: ${req.approver_info.remarks}`}
                                                        >
                                                            <MessageSquare className="w-2.5 h-2.5 shrink-0" />
                                                            <span className="truncate">{req.approver_info.remarks}</span>
                                                        </span>
                                                    )}
                                                    {req.status === 'ordered' && req.po_info?.po_number && (
                                                        <span className="text-[10px] font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                                            #{req.po_info.po_number}
                                                        </span>
                                                    )}
                                                    {req.delivery && (
                                                        <span
                                                            className={`inline-flex items-center gap-1 text-[10px] font-bold whitespace-nowrap ${req.delivery.state === 'delivered' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}
                                                            title={`${req.delivery.challans} delivery challan${req.delivery.challans === 1 ? '' : 's'} received`}
                                                        >
                                                            {req.delivery.state === 'delivered'
                                                                ? <PackageCheck className="w-3 h-3 shrink-0" />
                                                                : <Truck className="w-3 h-3 shrink-0" />}
                                                            {req.delivery.state === 'delivered'
                                                                ? 'Delivered'
                                                                : `Partly delivered · ${req.delivery.items_complete} of ${req.delivery.items_ordered} items`}
                                                        </span>
                                                    )}
                                                </div>
                                            </td>

                                            <td className="py-3 px-3 text-right align-middle">
                                                <div className="flex flex-wrap items-center justify-end gap-1.5 min-w-[240px]">
                                                    {/* Download Formatted Excel */}
                                                    <a
                                                        href={`/api/procurement/requisitions/${req.id}/export`}
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                        download
                                                        className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold whitespace-nowrap transition-all shadow-2xs shrink-0 cursor-pointer"
                                                        title="Download color-coded Excel spreadsheet matching site format"
                                                    >
                                                        <Download className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                                        <span>Download .xlsx</span>
                                                    </a>

                                                    {/* Edit & Re-upload Uploaded Monthly Requisition */}
                                                    {isEditableReq && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setEditingRequisition(req);
                                                                setViewMode('create_sheet');
                                                            }}
                                                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 text-xs font-bold whitespace-nowrap transition-all shadow-2xs shrink-0 cursor-pointer"
                                                            title="Edit this monthly requisition and re-upload updated sheet"
                                                        >
                                                            <Pencil className="w-3.5 h-3.5 shrink-0" />
                                                            <span>Edit</span>
                                                        </button>
                                                    )}

                                                    {/* Procurement: Upload Vendor Quotation & Request Approval */}
                                                    {isProcurementRole && req.status === 'submitted' && (
                                                        <button
                                                            onClick={() => {
                                                                setVendorQuoteModalReq(req);
                                                                setVendorName(req.vendor_quotation?.vendor_name || '');
                                                                setVendorQuotedAmount(String(siteVendorQuotation(req)?.total_quoted_amount ?? siteEstimatedAmount(req)));
                                                            }}
                                                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold whitespace-nowrap transition-all shadow-xs shrink-0 cursor-pointer"
                                                        >
                                                            <Upload className="w-3.5 h-3.5 text-white shrink-0" />
                                                            <span>Upload Quote & Approver</span>
                                                        </button>
                                                    )}
                                                    {/* Procurement: correct the comparison file already sent and ask for re-approval */}
                                                    {canReplaceFile(req) && (
                                                        <button
                                                            onClick={() => openReplaceForRow(req)}
                                                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold whitespace-nowrap transition-all shadow-xs shrink-0 cursor-pointer"
                                                            title={quoteBatchId(req) ? 'Replace the comparison file for every site in this upload and send for re-approval' : 'Replace the attached file and send for re-approval'}
                                                        >
                                                            <RefreshCw className="w-3.5 h-3.5 text-white shrink-0" />
                                                            <span>Replace File</span>
                                                        </button>
                                                    )}

                                                    {/* Procurement: Issue Purchase Order when status is approved */}
                                                    {isProcurementRole && req.status === 'approved' && (
                                                        <button
                                                            onClick={() => {
                                                                setIssuePoModalReq(req);
                                                                setPoNumber(`PO-${req.requisition_year}-${String(Math.floor(1000 + Math.random() * 9000))}`);
                                                                setPoVendorName(req.vendor_quotation?.vendor_name || '');
                                                                setPoAmount(String(siteVendorQuotation(req)?.total_quoted_amount ?? siteEstimatedAmount(req)));
                                                                setPoExpectedDeliveryDate('');
                                                                setPoNotes('');
                                                                setPoFile(null);
                                                            }}
                                                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap transition-all shadow-xs shrink-0 cursor-pointer"
                                                            title="Issue formal Purchase Order to vendor and alert site team"
                                                        >
                                                            <ShoppingCart className="w-3.5 h-3.5 text-white shrink-0" />
                                                            <span>Issue PO</span>
                                                        </button>
                                                    )}

                                                    {/* Property admin or ops super admin: delivery challan, from approval onwards */}
                                                    {(isPropertyAdmin || userRoleLower === 'ops_super_admin') && (req.status === 'approved' || req.status === 'ordered') && (
                                                        <button
                                                            onClick={() => setChallanModalReq(req)}
                                                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold whitespace-nowrap transition-all shadow-xs shrink-0 cursor-pointer"
                                                            title="Upload the delivery challan and add received items to stock"
                                                        >
                                                            <Truck className="w-3.5 h-3.5 text-white shrink-0" />
                                                            <span>Delivery Challan</span>
                                                        </button>
                                                    )}

                                                    {/* Review & Approve / View Details Modal */}
                                                    {(() => {
                                                        const targetApproverId = req.approver_info?.id || req.approver_info?.approver_id || (req as any).target_approver_id;
                                                        const isDesignatedApprover = Boolean(targetApproverId && user?.id === targetApproverId);
                                                        const canApproveThisReq = (isSuperAdmin || isDesignatedApprover) && req.status === 'pending_approval';

                                                        return (
                                                            <button
                                                                onClick={() => setApproverModalReq(req)}
                                                                className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all shadow-xs shrink-0 cursor-pointer ${
                                                                    canApproveThisReq
                                                                        ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                                                        : 'border border-slate-800 dark:border-slate-700 bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white'
                                                                }`}
                                                            >
                                                                {canApproveThisReq ? (
                                                                    <>
                                                                        <ShieldCheck className="w-3.5 h-3.5 text-white shrink-0" />
                                                                        <span>Review & Approve</span>
                                                                    </>
                                                                ) : (
                                                                    <>
                                                                        <Eye className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                                                                        <span>View Details</span>
                                                                    </>
                                                                )}
                                                            </button>
                                                        );
                                                    })()}

                                                    {/* Delete Option for Requester / Admins */}
                                                    {(() => {
                                                        const isOwner = Boolean(user?.id && (user.id === req.uploaded_by || user.id === req.uploader?.id));
                                                        const canDelete = isOwner || isSuperAdmin || isProcurementRole;

                                                        if (!canDelete) return null;

                                                        return (
                                                            <button
                                                                onClick={() => handleDeleteRequisition(req)}
                                                                className="inline-flex items-center justify-center h-8 w-8 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-all shrink-0 cursor-pointer"
                                                                title="Delete Requisition"
                                                            >
                                                                <Trash2 className="w-3.5 h-3.5" />
                                                            </button>
                                                        );
                                                    })()}
                                                </div>
                                            </td>
                                </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
            )}
            </>
            )}

            {/* Modal: Upload Vendor Quotation & Assign Approver */}
            <ModalPortal>
            <AnimatePresence>
                {vendorQuoteModalReq && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden"
                        >
                            <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                    <Upload className="w-5 h-5 text-sky-400" />
                                    <h3 className="font-bold text-base">Finalize Vendor Quote & Assign Approver</h3>
                                </div>
                                <button
                                    onClick={() => setVendorQuoteModalReq(null)}
                                    className="p-1 rounded-lg text-slate-400 hover:text-white"
                                >
                                    <X className="w-5 h-5" />
                                </button>
                            </div>

                            <form onSubmit={handleVendorQuotationSubmit} className="p-6 space-y-4">
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                                        Select Designated Approver <span className="text-red-500">*</span>
                                    </label>
                                    <RequisitionApproverSelect approvers={approverUsers} value={selectedApproverId}
                                        onChange={setSelectedApproverId} loading={approversLoading}
                                        error={approversError} onRetry={fetchApprovers} />
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                                        Attach Vendor Comparative Quotation Sheet (.xlsx / .pdf)
                                    </label>
                                    <input
                                        type="file"
                                        accept=".xlsx,.xls,.pdf,.csv"
                                        onChange={e => setVendorQuoteFile(e.target.files?.[0] || null)}
                                        className="w-full text-xs text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-sky-50 file:text-sky-700 hover:file:bg-sky-100"
                                    />
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                                        Procurement Notes for Approver
                                    </label>
                                    <textarea
                                        value={vendorNotes}
                                        onChange={e => setVendorNotes(e.target.value)}
                                        placeholder="Quotes received from 3 vendors, lowest quoted attached..."
                                        rows={2}
                                        className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-sky-500"
                                    />
                                </div>

                                <div className="flex items-center justify-end gap-2 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => setVendorQuoteModalReq(null)}
                                        className="h-9 px-4 inline-flex items-center justify-center rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={isSubmittingVendorQuote || approversLoading || !!approversError || !selectedApproverId}
                                        className="h-9 px-4.5 inline-flex items-center gap-1.5 rounded-xl text-xs font-black text-white bg-sky-600 hover:bg-sky-700 shadow-md shadow-sky-600/20 transition-all disabled:opacity-50 cursor-pointer"
                                    >
                                        {isSubmittingVendorQuote ? (
                                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        ) : (
                                            <Send className="w-3.5 h-3.5" />
                                        )}
                                        Send for In-App Approval
                                    </button>
                                </div>
                            </form>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>
            </ModalPortal>

            {challanModalReq && (
                <DeliveryChallanModal
                    requisitionId={challanModalReq.id}
                    title={`${challanModalReq.property?.name || 'Property'} - ${MONTH_NAMES[(challanModalReq.requisition_month || 1) - 1]} ${challanModalReq.requisition_year}`}
                    onClose={() => setChallanModalReq(null)}
                    onConfirmed={(message) => { alert(message); fetchRequisitions(); }}
                />
            )}

            {/* Modal: Issue Purchase Order (PO) */}
            <ModalPortal>
            <AnimatePresence>
                {issuePoModalReq && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
                        <motion.div
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            exit={{ opacity: 0, scale: 0.95 }}
                            className="bg-white dark:bg-slate-800 rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-700 w-full max-w-lg overflow-hidden"
                        >
                            <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                                        <ShoppingCart className="w-5 h-5" />
                                    </div>
                                    <div>
                                        <h3 className="text-base font-black">Issue Purchase Order (PO)</h3>
                                        <p className="text-xs text-slate-400">
                                            {issuePoModalReq.property?.name} • {MONTH_NAMES[(issuePoModalReq.requisition_month || 1) - 1]} {issuePoModalReq.requisition_year}
                                        </p>
                                    </div>
                                </div>
                                <button
                                    onClick={() => setIssuePoModalReq(null)}
                                    className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800"
                                >
                                    <X className="w-5 h-5" />
                                </button>
                            </div>

                            <form onSubmit={handleIssuePo} className="p-6 space-y-4">
                                <div className="p-3.5 bg-emerald-50 dark:bg-emerald-950/30 rounded-2xl border border-emerald-200 dark:border-emerald-800/40 text-xs">
                                    <span className="font-bold text-emerald-800 dark:text-emerald-300 block mb-0.5">Approved Requisition</span>
                                    <p className="text-emerald-700 dark:text-emerald-400">
                                        Approved for ₹{Number(siteVendorQuotation(issuePoModalReq)?.total_quoted_amount ?? siteEstimatedAmount(issuePoModalReq)).toLocaleString('en-IN')}. Issuing the PO will notify site staff via WhatsApp & Email.
                                    </p>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                                            PO Number <span className="text-red-500">*</span>
                                        </label>
                                        <input
                                            type="text"
                                            required
                                            value={poNumber}
                                            onChange={e => setPoNumber(e.target.value)}
                                            placeholder="e.g. PO-2026-089"
                                            className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-bold text-slate-900 dark:text-white focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                                        />
                                    </div>

                                    <div>
                                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                                            Final PO Amount (₹) <span className="text-red-500">*</span>
                                        </label>
                                        <input
                                            type="number"
                                            required
                                            min="0"
                                            step="0.01"
                                            value={poAmount}
                                            onChange={e => setPoAmount(e.target.value)}
                                            placeholder="Total PO Value"
                                            className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-bold text-emerald-600 dark:text-emerald-400 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                                        />
                                    </div>
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                                        Vendor / Supplier Name <span className="text-red-500">*</span>
                                    </label>
                                    <input
                                        type="text"
                                        required
                                        value={poVendorName}
                                        onChange={e => setPoVendorName(e.target.value)}
                                        placeholder="e.g. Reliable Spares & Supplies"
                                        className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-semibold text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                                    />
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                                        Expected Delivery Date
                                    </label>
                                    <input
                                        type="date"
                                        value={poExpectedDeliveryDate}
                                        onChange={e => setPoExpectedDeliveryDate(e.target.value)}
                                        className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-semibold text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                                    />
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                                        Attach PO Document / PDF (Optional)
                                    </label>
                                    <input
                                        type="file"
                                        accept=".pdf,.png,.jpg,.jpeg,.xlsx"
                                        onChange={e => setPoFile(e.target.files?.[0] || null)}
                                        className="w-full text-xs text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-emerald-50 file:text-emerald-700 hover:file:bg-emerald-100"
                                    />
                                </div>

                                <div>
                                    <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-1">
                                        Site Delivery Instructions / Notes
                                    </label>
                                    <textarea
                                        value={poNotes}
                                        onChange={e => setPoNotes(e.target.value)}
                                        placeholder="Items will be delivered in 2 lots. Site team to verify physical quantities on arrival..."
                                        rows={2}
                                        className="w-full px-3.5 py-2 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl text-sm text-slate-800 dark:text-slate-200 focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                                    />
                                </div>

                                <div className="flex items-center justify-end gap-2 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => setIssuePoModalReq(null)}
                                        className="h-9 px-4 inline-flex items-center justify-center rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="submit"
                                        disabled={isSubmittingPo}
                                        className="h-9 px-4.5 inline-flex items-center gap-1.5 rounded-xl text-xs font-black text-white bg-emerald-600 hover:bg-emerald-700 shadow-md shadow-emerald-600/20 transition-all disabled:opacity-50 cursor-pointer"
                                    >
                                        {isSubmittingPo ? (
                                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        ) : (
                                            <ShoppingCart className="w-3.5 h-3.5" />
                                        )}
                                        Issue PO & Notify Site
                                    </button>
                                </div>
                            </form>
                        </motion.div>
                    </div>
                )}
            </AnimatePresence>
            </ModalPortal>

            {/* Requisition review is rendered in-body when active */}

            {/* Property Monthly Requisition Budgets Manager Modal */}
            <PropertyBudgetManagerModal
                isOpen={showBudgetManagerModal}
                onClose={() => setShowBudgetManagerModal(false)}
                organizationId={organizationId || ''}
                properties={properties}
                onBudgetsUpdated={() => {
                    fetchRequisitions();
                }}
            />

            {/* Multi-Site Bulk Quote Upload & Approver Assignment Modal */}
            <BulkApproverUploadModal
                isOpen={showBulkApprovalModal}
                onClose={() => setShowBulkApprovalModal(false)}
                requisitions={requisitions}
                approvers={approverUsers}
                approversLoading={approversLoading}
                approversError={approversError}
                onRetryApprovers={fetchApprovers}
                organizationId={approverOrganizationId}
                currentUser={user}
                cumulativeRows={editedCumulativeRows}
                onSuccess={() => {
                    setEditedCumulativeRows(null);
                    fetchRequisitions();
                }}
            />
            {/* Replace the comparison file already sent and request re-approval */}
            <ReplaceComparisonFileModal
                isOpen={showReplaceModal}
                onClose={() => { setShowReplaceModal(false); setReplaceTarget(null); }}
                onSuccess={() => fetchRequisitions()}
                organizationId={approverOrganizationId}
                target={replaceTarget}
                uploads={replaceableUploads}
                approvers={approverUsers}
                approversLoading={approversLoading}
                approversError={approversError}
                onRetryApprovers={fetchApprovers}
            />
            {/* Monthly Requisition Feedback Modal */}
            <MonthlyFeedbackFormModal
                isOpen={isFeedbackModalOpen}
                onClose={() => setIsFeedbackModalOpen(false)}
                onSuccess={() => fetchRequisitions()}
                properties={properties}
                selectedPropertyId={propertyId || (properties.length > 0 ? properties[0].id : undefined)}
            />
        </div>
    );
}
