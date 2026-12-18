'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { createClient } from '@/frontend/utils/supabase/client';
import Skeleton from '@/frontend/components/ui/Skeleton';
import { motion } from 'framer-motion';
import { ChevronLeft, User, Calendar, CheckCircle2, Circle, Camera, Clock, Eye, Video, Play, ThumbsDown, Minus, ThumbsUp, Paperclip, Loader2, X, MapPin, ShieldCheck, Check, XCircle, MessageSquare, Image as ImageIcon, AlertCircle } from 'lucide-react';
import ImagePreviewModal from '@/frontend/components/shared/ImagePreviewModal';
import PersonIdentity from '@/frontend/components/shared/PersonIdentity';
import VideoPreviewModal from '@/frontend/components/shared/VideoPreviewModal';
import CameraCaptureModal from '@/frontend/components/shared/CameraCaptureModal';
import VideoCaptureModal from '@/frontend/components/shared/VideoCaptureModal';
import SOPCADOverlayView from '@/frontend/components/sop/SOPCADOverlayView';
import SOPAIParameterReview from '@/frontend/components/sop/SOPAIParameterReview';
import { compressImage } from '@/frontend/utils/image-compression';
import { compressVideo } from '@/frontend/utils/video-compression';
import { Toast } from '@/frontend/components/ui/Toast';


interface SOPCompletionDetailProps {
    completionId: string;
    propertyId: string;
    isAdmin?: boolean;
    onBack: () => void;
    onResume?: () => void;
}

