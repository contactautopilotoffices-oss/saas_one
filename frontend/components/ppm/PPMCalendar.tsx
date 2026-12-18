'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useDataCache } from '@/frontend/context/DataCacheContext';
import PersonIdentity from '@/frontend/components/shared/PersonIdentity';
import { ChevronLeft, ChevronRight, ChevronDown, Upload, X, CheckCircle2, Clock, AlertCircle, SkipForward, Loader2, FileSpreadsheet, CalendarDays, Camera, FileText, Receipt, Building2, LayoutDashboard, Maximize2, ExternalLink, Eye, Download, Pencil, Plus, Trash2, History } from 'lucide-react';
import { AnimatePresence, motion } from 'framer-motion';
import { useAuth } from '@/frontend/context/AuthContext';
import { maskStorageUrl } from '@/frontend/utils/storageUrl';

interface PPMSchedule {
    id: string;
    si_no: string | null;
    system_name: string;
    detail_name: string | null;
    scope_of_work: string | null;
    frequency: string;
    vendor_name: string | null;
    vendor_phone: string | null;
    vendor_contact_person: string | null;
    vendor_id?: string | null;
    maintenance_vendors?: { id: string; company_name: string; contact_person: string; phone: string; is_active?: boolean } | null;
    location: string | null;
    maker: string | null;
    checker: string | null;
    planned_date: string;
    done_date: string | null;
    remark: string | null;
    status: 'pending' | 'done' | 'postponed' | 'skipped';
    completion_photos: string[] | null;
    completion_doc_url: string | null;
    invoice_url: string | null;
    verification_status?: 'pending' | 'submitted' | 'verified' | 'rejected';
    attachments?: Record<string, any> | null;
    completed_by?: string | null;
    completed_at?: string | null;
    completed_by_user?: { full_name: string; email: string } | null;
}

interface Props {
    organizationId: string;
    propertyId?: string;
    properties?: { id: string; name: string }[];
    readOnly?: boolean;
    allowUpload?: boolean;
}

