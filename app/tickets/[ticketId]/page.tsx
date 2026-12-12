"use client";

import React, { useState, useEffect, useRef } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { parseDate } from "@/frontend/utils/date";
import { createClient } from "@/frontend/utils/supabase/client";
import {
  ArrowLeft,
  Clock,
  Calendar,
  MapPin,
  User,
  CheckCircle2,
  AlertCircle,
  Camera,
  Paperclip,
  Send,
  PauseCircle,
  PlayCircle,
  Forward,
  XCircle,
  ShieldAlert,
  History,
  Activity,
  ChevronRight,
  MessageSquare,
  Tag,
  Navigation2,
  Building2,
  Plus,
  Eye,
  ShoppingBag,
  MoreHorizontal,
  Share2,
  AlertTriangle,
  Sparkles,
  Brain,
  Pencil,
  X,
  RefreshCw,
  Loader2,
  Trash2,
  PackagePlus,
  Mic,
  ArrowRight,
  Package,
  ChevronDown,
  Search,
  QrCode,
  Wrench,
  Lock,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { compressImage } from "@/frontend/utils/image-compression";
import { useTheme } from "@/frontend/context/ThemeContext";
import MediaCaptureModal, {
  type MediaFile,
} from "@/frontend/components/shared/MediaCaptureModal";
import VideoPreviewModal from "@/frontend/components/shared/VideoPreviewModal";
import ShareModal from "@/frontend/components/shared/ShareModal";
import { playTickleSound } from "@/frontend/utils/sounds";
import ProcurementCatalogModal from "@/frontend/components/procurement/ProcurementCatalogModal";
import ConfirmModal from "@/frontend/components/ui/ConfirmModal";
import { Toast } from "@/frontend/components/ui/Toast";
import ProcurementComparativeFlow from "@/frontend/components/dashboard/ProcurementComparativeFlow";
import LogAssetWorkModal from "@/frontend/components/assets/LogAssetWorkModal";
import { SLABreachDetailsCard } from "@/frontend/components/tickets/SLABreachDetailsCard";
import TicketAttachments from "@/frontend/components/tickets/TicketAttachments";
import { maskStorageUrl } from "@/frontend/utils/storageUrl";
import { confidenceLabel } from "@/backend/lib/ticketing/confidenceWord";

// Types
interface Ticket {
  id: string;
  ticket_number: string;
  title: string;
  description: string;
  status:
  | "open"
  | "assigned"
  | "in_progress"
  | "blocked"
  | "resolved"
  | "closed"
  | "waitlist"
  | "pending_validation";
  priority: string;
  category?: { name: string; code: string };
  skill_group?: { name: string; code: string };
  created_at: string;
  assigned_at?: string;
  work_started_at?: string;
  resolved_at?: string;
  closed_at?: string;
  sla_deadline?: string;
  sla_breached: boolean;
  location?: string;
  floor_number?: number;
  photo_before_url?: string;
  photo_after_url?: string;
  video_before_url?: string;
  video_after_url?: string;
  raised_by: string;
  created_by?: string; // Support both for safety
  assigned_to?: string;
  organization_id?: string | null;
  property_id: string;
  property?: { name: string };
  category_id?: string;
  skill_group_id?: string;
  confidence?: string;
  confidence_score?: number;
  classification_source?: string;
  is_vague?: boolean;
  department?: string;
  creator?: { id: string; full_name: string; email: string };
  assignee?: { id: string; full_name: string; email: string };
  current_escalation_level?: number;
  hierarchy_id?: string | null;
  escalation_paused?: boolean;
  internal?: boolean;
  is_internal?: boolean;
}

interface Activity {
  id: string;
  action: string;
  created_at: string;
  user?: { full_name: string };
  old_value?: string;
  new_value?: string;
  notes?: string;
}

interface EscalationLog {
  id: string;
  from_level: number;
  to_level: number | null;
  reason: string;
  escalated_at: string;
  from_employee?: { full_name: string; user_photo_url?: string | null } | null;
  to_employee?: { full_name: string; user_photo_url?: string | null } | null;
}

interface Comment {
  id: string;
  comment: string;
  created_at: string;
  user_id: string;
  is_internal: boolean;
  user?: { full_name: string; user_photo_url?: string };
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Ticket numbers (e.g. AP-SSP-0001, or legacy TKT-123) always contain a digit; plain words such as
// /tickets/requests do not, so they still go straight to the home page.
const TICKET_NUMBER_REGEX = /^(?=.*\d)[A-Za-z0-9-]{1,64}$/;

// The page swaps the ticket id in the address bar for the ticket number. It remembers which id that number
// stood for in this tab, so a reload opens the exact same ticket even if another ticket shares the number.
const ticketNumberStorageKey = (ticketNumber: string) => `ticket-number-id:${ticketNumber.toLowerCase()}`;

function rememberTicketNumber(ticketNumber: string, id: string) {
  try {
    sessionStorage.setItem(ticketNumberStorageKey(ticketNumber), id);
  } catch {
    // storage unavailable: a reload falls back to the lookup below
  }
}

type TicketNumberLookup =
  | { status: "found"; id: string }
  | { status: "not-found" }
  | { status: "signed-out" };

// Finds a ticket's id from its number. Ticket numbers are not unique in the database (they are built from org
// and property initials), so a number that matches more than one visible ticket is treated as not found rather
// than guessing, which could open the wrong ticket.
async function resolveTicketIdByNumber(ticketNumber: string): Promise<TicketNumberLookup> {
  try {
    const remembered = sessionStorage.getItem(ticketNumberStorageKey(ticketNumber));
    if (remembered && UUID_REGEX.test(remembered)) return { status: "found", id: remembered };
  } catch {
    // storage unavailable: use the lookup
  }

  const supabase = createClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { status: "signed-out" };

  // Same matching rules as the ticket query below, plus numbers from before property-wise renumbering
  // (kept in legacy_ticket_number), so old shared links keep working.
  const cleanNum = ticketNumber.replace(/^TKT-?/i, "");
  const { data, error } = await supabase
    .from("tickets")
    .select("id")
    .or(`ticket_number.ilike.${ticketNumber},ticket_number.eq.${ticketNumber},ticket_number.eq.${cleanNum},ticket_number.eq.TKT-${cleanNum},legacy_ticket_number.eq.${ticketNumber}`)
    .limit(2);
  if (error || !data || data.length !== 1) return { status: "not-found" };
  return { status: "found", id: data[0].id };
}

export default function TicketDetailPage() {
  const { ticketId } = useParams();
  const router = useRouter();
  const rawId = (Array.isArray(ticketId) ? ticketId[0] : ticketId) ?? "";
  const isUuid = UUID_REGEX.test(rawId);
  const isTicketNumber = !isUuid && TICKET_NUMBER_REGEX.test(rawId);

  // After loading, the page shows the ticket number in the address bar, so a reload or a shared link arrives
  // with /tickets/<ticket number>. Resolve that number to the ticket's id instead of redirecting home.
  const [resolved, setResolved] = useState<{ ticketNumber: string; id: string } | null>(null);
  const resolvedId = isUuid ? rawId : resolved?.ticketNumber === rawId ? resolved.id : null;

  // Redirects and lookups run in an effect (not during render), and the page's own hooks live in
  // TicketDetailContent so their order never changes between renders.
  useEffect(() => {
    if (isUuid || resolved?.ticketNumber === rawId) return;
    if (!isTicketNumber) {
      router.replace("/");
      return;
    }
    let cancelled = false;
    resolveTicketIdByNumber(rawId).then((result) => {
      if (cancelled) return;
      if (result.status === "found") setResolved({ ticketNumber: rawId, id: result.id });
      else router.replace(result.status === "signed-out" ? "/login" : "/");
    });
    return () => {
      cancelled = true;
    };
  }, [rawId, isUuid, isTicketNumber, resolved, router]);

  if (resolvedId) return <TicketDetailContent ticketId={resolvedId} />;
  if (!isTicketNumber) return null;
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50">
      <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-slate-900"></div>
    </div>
  );
}

function TicketDetailContent({ ticketId }: { ticketId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const from = searchParams.get("from");

  const { theme } = useTheme();
  const supabase = createClient();

  // State
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [comments, setComments] = useState<Comment[]>([]);
  const [escalationLogs, setEscalationLogs] = useState<EscalationLog[]>([]);
  const [userRole, setUserRole] = useState<
    "admin" | "staff" | "tenant" | "mst" | "procurement" | null
  >(null);
  const [isOrgAdminUser, setIsOrgAdminUser] = useState(false);
  const [ticketOrgId, setTicketOrgId] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [showMobileChat, setShowMobileChat] = useState(false);
  const [commentText, setCommentText] = useState("");
  const [uploading, setUploading] = useState(false);

  // Asset lifecycle — MST logs work against a scanned asset; everyone sees what was logged.
  const [showLogAssetWork, setShowLogAssetWork] = useState(false);
  const [linkedAssets, setLinkedAssets] = useState<
    { id: string; title: string; description: string; occurred_at: string; created_by_user?: { full_name: string } | null; asset: { id: string; asset_code: string; name: string; qr_token: string; floor?: string | null; location?: string | null; category?: { name: string; color: string | null } | null } }[]
  >([]);

  // Reassign State
  const [resolvers, setResolvers] = useState<any[]>([]);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [selectedResolver, setSelectedResolver] = useState<string>("");
  const [resolverSearch, setResolverSearch] = useState("");

  // Procurement State
  const [procurementUsers, setProcurementUsers] = useState<any[]>([]);
  const [showMaterialModal, setShowMaterialModal] = useState(false);
  const [materialItems, setMaterialItems] = useState([
    { name: "", quantity: 1, notes: "" },
  ]);
  const [selectedProcurementId, setSelectedProcurementId] = useState("");
  const [mentionSearch, setMentionSearch] = useState<string | null>(null);
  const [submittingMaterial, setSubmittingMaterial] = useState(false);

  // Tag Vendor Procurement State
  const [showTagVendorModal, setShowTagVendorModal] = useState(false);
  const [vendorNoteInput, setVendorNoteInput] = useState("");
  const [selectedProcurementUser, setSelectedProcurementUser] = useState("");
  const [isSubmittingVendorTag, setIsSubmittingVendorTag] = useState(false);

  const fetchProcurementUsersList = async () => {
    try {
      const res = await fetch('/api/procurement/users');
      if (res.ok) {
        const data = await res.json();
        setProcurementUsers(data || []);
      }
    } catch (err) {
      console.error('Error fetching procurement users:', err);
    }
  };

  const handleTagVendorProcurement = async () => {
    if (!vendorNoteInput.trim() || !ticketId) return;
    setIsSubmittingVendorTag(true);
    try {
      const res = await fetch(`/api/tickets/${ticketId}/tag-vendor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          note: vendorNoteInput.trim(),
          assignedProcurementUserId: selectedProcurementUser || null
        })
      });
      if (res.ok) {
        setShowTagVendorModal(false);
        setVendorNoteInput('');
        setSelectedProcurementUser('');
        fetchTicketDetails(userId || '');
        setNotification({ message: 'Tagged Procurement for vendor successfully!', type: 'success' });
      } else {
        const data = await res.json();
        setNotification({ message: data.error || 'Failed to tag procurement for vendor', type: 'error' });
      }
    } catch (err) {
      console.error('Error tagging vendor procurement:', err);
      setNotification({ message: 'A network error occurred.', type: 'error' });
    } finally {
      setIsSubmittingVendorTag(false);
    }
  };

  const handleRemoveVendorProcurement = async () => {
    if (!confirm('Are you sure you want to cancel and remove this vendor procurement request?')) return;
    setIsSubmittingVendorTag(true);
    try {
      const res = await fetch(`/api/tickets/${ticketId}/tag-vendor`, {
        method: 'DELETE'
      });
      if (res.ok) {
        setShowTagVendorModal(false);
        setVendorNoteInput('');
        fetchTicketDetails(userId || '');
        setNotification({ message: 'Vendor procurement request removed.', type: 'success' });
      } else {
        const data = await res.json();
        setNotification({ message: data.error || 'Failed to remove vendor request', type: 'error' });
      }
    } catch (err) {
      console.error('Error removing vendor procurement:', err);
      setNotification({ message: 'A network error occurred.', type: 'error' });
    } finally {
      setIsSubmittingVendorTag(false);
    }
  };

  // Creator Role State
  const [creatorRole, setCreatorRole] = useState<string>("");
  const [assigneeRole, setAssigneeRole] = useState<string>("");

  // Notification State
  const [notification, setNotification] = useState<{
    message: string;
    type: "success" | "error";
  } | null>(null);

  // Edit Modal State
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [isUpdatingContent, setIsUpdatingContent] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [userSkills, setUserSkills] = useState<string[]>([]);
  const [userNameMap, setUserNameMap] = useState<Record<string, string>>({});

  // Validation State
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [rejectNote, setRejectNote] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [validationEnabled, setValidationEnabled] = useState(true);

  // Camera Modal State
  const [showCameraModal, setShowCameraModal] = useState(false);
  const [previewVideoUrl, setPreviewVideoUrl] = useState<string | null>(null);
  const [previewVideoTitle, setPreviewVideoTitle] = useState("");
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [peekUrl, setPeekUrl] = useState<string | null>(null);
  const peekTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const [activeCameraType, setActiveCameraType] = useState<
    "before" | "after" | null
  >(null);
  const [materialRequests, setMaterialRequests] = useState<any[]>([]);
  const [expandedMaterials, setExpandedMaterials] = useState<Set<string>>(new Set());
  const [deleteRequestId, setDeleteRequestId] = useState<string | null>(null);

  // AI Intelligence & Classification State
  const [isReclassifying, setIsReclassifying] = useState(false);
  const [showOverrideModal, setShowOverrideModal] = useState(false);
  const [availableCategories, setAvailableCategories] = useState<any[]>([]);
  const [selectedCategoryOverride, setSelectedCategoryOverride] = useState("");
  const [selectedSkillGroupOverride, setSelectedSkillGroupOverride] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [isSubmittingOverride, setIsSubmittingOverride] = useState(false);

  function startPeek(url: string) {
    peekTimerRef.current = setTimeout(() => setPeekUrl(url), 350);
  }
  function endPeek() {
    if (peekTimerRef.current) {
      clearTimeout(peekTimerRef.current);
      peekTimerRef.current = null;
    }
    setPeekUrl(null);
  }

  // Initial Fetch
  useEffect(() => {
    const init = async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        router.push("/login");
        return;
      }
      setUserId(user.id);
      await fetchTicketDetails(user.id);
    };
    init();

    // Realtime Subscription
    const channel = supabase
      .channel("ticket_updates")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "tickets",
          filter: `id=eq.${ticketId}`,
        },
        () => fetchTicketDetails(userId, true),
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "ticket_comments",
          filter: `ticket_id=eq.${ticketId}`,
        },
        (payload) => {
          fetchComments(); // Refetch to get user details
        },
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "ticket_activity_log",
          filter: `ticket_id=eq.${ticketId}`,
        },
        () => fetchActivities(),
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [ticketId]);

  const showToast = (message: string, type: "success" | "error") => {
    setNotification({ message, type });
    setTimeout(() => setNotification(null), 3000);
  };

  const fetchTicketDetails = async (
    currentUserId: string | null = userId,
    skipRoleCheck = false,
  ) => {
    try {
      const targetId = Array.isArray(ticketId) ? ticketId[0] : (ticketId || '');
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetId);
      const cleanNum = targetId.replace(/^#/, '').replace(/^TKT-?/i, '');

      let ticketQuery = supabase
        .from("tickets")
        .select(
          `
                    *,
                    category:issue_categories(name, code),
                    skill_group:skill_groups(name, code),
                    property:properties(name, organization_id),
                    creator:users!raised_by(id, full_name, email),
                    assignee:users!assigned_to(id, full_name, email)
                `,
        );

      if (isUuid) {
        ticketQuery = ticketQuery.eq("id", targetId);
      } else {
        ticketQuery = ticketQuery.or(`ticket_number.ilike.${targetId},ticket_number.eq.${targetId},ticket_number.eq.${cleanNum},ticket_number.eq.TKT-${cleanNum}`);
      }

      const { data: t, error } = await ticketQuery.maybeSingle();

      if (error) throw error;
      if (!t) throw { message: "Ticket not found", code: "NOT_FOUND" };
      if (t.photo_before_url) t.photo_before_url = maskStorageUrl(t.photo_before_url);
      if (t.photo_after_url) t.photo_after_url = maskStorageUrl(t.photo_after_url);
      if (t.video_before_url) t.video_before_url = maskStorageUrl(t.video_before_url);
      if (t.video_after_url) t.video_after_url = maskStorageUrl(t.video_after_url);
      setTicket(t);

      // Obfuscate raw UUID in browser address bar by replacing with clean ticket number
      if (isUuid && t.ticket_number && typeof window !== 'undefined') {
        const cleanUrl = `/tickets/${t.ticket_number}${window.location.search}`;
        rememberTicketNumber(t.ticket_number, t.id);
        window.history.replaceState(null, '', cleanUrl);
      }

      // Fire all secondary lookups concurrently in parallel to eliminate sequential network latency
      const secondaryTasks: Promise<any>[] = [
        fetchActivities(),
        fetchComments(),
        fetchEscalationLogs(),
        fetchMaterialRequests(),
        fetchLinkedAssets(),
        fetchProcurementUsersList(),
      ];

      if (t.property_id) {
        secondaryTasks.push(fetchResolvers(t.property_id));
        secondaryTasks.push(
          fetch(`/api/properties/${t.property_id}/features`)
            .then((r) => (r.ok ? r.json() : null))
            .then((featData) => {
              if (featData) {
                const valFeature = featData.features?.find(
                  (f: any) => f.feature_key === "ticket_validation",
                );
                setValidationEnabled(valFeature ? valFeature.is_enabled : true);
              }
            })
            .catch((e) => console.error("Error fetching property features:", e)),
        );
      }

      if (t.raised_by || t.assigned_to) {
        // Other people's membership rows are hidden from the browser by RLS, so read the
        // raiser's and assignee's real roles through the server.
        const formatPersonRole = (role: string) =>
          role === "mst"
            ? "MST"
            : role === "tenant"
              ? "Client"
              : role
                .split("_")
                .map((word: string) => word.charAt(0).toUpperCase() + word.slice(1))
                .join(" ");
        secondaryTasks.push(
          fetch(`/api/tickets/${t.id}/people-roles`)
            .then((r) => (r.ok ? r.json() : null))
            .then((roles) => {
              setCreatorRole(roles?.creatorRole ? formatPersonRole(roles.creatorRole) : "Client");
              setAssigneeRole(roles?.assigneeRole ? formatPersonRole(roles.assigneeRole) : "MST");
            })
            .catch(() => {
              setCreatorRole("Client");
              setAssigneeRole("MST");
            }),
        );
      }

      if (!skipRoleCheck && currentUserId && t.property_id) {
        secondaryTasks.push(determineUserRole(currentUserId, t.property_id, t.assigned_to));
      }

      await Promise.all(secondaryTasks);
    } catch (err: any) {
      // Supabase errors have non-enumerable props — extract them explicitly
      const msg =
        err?.message ||
        err?.error_description ||
        err?.details ||
        JSON.stringify(err);
      const code = err?.code || "";
      console.error("Error loading ticket:", code, msg, err);
      setFetchError(`${code ? `[${code}] ` : ""}${msg || "Unknown error"}`);
    } finally {
      setLoading(false);
    }
  };

  const handleCommentChange = (e: any) => {
    const val = e.target.value;
    setCommentText(val);

    // Simple @ mention detection
    if (val.includes("@")) {
      const lastWord = val.split(" ").pop();
      if (lastWord && lastWord.startsWith("@")) {
        setMentionSearch(lastWord.substring(1).toLowerCase());
      } else {
        setMentionSearch(null);
      }
    } else {
      setMentionSearch(null);
    }
  };

  const handleSubmitMaterial = async () => {
    if (
      !selectedProcurementId ||
      materialItems.some((i) => !i.name || i.quantity < 1)
    )
      return;
    setSubmittingMaterial(true);
    try {
      const res = await fetch(`/api/tickets/${ticketId}/materials`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assignee_uid: selectedProcurementId,
          items: materialItems,
        }),
      });
      if (res.ok) {
        setShowMaterialModal(false);
        setMaterialItems([{ name: "", quantity: 1, notes: "" }]);
        fetchComments();
        setNotification({
          message: "Material request dispatched",
          type: "success",
        });
      }
    } catch (e) {
      console.error("Material request error", e);
    } finally {
      setSubmittingMaterial(false);
    }
  };

  const handleDeleteMaterialRequest = async (id: string, requesterId: string) => {
    if (requesterId !== userId) {
      showToast("Creator only can delete this request", "error");
      return;
    }

    setDeleteRequestId(id);
  };

  const executeDeleteRequest = async () => {
    if (!deleteRequestId) return;

    try {
      setIsDeleting(true);
      const res = await fetch(`/api/procurement/requests/${deleteRequestId}`, {
        method: "DELETE",
      });

      if (res.ok) {
        setMaterialRequests((prev) => prev.filter((r) => r.id !== deleteRequestId));
        showToast("Material request deleted", "success");
        fetchActivities();
        fetchComments();
      } else {
        const data = await res.json();
        showToast(data.message || "Failed to delete request", "error");
      }
    } catch (err) {
      console.error("Delete request error:", err);
      showToast("Failed to delete request", "error");
    } finally {
      setIsDeleting(false);
      setDeleteRequestId(null);
    }
  };

  const fetchAvailableCategories = async () => {
    try {
      const { data: cats } = await supabase
        .from("issue_categories")
        .select("id, name, code, skill_group_id, priority, skill_groups(id, name, code)")
        .order("name");
      if (cats) {
        setAvailableCategories(cats);
      }
    } catch (err) {
      console.error("Error fetching issue categories:", err);
    }
  };

  const handleReclassifyTicket = async () => {
    if (!ticketId) return;
    setIsReclassifying(true);
    try {
      const res = await fetch(`/api/tickets/${ticketId}/reclassify`, {
        method: "POST",
      });
      const data = await res.json();
      if (res.ok && data.success) {
        showToast("AI Classification re-evaluated and smart assigned successfully!", "success");
        await fetchTicketDetails(userId, true);
        await fetchActivities();
      } else {
        showToast(data.error || "Failed to re-run AI classification", "error");
      }
    } catch (err: any) {
      showToast("Error re-running AI classification", "error");
    } finally {
      setIsReclassifying(false);
    }
  };

  const handleOverrideClassification = async () => {
    if (!ticketId || !selectedCategoryOverride) {
      showToast("Please select a category", "error");
      return;
    }
    setIsSubmittingOverride(true);
    try {
      const res = await fetch(`/api/tickets/${ticketId}/override-classification`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category_id: selectedCategoryOverride,
          skill_group_id: selectedSkillGroupOverride || null,
          reason: overrideReason.trim() || "Manual Admin Override",
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        showToast("Classification updated successfully!", "success");
        setShowOverrideModal(false);
        setOverrideReason("");
        await fetchTicketDetails(userId, true);
        await fetchActivities();
      } else {
        showToast(data.error || "Failed to override classification", "error");
      }
    } catch (err: any) {
      showToast("Error updating classification", "error");
    } finally {
      setIsSubmittingOverride(false);
    }
  };

  const determineUserRole = async (uid: string, propertyId: string, assignedTo?: string | null) => {
    try {
      // 1. Check if master_admin in users table
      const { data: userProfile } = await supabase
        .from("users")
        .select("is_master_admin, role")
        .eq("id", uid)
        .maybeSingle();

      if (
        userProfile?.is_master_admin ||
        userProfile?.role === "master_admin" ||
        userProfile?.role === "org_super_admin" ||
        userProfile?.role === "ops_super_admin"
      ) {
        setUserRole("admin");
        setIsOrgAdminUser(true);
        return;
      }

      // 2. Check Org Memberships safely (multiple orgs supported)
      const { data: orgMembers } = await supabase
        .from("organization_memberships")
        .select("role, organization_id")
        .eq("user_id", uid)
        .eq("is_active", true);

      const isOrgAdmin = orgMembers?.some((m) =>
        ["master_admin", "org_super_admin", "ops_super_admin", "org_admin", "owner"].includes(m.role)
      );

      if (isOrgAdmin) {
        setUserRole("admin");
        setIsOrgAdminUser(true);
        if (orgMembers && orgMembers.length > 0) {
          setTicketOrgId(orgMembers[0].organization_id);
        }
        return;
      }

      // Owner 2026-11-02: the org-level IT team works a ticket assigned to them the way an MST does
      // (only that ticket; any other ticket falls through to the checks below).
      if (assignedTo === uid && orgMembers?.some((m) => m.role === "it")) {
        setUserRole("mst");
        return;
      }

      // 3. Check Property Memberships
      const { data: propMembers } = await supabase
        .from("property_memberships")
        .select("role, property_id")
        .eq("user_id", uid)
        .eq("is_active", true);

      const currentPropMember = propMembers?.find(
        (m) => m.property_id === propertyId
      );

      const isElevatedRole = (r?: string) =>
        ["property_admin", "ops_super_admin", "org_super_admin", "org_admin", "master_admin", "owner"].includes(r || "");

      if (
        isElevatedRole(currentPropMember?.role) ||
        propMembers?.some((m) => isElevatedRole(m.role))
      ) {
        setUserRole("admin");
        setIsOrgAdminUser(true);
      } else if (
        currentPropMember?.role?.toLowerCase().includes("procurement") ||
        propMembers?.some((m) => m.role?.toLowerCase().includes("procurement"))
      ) {
        setUserRole("procurement");
      } else if (
        currentPropMember &&
        [
          "mst",
          "staff",
          "technician",
          "fe",
          "se",
          "bms_operator",
          "security",
          "concierge",
        ].includes(currentPropMember.role)
      ) {
        const role = (currentPropMember.role as string) === "mst" ? "mst" : "staff";
        setUserRole(role);
        // Fetch skills for specialized permissions
        const { data: skills } = await supabase
          .from("mst_skills")
          .select("skill_code")
          .eq("user_id", uid);
        if (skills) {
          setUserSkills(skills.map((s) => s.skill_code));
        }
      } else {
        setUserRole("tenant");
      }
    } catch (e) {
      console.error("Error determining user role:", e);
      setUserRole("admin"); // Fallback to admin for safety
    }
  };

  const fetchLinkedAssets = async () => {
    try {
      const res = await fetch(`/api/tickets/${ticketId}/assets`);
      if (!res.ok) return;
      const data = await res.json();
      setLinkedAssets(data.events || []);
    } catch {
      /* non-critical — the trace log still shows the raw activity row */
    }
  };

  const fetchActivities = async () => {
    const { data } = await supabase
      .from("ticket_activity_log")
      .select("*, user:user_id(full_name)")
      .eq("ticket_id", ticketId)
      .order("created_at", { ascending: false });

    if (data) {
      setActivities(data);

      // Resolve names for UUIDs in new_value/old_value
      const idsToResolve = new Set<string>();
      data.forEach((act) => {
        if (act.action === "assigned" || act.action === "reassigned") {
          if (
            act.new_value &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
              act.new_value,
            )
          ) {
            idsToResolve.add(act.new_value);
          }
          if (
            act.old_value &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
              act.old_value,
            )
          ) {
            idsToResolve.add(act.old_value);
          }
        }
      });

      if (idsToResolve.size > 0) {
        const { data: users } = await supabase
          .from("users")
          .select("id, full_name")
          .in("id", Array.from(idsToResolve));

        if (users) {
          const newMap = { ...userNameMap };
          users.forEach((u) => {
            newMap[u.id] = u.full_name;
          });
          setUserNameMap(newMap);
        }
      }
    }
  };

  const fetchMaterialRequests = async () => {
    try {
      const res = await fetch(`/api/procurement/requests?ticketId=${ticketId}`);
      if (res.ok) {
        const data = await res.json();
        setMaterialRequests(data || []);
      }
    } catch (err) {
      console.error("Error fetching material requests:", err);
    }
  };

  const fetchComments = async () => {
    const { data } = await supabase
      .from("ticket_comments")
      .select("*, user:user_id(full_name)")
      .eq("ticket_id", ticketId)
      .order("created_at", { ascending: true });
    setComments(data || []);
  };

  const fetchEscalationLogs = async () => {
    const { data } = await supabase
      .from("ticket_escalation_logs")
      .select(
        `*, from_employee:users!from_employee_id(id, full_name), to_employee:users!to_employee_id(id, full_name)`,
      )
      .eq("ticket_id", ticketId)
      .order("escalated_at", { ascending: true });
    setEscalationLogs(data || []);
  };

  const fetchResolvers = async (propId: string) => {
    try {
      // 1. Fetch active property memberships for this property
      const { data, error } = await supabase
        .from("property_memberships")
        .select(
          `
            user_id,
            role,
            user:users!user_id(id, full_name, email)
          `,
        )
        .eq("property_id", propId)
        .eq("is_active", true);

      if (error) {
        console.error("Error fetching resolvers:", error);
      }

      let members: any[] = data || [];

      // 2. If any user joins returned null, fetch directly from users table
      const missingUserIds = members.filter((m) => !m.user).map((m) => m.user_id);
      if (missingUserIds.length > 0) {
        const { data: usersData } = await supabase
          .from("users")
          .select("id, full_name, email")
          .in("id", missingUserIds);

        const userMap = new Map((usersData || []).map((u) => [u.id, u]));
        members = members.map((m) => ({
          ...m,
          user: m.user || userMap.get(m.user_id) || { id: m.user_id, full_name: "Staff Member" },
        }));
      }

      // 3. Exclude non-resolver roles like clients / tenants
      const clientRoles = ["tenant", "client", "super_tenant", "guest"];
      const unique: any[] = [];
      const seen = new Set();

      for (const r of members) {
        const role = (r.role || "").toLowerCase();
        if (r.user && !seen.has(r.user_id) && !clientRoles.includes(role)) {
          seen.add(r.user_id);
          unique.push(r);
        }
      }

      // 4. Fallback: If no staff found by role exclusion, include all property members except tenants
      if (unique.length === 0 && members.length > 0) {
        for (const r of members) {
          if (r.user && !seen.has(r.user_id) && r.role !== "tenant" && r.role !== "client") {
            seen.add(r.user_id);
            unique.push(r);
          }
        }
      }

      // 5. Sort alphabetically by full_name
      unique.sort((a: any, b: any) => {
        const nameA = a.user?.full_name || a.user?.email || "";
        const nameB = b.user?.full_name || b.user?.email || "";
        return nameA.localeCompare(nameB);
      });

      setResolvers(unique);
    } catch (err) {
      console.error("Error in fetchResolvers:", err);
      setResolvers([]);
    }
  };

  const openReassignModal = () => {
    if (ticket?.property_id) {
      fetchResolvers(ticket.property_id);
    }
    setResolverSearch("");
    setSelectedResolver(ticket?.assigned_to || "");
    setShowAssignModal(true);
  };

  const fetchProcurementUsers = async () => {
    try {
      const res = await fetch("/api/procurement/users");
      if (res.ok) {
        const data = await res.json();
        setProcurementUsers(data);
      }
    } catch (e) {
      console.error("Failed to fetch procurement users", e);
    }
  };

  // Actions
  const handleStatusChange = async (newStatus: string) => {
    if (!ticket) return;

    // Optimistic status update for instant UI feedback
    setTicket((prev: any) => (prev ? { ...prev, status: newStatus } : null));
    if (newStatus === "resolved" || newStatus === "closed") {
      playTickleSound();
    }
    showToast(`Ticket ${newStatus.replace("_", " ")}`, "success");

    try {
      const res = await fetch(`/api/tickets/${ticketId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to update status");
      }

      // Refresh ticket data in background
      fetchTicketDetails(userId, true);
    } catch (err: any) {
      console.error("Status Change Error:", err);
      showToast(err.message || "Failed to update status", "error");
      fetchTicketDetails(userId, true);
    }
  };

  const handleComplete = async () => {
    const nextStatus = validationEnabled ? "pending_validation" : "closed";
    // Optimistic update so button responds in 0ms!
    setTicket((prev: any) =>
      prev
        ? {
          ...prev,
          status: nextStatus,
          resolved_at: new Date().toISOString(),
        }
        : null,
    );
    playTickleSound();
    showToast("Task submitted for client approval", "success");

    try {
      const res = await fetch(`/api/tickets/${ticketId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "complete" }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to complete ticket");
      }
      // Revalidate in background
      fetchTicketDetails(userId, true);
    } catch (err: any) {
      showToast(err.message || "Failed to complete ticket", "error");
      fetchTicketDetails(userId, true);
    }
  };

  const handleValidate = async (approved: boolean, note?: string) => {
    try {
      const res = await fetch(`/api/tickets/${ticketId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "validate",
          validation_approved: approved,
          validation_note: note,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to validate ticket");
      }
      fetchTicketDetails(userId, true);
      if (approved) playTickleSound();
      showToast(
        approved
          ? "Request confirmed as resolved!"
          : "Request reopened for rework",
        approved ? "success" : "success",
      );
    } catch (err: any) {
      showToast(err.message || "Failed to validate ticket", "error");
    }
  };

  const handleClaim = async () => {
    if (!userId || !ticket) return;

    // ✅ Check 1: Ticket is assignable (WAITLIST/OPEN)
    if (ticket.status !== "waitlist" && ticket.status !== "open") {
      showToast("This request is not available for self-assignment.", "error");
      return;
    }

    // ✅ Check 2: Ticket is NOT vendor-manual
    // skill_group is joined in the fetch, so we check the flag if available,
    // but typically we need to query the skill_group definition to see 'is_manual_assign'.
    // Let's do a quick robust check.
    if (ticket.skill_group) {
      const { data: sgData } = await supabase
        .from("skill_groups")
        .select("is_manual_assign")
        .eq("code", ticket.skill_group.code)
        .eq("property_id", ticket.property_id)
        .single();

      if (sgData?.is_manual_assign) {
        showToast(
          "This request requires manual / vendor coordination.",
          "error",
        );
        return;
      }
    }

    // ✅ Check 3: User has matching skill
    // We look for a row in resolver_stats for this user + this property + this skill
    // We need the ID of the skill group.
    // The ticket object has `skill_group` { name, code }, but we need the ID or check via code.
    // It's safer to fetch the ticket's skill_group_id directly or use the one we fetched.

    // Let's re-fetch the raw ticket to get ID if needed, or rely on join
    // Actually, let's query resolver_stats joining skill_groups
    const { data: userStats } = await supabase
      .from("resolver_stats")
      .select("id")
      .eq("user_id", userId)
      .eq("property_id", ticket.property_id)
      .eq("is_available", true)
      .eq(
        "skill_group_id",
        (ticket as any).skill_group_id || (ticket as any).skill_group?.id,
      ); // fallback

    // If we don't have the ID handy on the frontend object correctly, we might need to find it by code.
    // However, looking at the strict requirement:
    // resolver_stats.skill_group_id == ticket.skill_group_id

    // Let's ensure we have ticket.skill_group_id available.
    // The fetchTicketDetails uses `*, skill_group:skill_groups(...)`.
    // Supabase returns the foreign key column `skill_group_id` as well on the base object typically.

    if (!userStats || userStats.length === 0) {
      // To be absolutely sure, let's try one more check by code if ID failed (resilience)
      if (ticket.skill_group?.code) {
        const { data: statsByCode } = await supabase
          .from("resolver_stats")
          .select("id")
          .eq("user_id", userId)
          .eq("property_id", ticket.property_id)
          .eq("skill_group.code", ticket.skill_group.code) // simplified check
          .maybeSingle(); // this join syntax might depend on setup

        // If standard check fails:
        // We do: resolver_stats -> skill_group_id
        // We need to match ticket.skill_group_id

        // Let's stick to the strict check requested by user:
        // "User must have at least one row in resolver_stats where..."

        // If we didn't find it above, we fail.
        showToast("You are not assigned to this skill category.", "error");
        return;
      }
      showToast("You are not assigned to this skill category.", "error");
      return;
    }

    try {
      const res = await fetch(`/api/tickets/${ticketId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assigned_to: userId }), // API handles status change to 'assigned'
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to claim request");
      }

      showToast("Request Claimed", "success");
      fetchTicketDetails(userId, true);
    } catch (err: any) {
      console.error(err);
      showToast(err.message || "Failed to claim request", "error");
    }
  };

  const handleReassign = async () => {
    if (!selectedResolver) return;
    try {
      const res = await fetch(`/api/tickets/reassign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ticketId,
          newAssigneeId: selectedResolver,
          forceAssign: true,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to reassign");
      }

      showToast("Ticket Reassigned", "success");
      setShowAssignModal(false);
      fetchTicketDetails(userId, true);
    } catch (err: any) {
      console.error(err);
      showToast(err.message || "Failed to reassign", "error");
    }
  };

  const [ticketDeliveryFiles, setTicketDeliveryFiles] = useState<{ [reqId: string]: FileList | null }>({});
  const [uploadingDeliveryReqId, setUploadingDeliveryReqId] = useState<string | null>(null);

  const handleMaterialAction = async (requestId: string, status: string, extra?: any) => {
    try {
      const res = await fetch(`/api/procurement/requests/${requestId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, ...extra })
      });
      if (res.ok) {
        fetchMaterialRequests();
        showToast(`Order ${status.replace('_', ' ')}`, 'success');
      } else {
        const data = await res.json();
        throw new Error(data.error || 'Action failed');
      }
    } catch (err: any) {
      console.error(err);
      showToast(err.message || 'Failed to update order status', 'error');
    }
  };

  const handleTicketMarkDelivered = async (requestId: string) => {
    const files = ticketDeliveryFiles[requestId];
    let uploadedUrls: string[] = [];
    if (files && files.length > 0) {
      setUploadingDeliveryReqId(requestId);
      try {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const formData = new FormData();
          formData.append('file', file);
          const uploadRes = await fetch(`/api/procurement/requests/${requestId}/upload`, {
            method: 'POST',
            body: formData
          });
          if (uploadRes.ok) {
            const uploadData = await uploadRes.json();
            if (uploadData.url) uploadedUrls.push(uploadData.url);
          }
        }
      } catch (e) {
        console.error('Error uploading delivery photos:', e);
      } finally {
        setUploadingDeliveryReqId(null);
      }
    }
    setTicketDeliveryFiles((prev) => ({ ...prev, [requestId]: null }));
    await handleMaterialAction(requestId, 'delivered', { delivery_photos: uploadedUrls });
  };

  const handleEditSubmit = async () => {
    if (!editTitle.trim()) return;
    setIsUpdatingContent(true);
    try {
      const res = await fetch(`/api/tickets/${ticketId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: editTitle.trim(),
          description: editDescription.trim(),
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to update request");
      }

      showToast("Request Updated", "success");
      setIsEditing(false);
      fetchTicketDetails(userId, true);
    } catch (err: any) {
      console.error(err);
      showToast(
        err instanceof Error ? err.message : "Failed to update request",
        "error",
      );
    } finally {
      setIsUpdatingContent(false);
    }
  };

  const handleFileUpload = async (
    event: React.ChangeEvent<HTMLInputElement>,
    type: "before" | "after",
  ) => {
    if (!event.target.files || event.target.files.length === 0) return;
    const file = event.target.files[0];
    if (file.type.startsWith("video/")) {
      await processVideo(file, type);
    } else {
      await processFile(file, type);
    }
  };

  const processFile = async (file: File, type: "before" | "after") => {
    const updateField =
      type === "before" ? "photo_before_url" : "photo_after_url";
    const oldVal = ticket ? ticket[updateField] : null;

    // Optimistic Update: Show local preview immediately
    const tempUrl = URL.createObjectURL(file);
    setTicket((prev) => (prev ? { ...prev, [updateField]: tempUrl } : null));

    setUploading(true);
    try {
      const compressedFile = await compressImage(file, {
        maxWidth: 1280,
        maxHeight: 1280,
        quality: 0.8,
      });

      const fileName = `${ticketId}/${type}_${Date.now()}.webp`;
      const { error: uploadError } = await supabase.storage
        .from("ticket_photos")
        .upload(fileName, compressedFile);

      if (uploadError) throw uploadError;

      const proxyUrl = `/api/storage/ticket_photos/${fileName}`;

      const { error: dbError } = await supabase
        .from("tickets")
        .update({ [updateField]: proxyUrl })
        .eq("id", ticketId);

      if (dbError) throw dbError;

      // Update state immediately with masked URL and clear spinner
      setTicket((prev) =>
        prev ? { ...prev, [updateField]: proxyUrl } : null,
      );
      setUploading(false);
      showToast(
        `${type.charAt(0).toUpperCase() + type.slice(1)} photo uploaded`,
        "success",
      );

      // Log activity in background without blocking UI
      const takenAt = new Date(file.lastModified).toISOString();
      logActivity(`photo_${type}_uploaded`, takenAt, proxyUrl).catch(console.error);
    } catch (err: any) {
      // Revert to old value on error
      setTicket((prev) => (prev ? { ...prev, [updateField]: oldVal } : null));
      console.error("Photo Upload Error:", err);
      showToast(err.message || "Failed to upload photo", "error");
    } finally {
      setUploading(false);
      URL.revokeObjectURL(tempUrl);
    }
  };

  const processVideo = async (file: File, type: "before" | "after") => {
    const updateField =
      type === "before" ? "video_before_url" : "video_after_url";
    const oldVal = ticket ? ticket[updateField] : null;

    // Optimistic Update: Show local video preview immediately
    const tempUrl = URL.createObjectURL(file);
    setTicket((prev) => (prev ? { ...prev, [updateField]: tempUrl } : null));

    setUploading(true);
    try {
      const fileExt = file.name.split(".").pop() || "mp4";
      const fileName = `${ticketId}/${type}_${Date.now()}.${fileExt}`;

      const { error: uploadError } = await supabase.storage
        .from("ticket_videos")
        .upload(fileName, file, { cacheControl: "3600", upsert: true });

      if (uploadError) throw uploadError;

      const proxyUrl = `/api/storage/ticket_videos/${fileName}`;

      const { error: dbError } = await supabase
        .from("tickets")
        .update({ [updateField]: proxyUrl })
        .eq("id", ticketId);

      if (dbError) throw dbError;

      const takenAt = new Date(file.lastModified).toISOString();
      await logActivity(`video_${type}_uploaded`, takenAt, proxyUrl);

      // Final update with masked proxy URL
      setTicket((prev) =>
        prev ? { ...prev, [updateField]: proxyUrl } : null,
      );
      showToast(
        `${type.charAt(0).toUpperCase() + type.slice(1)} video uploaded`,
        "success",
      );
    } catch (err: any) {
      // Revert to old value on error
      setTicket((prev) => (prev ? { ...prev, [updateField]: oldVal } : null));
      console.error("Video Upload Error:", err);
      showToast(err.message || "Failed to upload video", "error");
    } finally {
      setUploading(false);
      URL.revokeObjectURL(tempUrl);
    }
  };

  const openCamera = (type: "before" | "after") => {
    setActiveCameraType(type);
    setShowCameraModal(true);
  };

  const handleMediaCapture = async (media: MediaFile) => {
    if (!activeCameraType) return;
    setShowCameraModal(false);
    if (media.type === "video") {
      await processVideo(media.file, activeCameraType);
    } else {
      await processFile(media.file, activeCameraType);
    }
    setActiveCameraType(null);
  };

  const handlePostComment = async () => {
    if (!commentText.trim()) return;
    try {
      const res = await fetch(`/api/tickets/${ticketId}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comment: commentText }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to post comment");
      }

      const newComment = await res.json();
      setComments((prev) => [...prev, newComment]);

      setCommentText("");
      await logActivity("comment_added", null, "Comment");
    } catch (err: any) {
      console.error("Post Comment Error:", err);
      showToast(err.message || "Failed to post comment", "error");
    }
  };

  const handleDeletePhoto = async (type: "before" | "after") => {
    if (
      !window.confirm(
        `Are you sure you want to delete the ${type} photo/video?`,
      )
    )
      return;

    const field = type === "before" ? "photo_before_url" : "photo_after_url";
    const videoField =
      type === "before" ? "video_before_url" : "video_after_url";

    // Optimistic Update
    const oldVal = ticket ? ticket[field] : null;
    const oldVideoVal = ticket ? ticket[videoField] : null;

    setTicket((prev) =>
      prev ? { ...prev, [field]: null, [videoField]: null } : null,
    );

    try {
      const res = await fetch(`/api/tickets/${ticketId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          [field]: null,
          [videoField]: null,
        }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to delete photo");
      }

      await logActivity(`${type}_photo_deleted`, null, null);
      showToast(
        `${type.charAt(0).toUpperCase() + type.slice(1)} attachment removed`,
        "success",
      );
    } catch (err: any) {
      // Revert on error
      setTicket((prev) =>
        prev
          ? { ...prev, [field]: oldVal, [videoField]: oldVideoVal }
          : null,
      );
      console.error(err);
      showToast(err.message || "Failed to delete photo", "error");
    }
  };

  const logActivity = async (
    action: string,
    oldVal?: string | null,
    newVal?: string | null,
  ) => {
    await supabase.from("ticket_activity_log").insert({
      ticket_id: ticketId,
      user_id: userId,
      action,
      old_value: oldVal,
      new_value: newVal,
    });
  };

  const handleDelete = async () => {
    if (
      !window.confirm(
        "Are you sure you want to permanently delete this request? This action cannot be undone.",
      )
    )
      return;

    setIsDeleting(true);
    try {
      const res = await fetch(`/api/tickets/${ticketId}`, {
        method: "DELETE",
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to delete request");
      }

      showToast("Request Deleted Successfully", "success");
      setTimeout(() => {
        const effectiveOrgId = ticketOrgId || (ticket?.property as any)?.organization_id;
        // Only use `from` if it's an absolute path (starts with /), not a tab name like "requests"
        const destination =
          (from?.startsWith("/") ? from : null) ||
          (isOrgAdminUser
            ? '/dashboard'
            : `/property/${ticket?.property_id}/${userRole === "admin" ? "dashboard" : userRole === "mst" ? "mst" : userRole === "staff" ? "staff" : "tenant"}?tab=requests`);
        router.push(destination);
      }, 1000);
    } catch (err: any) {
      console.error(err);
      showToast(err.message || "Failed to delete request", "error");
      setIsDeleting(false);
    }
  };

  const handleBack = () => {
    if (from) {
      if (from.startsWith("/")) {
        router.push(from);
      } else {
        window.history.back();
      }
      return;
    }

    if (typeof window !== "undefined" && window.history.length > 1) {
      window.history.back();
      return;
    }

    // Direct link fallback
    const effectiveOrgId = ticketOrgId || (ticket?.property as any)?.organization_id;
    if (isOrgAdminUser) {
      router.push('/dashboard');
      return;
    }

    const pId = ticket?.property_id;
    if (!pId) {
      router.push("/");
      return;
    }

    if (userRole === "admin") {
      router.push(`/property/${pId}/dashboard?tab=requests`);
    } else if (userRole === "mst") {
      router.push(`/property/${pId}/mst?tab=requests`);
    } else if (userRole === "staff") {
      router.push(`/property/${pId}/staff?tab=requests`);
    } else {
      router.push(`/property/${pId}/tenant?tab=requests`);
    }
  };

  if (loading || isDeleting)
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-slate-900"></div>
      </div>
    );

  if (fetchError)
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 bg-slate-50 p-8 text-center">
        <div className="w-14 h-14 rounded-full bg-red-100 flex items-center justify-center">
          <AlertCircle className="w-7 h-7 text-red-500" />
        </div>
        <div>
          <p className="font-bold text-slate-800 mb-1">Failed to load ticket</p>
          <p className="text-xs text-slate-400 font-mono break-all max-w-sm">
            {fetchError}
          </p>
        </div>
        <button
          onClick={() => {
            setFetchError(null);
            setLoading(true);
            fetchTicketDetails();
          }}
          className="px-5 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-700 transition-colors"
        >
          Retry
        </button>
      </div>
    );

  if (!ticket)
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-500 font-bold">
        Ticket not found
      </div>
    );

  const isAssignedToMe = userId === ticket?.assigned_to;
  const isOwner = userId === ticket?.raised_by;
  const canManage = userRole === "admin" || isOrgAdminUser;
  const canWork =
    (userRole === "staff" || userRole === "mst") && isAssignedToMe;
  const isSpecializedStaff =
    userRole === "staff" &&
    (userSkills.includes("soft_service") ||
      userSkills.includes("technical") ||
      userSkills.includes("bms"));
  const canEditContent = isOwner || canManage;
  const canDelete =
    (isOwner && (userRole === "mst" || userRole === "staff")) || canManage;
  const canManagePhotos =
    canManage ||
    userRole === "mst" ||
    userRole === "staff" ||
    (userRole === "tenant" && isOwner);
  const isDark = theme === "dark";

  return (
    <div
      className={`min-h-screen ${isDark ? "bg-[#0f1419] text-white" : "bg-white text-slate-900"} font-inter pb-12 transition-colors duration-300`}
    >
      {/* Toast Notification */}
      <AnimatePresence>
        <Toast
          message={notification?.message || ""}
          type={notification?.type === "success" ? "success" : "error"}
          visible={!!notification}
          onClose={() => setNotification(null)}
        />
      </AnimatePresence>

      {/* Header */}
      <div
        className={`${isDark ? "bg-[#161b22] border-[#21262d]" : "bg-white border-slate-200"} border-b sticky top-0 z-30 shadow-xl backdrop-blur-md bg-opacity-80`}
      >
        <div className="max-w-5xl mx-auto px-4 lg:px-8 py-4">
          <div className="flex flex-col gap-4">
            {/* Top Row: Back & Actions */}
            <div className="flex items-center justify-between gap-4">
              <button
                onClick={handleBack}
                className={`p-2 -ml-2 ${isDark ? "hover:bg-[#21262d] text-slate-500 hover:text-white" : "hover:bg-slate-100 text-slate-400 hover:text-slate-900"} rounded-lg transition-all flex-shrink-0`}
              >
                <ArrowLeft className="w-5 h-5" />
              </button>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowMobileChat(true)}
                  className={`lg:hidden p-2 rounded-lg transition-all ${isDark ? "hover:bg-[#21262d] text-slate-500 hover:text-primary" : "hover:bg-primary/10 text-primary-light hover:text-primary"} relative`}
                  title="Open Chat"
                >
                  <MessageSquare className="w-4 h-4" />
                  {comments.length > 0 && (
                    <span className="absolute top-1 right-1 w-2.5 h-2.5 bg-rose-500 rounded-full border-2 border-white dark:border-[#161b22]" />
                  )}
                </button>
              </div>
            </div>

            {/* Middle Row: Badges */}
            <div className="flex flex-wrap items-center gap-2">
              {(ticket as any).property?.name && (
                <span
                  className={`inline-flex items-center text-[10px] font-bold ${isDark ? "text-primary bg-primary/10 border-primary/20" : "text-primary bg-primary/10 border-primary-light/20"} px-3 py-0 rounded border uppercase tracking-widest leading-none h-6`}
                >
                  {(ticket as any).property.name}
                </span>
              )}
              <span
                className={`inline-flex items-center font-mono text-[10px] font-bold ${isDark ? "text-slate-500 bg-[#21262d] border-[#30363d]" : "text-slate-500 bg-slate-100 border-slate-200"} px-3 py-0 rounded border leading-none h-6`}
              >
                {ticket.ticket_number}
              </span>
              {(ticket as any).category &&
                typeof (ticket as any).category === "string" ? (
                <span
                  className={`inline-flex items-center px-3 py-0 ${isDark ? "bg-info/10 border-info/20 text-info" : "bg-info/10 border-info/20 text-info"} border rounded text-[10px] font-bold uppercase tracking-widest leading-none h-6`}
                >
                  {((ticket as any).category as string).replace(/_/g, " ")}
                </span>
              ) : (
                ticket.category?.name && (
                  <span
                    className={`inline-flex items-center px-3 py-0 ${isDark ? "bg-info/10 border-info/20 text-info" : "bg-info/10 border-info/20 text-info"} border rounded text-[10px] font-bold uppercase tracking-widest leading-none h-6`}
                  >
                    {ticket.category.name}
                  </span>
                )
              )}
              <span
                className={`inline-flex items-center px-3 py-0 rounded border text-[10px] font-bold uppercase tracking-widest leading-none h-6 ${ticket.priority === "urgent"
                    ? isDark
                      ? "bg-error/10 border-error/20 text-error"
                      : "bg-error/5 border-error/20 text-error"
                    : ticket.priority === "high"
                      ? isDark
                        ? "bg-warning/10 border-warning/20 text-warning"
                        : "bg-warning/5 border-warning/20 text-warning"
                      : isDark
                        ? "bg-info/10 border-info/20 text-info"
                        : "bg-info/5 border-info/20 text-info"
                  }`}
              >
                {ticket.priority} Priority
              </span>

              {(ticket.internal || ticket.is_internal) && (
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-0 rounded border text-[10px] font-bold uppercase tracking-widest leading-none h-6 ${
                    isDark
                      ? "bg-slate-700 border-slate-600 text-slate-100"
                      : "bg-slate-800 border-slate-800 text-white"
                  }`}
                >
                  <Lock className="w-3 h-3" />
                  Internal
                </span>
              )}

              {(ticket as any).classification_source === "llm" && (
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-0 ${isDark ? "bg-primary/20 border-primary/30 text-primary-light" : "bg-primary/10 border-primary/20 text-primary"} border rounded text-[10px] font-bold uppercase tracking-widest leading-none h-6 animate-pulse`}
                >
                  <Sparkles className="w-3 h-3" />
                  AI-Assisted
                </span>
              )}

              {materialRequests.length > 0 && (
                <div
                  role="button"
                  onClick={() => document.getElementById('section-materials')?.scrollIntoView({ behavior: 'smooth' })}
                  className={`inline-flex items-center gap-1.5 px-3 py-0 ${isDark ? "bg-amber-500/20 border-amber-500/30 text-amber-400" : "bg-amber-50 border-amber-200 text-amber-600"} border rounded text-[10px] font-bold uppercase tracking-widest hover:scale-105 transition-all h-6 leading-none cursor-pointer shadow-none`}
                >
                  <ShoppingBag className="w-3 h-3" />
                  {materialRequests.length} Material Request{materialRequests.length > 1 ? 's' : ''}
                </div>
              )}
            </div>

            {/* Bottom Row: Title & Status */}
            <div className="space-y-5">
              {/* Owner 2026-11-20: the AI's "Critical Risk" banner is not shown on the ticket page any more. */}
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0">
                  <h1
                    className={`text-xl sm:text-2xl font-black ${isDark ? "text-white" : "text-slate-900"} leading-tight`}
                  >
                    {ticket.title}
                  </h1>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  <button
                    onClick={() => setShareOpen(true)}
                    className={`p-2 rounded-lg transition-all ${isDark ? "hover:bg-[#21262d] text-slate-500 hover:text-blue-400" : "hover:bg-blue-50 text-slate-400 hover:text-blue-600"}`}
                    title="Share Ticket"
                  >
                    <Share2 className="w-4 h-4" />
                  </button>
                  {canEditContent && (
                    <button
                      onClick={() => {
                        setEditTitle(ticket.title);
                        setEditDescription(ticket.description);
                        setIsEditing(true);
                      }}
                      className={`p-2 rounded-lg transition-all ${isDark ? "hover:bg-[#21262d] text-slate-500 hover:text-white" : "hover:bg-slate-100 text-slate-400 hover:text-slate-600"}`}
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                  )}
                  {canDelete && (
                    <button
                      onClick={handleDelete}
                      disabled={isDeleting}
                      className={`p-2 rounded-lg transition-all ${isDark ? "hover:bg-[#21262d] text-rose-500/50 hover:text-rose-500" : "hover:bg-rose-50 text-rose-400 hover:text-rose-600"}`}
                    >
                      {isDeleting ? (
                        <RefreshCw className="w-4 h-4 animate-spin" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                    </button>
                  )}
                </div>
              </div>

              {/* Sleek AI Classification Details in Header. Who sorted the ticket decides what is shown: the AI's own
                  rating ("72% (Medium)") only when the AI sorted it; never an invented reason (owner 2026-11-15). */}
              {(() => {
                const source = ticket.classification_source;
                const score = typeof ticket.confidence_score === "number" ? ticket.confidence_score : null;
                const reasoning = (ticket as Ticket & { llm_reasoning?: string | null }).llm_reasoning;
                const label = source === "llm" ? "AI classification:" : source === "rule" || source === "manual" ? "Classification:" : "AI Classification:";
                const badge = source === "rule" ? "Sorted by keyword rules"
                  : source === "manual" ? "Set by a person"
                    : score !== null ? confidenceLabel(score) : null;
                const why = reasoning ? reasoning
                  : source === "rule" ? "Sorted by keyword rules, because the AI was not available."
                    : source === "manual" ? "The category was set by a person."
                      : "No reason was recorded.";
                return (
                  <div
                    className={`flex items-start gap-2.5 px-4 py-2.5 rounded-2xl border text-xs leading-relaxed ${isDark
                        ? "bg-indigo-950/30 border-indigo-900/40 text-indigo-200"
                        : "bg-indigo-50/70 border-indigo-100/80 text-indigo-900 shadow-sm"
                      }`}
                  >
                    <Brain className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="font-black text-indigo-500 text-[10px] uppercase tracking-wider">
                          {label}
                        </span>
                        <span className="font-bold text-slate-800 dark:text-slate-200">
                          {ticket.category?.name || ticket.category?.code || (ticket as any)?.department || "General Issue"}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          {/* Owner 2026-11-20: the technical team is shown as "Multi-skill technician (MST)". */}
                          {ticket.skill_group?.code === "it"
                            ? "IT team"
                            : !ticket.skill_group?.name || ticket.skill_group.code === "technical"
                            ? "Multi-skill technician (MST)"
                            : `(${ticket.skill_group?.name} Skill Group)`}
                        </span>
                        {badge && (
                          <span className="px-1.5 py-0.2 rounded text-[10px] font-bold tracking-wide tabular-nums bg-indigo-500/10 text-indigo-500 border border-indigo-500/20">
                            {badge}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300 font-medium mt-0.5">
                        <span className="font-bold text-slate-700 dark:text-slate-200">Why this category: </span>
                        {why}
                      </p>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
          {/* Owner 2026-11-20: a little space so the status pill does not touch the classification box above it. */}
          <div className="text-right mt-3">
            <div
              className={`text-[10px] font-black uppercase tracking-widest mb-1.5 px-4 py-1.5 rounded-full border inline-block ${ticket.status === "closed" || ticket.status === "resolved"
                  ? isDark
                    ? "bg-success/10 border-success/20 text-success"
                    : "bg-success/5 border-success/20 text-success"
                  : ticket.status === "pending_validation"
                    ? isDark
                      ? "bg-violet-900/30 border-violet-700/40 text-violet-300"
                      : "bg-violet-50 border-violet-200 text-violet-700"
                    : ticket.status === "in_progress"
                      ? isDark
                        ? "bg-info/10 border-info/20 text-info"
                        : "bg-info/5 border-info/20 text-info"
                      : ticket.status === "assigned"
                        ? isDark
                          ? "bg-primary/10 border-primary/20 text-primary-light"
                          : "bg-primary/5 border-primary/20 text-primary"
                        : isDark
                          ? "bg-[#21262d] border-[#30363d] text-slate-400"
                          : "bg-slate-100 border-slate-200 text-slate-500"
                }`}
            >
              {ticket.status === "closed" || ticket.status === "resolved"
                ? "DONE"
                : ticket.status === "pending_validation"
                  ? "WAITING FOR CHECK"
                  : ticket.status.replace("_", " ")}
            </div>
            {ticket.sla_deadline && !["resolved", "closed", "completed"].includes(ticket.status) && (
              <div className="flex items-center justify-end mt-1">
                {ticket.sla_breached ? (
                  <div className="flex flex-col items-end gap-0.5">
                    <div className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-500 border border-rose-600 rounded-lg animate-pulse">
                      <AlertTriangle className="w-3 h-3 text-white" />
                      <span className="text-[10px] font-black text-white uppercase tracking-widest">
                        Service Level Agreement Breached
                      </span>
                    </div>
                    <span
                      className={`text-[10px] font-bold ${isDark ? "text-rose-400" : "text-rose-500"}`}
                    >
                      {(() => {
                        const breachTime = parseDate(
                          ticket.sla_deadline,
                        )?.getTime() || 0;
                        const diff = Date.now() - breachTime;
                        const hrs = Math.floor(diff / 3600000);
                        const mins = Math.floor((diff % 3600000) / 60000);
                        return hrs > 0
                          ? `${hrs}h ${mins}m overdue`
                          : `${mins}m overdue`;
                      })()}
                    </span>
                  </div>
                ) : (
                  <div
                    className={`flex items-center gap-1 text-xs font-bold ${isDark ? "text-slate-500" : "text-slate-400"}`}
                  >
                    <Clock className="w-3 h-3" />
                    {`Due ${parseDate(ticket.sla_deadline)?.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`}
                  </div>
                )}
              </div>
            )}
          </div>



          {/* Action Bar */}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-3 pt-2">
            {/* MST Actions */}
            {/* Claim button: Only show if NOT assigned to anyone */}
            {userRole === "staff" &&
              (ticket.status === "open" || ticket.status === "waitlist") &&
              !ticket.assigned_to && (
                <button
                  onClick={() => handleClaim()}
                  className="flex items-center justify-center gap-2 px-3 py-3 bg-primary text-white rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-primary-dark transition-all shadow-lg shadow-primary/20 col-span-2 sm:col-span-1"
                >
                  <User className="w-4 h-4" /> Claim Request
                </button>
              )}
            {/* Start Work button: Show if assigned to me and awaiting start */}
            {isAssignedToMe &&
              ["assigned", "open", "waitlist"].includes(ticket.status) && (
                <button
                  onClick={() => handleStatusChange("in_progress")}
                  className="flex items-center justify-center gap-2 px-3 py-3 bg-white text-black rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-slate-200 transition-all border border-slate-200 col-span-2 sm:col-span-1"
                >
                  <PlayCircle className="w-4 h-4" /> Start Work
                </button>
              )}
            {/* New Reassign button for MST - and Staff/Resolvers too if needed, but user specifically asked for MST */}
            {(userRole === "mst" || userRole === "staff") && (
              <button
                onClick={openReassignModal}
                className={`flex items-center justify-center gap-2 px-3 py-3 ${isDark ? "bg-[#21262d] border-[#30363d] text-slate-300 hover:bg-[#30363d]" : "bg-slate-100 border-slate-100 text-slate-600 hover:bg-slate-200"} border rounded-xl text-[10px] font-black uppercase tracking-widest transition-all`}
              >
                <User className="w-4 h-4" /> Reassign
              </button>
            )}
            {/* Complete Task button: ONLY show if work is IN PROGRESS */}
            {isAssignedToMe && ticket.status === "in_progress" && (
              <button
                onClick={handleComplete}
                className="flex items-center justify-center gap-2 px-3 py-3 bg-primary text-white rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-primary-dark transition-all shadow-lg col-span-2 sm:col-span-1"
              >
                <CheckCircle2 className="w-4 h-4" /> Complete Task
              </button>
            )}

            {/* Log Asset Work: scan the asset QR, write what was fixed — same gate as Complete Task */}
            {isAssignedToMe && ticket.status === "in_progress" && (
              <button
                onClick={() => setShowLogAssetWork(true)}
                className={`flex items-center justify-center gap-2 px-3 py-3 ${isDark ? "bg-[#21262d] border-[#30363d] text-slate-300 hover:bg-[#30363d]" : "bg-slate-100 border-slate-100 text-slate-600 hover:bg-slate-200"} border rounded-xl text-[10px] font-black uppercase tracking-widest transition-all col-span-2 sm:col-span-1`}
              >
                <QrCode className="w-4 h-4" /> Log Asset Work
              </button>
            )}

            {/* Tenant Validation — shown when ticket is pending client approval */}
            {userRole === "tenant" &&
              ticket.status === "pending_validation" && (
                <>
                  <div
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold ${isDark ? "bg-violet-900/30 text-violet-300 border border-violet-700/40" : "bg-violet-50 text-violet-700 border border-violet-200"}`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Awaiting your approval
                  </div>
                  <button
                    onClick={() => handleValidate(true)}
                    className="flex items-center gap-2 px-4 py-2 bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl text-xs font-black uppercase tracking-widest transition-all shadow-lg shadow-emerald-500/20"
                  >
                    <CheckCircle2 className="w-4 h-4" /> Looks Good
                  </button>
                  <button
                    onClick={() => {
                      setRejectNote("");
                      setShowRejectModal(true);
                    }}
                    className={`flex items-center gap-2 px-4 py-2 ${isDark ? "bg-[#21262d] border-[#30363d] text-rose-400 hover:bg-rose-900/20" : "bg-red-50 border-red-200 text-red-600 hover:bg-red-100"} border rounded-xl text-xs font-black uppercase tracking-widest transition-all`}
                  >
                    <XCircle className="w-4 h-4" /> Not Resolved
                  </button>
                </>
              )}

            {/* Admin Actions */}
            {canManage && (
              <>
                <button
                  onClick={openReassignModal}
                  className={`flex items-center justify-center gap-2 px-3 py-3 ${isDark ? "bg-[#21262d] border-[#30363d] text-slate-300 hover:bg-[#30363d]" : "bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200"} border rounded-xl text-[10px] font-black uppercase tracking-widest transition-all`}
                >
                  <User className="w-4 h-4" /> Reassign
                </button>
                {ticket.status !== "closed" && (
                  <button
                    onClick={() => handleStatusChange("closed")}
                    className="flex items-center justify-center gap-2 px-3 py-3 bg-error/10 border border-error/20 text-error rounded-xl text-[10px] font-black uppercase tracking-widest hover:bg-error/20 transition-all"
                  >
                    <XCircle className="w-4 h-4" /> Force Close
                  </button>
                )}
                <button
                  onClick={() =>
                    router.push(`/property/${ticket.property_id}/flow-map`)
                  }
                  className={`flex items-center justify-center gap-2 px-3 py-3 ${isDark ? "bg-primary/10 border-primary/20 text-primary hover:bg-primary/20" : "bg-primary/5 border-primary/20 text-primary hover:bg-primary/10"} border rounded-xl text-[10px] font-black uppercase tracking-widest transition-all`}
                >
                  <Activity className="w-4 h-4" /> Flow Map
                </button>
              </>
            )}

            {/* Material Request & Tag Procurement Buttons — available for all accounts except tenants */}
            {userRole !== "tenant" && (
              <>
                <button
                  onClick={() => setShowMaterialModal(true)}
                  className={`flex items-center justify-center gap-2 px-3 py-3 ${isDark ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-500 hover:bg-emerald-500/20" : "bg-emerald-50 border-emerald-200 text-emerald-600 hover:bg-emerald-100"} border rounded-xl text-[10px] font-black uppercase tracking-widest transition-all`}
                >
                  <PackagePlus className="w-4 h-4" /> Material Request
                </button>

                <button
                  onClick={() => {
                    setVendorNoteInput((ticket as any)?.vendor_procurement_note || "");
                    setShowTagVendorModal(true);
                  }}
                  className={`flex items-center justify-center gap-2 px-3 py-3 ${(ticket as any)?.needs_vendor_procurement ? (isDark ? "bg-amber-500/20 border-amber-500/30 text-amber-400" : "bg-amber-100 border-amber-300 text-amber-800") : (isDark ? "bg-amber-500/10 border-amber-500/20 text-amber-400 hover:bg-amber-500/20" : "bg-amber-50 border-amber-200 text-amber-600 hover:bg-amber-100")} border rounded-xl text-[10px] font-black uppercase tracking-widest transition-all`}
                >
                  <ShoppingBag className="w-4 h-4" />
                  {(ticket as any)?.needs_vendor_procurement ? "Edit Vendor Request" : "Tag Procurement (Vendor Needed)"}
                </button>
              </>
            )}
          </div>

          {/* Quick Navigation Bar */}
          <div className="flex items-center gap-6 mt-4 pb-2 overflow-x-auto no-scrollbar border-t border-slate-100 dark:border-[#21262d] pt-4">
            <button
              onClick={() =>
                document
                  .getElementById("section-details")
                  ?.scrollIntoView({ behavior: "smooth", block: "center" })
              }
              className={`flex items-center gap-2 text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500 hover:text-primary" : "text-slate-400 hover:text-primary"} transition-colors whitespace-nowrap`}
            >
              <Paperclip className="w-3.5 h-3.5" /> Details
            </button>
            <button
              onClick={() =>
                document
                  .getElementById("section-photos")
                  ?.scrollIntoView({ behavior: "smooth", block: "center" })
              }
              className={`flex items-center gap-2 text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500 hover:text-primary" : "text-slate-400 hover:text-primary"} transition-colors whitespace-nowrap`}
            >
              <Camera className="w-3.5 h-3.5" /> Photos
            </button>
            {materialRequests.length > 0 && (
              <button
                onClick={() =>
                  document
                    .getElementById("section-materials")
                    ?.scrollIntoView({ behavior: "smooth", block: "center" })
                }
                className={`flex items-center gap-2 text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500 hover:text-primary" : "text-slate-400 hover:text-primary"} transition-colors whitespace-nowrap`}
              >
                <ShoppingBag className="w-3.5 h-3.5" /> Materials
              </button>
            )}
            <button
              onClick={() =>
                document
                  .getElementById("section-timeline")
                  ?.scrollIntoView({ behavior: "smooth", block: "center" })
              }
              className={`flex items-center gap-2 text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500 hover:text-primary" : "text-slate-400 hover:text-primary"} transition-colors whitespace-nowrap`}
            >
              <History className="w-3.5 h-3.5" /> Timeline
            </button>
          </div>
        </div>
      </div>

      <div className="max-w-5xl mx-auto px-4 lg:px-8 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* LEFT COLUMN: Context & Details */}
          <div className="lg:col-span-2 space-y-8">
            {/* Vendor Procurement Status Banner */}
            {Boolean((ticket as any)?.needs_vendor_procurement) && (
              <div
                className={`p-6 rounded-3xl border shadow-sm transition-all ${(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                    ? isDark
                      ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                      : "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : isDark
                      ? "bg-amber-500/10 border-amber-500/30 text-amber-300"
                      : "bg-amber-50 border-amber-200 text-amber-900"
                  }`}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div
                      className={`p-2.5 rounded-2xl ${(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                          ? "bg-emerald-500 text-white"
                          : "bg-amber-500 text-white"
                        } shadow-md`}
                    >
                      <ShoppingBag className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="font-extrabold text-sm uppercase tracking-wider">
                          {(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                            ? "✓ Vendor Arranged by Procurement"
                            : "⏳ Vendor Arrangement Requested"}
                        </h4>
                      </div>
                      <p className="text-xs mt-1.5 opacity-90 leading-relaxed font-medium">
                        {(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                          ? (ticket as any)?.vendor_arranged_details || "Procurement team has arranged an external vendor for this ticket."
                          : (ticket as any)?.vendor_procurement_note || "Tagged for Procurement to arrange an external service vendor."}
                      </p>
                    </div>
                  </div>
                  <span className={`px-2.5 py-1 text-[10px] font-black uppercase tracking-widest rounded-lg border ${(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                      ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-600 dark:text-emerald-300"
                      : "bg-amber-500/20 border-amber-500/40 text-amber-600 dark:text-amber-300"
                    }`}>
                    {(ticket as any)?.vendor_procurement_status === "vendor_arranged" ? "Arranged" : "Pending Vendor"}
                  </span>
                </div>
              </div>
            )}

            {/* SLA Paused Banner */}
            {Boolean((ticket as any)?.sla_paused) && (
              <div
                className={`p-6 rounded-3xl border shadow-sm transition-all ${
                  isDark
                    ? "bg-amber-950/20 border-amber-800/40 text-amber-200"
                    : "bg-amber-50/80 border-amber-200 text-amber-900"
                }`}
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <div className="p-2.5 rounded-2xl bg-amber-500 text-white shrink-0">
                      <PauseCircle className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-extrabold text-sm uppercase tracking-wider">
                        ⏸️ SLA Timer Paused {(ticket as any)?.sla_pause_reason ? `— ${(ticket as any)?.sla_pause_reason}` : ""}
                      </h4>
                      <p className="text-xs mt-1 opacity-90 leading-relaxed font-medium">
                        Target SLA deadline will automatically extend when materials are delivered or vendor is arranged.
                      </p>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 text-[10px] font-black uppercase tracking-widest rounded-lg border bg-amber-500/20 border-amber-500/40 text-amber-600 dark:text-amber-300 whitespace-nowrap">
                    Paused
                  </span>
                </div>
              </div>
            )}

            {/* Request Description */}
            <div
              id="section-details"
              className={`${isDark ? "bg-[#161b22] border-[#21262d]" : "bg-white border-slate-100"} p-6 rounded-3xl border shadow-sm`}
            >
              <h3
                className={`text-sm font-black ${isDark ? "text-white" : "text-slate-900"} mb-4 flex items-center gap-2`}
              >
                <Paperclip className="w-4 h-4 text-primary" />
                Description
              </h3>
              <p
                className={`${isDark ? "text-slate-300" : "text-slate-600"} text-sm leading-relaxed whitespace-pre-wrap`}
              >
                {ticket.description || "No description provided."}
              </p>
            </div>

            {/* SLA Breach Breakdown Card */}
            <SLABreachDetailsCard ticket={ticket} />


            {/* 1. Context Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Requestor Card */}
              <div
                className={`${isDark ? "bg-[#161b22] border-[#21262d]" : "bg-white border-slate-100"} p-5 rounded-2xl border shadow-sm relative overflow-hidden group`}
              >
                <div className="absolute top-0 right-0 w-24 h-24 bg-info/5 rounded-full -mr-12 -mt-12 group-hover:bg-info/10 transition-all" />
                <h3
                  className={`text-[10px] font-black ${isDark ? "text-slate-500" : "text-slate-400"} uppercase tracking-widest mb-4 flex items-center gap-2 relative z-10`}
                >
                  <User className="w-3 h-3" /> Who Raised
                </h3>
                <div className="flex items-center gap-3 relative z-10">
                  <div className="w-10 h-10 bg-info rounded-xl flex items-center justify-center text-white font-bold shadow-lg">
                    {ticket.creator?.full_name?.[0] || "U"}
                  </div>
                  <div>
                    <p
                      className={`font-bold ${isDark ? "text-white" : "text-slate-900"} text-sm leading-tight`}
                    >
                      {ticket.creator?.full_name || "Unknown User"}
                    </p>
                    <div className="flex items-center gap-2 mt-0.5">
                      {creatorRole && (
                        <span
                          className={`px-3 py-1 ${isDark ? "bg-info/10 text-info" : "bg-info/5 text-info"} text-[9px] font-black uppercase tracking-wider rounded`}
                        >
                          {creatorRole}
                        </span>
                      )}
                      <span
                        className={`text-[10px] ${isDark ? "text-slate-500" : "text-slate-400"} font-medium whitespace-nowrap`}
                      >
                        Raised{" "}
                        {parseDate(ticket.created_at)?.toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                </div>
                <div
                  className={`mt-4 pt-4 border-t ${isDark ? "border-[#30363d]" : "border-slate-50"} relative z-10`}
                >
                  <div className="flex items-center gap-4">
                    <div className="flex flex-col">
                      <span
                        className={`text-[9px] font-black ${isDark ? "text-slate-500" : "text-slate-400"} uppercase tracking-widest`}
                      >
                        Floor
                      </span>
                      <span
                        className={`text-sm font-bold ${isDark ? "text-slate-300" : "text-slate-600"}`}
                      >
                        {ticket.floor_number === 0
                          ? "Ground Floor"
                          : ticket.floor_number === -1
                            ? "Basement"
                            : ticket.floor_number
                              ? `Level ${ticket.floor_number}`
                              : "-"}
                      </span>
                    </div>
                    <div
                      className={`w-px h-6 ${isDark ? "bg-[#30363d]" : "bg-slate-100"}`}
                    />
                    <div className="flex flex-col">
                      <span
                        className={`text-[9px] font-black ${isDark ? "text-slate-500" : "text-slate-400"} uppercase tracking-widest`}
                      >
                        Location
                      </span>
                      <span
                        className={`text-sm font-bold ${isDark ? "text-slate-300" : "text-slate-600"}`}
                      >
                        {ticket.location || "General Area"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Resolver Card */}
              <div
                className={`${isDark ? "bg-[#161b22] border-[#21262d]" : "bg-white border-slate-100"} p-5 rounded-2xl border shadow-sm relative overflow-hidden group`}
              >
                <div className="absolute top-0 right-0 w-24 h-24 bg-primary/5 rounded-full -mr-12 -mt-12 group-hover:bg-primary/10 transition-all" />
                <h3
                  className={`text-[10px] font-black ${isDark ? "text-slate-500" : "text-slate-400"} uppercase tracking-widest mb-4 flex items-center gap-2 relative z-10`}
                >
                  <ShieldAlert className="w-3 h-3" /> Who Is Servicing
                </h3>
                {ticket.assignee ? (
                  <div className="flex items-center gap-3 relative z-10">
                    <div className="w-10 h-10 bg-primary rounded-xl flex items-center justify-center text-white font-bold shadow-lg">
                      {ticket.assignee.full_name[0]}
                    </div>
                    <div>
                      <p
                        className={`font-bold ${isDark ? "text-white" : "text-slate-900"} text-sm leading-tight`}
                      >
                        {ticket.assignee.full_name}
                      </p>
                      <div className="flex items-center gap-2 mt-0.5">
                        {assigneeRole && (
                          <span
                            className={`px-1.5 py-0.5 ${isDark ? "bg-primary/10 text-primary-light" : "bg-primary/5 text-primary"} text-[9px] font-black uppercase tracking-wider rounded`}
                          >
                            {assigneeRole}
                          </span>
                        )}
                        <span
                          className={`text-[10px] ${isDark ? "text-slate-500" : "text-slate-400"} font-medium uppercase tracking-tighter`}
                        >
                          Assigned{" "}
                          {ticket.assigned_at ? parseDate(ticket.assigned_at)?.toLocaleDateString() : "Pending"}
                        </span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    className={`flex items-center justify-center h-16 ${isDark ? "bg-[#0d1117] border-[#30363d]" : "bg-slate-50 border-slate-200"} rounded-xl border border-dashed relative z-10`}
                  >
                    <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest italic">
                      Awaiting Assignment
                    </p>
                  </div>
                )}
                {ticket.assignee && (
                  <div
                    className={`mt-4 pt-4 border-t ${isDark ? "border-[#30363d]" : "border-slate-50"} relative z-10`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`text-[9px] font-black ${isDark ? "text-slate-500" : "text-slate-400"} uppercase tracking-widest`}
                      >
                        Resolver ID
                      </span>
                      <span
                        className={`text-[10px] font-bold ${isDark ? "text-primary bg-primary/10 border-primary/20" : "text-primary bg-primary/10 border-primary-light"}`}
                      >
                        RSLV-{ticket.assigned_to?.slice(0, 4).toUpperCase()}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>


            {/* 2. Before / After Photos */}
            <div
              id="section-photos"
              className={`${isDark ? "bg-[#161b22] border-[#21262d]" : "bg-white border-slate-100"} p-6 rounded-3xl border shadow-sm`}
            >
              <h3
                className={`text-sm font-black ${isDark ? "text-white" : "text-slate-900"} mb-6 flex items-center gap-2`}
              >
                <Camera className="w-4 h-4 text-primary" />
                Site Documentation
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-8 sm:gap-4">
                {/* Before Photo */}
                <div className="space-y-3">
                  <div
                    className={`text-[10px] sm:text-xs font-black ${isDark ? "text-slate-500" : "text-slate-400"} uppercase tracking-widest flex items-center justify-between gap-4 flex-wrap`}
                  >
                    <span className="whitespace-nowrap">Before Work</span>
                    {(ticket.photo_before_url || ticket.video_before_url) && canManagePhotos && (
                      <span className="text-[9px] sm:text-[10px] text-primary/60 italic font-medium whitespace-nowrap">
                        Click to change
                      </span>
                    )}
                  </div>
                  {ticket.photo_before_url || ticket.video_before_url ? (
                    <div
                      className={`relative aspect-video rounded-xl overflow-hidden ${isDark ? "bg-[#0d1117] border-[#30363d]" : "bg-slate-50 border-slate-100"} border group`}
                    >
                      {ticket.video_before_url ? (
                        <>
                          {/* Video poster — tap to open VideoPreviewModal */}
                          <div
                            className="absolute inset-0 bg-black flex items-center justify-center cursor-pointer"
                            onClick={() => {
                              setPreviewVideoUrl(ticket.video_before_url!);
                              setPreviewVideoTitle("Before Work — Video");
                            }}
                          >
                            <div className="flex flex-col items-center gap-2">
                              <div className="w-16 h-16 rounded-full bg-white/20 backdrop-blur-sm border border-white/30 flex items-center justify-center hover:bg-white/30 transition-colors">
                                <PlayCircle className="w-8 h-8 text-white" />
                              </div>
                              <span className="text-white/60 text-[9px] font-bold uppercase tracking-widest">
                                Tap to play
                              </span>
                            </div>
                            <span className="absolute top-2 left-3 text-white/50 text-[9px] font-bold uppercase tracking-widest bg-black/50 px-2 py-0.5 rounded">
                              Video
                            </span>
                          </div>
                          {/* Upload controls — appear on hover */}
                          {canManagePhotos && (
                            <div className="absolute bottom-3 left-0 right-0 flex justify-center opacity-0 group-hover:opacity-100 transition-opacity z-10">
                              <div className="flex items-center gap-3">
                                <label
                                  className={`flex items-center justify-center w-12 h-12 ${isDark ? "bg-[#21262d]" : "bg-black/60 backdrop-blur-md"} rounded-xl cursor-pointer hover:bg-primary text-white transition-all shadow-lg`}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <Paperclip className="w-4 h-4" />
                                  <input
                                    type="file"
                                    accept="image/*,video/*"
                                    className="hidden"
                                    onChange={(e) =>
                                      handleFileUpload(e, "before")
                                    }
                                  />
                                </label>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openCamera("before");
                                  }}
                                  className={`flex items-center justify-center w-12 h-12 ${isDark ? "bg-[#21262d]" : "bg-black/60 backdrop-blur-md"} rounded-xl hover:bg-primary text-white transition-all shadow-lg`}
                                >
                                  <Camera className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeletePhoto("before");
                                  }}
                                  className={`flex items-center justify-center w-12 h-12 ${isDark ? "bg-rose-500/20" : "bg-rose-500/20 backdrop-blur-md"} rounded-xl hover:bg-rose-600 text-white transition-all shadow-lg`}
                                  title="Delete Video"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          <img
                            src={ticket.photo_before_url}
                            alt="Before"
                            className="w-full h-full object-cover cursor-zoom-in select-none"
                            onClick={() =>
                              ticket.photo_before_url &&
                              setLightboxUrl(ticket.photo_before_url)
                            }
                            onMouseDown={() =>
                              ticket.photo_before_url &&
                              startPeek(ticket.photo_before_url)
                            }
                            onMouseUp={endPeek}
                            onMouseLeave={endPeek}
                            onTouchStart={() =>
                              ticket.photo_before_url &&
                              startPeek(ticket.photo_before_url)
                            }
                            onTouchEnd={endPeek}
                            onContextMenu={(e) => e.preventDefault()}
                            draggable={false}
                          />
                          <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity gap-3">
                            <button
                              onClick={() =>
                                ticket.photo_before_url &&
                                setLightboxUrl(ticket.photo_before_url)
                              }
                              className={`text-white text-[10px] font-black uppercase tracking-widest px-6 py-3 ${isDark ? "bg-[#161b22]" : "bg-white/10 backdrop-blur-md"} rounded-2xl hover:bg-primary transition-colors shadow-lg`}
                            >
                              View Full
                            </button>
                            {canManagePhotos && (
                              <div className="flex items-center gap-4">
                                <label
                                  className={`flex items-center justify-center w-14 h-14 ${isDark ? "bg-[#21262d]" : "bg-white/20 backdrop-blur-md"} rounded-2xl cursor-pointer hover:bg-primary text-white transition-all shadow-lg`}
                                >
                                  <Paperclip className="w-5 h-5" />
                                  <input
                                    type="file"
                                    accept="image/*,video/*"
                                    className="hidden"
                                    onChange={(e) =>
                                      handleFileUpload(e, "before")
                                    }
                                  />
                                </label>
                                <button
                                  onClick={() => openCamera("before")}
                                  className={`flex items-center justify-center w-14 h-14 ${isDark ? "bg-[#21262d]" : "bg-white/20 backdrop-blur-md"} rounded-2xl cursor-pointer hover:bg-primary text-white transition-all shadow-lg`}
                                >
                                  <Camera className="w-5 h-5" />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeletePhoto("before");
                                  }}
                                  className={`flex items-center justify-center w-14 h-14 ${isDark ? "bg-rose-500/20" : "bg-rose-500/20 backdrop-blur-md"} rounded-2xl cursor-pointer hover:bg-rose-600 text-white transition-all shadow-lg`}
                                  title="Delete Photo"
                                >
                                  <Trash2 className="w-5 h-5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {/* Timestamp Overlay */}
                      {(() => {
                        const act = activities.find(
                          (a: any) =>
                            a.action === "photo_before_uploaded" ||
                            a.action === "video_before_uploaded" ||
                            (a.action === "photo_upload" &&
                              a.new_value?.includes("before")) ||
                            (a.action === "video_upload" &&
                              a.new_value?.includes("before")),
                        );
                        const ts = act?.old_value || act?.created_at;
                        if (!ts) return null;
                        return (
                          <div
                            className="absolute bottom-2 left-2 px-1.5 py-0.5 bg-black/80 rounded text-[9px] text-white font-bold font-mono border border-white/30 backdrop-blur-sm pointer-events-none z-20 shadow-lg"
                            key="ts-before"
                          >
                            {new Date(ts)
                              .toLocaleString("en-GB", {
                                day: "2-digit",
                                month: "2-digit",
                                year: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                                second: "2-digit",
                                hour12: false,
                              })
                              .replace(",", "")}
                          </div>
                        );
                      })()}
                    </div>
                  ) : (
                    <div
                      className={`flex flex-col items-center justify-center aspect-video rounded-xl border-2 border-dashed ${isDark ? "border-[#30363d] bg-[#0d1117]" : "border-slate-200 bg-slate-50"} transition-all gap-2 p-4`}
                    >
                      <span
                        className={`text-[10px] font-black ${isDark ? "text-slate-600" : "text-slate-400"} uppercase tracking-widest mb-2`}
                      >
                        Add Attachment
                      </span>
                      <div className="flex items-center gap-3">
                        <div className="flex items-center justify-center gap-6">
                          <label
                            className={`cursor-pointer flex flex-col items-center gap-2 group`}
                          >
                            <div
                              className={`w-14 h-14 flex items-center justify-center rounded-2xl ${isDark ? "bg-[#161b22] group-hover:bg-[#21262d] border-[#30363d]" : "bg-white group-hover:bg-slate-50 border-slate-200"} border-2 shadow-sm transition-all group-hover:scale-105`}
                            >
                              <Paperclip
                                className={`w-6 h-6 ${isDark ? "text-slate-500" : "text-slate-400"} group-hover:text-primary transition-colors`}
                              />
                            </div>
                            <span
                              className={`text-[9px] font-bold uppercase tracking-wider ${isDark ? "text-slate-500" : "text-slate-400"} group-hover:text-primary transition-colors`}
                            >
                              Gallery
                            </span>
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              disabled={!canManagePhotos}
                              onChange={(e) => handleFileUpload(e, "before")}
                            />
                          </label>

                          <button
                            onClick={() => openCamera("before")}
                            className={`cursor-pointer flex flex-col items-center gap-2 group`}
                          >
                            <div
                              className={`w-14 h-14 flex items-center justify-center rounded-2xl ${isDark ? "bg-[#161b22] group-hover:bg-[#21262d] border-[#30363d]" : "bg-white group-hover:bg-slate-50 border-slate-200"} border-2 shadow-sm transition-all group-hover:scale-105`}
                            >
                              <Camera
                                className={`w-6 h-6 ${isDark ? "text-slate-500" : "text-slate-400"} group-hover:text-primary transition-colors`}
                              />
                            </div>
                            <span
                              className={`text-[9px] font-bold uppercase tracking-wider ${isDark ? "text-slate-500" : "text-slate-400"} group-hover:text-primary transition-colors`}
                            >
                              Camera
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* After Photo */}
                <div className="space-y-3">
                  <div
                    className={`text-[10px] sm:text-xs font-black ${isDark ? "text-slate-500" : "text-slate-400"} uppercase tracking-widest flex items-center justify-between gap-4 flex-wrap`}
                  >
                    <span className="whitespace-nowrap">After Work</span>
                    {(ticket.photo_after_url || ticket.video_after_url) && canManagePhotos && (
                      <span className="text-[9px] sm:text-[10px] text-emerald-500/60 italic font-medium whitespace-nowrap">
                        Click to change
                      </span>
                    )}
                  </div>
                  {ticket.photo_after_url || ticket.video_after_url ? (
                    <div
                      className={`relative aspect-video rounded-xl overflow-hidden ${isDark ? "bg-[#0d1117] border-[#30363d]" : "bg-slate-50 border-slate-100"} border group`}
                    >
                      {ticket.video_after_url ? (
                        <>
                          {/* Video poster — tap to open VideoPreviewModal */}
                          <div
                            className="absolute inset-0 bg-black flex items-center justify-center cursor-pointer"
                            onClick={() => {
                              setPreviewVideoUrl(ticket.video_after_url!);
                              setPreviewVideoTitle("After Work — Video");
                            }}
                          >
                            <div className="flex flex-col items-center gap-2">
                              <div className="w-16 h-16 rounded-full bg-white/20 backdrop-blur-sm border border-white/30 flex items-center justify-center hover:bg-white/30 transition-colors">
                                <PlayCircle className="w-8 h-8 text-white" />
                              </div>
                              <span className="text-white/60 text-[9px] font-bold uppercase tracking-widest">
                                Tap to play
                              </span>
                            </div>
                            <span className="absolute top-2 left-3 text-white/50 text-[9px] font-bold uppercase tracking-widest bg-black/50 px-2 py-0.5 rounded">
                              Video
                            </span>
                          </div>
                          {/* Upload controls — appear on hover */}
                          {canManagePhotos && (
                            <div className="absolute bottom-3 left-0 right-0 flex justify-center opacity-0 group-hover:opacity-100 transition-opacity z-10">
                              <div className="flex items-center gap-3">
                                <label
                                  className={`flex items-center justify-center w-12 h-12 ${isDark ? "bg-[#21262d]" : "bg-black/60 backdrop-blur-md"} rounded-xl cursor-pointer hover:bg-emerald-500 text-white transition-all shadow-lg`}
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <Paperclip className="w-4 h-4" />
                                  <input
                                    type="file"
                                    accept="image/*,video/*"
                                    className="hidden"
                                    onChange={(e) =>
                                      handleFileUpload(e, "after")
                                    }
                                  />
                                </label>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openCamera("after");
                                  }}
                                  className={`flex items-center justify-center w-12 h-12 ${isDark ? "bg-[#21262d]" : "bg-black/60 backdrop-blur-md"} rounded-xl hover:bg-emerald-500 text-white transition-all shadow-lg`}
                                >
                                  <Camera className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeletePhoto("after");
                                  }}
                                  className={`flex items-center justify-center w-12 h-12 ${isDark ? "bg-rose-500/20" : "bg-rose-500/20 backdrop-blur-md"} rounded-xl hover:bg-rose-600 text-white transition-all shadow-lg`}
                                  title="Delete Video"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          )}
                        </>
                      ) : (
                        <>
                          <img
                            src={ticket.photo_after_url}
                            alt="After"
                            className="w-full h-full object-cover cursor-zoom-in select-none"
                            onClick={() =>
                              ticket.photo_after_url &&
                              setLightboxUrl(ticket.photo_after_url)
                            }
                            onMouseDown={() =>
                              ticket.photo_after_url &&
                              startPeek(ticket.photo_after_url)
                            }
                            onMouseUp={endPeek}
                            onMouseLeave={endPeek}
                            onTouchStart={() =>
                              ticket.photo_after_url &&
                              startPeek(ticket.photo_after_url)
                            }
                            onTouchEnd={endPeek}
                            onContextMenu={(e) => e.preventDefault()}
                            draggable={false}
                          />
                          <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center opacity-100 lg:opacity-0 lg:group-hover:opacity-100 transition-opacity gap-3">
                            <button
                              onClick={() =>
                                ticket.photo_after_url &&
                                setLightboxUrl(ticket.photo_after_url)
                              }
                              className={`text-white text-[10px] font-black uppercase tracking-widest px-6 py-3 ${isDark ? "bg-[#161b22]" : "bg-white/10 backdrop-blur-md"} rounded-2xl hover:bg-emerald-500 transition-colors shadow-lg`}
                            >
                              View Full
                            </button>
                            {canManagePhotos && (
                              <div className="flex items-center gap-4">
                                <label
                                  className={`flex items-center justify-center w-14 h-14 ${isDark ? "bg-[#21262d]" : "bg-white/20 backdrop-blur-md"} rounded-2xl cursor-pointer hover:bg-emerald-500 text-white transition-all shadow-lg`}
                                >
                                  <Paperclip className="w-5 h-5" />
                                  <input
                                    type="file"
                                    accept="image/*,video/*"
                                    className="hidden"
                                    onChange={(e) =>
                                      handleFileUpload(e, "after")
                                    }
                                  />
                                </label>
                                <button
                                  onClick={() => openCamera("after")}
                                  className={`flex items-center justify-center w-14 h-14 ${isDark ? "bg-[#21262d]" : "bg-white/20 backdrop-blur-md"} rounded-2xl cursor-pointer hover:bg-emerald-500 text-white transition-all shadow-lg`}
                                >
                                  <Camera className="w-5 h-5" />
                                </button>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleDeletePhoto("after");
                                  }}
                                  className={`flex items-center justify-center w-14 h-14 ${isDark ? "bg-rose-500/20" : "bg-rose-500/20 backdrop-blur-md"} rounded-2xl cursor-pointer hover:bg-rose-600 text-white transition-all shadow-lg`}
                                  title="Delete Photo"
                                >
                                  <Trash2 className="w-5 h-5" />
                                </button>
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {/* Timestamp Overlay */}
                      {(() => {
                        const act = activities.find(
                          (a: any) =>
                            a.action === "photo_after_uploaded" ||
                            a.action === "video_after_uploaded" ||
                            (a.action === "photo_upload" &&
                              a.new_value?.includes("after")) ||
                            (a.action === "video_upload" &&
                              a.new_value?.includes("after")),
                        );
                        const ts = act?.old_value || act?.created_at;
                        if (!ts) return null;
                        return (
                          <div
                            className="absolute bottom-2 left-2 px-1.5 py-0.5 bg-black/80 rounded text-[9px] text-white font-bold font-mono border border-white/30 backdrop-blur-sm pointer-events-none z-20 shadow-lg"
                            key="ts-after"
                          >
                            {new Date(ts)
                              .toLocaleString("en-GB", {
                                day: "2-digit",
                                month: "2-digit",
                                year: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                                second: "2-digit",
                                hour12: false,
                              })
                              .replace(",", "")}
                          </div>
                        );
                      })()}
                    </div>
                  ) : (
                    <div
                      className={`flex flex-col items-center justify-center aspect-video rounded-xl border-2 border-dashed ${isDark ? "border-[#30363d] bg-[#0d1117]" : "border-slate-200 bg-slate-50"} transition-all gap-2 p-4`}
                    >
                      <span
                        className={`text-[10px] font-black ${isDark ? "text-slate-600" : "text-slate-400"} uppercase tracking-widest mb-2`}
                      >
                        Add Attachment
                      </span>
                      <div className="flex items-center gap-3">
                        <div className="flex items-center justify-center gap-6">
                          <label
                            className={`cursor-pointer flex flex-col items-center gap-2 group`}
                          >
                            <div
                              className={`w-14 h-14 flex items-center justify-center rounded-2xl ${isDark ? "bg-[#161b22] group-hover:bg-[#21262d] border-[#30363d]" : "bg-white group-hover:bg-slate-50 border-slate-200"} border-2 shadow-sm transition-all group-hover:scale-105`}
                            >
                              <Paperclip
                                className={`w-6 h-6 ${isDark ? "text-slate-500" : "text-slate-400"} group-hover:text-emerald-500 transition-colors`}
                              />
                            </div>
                            <span
                              className={`text-[9px] font-bold uppercase tracking-wider ${isDark ? "text-slate-500" : "text-slate-400"} group-hover:text-emerald-500 transition-colors`}
                            >
                              Gallery
                            </span>
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              disabled={!canManagePhotos}
                              onChange={(e) => handleFileUpload(e, "after")}
                            />
                          </label>

                          <button
                            onClick={() => openCamera("after")}
                            className={`cursor-pointer flex flex-col items-center gap-2 group`}
                          >
                            <div
                              className={`w-14 h-14 flex items-center justify-center rounded-2xl ${isDark ? "bg-[#161b22] group-hover:bg-[#21262d] border-[#30363d]" : "bg-white group-hover:bg-slate-50 border-slate-200"} border-2 shadow-sm transition-all group-hover:scale-105`}
                            >
                              <Camera
                                className={`w-6 h-6 ${isDark ? "text-slate-500" : "text-slate-400"} group-hover:text-emerald-500 transition-colors`}
                              />
                            </div>
                            <span
                              className={`text-[9px] font-bold uppercase tracking-wider ${isDark ? "text-slate-500" : "text-slate-400"} group-hover:text-emerald-500 transition-colors`}
                            >
                              Camera
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Attachments — documents / images on the request (anyone who can open it may view and add) */}
            <TicketAttachments ticketId={String(ticketId)} isDark={isDark} />

            {/* Escalation Timeline */}
            {escalationLogs.length > 0 && (
              <div
                className={`${isDark ? "bg-[#161b22] border-red-500/30" : "bg-white border-red-200"} border rounded-3xl p-6 relative overflow-hidden shadow-sm`}
              >
                <div className="absolute top-0 right-0 w-64 h-64 bg-red-500/5 rounded-full blur-3xl -mr-20 -mt-20 pointer-events-none" />

                {/* Header */}
                <div className="flex items-center justify-between gap-3 mb-6 relative z-10 flex-wrap">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-full ${isDark ? "bg-red-500/10 border-red-500/20" : "bg-red-50 border-red-100"} flex items-center justify-center flex-shrink-0 border`}
                    >
                      <AlertTriangle className="w-5 h-5 text-red-500" />
                    </div>
                    <div>
                      <h2
                        className={`text-lg font-semibold ${isDark ? "text-red-400" : "text-red-700"}`}
                      >
                        Urgency Timeline
                      </h2>
                      <p
                        className={`text-xs ${isDark ? "text-gray-400" : "text-gray-500"}`}
                      >
                        {escalationLogs.length} manager check
                        {escalationLogs.length > 1 ? "s" : ""} recorded
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {ticket?.current_escalation_level != null &&
                      ticket.current_escalation_level > 0 && (
                        <div
                          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold ${isDark ? "bg-red-500/15 text-red-300 border border-red-500/20" : "bg-red-50 text-red-700 border border-red-200"}`}
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                          Level {ticket.current_escalation_level} Active
                        </div>
                      )}
                    {ticket?.escalation_paused && (
                      <div
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold ${isDark ? "bg-yellow-500/15 text-yellow-300 border border-yellow-500/20" : "bg-yellow-50 text-yellow-700 border border-yellow-200"}`}
                      >
                        <PauseCircle className="w-3.5 h-3.5" />
                        Paused
                      </div>
                    )}
                  </div>
                </div>

                {/* Timeline entries */}
                <div className="relative pl-5 z-10">
                  <div
                    className={`absolute left-[9px] top-2 bottom-2 w-px ${isDark ? "bg-red-500/20" : "bg-red-200"}`}
                  />
                  <div className="space-y-4">
                    {escalationLogs.map((log) => {
                      const fromInitials = log.from_employee?.full_name
                        ? log.from_employee.full_name
                          .split(" ")
                          .map((n: string) => n[0])
                          .join("")
                          .slice(0, 2)
                          .toUpperCase()
                        : "?";
                      const toInitials = log.to_employee?.full_name
                        ? log.to_employee.full_name
                          .split(" ")
                          .map((n: string) => n[0])
                          .join("")
                          .slice(0, 2)
                          .toUpperCase()
                        : "?";
                      const reasonLabel =
                        log.reason === "timeout"
                          ? "SLA Timeout"
                          : log.reason === "manual"
                            ? "Manual"
                            : log.reason || "Timeout";
                      return (
                        <div key={log.id} className="flex items-start gap-3">
                          <div
                            className={`w-[18px] h-[18px] rounded-full bg-red-500 border-2 ${isDark ? "border-[#161b22]" : "border-white"} flex-shrink-0 mt-1 z-10`}
                          />
                          <div
                            className={`flex-1 ${isDark ? "bg-red-500/5 border-red-500/10" : "bg-red-50 border-red-100"} border rounded-xl p-4`}
                          >
                            {/* Level badges + reason + timestamp */}
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`text-xs font-bold px-2 py-0.5 rounded-md ${isDark ? "bg-gray-800 text-gray-400 border border-gray-700" : "bg-gray-100 text-gray-500 border border-gray-200"}`}
                                >
                                  L{log.from_level}
                                </span>
                                <ChevronRight className="w-3.5 h-3.5 text-red-500 flex-shrink-0" />
                                <span
                                  className={`text-xs font-bold px-2 py-0.5 rounded-md ${isDark ? "bg-red-500/20 text-red-300 border border-red-500/30" : "bg-red-100 text-red-700 border border-red-200"}`}
                                >
                                  L{log.to_level ?? "Final"}
                                </span>
                                <span
                                  className={`text-xs px-2 py-0.5 rounded-full ${isDark ? "bg-orange-500/10 text-orange-400" : "bg-orange-50 text-orange-600"}`}
                                >
                                  {reasonLabel}
                                </span>
                              </div>
                              <span
                                className={`text-xs ${isDark ? "text-gray-500" : "text-gray-400"}`}
                              >
                                {parseDate(log.escalated_at)?.toLocaleString([], {
                                  month: "short",
                                  day: "numeric",
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </span>
                            </div>
                            {/* From → To employees */}
                            <div className="flex items-center gap-3 flex-wrap">
                              <div className="flex items-center gap-2">
                                <div
                                  className={`w-7 h-7 rounded-full flex-shrink-0 border overflow-hidden ${isDark ? "border-gray-600" : "border-gray-300"}`}
                                >
                                  {log.from_employee?.user_photo_url ? (
                                    <img
                                      src={log.from_employee.user_photo_url}
                                      alt={log.from_employee.full_name}
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <div
                                      className={`w-full h-full flex items-center justify-center text-[10px] font-bold ${isDark ? "bg-gray-700 text-gray-300" : "bg-gray-200 text-gray-600"}`}
                                    >
                                      {fromInitials}
                                    </div>
                                  )}
                                </div>
                                <div>
                                  <p
                                    className={`text-[10px] uppercase tracking-wider ${isDark ? "text-gray-500" : "text-gray-400"}`}
                                  >
                                    From
                                  </p>
                                  <p
                                    className={`text-xs font-medium ${isDark ? "text-gray-300" : "text-gray-700"}`}
                                  >
                                    {log.from_employee?.full_name ||
                                      "Unassigned"}
                                  </p>
                                </div>
                              </div>
                              <ChevronRight className="w-4 h-4 text-red-500 flex-shrink-0" />
                              <div className="flex items-center gap-2">
                                <div
                                  className={`w-7 h-7 rounded-full flex-shrink-0 border overflow-hidden ${isDark ? "border-red-500/30" : "border-red-300"}`}
                                >
                                  {log.to_employee?.user_photo_url ? (
                                    <img
                                      src={log.to_employee.user_photo_url}
                                      alt={log.to_employee.full_name}
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <div
                                      className={`w-full h-full flex items-center justify-center text-[10px] font-bold ${isDark ? "bg-red-500/20 text-red-300" : "bg-red-100 text-red-700"}`}
                                    >
                                      {toInitials}
                                    </div>
                                  )}
                                </div>
                                <div>
                                  <p
                                    className={`text-[10px] uppercase tracking-wider ${isDark ? "text-gray-500" : "text-gray-400"}`}
                                  >
                                    To
                                  </p>
                                  <p
                                    className={`text-xs font-bold ${isDark ? "text-white" : "text-gray-900"}`}
                                  >
                                    {log.to_employee?.full_name ||
                                      "No Assignee"}
                                  </p>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Material Request Timeline */}
            {materialRequests.length > 0 && (
              <div
                id="section-materials"
                className={`${isDark ? "bg-[#161b22] border-[#21262d]" : "bg-white border-slate-100"} p-6 rounded-3xl border shadow-sm relative overflow-hidden`}
              >
                <div className="absolute top-0 right-0 w-32 h-32 bg-primary/5 rounded-full -mr-16 -mt-16 pointer-events-none" />
                <h3
                  className={`text-sm font-black ${isDark ? "text-white" : "text-slate-900"} mb-8 flex items-center gap-2`}
                >
                  <ShoppingBag className="w-4 h-4 text-primary" />
                  Material Timeline
                </h3>
                <div className="space-y-10">
                  {materialRequests.map((req) => (
                    <div key={req.id} className="relative pl-12">
                      {/* Vertical connector */}
                      <div className="absolute left-[15px] top-8 bottom-[-40px] w-0.5 bg-slate-100 dark:bg-[#30363d] last:hidden" />

                      <div
                        className={`absolute left-0 top-0 w-8 h-8 rounded-xl flex items-center justify-center text-white shadow-lg z-10 transition-transform hover:scale-110 ${req.status === "pending_quotation" || req.status === "pending_approval"
                            ? "bg-amber-500"
                            : req.status === "quoted" || req.status === "approved"
                              ? "bg-blue-500"
                              : req.status === "ordered"
                                ? "bg-indigo-500"
                                : req.status === "delivered"
                                  ? "bg-emerald-500"
                                  : req.status === "rejected"
                                    ? "bg-rose-500"
                                    : "bg-slate-500"
                          }`}
                      >
                        {req.status === "delivered" ? (
                          <CheckCircle2 className="w-4 h-4" />
                        ) : req.status === "rejected" ? (
                          <XCircle className="w-4 h-4" />
                        ) : (
                          <Clock className="w-4 h-4" />
                        )}
                      </div>

                      <div className="space-y-4">
                        <div className="flex items-center justify-between gap-4">
                          <div>
                            <div className="flex items-center gap-3">
                              <p
                                className={`text-sm font-black ${isDark ? "text-white" : "text-slate-900"} tracking-tight`}
                              >
                                Order #{req.id.slice(0, 8).toUpperCase()}
                              </p>
                              {req.procurement_viewed_at && !isNaN(new Date(req.procurement_viewed_at).getTime()) && (
                                <div className="flex items-center gap-1.5 text-[10px] font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 px-2.5 py-0.5 rounded-full border border-emerald-200 dark:border-emerald-800">
                                  <Eye className="w-3 h-3 text-emerald-500" />
                                  <span>Seen by Procurement: {new Date(req.procurement_viewed_at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                                </div>
                              )}
                            </div>
                            <p
                              className={`text-[10px] ${isDark ? "text-slate-500" : "text-slate-400"} font-bold uppercase tracking-widest mt-1`}
                            >
                              Requested by {req.requester?.full_name}
                              {req.service_description && ` • ${req.service_description.slice(0, 40)}${req.service_description.length > 40 ? '...' : ''}`}
                              {req.status === "pending_quotation" && ` • Awaiting quotation`}
                              {req.status === "pending_approval" && (
                                req.target_approver_names?.length > 0
                                  ? ` • Pending from ${req.target_approver_names.join(' or ')}`
                                  : req.target_approver?.full_name
                                    ? ` • Pending from ${req.target_approver.full_name}`
                                    : ''
                              )}
                              {req.status === "quoted" && req.vendor_name && ` • Vendor: ${req.vendor_name}`}
                              {req.status === "approved" && req.approver?.full_name && ` • Approved by ${req.approver.full_name}`}
                              {req.status === "rejected" && req.rejecter?.full_name && ` • Rejected by ${req.rejecter.full_name}`}
                              {req.status === "ordered" && req.assignee?.full_name && ` • Ordered by ${req.assignee.full_name}`}
                              {req.status === "delivered" && req.assignee?.full_name && ` • Delivered by ${req.assignee.full_name}`}
                              {` • `}{(userRole === 'admin' || userRole === 'procurement') && req.total_amount != null ? `₹${Number(req.total_amount).toLocaleString()}` : ''}
                            </p>
                          </div>
                          <div className="flex items-center gap-3">
                            <span
                              className={`text-[9px] font-black uppercase tracking-widest px-2.5 py-1 rounded-lg border ${req.status === "pending_quotation" || req.status === "pending_approval"
                                  ? "bg-amber-500/10 border-amber-500/20 text-amber-500"
                                  : req.status === "quoted" || req.status === "approved"
                                    ? "bg-blue-500/10 border-blue-500/20 text-blue-500"
                                    : req.status === "ordered"
                                      ? "bg-indigo-500/10 border-indigo-500/20 text-indigo-500"
                                      : req.status === "delivered"
                                        ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-500"
                                        : req.status === "rejected"
                                          ? "bg-rose-500/10 border-rose-500/20 text-rose-500"
                                          : "bg-slate-500/10 border-slate-500/20 text-slate-500"
                                }`}
                            >
                              {req.status === 'pending_quotation' ? 'Pending Quotation' : req.status.replace("_", " ")}
                            </span>

                            {/* Delete Option (if pending quotation/approval or rejected) */}
                            {(req.status === 'pending_quotation' || req.status === 'pending_approval' || req.status === 'rejected') && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteMaterialRequest(req.id, req.requested_by);
                                }}
                                className={`p-1.5 rounded-lg transition-all ${isDark ? "hover:bg-rose-500/10 text-slate-500 hover:text-rose-500" : "hover:bg-rose-50 text-slate-400 hover:text-rose-500"}`}
                                title="Delete Request"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Visual Progress Steps */}
                        <div className="flex items-center gap-1.5">
                          {[
                            "pending_quotation",
                            "pending_approval",
                            "approved",
                            "ordered",
                            "delivered",
                          ].map((s, idx, arr) => {
                            const statusMap: Record<string, number> = {
                              pending_quotation: 0,
                              negotiating: 0,
                              pending_approval: 1,
                              quoted: 2,
                              approved: 2,
                              ordered: 3,
                              delivered: 4,
                              rejected: -1,
                              cancelled: -1
                            };
                            const currentIdx = statusMap[req.status] ?? -1;
                            const stepIdx = arr.indexOf(s);
                            const isActive = stepIdx <= currentIdx && currentIdx >= 0;
                            const isCurrent = stepIdx === currentIdx;
                            const labelMap: Record<string, string> = {
                              pending_quotation: 'Requested',
                              pending_approval: 'Pending',
                              quoted: 'Quoted',
                              approved: 'Approved',
                              ordered: 'Ordered',
                              delivered: 'Delivered'
                            };
                            const timeMap: Record<string, string | null> = {
                              pending_quotation: req.created_at,
                              pending_approval: req.procurement_viewed_at,
                              approved: req.comparatives?.find((c: any) => c.status === 'approved')?.action_at,
                              ordered: req.ordered_at,
                              delivered: req.delivered_at
                            };
                            const stepTime = timeMap[s];

                            return (
                              <div
                                key={s}
                                className="flex-1 flex flex-col gap-1.5"
                              >
                                <div
                                  className={`h-1.5 rounded-full transition-all duration-500 ${isActive
                                      ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.3)]"
                                      : isDark
                                        ? "bg-[#21262d]"
                                        : "bg-slate-100"
                                    } ${isCurrent ? "animate-pulse" : ""}`}
                                />
                                <span
                                  className={`text-[8px] font-black uppercase tracking-tighter text-center transition-colors ${isActive
                                      ? "text-emerald-500"
                                      : isDark
                                        ? "text-slate-600"
                                        : "text-slate-300"
                                    }`}
                                >
                                  {labelMap[s] || s.split("_")[0]}
                                </span>
                                {stepTime && isActive && !isNaN(new Date(stepTime).getTime()) && (
                                  <span className={`text-[7px] text-center uppercase font-medium ${isDark ? "text-slate-500" : "text-slate-400"}`}>
                                    {new Date(stepTime).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>

                        {/* Vendor Info */}
                        {(req.vendor_name || req.vendor_contact) && (
                          <div className={`p-3 rounded-xl border ${isDark ? 'bg-[#21262d] border-[#30363d]' : 'bg-slate-50 border-slate-100'} mt-2`}>
                            <p className={`text-[9px] font-black uppercase tracking-widest mb-1.5 ${isDark ? 'text-slate-500' : 'text-slate-400'}`}>Vendor Details</p>
                            {req.vendor_name && <p className={`text-xs font-bold ${isDark ? 'text-slate-200' : 'text-slate-700'}`}>{req.vendor_name}</p>}
                            {req.vendor_contact && <p className={`text-[10px] font-medium ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>{req.vendor_contact}</p>}
                            {req.vendor_email && <p className={`text-[10px] font-medium ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>{req.vendor_email}</p>}
                          </div>
                        )}
                      </div>

                      {/* Expandable Items Section */}
                      <div className="mt-4">
                        <button
                          onClick={() => {
                            const newSet = new Set(expandedMaterials);
                            if (newSet.has(req.id)) newSet.delete(req.id);
                            else newSet.add(req.id);
                            setExpandedMaterials(newSet);
                          }}
                          className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${expandedMaterials.has(req.id)
                              ? "bg-slate-900 text-white"
                              : isDark
                                ? "bg-[#21262d] text-slate-400 hover:text-white"
                                : "bg-slate-50 text-slate-500 hover:bg-slate-100"
                            }`}
                        >
                          <Package className="w-3.5 h-3.5" />
                          {expandedMaterials.has(req.id)
                            ? "Hide Items"
                            : `View ${req.items?.length || 0} Items`}
                          <ChevronDown
                            className={`w-3.5 h-3.5 transition-transform duration-300 ${expandedMaterials.has(req.id) ? "rotate-180" : ""}`}
                          />
                        </button>

                        {expandedMaterials.has(req.id) && (
                          <div className="mt-4 space-y-3 pl-2 border-l-2 border-slate-100 dark:border-[#21262d] animate-in slide-in-from-top-2 duration-300">
                            {req.items?.map((item: any, idx: number) => (
                              <div
                                key={idx}
                                className="flex items-center justify-between gap-4 group"
                              >
                                <div className="flex items-center gap-3">
                                  <div className="w-8 h-8 rounded-lg bg-slate-50 dark:bg-[#21262d] flex items-center justify-center border border-slate-100 dark:border-[#30363d] overflow-hidden">
                                    <img
                                      src={
                                        item.photo_url ||
                                        `https://placehold.co/100x100?text=${encodeURIComponent(item.name?.[0] || 'I')}`
                                      }
                                      className="w-full h-full object-cover"
                                      onError={(e) => {
                                        const target = e.target as HTMLImageElement;
                                        target.onerror = null;
                                        target.src = `https://placehold.co/100x100?text=${encodeURIComponent(item.name?.[0] || 'I')}`;
                                      }}
                                    />
                                  </div>
                                  <div className="min-w-0">
                                    <p
                                      className={`text-[11px] font-bold ${isDark ? "text-slate-200" : "text-slate-700"} truncate`}
                                    >
                                      {item.name}
                                    </p>
                                    <p
                                      className={`text-[9px] font-medium ${isDark ? "text-slate-500" : "text-slate-400"} uppercase tracking-tight`}
                                    >
                                      Qty: {item.quantity}{" "}
                                      {item.unit || "units"}
                                    </p>
                                  </div>
                                </div>
                                <div className="text-right">
                                  <p className={`text-[10px] font-black ${(userRole === 'admin' || userRole === 'procurement') && isDark ? "text-emerald-400" : (userRole === 'admin' || userRole === 'procurement') ? "text-emerald-600" : ""}`}>
                                    {(userRole === 'admin' || userRole === 'procurement') && item.total_price != null ? `₹${Number(item.total_price).toLocaleString()}` : ''}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Delivery Action & Photos */}
                      {(req.status === 'ordered' || req.status === 'approved') && (
                        userRole === 'admin' || userRole === 'procurement' || req.requested_by === userId
                      ) && (
                          <div className="mt-4 pt-4 border-t border-slate-100 dark:border-[#30363d] space-y-3">
                            <div>
                              <label className="block text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-1">
                                Upload Received Item Photos
                              </label>
                              <input
                                type="file"
                                multiple
                                accept="image/*"
                                onChange={(e) => setTicketDeliveryFiles(prev => ({ ...prev, [req.id]: e.target.files }))}
                                className="w-full text-xs text-slate-600 dark:text-slate-300 file:mr-3 file:py-1 file:px-2.5 file:rounded-lg file:border-0 file:text-[10px] file:font-bold file:uppercase file:bg-emerald-600 file:text-white hover:file:bg-emerald-700 cursor-pointer"
                              />
                              {ticketDeliveryFiles[req.id] && (ticketDeliveryFiles[req.id]?.length || 0) > 0 && (
                                <p className="text-[10px] text-emerald-600 font-semibold mt-1">
                                  {ticketDeliveryFiles[req.id]?.length} photo(s) selected
                                </p>
                              )}
                            </div>
                            <button
                              onClick={() => handleTicketMarkDelivered(req.id)}
                              disabled={uploadingDeliveryReqId === req.id}
                              className="w-full bg-[#238636] hover:bg-[#2ea043] text-white font-semibold py-2 px-4 rounded-lg flex items-center justify-center gap-2 transition-colors shadow-md disabled:opacity-50"
                            >
                              {uploadingDeliveryReqId === req.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                              MARK AS DELIVERED / RECEIVED
                            </button>
                          </div>
                        )}

                      {req.delivery_photos && req.delivery_photos.length > 0 && (
                        <div className="mt-4 pt-4 border-t border-slate-100 dark:border-[#30363d] space-y-2">
                          <p className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                            <Eye className="w-3.5 h-3.5" /> Received Item Photos ({req.delivery_photos.length})
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {req.delivery_photos.map((url: string, idx: number) => {
                              const safeUrl = maskStorageUrl(url) || url;
                              return (
                                <a key={idx} href={safeUrl} target="_blank" rel="noreferrer" className="block relative group overflow-hidden rounded-lg border border-slate-200 dark:border-[#30363d]">
                                  <img src={safeUrl} alt={`Delivery Photo ${idx + 1}`} className="w-16 h-16 object-cover transition-transform group-hover:scale-105" />
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <ProcurementComparativeFlow
                        request={req}
                        isAdmin={userRole === 'admin'}
                        isProcurementUser={userRole === 'procurement'}
                        onAction={fetchMaterialRequests}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Asset(s) worked on — visible to every role, populated by the MST's QR-scan log */}
            {linkedAssets.length > 0 && (
              <div
                id="section-assets"
                className={`${isDark ? "bg-[#161b22] border-[#21262d]" : "bg-white border-slate-100"} p-6 rounded-3xl border shadow-sm`}
              >
                <h3
                  className={`text-sm font-black ${isDark ? "text-white" : "text-slate-900"} mb-5 flex items-center gap-2`}
                >
                  <Wrench className="w-4 h-4 text-primary" />
                  Asset{linkedAssets.length > 1 ? "s" : ""} Worked On
                </h3>
                <div className="space-y-3">
                  {linkedAssets.map((ev) => (
                    <a
                      key={ev.id}
                      href={`/a/${ev.asset.qr_token}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`flex items-start gap-3 p-4 rounded-2xl border transition-colors ${isDark ? "bg-[#0f1419] border-[#21262d] hover:border-primary/40" : "bg-slate-50 border-slate-100 hover:border-primary/40"}`}
                    >
                      <div
                        className="w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 text-[10px] font-black text-white"
                        style={{ backgroundColor: ev.asset.category?.color || "#708F96" }}
                      >
                        {ev.asset.asset_code.slice(0, 2)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
                            {ev.asset.name}
                          </span>
                          <span className={`text-[10px] font-mono ${isDark ? "text-slate-500" : "text-slate-400"}`}>
                            {ev.asset.asset_code}
                          </span>
                        </div>
                        {(ev.asset.floor || ev.asset.location) && (
                          <p className={`text-[11px] ${isDark ? "text-slate-500" : "text-slate-400"} mt-0.5`}>
                            {[ev.asset.floor, ev.asset.location].filter(Boolean).join(" · ")}
                          </p>
                        )}
                        <p className={`text-[12px] italic mt-1.5 ${isDark ? "text-slate-300" : "text-slate-600"}`}>
                          "{ev.description}"
                        </p>
                        <p className={`text-[10px] mt-1.5 ${isDark ? "text-slate-600" : "text-slate-400"}`}>
                          {ev.created_by_user?.full_name || "MST"} ·{" "}
                          {new Date(ev.occurred_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                        </p>
                      </div>
                    </a>
                  ))}
                </div>
              </div>
            )}

            {/* 3. Activity Timeline (Progress) */}
            <div
              id="section-timeline"
              className={`${isDark ? "bg-[#161b22] border-[#21262d]" : "bg-white border-slate-100"} p-6 rounded-3xl border shadow-sm`}
            >
              <h3
                className={`text-sm font-black ${isDark ? "text-white" : "text-slate-900"} mb-8 flex items-center gap-2`}
              >
                <History className="w-4 h-4 text-primary" />
                Sequence of Events
              </h3>
              <div className="space-y-8 relative before:absolute before:inset-0 before:ml-4 before:h-full before:w-0.5 before:bg-gradient-to-b before:from-primary before:via-slate-500/20 before:to-transparent">
                {/* 1. Ticket Created */}
                <div className="relative pl-12">
                  <div
                    className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full bg-success flex items-center justify-center text-white ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-success/20 shadow-lg`}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                  </div>
                  <p
                    className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                  >
                    {parseDate(ticket.created_at)?.toLocaleString()}
                  </p>
                  <p
                    className={`text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}
                  >
                    Ticket Created
                  </p>
                  <p
                    className={`text-xs ${isDark ? "text-slate-500" : "text-slate-400"}`}
                  >
                    System generated unique ID: {ticket.ticket_number}
                  </p>
                </div>

                {/* Procurement & Assignment History */}
                {activities
                  .filter(
                    (a) =>
                      a.action === "reassigned" ||
                      a.action === "assigned" ||
                      a.action.startsWith("procurement_") ||
                      a.action.startsWith("vendor_procurement_"),
                  )
                  .sort(
                    (a, b) =>
                      (parseDate(a.created_at)?.getTime() || 0) -
                      (parseDate(b.created_at)?.getTime() || 0),
                  )
                  .map((act) => {
                    const isProcurement = act.action.startsWith("procurement_") || act.action.startsWith("vendor_procurement_");
                    return (
                      <div key={act.id} className="relative pl-12">
                        <div
                          className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full ${isProcurement ? "bg-amber-500" : "bg-primary"} flex items-center justify-center text-white ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-lg`}
                        >
                          {isProcurement ? <ShoppingBag className="w-4 h-4" /> : <User className="w-4 h-4" />}
                        </div>
                        <p
                          className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                        >
                          {parseDate(act.created_at)?.toLocaleString()}
                        </p>
                        <p
                          className={`text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}
                        >
                          {isProcurement
                            ? (act.action === "procurement_requested"
                              ? "Material Requested"
                              : act.action === "vendor_procurement_tagged"
                                ? "Vendor Tagged"
                                : act.action === "vendor_procurement_updated"
                                  ? "Vendor Request Updated"
                                  : act.action === "vendor_procurement_removed"
                                    ? "Vendor Request Removed"
                                    : act.action === "vendor_procurement_arranged" || act.action === "vendor_procurement_arranged_updated"
                                      ? "Vendor Arranged"
                                      : "Procurement Update")
                            : "Assignment Update"}
                        </p>
                        <p
                          className={`text-xs ${isDark ? "text-slate-500" : "text-slate-400"}`}
                        >
                          {isProcurement ? (
                            <>
                              <span className="font-bold">{act.user?.full_name || "System"}</span>{" "}
                              {act.action === "vendor_procurement_tagged"
                                ? "tagged Procurement for vendor arrangement"
                                : act.action === "vendor_procurement_updated"
                                  ? "updated vendor procurement requirements"
                                  : act.action === "vendor_procurement_removed"
                                    ? "cancelled vendor procurement request"
                                    : act.action === "vendor_procurement_arranged" || act.action === "vendor_procurement_arranged_updated"
                                      ? "arranged an external vendor for this ticket"
                                      : act.action === "procurement_requested"
                                        ? "created a material request"
                                        : act.action.replace("procurement_", "").replace(/_/g, " ") + " the request"}
                              {act.notes && (
                                <span className="ml-1 text-amber-500 font-bold">: "{act.notes}"</span>
                              )}
                              {act.new_value && !act.new_value.startsWith("http") && (
                                <span className="ml-1 text-emerald-500 font-bold">: {act.new_value.replace(/\.?\s*Quoted Price:\s*[\d.]+/gi, '').replace(/\.?\s*Vendor:\s*N\/A/gi, '')}</span>
                              )}
                            </>
                          ) : (
                            <>
                              Assigned to{" "}
                              <span className="text-success font-bold">
                                {userNameMap[act.new_value!] || act.new_value}
                              </span>{" "}
                              by <span className="font-bold">{act.user?.full_name || "System"}</span>
                            </>
                          )}
                        </p>
                      </div>
                    );
                  })}

                {/* Vendor Procurement Status Step Node */}
                {Boolean((ticket as any)?.needs_vendor_procurement) && (
                  <div className="relative pl-12">
                    <div
                      className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full flex items-center justify-center ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"
                        } shadow-lg ${(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                          ? "bg-emerald-500 text-white shadow-emerald-500/20"
                          : "bg-amber-500 text-white shadow-amber-500/20 animate-pulse"
                        }`}
                    >
                      <ShoppingBag className="w-4 h-4" />
                    </div>
                    <p
                      className={`text-[10px] font-black uppercase tracking-widest ${(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                          ? "text-emerald-500"
                          : "text-amber-500"
                        } mb-1`}
                    >
                      {(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                        ? parseDate((ticket as any)?.vendor_arranged_at)?.toLocaleString() || "VENDOR ARRANGED"
                        : parseDate((ticket as any)?.vendor_tagged_at)?.toLocaleString() || "VENDOR REQUESTED"}
                    </p>
                    <p
                      className={`text-sm font-bold ${isDark ? "text-white" : "text-slate-900"
                        }`}
                    >
                      {(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                        ? "Vendor Arranged by Procurement"
                        : "Vendor Arrangement Requested"}
                    </p>
                    <p
                      className={`text-xs ${(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                          ? isDark ? "text-emerald-400" : "text-emerald-600"
                          : isDark ? "text-amber-400" : "text-amber-600"
                        } font-medium mt-0.5`}
                    >
                      {(ticket as any)?.vendor_procurement_status === "vendor_arranged"
                        ? (ticket as any)?.vendor_arranged_details || "External vendor assigned to visit site."
                        : (ticket as any)?.vendor_procurement_note || "Procurement team notified to arrange vendor."}
                    </p>
                  </div>
                )}

                {/* 3. Work Started */}
                <div className="relative pl-12">
                  <div
                    className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full flex items-center justify-center ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-lg ${ticket.work_started_at ? "bg-success text-white shadow-success/20" : isDark ? "bg-[#21262d] text-slate-600" : "bg-slate-100 text-slate-400"}`}
                  >
                    {ticket.work_started_at ? (
                      <CheckCircle2 className="w-4 h-4" />
                    ) : (
                      <PlayCircle className="w-4 h-4" />
                    )}
                  </div>
                  <p
                    className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                  >
                    {ticket.work_started_at
                      ? parseDate(ticket.work_started_at)?.toLocaleString()
                      : "AWAITING START"}
                  </p>
                  <p
                    className={`text-sm font-bold ${ticket.work_started_at ? (isDark ? "text-white" : "text-slate-900") : isDark ? "text-slate-700" : "text-slate-300"}`}
                  >
                    In Progress
                  </p>
                  {ticket.work_started_at && (
                    <p
                      className={`text-xs ${isDark ? "text-slate-500" : "text-slate-400"}`}
                    >
                      Resolver is currently working on the issue
                    </p>
                  )}
                </div>

                {/* 4. Work Completed by MST */}
                <div className="relative pl-12">
                  {(() => {
                    const isEffectivelyResolved =
                      ticket.resolved_at &&
                      !["open", "assigned", "in_progress", "waitlist"].includes(
                        ticket.status,
                      );
                    return (
                      <>
                        <div
                          className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full flex items-center justify-center ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-lg ${isEffectivelyResolved ? "bg-success text-white shadow-success/20" : isDark ? "bg-[#21262d] text-slate-600" : "bg-slate-100 text-slate-400"}`}
                        >
                          {isEffectivelyResolved ? (
                            <CheckCircle2 className="w-4 h-4" />
                          ) : (
                            <AlertCircle className="w-4 h-4" />
                          )}
                        </div>
                        <p
                          className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                        >
                          {isEffectivelyResolved
                            ? parseDate(ticket.resolved_at)?.toLocaleString()
                            : "PENDING"}
                        </p>
                        <p
                          className={`text-sm font-bold ${isEffectivelyResolved ? (isDark ? "text-white" : "text-slate-900") : isDark ? "text-slate-700" : "text-slate-300"}`}
                        >
                          Work Completed
                        </p>
                        {isEffectivelyResolved && (
                          <p
                            className={`text-xs ${isDark ? "text-slate-500" : "text-slate-400"}`}
                          >
                            {validationEnabled
                              ? "Resolver submitted work for client approval"
                              : "Work has been completed and closed"}
                          </p>
                        )}
                      </>
                    );
                  })()}
                </div>

                {/* 5+6. All Validation Cycles — only shown when validation is enabled */}
                {validationEnabled &&
                  (() => {
                    const valActivities = activities
                      .filter((a) =>
                        [
                          "pending_validation",
                          "validated_approved",
                          "validated_rejected",
                        ].includes(a.action),
                      )
                      .sort(
                        (a, b) =>
                          (parseDate(a.created_at)?.getTime() || 0) -
                          (parseDate(b.created_at)?.getTime() || 0),
                      );

                    const isCurrentlyPending =
                      ticket.status === "pending_validation";
                    const lastValAct = valActivities[valActivities.length - 1];

                    if (valActivities.length === 0) {
                      // Ticket hasn't reached validation yet — show placeholders
                      return (
                        <>
                          <div className="relative pl-12">
                            <div
                              className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full flex items-center justify-center ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-lg ${isDark ? "bg-[#21262d] text-slate-600" : "bg-slate-100 text-slate-400"}`}
                            >
                              <CheckCircle2 className="w-4 h-4" />
                            </div>
                            <p
                              className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                            >
                              PENDING
                            </p>
                            <p
                              className={`text-sm font-bold ${isDark ? "text-slate-700" : "text-slate-300"}`}
                            >
                              Sent for Approval
                            </p>
                          </div>
                          <div className="relative pl-12">
                            <div
                              className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full flex items-center justify-center ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-lg ${isDark ? "bg-[#21262d] text-slate-600" : "bg-slate-100 text-slate-400"}`}
                            >
                              <AlertCircle className="w-4 h-4" />
                            </div>
                            <p
                              className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                            >
                              AWAITING
                            </p>
                            <p
                              className={`text-sm font-bold ${isDark ? "text-slate-700" : "text-slate-300"}`}
                            >
                              Client Check
                            </p>
                          </div>
                        </>
                      );
                    }

                    const nodes = valActivities.map((act) => {
                      if (act.action === "pending_validation") {
                        const isThisCurrentlyPending =
                          isCurrentlyPending && act === lastValAct;
                        return (
                          <div key={act.id} className="relative pl-12">
                            <div
                              className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full flex items-center justify-center ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-lg ${isThisCurrentlyPending ? "bg-violet-500 text-white shadow-violet-500/20 animate-pulse" : "bg-success text-white shadow-success/20"}`}
                            >
                              <CheckCircle2 className="w-4 h-4" />
                            </div>
                            <p
                              className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                            >
                              {isThisCurrentlyPending
                                ? "AWAITING CLIENT"
                                : parseDate(act.created_at)?.toLocaleString()}
                            </p>
                            <p
                              className={`text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}
                            >
                              Sent for Approval
                            </p>
                            {isThisCurrentlyPending ? (
                              <p
                                className={`text-xs ${isDark ? "text-violet-400" : "text-violet-600"} font-semibold`}
                              >
                                Waiting for client to confirm resolution
                              </p>
                            ) : (
                              <p
                                className={`text-xs ${isDark ? "text-slate-500" : "text-slate-400"}`}
                              >
                                Sent to client to check
                              </p>
                            )}
                          </div>
                        );
                      }
                      // validated_approved or validated_rejected
                      const isApproved = act.action === "validated_approved";
                      const note =
                        act.new_value && act.new_value !== "rejected by client"
                          ? act.new_value
                          : null;
                      return (
                        <div key={act.id} className="relative pl-12">
                          <div
                            className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full flex items-center justify-center ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-lg ${isApproved ? "bg-success text-white shadow-success/20" : "bg-rose-500 text-white shadow-rose-500/20"}`}
                          >
                            {isApproved ? (
                              <CheckCircle2 className="w-4 h-4" />
                            ) : (
                              <XCircle className="w-4 h-4" />
                            )}
                          </div>
                          <p
                            className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                          >
                            {parseDate(act.created_at)?.toLocaleString()}
                          </p>
                          <p
                            className={`text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}
                          >
                            {isApproved
                              ? "Client Approved ✓"
                              : "Client Rejected — Reopened"}
                          </p>
                          {note && (
                            <p
                              className={`text-xs mt-0.5 ${isDark ? "text-rose-400" : "text-rose-600"} font-medium italic`}
                            >
                              "{note}"
                            </p>
                          )}
                          {isApproved && (
                            <p
                              className={`text-xs ${isDark ? "text-slate-500" : "text-slate-400"}`}
                            >
                              Client confirmed the issue is resolved
                            </p>
                          )}
                          <p
                            className={`text-xs ${isDark ? "text-slate-500" : "text-slate-400"}`}
                          >
                            {act.user?.full_name || "Tenant"}
                          </p>
                        </div>
                      );
                    });

                    // If still waiting for client response, append a placeholder
                    if (
                      isCurrentlyPending &&
                      lastValAct?.action === "pending_validation"
                    ) {
                      nodes.push(
                        <div key="val-placeholder" className="relative pl-12">
                          <div
                            className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full flex items-center justify-center ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-lg ${isDark ? "bg-[#21262d] text-slate-600" : "bg-slate-100 text-slate-400"}`}
                          >
                            <AlertCircle className="w-4 h-4" />
                          </div>
                          <p
                            className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                          >
                            AWAITING
                          </p>
                          <p
                            className={`text-sm font-bold ${isDark ? "text-slate-700" : "text-slate-300"}`}
                          >
                            Client Check
                          </p>
                          <p
                            className={`text-xs ${isDark ? "text-slate-600" : "text-slate-300"}`}
                          >
                            Tenant yet to confirm
                          </p>
                        </div>,
                      );
                    }

                    return <>{nodes}</>;
                  })()}

                {/* 7. Force Closed — only shown if the action exists in activities */}
                {activities.some((a) => a.action === "force_closed") && (
                  <div className="relative pl-12">
                    <div
                      className={`absolute left-0 top-0 mt-0.5 z-10 w-8 h-8 rounded-full flex items-center justify-center bg-rose-500 text-white ring-4 ${isDark ? "ring-[#161b22]" : "ring-white"} shadow-rose-500/20 shadow-lg`}
                    >
                      <XCircle className="w-4 h-4" />
                    </div>
                    <p
                      className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-1`}
                    >
                      {parseDate(
                        activities.find((a) => a.action === "force_closed")
                          ?.created_at || "",
                      )?.toLocaleString()}
                    </p>
                    <p
                      className={`text-sm font-bold ${isDark ? "text-white" : "text-slate-900"}`}
                    >
                      Ticket Force Closed
                    </p>
                    <p
                      className={`text-xs ${isDark ? "text-rose-400" : "text-rose-600"} font-medium`}
                    >
                      Administratively closed by{" "}
                      {activities.find((a) => a.action === "force_closed")?.user
                        ?.full_name || "System"}
                    </p>
                  </div>
                )}
              </div>

              <div
                className={`mt-8 pt-6 border-t ${isDark ? "border-[#21262d]" : "border-slate-50"}`}
              >
                <h4
                  className={`text-[10px] font-black ${isDark ? "text-slate-600" : "text-slate-400"} uppercase tracking-widest mb-4 italic`}
                >
                  Internal Trace Log
                </h4>
                <div className="space-y-4">
                  {activities.map((act) => {
                    const isAssignment = act.action === "reassigned" || act.action === "assigned";
                    if (act.action === "asset_worked_on") {
                      return (
                        <div key={act.id} className="flex justify-between items-start gap-4 opacity-75">
                          <div className={`text-xs ${isDark ? "text-slate-400" : "text-slate-500"}`}>
                            <p className={`text-[11px] ${isDark ? "text-slate-400" : "text-slate-600"} leading-relaxed`}>
                              <span className={`font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
                                {act.user?.full_name || "System"}
                              </span>{" "}
                              logged work on{" "}
                              <span className="font-bold text-primary">{act.old_value}</span>
                              {act.new_value && (
                                <span className={`ml-1 italic ${isDark ? "text-slate-400" : "text-slate-600"}`}>
                                  — "{act.new_value}"
                                </span>
                              )}
                            </p>
                          </div>
                          <span
                            className={`text-[9px] ${isDark ? "text-slate-600" : "text-slate-400"} font-bold uppercase whitespace-nowrap`}
                          >
                            {parseDate(act.created_at)?.toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>
                      );
                    }
                    return (
                      <div
                        key={act.id}
                        className="flex justify-between items-start gap-4 opacity-75"
                      >
                        <div
                          className={`text-xs ${isDark ? "text-slate-400" : "text-slate-500"}`}
                        >
                          <p
                            className={`text-[11px] ${isDark ? "text-slate-400" : "text-slate-600"} leading-relaxed`}
                          >
                            {isAssignment ? (
                              <>
                                <span className={`font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
                                  {act.user?.full_name || "System"}
                                </span>{" "}
                                assigned this to{" "}
                                <span className="text-success font-bold">
                                  {userNameMap[act.new_value!] || act.new_value}
                                </span>
                              </>
                            ) : (act.action.startsWith("procurement_") || act.action.startsWith("vendor_procurement_")) ? (
                              <>
                                <span className={`font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
                                  {act.user?.full_name || "System"}:
                                </span>{" "}
                                <span className="text-amber-500 font-bold">
                                  {act.action === "vendor_procurement_tagged"
                                    ? "tagged Procurement for vendor arrangement"
                                    : act.action === "vendor_procurement_updated"
                                      ? "updated vendor procurement requirements"
                                      : act.action === "vendor_procurement_removed"
                                        ? "cancelled vendor procurement request"
                                        : act.action === "vendor_procurement_arranged" || act.action === "vendor_procurement_arranged_updated"
                                          ? "arranged external vendor"
                                          : act.action === "procurement_requested"
                                            ? "material request created"
                                            : act.action.replace("procurement_", "").replace(/_/g, " ")}
                                </span>
                                {act.notes && (
                                  <span className={`ml-1 italic ${isDark ? "text-slate-400" : "text-slate-600"}`}>
                                    — "{act.notes}"
                                  </span>
                                )}
                                {act.new_value && (
                                  <span className={`ml-1 ${isDark ? "text-slate-400" : "text-slate-600"}`}>
                                    {act.new_value.startsWith("http") ? (
                                      <a
                                        href={maskStorageUrl(act.new_value) || act.new_value}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-500/10 text-blue-500 rounded-md hover:bg-blue-500/20 transition-colors font-bold"
                                      >
                                        <Eye className="w-3 h-3" />
                                        View Attachment
                                      </a>
                                    ) : (
                                      <>: {act.new_value.replace(/\.?\s*Quoted Price:\s*[\d.]+/gi, '').replace(/\.?\s*Vendor:\s*N\/A/gi, '')}</>
                                    )}
                                  </span>
                                )}
                              </>
                            ) : (
                              <>
                                <span className={`font-bold ${isDark ? "text-white" : "text-slate-900"}`}>
                                  {act.user?.full_name || "System"}:
                                </span>{" "}
                                <span
                                  className={`${act.action === "force_closed" ? "text-rose-500 font-black uppercase tracking-tighter" : ""}`}
                                >
                                  {act.action.replace(/_/g, " ")}
                                </span>
                                {act.new_value && (
                                  <span className="text-success font-bold ml-1">
                                    → {userNameMap[act.new_value] || act.new_value}
                                  </span>
                                )}
                              </>
                            )}
                          </p>
                        </div>
                        <span
                          className={`text-[9px] ${isDark ? "text-slate-600" : "text-slate-400"} font-bold uppercase whitespace-nowrap`}
                        >
                          {parseDate(act.created_at)?.toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: Comments & Chat */}
          <div className="lg:col-span-1 space-y-6">
            <div
              className={`${isDark ? "bg-[#0b141a] border-[#202c33]" : "bg-[#efe7de] border-slate-200"} border rounded-3xl shadow-xl flex flex-col h-[600px] sticky top-24 overflow-hidden`}
              style={isDark ? { backgroundImage: 'url("https://user-images.githubusercontent.com/15075759/28719144-86dc0f70-73b1-11e7-911d-60d70fcded21.png")', backgroundBlendMode: 'overlay', backgroundColor: '#0b141a' } : { backgroundImage: 'url("https://user-images.githubusercontent.com/15075759/28719144-86dc0f70-73b1-11e7-911d-60d70fcded21.png")', backgroundBlendMode: 'overlay', backgroundColor: '#efe7de' }}
            >
              <div
                className={`p-3 border-b flex items-center justify-between ${isDark ? "bg-[#202c33] border-[#202c33]" : "bg-[#f0f2f5] border-slate-200"}`}
              >
                <div>
                  <h3
                    className={`text-sm font-bold ${isDark ? "text-slate-100" : "text-slate-900"}`}
                  >
                    Ticket Thread
                  </h3>
                  <p
                    className={`text-[10px] ${isDark ? "text-slate-400" : "text-slate-500"}`}
                  >
                    online
                  </p>
                </div>
                <div className={`p-2 rounded-full ${isDark ? "hover:bg-slate-700" : "hover:bg-slate-200"} cursor-pointer transition-colors text-slate-500`}>
                  <MoreHorizontal className="w-5 h-5" />
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3 custom-scrollbar">
                {comments.length === 0 && (
                  <div className="text-center py-10 opacity-50">
                    <div className={`inline-block px-4 py-1 rounded-lg ${isDark ? "bg-[#182229] text-amber-200/50" : "bg-white text-slate-500"} text-[10px] font-bold uppercase tracking-wider`}>
                      No messages yet
                    </div>
                  </div>
                )}
                {comments.map((comment) => {
                  if (comment.is_internal && userRole === "tenant") return null;
                  const isMe = comment.user_id === userId;

                  // Helper to capitalize names
                  const formatName = (name: string) => {
                    if (!name) return "System";
                    return name.toLowerCase().split(' ').map(s => s.charAt(0).toUpperCase() + s.substring(1)).join(' ');
                  };

                  // WhatsApp Group Chat Name Colors
                  const getParticipantColor = (name: string) => {
                    const colors = [
                      'text-[#ff5252]', 'text-[#2196f3]', 'text-[#4caf50]',
                      'text-[#ff9800]', 'text-[#9c27b0]', 'text-[#00bcd4]',
                      'text-[#e91e63]', 'text-[#673ab7]', 'text-[#3f51b5]',
                      'text-[#8bc34a]', 'text-[#ffc107]', 'text-[#ff5722]'
                    ];
                    let hash = 0;
                    for (let i = 0; i < name.length; i++) {
                      hash = name.charCodeAt(i) + ((hash << 5) - hash);
                    }
                    return colors[Math.abs(hash) % colors.length];
                  };

                  // Detect system/material messages
                  const isSystemMessage =
                    comment.comment.includes("Material requested") ||
                    comment.comment.includes("Material Request Status Updated") ||
                    comment.comment.includes("Ticket Status Updated") ||
                    comment.comment.startsWith("STATUS CHANGE:") ||
                    comment.user?.full_name?.toLowerCase() === "system";

                  if (isSystemMessage) {
                    return (
                      <div key={comment.id} className="w-full flex justify-center py-1">
                        <div className={`px-3 py-1 rounded-lg text-center shadow-sm text-[11px] font-bold uppercase tracking-tighter ${isDark ? "bg-[#182229] text-amber-200/70 border border-white/5" : "bg-white/80 backdrop-blur-sm text-slate-500 border border-slate-200"
                          }`}>
                          {comment.comment}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={comment.id}
                      className={`w-full flex ${isMe ? "justify-end" : "justify-start"} animate-in fade-in slide-in-from-bottom-1 duration-300`}
                    >
                      <div
                        className={`relative max-w-[85%] px-3 py-1.5 rounded-[12px] shadow-sm flex flex-col ${isMe
                            ? `bg-[#dcf8c6] dark:bg-[#005c4b] text-slate-800 dark:text-slate-100 rounded-tr-none`
                            : isDark
                              ? "bg-[#202c33] text-slate-200 rounded-tl-none"
                              : "bg-white text-slate-800 rounded-tl-none border border-slate-200/50"
                          }`}
                      >
                        {/* Sender name for group-like chat */}
                        <span className={`text-[11px] font-bold mb-0.5 ${isMe ? (isDark ? "text-emerald-400" : "text-emerald-600") : getParticipantColor(comment.user?.full_name || "Unknown")}`}>
                          {isMe ? "You" : formatName(comment.user?.full_name || "Unknown")}
                        </span>

                        <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
                          <p className={`text-[14px] font-medium grow leading-relaxed ${isMe ? "text-slate-900 dark:text-white" : isDark ? "text-slate-100" : "text-slate-900"}`}>
                            {comment.comment}
                          </p>
                          <div className={`text-[9px] font-medium ml-auto flex items-center gap-1 shrink-0 ${isMe ? "text-slate-700 dark:text-slate-300" : "text-slate-500"}`}>
                            {parseDate(comment.created_at)?.toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                            {isMe && <span className="text-blue-400">✓✓</span>}
                          </div>
                        </div>

                        {/* WhatsApp Tail */}
                        <div className={`absolute top-0 w-2 h-2 overflow-hidden ${isMe ? "left-full -translate-x-[1px]" : "right-full translate-x-[1px]"}`}>
                          <div className={`w-4 h-4 rotate-45 transform origin-top-left ${isMe ? (isDark ? "bg-[#005c4b]" : "bg-[#dcf8c6]") : (isDark ? "bg-[#202c33]" : "bg-white")}`} />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div
                className={`p-2 flex flex-col gap-2 ${isDark ? "bg-[#202c33]" : "bg-[#f0f2f5]"}`}
              >
                {mentionSearch !== null && procurementUsers.length > 0 && (
                  <div className="absolute bottom-full left-4 mb-2 w-72 bg-white dark:bg-[#161b22] border dark:border-[#30363d] rounded-2xl shadow-2xl overflow-hidden z-50">
                    <div className="bg-emerald-500/10 px-4 py-2 border-b dark:border-[#30363d]">
                      <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600 dark:text-emerald-400">
                        Tag Procurement Team
                      </p>
                    </div>
                    <div className="max-h-48 overflow-y-auto">
                      {procurementUsers
                        .filter(
                          (u) =>
                            mentionSearch === "" ||
                            u.full_name
                              ?.toLowerCase()
                              .includes(mentionSearch) ||
                            u.email?.toLowerCase().includes(mentionSearch),
                        )
                        .slice(0, 5)
                        .map((u) => (
                          <div
                            key={u.id}
                            onClick={() => {
                              setSelectedProcurementId(u.id);
                              setMentionSearch(null);
                              setShowMaterialModal(true);
                              // clear the @ portion
                              const words = commentText.split(" ");
                              words.pop();
                              setCommentText(
                                words.join(" ") + (words.length > 0 ? " " : ""),
                              );
                            }}
                            className="p-3 hover:bg-slate-50 dark:hover:bg-[#21262d] cursor-pointer border-b dark:border-[#30363d] last:border-0 flex items-center gap-3 transition-colors"
                          >
                            <div className="w-8 h-8 rounded-full bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-black text-xs uppercase">
                              {u.full_name?.charAt(0) || u.email?.charAt(0)}
                            </div>
                            <div>
                              <div className="text-sm font-bold dark:text-white text-slate-900">
                                {u.full_name || "Procurement User"}
                              </div>
                              <div className="text-[10px] text-slate-500 font-medium">
                                {u.email}
                              </div>
                            </div>
                          </div>
                        ))}
                      {procurementUsers.filter(
                        (u) =>
                          mentionSearch === "" ||
                          u.full_name?.toLowerCase().includes(mentionSearch) ||
                          u.email?.toLowerCase().includes(mentionSearch),
                      ).length === 0 && (
                          <div className="p-4 text-center text-xs text-slate-500 italic">
                            No procurement users match search
                          </div>
                        )}
                    </div>
                  </div>
                )}

                <div className="flex items-center gap-2 w-full px-2 pb-2 mt-auto">
                  <div className={`flex-1 min-w-0 flex items-center gap-2 px-3 py-1 ${isDark ? "bg-[#2a3942]" : "bg-white"} rounded-[24px] shadow-sm min-h-[48px]`}>
                    <button
                      onClick={() => setShowMaterialModal(true)}
                      className={`p-1.5 transition-all flex-none ${isDark ? "text-slate-400 hover:text-slate-200" : "text-slate-500 hover:text-slate-700"}`}
                      title="Request Materials"
                    >
                      <Paperclip className="w-5 h-5" />
                    </button>
                    <input
                      type="text"
                      value={commentText}
                      onChange={handleCommentChange}
                      onKeyDown={(e) => e.key === "Enter" && handlePostComment()}
                      placeholder="Type a message"
                      className={`flex-1 min-w-0 bg-transparent px-1 py-1 text-[15px] font-medium focus:outline-none placeholder:text-slate-400 ${isDark ? "text-white" : "text-black"}`}
                    />
                  </div>

                  <button
                    onClick={handlePostComment}
                    disabled={!commentText.trim()}
                    className={`w-11 h-11 flex-none rounded-full flex items-center justify-center shadow-lg transition-all ${commentText.trim()
                        ? "bg-primary text-white"
                        : "bg-primary opacity-50 text-white cursor-not-allowed"
                      }`}
                  >
                    <ArrowRight className="w-5 h-5" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* MODALS */}
        <AnimatePresence>
          {showMaterialModal && ticket && (
            <ProcurementCatalogModal
              isOpen={showMaterialModal}
              onClose={() => setShowMaterialModal(false)}
              ticketId={ticket.id}
              propertyId={ticket.property_id}
              organizationId={(ticket.property as any)?.organization_id || ""}
              isProcurementUser={userRole === 'procurement' || userRole === 'admin'}
            />
          )}

          {showTagVendorModal && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setShowTagVendorModal(false)}
                className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              />
              <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className={`${isDark ? "bg-[#161b22] border-[#30363d] text-white" : "bg-white border-slate-200 text-slate-900"} border rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl p-6 relative z-10`}
              >
                <div className={`flex justify-between items-center pb-4 border-b ${isDark ? "border-[#30363d]" : "border-slate-200"} mb-4`}>
                  <div>
                    <h3 className={`text-lg font-bold flex items-center gap-2 ${isDark ? "text-white" : "text-slate-900"}`}>
                      <ShoppingBag className="w-5 h-5 text-amber-500" />
                      Tag Procurement for Vendor
                    </h3>
                    <p className={`text-xs ${isDark ? "text-gray-400" : "text-slate-500"} mt-1`}>
                      Notify Procurement team to arrange an external service/vendor for this ticket
                    </p>
                  </div>
                  <button
                    onClick={() => setShowTagVendorModal(false)}
                    className={`p-1 rounded-lg ${isDark ? "text-gray-400 hover:text-white hover:bg-white/10" : "text-slate-400 hover:text-slate-700 hover:bg-slate-100"}`}
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <div className="space-y-4 mb-6">
                  <div>
                    <label className={`block text-xs font-semibold uppercase tracking-wider mb-2 ${isDark ? "text-gray-300" : "text-slate-600"}`}>
                      Assign Procurement Specialist (Optional)
                    </label>
                    <select
                      value={selectedProcurementUser}
                      onChange={(e) => setSelectedProcurementUser(e.target.value)}
                      className={`w-full ${isDark ? "bg-[#0d1117] border-[#30363d] text-white" : "bg-slate-50 border-slate-200 text-slate-900"} border rounded-xl p-3 text-sm focus:outline-none focus:border-amber-500`}
                    >
                      <option value="">All Procurement Users (General Broadcast)</option>
                      {procurementUsers.map((u: any) => (
                        <option key={u.id} value={u.id}>
                          {u.full_name || u.email} ({u.email})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className={`block text-xs font-semibold uppercase tracking-wider mb-2 ${isDark ? "text-gray-300" : "text-slate-600"}`}>
                      Vendor Requirements & Notes <span className="text-red-500">*</span>
                    </label>
                    <textarea
                      value={vendorNoteInput}
                      onChange={(e) => setVendorNoteInput(e.target.value)}
                      placeholder="Explain what work/service needs a vendor (e.g., HVAC compressor repair, specialized glass work)..."
                      rows={4}
                      className={`w-full ${isDark ? "bg-[#0d1117] border-[#30363d] text-white placeholder-gray-500" : "bg-slate-50 border-slate-200 text-slate-900 placeholder-slate-400"} border rounded-xl p-3 text-sm focus:outline-none focus:border-amber-500`}
                    />
                  </div>

                  <div className={`${isDark ? "bg-amber-500/10 border-amber-500/20 text-amber-300" : "bg-amber-50 border-amber-200 text-amber-800"} border rounded-xl p-3 text-xs`}>
                    💡 Tagging Procurement will alert the Procurement team via email and surface this ticket in their Procurement Dashboard until a vendor is arranged.
                  </div>
                </div>

                <div className="flex gap-3 items-center justify-between">
                  {(ticket as any)?.needs_vendor_procurement ? (
                    <button
                      onClick={handleRemoveVendorProcurement}
                      disabled={isSubmittingVendorTag}
                      className="px-4 py-2.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 border border-rose-500/30 rounded-xl text-sm font-semibold transition-colors disabled:opacity-50"
                    >
                      Remove Request
                    </button>
                  ) : (
                    <div />
                  )}
                  <div className="flex gap-3">
                    <button
                      onClick={() => setShowTagVendorModal(false)}
                      className={`px-4 py-2.5 ${isDark ? "bg-slate-800 hover:bg-slate-700 text-white" : "bg-slate-100 hover:bg-slate-200 text-slate-700"} rounded-xl text-sm font-semibold transition-colors`}
                    >
                      Cancel
                    </button>
                    <button
                      onClick={handleTagVendorProcurement}
                      disabled={isSubmittingVendorTag || !vendorNoteInput.trim()}
                      className="px-5 py-2.5 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-sm font-semibold transition-colors shadow-sm disabled:opacity-50 flex items-center gap-2"
                    >
                      {isSubmittingVendorTag && <Loader2 className="w-4 h-4 animate-spin" />}
                      {(ticket as any)?.needs_vendor_procurement ? "Update Request" : "Tag Procurement"}
                    </button>
                  </div>
                </div>
              </motion.div>
            </div>
          )}

          {showAssignModal && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setShowAssignModal(false)}
                className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              />
              <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className={`${isDark ? "bg-[#161b22] border-[#30363d] text-white" : "bg-white border-slate-200 text-slate-900"} border rounded-[2.5rem] w-full max-w-md p-8 relative z-10 shadow-2xl`}
              >
                <h2
                  className={`text-xl font-black ${isDark ? "text-white" : "text-slate-900"} mb-1`}
                >
                  Reassign Ticket
                </h2>
                <p
                  className={`${isDark ? "text-slate-400" : "text-slate-500"} text-xs mb-4`}
                >
                  Select an available technician or staff member to reassign this ticket.
                </p>

                {/* Search Technician Input */}
                <div className="relative mb-3">
                  <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={resolverSearch}
                    onChange={(e) => setResolverSearch(e.target.value)}
                    placeholder="Search technician by name or role..."
                    className={`w-full pl-10 pr-9 py-2.5 rounded-xl border text-xs font-medium focus:outline-none focus:ring-2 focus:ring-primary/40 transition-all ${isDark
                        ? "bg-[#0d1117] border-[#30363d] text-white placeholder-slate-500"
                        : "bg-slate-50 border-slate-200 text-slate-900 placeholder-slate-400"
                      }`}
                  />
                  {resolverSearch && (
                    <button
                      onClick={() => setResolverSearch("")}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 p-0.5"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* Technician List */}
                <div className="space-y-2 mb-6 max-h-[300px] overflow-y-auto pr-1 custom-scrollbar">
                  {resolvers
                    .filter((r: any) => {
                      const name = (r.user?.full_name || "").toLowerCase();
                      const role = (r.role || "").toLowerCase();
                      const query = resolverSearch.toLowerCase().trim();
                      return !query || name.includes(query) || role.includes(query);
                    })
                    .map((r: any) => (
                      <div
                        key={r.user_id}
                        onClick={() => setSelectedResolver(r.user_id)}
                        className={`p-3 rounded-2xl border-2 transition-all cursor-pointer ${selectedResolver === r.user_id
                            ? "bg-primary/10 border-primary text-white"
                            : isDark
                              ? "bg-[#0d1117] border-[#30363d] text-slate-300 hover:border-slate-600"
                              : "bg-white border-slate-200 text-slate-700 hover:border-slate-300 shadow-sm"
                          }`}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className={`w-9 h-9 rounded-xl flex items-center justify-center font-black text-xs shrink-0 ${selectedResolver === r.user_id
                                  ? "bg-primary text-white"
                                  : isDark
                                    ? "bg-[#21262d] text-slate-300"
                                    : "bg-slate-100 text-slate-700"
                                }`}
                            >
                              {r.user?.full_name?.[0]?.toUpperCase() || "T"}
                            </div>
                            <div className="min-w-0">
                              <p className="font-bold text-xs truncate">
                                {r.user?.full_name || "Unknown Technician"}
                              </p>
                              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                {r.role === "mst" ? "MST Technician" : r.role?.replace(/_/g, " ") || "Staff"}
                              </span>
                            </div>
                          </div>
                          {selectedResolver === r.user_id && (
                            <CheckCircle2 className="w-5 h-5 text-primary shrink-0 ml-2" />
                          )}
                        </div>
                      </div>
                    ))}
                  {resolvers.filter((r: any) => {
                    const name = (r.user?.full_name || "").toLowerCase();
                    const role = (r.role || "").toLowerCase();
                    const query = resolverSearch.toLowerCase().trim();
                    return !query || name.includes(query) || role.includes(query);
                  }).length === 0 && (
                      <div
                        className={`text-center py-8 text-xs ${isDark ? "text-slate-500" : "text-slate-400"} italic`}
                      >
                        {resolverSearch
                          ? `No technicians matching "${resolverSearch}"`
                          : "No technicians detected for this property."}
                      </div>
                    )}
                </div>

                <div className="flex gap-3">
                  <button
                    onClick={() => {
                      setShowAssignModal(false);
                      setResolverSearch("");
                    }}
                    className={`flex-1 py-3.5 ${isDark ? "bg-[#21262d] text-slate-400" : "bg-slate-100 text-slate-500"} rounded-xl font-black text-xs uppercase tracking-widest hover:text-white transition-all`}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleReassign}
                    disabled={!selectedResolver}
                    className={`flex-1 py-3.5 ${isDark ? "bg-white text-black hover:bg-slate-200" : "bg-primary text-white hover:bg-primary-dark shadow-primary/20"} rounded-xl font-black text-xs uppercase tracking-widest transition-all disabled:opacity-50 shadow-lg`}
                  >
                    Assign
                  </button>
                </div>
              </motion.div>
            </div>
          )}

          {isEditing && (
            <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setIsEditing(false)}
                className="absolute inset-0 bg-black/80 backdrop-blur-sm"
              />
              <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className={`${isDark ? "bg-[#161b22] border-[#30363d] text-white" : "bg-white border-slate-200 text-slate-900"} border rounded-[2.5rem] w-full max-w-lg p-8 relative z-10 shadow-2xl overflow-hidden`}
              >
                <div className="flex items-center justify-between mb-2">
                  <h2
                    className={`text-2xl font-black ${isDark ? "text-white" : "text-slate-900"} italic`}
                  >
                    Edit Request
                  </h2>
                  <button
                    onClick={() => setIsEditing(false)}
                    className={`p-2 rounded-xl transition-all ${isDark ? "hover:bg-[#21262d] text-slate-500 hover:text-white" : "hover:bg-slate-100 text-slate-400 hover:text-slate-900"}`}
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <p
                  className={`${isDark ? "text-slate-500" : "text-slate-400"} text-sm mb-8 italic`}
                >
                  Modify the transmission data for this ticket.
                </p>

                <div className="space-y-6 mb-8">
                  <div>
                    <label
                      className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-2 block`}
                    >
                      Mission Title
                    </label>
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="Mission name..."
                      className={`w-full ${isDark ? "bg-[#0d1117] border-[#30363d] text-white" : "bg-slate-50 border-slate-200 text-slate-900"} px-4 py-4 rounded-2xl border-2 focus:border-primary focus:outline-none transition-all font-bold`}
                    />
                  </div>
                  <div>
                    <label
                      className={`text-[10px] font-black uppercase tracking-widest ${isDark ? "text-slate-500" : "text-slate-400"} mb-2 block`}
                    >
                      Detailed Intelligence
                    </label>
                    <textarea
                      value={editDescription}
                      onChange={(e) => setEditDescription(e.target.value)}
                      placeholder="Intelligence briefing..."
                      rows={5}
                      className={`w-full ${isDark ? "bg-[#0d1117] border-[#30363d] text-white" : "bg-slate-50 border-slate-200 text-slate-900"} px-4 py-4 rounded-2xl border-2 focus:border-primary focus:outline-none transition-all font-medium resize-none`}
                    />
                  </div>
                </div>

                <div className="flex gap-3">
                  <button
                    onClick={() => setIsEditing(false)}
                    className={`flex-1 py-4 ${isDark ? "bg-[#21262d] text-slate-400" : "bg-slate-100 text-slate-500"} rounded-2xl font-black text-xs uppercase tracking-widest hover:text-white transition-all`}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleEditSubmit}
                    disabled={isUpdatingContent || !editTitle.trim()}
                    className={`flex-1 py-4 ${isDark ? "bg-white text-black hover:bg-slate-200" : "bg-primary text-white hover:bg-primary-dark shadow-primary/20"} rounded-2xl font-black text-xs uppercase tracking-widest transition-all disabled:opacity-50 shadow-xl flex items-center justify-center gap-2`}
                  >
                    {isUpdatingContent ? (
                      <RefreshCw className="w-4 h-4 animate-spin text-primary" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    {isUpdatingContent ? "Updating..." : "Save Intel"}
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        {/* Camera Modal */}
        <MediaCaptureModal
          isOpen={showCameraModal}
          onClose={() => {
            setShowCameraModal(false);
            setActiveCameraType(null);
          }}
          onCapture={handleMediaCapture}
          title={
            activeCameraType === "before"
              ? "Capture Before Site"
              : "Capture After Site"
          }
        />

        <VideoPreviewModal
          isOpen={!!previewVideoUrl}
          onClose={() => {
            setPreviewVideoUrl(null);
            setPreviewVideoTitle("");
          }}
          videoUrl={previewVideoUrl}
          title={previewVideoTitle}
        />

        {/* Press & Hold Peek — Instagram style */}
        <AnimatePresence>
          {peekUrl && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="fixed inset-0 z-[190] flex items-center justify-center bg-black/70 backdrop-blur-md"
              style={{ pointerEvents: "none" }}
            >
              <motion.img
                initial={{ scale: 0.6, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.6, opacity: 0 }}
                transition={{ type: "spring", stiffness: 400, damping: 30 }}
                src={peekUrl}
                alt="Peek"
                className="max-w-[85vw] max-h-[85vh] rounded-3xl shadow-2xl object-contain ring-4 ring-white/20"
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Image Lightbox */}
        <AnimatePresence>
          {lightboxUrl && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 z-[200] flex items-center justify-center bg-black/90 backdrop-blur-sm p-4"
              onClick={() => setLightboxUrl(null)}
            >
              <motion.img
                initial={{ scale: 0.85, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.85, opacity: 0 }}
                transition={{ type: "spring", stiffness: 300, damping: 28 }}
                src={lightboxUrl}
                alt="Full view"
                className="max-w-full max-h-full rounded-2xl shadow-2xl object-contain"
                onClick={(e) => e.stopPropagation()}
              />
              <button
                onClick={() => setLightboxUrl(null)}
                className="absolute top-4 right-4 w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-colors backdrop-blur-sm"
              >
                ✕
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Rejection Note Modal */}
        <AnimatePresence>
          {showRejectModal && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
              onClick={() => setShowRejectModal(false)}
            >
              <motion.div
                initial={{ scale: 0.95, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.95, opacity: 0 }}
                className={`${isDark ? "bg-[#161b22] border-[#30363d]" : "bg-white border-slate-200"} rounded-2xl shadow-2xl w-full max-w-md border p-6 space-y-4`}
                onClick={(e) => e.stopPropagation()}
              >
                <h2
                  className={`text-lg font-bold ${isDark ? "text-white" : "text-slate-900"}`}
                >
                  Why wasn't this resolved?
                </h2>
                <p
                  className={`text-sm ${isDark ? "text-slate-400" : "text-slate-500"}`}
                >
                  Optional — let the team know what still needs to be done.
                </p>
                <textarea
                  value={rejectNote}
                  onChange={(e) => setRejectNote(e.target.value)}
                  placeholder="Describe what's still missing or incorrect..."
                  className={`w-full h-28 px-4 py-3 ${isDark ? "bg-[#0d1117] border-[#30363d] text-white placeholder-slate-500" : "bg-slate-50 border-slate-300 text-slate-900 placeholder-slate-400"} border rounded-xl resize-none focus:outline-none focus:ring-2 focus:ring-red-400 transition-all text-sm`}
                />
                <div className="flex gap-3 justify-end">
                  <button
                    onClick={() => setShowRejectModal(false)}
                    className={`px-4 py-2 ${isDark ? "text-slate-400 hover:bg-[#21262d]" : "text-slate-600 hover:bg-slate-100"} font-semibold rounded-xl transition-colors text-sm`}
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      handleValidate(false, rejectNote || undefined);
                      setShowRejectModal(false);
                    }}
                    className="px-5 py-2 bg-red-500 hover:bg-red-600 text-white font-bold rounded-xl transition-colors text-sm"
                  >
                    Reopen Request
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}

          {showMobileChat && (
            <div className="fixed inset-0 z-[110] flex flex-col lg:hidden">
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setShowMobileChat(false)}
                className="absolute inset-0 bg-black/60 backdrop-blur-sm"
              />
              <motion.div
                initial={{ y: "100%" }}
                animate={{ y: 0 }}
                exit={{ y: "100%" }}
                transition={{ type: "spring", damping: 25, stiffness: 200 }}
                className={`relative flex-1 mt-12 ${isDark ? "bg-[#0b141a]" : "bg-[#efe7de]"} rounded-t-[32px] overflow-hidden flex flex-col shadow-2xl`}
                style={isDark ? { backgroundImage: 'url("https://user-images.githubusercontent.com/15075759/28719144-86dc0f70-73b1-11e7-911d-60d70fcded21.png")', backgroundBlendMode: 'overlay', backgroundColor: '#0b141a' } : { backgroundImage: 'url("https://user-images.githubusercontent.com/15075759/28719144-86dc0f70-73b1-11e7-911d-60d70fcded21.png")', backgroundBlendMode: 'overlay', backgroundColor: '#efe7de' }}
              >
                {/* Mobile Chat Header */}
                <div className={`p-4 border-b flex items-center justify-between ${isDark ? "bg-[#202c33] border-[#202c33]" : "bg-[#f0f2f5] border-slate-200"}`}>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => setShowMobileChat(false)}
                      className={`p-2 rounded-full ${isDark ? "hover:bg-slate-700 text-slate-400" : "hover:bg-slate-200 text-slate-500"} transition-colors`}
                    >
                      <X className="w-5 h-5" />
                    </button>
                    <div>
                      <h3 className={`text-sm font-bold ${isDark ? "text-slate-100" : "text-slate-900"}`}>
                        Ticket Thread
                      </h3>
                      <p className={`text-[10px] ${isDark ? "text-emerald-400" : "text-emerald-600"} font-bold uppercase tracking-widest`}>
                        Online
                      </p>
                    </div>
                  </div>
                </div>

                {/* Mobile Chat Messages */}
                <div className="flex-1 overflow-y-auto p-4 space-y-3 custom-scrollbar">
                  {comments.length === 0 && (
                    <div className="text-center py-20 opacity-50">
                      <div className={`inline-block px-4 py-1 rounded-lg ${isDark ? "bg-[#182229] text-amber-200/50" : "bg-white text-slate-500"} text-[10px] font-bold uppercase tracking-wider`}>
                        No messages yet
                      </div>
                    </div>
                  )}
                  {comments.map((comment) => {
                    if (comment.is_internal && userRole === "tenant") return null;
                    const isMe = comment.user_id === userId;

                    const formatName = (name: string) => {
                      if (!name) return "System";
                      return name.toLowerCase().split(' ').map(s => s.charAt(0).toUpperCase() + s.substring(1)).join(' ');
                    };

                    const getParticipantColor = (name: string) => {
                      const colors = [
                        'text-[#ff5252]', 'text-[#2196f3]', 'text-[#4caf50]',
                        'text-[#ff9800]', 'text-[#9c27b0]', 'text-[#00bcd4]',
                        'text-[#e91e63]', 'text-[#673ab7]', 'text-[#3f51b5]',
                        'text-[#8bc34a]', 'text-[#ffc107]', 'text-[#ff5722]'
                      ];
                      let hash = 0;
                      for (let i = 0; i < name.length; i++) {
                        hash = name.charCodeAt(i) + ((hash << 5) - hash);
                      }
                      return colors[Math.abs(hash) % colors.length];
                    };

                    const isSystemMessage =
                      comment.comment.includes("Material requested") ||
                      comment.comment.includes("Material Request Status Updated") ||
                      comment.comment.includes("Ticket Status Updated") ||
                      comment.comment.startsWith("STATUS CHANGE:") ||
                      comment.user?.full_name?.toLowerCase() === "system";

                    if (isSystemMessage) {
                      return (
                        <div key={comment.id} className="w-full flex justify-center py-1">
                          <div className={`px-3 py-1 rounded-lg text-center shadow-sm text-[11px] font-bold uppercase tracking-tighter ${isDark ? "bg-[#182229] text-amber-200/70 border border-white/5" : "bg-white/80 backdrop-blur-sm text-slate-500 border border-slate-200"
                            }`}>
                            {comment.comment}
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div
                        key={comment.id}
                        className={`w-full flex ${isMe ? "justify-end" : "justify-start"}`}
                      >
                        <div
                          className={`relative max-w-[85%] px-3 py-1.5 rounded-[12px] shadow-sm flex flex-col ${isMe
                              ? `bg-[#dcf8c6] dark:bg-[#005c4b] text-slate-800 dark:text-slate-100 rounded-tr-none`
                              : isDark
                                ? "bg-[#202c33] text-slate-200 rounded-tl-none"
                                : "bg-white text-slate-800 rounded-tl-none border border-slate-200/50"
                            }`}
                        >
                          <span className={`text-[11px] font-bold mb-0.5 ${isMe ? (isDark ? "text-emerald-400" : "text-emerald-600") : getParticipantColor(comment.user?.full_name || "Unknown")}`}>
                            {isMe ? "You" : formatName(comment.user?.full_name || "Unknown")}
                          </span>

                          <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
                            <p className={`text-[14px] font-medium grow leading-relaxed ${isMe ? "text-slate-900 dark:text-white" : isDark ? "text-slate-100" : "text-slate-900"}`}>
                              {comment.comment}
                            </p>
                            <div className={`text-[9px] font-medium ml-auto flex items-center gap-1 shrink-0 ${isMe ? "text-slate-700 dark:text-slate-300" : "text-slate-500"}`}>
                              {parseDate(comment.created_at)?.toLocaleTimeString([], {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Mobile Chat Input */}
                <div className={`p-4 ${isDark ? "bg-[#202c33]" : "bg-[#f0f2f5]"}`}>
                  <div className="flex items-center gap-2 w-full">
                    <div className={`flex-1 min-w-0 flex items-center gap-2 px-3 py-1 ${isDark ? "bg-[#2a3942]" : "bg-white"} rounded-[24px] shadow-sm min-h-[48px]`}>
                      <input
                        type="text"
                        value={commentText}
                        onChange={handleCommentChange}
                        onKeyDown={(e) => e.key === "Enter" && handlePostComment()}
                        placeholder="Type a message"
                        className={`flex-1 min-w-0 bg-transparent px-1 py-1 text-[15px] font-medium focus:outline-none placeholder:text-slate-400 ${isDark ? "text-white" : "text-black"}`}
                      />
                    </div>
                    <button
                      onClick={handlePostComment}
                      disabled={!commentText.trim()}
                      className={`w-11 h-11 flex-none rounded-full flex items-center justify-center shadow-lg transition-all bg-primary text-white ${!commentText.trim() && "opacity-50"}`}
                    >
                      <ArrowRight className="w-5 h-5" />
                    </button>
                  </div>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        <ShareModal
          isOpen={shareOpen}
          onClose={() => setShareOpen(false)}
          ticketId={typeof ticketId === "string" ? ticketId : ""}
          ticketNumber={ticket.ticket_number}
          title={ticket.title}
        />

        {showLogAssetWork && typeof ticketId === "string" && (
          <LogAssetWorkModal
            ticketId={ticketId}
            onClose={() => setShowLogAssetWork(false)}
            onLogged={() => {
              fetchLinkedAssets();
              fetchActivities();
            }}
          />
        )}

        <ConfirmModal
          isOpen={!!deleteRequestId}
          onClose={() => setDeleteRequestId(null)}
          onConfirm={executeDeleteRequest}
          title="Delete Material Request"
          message="Are you sure you want to delete this material request? This action cannot be undone."
          confirmText="Yes, Delete"
          cancelText="Keep Request"
          type="danger"
          isLoading={isDeleting}
        />

        {/* AI Classification Override Modal */}
        {showOverrideModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              className={`w-full max-w-lg rounded-3xl p-6 shadow-2xl border ${isDark ? "bg-[#161b22] border-[#30363d] text-white" : "bg-white border-slate-200 text-slate-900"
                }`}
            >
              <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#30363d]">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-indigo-500/10 text-indigo-500 flex items-center justify-center">
                    <Brain className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-bold text-sm">Override AI Classification</h3>
                    <p className={`text-[10px] ${isDark ? "text-slate-400" : "text-slate-500"}`}>
                      Select correct department and skill group
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setShowOverrideModal(false)}
                  className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-[#21262d] transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-4 py-4">
                <div>
                  <label className="block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1.5">
                    Select Target Issue Category
                  </label>
                  <select
                    value={selectedCategoryOverride}
                    onChange={(e) => {
                      setSelectedCategoryOverride(e.target.value);
                      const selectedCat = availableCategories.find(c => c.id === e.target.value);
                      if (selectedCat?.skill_group_id) {
                        setSelectedSkillGroupOverride(selectedCat.skill_group_id);
                      }
                    }}
                    className={`w-full px-3 py-2.5 rounded-xl border text-xs font-semibold ${isDark ? "bg-[#0d1117] border-[#30363d] text-white" : "bg-slate-50 border-slate-200 text-slate-900"
                      }`}
                  >
                    <option value="">-- Choose Category --</option>
                    {availableCategories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name} ({cat.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-black uppercase tracking-widest text-slate-400 mb-1.5">
                    Override Rationale / Notes (Optional)
                  </label>
                  <input
                    type="text"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="e.g., Escalated to specialized vendor / Incorrect initial categorization"
                    className={`w-full px-3 py-2.5 rounded-xl border text-xs font-medium ${isDark ? "bg-[#0d1117] border-[#30363d] text-white" : "bg-slate-50 border-slate-200 text-slate-900"
                      }`}
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100 dark:border-[#30363d]">
                <button
                  onClick={() => setShowOverrideModal(false)}
                  className={`px-4 py-2 rounded-xl text-xs font-bold ${isDark ? "bg-[#21262d] text-slate-300 hover:bg-[#30363d]" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                >
                  Cancel
                </button>
                <button
                  onClick={handleOverrideClassification}
                  disabled={isSubmittingOverride || !selectedCategoryOverride}
                  className="px-5 py-2 rounded-xl text-xs font-black uppercase tracking-wider bg-indigo-600 hover:bg-indigo-700 text-white shadow-lg shadow-indigo-600/30 disabled:opacity-50 transition-all"
                >
                  {isSubmittingOverride ? "Saving..." : "Apply Override"}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </div>
    </div>
  );
}