// Format verbose AI writing into a direct, concise cause
export function formatDirectCause(text: string | null | undefined): string {
    if (!text || typeof text !== 'string') return '';
    let cleaned = text.trim();

    // 1. Gallery upload with timestamp
    const timeMatch = cleaned.match(/Actual image timestamp:\s*["']([^"']+)["']/i) ||
                      cleaned.match(/Actual image timestamp:\s*([^\r\n()]+)/i) ||
                      cleaned.match(/Taken:\s*["']?([^"')]+)["']?/i) ||
                      cleaned.match(/timestamp:\s*["']?([^"')]+)["']?/i);

    if (/gallery/i.test(cleaned) && timeMatch) {
        return `Gallery upload (Taken: ${timeMatch[1].trim()}) · Live camera capture required`;
    }

    if (/duplicate benchmark/i.test(cleaned) || /sample benchmark photo re-uploaded/i.test(cleaned)) {
        return 'Duplicate benchmark reference photo uploaded · Live capture required';
    }

    // 2. Outdated watermark timestamp
    const watermarkMatch = cleaned.match(/watermark.*?shows\s*["']?([^"']+)["']?/i) ||
                           cleaned.match(/watermark\s*\(([^)]+)\)/i);
    const shiftMatch = cleaned.match(/shift dates? (?:are|is)\s*["']?([^"']+)["']?/i) ||
                       cleaned.match(/scheduled.*?\(([^)]+)\)/i);

    if (watermarkMatch && shiftMatch) {
        return `Outdated watermark (${watermarkMatch[1].trim()}) · Scheduled: ${shiftMatch[1].trim()}`;
    }

    if (/gallery upload/i.test(cleaned) && (/missing verification watermark/i.test(cleaned) || /without live/i.test(cleaned))) {
        return 'Gallery upload without live watermark · Live camera capture required';
    }

    // 3. Strip verbose AI guidance / boilerplate
    cleaned = cleaned
        .replace(/Audits require a live camera capture with verified watermark\.?/gi, '')
        .replace(/Please tap ["']?Retake["']? to capture a fresh live photo\.?/gi, '')
        .replace(/Please tap ["']?Retake["']? to capture a fresh photo now\.?/gi, '')
        .replace(/Please tap ["']?Retake["']? to snap a live photo of the cleaned space\.?/gi, '')
        .replace(/Audits must show your actual on-site work\.?/gi, '')
        .replace(/Based on the visual comparison against the reference benchmark,?\s*/gi, '')
        .replace(/Based on the visual comparison,?\s*/gi, '')
        .replace(/According to (?:our|the) visual inspection,?\s*/gi, '')
        .replace(/Upon careful analysis of the provided image,?\s*/gi, '')
        .replace(/In comparison with the CAD benchmark,?\s*/gi, '')
        .replace(/In comparison with the reference photo,?\s*/gi, '')
        .replace(/The photo reveals that\s*/gi, '')
        .replace(/The inspection indicates that\s*/gi, '')
        .trim();

    cleaned = cleaned.replace(/^[-–—·.,\s]+|[-–—·.,\s]+$/g, '').trim();

    if (cleaned.length > 0) {
        cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }

    return cleaned || text;
}

// Satisfaction rating config
const RATINGS = [
    { value: 1, label: 'Needs Work', color: 'text-rose-500', bg: 'bg-rose-50', border: 'border-rose-200', activeBg: 'bg-rose-500', icon: ThumbsDown },
    { value: 2, label: 'Acceptable', color: 'text-amber-500', bg: 'bg-amber-50', border: 'border-amber-200', activeBg: 'bg-amber-500', icon: Minus },
    { value: 3, label: 'Excellent',  color: 'text-emerald-500', bg: 'bg-emerald-50', border: 'border-emerald-200', activeBg: 'bg-emerald-500', icon: ThumbsUp },
] as const;

const SOPCompletionDetail: React.FC<SOPCompletionDetailProps> = ({ completionId, propertyId, isAdmin, onBack, onResume }) => {
    const [completion, setCompletion] = useState<any>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
    const [previewVideoUrl, setPreviewVideoUrl] = useState<string | null>(null);
    const [ratingLoading, setRatingLoading] = useState<string | null>(null);
    const [currentUserId, setCurrentUserId] = useState<string | null>(null);
    const [showCameraModal, setShowCameraModal] = useState(false);
    const [activeCameraItemId, setActiveCameraItemId] = useState<string | null>(null);
    const [showVideoModal, setShowVideoModal] = useState(false);
    const [activeVideoItemId, setActiveVideoItemId] = useState<string | null>(null);
    const [uploadLoading, setUploadLoading] = useState<string | null>(null);
    const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
    const [showCADOverlay, setShowCADOverlay] = useState(false);
    const [aiScoring, setAiScoring] = useState<Record<string, boolean>>({});
    const [stepNotes, setStepNotes] = useState<Record<string, string>>({});
    const [approvingItemId, setApprovingItemId] = useState<string | null>(null);
    const [isAIEnabled, setIsAIEnabled] = useState<boolean>(false);
    const [isAutoEvaluating, setIsAutoEvaluating] = useState<boolean>(false);
    // Assigned checker or property/org admin: may sign off steps and correct the AI
    const [canReview, setCanReview] = useState<boolean>(false);
    const [selectedAnglePhoto, setSelectedAnglePhoto] = useState<Record<string, string>>({});
    const autoEvaluatedRef = React.useRef<Set<string>>(new Set());
    const supabase = React.useMemo(() => createClient(), []);

    // AI cleanliness & parameter scoring after a photo is uploaded or on auto-evaluation
    const triggerAIScoring = useCallback(async (completionItemId: string) => {
        setAiScoring(prev => ({ ...prev, [completionItemId]: true }));
        try {
            const propId = completion?.property_id || propertyId;
            const res = await fetch(`/api/properties/${propId}/sop/completions/${completionId}/score-photo`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ completionItemId }),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && !data.skipped) {
                setCompletion((prev: any) => prev ? ({
                    ...prev,
                    items: prev.items.map((it: any) =>
                        it.id === completionItemId
                            ? { 
                                ...it, 
                                ai_cleanliness_score: data.score, 
                                ai_cleanliness_reason: data.reason, 
                                ai_parameter_scores: data.parameters || data.parameterScores || it.ai_parameter_scores, 
                                ai_reference_used: data.referenceUsed, 
                                ai_photo_matches: data.matches || it.ai_photo_matches,
                                ai_needs_review: typeof data.needs_review === 'boolean' ? data.needs_review : it.ai_needs_review,
                                ai_pass: typeof data.pass === 'boolean' ? data.pass : it.ai_pass,
                                ai_analyzed_at: new Date().toISOString() 
                            }
                            : it
                    ),
                }) : prev);
            } else {
                console.warn('[AI Score] Scoring skipped:', data.error || data.reason);
            }
        } catch (err) {
            console.warn('[AI Score] Request failed:', err);
        } finally {
            setAiScoring(prev => ({ ...prev, [completionItemId]: false }));
        }
    }, [completionId, propertyId, completion?.property_id]);

    const handleStepApproval = useCallback(async (itemId: string, status: 'approved' | 'rejected') => {
        setApprovingItemId(itemId);
        try {
            const notes = stepNotes[itemId] || '';
            const res = await fetch(`/api/properties/${propertyId}/sop/completions/${completionId}/approve-step`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ completionItemId: itemId, status, notes }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Failed to update step approval');

            setCompletion((prev: any) => prev ? ({
                ...prev,
                approval_status: data.completion_approval_status || prev.approval_status,
                items: prev.items.map((it: any) => it.id === itemId ? {
                    ...it,
                    step_approval_status: data.step_approval_status,
                    step_approval_notes: data.step_approval_notes,
                    step_approved_at: data.step_approved_at,
                    step_approved_by: data.step_approved_by,
                    ai_needs_review: typeof data.ai_needs_review === 'boolean' ? data.ai_needs_review : it.ai_needs_review,
                } : it),
            }) : prev);
            setToast({ message: `Step ${status === 'approved' ? 'Approved' : 'Rejected'} successfully`, type: 'success' });
        } catch (err: any) {
            setToast({ message: err.message || 'Error updating approval', type: 'error' });
        } finally {
            setApprovingItemId(null);
        }
    }, [completionId, propertyId, stepNotes]);


    useEffect(() => {
        supabase.auth.getUser().then(({ data }) => {
            setCurrentUserId(data.user?.id ?? null);
        });
    }, [supabase]);

    // Can this user review steps and correct the AI? (admins or the assigned checker)
    useEffect(() => {
        fetch(`/api/properties/${propertyId}/sop/completions/${completionId}/ai-feedback`)
            .then(res => res.ok ? res.json() : null)
            .then(data => setCanReview(Boolean(data?.can_review)))
            .catch(() => setCanReview(false));
    }, [propertyId, completionId]);

    const handleParameterReviewUpdated = useCallback((itemId: string, parameters: any[], needsReview: boolean) => {
        setCompletion((prev: any) => prev ? ({
            ...prev,
            items: prev.items.map((it: any) => it.id === itemId
                ? { ...it, ai_parameter_scores: parameters, ai_needs_review: needsReview }
                : it),
        }) : prev);
    }, []);

    useEffect(() => {
        const fetchDetail = async () => {
            try {
                const res = await fetch(`/api/properties/${propertyId}/sop/completions/${completionId}`);
                const json = await res.json();
                if (!res.ok) throw new Error(json.error || 'Failed to load completion');

                const data = json.completion;

                if (typeof json.is_ai_enabled === 'boolean') {
                    setIsAIEnabled(json.is_ai_enabled);
                }

                // Sort items by order_index
                if (data.items) {
                    data.items.sort((a: any, b: any) =>
                        (a.checklist_item?.order_index || 0) - (b.checklist_item?.order_index || 0)
                    );
                }

                setCompletion(data);
            } catch (err: any) {
                console.error('Error loading completion detail:', err?.message || err);
            } finally {
                setIsLoading(false);
            }
        };

        fetchDetail();
    }, [completionId, propertyId]);

    // Ensure AI setting is synced with property settings
    useEffect(() => {
        const propId = completion?.property_id || propertyId;
        if (!propId || propId === 'all' || propId === 'undefined') return;

        fetch(`/api/properties/${propId}/checklist-settings`)
            .then(res => res.json())
            .then(data => {
                if (data?.settings) {
                    const mode = data.settings.checklist_mode || 'basic';
                    const enabled = mode === 'advanced' || !!data.settings.ai_scoring_enabled;
                    setIsAIEnabled(enabled);
                }
            })
            .catch(err => console.warn('[AI Check] Property settings fetch error:', err));
    }, [propertyId, completion?.property_id]);

    // When AI enabled is ON, directly evaluate any item with photo that hasn't been scored yet (one-time only)
    useEffect(() => {
        if (!isAIEnabled || !completion?.items) return;

        // One-time evaluation guard: only evaluate if photo exists and it has NOT been evaluated before
        const unscoredItems = completion.items.filter(
            (it: any) =>
                (it.photo_url || (Array.isArray(it.photos) && it.photos.length > 0)) &&
                (it.ai_cleanliness_score === null || it.ai_cleanliness_score === undefined) &&
                !it.ai_analyzed_at &&
                !autoEvaluatedRef.current.has(it.id)
        );

        if (unscoredItems.length === 0) return;

        let isCancelled = false;

        const runAutoEvaluationQueue = async () => {
            setIsAutoEvaluating(true);
            try {
                await Promise.all(
                    unscoredItems.map(async (it: any) => {
                        if (isCancelled) return;
                        autoEvaluatedRef.current.add(it.id);
                        await triggerAIScoring(it.id);
                    })
                );
            } finally {
                if (!isCancelled) {
                    setIsAutoEvaluating(false);
                }
            }
        };

        runAutoEvaluationQueue();

        return () => {
            isCancelled = true;
        };
    }, [isAIEnabled, completion?.status, completion?.items, triggerAIScoring]);

    const handleRate = useCallback(async (itemId: string, rating: number) => {
        if (!currentUserId) return;
        setRatingLoading(itemId);
        try {
            const res = await fetch(
                `/api/properties/${propertyId}/sop/completions/${completionId}/rate`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ completionItemId: itemId, rating }),
                }
            );
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.error || 'Failed to save rating');
            }

            // Optimistic update in local state
            setCompletion((prev: any) => ({
                ...prev,
                items: prev.items.map((it: any) =>
                    it.id === itemId
                        ? { ...it, satisfaction_rating: rating, satisfaction_by: currentUserId, satisfaction_at: new Date().toISOString() }
                        : it
                ),
            }));
        } catch (err: any) {
            console.error('Error saving satisfaction rating:', err?.message || err);
        } finally {
            setRatingLoading(null);
        }
    }, [currentUserId, completionId, propertyId]);

    // Bakes file's original capture timestamp as a watermark onto the bottom-right of the image
    const stampTimestamp = (file: File): Promise<File> => new Promise((resolve) => {
        const originalLastModified = file.lastModified; // Capture before any async work
        const img = new Image();
        img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d')!;
            ctx.drawImage(img, 0, 0);
            // Use the file's own lastModified time (= actual capture time)
            const capturedAt = new Date(originalLastModified);
            const ts = capturedAt.toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(',', '');
            const fontSize = Math.max(14, Math.round(canvas.width * 0.028));
            ctx.font = `bold ${fontSize}px monospace`;
            const pad = Math.round(fontSize * 0.5);
            const tw = ctx.measureText(ts).width;
            const x = canvas.width - tw - pad * 2;
            const y = canvas.height - fontSize - pad * 2;
            ctx.fillStyle = 'rgba(0,0,0,0.55)';
            ctx.beginPath();
            ctx.roundRect(x, y, tw + pad * 2, fontSize + pad * 2, 4);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.fillText(ts, x + pad, y + fontSize + pad * 0.6);
            canvas.toBlob(blob => {
                // Preserve original lastModified so the capture time is not lost
                resolve(blob ? new File([blob], file.name.replace(/\.\w+$/, '.webp'), { type: 'image/webp', lastModified: originalLastModified }) : file);
            }, 'image/webp', 0.88);
        };
        img.src = URL.createObjectURL(file);
    });

    const handlePhotoCapture = useCallback(async (file: File, itemId?: string) => {
        const targetItemId = itemId || activeCameraItemId;
        if (!targetItemId) return;
        setUploadLoading(targetItemId);
        try {
            // Capture actual photo time BEFORE any async processing
            const photoTakenAt = new Date(file.lastModified).toISOString();
            const stamped = await stampTimestamp(file);
            const compressed = await compressImage(stamped);
            const formData = new FormData();
            formData.append('file', compressed);
            formData.append('completionId', completionId);
            formData.append('completionItemId', targetItemId);
            const res = await fetch(`/api/properties/${propertyId}/sop/photos`, { method: 'POST', body: formData });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Upload failed');
            // Store photo_url + actual capture time in checked_at
            await supabase.from('sop_completion_items').update({ photo_url: data.url, checked_at: photoTakenAt }).eq('id', targetItemId);
            setCompletion((prev: any) => ({
                ...prev,
                items: prev.items.map((it: any) => it.id === targetItemId ? { ...it, photo_url: data.url, checked_at: photoTakenAt } : it),
            }));
            setShowCameraModal(false);
            setActiveCameraItemId(null);
            setToast({ message: 'Photo updated successfully', type: 'success' });
        } catch (err: any) {
            setToast({ message: err.message || 'Failed to upload photo', type: 'error' });
        } finally {
            setUploadLoading(null);
        }
    }, [activeCameraItemId, completionId, propertyId, supabase, triggerAIScoring]);

    const handleVideoCapture = useCallback(async (file: File) => {
        if (!activeVideoItemId) return;
        setUploadLoading(activeVideoItemId);
        try {
            const compressed = await compressVideo(file);
            const formData = new FormData();
            formData.append('file', compressed);
            formData.append('completionId', completionId);
            formData.append('completionItemId', activeVideoItemId);
            const res = await fetch(`/api/properties/${propertyId}/sop/videos`, { method: 'POST', body: formData });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Upload failed');
            // Use the file's own lastModified time (= actual capture time)
            const videoAt = new Date(file.lastModified).toISOString();
            await supabase.from('sop_completion_items').update({ video_url: data.url, checked_at: videoAt }).eq('id', activeVideoItemId);
            setCompletion((prev: any) => ({
                ...prev,
                items: prev.items.map((it: any) => it.id === activeVideoItemId ? { ...it, video_url: data.url, checked_at: videoAt } : it),
            }));
            setShowVideoModal(false);
            setActiveVideoItemId(null);
            setToast({ message: 'Video updated successfully', type: 'success' });
        } catch (err: any) {
            setToast({ message: err.message || 'Failed to upload video', type: 'error' });
        } finally {
            setUploadLoading(null);
        }
    }, [activeVideoItemId, completionId, propertyId, supabase]);

    const handleRemoveMedia = useCallback(async (itemId: string, type: 'photo' | 'video') => {
        if (!completionId || !itemId) return;
        setUploadLoading(itemId);
        try {
            const updatePayload = type === 'photo' ? { photo_url: null } : { video_url: null };

            const { error } = await supabase
                .from('sop_completion_items')
                .update(updatePayload)
                .eq('id', itemId);

            if (error) throw error;

            setCompletion((prev: any) => ({
                ...prev,
                items: prev.items.map((it: any) =>
                    it.id === itemId ? { ...it, ...updatePayload } : it
                ),
            }));
            setToast({ message: `${type === 'photo' ? 'Photo' : 'Video'} removed successfully`, type: 'success' });
        } catch (err: any) {
            setToast({ message: err.message || 'Failed to remove media', type: 'error' });
        } finally {
            setUploadLoading(null);
        }
    }, [completionId, supabase]);

    const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>, itemId: string) => {
        const file = e.target.files?.[0];
        if (!file) return;

        if (file.type.startsWith('video/')) {
            // Handle video upload directly
            setActiveVideoItemId(itemId);
            setUploadLoading(itemId);
            const videoAt = new Date(file.lastModified).toISOString();
            compressVideo(file).then(compressed => {
                const formData = new FormData();
                formData.append('file', compressed);
                formData.append('completionId', completionId);
                formData.append('completionItemId', itemId);
                return fetch(`/api/properties/${propertyId}/sop/videos`, { method: 'POST', body: formData });
            }).then(res => res.json()).then(async data => {
                await supabase.from('sop_completion_items').update({ video_url: data.url, checked_at: videoAt }).eq('id', itemId);
                setCompletion((prev: any) => ({
                    ...prev,
                    items: prev.items.map((it: any) => it.id === itemId ? { ...it, video_url: data.url, checked_at: videoAt } : it),
                }));
                setToast({ message: 'Video updated successfully', type: 'success' });
            }).catch(err => {
                setToast({ message: err.message || 'Failed to upload video', type: 'error' });
            }).finally(() => {
                setUploadLoading(null);
                setActiveVideoItemId(null);
            });
        } else {
            // Handle image — pass original file to handlePhotoCapture (it stamps + compresses + uploads)
            handlePhotoCapture(file, itemId);
        }
    }, [handlePhotoCapture, completionId, propertyId, supabase]);

    if (isLoading) {
        return (
            <div className="space-y-6">
                <Skeleton className="h-10 w-48" />
                <Skeleton className="h-32 rounded-[2rem]" />
                <div className="space-y-4">
                    {[1, 2, 3].map(i => <Skeleton key={i} className="h-40 rounded-[2rem]" />)}
                </div>
            </div>
        );
    }

    if (!completion) return null;

    // If completion_items are missing (e.g. initialized before template had steps),
    // fall back to template items shown as uncompleted so the audit breakdown isn't blank.
    const effectiveItems: any[] = completion.items?.length > 0
        ? completion.items
        : (completion.template?.items || []).map((ti: any) => ({
            id: ti.id,
            checklist_item_id: ti.id,
            checklist_item: ti,
            is_checked: false,
            value: null,
            photo_url: null,
            video_url: null,
            checked_at: null,
            checked_by_user: null,
            satisfaction_rating: null,
        }));

    const checkedCount = effectiveItems.filter((i: any) => i.is_checked || i.value).length;
    const totalCount = effectiveItems.length;
    const progress = totalCount > 0 ? (checkedCount / totalCount) * 100 : 0;

    return (
        <div className="space-y-3 md:space-y-4 pb-4 md:pb-6">
            {/* Header / Back */}
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                    <button
                        onClick={onBack}
                        className="flex items-center gap-1.5 text-primary font-black text-[8px] md:text-[9px] uppercase tracking-widest mb-1.5 hover:gap-2.5 transition-all"
                    >
                        <ChevronLeft size={11} />
                        Back
                    </button>
                    <h2 className="text-base md:text-xl font-black text-slate-900 tracking-tight leading-tight truncate">
                        {completion.template?.title}
                    </h2>
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                        <div className="flex items-center gap-1 text-slate-400">
                            <Calendar size={10} />
                            <span className="text-[8px] md:text-[9px] font-black uppercase tracking-widest">
                                {new Date(completion.completion_date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                            </span>
                        </div>
                        <div className="flex items-center gap-1 text-slate-400">
                            <User size={10} />
                            <span className="text-[8px] md:text-[9px] font-black uppercase tracking-widest truncate max-w-[100px] md:max-w-[150px]">
                                <PersonIdentity userId={completion.completed_by} name={completion.user?.full_name || 'System User'} />
                            </span>
                        </div>
                    </div>
                </div>

                <div className="flex items-center gap-2 flex-shrink-0">
                    {completion.template?.cad_converted_image_url && Array.isArray(completion.template?.cad_areas) && completion.template.cad_areas.length > 0 && (
                        <button
                            onClick={() => setShowCADOverlay(true)}
                            className="flex items-center gap-1.5 px-2.5 md:px-3 py-1 md:py-1.5 bg-primary/10 text-primary rounded-full text-[8px] md:text-[9px] font-black uppercase tracking-widest hover:bg-primary/20 transition-all"
                        >
                            <MapPin size={10} />
                            CAD Overlay
                        </button>
                    )}
                    <div className={`px-2.5 md:px-4 py-1 md:py-1.5 rounded-full text-[8px] md:text-[9px] font-black uppercase tracking-widest flex-shrink-0 ${completion.status === 'completed'
                        ? 'bg-emerald-50 text-emerald-600 border border-emerald-100'
                        : 'bg-amber-50 text-amber-600 border border-amber-100'
                        }`}>
                        {completion.status === 'pending' || completion.status === 'missed' 
                            ? 'Pending' 
                            : completion.status.replace('_', ' ')}
                    </div>
                </div>
            </div>

            {/* Progress Visualization */}
            <div className="bg-slate-50 p-2.5 md:p-3 rounded-lg md:rounded-xl border border-slate-100">
                <div className="flex justify-between items-end mb-1.5 md:mb-2">
                    <div>
                        <p className="text-[7px] md:text-[8px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Audit Score</p>
                        <p className="text-base md:text-lg font-black text-slate-900 leading-none">{Math.round(progress)}%</p>
                    </div>
                    <span className="text-[8px] md:text-[9px] font-black text-primary bg-primary/10 px-2 md:px-3 py-0.5 md:py-1 rounded-full uppercase tracking-widest">
                        {checkedCount}/{totalCount} pts
                    </span>
                </div>
                <div className="w-full bg-slate-200/50 rounded-full h-1.5 md:h-2 overflow-hidden">
                    <motion.div
                        className={`h-full shadow-[0_0_12px_rgba(var(--primary-rgb),0.3)] ${progress === 100 ? 'bg-emerald-500' : 'bg-primary'}`}
                        initial={{ width: 0 }}
                        animate={{ width: `${progress}%` }}
                        transition={{ duration: 1, ease: "easeOut" }}
                    />
                </div>
            </div>

            {/* AI Vision Cleanliness Summary Card (Only shown if AI is enabled for this property and there are photos) */}
            {isAIEnabled && (() => {
                const photoItems = effectiveItems.filter((it: any) => Boolean(it.photo_url));
                if (photoItems.length === 0) return null;

                const evaluatedItems = photoItems.filter((it: any) => it.ai_cleanliness_score !== null && it.ai_cleanliness_score !== undefined);
                const avgScore = evaluatedItems.length > 0
                    ? Math.round(evaluatedItems.reduce((acc: number, it: any) => acc + Number(it.ai_cleanliness_score || 0), 0) / evaluatedItems.length)
                    : null;
                const isStillEvaluating = isAutoEvaluating || photoItems.some((it: any) => aiScoring[it.id]);

                return (
                    <div className="bg-gradient-to-r from-violet-50/80 via-indigo-50/40 to-slate-50 border border-violet-200/70 rounded-xl p-3 md:p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-2xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-9 h-9 rounded-xl bg-violet-600 text-white flex items-center justify-center flex-shrink-0 shadow-sm">
                                {isStillEvaluating ? (
                                    <Loader2 size={18} className="animate-spin text-white" />
                                ) : (
                                    <Eye size={18} />
                                )}
                            </div>
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <h4 className="text-[11px] md:text-xs font-black uppercase tracking-wider text-violet-950">
                                        AI Vision Inspection
                                    </h4>
                                    <span className="px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 text-[8px] font-black uppercase tracking-wider border border-violet-200">
                                        AI Enabled
                                    </span>
                                </div>
                                <p className="text-[10px] md:text-[11px] text-violet-700 font-medium truncate mt-0.5">
                                    {isStillEvaluating
                                        ? `Evaluating ${photoItems.length - evaluatedItems.length} photo${photoItems.length - evaluatedItems.length > 1 ? 's' : ''} in real-time with AI Vision...`
                                        : avgScore !== null
                                        ? `${evaluatedItems.length}/${photoItems.length} photo${photoItems.length > 1 ? 's' : ''} inspected · Average Cleanliness: ${avgScore}/100`
                                        : `${photoItems.length} photo${photoItems.length > 1 ? 's' : ''} submitted`}
                                </p>
                            </div>
                        </div>

                        {avgScore !== null && (
                            <div className="flex items-center gap-2 self-end sm:self-auto flex-shrink-0">
                                <div className={`px-3 py-1.5 rounded-xl font-black text-xs flex items-center gap-1.5 shadow-2xs ${
                                    avgScore >= 80 
                                        ? 'bg-emerald-500 text-white' 
                                        : avgScore >= 50 
                                        ? 'bg-amber-500 text-white' 
                                        : 'bg-rose-500 text-white'
                                }`}>
                                    <span className="text-[10px] uppercase tracking-wider opacity-90">AI Score:</span>
                                    <span className="text-sm">{avgScore}/100</span>
                                </div>
                            </div>
                        )}
                    </div>
                );
            })()}

            {/* Overall Approver / Checker Review Banner */}
            {completion && (
                <div className={`p-3 md:p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    completion.approval_status === 'approved'
                        ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                        : completion.approval_status === 'rejected'
                        ? 'bg-rose-50/70 border-rose-200 text-rose-900'
                        : 'bg-amber-50/60 border-amber-200 text-amber-900'
                }`}>
                    <div className="flex items-center gap-3">
                        <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
                            completion.approval_status === 'approved'
                                ? 'bg-emerald-600 text-white'
                                : completion.approval_status === 'rejected'
                                ? 'bg-rose-600 text-white'
                                : 'bg-amber-500 text-white'
                        }`}>
                            {completion.approval_status === 'approved' ? (
                                <ShieldCheck size={20} />
                            ) : completion.approval_status === 'rejected' ? (
                                <XCircle size={20} />
                            ) : (
                                <Clock size={20} />
                            )}
                        </div>
                        <div>
                            <div className="flex items-center gap-2">
                                <span className="text-[10px] md:text-[11px] font-black uppercase tracking-widest">
                                    {completion.approval_status === 'approved'
                                        ? 'Checklist Approved'
                                        : completion.approval_status === 'rejected'
                                        ? 'Checklist Needs Rework'
                                        : 'Checker Review Pending'}
                                </span>
                                <span className={`text-[9px] font-black uppercase px-2 py-0.5 rounded-full ${
                                    completion.approval_status === 'approved'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : completion.approval_status === 'rejected'
                                        ? 'bg-rose-100 text-rose-800'
                                        : 'bg-amber-100 text-amber-800'
                                }`}>
                                    {effectiveItems.filter((i: any) => i.step_approval_status === 'approved').length} of {effectiveItems.length} Steps Approved
                                </span>
                            </div>
                            <p className="text-[11px] opacity-80 mt-0.5 font-medium">
                                {completion.approval_status === 'approved'
                                    ? `Signed off on ${completion.approved_at ? new Date(completion.approved_at).toLocaleDateString() : 'all standards met'}.`
                                    : completion.approval_status === 'rejected'
                                    ? 'One or more checklist steps were rejected by the checker. Please review notes below.'
                                    : 'Awaiting checker sign-off. Approvers can review each step individually below.'}
                            </p>
                        </div>
                    </div>
                </div>
            )}

            {/* Detailed Points List */}
            <div className="space-y-2 md:space-y-3">
                <h3 className="text-[8px] md:text-[9px] font-black text-slate-400 uppercase tracking-[0.2em] px-1">Audit Breakdown</h3>
                {effectiveItems.map((item: any, index: number) => {
                    const isCompleted = item.is_checked || item.value;
                    const templateItem = item.checklist_item;
                    const currentRating = item.satisfaction_rating as 1 | 2 | 3 | null;

                    return (
                        <motion.div
                            key={item.id}
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: index * 0.05 }}
                            className={`bg-white border rounded-lg md:rounded-xl p-2.5 md:p-4 transition-all ${isCompleted ? 'border-emerald-100 bg-emerald-50/5' : 'border-slate-100 opacity-60'
                                }`}
                        >
                            <div className="flex items-start gap-2.5 md:gap-4">
                                <div className="mt-0.5 flex-shrink-0">
                                    {isCompleted ? (
                                        <CheckCircle2 size={18} className="text-emerald-500 fill-emerald-50" />
                                    ) : (
                                        <Circle size={18} className="text-slate-200" />
                                    )}
                                </div>

                                <div className="flex-1 min-w-0">
                                    <div className="flex justify-between items-start mb-1 gap-2">
                                        <h4 className={`font-black text-sm md:text-base tracking-tight leading-tight ${isCompleted ? 'text-emerald-900' : 'text-slate-900'}`}>
                                            {templateItem?.title}
                                        </h4>
                                        <div className="flex-shrink-0">
                                            {templateItem?.is_optional ? (
                                                <span className="text-[7px] md:text-[8px] font-black text-slate-400 uppercase tracking-widest bg-slate-50 px-1.5 md:px-2 py-0.5 rounded-full border border-slate-100">Optional</span>
                                            ) : (
                                                <span className="text-[7px] md:text-[8px] font-black text-rose-400 uppercase tracking-widest bg-rose-50 px-1.5 md:px-2 py-0.5 rounded-full border border-rose-100">Required</span>
                                            )}
                                        </div>
                                    </div>

                                    {templateItem?.description && (
                                        <p className="text-slate-500 font-medium text-[11px] md:text-xs mb-2 md:mb-3 line-clamp-2 md:line-clamp-none">{templateItem.description}</p>
                                    )}

                                    {/* Completed By & Timestamp */}
                                    {isCompleted && (
                                        <div className="flex flex-wrap items-center gap-2 md:gap-3 mb-2 md:mb-3">
                                            <div className="flex items-center gap-1 text-slate-400">
                                                <User size={9} />
                                                <span className="text-[8px] md:text-[9px] font-black uppercase tracking-widest">
                                                    <PersonIdentity userId={item.checked_by_user ? item.checked_by : completion.completed_by} name={item.checked_by_user?.full_name || completion.user?.full_name || 'System User'} />
                                                </span>
                                            </div>
                                            {item.checked_at && (
                                                <div className="flex items-center gap-1 text-slate-400">
                                                    <Clock size={9} />
                                                    <span className="text-[8px] md:text-[9px] font-black uppercase tracking-widest">
                                                        {new Date(item.checked_at).toLocaleString(undefined, {
                                                            month: 'short',
                                                            day: 'numeric',
                                                            hour: '2-digit',
                                                            minute: '2-digit'
                                                        })}
                                                    </span>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* Parameter Checkpoints Breakdown */}
                                    {Array.isArray(templateItem?.parameters) && templateItem.parameters.length > 0 && (
                                        <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 mb-3">
                                            <p className="text-[8px] font-black text-slate-500 uppercase tracking-widest mb-2 flex items-center justify-between">
                                                <span>Checkpoints ({templateItem.parameters.length})</span>
                                                <span className="text-slate-400 lowercase font-medium">no photo needed</span>
                                            </p>
                                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                                {templateItem.parameters.map((param: any, pIdx: number) => {
                                                    const paramEntry = item.parameter_values?.[param.id];
                                                    const pVal = paramEntry?.value !== undefined ? paramEntry.value : paramEntry;
                                                    const pType = param.type || 'yes_no';

                                                    return (
                                                        <div key={param.id || pIdx} className="bg-white px-3 py-2 rounded-xl border border-slate-200/70 flex items-center justify-between text-xs gap-2 shadow-2xs">
                                                            <div className="flex items-center gap-1.5 min-w-0">
                                                                <span className="font-bold text-slate-800 text-[11px] truncate">{param.name}</span>
                                                                <span className="text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 border border-slate-200/60 flex-shrink-0">
                                                                    {pType === 'yes_no' ? 'Yes/No' : pType === 'checkbox' ? 'Checkbox' : pType}
                                                                </span>
                                                            </div>

                                                            <div className="flex-shrink-0">
                                                                {pType === 'checkbox' ? (
                                                                    pVal === true || pVal === 'true' || paramEntry?.checked ? (
                                                                        <span className="px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 text-[9px] font-black uppercase tracking-wider border border-emerald-200 flex items-center gap-1">
                                                                            <CheckCircle2 size={12} className="text-emerald-600" />
                                                                            Checked
                                                                        </span>
                                                                    ) : (
                                                                        <span className="px-2 py-0.5 rounded-lg bg-slate-50 text-slate-400 text-[9px] font-bold uppercase tracking-wider border border-slate-200 flex items-center gap-1">
                                                                            <Circle size={12} className="text-slate-300" />
                                                                            Unchecked
                                                                        </span>
                                                                    )
                                                                ) : pType === 'yes_no' ? (
                                                                    pVal === 'yes' ? (
                                                                        <span className="px-2.5 py-0.5 rounded-lg bg-emerald-50 text-emerald-700 text-[9px] font-black uppercase tracking-wider border border-emerald-200">
                                                                            Yes
                                                                        </span>
                                                                    ) : pVal === 'no' ? (
                                                                        <span className="px-2.5 py-0.5 rounded-lg bg-rose-50 text-rose-700 text-[9px] font-black uppercase tracking-wider border border-rose-200">
                                                                            No
                                                                        </span>
                                                                    ) : (
                                                                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-400 text-[9px] font-medium">—</span>
                                                                    )
                                                                ) : pType === 'number' ? (
                                                                    <span className="px-2 py-0.5 rounded-lg bg-blue-50 text-blue-800 font-mono text-[10px] font-black border border-blue-200">
                                                                        {pVal !== undefined && pVal !== null && pVal !== '' ? String(pVal) : '—'}
                                                                    </span>
                                                                ) : (
                                                                    <span className="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-800 text-[10px] font-bold border border-slate-200 max-w-[120px] truncate block" title={String(pVal || '')}>
                                                                        {pVal !== undefined && pVal !== null && pVal !== '' ? String(pVal) : '—'}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}

                                    {/* Observation Value (for items without sub-parameters) */}
                                    {isCompleted && (!templateItem?.parameters || templateItem.parameters.length === 0) && templateItem?.type !== 'checkbox' && (
                                        <div className="bg-slate-50/50 p-2 md:p-3 rounded-lg border border-slate-100 mb-2 md:mb-3 inline-block min-w-[120px]">
                                            <p className="text-[7px] md:text-[8px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Observation</p>
                                            <p className="text-[11px] md:text-xs font-black text-slate-900">{item.value}</p>
                                        </div>
                                    )}

                                    {/* Proof Media */}
                                    <div className="mt-2 md:mt-4 pt-2 md:pt-4 border-t border-slate-50">
                                        <p className="text-[7px] md:text-[8px] font-black text-slate-400 uppercase tracking-widest mb-2 flex items-center gap-1">
                                            <Camera size={9} />
                                            Visual Proof
                                        </p>
                                        {/* Side-by-Side Comparison — Clean Benchmark Standard vs Uploaded Execution */}
                                        {(() => {
                                            const benchmarkList: Array<{ id: string; label: string; url: string }> =
                                                Array.isArray(templateItem?.reference_photos) && templateItem.reference_photos.length > 0
                                                    ? templateItem.reference_photos
                                                    : (templateItem?.reference_photo_url ? [{ id: 'ref_1', label: 'Clean Standard Photo', url: templateItem.reference_photo_url }] : []);

                                            const uploadedPhotos: Array<{ id?: string; url: string; captured_at?: string }> =
                                                Array.isArray(item.photos) && item.photos.length > 0
                                                    ? item.photos
                                                    : (item.photo_url ? [{ id: 'p1', url: item.photo_url, captured_at: item.checked_at }] : []);

                                            const aiMatches: any[] = Array.isArray(item.ai_photo_matches)
                                                ? item.ai_photo_matches
                                                : typeof item.ai_photo_matches === 'string'
                                                    ? (() => { try { return JSON.parse(item.ai_photo_matches); } catch { return []; } })()
                                                    : [];

                                            // If neither clean benchmarks nor uploaded photos exist, show empty state
                                            if (benchmarkList.length === 0 && uploadedPhotos.length === 0) {
                                                return null;
                                            }

                                            // Case A: Benchmarks are configured (Single or Multi-Clean Standards)
                                            if (benchmarkList.length > 0) {
                                                const pairedBenchmarks = benchmarkList.map((bm: any, bIdx: number) => {
                                                    // Find match by ID or by label
                                                    const match = aiMatches.find(
                                                        (m: any) => m.benchmark_id === bm.id || 
                                                                    (m.benchmark_label && bm.label && m.benchmark_label.toLowerCase() === bm.label.toLowerCase())
                                                    );

                                                    const isManuallySelected = Boolean(selectedAnglePhoto[bm.id]);
                                                    let execPhotoUrl = selectedAnglePhoto[bm.id] || match?.matched_photo_url || null;
                                                    let status = match?.status || (uploadedPhotos[bIdx]?.url ? 'matched' : 'missing');
                                                    let cleanlinessScore = typeof match?.cleanliness_score === 'number'
                                                        ? match.cleanliness_score
                                                        : (status === 'matched' ? (item.ai_cleanliness_score ?? null) : 0);
                                                    let reason = match?.reason || (status === 'missing' ? `No photo captured for ${bm.label || 'standard'}` : 'Cleanliness verified');

                                                    if (!execPhotoUrl) {
                                                        if (benchmarkList.length === 1 && uploadedPhotos[0]?.url) {
                                                            execPhotoUrl = uploadedPhotos[0].url;
                                                            status = 'matched';
                                                        } else if (status !== 'missing' && uploadedPhotos[bIdx]?.url) {
                                                            execPhotoUrl = uploadedPhotos[bIdx].url;
                                                        }
                                                    }

                                                    // If checker manually picked a photo for this angle, treat as matched
                                                    if (isManuallySelected && execPhotoUrl) {
                                                        status = 'matched';
                                                        if (reason.toLowerCase().includes('missing photo') || reason.toLowerCase().includes('missing required photo')) {
                                                            const pIdx = uploadedPhotos.findIndex((p: any) => p.url === execPhotoUrl);
                                                            reason = `Checker selected Photo #${pIdx >= 0 ? pIdx + 1 : 1} for this area`;
                                                        }
                                                    }

                                                    const matchedPhotoObj = uploadedPhotos.find((p: any) => p.url === execPhotoUrl);
                                                    const capturedAt = matchedPhotoObj?.captured_at || item.checked_at;

                                                    return {
                                                        id: bm.id || `bm_${bIdx + 1}`,
                                                        label: bm.label || `Clean Standard #${bIdx + 1}`,
                                                        cleanUrl: bm.url,
                                                        execUrl: execPhotoUrl,
                                                        status,
                                                        score: cleanlinessScore,
                                                        reason,
                                                        capturedAt,
                                                    };
                                                });

                                                const matchedUrls = new Set(pairedBenchmarks.map(p => p.execUrl).filter(Boolean));
                                                const unmatchedPhotos = uploadedPhotos.filter(p => !matchedUrls.has(p.url));

                                                return (
                                                    <div className="mb-3 space-y-3">
                                                        <div className="flex items-center justify-between">
                                                            <p className="text-[8px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
                                                                <Camera size={10} className="text-primary" />
                                                                Photo Comparison (Clean Standard vs Uploaded Execution)
                                                            </p>
                                                            <span className="text-[8px] font-black uppercase tracking-wider text-slate-400 bg-slate-50 px-2 py-0.5 rounded-full border border-slate-200">
                                                                {pairedBenchmarks.length} Standard Area{pairedBenchmarks.length > 1 ? 's' : ''}
                                                            </span>
                                                        </div>

                                                        {pairedBenchmarks.map((pair, pIdx) => {
                                                            const isMissing = pair.status === 'missing' || !pair.execUrl;
                                                            const isClean = !isMissing && typeof pair.score === 'number' && pair.score >= 70;
                                                            const isNeedsAttention = !isMissing && typeof pair.score === 'number' && pair.score < 70;

                                                            return (
                                                                <div key={pair.id || pIdx} className="p-3 bg-slate-50/80 border border-slate-200 rounded-2xl space-y-2.5">
                                                                    {/* Header with Benchmark Label & Score Badge */}
                                                                    <div className="flex items-center justify-between gap-2 flex-wrap">
                                                                        <div className="flex items-center gap-1.5 min-w-0">
                                                                            <span className={`w-2 h-2 rounded-full ${isMissing ? 'bg-rose-500' : isClean ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                                                                            <span className="text-xs font-black text-slate-900 tracking-tight truncate">
                                                                                {pair.label}
                                                                            </span>
                                                                            <span className="text-[8px] font-bold text-slate-400 bg-white px-2 py-0.5 rounded-full border border-slate-200">
                                                                                Area #{pIdx + 1}
                                                                            </span>
                                                                        </div>

                                                                        <div className="flex items-center gap-1.5">
                                                                            {isMissing ? (
                                                                                <span className="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider bg-rose-500 text-white flex items-center gap-1 shadow-2xs">
                                                                                    <AlertCircle size={10} /> Missing Photo
                                                                                </span>
                                                                            ) : pair.status === 'angle_mismatch' ? (
                                                                                <span className="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider bg-amber-500 text-white flex items-center gap-1 shadow-2xs">
                                                                                    <AlertCircle size={10} /> Angle Mismatch{typeof pair.score === 'number' ? ` (${pair.score}/100)` : ''}
                                                                                </span>
                                                                            ) : typeof pair.score === 'number' ? (
                                                                                <span className={`px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider text-white flex items-center gap-1 shadow-2xs ${
                                                                                    isClean ? 'bg-emerald-500' : isNeedsAttention ? 'bg-amber-500' : 'bg-rose-500'
                                                                                }`}>
                                                                                    <CheckCircle2 size={10} />
                                                                                    {isClean ? 'Clean' : 'Needs Attention'} ({pair.score}/100)
                                                                                </span>
                                                                            ) : (
                                                                                <span className="px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider bg-blue-500 text-white">
                                                                                    Captured
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                    </div>

                                                                    {/* Side-by-Side: Clean Standard Photo vs Uploaded Execution Photo */}
                                                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                                                        {/* Left: Clean Standard Reference */}
                                                                        <div className="flex flex-col">
                                                                            <span className="text-[9px] font-black text-emerald-700 uppercase tracking-wider mb-1 flex items-center gap-1">
                                                                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                                                                Clean Standard Photo
                                                                            </span>
                                                                            {pair.cleanUrl ? (
                                                                                <div
                                                                                    className="relative aspect-video rounded-xl overflow-hidden shadow-sm border border-emerald-200 cursor-pointer group bg-slate-900"
                                                                                    onClick={() => setPreviewImageUrl(pair.cleanUrl)}
                                                                                >
                                                                                    <img
                                                                                        src={pair.cleanUrl}
                                                                                        alt={`Clean Standard - ${pair.label}`}
                                                                                        className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                                                                                    />
                                                                                    <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                                                                        <Eye size={20} className="text-white" />
                                                                                    </div>
                                                                                    <div className="absolute bottom-1.5 left-1.5 px-2 py-0.5 bg-emerald-950/80 rounded text-[8px] text-emerald-300 font-bold uppercase tracking-wider">
                                                                                        Standard Clean Ref
                                                                                    </div>
                                                                                </div>
                                                                            ) : (
                                                                                <div className="aspect-video rounded-xl border border-dashed border-slate-200 bg-white flex flex-col items-center justify-center text-slate-400 p-2 text-center">
                                                                                    <Camera size={18} className="mb-1 opacity-40" />
                                                                                    <span className="text-[9px] font-bold">No Clean Benchmark</span>
                                                                                </div>
                                                                            )}
                                                                        </div>

                                                                        {/* Right: Uploaded Execution Proof */}
                                                                        <div className="flex flex-col">
                                                                            <span className="text-[9px] font-black text-blue-700 uppercase tracking-wider mb-1 flex items-center gap-1">
                                                                                <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                                                                                Uploaded Execution Proof
                                                                            </span>
                                                                            {pair.execUrl ? (
                                                                                <div className="relative aspect-video rounded-xl overflow-hidden shadow-sm border border-blue-200 group bg-slate-900">
                                                                                    <div
                                                                                        className="w-full h-full cursor-pointer"
                                                                                        onClick={() => setPreviewImageUrl(pair.execUrl)}
                                                                                    >
                                                                                        <img
                                                                                            src={pair.execUrl}
                                                                                            alt={`Executed Work - ${pair.label}`}
                                                                                            className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                                                                                        />
                                                                                        <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                                                                            <Eye size={20} className="text-white" />
                                                                                        </div>
                                                                                    </div>
                                                                                    <div className="absolute bottom-1.5 left-1.5 px-2 py-0.5 bg-blue-950/80 rounded text-[8px] text-blue-300 font-bold uppercase tracking-wider">
                                                                                        Execution Uploaded
                                                                                    </div>
                                                                                    {pair.capturedAt && (
                                                                                        <div className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 bg-black/70 rounded text-[7px] text-white font-mono font-bold">
                                                                                            {new Date(pair.capturedAt).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(',', '')}
                                                                                        </div>
                                                                                    )}
                                                                                </div>
                                                                            ) : (
                                                                                <div className="aspect-video rounded-xl border-2 border-dashed border-rose-200 bg-rose-50/60 flex flex-col items-center justify-center text-rose-600 p-3 text-center">
                                                                                    <AlertCircle size={22} className="mb-1 text-rose-500" />
                                                                                    <span className="text-[10px] font-black uppercase tracking-wider">Missing Execution Photo</span>
                                                                                    <span className="text-[9px] text-rose-500/80 font-medium mt-0.5">No photo uploaded matching this area</span>
                                                                                </div>
                                                                            )}
                                                                            {/* Multi-photo switcher: allow checker to inspect/switch which uploaded photo is paired with this benchmark */}
                                                                            {uploadedPhotos.length > 1 && (
                                                                                <div className="flex items-center gap-1.5 mt-2 overflow-x-auto pb-1 scrollbar-thin">
                                                                                    <span className="text-[8px] font-black uppercase tracking-wider text-slate-400 mr-1 flex-shrink-0">
                                                                                        Photo Angle:
                                                                                    </span>
                                                                                    {uploadedPhotos.map((p: any, pIdx: number) => {
                                                                                        const isSelected = p.url === pair.execUrl;
                                                                                        return (
                                                                                            <button
                                                                                                key={p.id || pIdx}
                                                                                                type="button"
                                                                                                onClick={(e) => {
                                                                                                    e.stopPropagation();
                                                                                                    setSelectedAnglePhoto(prev => ({ ...prev, [pair.id]: p.url }));
                                                                                                }}
                                                                                                className={`relative w-9 h-9 rounded-lg overflow-hidden border-2 flex-shrink-0 transition-all ${
                                                                                                    isSelected 
                                                                                                        ? 'border-blue-500 ring-2 ring-blue-300 scale-105 shadow-xs' 
                                                                                                        : 'border-slate-200 opacity-60 hover:opacity-100 hover:border-slate-400'
                                                                                                }`}
                                                                                                title={`Switch to Upload #${pIdx + 1}`}
                                                                                            >
                                                                                                <img src={p.url} alt={`Upload ${pIdx + 1}`} className="w-full h-full object-cover" />
                                                                                                <span className="absolute bottom-0.5 right-0.5 px-1 bg-black/75 text-[6px] font-black text-white rounded">
                                                                                                    #{pIdx + 1}
                                                                                                </span>
                                                                                            </button>
                                                                                        );
                                                                                    })}
                                                                                </div>
                                                                            )}
                                                                        </div>
                                                                    </div>

                                                                    {/* AI Evaluation Observation for this Area */}
                                                                    {pair.reason && (
                                                                        <div className="bg-white rounded-xl p-2.5 border border-slate-200/70 text-[11px] text-slate-700 font-medium flex items-start gap-2 shadow-2xs">
                                                                            <span className="text-[8px] font-black uppercase tracking-wider px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded flex-shrink-0 mt-0.5">
                                                                                AI Audit
                                                                            </span>
                                                                            <span className="leading-relaxed">{formatDirectCause(pair.reason)}</span>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}

                                                        {/* Any extra uploaded photos not mapped to specific benchmarks */}
                                                        {unmatchedPhotos.length > 0 && (
                                                            <div className="p-3 bg-slate-50 border border-slate-200 rounded-2xl">
                                                                <p className="text-[8px] font-black text-slate-500 uppercase tracking-widest mb-2">
                                                                    Additional Execution Photos ({unmatchedPhotos.length})
                                                                </p>
                                                                <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-thin">
                                                                    {unmatchedPhotos.map((p: any, uIdx: number) => (
                                                                        <div
                                                                            key={p.id || uIdx}
                                                                            className="relative w-16 h-16 rounded-xl overflow-hidden border border-slate-200 flex-shrink-0 cursor-pointer group bg-slate-900"
                                                                            onClick={() => setPreviewImageUrl(p.url)}
                                                                        >
                                                                            <img src={p.url} alt={`Extra upload ${uIdx + 1}`} className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                                                                            <span className="absolute bottom-0.5 left-0.5 px-1 bg-black/70 text-[7px] font-black text-white rounded">
                                                                                +{uIdx + 1}
                                                                            </span>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            </div>
                                                        )}
                                                    </div>
                                                );
                                            }

                                            // Case B: No benchmark reference configured — show uploaded execution photos
                                            return (
                                                <div className="mb-3 p-3 bg-slate-50 border border-slate-200 rounded-2xl space-y-2">
                                                    <span className="text-[9px] font-black text-blue-700 uppercase tracking-wider flex items-center gap-1">
                                                        <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                                                        Uploaded Execution Photo{uploadedPhotos.length > 1 ? `s (${uploadedPhotos.length})` : ''}
                                                    </span>
                                                    <div className="relative aspect-video max-w-sm rounded-xl overflow-hidden shadow-sm border border-blue-200 group bg-slate-900">
                                                        <div className="w-full h-full cursor-pointer" onClick={() => setPreviewImageUrl(uploadedPhotos[0]?.url)}>
                                                            <img src={uploadedPhotos[0]?.url} alt="Uploaded Execution Proof" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                                                            <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                                                                <Eye size={20} className="text-white" />
                                                            </div>
                                                        </div>
                                                        {uploadedPhotos[0]?.captured_at && (
                                                            <div className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 bg-black/70 rounded text-[7px] text-white font-mono font-bold">
                                                                {new Date(uploadedPhotos[0].captured_at).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(',', '')}
                                                            </div>
                                                        )}
                                                    </div>
                                                    {uploadedPhotos.length > 1 && (
                                                        <div className="flex items-center gap-1.5 mt-2 overflow-x-auto pb-1 scrollbar-thin">
                                                            {uploadedPhotos.map((p: any, pIdx: number) => (
                                                                <div key={p.id || pIdx} className="relative w-12 h-12 rounded-lg overflow-hidden border border-slate-200 flex-shrink-0 cursor-pointer group" onClick={() => setPreviewImageUrl(p.url)}>
                                                                    <img src={p.url} alt={`Upload ${pIdx + 1}`} className="w-full h-full object-cover" />
                                                                    <span className="absolute bottom-0.5 left-0.5 px-1 bg-black/60 text-[7px] font-bold text-white rounded">#{pIdx + 1}</span>
                                                                </div>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })()}

                                        {/* Video Proof if present */}
                                        {item.video_url && (
                                            <div className="mb-2">
                                                <div className="relative w-full max-w-[200px] md:max-w-xs aspect-video rounded-lg md:rounded-xl overflow-hidden shadow-md border border-slate-100 group/vid">
                                                    <div
                                                        className="w-full h-full cursor-pointer"
                                                        onClick={() => setPreviewVideoUrl(item.video_url)}
                                                    >
                                                        <video src={item.video_url} className="w-full h-full object-cover" muted playsInline />
                                                        <div className="absolute inset-0 bg-black/40 flex items-center justify-center group-hover/vid:bg-black/50 transition-all">
                                                            <div className="p-2 bg-white/20 rounded-full text-white"><Play size={20} /></div>
                                                        </div>
                                                    </div>
                                                    <button
                                                        onClick={(e) => { e.stopPropagation(); handleRemoveMedia(item.id, 'video'); }}
                                                        className="absolute top-2 right-2 w-7 h-7 bg-black/50 backdrop-blur-md rounded-full flex items-center justify-center text-white hover:bg-rose-500 transition-all z-10"
                                                        title="Delete video"
                                                    >
                                                        <X size={14} />
                                                    </button>
                                                    <div className="absolute bottom-1 left-1 px-1.5 py-0.5 bg-black/60 rounded text-[8px] text-white font-bold flex items-center gap-1">
                                                        <Video size={8} />Video
                                                    </div>
                                                    {item.checked_at && (
                                                        <div className="absolute bottom-1 right-1 px-1.5 py-0.5 bg-black/60 rounded text-[7px] text-white font-bold font-mono">
                                                            {new Date(item.checked_at).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(',', '')}
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                        {/* Change buttons */}
                                        <div className="flex flex-wrap gap-2">
                                            <button
                                                disabled={uploadLoading === item.id}
                                                onClick={() => { setActiveCameraItemId(item.id); setShowCameraModal(true); }}
                                                className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 text-slate-600 rounded-lg border border-slate-200 text-[9px] font-black uppercase tracking-widest hover:bg-slate-200 transition-all disabled:opacity-40"
                                            >
                                                <Camera size={11} />
                                                {item.photo_url ? 'Change Photo' : 'Add Photo'}
                                            </button>
                                            <label className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 text-slate-600 rounded-lg border border-slate-200 text-[9px] font-black uppercase tracking-widest hover:bg-slate-200 transition-all cursor-pointer">
                                                <Paperclip size={11} />
                                                Upload File
                                                <input type="file" accept="image/*,video/*" className="hidden" onChange={(e) => handleFileSelect(e, item.id)} />
                                            </label>
                                            <button
                                                disabled={uploadLoading === item.id}
                                                onClick={() => { setActiveVideoItemId(item.id); setShowVideoModal(true); }}
                                                className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 text-slate-600 rounded-lg border border-slate-200 text-[9px] font-black uppercase tracking-widest hover:bg-slate-200 transition-all disabled:opacity-40"
                                            >
                                                {uploadLoading === item.id ? <Loader2 size={11} className="animate-spin" /> : <Video size={11} />}
                                                {item.video_url ? 'Re-Record' : 'Add Video'}
                                            </button>
                                        </div>
                                    </div>
                                    {/* ── AI Cleanliness Score & Parameter Evaluation ── */}
                                    {(item.photo_url || (Array.isArray(item.photos) && item.photos.length > 0)) && (isAIEnabled || (item.ai_cleanliness_score !== null && item.ai_cleanliness_score !== undefined)) && (
                                        <div className="mt-2 md:mt-3">
                                            {aiScoring[item.id] || (item.ai_cleanliness_score !== null && item.ai_cleanliness_score !== undefined) ? (() => {
                                                const isScoring = aiScoring[item.id];
                                                const score = item.ai_cleanliness_score;
                                                const scoreColor = isScoring
                                                    ? { bg: 'bg-slate-50', border: 'border-slate-200', text: 'text-slate-500', badge: 'bg-slate-400' }
                                                    : score >= 80
                                                        ? { bg: 'bg-emerald-50', border: 'border-emerald-200', text: 'text-emerald-600', badge: 'bg-emerald-500' }
                                                        : score >= 50
                                                            ? { bg: 'bg-amber-50', border: 'border-amber-200', text: 'text-amber-600', badge: 'bg-amber-500' }
                                                            : { bg: 'bg-rose-50', border: 'border-rose-200', text: 'text-rose-600', badge: 'bg-rose-500' };

                                                return (
                                                    <div className={`px-3 py-2.5 rounded-xl border ${scoreColor.bg} ${scoreColor.border} flex items-center justify-between gap-2.5`}>
                                                        {isScoring ? (
                                                            <div className="flex items-center gap-2">
                                                                <Loader2 size={13} className="text-primary animate-spin flex-shrink-0" />
                                                                <span className="text-[9px] font-black text-slate-500 uppercase tracking-widest">AI analyzing cleanliness & parameters...</span>
                                                            </div>
                                                        ) : (
                                                            <>
                                                                <div className="flex items-center gap-2.5 min-w-0">
                                                                    <div className={`w-8 h-8 rounded-lg ${scoreColor.badge} flex items-center justify-center flex-shrink-0`}>
                                                                        <span className="text-xs font-black text-white">{score}</span>
                                                                    </div>
                                                                    <div className="flex-1 min-w-0">
                                                                        <p className={`text-[9px] font-black uppercase tracking-widest ${scoreColor.text}`}>
                                                                            AI Cleanliness Score{item.ai_reference_used === 'cad' ? ' · vs CAD' : item.ai_reference_used === 'uploaded' ? ' · vs Reference' : ''}
                                                                        </p>
                                                                        {item.ai_cleanliness_reason && (
                                                                            <p className="text-[10px] text-slate-500 font-medium leading-snug mt-0.5">{formatDirectCause(item.ai_cleanliness_reason)}</p>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                                <div className="flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-slate-500 text-[8px] font-black uppercase tracking-wider flex-shrink-0 shadow-2xs">
                                                                    <ShieldCheck size={11} className="text-emerald-500" />
                                                                    <span>Saved Audit</span>
                                                                </div>
                                                            </>
                                                        )}
                                                    </div>
                                                );
                                            })() : isAIEnabled ? (
                                                <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                                                    <div className="flex items-center gap-2">
                                                        <Loader2 size={13} className="text-primary animate-spin" />
                                                        <span className="text-[9px] font-black uppercase tracking-widest text-slate-500">
                                                            Evaluating with AI Vision...
                                                        </span>
                                                    </div>
                                                    <button
                                                        onClick={() => triggerAIScoring(item.id)}
                                                        className="px-2 py-1 text-[8px] font-black uppercase tracking-widest bg-white hover:bg-slate-100 border border-slate-200 rounded-lg text-slate-600 transition-all"
                                                    >
                                                        Evaluate Now
                                                    </button>
                                                </div>
                                            ) : null}
                                        </div>
                                    )}



                                    {/* Parameter by Parameter Cleanliness Breakdown + checker corrections */}
                                    <SOPAIParameterReview
                                        item={item}
                                        propertyId={propertyId}
                                        completionId={completionId}
                                        canReview={canReview && isCompleted}
                                        formatReason={formatDirectCause}
                                        onPreviewImage={setPreviewImageUrl}
                                        onUpdated={handleParameterReviewUpdated}
                                        onToast={(message, type) => setToast({ message, type })}
                                    />

                                    {/* ── Satisfaction Rating ── */}
                                    {isCompleted && (
                                        <div className="mt-3 pt-3 border-t border-slate-100">
                                            <p className="text-[7px] md:text-[8px] font-black text-slate-400 uppercase tracking-widest mb-2">
                                                Rating
                                            </p>
                                            <div className="flex flex-wrap items-center gap-2">
                                                {RATINGS.map(({ value, label, color, bg, border, activeBg, icon: Icon }) => {
                                                    const isActive = currentRating === value;
                                                    const isProcessing = ratingLoading === item.id;
                                                    return (
                                                        <button
                                                            key={value}
                                                            disabled={isProcessing}
                                                            onClick={() => handleRate(item.id, value)}
                                                            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[9px] font-black uppercase tracking-widest transition-all ${
                                                                isActive
                                                                    ? `${activeBg} text-white border-transparent shadow-sm`
                                                                    : `${bg} ${color} ${border} hover:opacity-80`
                                                            } ${isProcessing ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                                                        >
                                                            <Icon size={11} />
                                                            {label}
                                                        </button>
                                                    );
                                                })}
                                                {currentRating && item.satisfaction_at && (
                                                    <span className="text-[8px] text-slate-400 font-medium ml-1">
                                                        {new Date(item.satisfaction_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    )}

                                    {/* ── Checker / Approver Step Sign-Off ── */}
                                    {isCompleted && (
                                        <div className="mt-3 pt-3 border-t border-slate-100">
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
                                                <div className="flex items-center gap-1.5">
                                                    <ShieldCheck size={12} className="text-primary" />
                                                    <span className="text-[8px] md:text-[9px] font-black text-slate-600 uppercase tracking-widest">
                                                        Checker Sign-Off
                                                    </span>
                                                    <span className={`text-[8px] font-black uppercase px-2 py-0.5 rounded-full ${
                                                        item.step_approval_status === 'approved'
                                                            ? 'bg-emerald-100 text-emerald-700'
                                                            : item.step_approval_status === 'rejected'
                                                            ? 'bg-rose-100 text-rose-700'
                                                            : 'bg-amber-100 text-amber-700'
                                                    }`}>
                                                        {item.step_approval_status === 'approved' ? 'Approved' : item.step_approval_status === 'rejected' ? 'Rejected' : 'Pending Review'}
                                                    </span>
                                                </div>
                                                {item.step_approved_at && (
                                                    <span className="text-[8px] text-slate-400 font-medium">
                                                        Reviewed {new Date(item.step_approved_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                                                    </span>
                                                )}
                                            </div>

                                            {item.step_approval_notes && (
                                                <div className="mb-2 p-2 bg-slate-50 rounded-lg border border-slate-200/80 text-[11px] text-slate-700">
                                                    <span className="font-bold text-slate-900 block text-[9px] uppercase tracking-wider mb-0.5">Checker Note:</span>
                                                    {item.step_approval_notes}
                                                </div>
                                            )}

                                            {/* Admin/Approver Action Controls (admins or the assigned checker) */}
                                            {(isAdmin || canReview) && (
                                                <div className="space-y-2 mt-2">
                                                    <div className="flex items-center gap-1.5">
                                                        <input
                                                            type="text"
                                                            value={stepNotes[item.id] !== undefined ? stepNotes[item.id] : (item.step_approval_notes || '')}
                                                            onChange={(e) => setStepNotes(prev => ({ ...prev, [item.id]: e.target.value }))}
                                                            placeholder="Add checker feedback or rejection reason..."
                                                            className="flex-1 bg-white border border-slate-200 rounded-lg px-2.5 py-1 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-primary"
                                                        />
                                                    </div>
                                                    <div className="flex items-center gap-2">
                                                        <button
                                                            disabled={approvingItemId === item.id || item.step_approval_status === 'approved'}
                                                            onClick={() => handleStepApproval(item.id, 'approved')}
                                                            className="flex-1 sm:flex-none flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[9px] font-black uppercase tracking-wider transition-all disabled:opacity-40 cursor-pointer"
                                                        >
                                                            {approvingItemId === item.id ? <Loader2 size={10} className="animate-spin" /> : <Check size={10} />}
                                                            Approve Step
                                                        </button>
                                                        <button
                                                            disabled={approvingItemId === item.id || item.step_approval_status === 'rejected'}
                                                            onClick={() => handleStepApproval(item.id, 'rejected')}
                                                            className="flex-1 sm:flex-none flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[9px] font-black uppercase tracking-wider transition-all disabled:opacity-40 cursor-pointer"
                                                        >
                                                            {approvingItemId === item.id ? <Loader2 size={10} className="animate-spin" /> : <XCircle size={10} />}
                                                            Reject Step
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </motion.div>
                    );
                })}
            </div>

            {/* Bottom Actions */}
            <div className="flex justify-center gap-3 pt-2 md:pt-4">
                {completion?.status !== 'completed' && (
                    <button
                        onClick={onResume}
                        className="px-6 md:px-8 py-2.5 md:py-3 bg-slate-900 text-white rounded-lg md:rounded-xl font-black text-[9px] md:text-[10px] uppercase tracking-widest hover:bg-slate-800 transition-all shadow-lg flex items-center gap-2"
                    >
                        <Play size={10} />
                        {completion.status === 'pending' ? 'Start Checklist' : 'Resume Checklist'}
                    </button>
                )}
            </div>

            {/* Image Preview Modal */}
            <ImagePreviewModal
                isOpen={!!previewImageUrl}
                onClose={() => setPreviewImageUrl(null)}
                imageUrl={previewImageUrl}
                title="Audit Proof"
            />

            {/* Video Preview Modal */}
            <VideoPreviewModal
                isOpen={!!previewVideoUrl}
                onClose={() => setPreviewVideoUrl(null)}
                videoUrl={previewVideoUrl}
                title="Video Proof"
            />

            {/* Camera Capture Modal */}
            <CameraCaptureModal
                isOpen={showCameraModal}
                onClose={() => { setShowCameraModal(false); setActiveCameraItemId(null); }}
                onCapture={handlePhotoCapture}
                title="Update Photo Proof"
            />

            {/* Video Capture Modal */}
            <VideoCaptureModal
                isOpen={showVideoModal}
                onClose={() => { setShowVideoModal(false); setActiveVideoItemId(null); }}
                onCapture={handleVideoCapture}
                title="Update Video Proof"
                maxDuration={15}
            />

            {/* CAD Score Overlay */}
            {completion.template?.cad_converted_image_url && (
                <SOPCADOverlayView
                    isOpen={showCADOverlay}
                    onClose={() => setShowCADOverlay(false)}
                    cadImageUrl={completion.template.cad_converted_image_url}
                    areas={completion.template.cad_areas || []}
                    templateTitle={completion.template?.title}
                    isAdmin={isAdmin}
                    items={effectiveItems.map((item: any) => {
                        const rawPhotos = Array.isArray(item.photos) && item.photos.length > 0
                            ? item.photos
                            : (item.photo_url ? [{ id: 'p1', url: item.photo_url, captured_at: item.checked_at }] : []);
                        const rawRefPhotos = isAdmin
                            ? (Array.isArray(item.checklist_item?.reference_photos) && item.checklist_item.reference_photos.length > 0
                                ? item.checklist_item.reference_photos
                                : (item.checklist_item?.reference_photo_url ? [{ id: 'ref_1', label: 'Clean Standard Photo', url: item.checklist_item.reference_photo_url }] : []))
                            : [];

                        return {
                            id: item.id,
                            checklist_item_id: item.checklist_item_id,
                            title: item.checklist_item?.title || 'Step',
                            ai_cleanliness_score: item.ai_cleanliness_score ?? null,
                            ai_cleanliness_reason: item.ai_cleanliness_reason ?? null,
                            photo_url: item.photo_url || null,
                            photos: rawPhotos,
                            // Only pass reference photo URL to admins — staff must not see the benchmark
                            reference_photo_url: isAdmin ? (item.checklist_item?.reference_photo_url || rawRefPhotos[0]?.url || null) : null,
                            reference_photos: rawRefPhotos,
                            ai_parameter_scores: item.ai_parameter_scores || [],
                            ai_photo_matches: item.ai_photo_matches || [],
                        };
                    })}
                    onScorePhoto={triggerAIScoring}
                    aiScoring={aiScoring}
                />
            )}

            {/* Toast */}
            {toast && (
                <Toast
                    message={toast.message}
                    type={toast.type}
                    visible={true}
                    onClose={() => setToast(null)}
                    duration={3000}
                />
            )}
        </div>

    );
};

export default SOPCompletionDetail;