const STATUS_CONFIG = {
    pending: { label: 'Pending', color: 'bg-amber-500', text: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-200', icon: Clock },
    done: { label: 'Done', color: 'bg-emerald-500', text: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200', icon: CheckCircle2 },
    postponed: { label: 'Postponed', color: 'bg-rose-500', text: 'text-rose-700', bg: 'bg-rose-50', border: 'border-rose-200', icon: AlertCircle },
    skipped: { label: 'Skipped', color: 'bg-slate-400', text: 'text-slate-600', bg: 'bg-slate-50', border: 'border-slate-200', icon: SkipForward },
};

const FREQUENCY_CONFIG: Record<string, { text: string; bg: string; border: string; label: string }> = {
    yearly: { label: 'Yearly', text: 'text-indigo-700', bg: 'bg-indigo-50', border: 'border-indigo-200' },
    quarterly: { label: 'Quarterly', text: 'text-sky-700', bg: 'bg-sky-50', border: 'border-sky-200' },
    monthly: { label: 'Monthly', text: 'text-amber-700', bg: 'bg-amber-50', border: 'border-amber-200' },
    weekly: { label: 'Weekly', text: 'text-emerald-700', bg: 'bg-emerald-50', border: 'border-emerald-200' },
};

function getFrequencyStyle(frequency: string | null) {
    const key = (frequency || '').toLowerCase().trim();
    return FREQUENCY_CONFIG[key] || { text: 'text-slate-700', bg: 'bg-slate-50', border: 'border-slate-200', label: key || 'Unknown' };
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

export default function PPMCalendar({ organizationId, propertyId, properties = [], readOnly = false, allowUpload = true }: Props) {
    const { user, membership } = useAuth();
    const canUpload = !readOnly && allowUpload;
    const today = new Date();

    const [viewMonth, setViewMonth] = useState(today.getMonth() + 1);
    const [viewYear, setViewYear] = useState(today.getFullYear());
    const [schedules, setSchedules] = useState<PPMSchedule[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [selectedDate, setSelectedDate] = useState<string | null>(null);
    const [selectedTask, setSelectedTask] = useState<PPMSchedule | null>(null);
    const [previewPhotoUrl, setPreviewPhotoUrl] = useState<string | null>(null);
    const [isUpdating, setIsUpdating] = useState(false);
    const [updateError, setUpdateError] = useState<string | null>(null);
    const [selectedLocation, setSelectedLocation] = useState<string>('all');

    // Upload state
    // Active property filter — comes from props (global selector)
    const activePropertyId = (propertyId && propertyId !== 'all' && propertyId !== 'undefined' && propertyId !== 'null') ? propertyId : '';

    // Each month's schedules are kept in memory (per user): coming back to the tab or to a month shows them at once,
    // and they are refreshed quietly. A ref keeps the cache reader out of fetchSchedules' dependencies.
    const { getCachedData, setCachedData } = useDataCache();
    const readCache = useRef(getCachedData);
    readCache.current = getCachedData;

    const [showUpload, setShowUpload] = useState(false);
    const [uploadFile, setUploadFile] = useState<File | null>(null);
    const [uploadPropertyId, setUploadPropertyId] = useState(propertyId || '');
    const [isUploading, setIsUploading] = useState(false);
    const [uploadResult, setUploadResult] = useState<{ success?: boolean; message?: string } | null>(null);
    const [isClearing, setIsClearing] = useState(false);
    const [showClearConfirm, setShowClearConfirm] = useState(false);
    const [clearConfirmText, setClearConfirmText] = useState('');

    const [activeVendors, setActiveVendors] = useState<{ id: string; company_name: string; contact_person: string; phone: string }[]>([]);
    const [editVendorId, setEditVendorId] = useState<string | null>(null);
    const [editVendorName, setEditVendorName] = useState('');
    const [editVendorPhone, setEditVendorPhone] = useState('');
    const [editVendorContact, setEditVendorContact] = useState('');
    const [editStatus, setEditStatus] = useState<PPMSchedule['status']>('pending');
    const [editDoneDate, setEditDoneDate] = useState('');
    const [editRemark, setEditRemark] = useState('');
    const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
    const [isEditMode, setIsEditMode] = useState(false);

    // Add Task state
    const [showAddTaskModal, setShowAddTaskModal] = useState(false);
    const [isAddingTask, setIsAddingTask] = useState(false);
    const [addTaskError, setAddTaskError] = useState<string | null>(null);
    const [newTaskForm, setNewTaskForm] = useState({
        property_id: '',
        system_name: '',
        detail_name: '',
        scope_of_work: '',
        frequency: 'monthly',
        location: '',
        vendor_id: '',
        vendor_name: '',
        vendor_phone: '',
        vendor_contact_person: '',
        planned_date: '',
        maker: '',
        checker: '',
        remark: '',
    });

    // Delete Task state
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
    const [isDeletingTask, setIsDeletingTask] = useState(false);
    const [deleteError, setDeleteError] = useState<string | null>(null);

    // Activity Logs state
    const [showActivityLogsModal, setShowActivityLogsModal] = useState(false);
    const [activityLogs, setActivityLogs] = useState<any[]>([]);
    const [isLoadingLogs, setIsLoadingLogs] = useState(false);
    const [activityLogsFilter, setActivityLogsFilter] = useState<'all' | 'created' | 'updated' | 'deleted'>('all');

    useEffect(() => {
        setUploadPropertyId(propertyId || '');
    }, [propertyId]);

    // Fetch active vendors
    useEffect(() => {
        const fetchVendors = async () => {
            try {
                let url = `/api/vendors/maintenance?organization_id=${organizationId}`;
                if (activePropertyId) url += `&property_id=${activePropertyId}`;
                const res = await fetch(url);
                if (res.ok) {
                    const data = await res.json();
                    // Filter for active vendors only
                    setActiveVendors((data.vendors || []).filter((v: any) => v.is_active));
                }
            } catch (err) {
                console.error('Failed to fetch vendors for PPM:', err);
            }
        };
        fetchVendors();
    }, [organizationId, propertyId]);

    const fetchSchedules = useCallback(async () => {
        const cacheKey = `tab-ppm-${organizationId}-${activePropertyId || 'all'}-${viewYear}-${viewMonth}`;
        const cached = readCache.current(cacheKey);
        if (cached) setSchedules(cached.schedules); else setIsLoading(true);
        try {
            const params = new URLSearchParams({
                organization_id: organizationId,
                month: String(viewMonth),
                year: String(viewYear),
            });
            if (activePropertyId) params.set('property_id', activePropertyId);
            const res = await fetch(`/api/ppm/schedules?${params}`);
            if (res.ok) {
                const data = await res.json();
                setSchedules(data.schedules || []);
                setCachedData(cacheKey, { schedules: data.schedules || [] });
            }
        } finally {
            setIsLoading(false);
        }
    }, [organizationId, activePropertyId, viewMonth, viewYear, setCachedData]);

    useEffect(() => { fetchSchedules(); }, [fetchSchedules]);

    const availableLocations = useMemo(() => {
        return Array.from(new Set(schedules.map(s => s.location).filter(Boolean))).sort() as string[];
    }, [schedules]);

    const displaySchedules = useMemo(() => {
        if (selectedLocation === 'all') return schedules;
        return schedules.filter(s => s.location === selectedLocation);
    }, [schedules, selectedLocation]);

    // Group schedules by date
    const byDate = displaySchedules.reduce<Record<string, PPMSchedule[]>>((acc, s) => {
        const d = s.planned_date;
        if (!acc[d]) acc[d] = [];
        acc[d].push(s);
        return acc;
    }, {});

    // Calendar grid
    const firstDay = new Date(viewYear, viewMonth - 1, 1).getDay(); // 0=Sun
    const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();
    const calendarCells: (number | null)[] = [
        ...Array(firstDay).fill(null),
        ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
    ];
    while (calendarCells.length % 7 !== 0) calendarCells.push(null);

    const prevMonth = () => {
        if (viewMonth === 1) { setViewMonth(12); setViewYear(y => y - 1); }
        else setViewMonth(m => m - 1);
        setSelectedDate(null);
    };
    const nextMonth = () => {
        if (viewMonth === 12) { setViewMonth(1); setViewYear(y => y + 1); }
        else setViewMonth(m => m + 1);
        setSelectedDate(null);
    };

    const dateStr = (day: number) =>
        `${viewYear}-${String(viewMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

    const handleDayClick = (day: number) => {
        const d = dateStr(day);
        setSelectedDate(d);
        setSelectedTask(null);
    };

    const handleTaskClick = (task: PPMSchedule) => {
        setSelectedTask(task);
        setUpdateError(null);
        setEditStatus(task.status);
        setEditDoneDate(task.done_date || new Date().toISOString().split('T')[0]);
        setEditRemark(task.remark || '');
        setEditVendorId(task.vendor_id || null);
        setEditVendorName(task.vendor_name || '');
        setEditVendorPhone(task.vendor_phone || '');
        setEditVendorContact(task.vendor_contact_person || '');
        setIsEditMode(readOnly ? false : task.status !== 'done');
    };

    const handleUpdateTask = async () => {
        if (!selectedTask) return;
        setIsUpdating(true);
        setUpdateError(null);
        try {
            // Keep the existing vendor link unless the company name was actually
            // changed in this edit (a manual vendor override). Clearing it on every
            // save would drop the task out of the vendor dashboard and the
            // verification flow.
            const vendorNameChanged = (editVendorName || '') !== (selectedTask.vendor_name || '');
            const payload: any = {
                status: editStatus,
                done_date: editStatus === 'done' ? (editDoneDate || new Date().toISOString().split('T')[0]) : null,
                remark: editRemark || null,
                vendor_id: vendorNameChanged ? null : editVendorId,
                vendor_name: editVendorName || null,
                vendor_phone: editVendorPhone || null,
                vendor_contact_person: editVendorContact || null,
            };
            if (editStatus === 'done') {
                payload.completed_by = user?.id || null;
            }
            const res = await fetch(`/api/ppm/schedules/${selectedTask.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (res.ok) {
                await fetchSchedules();
                setSelectedTask(null);
            } else {
                // Never fail silently — a dropped write here went unnoticed for months.
                const detail = await res.json().catch(() => null);
                setUpdateError(detail?.error || `Could not save this update (${res.status}). Please retry or report it.`);
            }
        } catch (err) {
            setUpdateError(err instanceof Error ? err.message : 'Could not save this update. Please check your connection and retry.');
        } finally {
            setIsUpdating(false);
        }
    };

    const handleOpenAddTask = (initialDate?: string) => {
        const defaultDate = initialDate || selectedDate || `${viewYear}-${String(viewMonth).padStart(2, '0')}-${String(Math.min(today.getDate(), 28)).padStart(2, '0')}`;
        setNewTaskForm({
            property_id: activePropertyId || (properties.length > 0 ? properties[0].id : ''),
            system_name: '',
            detail_name: '',
            scope_of_work: '',
            frequency: 'monthly',
            location: '',
            vendor_id: '',
            vendor_name: '',
            vendor_phone: '',
            vendor_contact_person: '',
            planned_date: defaultDate,
            maker: (user as any)?.user_metadata?.full_name || '',
            checker: '',
            remark: '',
        });
        setAddTaskError(null);
        setShowAddTaskModal(true);
    };

    const handleCreateTask = async (e: React.FormEvent) => {
        e.preventDefault();
        const targetPropertyId = activePropertyId || newTaskForm.property_id;
        if (!targetPropertyId) {
            setAddTaskError('Please select a property.');
            return;
        }
        if (!newTaskForm.system_name.trim()) {
            setAddTaskError('System Name is required.');
            return;
        }
        if (!newTaskForm.planned_date) {
            setAddTaskError('Planned Date is required.');
            return;
        }

        setIsAddingTask(true);
        setAddTaskError(null);
        try {
            const res = await fetch('/api/ppm/schedules', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    organization_id: organizationId,
                    property_id: targetPropertyId,
                    system_name: newTaskForm.system_name,
                    detail_name: newTaskForm.detail_name,
                    scope_of_work: newTaskForm.scope_of_work,
                    frequency: newTaskForm.frequency,
                    location: newTaskForm.location,
                    vendor_id: newTaskForm.vendor_id || null,
                    vendor_name: newTaskForm.vendor_name || null,
                    vendor_phone: newTaskForm.vendor_phone || null,
                    vendor_contact_person: newTaskForm.vendor_contact_person || null,
                    planned_date: newTaskForm.planned_date,
                    maker: newTaskForm.maker || (user as any)?.user_metadata?.full_name || 'Team Member',
                    checker: newTaskForm.checker || null,
                    remark: newTaskForm.remark || null,
                }),
            });

            const data = await res.json();
            if (res.ok) {
                setShowAddTaskModal(false);
                await fetchSchedules();
            } else {
                setAddTaskError(data.error || 'Failed to add task.');
            }
        } catch (err: any) {
            setAddTaskError(err.message || 'Network error while adding task.');
        } finally {
            setIsAddingTask(false);
        }
    };

    const handleDeleteTask = async () => {
        if (!selectedTask) return;
        const targetTaskId = selectedTask.id;
        setIsDeletingTask(true);
        setDeleteError(null);
        try {
            const res = await fetch(`/api/ppm/schedules/${targetTaskId}`, {
                method: 'DELETE',
            });
            const data = await res.json();
            if (res.ok) {
                // Optimistically remove from state and update cache
                const cacheKey = `tab-ppm-${organizationId}-${activePropertyId || 'all'}-${viewYear}-${viewMonth}`;
                setSchedules(prev => {
                    const filtered = prev.filter(s => s.id !== targetTaskId);
                    setCachedData(cacheKey, { schedules: filtered });
                    return filtered;
                });
                setShowDeleteConfirm(false);
                setSelectedTask(null);
                await fetchSchedules();
            } else {
                setDeleteError(data.error || 'Failed to delete task.');
            }
        } catch (err: any) {
            setDeleteError(err.message || 'Network error while deleting task.');
        } finally {
            setIsDeletingTask(false);
        }
    };

    const handleOpenActivityLogs = async () => {
        setShowActivityLogsModal(true);
        setIsLoadingLogs(true);
        try {
            const params = new URLSearchParams({
                organization_id: organizationId,
                limit: '100',
            });
            if (activePropertyId) params.set('property_id', activePropertyId);
            const res = await fetch(`/api/ppm/activity-logs?${params}`);
            if (res.ok) {
                const data = await res.json();
                setActivityLogs(data.logs || []);
            }
        } catch (err) {
            console.error('Failed to load PPM activity logs:', err);
        } finally {
            setIsLoadingLogs(false);
        }
    };

    const handleAttachmentUpload = async (file: File, attachType: 'photo' | 'doc' | 'invoice') => {
        if (!selectedTask) return;
        setIsUploadingAttachment(true);
        try {
            const fd = new FormData();
            fd.append('file', file);
            fd.append('attach_type', attachType);
            const res = await fetch(`/api/ppm/schedules/${selectedTask.id}/attachments`, { method: 'POST', body: fd });
            const data = await res.json();
            if (res.ok) {
                if (attachType === 'photo') {
                    setSelectedTask(prev => {
                        if (!prev) return null;
                        const currentPhotos = prev.completion_photos || (prev.attachments?.photos as string[]) || [];
                        const updatedPhotos = [...currentPhotos, data.url];
                        return {
                            ...prev,
                            completion_photos: updatedPhotos,
                            attachments: { ...(prev.attachments || {}), photos: updatedPhotos }
                        };
                    });
                } else if (attachType === 'doc') {
                    setSelectedTask(prev => prev ? {
                        ...prev,
                        completion_doc_url: data.url,
                        attachments: { ...(prev.attachments || {}), certificate: data.url }
                    } : null);
                } else {
                    setSelectedTask(prev => prev ? {
                        ...prev,
                        invoice_url: data.url,
                        attachments: { ...(prev.attachments || {}), invoice: data.url }
                    } : null);
                }
                await fetchSchedules();
            }
        } finally {
            setIsUploadingAttachment(false);
        }
    };

    const handleAttachmentDelete = async (url: string, attachType: 'photo' | 'doc' | 'invoice') => {
        if (!selectedTask) return;
        const res = await fetch(`/api/ppm/schedules/${selectedTask.id}/attachments?url=${encodeURIComponent(url)}&attach_type=${attachType}`, { method: 'DELETE' });
        if (res.ok) {
            if (attachType === 'photo') {
                setSelectedTask(prev => {
                    if (!prev) return null;
                    const filtered = (prev.completion_photos || (prev.attachments?.photos as string[]) || []).filter(p => p !== url);
                    return {
                        ...prev,
                        completion_photos: filtered,
                        attachments: { ...(prev.attachments || {}), photos: filtered }
                    };
                });
            } else if (attachType === 'doc') {
                setSelectedTask(prev => prev ? {
                    ...prev,
                    completion_doc_url: null,
                    attachments: { ...(prev.attachments || {}), certificate: null }
                } : null);
            } else {
                setSelectedTask(prev => prev ? {
                    ...prev,
                    invoice_url: null,
                    attachments: { ...(prev.attachments || {}), invoice: null }
                } : null);
            }
            await fetchSchedules();
        }
    };

    const effectiveUploadPropertyId = uploadPropertyId || propertyId || '';

    const handleUpload = async () => {
        if (!uploadFile || !effectiveUploadPropertyId) {
            setUploadResult({ success: false, message: 'Please select a property before importing.' });
            return;
        }
        setIsUploading(true);
        setUploadResult(null);
        try {
            const fd = new FormData();
            fd.append('file', uploadFile);
            fd.append('organization_id', organizationId);
            fd.append('property_id', effectiveUploadPropertyId);
            const res = await fetch('/api/ppm/upload', { method: 'POST', body: fd });
            const data = await res.json();
            if (res.ok) {
                setUploadResult({ success: true, message: `${data.inserted} tasks imported successfully.` });
                await fetchSchedules();
                setTimeout(() => { setShowUpload(false); setUploadFile(null); setUploadResult(null); }, 2000);
            } else {
                setUploadResult({ success: false, message: data.error || 'Upload failed' });
            }
        } finally {
            setIsUploading(false);
        }
    };

    // Determine if this user is a property-scoped admin (not org-level)
    const isPropertyAdmin = membership?.org_role === 'property_admin' ||
        (!['org_super_admin', 'ops_super_admin', 'org_admin', 'admin', 'owner'].includes(membership?.org_role || '') && !!propertyId);

    // For property admins: always use their property. For org admins: use the selected property in the upload modal.
    const clearPropertyId = isPropertyAdmin ? propertyId : (uploadPropertyId || undefined);
    const clearPropertyName = properties.find(p => p.id === clearPropertyId)?.name;
    const expectedClearConfirm = clearPropertyName || 'DELETE';
    const isClearConfirmMatched =
        clearConfirmText.trim().toLowerCase() === expectedClearConfirm.trim().toLowerCase();

    const handleClearData = async () => {
        // Every destructive clear must target a specific property and pass typed confirmation.
        if (!clearPropertyId) {
            setUploadResult({ success: false, message: 'Please select a property to clear Planned Preventive Maintenance data for.' });
            return;
        }
        if (!isClearConfirmMatched) {
            setUploadResult({ success: false, message: `Type "${expectedClearConfirm}" to confirm deleting all maintenance records.` });
            return;
        }
        setIsClearing(true);
        try {
            const res = await fetch('/api/ppm/clear', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    organization_id: organizationId,
                    property_id: clearPropertyId,
                }),
            });
            if (res.ok) {
                setShowClearConfirm(false);
                setClearConfirmText('');
                setUploadResult({ success: true, message: 'Planned Preventive Maintenance data cleared successfully.' });
                await fetchSchedules();
            } else {
                const d = await res.json();
                setUploadResult({ success: false, message: d.error || 'Clear failed' });
            }
        } finally {
            setIsClearing(false);
        }
    };

    const dayTasks = selectedDate ? (byDate[selectedDate] || []) : [];

    return (
        <div className="flex flex-col h-full bg-white">
            {/* Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4 px-3 sm:px-6 py-2.5 sm:py-4 border-b border-slate-100 bg-white flex-shrink-0">
                <div className="flex items-center justify-between sm:justify-start gap-1 sm:gap-3 w-full sm:w-auto">
                    <div className="flex items-center gap-1 sm:gap-2">
                        <button onClick={prevMonth} className="p-1.5 sm:p-2 hover:bg-slate-100 rounded-lg sm:rounded-xl transition-colors active:scale-95" title="Previous month">
                            <ChevronLeft className="w-4 h-4 sm:w-5 sm:h-5 text-slate-600" />
                        </button>
                        <h2 className="text-sm sm:text-lg md:text-xl font-black text-slate-900 min-w-[110px] sm:min-w-[180px] text-center">
                            {MONTH_NAMES[viewMonth - 1]} {viewYear}
                        </h2>
                        <button onClick={nextMonth} className="p-1.5 sm:p-2 hover:bg-slate-100 rounded-lg sm:rounded-xl transition-colors active:scale-95" title="Next month">
                            <ChevronRight className="w-4 h-4 sm:w-5 sm:h-5 text-slate-600" />
                        </button>
                    </div>
                    <select
                        value={selectedLocation}
                        onChange={e => setSelectedLocation(e.target.value)}
                        className="px-2 py-1.5 sm:px-3 sm:py-1.5 border border-slate-200 rounded-lg sm:rounded-xl text-[11px] sm:text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary bg-white cursor-pointer ml-1 sm:ml-2 shadow-2xs max-w-[130px] sm:max-w-[170px] truncate"
                    >
                        <option value="all">All Floors {schedules.length > 0 ? `(${schedules.length})` : ''}</option>
                        {availableLocations.map(loc => {
                            const count = schedules.filter(s => s.location === loc).length;
                            return (
                                <option key={loc} value={loc}>{loc} ({count})</option>
                            );
                        })}
                    </select>
                </div>

                <div className="flex items-center gap-1.5 sm:gap-2.5 justify-end w-full sm:w-auto">
                    {/* Legend */}
                    <div className="hidden md:flex flex-wrap items-center gap-3 text-xs font-semibold">
                        {Object.entries(STATUS_CONFIG).map(([key, cfg]) => (
                            <span key={key} className="flex items-center gap-1.5">
                                <span className={`w-2.5 h-2.5 rounded-full ${cfg.color}`} />
                                {cfg.label}
                            </span>
                        ))}
                    </div>
                    {/* Frequency Legend */}
                    <div className="hidden lg:flex flex-wrap items-center gap-3 text-xs font-semibold pl-3 border-l border-slate-200">
                        {Object.entries(FREQUENCY_CONFIG).map(([key, cfg]) => (
                            <span key={key} className="flex items-center gap-1.5">
                                <span className={`w-2.5 h-2.5 rounded-full ${cfg.bg.replace('bg-', 'bg-').replace('50', '500')}`} />
                                <span className={cfg.text}>{cfg.label}</span>
                            </span>
                        ))}
                    </div>
                    <button
                        onClick={handleOpenActivityLogs}
                        className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-2.5 py-2 sm:px-3.5 sm:py-2 border border-slate-200 text-slate-700 bg-white text-xs sm:text-sm font-bold rounded-xl hover:bg-slate-50 active:scale-95 transition-all shrink-0"
                        title="View PPM Activity & Audit Logs"
                    >
                        <History className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-500 shrink-0" />
                        <span>Logs</span>
                    </button>
                    {!readOnly && (
                        <button
                            onClick={() => handleOpenAddTask()}
                            className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-2.5 py-2 sm:px-4 sm:py-2 bg-emerald-600 text-white text-xs sm:text-sm font-bold rounded-xl hover:bg-emerald-700 active:scale-95 transition-all shrink-0 shadow-xs"
                            title="Add new PPM task"
                        >
                            <Plus className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                            <span>Add Task</span>
                        </button>
                    )}
                    {canUpload && (
                        <button
                            onClick={() => setShowUpload(true)}
                            className="flex-1 sm:flex-initial flex items-center justify-center gap-1.5 px-2.5 py-2 sm:px-4 sm:py-2 bg-primary text-white text-xs sm:text-sm font-bold rounded-xl hover:bg-primary/90 active:scale-95 transition-all shrink-0"
                        >
                            <Upload className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                            <span className="hidden sm:inline">Upload Excel</span>
                            <span className="sm:hidden">Import</span>
                        </button>
                    )}
                </div>
            </div>

            <div className="flex flex-1 overflow-hidden">
                {/* Calendar Grid */}
                <div className="flex-1 overflow-auto p-2 sm:p-4">
                    {isLoading ? (
                        <div className="flex items-center justify-center h-64">
                            <Loader2 className="w-8 h-8 animate-spin text-primary" />
                        </div>
                    ) : (
                        <>
                            {/* Day headers */}
                            <div className="grid grid-cols-7 mb-2">
                                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
                                    <div key={d} className="text-center text-[10px] sm:text-xs font-black text-slate-400 uppercase tracking-wider py-1 sm:py-2">
                                        <span className="hidden sm:inline">{d}</span>
                                        <span className="sm:hidden">{d[0]}</span>
                                    </div>
                                ))}
                            </div>
                            {/* Cells */}
                            <div className="grid grid-cols-7 gap-1 sm:gap-1.5 md:gap-2">
                                {calendarCells.map((day, idx) => {
                                    if (!day) return <div key={idx} className="min-h-[56px] sm:min-h-[76px] md:min-h-[96px]" />;
                                    const d = dateStr(day);
                                    const tasks = byDate[d] || [];
                                    const isToday = d === today.toISOString().split('T')[0];
                                    const isSelected = d === selectedDate;
                                    const doneCnt = tasks.filter(t => t.status === 'done').length;
                                    const pendingCnt = tasks.filter(t => t.status === 'pending').length;
                                    const postponedCnt = tasks.filter(t => t.status === 'postponed').length;

                                    return (
                                        <div
                                            key={d}
                                            onClick={() => handleDayClick(day)}
                                            className={`min-h-[56px] sm:min-h-[76px] md:min-h-[96px] rounded-lg md:rounded-xl border p-1 sm:p-2 cursor-pointer transition-all flex flex-col justify-between
                                                ${isSelected ? 'border-primary bg-primary/5 shadow-xs ring-1 ring-primary' : 'border-slate-100 hover:border-primary/40 hover:bg-slate-50'}
                                                ${isToday ? 'ring-2 ring-primary bg-primary/5' : 'bg-white'}
                                            `}
                                        >
                                            <div className="flex items-center justify-between">
                                                <div className={`text-xs sm:text-sm font-black w-5 h-5 sm:w-6 sm:h-6 md:w-7 md:h-7 flex items-center justify-center rounded-full
                                                    ${isToday ? 'bg-primary text-white shadow-xs' : 'text-slate-700'}`}>
                                                    {day}
                                                </div>
                                                {/* Mobile task badge indicator */}
                                                {tasks.length > 0 && (
                                                    <span className="md:hidden text-[9px] font-extrabold text-primary bg-primary/10 px-1 py-0.5 rounded-md">
                                                        {tasks.length}
                                                    </span>
                                                )}
                                            </div>

                                            {tasks.length > 0 && (
                                                <div className="space-y-1 mt-1">
                                                    {/* Status dots */}
                                                    <div className="flex flex-wrap gap-1">
                                                        {pendingCnt > 0 && <span className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full bg-amber-500" title={`${pendingCnt} Pending`} />}
                                                        {doneCnt > 0 && <span className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full bg-emerald-500" title={`${doneCnt} Done`} />}
                                                        {postponedCnt > 0 && <span className="w-1.5 h-1.5 sm:w-2 sm:h-2 rounded-full bg-rose-500" title={`${postponedCnt} Postponed`} />}
                                                    </div>

                                                    {/* Task pills — Desktop only (md and up) */}
                                                    <div className="hidden md:block space-y-0.5">
                                                        {tasks.slice(0, 2).map(t => {
                                                            const fcfg = getFrequencyStyle(t.frequency);
                                                            return (
                                                                <div
                                                                    key={t.id}
                                                                    className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md truncate ${fcfg.bg} ${fcfg.text}`}
                                                                    title={`${t.location ? `[${t.location}] ` : ''}${t.system_name}${t.detail_name ? ` - ${t.detail_name}` : ''}`}
                                                                >
                                                                    {t.location ? `${t.location.replace(/ floor/i, 'F')} · ${t.system_name}` : t.system_name}
                                                                </div>
                                                            );
                                                        })}
                                                        {tasks.length > 2 && (
                                                            <div className="text-[10px] font-black text-slate-400">+{tasks.length - 2} more</div>
                                                        )}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </>
                    )}
                </div>

                {/* Side Panel / Mobile Bottom Sheet — Day Detail */}
                <AnimatePresence>
                    {selectedDate && (
                        <>
                            {/* Backdrop for Mobile */}
                            <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                exit={{ opacity: 0 }}
                                onClick={() => setSelectedDate(null)}
                                className="fixed inset-0 bg-black/40 backdrop-blur-xs z-40 md:hidden"
                            />
                            <motion.div
                                initial={{ y: '100%' }}
                                animate={{ y: 0 }}
                                exit={{ y: '100%' }}
                                transition={{ type: 'spring', damping: 25, stiffness: 200 }}
                                className="fixed inset-x-0 bottom-0 z-50 bg-white rounded-t-3xl shadow-2xl border-t border-slate-100 max-h-[80vh] flex flex-col
                                           md:relative md:inset-auto md:z-auto md:w-80 lg:w-96 md:rounded-none md:border-t-0 md:border-l md:shadow-none md:max-h-none md:h-full md:transform-none"
                            >
                                {/* Mobile handle bar */}
                                <div className="w-12 h-1.5 bg-slate-200 rounded-full mx-auto my-2 md:hidden" />

                                <div className="flex items-center justify-between p-4 border-b border-slate-100 flex-shrink-0">
                                    <div>
                                        <p className="text-xs font-black text-slate-400 uppercase tracking-widest">Tasks for</p>
                                        <p className="text-lg font-black text-slate-900">
                                            {new Date(selectedDate + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}
                                        </p>
                                    </div>
                                    <button onClick={() => setSelectedDate(null)} className="p-2 hover:bg-slate-100 rounded-xl transition-colors">
                                        <X className="w-5 h-5 text-slate-500" />
                                    </button>
                                </div>
                                {!readOnly && (
                                    <div className="p-3 border-b border-slate-100 bg-slate-50/50">
                                        <button
                                            onClick={() => handleOpenAddTask(selectedDate)}
                                            className="flex items-center justify-center gap-1.5 w-full py-2 px-3 bg-white border border-emerald-300 text-emerald-700 hover:bg-emerald-50 rounded-xl text-xs font-bold transition-all shadow-2xs"
                                        >
                                            <Plus className="w-3.5 h-3.5" />
                                            <span>Add Task for this Date</span>
                                        </button>
                                    </div>
                                )}
                                <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
                                    {dayTasks.length === 0 ? (
                                        <div className="text-center py-10 text-slate-400">
                                            <CalendarDays className="w-10 h-10 mx-auto mb-2 opacity-40" />
                                            <p className="text-sm font-semibold">No tasks scheduled for this date</p>
                                        </div>
                                    ) : dayTasks.map(task => {
                                        const cfg = STATUS_CONFIG[task.status];
                                        const fcfg = getFrequencyStyle(task.frequency);
                                        const Icon = cfg.icon;
                                        return (
                                            <div
                                                key={task.id}
                                                onClick={() => handleTaskClick(task)}
                                                className={`p-3.5 rounded-xl border cursor-pointer hover:shadow-md transition-all ${fcfg.bg} ${fcfg.border}`}
                                            >
                                                <div className="flex items-start gap-2.5">
                                                    <Icon className={`w-4 h-4 mt-0.5 flex-shrink-0 ${cfg.text}`} />
                                                    <div className="flex-1 min-w-0">
                                                        <div className="flex items-center justify-between gap-2">
                                                            <div className="flex items-center gap-1.5 min-w-0">
                                                                <p className={`text-xs font-black truncate ${fcfg.text}`}>{task.system_name}</p>
                                                                {task.location && (
                                                                    <span className="px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider rounded bg-slate-200/90 text-slate-700 shrink-0">
                                                                        {task.location}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <div className="flex items-center gap-1.5 shrink-0">
                                                                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${cfg.bg} ${cfg.text}`}>
                                                                    {cfg.label}
                                                                </span>
                                                                {!readOnly && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            setSelectedTask(task);
                                                                            setDeleteError(null);
                                                                            setShowDeleteConfirm(true);
                                                                        }}
                                                                        className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition-colors"
                                                                        title="Delete this task"
                                                                    >
                                                                        <Trash2 className="w-3.5 h-3.5" />
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>
                                                        {task.detail_name && <p className="text-xs text-slate-600 font-medium mt-0.5 truncate">{task.detail_name}</p>}
                                                        {(task.vendor_name || task.vendor_phone) && (
                                                            <p className="text-[11px] text-slate-500 mt-1">
                                                                Vendor: {task.vendor_name || '—'}
                                                                {task.vendor_contact_person && ` · ${task.vendor_contact_person}`}
                                                                {task.vendor_phone && ` · ${task.vendor_phone}`}
                                                            </p>
                                                        )}
                                                        {task.location && <p className="text-[11px] text-slate-500 mt-0.5">📍 {task.location}</p>}
                                                        {task.remark && <p className="text-xs text-slate-600 italic mt-1 bg-white/60 p-1.5 rounded-lg border border-slate-100">"{task.remark}"</p>}
                                                        {task.status === 'done' && task.attachments?.completed_by_name && (
                                                            <p className="text-[11px] text-emerald-600 font-bold mt-1">
                                                                Completed by <PersonIdentity userId={task.attachments.completed_by || task.completed_by} name={task.attachments.completed_by_name} />
                                                            </p>
                                                        )}
                                                        {task.verification_status === 'submitted' && (
                                                            <span className="inline-block mt-1 px-2 py-0.5 bg-blue-100 text-blue-700 text-[10px] font-extrabold rounded-md">
                                                                PROOF SUBMITTED — REVIEW
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </motion.div>
                        </>
                    )}
                </AnimatePresence>
            </div>

            {/* Task Update Modal */}
            {selectedTask && (
                <div className="fixed inset-0 bg-black/60 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4 backdrop-blur-xs" onClick={() => setSelectedTask(null)}>
                    <div className="bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-lg max-h-[92vh] sm:max-h-[90vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
                        <div className="w-12 h-1.5 bg-slate-200 rounded-full mx-auto mt-2.5 sm:hidden" />
                        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-100 flex-shrink-0">
                            <div className="min-w-0 pr-2">
                                <p className="text-[10px] sm:text-xs text-slate-400 font-bold uppercase tracking-widest truncate">{selectedTask.status === 'done' && !isEditMode ? 'Task Details' : 'Update PPM Task'}</p>
                                <div className="flex items-center gap-2 truncate">
                                    <h3 className="text-base sm:text-lg font-black text-slate-900 truncate">{selectedTask.system_name}</h3>
                                    {selectedTask.location && (
                                        <span className="px-2 py-0.5 text-xs font-bold rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 shrink-0">
                                            📍 {selectedTask.location}
                                        </span>
                                    )}
                                </div>
                            </div>
                            <div className="flex items-center gap-1">
                                {!readOnly && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setDeleteError(null);
                                            setShowDeleteConfirm(true);
                                        }}
                                        className="p-2 hover:bg-rose-50 text-slate-400 hover:text-rose-600 rounded-xl transition-colors"
                                        title="Delete this PPM task"
                                    >
                                        <Trash2 className="w-4 h-4 sm:w-5 sm:h-5" />
                                    </button>
                                )}
                                <button onClick={() => setSelectedTask(null)} className="p-2 hover:bg-slate-100 rounded-xl text-slate-500 transition-colors">
                                    <X className="w-5 h-5" />
                                </button>
                            </div>
                        </div>
                        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1 overscroll-contain">
                            {/* Info */}
                            <div className="bg-slate-50 rounded-xl p-3 text-xs space-y-1 text-slate-600">
                                {selectedTask.detail_name && <p><span className="font-bold">Equipment:</span> {selectedTask.detail_name}</p>}
                                {selectedTask.scope_of_work && <p><span className="font-bold">Scope:</span> {selectedTask.scope_of_work}</p>}
                                {(selectedTask.vendor_name || selectedTask.vendor_phone) && (
                                    <div className="flex items-start gap-1">
                                        <span className="font-bold shrink-0">Vendor:</span>
                                        <span>
                                            {selectedTask.vendor_name || '—'}
                                            {selectedTask.vendor_contact_person && ` · ${selectedTask.vendor_contact_person}`}
                                            {selectedTask.vendor_phone && ` · ${selectedTask.vendor_phone}`}
                                        </span>
                                    </div>
                                )}
                                {selectedTask.location && <p><span className="font-bold">Location:</span> {selectedTask.location}</p>}
                                {selectedTask.maker && <p><span className="font-bold">Maker:</span> {selectedTask.maker} {selectedTask.checker ? `· Checker: ${selectedTask.checker}` : ''}</p>}
                                {selectedTask.remark && !isEditMode && <p><span className="font-bold">Remark:</span> {selectedTask.remark}</p>}
                                <p><span className="font-bold">Planned:</span> {new Date(selectedTask.planned_date + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                                {selectedTask.status === 'done' && (
                                    <p className="text-emerald-700 font-semibold mt-1">
                                        <span className="font-bold">Status:</span> Done
                                        {selectedTask.done_date && ` on ${new Date(selectedTask.done_date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`}
                                        {selectedTask.attachments?.completed_by_name && <> by <PersonIdentity userId={selectedTask.attachments.completed_by || selectedTask.completed_by} name={selectedTask.attachments.completed_by_name} /></>}
                                    </p>
                                )}
                            </div>

                            {/* Status */}
                            {isEditMode && (
                                <>
                                    <div>
                                        <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-2 block">Status</label>
                                        <div className="grid grid-cols-2 gap-2">
                                            {(Object.entries(STATUS_CONFIG) as [PPMSchedule['status'], typeof STATUS_CONFIG['pending']][]).map(([key, cfg]) => {
                                                const Icon = cfg.icon;
                                                return (
                                                    <button
                                                        key={key}
                                                        type="button"
                                                        onClick={() => setEditStatus(key)}
                                                        className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-bold transition-all
                                                            ${editStatus === key ? `${cfg.bg} ${cfg.border} ${cfg.text} ring-2 ring-primary/20` : 'border-slate-200 text-slate-500 hover:border-slate-300'}`}
                                                    >
                                                        <Icon className="w-4 h-4" />
                                                        {cfg.label}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    {/* Done Date */}
                                    {editStatus === 'done' && (
                                        <div>
                                            <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Completion Date</label>
                                            <input
                                                type="date"
                                                value={editDoneDate}
                                                onChange={e => setEditDoneDate(e.target.value)}
                                                className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                            />
                                        </div>
                                    )}

                                    {/* Remark */}
                                    <div>
                                        <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Remark / Notes</label>
                                        <textarea
                                            value={editRemark}
                                            onChange={e => setEditRemark(e.target.value)}
                                            placeholder="Add notes or closure remarks..."
                                            className="w-full h-20 px-3 py-2.5 border border-slate-200 rounded-xl text-sm resize-none focus:outline-none focus:ring-2 focus:ring-primary"
                                        />
                                    </div>

                                    {/* Vendor Info */}
                                    <div>
                                        <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Vendor Details</label>
                                        <div className="space-y-2">
                                            <div>
                                                <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 block">Company Name</label>
                                                <input
                                                    type="text"
                                                    value={editVendorName}
                                                    onChange={e => setEditVendorName(e.target.value)}
                                                    placeholder="Enter company name..."
                                                    className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                                />
                                            </div>
                                            <div className="grid grid-cols-2 gap-2">
                                                <div>
                                                    <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 block">Contact Person</label>
                                                    <input
                                                        type="text"
                                                        value={editVendorContact}
                                                        onChange={e => setEditVendorContact(e.target.value)}
                                                        placeholder="Name..."
                                                        className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 block">Phone Number</label>
                                                    <input
                                                        type="text"
                                                        value={editVendorPhone}
                                                        onChange={e => setEditVendorPhone(e.target.value)}
                                                        placeholder="Phone..."
                                                        className="w-full px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                                    />
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </>
                            )}

                            {/* Completion Proof & Attachments — hidden when vendor has submitted/verified proof */}
                            {!['submitted', 'verified'].includes(selectedTask.verification_status || '') && (
                                <div className="space-y-3">
                                    <label className="text-xs font-black text-slate-700 uppercase tracking-widest block">
                                        {editStatus === 'done' ? 'Completion Proof & Documents' : 'Task Documents & Photos'}
                                    </label>

                                    {/* Photos */}
                                    <div className="border border-slate-200 rounded-xl p-3">
                                        <div className="flex items-center gap-2 mb-2">
                                            <Camera className="w-4 h-4 text-slate-500" />
                                            <span className="text-xs font-bold text-slate-700">Photos</span>
                                            {isEditMode && (
                                                <label className="ml-auto cursor-pointer">
                                                    <input
                                                        type="file"
                                                        accept="image/*"
                                                        multiple
                                                        className="hidden"
                                                        disabled={isUploadingAttachment}
                                                        onChange={async e => {
                                                            const files = Array.from(e.target.files || []) as File[];
                                                            for (const f of files) await handleAttachmentUpload(f, 'photo');
                                                            e.target.value = '';
                                                        }}
                                                    />
                                                    <span className="text-xs font-bold text-primary px-2.5 py-1 border border-primary/30 rounded-lg hover:bg-primary/5 transition-colors flex items-center gap-1">
                                                        {isUploadingAttachment ? <Loader2 className="w-3 h-3 animate-spin" /> : '+ Add Photos'}
                                                    </span>
                                                </label>
                                            )}
                                        </div>
                                        {Array.from(new Set([
                                            ...((selectedTask.attachments?.photos as string[]) || []),
                                            ...(selectedTask.completion_photos || [])
                                        ])).length > 0 ? (
                                            <div className="flex flex-wrap gap-2.5 pt-1">
                                                {Array.from(new Set([
                                                    ...((selectedTask.attachments?.photos as string[]) || []),
                                                    ...(selectedTask.completion_photos || [])
                                                ])).map((photoUrl, idx) => (
                                                    <div
                                                        key={idx}
                                                        className="relative group cursor-pointer overflow-hidden rounded-xl border border-slate-200 bg-slate-100"
                                                        onClick={() => setPreviewPhotoUrl(photoUrl)}
                                                    >
                                                        <img
                                                            src={maskStorageUrl(photoUrl) || photoUrl}
                                                            alt={`Completion photo ${idx + 1}`}
                                                            className="w-20 h-20 object-cover group-hover:scale-105 transition-transform duration-200"
                                                        />
                                                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex flex-col items-center justify-center text-white gap-1">
                                                            <Maximize2 className="w-4 h-4" />
                                                            <span className="text-[9px] font-bold">Enlarge</span>
                                                        </div>
                                                        {isEditMode && (
                                                            <button
                                                                type="button"
                                                                onClick={(e) => {
                                                                    e.stopPropagation();
                                                                    handleAttachmentDelete(photoUrl, 'photo');
                                                                }}
                                                                className="absolute top-1 right-1 w-5 h-5 bg-rose-500 text-white rounded-full flex items-center justify-center shadow-md hover:bg-rose-600 transition-colors z-10"
                                                            >
                                                                <X className="w-3 h-3" />
                                                            </button>
                                                        )}
                                                    </div>
                                                ))}
                                            </div>
                                        ) : (
                                            <p className="text-[11px] text-slate-400">No photos uploaded yet</p>
                                        )}
                                    </div>

                                    {/* Completion Certificate */}
                                    <div className="border border-slate-200 rounded-xl p-3">
                                        <div className="flex items-center gap-2 mb-2">
                                            <FileText className="w-4 h-4 text-slate-500" />
                                            <span className="text-xs font-bold text-slate-700">Completion Certificate / Service Report</span>
                                        </div>
                                        {selectedTask.attachments?.certificate || selectedTask.completion_doc_url ? (
                                            <div className="flex items-center gap-2">
                                                <a href={maskStorageUrl((selectedTask.attachments?.certificate as string) || selectedTask.completion_doc_url!) || ((selectedTask.attachments?.certificate as string) || selectedTask.completion_doc_url!)} target="_blank" rel="noopener noreferrer" className="text-xs font-bold text-primary underline flex items-center gap-1">
                                                    <ExternalLink className="w-3 h-3" /> View Certificate
                                                </a>
                                                {isEditMode && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleAttachmentDelete(((selectedTask.attachments?.certificate as string) || selectedTask.completion_doc_url)!, 'doc')}
                                                        className="text-rose-500 hover:text-rose-700 transition-colors ml-auto p-1"
                                                    >
                                                        <X className="w-3 h-3" />
                                                    </button>
                                                )}
                                            </div>
                                        ) : isEditMode ? (
                                            <label className="cursor-pointer inline-block">
                                                <input
                                                    type="file"
                                                    accept=".pdf,.doc,.docx"
                                                    className="hidden"
                                                    disabled={isUploadingAttachment}
                                                    onChange={async e => {
                                                        const f = e.target.files?.[0];
                                                        if (f) await handleAttachmentUpload(f, 'doc');
                                                        e.target.value = '';
                                                    }}
                                                />
                                                <span className="text-xs font-bold text-primary px-2.5 py-1.5 border border-primary/30 rounded-lg hover:bg-primary/5 transition-colors inline-flex items-center gap-1">
                                                    {isUploadingAttachment ? <Loader2 className="w-3 h-3 animate-spin" /> : <><Upload className="w-3 h-3" /> Upload PDF</>}
                                                </span>
                                            </label>
                                        ) : (
                                            <p className="text-[11px] text-slate-400">No certificate attached</p>
                                        )}
                                    </div>

                                    {/* Invoice */}
                                    <div className="border border-slate-200 rounded-xl p-3">
                                        <div className="flex items-center gap-2 mb-2">
                                            <Receipt className="w-4 h-4 text-slate-500" />
                                            <span className="text-xs font-bold text-slate-700">Invoice</span>
                                        </div>
                                        {selectedTask.attachments?.invoice || selectedTask.invoice_url ? (
                                            <div className="flex items-center gap-2">
                                                <a href={maskStorageUrl((selectedTask.attachments?.invoice as string) || selectedTask.invoice_url!) || ((selectedTask.attachments?.invoice as string) || selectedTask.invoice_url!)} target="_blank" rel="noopener noreferrer" className="text-xs font-bold text-primary underline flex items-center gap-1">
                                                    <ExternalLink className="w-3 h-3" /> View Invoice
                                                </a>
                                                {isEditMode && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleAttachmentDelete(((selectedTask.attachments?.invoice as string) || selectedTask.invoice_url)!, 'invoice')}
                                                        className="text-rose-500 hover:text-rose-700 transition-colors ml-auto p-1"
                                                    >
                                                        <X className="w-3 h-3" />
                                                    </button>
                                                )}
                                            </div>
                                        ) : isEditMode ? (
                                            <label className="cursor-pointer inline-block">
                                                <input
                                                    type="file"
                                                    accept=".pdf,.doc,.docx"
                                                    className="hidden"
                                                    disabled={isUploadingAttachment}
                                                    onChange={async e => {
                                                        const f = e.target.files?.[0];
                                                        if (f) await handleAttachmentUpload(f, 'invoice');
                                                        e.target.value = '';
                                                    }}
                                                />
                                                <span className="text-xs font-bold text-primary px-2.5 py-1.5 border border-primary/30 rounded-lg hover:bg-primary/5 transition-colors inline-flex items-center gap-1">
                                                    {isUploadingAttachment ? <Loader2 className="w-3 h-3 animate-spin" /> : <><Upload className="w-3 h-3" /> Upload PDF</>}
                                                </span>
                                            </label>
                                        ) : (
                                            <p className="text-[11px] text-slate-400">No invoice attached</p>
                                        )}
                                    </div>
                                </div>
                            )}

                            {/* Vendor Proof Verification Panel */}
                            {selectedTask.verification_status === 'submitted' && (
                                <div className="border border-blue-200 bg-blue-50 rounded-xl p-4 space-y-3">
                                    <p className="text-xs font-bold text-blue-800 uppercase tracking-wide">Vendor Submitted Proof — Review Required</p>
                                    {/* Show attachments from new jsonb column */}
                                    {selectedTask.attachments && Object.keys(selectedTask.attachments).length > 0 && (
                                        <div className="space-y-2">
                                            {Array.isArray(selectedTask.attachments.photos) && selectedTask.attachments.photos.map((url: string, i: number) => (
                                                <button
                                                    key={i}
                                                    type="button"
                                                    onClick={() => setPreviewPhotoUrl(url)}
                                                    className="flex items-center gap-2 text-xs font-bold text-blue-700 hover:text-blue-900 underline group text-left"
                                                >
                                                    <Camera className="w-3.5 h-3.5 flex-shrink-0" /> Photo {i + 1}
                                                    <span className="text-[10px] text-blue-500 opacity-80 font-medium">(Click to enlarge)</span>
                                                </button>
                                            ))}
                                            {selectedTask.attachments.certificate && (
                                                <a href={maskStorageUrl(selectedTask.attachments.certificate) || selectedTask.attachments.certificate} target="_blank" rel="noopener noreferrer"
                                                    className="flex items-center gap-2 text-xs font-bold text-blue-700 underline">
                                                    <FileText className="w-3.5 h-3.5 flex-shrink-0" /> Completion Certificate
                                                </a>
                                            )}
                                            {selectedTask.attachments.invoice && (
                                                <a href={maskStorageUrl(selectedTask.attachments.invoice) || selectedTask.attachments.invoice} target="_blank" rel="noopener noreferrer"
                                                    className="flex items-center gap-2 text-xs font-bold text-blue-700 underline">
                                                    <Receipt className="w-3.5 h-3.5 flex-shrink-0" /> Invoice
                                                </a>
                                            )}
                                        </div>
                                    )}
                                    {!readOnly && (
                                        <div className="flex gap-2 pt-1">
                                            <button
                                                onClick={async () => {
                                                    setIsUpdating(true);
                                                    setUpdateError(null);
                                                    try {
                                                        const res = await fetch(`/api/ppm/schedules/${selectedTask.id}`, {
                                                            method: 'PATCH',
                                                            headers: { 'Content-Type': 'application/json' },
                                                            body: JSON.stringify({ verification_status: 'verified' }),
                                                        });
                                                        if (!res.ok) {
                                                            const detail = await res.json().catch(() => null);
                                                            setUpdateError(detail?.error || `Could not approve this proof (${res.status}). Please retry or report it.`);
                                                            return;
                                                        }
                                                        setSchedules(prev => prev.map(s => s.id === selectedTask.id ? { ...s, verification_status: 'verified' } : s));
                                                        setSelectedTask(t => t ? { ...t, verification_status: 'verified' } : t);
                                                    } catch (err) {
                                                        setUpdateError(err instanceof Error ? err.message : 'Could not approve this proof. Please check your connection and retry.');
                                                    } finally {
                                                        setIsUpdating(false);
                                                    }
                                                }}
                                                disabled={isUpdating}
                                                className="flex-1 py-2 bg-emerald-600 text-white text-xs font-bold rounded-xl hover:bg-emerald-700 disabled:opacity-60 flex items-center justify-center gap-1"
                                            >
                                                <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                                            </button>
                                            <button
                                                onClick={async () => {
                                                    setIsUpdating(true);
                                                    setUpdateError(null);
                                                    try {
                                                        const res = await fetch(`/api/ppm/schedules/${selectedTask.id}`, {
                                                            method: 'PATCH',
                                                            headers: { 'Content-Type': 'application/json' },
                                                            body: JSON.stringify({ verification_status: 'rejected', status: 'pending' }),
                                                        });
                                                        if (!res.ok) {
                                                            const detail = await res.json().catch(() => null);
                                                            setUpdateError(detail?.error || `Could not reject this proof (${res.status}). Please retry or report it.`);
                                                            return;
                                                        }
                                                        setSchedules(prev => prev.map(s => s.id === selectedTask.id ? { ...s, verification_status: 'rejected', status: 'pending' } : s));
                                                        setSelectedTask(t => t ? { ...t, verification_status: 'rejected', status: 'pending' } : t);
                                                    } catch (err) {
                                                        setUpdateError(err instanceof Error ? err.message : 'Could not reject this proof. Please check your connection and retry.');
                                                    } finally {
                                                        setIsUpdating(false);
                                                    }
                                                }}
                                                disabled={isUpdating}
                                                className="flex-1 py-2 bg-red-50 text-red-600 border border-red-200 text-xs font-bold rounded-xl hover:bg-red-100 disabled:opacity-60 flex items-center justify-center gap-1"
                                            >
                                                <X className="w-3.5 h-3.5" /> Reject
                                            </button>
                                        </div>
                                    )}
                                </div>
                            )}

                            {selectedTask.verification_status === 'verified' && (
                                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-3">
                                    <div className="flex items-center gap-2 text-emerald-700 text-xs font-bold">
                                        <CheckCircle2 className="w-4 h-4" /> Vendor proof verified
                                    </div>
                                    {/* Always show uploaded docs for reference */}
                                    {selectedTask.attachments && (
                                        <div className="space-y-1.5 pt-1 border-t border-emerald-100">
                                            <p className="text-[10px] font-bold text-emerald-600 uppercase tracking-wide">Uploaded Documents</p>
                                            {Array.isArray(selectedTask.attachments.photos) && selectedTask.attachments.photos.map((url: string, i: number) => (
                                                <button
                                                    key={i}
                                                    type="button"
                                                    onClick={() => setPreviewPhotoUrl(url)}
                                                    className="flex items-center gap-2 text-xs font-bold text-emerald-700 hover:text-emerald-900 underline group text-left"
                                                >
                                                    <Camera className="w-3.5 h-3.5 flex-shrink-0" /> Photo {i + 1}
                                                    <span className="text-[10px] text-emerald-600 opacity-80 font-medium">(Click to enlarge)</span>
                                                </button>
                                            ))}
                                            {selectedTask.attachments.certificate && (
                                                <a href={maskStorageUrl(selectedTask.attachments.certificate) || selectedTask.attachments.certificate} target="_blank" rel="noopener noreferrer"
                                                    className="flex items-center gap-2 text-xs text-emerald-700 hover:underline">
                                                    <FileText className="w-3.5 h-3.5 flex-shrink-0" /> Completion Certificate
                                                </a>
                                            )}
                                            {selectedTask.attachments.invoice && (
                                                <a href={maskStorageUrl(selectedTask.attachments.invoice) || selectedTask.attachments.invoice} target="_blank" rel="noopener noreferrer"
                                                    className="flex items-center gap-2 text-xs text-emerald-700 hover:underline">
                                                    <Receipt className="w-3.5 h-3.5 flex-shrink-0" /> Invoice
                                                </a>
                                            )}
                                            {!selectedTask.attachments.photos?.length && !selectedTask.attachments.certificate && !selectedTask.attachments.invoice && (
                                                <p className="text-[10px] text-emerald-500 italic">No documents attached</p>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* Activity History & Audit Trail */}
                            <div className="border border-slate-200 rounded-xl p-3.5 bg-slate-50/70 space-y-2.5">
                                <div className="flex items-center gap-2 text-xs font-black text-slate-700 uppercase tracking-widest">
                                    <History className="w-3.5 h-3.5 text-slate-500" />
                                    <span>Activity & Audit Trail</span>
                                </div>
                                <div className="space-y-2 text-xs">
                                    {/* Creator Info */}
                                    <div className="flex items-start gap-2 bg-white p-2.5 rounded-lg border border-slate-100 shadow-2xs">
                                        <div className="w-2 h-2 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                                        <div className="flex-1 min-w-0">
                                            <p className="font-bold text-slate-800">
                                                Created by {selectedTask.attachments?.created_by_name ? <PersonIdentity userId={selectedTask.attachments.created_by} name={selectedTask.attachments.created_by_name} /> : selectedTask.maker || 'Team Member'}
                                            </p>
                                            <p className="text-[11px] text-slate-400 mt-0.5">
                                                {selectedTask.attachments?.created_at
                                                    ? new Date(selectedTask.attachments.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
                                                    : 'Initial schedule upload'}
                                            </p>
                                        </div>
                                    </div>

                                    {/* Update logs */}
                                    {Array.isArray(selectedTask.attachments?.activity_logs) && selectedTask.attachments.activity_logs
                                        .filter((l: any) => l.action === 'updated')
                                        .map((log: any, idx: number) => (
                                            <div key={idx} className="flex items-start gap-2 bg-white p-2.5 rounded-lg border border-slate-100 shadow-2xs">
                                                <div className="w-2 h-2 rounded-full bg-blue-500 mt-1.5 shrink-0" />
                                                <div className="flex-1 min-w-0">
                                                    <p className="font-bold text-slate-800">
                                                        Updated by {log.user_name ? <PersonIdentity userId={log.user_id} name={log.user_name} /> : 'Team Member'}
                                                    </p>
                                                    <p className="text-[11px] text-slate-600 mt-0.5">{log.details}</p>
                                                    <p className="text-[10px] text-slate-400 mt-0.5">
                                                        {new Date(log.timestamp).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                                                    </p>
                                                </div>
                                            </div>
                                        ))}

                                    {/* Completion Info */}
                                    {selectedTask.status === 'done' && (selectedTask.attachments?.completed_by_name || selectedTask.done_date) && (
                                        <div className="flex items-start gap-2 bg-emerald-50/80 p-2.5 rounded-lg border border-emerald-100 shadow-2xs">
                                            <div className="w-2 h-2 rounded-full bg-emerald-600 mt-1.5 shrink-0" />
                                            <div className="flex-1 min-w-0">
                                                <p className="font-bold text-emerald-800">
                                                    Marked Done{selectedTask.attachments?.completed_by_name ? <> by <PersonIdentity userId={selectedTask.attachments.completed_by || selectedTask.completed_by} name={selectedTask.attachments.completed_by_name} /></> : ''}
                                                </p>
                                                <p className="text-[11px] text-emerald-700 mt-0.5">
                                                    {selectedTask.done_date ? `Completion Date: ${selectedTask.done_date}` : ''}
                                                    {selectedTask.attachments?.completed_at ? ` (${new Date(selectedTask.attachments.completed_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })})` : ''}
                                                </p>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        {/* Sticky Modal Action Footer */}
                        <div className="p-3 sm:p-4 border-t border-slate-100 bg-white flex-shrink-0 space-y-2">
                            {updateError && (
                                <div className="flex items-start gap-2 bg-red-50 border border-red-200 rounded-xl p-2.5 text-xs text-red-700">
                                    <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
                                    <span>{updateError}</span>
                                </div>
                            )}
                            {!readOnly && !isEditMode && selectedTask.status === 'done' && (
                                <button
                                    type="button"
                                    onClick={() => setIsEditMode(true)}
                                    className="w-full py-2.5 sm:py-3 bg-slate-100 text-slate-700 font-bold rounded-xl hover:bg-slate-200 transition-all flex items-center justify-center gap-2 text-sm"
                                >
                                    <Pencil className="w-4 h-4" /> Edit Task Details
                                </button>
                            )}
                            {isEditMode && (
                                <div className="flex gap-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (selectedTask.status === 'done') setIsEditMode(false);
                                            else setSelectedTask(null);
                                        }}
                                        className="px-4 py-2.5 sm:py-3 border border-slate-200 text-slate-600 font-bold rounded-xl hover:bg-slate-50 transition-all text-sm"
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleUpdateTask}
                                        disabled={isUpdating}
                                        className="flex-1 py-2.5 sm:py-3 bg-primary text-white font-bold rounded-xl hover:bg-primary/90 disabled:opacity-60 transition-all flex items-center justify-center gap-2 text-sm shadow-sm"
                                    >
                                        {isUpdating ? <><Loader2 className="w-4 h-4 animate-spin" /> Saving...</> : 'Save Update'}
                                    </button>
                                </div>
                            )}

                            {!readOnly && (
                                <div className="pt-2 flex items-center justify-between border-t border-slate-100">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setDeleteError(null);
                                            setShowDeleteConfirm(true);
                                        }}
                                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-rose-600 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        <span>Delete Task</span>
                                    </button>
                                    <span className="text-[10px] text-slate-400 font-mono">PPM #{selectedTask.id.slice(0, 8)}</span>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Upload Modal */}
            {showUpload && (
                <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => { setShowUpload(false); setShowClearConfirm(false); setClearConfirmText(''); }}>
                    <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between p-5 border-b border-slate-100">
                            <div>
                                <h3 className="text-lg font-black text-slate-900">Upload 52-Week Maintenance Schedule</h3>
                                <p className="text-xs text-slate-500 mt-0.5">Excel format: SI No · System · Details · Scope · Frequency · Vendor · Location · Maker · Checker · [Month triplets]</p>
                            </div>
                            <button onClick={() => { setShowUpload(false); setShowClearConfirm(false); setClearConfirmText(''); }} className="p-1.5 hover:bg-slate-100 rounded-lg">
                                <X className="w-4 h-4 text-slate-500" />
                            </button>
                        </div>
                        <div className="p-5 space-y-4">
                            {/* Property selector */}
                            {properties.length > 0 && (
                                <div>
                                    <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Property</label>
                                    <select
                                        value={uploadPropertyId}
                                        onChange={e => { setUploadPropertyId(e.target.value); setClearConfirmText(''); }}
                                        className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                    >
                                        <option value="">— Select property —</option>
                                        {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                                    </select>
                                </div>
                            )}

                            {/* Template download — the site team should start from this,
                                not from a sheet of their own, or the columns land in the
                                wrong fields on import. */}
                            <a
                                href="/api/ppm/template"
                                download
                                className="flex items-center gap-3 w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl hover:bg-slate-100 hover:border-slate-300 transition-all group"
                            >
                                <FileSpreadsheet className="w-5 h-5 text-primary flex-shrink-0" />
                                <span className="flex-1 min-w-0">
                                    <span className="block text-sm font-bold text-slate-800">Download the blank template</span>
                                    <span className="block text-[11px] text-slate-500">Fill this and upload it back. A sheet with its own column order will import into the wrong fields.</span>
                                </span>
                                <Download className="w-4 h-4 text-slate-400 group-hover:text-primary flex-shrink-0" />
                            </a>

                            {/* File drop zone */}
                            <label className={`flex flex-col items-center justify-center w-full h-36 border-2 border-dashed rounded-2xl cursor-pointer transition-all
                                ${uploadFile ? 'border-emerald-400 bg-emerald-50' : 'border-slate-200 hover:border-primary/50 hover:bg-slate-50'}`}>
                                <input
                                    type="file"
                                    accept=".xlsx,.xls,.csv"
                                    className="hidden"
                                    onChange={e => setUploadFile(e.target.files?.[0] || null)}
                                />
                                {uploadFile ? (
                                    <>
                                        <FileSpreadsheet className="w-8 h-8 text-emerald-500 mb-2" />
                                        <p className="text-sm font-bold text-emerald-700">{uploadFile.name}</p>
                                        <p className="text-xs text-emerald-500">{(uploadFile.size / 1024).toFixed(1)} KB</p>
                                    </>
                                ) : (
                                    <>
                                        <Upload className="w-8 h-8 text-slate-300 mb-2" />
                                        <p className="text-sm font-bold text-slate-500">Click to select Excel file</p>
                                        <p className="text-xs text-slate-400">.xlsx or .xls</p>
                                    </>
                                )}
                            </label>

                            {uploadResult && (
                                <div className={`px-4 py-3 rounded-xl text-sm font-bold ${uploadResult.success ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                                    {uploadResult.message}
                                </div>
                            )}

                            <button
                                onClick={handleUpload}
                                disabled={!uploadFile || isUploading || !effectiveUploadPropertyId}
                                className="w-full py-3 bg-primary text-white font-bold rounded-xl hover:bg-primary/90 disabled:opacity-50 transition-all flex items-center justify-center gap-2"
                            >
                                {isUploading ? <><Loader2 className="w-4 h-4 animate-spin" /> Importing...</> : 'Import Maintenance Schedule'}
                            </button>

                            <p className="text-[11px] text-slate-400 text-center leading-relaxed">
                                Re-uploading replaces all existing Maintenance data for this property, so always upload the full sheet including past months and their Done Dates. Headers belong on row 3, data from row 4, and every three columns after Checker are one month (Planned Date · Done Date · Remark).
                            </p>

                            {/* Danger zone — clear all data */}
                            <div className="border-t border-slate-100 pt-3 mt-1">
                                {!showClearConfirm ? (
                                    <button
                                        onClick={() => { setShowClearConfirm(true); setClearConfirmText(''); }}
                                        className="w-full py-2 text-xs font-bold text-rose-500 hover:bg-rose-50 rounded-lg transition-all border border-rose-200"
                                    >
                                        🗑️ Clear All Maintenance Data
                                    </button>
                                ) : (
                                    <div className="bg-rose-50 rounded-xl p-3 space-y-2">
                                        {isPropertyAdmin ? (
                                            <p className="text-xs font-bold text-rose-700 text-center">
                                                This will permanently delete all maintenance records for <span className="underline">{properties.find(p => p.id === propertyId)?.name || 'this property'}</span>. Are you sure?
                                            </p>
                                        ) : (
                                            <>
                                                <p className="text-xs font-bold text-rose-700 text-center">Select a property to clear its maintenance data:</p>
                                                <select
                                                    value={uploadPropertyId}
                                                    onChange={e => { setUploadPropertyId(e.target.value); setClearConfirmText(''); }}
                                                    className="w-full px-3 py-2 border border-rose-300 rounded-lg text-xs bg-white text-slate-700"
                                                >
                                                    <option value="">— Select property —</option>
                                                    {properties.map(p => (
                                                        <option key={p.id} value={p.id}>{p.name}</option>
                                                    ))}
                                                </select>
                                                {uploadPropertyId && (
                                                    <p className="text-xs text-rose-600 text-center">
                                                        Will delete all maintenance records for <strong>{properties.find(p => p.id === uploadPropertyId)?.name}</strong>.
                                                    </p>
                                                )}
                                            </>
                                        )}
                                        {clearPropertyId && (
                                            <div className="space-y-1">
                                                <label className="block text-[11px] font-semibold text-rose-700 text-center">
                                                    Type <span className="font-mono font-bold bg-white px-1.5 py-0.5 rounded border border-rose-200">{expectedClearConfirm}</span> to confirm:
                                                </label>
                                                <input
                                                    type="text"
                                                    value={clearConfirmText}
                                                    onChange={e => setClearConfirmText(e.target.value)}
                                                    placeholder={expectedClearConfirm}
                                                    className="w-full px-3 py-1.5 border border-rose-300 rounded-lg text-xs bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-rose-400"
                                                />
                                            </div>
                                        )}
                                        <div className="flex gap-2">
                                            <button
                                                onClick={() => { setShowClearConfirm(false); setClearConfirmText(''); }}
                                                className="flex-1 py-2 text-xs font-bold border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50"
                                            >
                                                Cancel
                                            </button>
                                            <button
                                                onClick={handleClearData}
                                                disabled={isClearing || !clearPropertyId || !isClearConfirmMatched}
                                                className="flex-1 py-2 text-xs font-bold bg-rose-600 text-white rounded-lg hover:bg-rose-700 disabled:opacity-60 flex items-center justify-center gap-1"
                                            >
                                                {isClearing ? <><Loader2 className="w-3 h-3 animate-spin" /> Clearing...</> : 'Yes, Delete All'}
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Photo Lightbox Modal */}
            <AnimatePresence>
                {previewPhotoUrl && (
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        className="fixed inset-0 z-[100] bg-black/90 backdrop-blur-md flex flex-col items-center justify-center p-4"
                        onClick={() => setPreviewPhotoUrl(null)}
                    >
                        <div className="absolute top-4 right-4 flex items-center gap-3 z-10">
                            <a
                                href={maskStorageUrl(previewPhotoUrl) || previewPhotoUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={e => e.stopPropagation()}
                                className="p-2.5 bg-white/10 hover:bg-white/20 text-white rounded-full transition-colors backdrop-blur-sm"
                                title="Open original image in new tab"
                            >
                                <ExternalLink className="w-5 h-5" />
                            </a>
                            <button
                                onClick={() => setPreviewPhotoUrl(null)}
                                className="p-2.5 bg-white/10 hover:bg-white/20 text-white rounded-full transition-colors backdrop-blur-sm"
                                title="Close preview"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        <motion.div
                            initial={{ scale: 0.9, opacity: 0 }}
                            animate={{ scale: 1, opacity: 1 }}
                            exit={{ scale: 0.9, opacity: 0 }}
                            className="max-w-4xl max-h-[85vh] relative flex items-center justify-center p-2"
                            onClick={e => e.stopPropagation()}
                        >
                            <img
                                src={maskStorageUrl(previewPhotoUrl) || previewPhotoUrl}
                                alt="PPM Completion Proof"
                                className="max-w-full max-h-[85vh] object-contain rounded-2xl shadow-2xl border border-white/10"
                            />
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Delete Confirmation Modal */}
            {showDeleteConfirm && selectedTask && (
                <div className="fixed inset-0 bg-black/60 z-[80] flex items-center justify-center p-4 backdrop-blur-xs" onClick={() => setShowDeleteConfirm(false)}>
                    <div className="bg-white rounded-2xl shadow-2xl p-5 w-full max-w-sm space-y-4" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-full bg-rose-100 flex items-center justify-center text-rose-600 shrink-0">
                                <Trash2 className="w-5 h-5" />
                            </div>
                            <div>
                                <h4 className="text-base font-black text-slate-900">Delete PPM Task</h4>
                                <p className="text-xs text-slate-500">Recorded in audit log</p>
                            </div>
                        </div>
                        <p className="text-sm text-slate-700">
                            Are you sure you want to delete <span className="font-bold text-slate-900">"{selectedTask.system_name}"</span>{selectedTask.detail_name ? ` (${selectedTask.detail_name})` : ''}?
                        </p>
                        {deleteError && (
                            <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700">
                                {deleteError}
                            </div>
                        )}
                        <div className="flex gap-2 pt-2">
                            <button
                                type="button"
                                onClick={() => setShowDeleteConfirm(false)}
                                disabled={isDeletingTask}
                                className="flex-1 py-2.5 border border-slate-200 text-slate-600 font-bold rounded-xl hover:bg-slate-50 transition-colors text-sm"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleDeleteTask}
                                disabled={isDeletingTask}
                                className="flex-1 py-2.5 bg-rose-600 text-white font-bold rounded-xl hover:bg-rose-700 disabled:opacity-60 transition-colors text-sm flex items-center justify-center gap-1.5"
                            >
                                {isDeletingTask ? <><Loader2 className="w-4 h-4 animate-spin" /> Deleting...</> : 'Yes, Delete'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Add Task Modal */}
            {showAddTaskModal && (
                <div className="fixed inset-0 bg-black/60 z-[65] flex items-end sm:items-center justify-center p-0 sm:p-4 backdrop-blur-xs" onClick={() => setShowAddTaskModal(false)}>
                    <div className="bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-lg max-h-[92vh] sm:max-h-[90vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
                        <div className="w-12 h-1.5 bg-slate-200 rounded-full mx-auto mt-2.5 sm:hidden" />
                        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-100 flex-shrink-0">
                            <div>
                                <h3 className="text-base sm:text-lg font-black text-slate-900">Add New PPM Task</h3>
                                <p className="text-xs text-slate-500">Create a preventive maintenance schedule task with audit trail</p>
                            </div>
                            <button onClick={() => setShowAddTaskModal(false)} className="p-2 hover:bg-slate-100 rounded-xl text-slate-500 transition-colors">
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <form onSubmit={handleCreateTask} className="flex flex-col flex-1 overflow-hidden">
                            <div className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1 overscroll-contain">
                                {addTaskError && (
                                    <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-start gap-2">
                                        <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                                        <span>{addTaskError}</span>
                                    </div>
                                )}

                                {/* Property */}
                                {(!activePropertyId || properties.length > 1) && (
                                    <div>
                                        <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Property *</label>
                                        <select
                                            value={newTaskForm.property_id || activePropertyId}
                                            onChange={e => setNewTaskForm(prev => ({ ...prev, property_id: e.target.value }))}
                                            className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-white"
                                            required
                                        >
                                            <option value="">— Select Property —</option>
                                            {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                                        </select>
                                    </div>
                                )}

                                {/* System Name & Detail Name */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">System / Category *</label>
                                        <input
                                            type="text"
                                            value={newTaskForm.system_name}
                                            onChange={e => setNewTaskForm(prev => ({ ...prev, system_name: e.target.value }))}
                                            placeholder="e.g. HVAC, DG Set, Fire Alarm"
                                            className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                            required
                                        />
                                    </div>
                                    <div>
                                        <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Equipment / Detail</label>
                                        <input
                                            type="text"
                                            value={newTaskForm.detail_name}
                                            onChange={e => setNewTaskForm(prev => ({ ...prev, detail_name: e.target.value }))}
                                            placeholder="e.g. Chiller Unit #1"
                                            className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                        />
                                    </div>
                                </div>

                                {/* Scope of Work */}
                                <div>
                                    <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Scope of Work</label>
                                    <textarea
                                        value={newTaskForm.scope_of_work}
                                        onChange={e => setNewTaskForm(prev => ({ ...prev, scope_of_work: e.target.value }))}
                                        placeholder="Servicing procedure, checks, filter changes..."
                                        className="w-full h-20 px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm resize-none focus:outline-none focus:ring-2 focus:ring-primary"
                                    />
                                </div>

                                {/* Planned Date & Frequency */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    <div>
                                        <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Planned Date *</label>
                                        <input
                                            type="date"
                                            value={newTaskForm.planned_date}
                                            onChange={e => setNewTaskForm(prev => ({ ...prev, planned_date: e.target.value }))}
                                            className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-white"
                                            required
                                        />
                                    </div>
                                    <div>
                                        <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Frequency</label>
                                        <select
                                            value={newTaskForm.frequency}
                                            onChange={e => setNewTaskForm(prev => ({ ...prev, frequency: e.target.value }))}
                                            className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-white"
                                        >
                                            <option value="daily">Daily</option>
                                            <option value="weekly">Weekly</option>
                                            <option value="monthly">Monthly</option>
                                            <option value="quarterly">Quarterly</option>
                                            <option value="half-yearly">Half-Yearly</option>
                                            <option value="yearly">Yearly</option>
                                        </select>
                                    </div>
                                </div>

                                {/* Location & Floor */}
                                <div>
                                    <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Location / Floor</label>
                                    <input
                                        type="text"
                                        value={newTaskForm.location}
                                        onChange={e => setNewTaskForm(prev => ({ ...prev, location: e.target.value }))}
                                        placeholder="e.g. Basement 1, Terrace, 4th Floor"
                                        className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                    />
                                </div>

                                {/* Vendor assignment */}
                                <div>
                                    <label className="text-xs font-black text-slate-700 uppercase tracking-widest mb-1.5 block">Assigned Maintenance Vendor</label>
                                    {activeVendors.length > 0 && (
                                        <div className="mb-2">
                                            <select
                                                value={newTaskForm.vendor_id}
                                                onChange={e => {
                                                    const vId = e.target.value;
                                                    const found = activeVendors.find(v => v.id === vId);
                                                    setNewTaskForm(prev => ({
                                                        ...prev,
                                                        vendor_id: vId,
                                                        vendor_name: found?.company_name || prev.vendor_name,
                                                        vendor_phone: found?.phone || prev.vendor_phone,
                                                        vendor_contact_person: found?.contact_person || prev.vendor_contact_person,
                                                    }));
                                                }}
                                                className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary bg-white"
                                            >
                                                <option value="">— Select Registered Vendor (or type manually below) —</option>
                                                {activeVendors.map(v => (
                                                    <option key={v.id} value={v.id}>{v.company_name} {v.contact_person ? `(${v.contact_person})` : ''}</option>
                                                ))}
                                            </select>
                                        </div>
                                    )}
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                        <input
                                            type="text"
                                            value={newTaskForm.vendor_name}
                                            onChange={e => setNewTaskForm(prev => ({ ...prev, vendor_name: e.target.value }))}
                                            placeholder="Vendor Company Name"
                                            className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                        />
                                        <input
                                            type="text"
                                            value={newTaskForm.vendor_phone}
                                            onChange={e => setNewTaskForm(prev => ({ ...prev, vendor_phone: e.target.value }))}
                                            placeholder="Vendor Phone"
                                            className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                        />
                                    </div>
                                </div>

                                {/* Maker / Checker */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    <input
                                        type="text"
                                        value={newTaskForm.maker}
                                        onChange={e => setNewTaskForm(prev => ({ ...prev, maker: e.target.value }))}
                                        placeholder="Maker (defaults to you)"
                                        className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                    />
                                    <input
                                        type="text"
                                        value={newTaskForm.checker}
                                        onChange={e => setNewTaskForm(prev => ({ ...prev, checker: e.target.value }))}
                                        placeholder="Checker (optional)"
                                        className="w-full px-3 py-2.5 sm:py-2 border border-slate-200 rounded-xl text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                                    />
                                </div>
                            </div>

                            <div className="p-3 sm:p-4 border-t border-slate-100 flex gap-2 bg-slate-50 flex-shrink-0">
                                <button
                                    type="button"
                                    onClick={() => setShowAddTaskModal(false)}
                                    className="px-4 py-2.5 border border-slate-200 text-slate-600 font-bold rounded-xl hover:bg-white text-sm"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={isAddingTask}
                                    className="flex-1 py-2.5 bg-emerald-600 text-white font-bold rounded-xl hover:bg-emerald-700 disabled:opacity-60 transition-all text-sm flex items-center justify-center gap-2"
                                >
                                    {isAddingTask ? <><Loader2 className="w-4 h-4 animate-spin" /> Creating Task...</> : <><Plus className="w-4 h-4" /> Add Task</>}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* Property PPM Activity & Audit Logs Modal */}
            {showActivityLogsModal && (
                <div className="fixed inset-0 bg-black/60 z-[65] flex items-end sm:items-center justify-center p-0 sm:p-6 backdrop-blur-xs" onClick={() => setShowActivityLogsModal(false)}>
                    <div className="bg-white rounded-t-3xl sm:rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] sm:max-h-[88vh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
                        <div className="w-12 h-1.5 bg-slate-200 rounded-full mx-auto mt-2.5 sm:hidden" />
                        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-slate-100 flex-shrink-0">
                            <div className="min-w-0 pr-2">
                                <h3 className="text-base sm:text-lg font-black text-slate-900 flex items-center gap-2 truncate">
                                    <History className="w-5 h-5 text-primary shrink-0" />
                                    <span className="truncate">PPM Activity & Audit History</span>
                                </h3>
                                <p className="text-xs text-slate-500 truncate">Audit trail of who created, updated, and deleted tasks</p>
                            </div>
                            <button onClick={() => setShowActivityLogsModal(false)} className="p-2 hover:bg-slate-100 rounded-xl text-slate-500 transition-colors shrink-0">
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {/* Filter pills */}
                        <div className="px-4 sm:px-5 py-2.5 bg-slate-50 border-b border-slate-100 flex items-center gap-2 text-xs font-bold overflow-x-auto no-scrollbar flex-nowrap">
                            <span className="text-slate-500 mr-1 shrink-0">Filter:</span>
                            {(['all', 'created', 'updated', 'deleted'] as const).map(f => (
                                <button
                                    key={f}
                                    onClick={() => setActivityLogsFilter(f)}
                                    className={`px-3 py-1 rounded-lg uppercase tracking-wider text-[10px] font-black transition-colors shrink-0 ${
                                        activityLogsFilter === f
                                            ? 'bg-primary text-white'
                                            : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                                    }`}
                                >
                                    {f}
                                </button>
                            ))}
                        </div>

                        {/* Log list */}
                        <div className="p-3 sm:p-5 overflow-y-auto flex-1 space-y-2.5">
                            {isLoadingLogs ? (
                                <div className="flex items-center justify-center py-16">
                                    <Loader2 className="w-8 h-8 animate-spin text-primary" />
                                </div>
                            ) : activityLogs.filter(log => activityLogsFilter === 'all' || log.action === activityLogsFilter).length === 0 ? (
                                <div className="text-center py-16 text-slate-400">
                                    <History className="w-10 h-10 mx-auto mb-2 opacity-30" />
                                    <p className="text-sm font-semibold">No activity logs recorded yet</p>
                                </div>
                            ) : (
                                activityLogs
                                    .filter(log => activityLogsFilter === 'all' || log.action === activityLogsFilter)
                                    .map(log => {
                                        const isDelete = log.action === 'deleted';
                                        const isCreate = log.action === 'created';
                                        return (
                                            <div
                                                key={log.id}
                                                className={`p-3 sm:p-3.5 rounded-xl border text-xs transition-all ${
                                                    isDelete
                                                        ? 'bg-rose-50/60 border-rose-200'
                                                        : isCreate
                                                        ? 'bg-emerald-50/60 border-emerald-200'
                                                        : 'bg-slate-50/70 border-slate-200'
                                                }`}
                                            >
                                                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-1 sm:gap-2">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <span
                                                            className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider shrink-0 ${
                                                                isDelete
                                                                    ? 'bg-rose-600 text-white'
                                                                    : isCreate
                                                                    ? 'bg-emerald-600 text-white'
                                                                    : 'bg-blue-600 text-white'
                                                            }`}
                                                        >
                                                            {log.action}
                                                        </span>
                                                        <span className="font-black text-slate-900 break-words">{log.system_name}</span>
                                                        {log.detail_name && (
                                                            <span className="text-slate-500 font-medium break-words">({log.detail_name})</span>
                                                        )}
                                                    </div>
                                                    <span className="text-[10px] sm:text-[11px] text-slate-400 shrink-0">
                                                        {new Date(log.event_at).toLocaleString('en-IN', {
                                                            dateStyle: 'medium',
                                                            timeStyle: 'short',
                                                        })}
                                                    </span>
                                                </div>

                                                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
                                                    <span className="font-semibold text-slate-800">
                                                        By: <span className="font-black text-primary"><PersonIdentity userId={log.event_by} name={log.actor_name} /></span>
                                                    </span>
                                                    {log.planned_date && (
                                                        <span className="text-slate-500">Planned: {log.planned_date}</span>
                                                    )}
                                                    <span className="text-slate-700 w-full sm:w-auto">{log.details}</span>
                                                </div>
                                            </div>
                                        );
                                    })
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
