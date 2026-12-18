import { usesBulkApprovalSummary, siteVendorQuotation } from '@/backend/lib/procurement/requisition-approval.mjs';
import { approverIdsOf, evidenceDetails, payerIdsFor, REIMBURSEMENT_FEATURES, reimbursementText, reimbursementVariables, type ReimbursementPayload } from '@/backend/services/ReimbursementNotificationService';
import { REIMB_WHATSAPP_TEMPLATES } from '@/frontend/lib/notifications/reimbursementTemplates';
import { requisitionNotes, batchWhatsAppOptions, reapprovalWhatsAppOptions } from '@/backend/lib/procurement/requisition-approval.mjs';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { WhatsAppRecipientResolver, type ResolvedWhatsAppUser } from '@/backend/services/WhatsAppRecipientResolver';
import { WhatsAppQueueService } from '@/backend/services/WhatsAppQueueService';
import { PettyCashNotificationService } from '@/backend/services/PettyCashNotificationService';
import { sanitizeWhatsAppParam, sanitizeWhatsAppParams } from '@/backend/lib/whatsapp/sanitize';
import {
    isCriticalPriority,
    isInternalTicket,
    isTicketEscalatedToCritical,
    isTicketRaisedByClient,
    normalizePhoneKey,
} from '@/backend/lib/ticketing/alertClassification';
import { resolveTicketReplyContext } from '@/backend/lib/ticketing/ticketReplyContext';
import { getTicketLevelAssigneeIds } from '@/backend/lib/hr/levelAssignees';

interface DispatchOptions {
    durableBatch?: boolean;
    featureKey: string;
    templateEventKey: string;
    organizationId: string;
    propertyId?: string | null;
    entityId?: string | null;
    paramValues: Record<string, string>;
    summaryMessage: string;
    mediaUrl?: string | null;
    mediaType?: 'image' | 'video';
    contextualUserIds?: {
        assigneeId?: string | null;
        requesterId?: string | null;
        approverId?: string | null;
        approverIds?: string[];
        extraUserIds?: string[];
        alwaysUserIds?: string[];
    };
    excludeUserIds?: string[];
    excludePhones?: string[];
}

const LOCAL_TIMEZONE = 'Asia/Kolkata';

/** Formats any date into strict DD/MM/YYYY (e.g. 21/08/2026) */
export function formatWhatsAppDate(dateInput?: string | number | Date | null): string {
    if (!dateInput) return new Date().toLocaleDateString('en-GB', { timeZone: LOCAL_TIMEZONE });
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return String(dateInput);
    return d.toLocaleDateString('en-GB', { timeZone: LOCAL_TIMEZONE });
}

/** Formats time into local 12-hour format (e.g. 02:30 PM) */
export function formatWhatsAppTime(dateInput?: string | number | Date | null): string {
    if (!dateInput) return '';
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return String(dateInput);
    return d.toLocaleTimeString('en-IN', {
        timeZone: LOCAL_TIMEZONE,
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    });
}

/** Formats date and time into DD/MM/YYYY, hh:mm A (e.g. 21/08/2026, 02:30 PM) */
export function formatWhatsAppDateTime(dateInput?: string | number | Date | null): string {
    if (!dateInput) return '';
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return String(dateInput);
    const datePart = d.toLocaleDateString('en-GB', { timeZone: LOCAL_TIMEZONE });
    const timePart = d.toLocaleTimeString('en-IN', {
        timeZone: LOCAL_TIMEZONE,
        hour: '2-digit',
        minute: '2-digit',
        hour12: true
    });
    return `${datePart}, ${timePart}`;
}

/** Formats a time string (e.g. "14:30:00" or Date) into local 12-hour format (e.g. 02:30 PM) */
export function formatTimeString(timeStr?: string | null): string {
    if (!timeStr) return 'N/A';
    if (timeStr.includes(':')) {
        const parts = timeStr.split(':');
        const h = parseInt(parts[0], 10);
        const m = parts[1] || '00';
        if (!isNaN(h)) {
            const period = h >= 12 ? 'PM' : 'AM';
            const h12 = h % 12 || 12;
            return `${String(h12).padStart(2, '0')}:${m.padStart(2, '0')} ${period}`;
        }
    }
    return formatWhatsAppTime(timeStr) || timeStr;
}


/**
 * WhatsApp (AiSensy) event dispatcher.
 * Resolves recipients from notification_matrix / whatsapp_service_config,
 * reads the org's whatsapp_templates map, and enqueues one whatsapp_queue row per recipient.
 */
export const WhatsAppEventProcessor = {
    async processEvent(event: { event_type: string; payload: any; id?: string; entity_id?: string }): Promise<void> {
        const { event_type, payload } = event;

        if(event_type?.startsWith('PETTY_CASH_')) {
            if(!event.id||!event.entity_id)throw new Error('Petty Cash outbox identity required');
            await PettyCashNotificationService.dispatch({...event,id:event.id,entity_id:event.entity_id},'whatsapp');
            return;
        }

        if (event_type?.startsWith('REIMBURSEMENT_CLAIM_')) {
            await this.handleReimbursementClaim(event_type, payload, event.id);
            return;
        }

        switch (event_type) {
            // Tickets
            case 'TICKET_CREATED':
                await this.handleTicketCreated(payload);
                break;
            case 'TICKET_ASSIGNED':
                await this.handleTicketAssigned(payload);
                break;
            case 'TICKET_COMPLETED':
            case 'TICKET_RESOLVED':
                await this.handleTicketCompleted(payload);
                break;
            case 'TICKET_REPLY':
                await this.handleTicketReply(payload);
                break;
            case 'TICKET_UPDATED':
                // Only dispatch reassignment if assigned_to actually changed to a new user
                if (payload.assigned_to && payload.old_assigned_to !== undefined && payload.assigned_to !== payload.old_assigned_to) {
                    await this.handleTicketAssigned(payload);
                }
                // Dispatch critical ticket alert when an existing ticket is escalated to critical priority
                if (isTicketEscalatedToCritical(payload.priority, payload.old_priority)) {
                    await this.handleCriticalTicketEscalated(payload);
                }
                // Only dispatch completion if status transitioned into resolved/closed
                if ((payload.status === 'resolved' || payload.status === 'closed') && payload.old_status && payload.status !== payload.old_status) {
                    await this.handleTicketCompleted(payload);
                }
                break;

            // CRM Leads
            case 'LEAD_CREATED':
                await this.handleLeadCreated(payload);
                break;
            case 'LEAD_ASSIGNED':
                await this.handleLeadAssigned(payload);
                break;

            // Meeting Rooms
            case 'MEETING_ROOM_BOOKED':
            case 'ROOM_BOOKED':
                await this.handleMeetingRoomEvent(payload, false);
                break;
            case 'MEETING_ROOM_CANCELLED':
            case 'ROOM_CANCELLED':
            case 'ROOM_BOOKING_CANCELLED':
                await this.handleMeetingRoomEvent(payload, true);
                break;
            case 'MEETING_ROOM_START_REMINDER':
                await this.handleMeetingRoomReminderEvent(payload, 'start', payload.remaining_minutes || 10);
                break;
            case 'MEETING_ROOM_END_REMINDER':
                await this.handleMeetingRoomReminderEvent(payload, 'end', payload.remaining_minutes || 10);
                break;

            // Procurement & Materials
            case 'MATERIAL_REQUEST_CREATED':
                await this.handleMaterialRequestCreated(payload);
                break;
            case 'COMPARATIVE_UPLOADED':
                await this.handleComparativeUploaded(payload);
                break;
            case 'COMPARATIVE_APPROVED':
                await this.handleComparativeApproved(payload);
                break;
            case 'COMPARATIVE_REJECTED':
                await this.handleComparativeRejected(payload);
                break;
            case 'MATERIAL_DELIVERED':
                await this.handleMaterialDelivered(payload);
                break;
            case 'REQUISITION_UPLOADED':
            case 'MONTHLY_REQUISITION_UPLOADED':
                await this.handleRequisitionUploaded(payload);
                break;
            case 'REQUISITION_APPROVAL_BATCH_REQUESTED':
                await this.handleRequisitionApprovalBatchRequested(payload);
                break;
            case 'REQUISITION_APPROVAL_REQUESTED':
                await this.handleRequisitionApprovalRequested(payload);
                break;
            case 'REQUISITION_STATUS_UPDATED':
            case 'REQUISITION_APPROVED':
            case 'REQUISITION_REJECTED':
                await this.handleRequisitionStatusUpdated(payload);
                break;
            case 'REQUISITION_PO_ISSUED':
                await this.handleRequisitionPoIssued(payload);
                break;
            case 'VENDOR_PROCUREMENT_REQUESTED':
                await this.handleVendorProcurementRequested(payload);
                break;
            case 'VENDOR_PROCUREMENT_ARRANGED':
                await this.handleVendorProcurementArranged(payload);
                break;

            // HR Tickets & Grievances
            case 'HR_TICKET_CREATED':
                await this.handleHrTicketCreated(payload);
                break;
            case 'HR_TICKET_ASSIGNED':
                await this.handleHrTicketAssigned(payload);
                break;
            case 'HR_TICKET_LEVEL_ESCALATED':
                await this.handleHrTicketEscalated(payload);
                break;
            case 'HR_TICKET_SLA_WARNING':
                await this.handleHrTicketSlaWarning(payload);
                break;
            case 'HR_TICKET_SLA_BREACHED':
                await this.handleHrTicketSlaBreached(payload);
                break;
            case 'HR_CONFIDENTIAL_DIRECTOR_ALERT':
                await this.handleHrConfidentialAlert(payload);
                break;
            case 'HR_TICKET_RESOLVED':
                await this.handleHrTicketResolved(payload);
                break;
            case 'HR_TICKET_COMMENT_ADDED':
                await this.handleHrTicketCommentAdded(payload);
                break;
            case 'HR_TICKET_ACKNOWLEDGED':
                await this.handleHrTicketAcknowledged(payload);
                break;
            case 'HR_TICKET_REPORTEE_ALERT':
                await this.handleHrTicketReporteeAlert(payload);
                break;

            // SOP Checklists
            case 'CHECKLIST_SLOT_REMINDER':
            case 'SOP_REMINDER':
                await this.handleChecklistSlotReminder(payload);
                break;
            case 'SOP_STARTED':
            case 'CHECKLIST_STARTED':
                await this.handleSOPStarted(payload);
                break;
            case 'SOP_COMPLETED':
            case 'CHECKLIST_COMPLETED':
                await this.handleSOPCompleted(payload);
                break;
            case 'SOP_OVERDUE':
            case 'SOP_MISSED':
            case 'CHECKLIST_OVERDUE':
            case 'CHECKLIST_MISSED':
                await this.handleSOPOverdue(payload);
                break;
            case 'SOP_RATED':
            case 'CHECKLIST_RATED':
                await this.handleSOPRated(payload);
                break;

            // PPM
            case 'REMINDER_PPM':
            case 'PPM_REMINDER':
                await this.handlePpmReminder(payload);
                break;

            // Cafeteria & Vendor Revenue
            case 'VENDOR_REVENUE_RECORDED':
            case 'VENDOR_REVENUE_UPLOADED':
                await this.handleVendorRevenueRecorded(payload);
                break;
            case 'VENDOR_REVENUE_REMINDER':
            case 'VENDOR_REVENUE_MISSED':
                await this.handleVendorRevenueReminder(payload);
                break;
            case 'VENDOR_REVENUE_PENDING_DIGEST':
                await this.handleVendorRevenuePendingDigest(payload);
                break;

            // Visitor Management
            case 'VISITOR_APPROVAL_REQUESTED':
                await this.handleVisitorApprovalRequested(payload);
                break;
            case 'VISITOR_APPROVED':
                await this.handleVisitorApproved(payload);
                break;
            case 'VISITOR_REJECTED':
                await this.handleVisitorRejected(payload);
                break;

            default:
                break;
        }
    },

    /** Monthly reimbursement claims: recipients and the template come from Settings -> Notifications -> Reimbursements. */
    async handleReimbursementClaim(eventType: string, payload: ReimbursementPayload, eventId?: string): Promise<void> {
        const feature = REIMBURSEMENT_FEATURES[eventType];
        if (!feature || !payload?.organization_id) return;
        const text = reimbursementText(feature, payload);
        await this.dispatch({
            featureKey: feature,
            templateEventKey: feature,
            organizationId: payload.organization_id,
            propertyId: payload.property_id,
            // Queue once per outbox event. The template link still uses the claim ID.
            entityId: eventId ?? payload.claim_id,
            durableBatch: Boolean(eventId),
            // Document requests and uploads fill item/status/remarks from the claim (owner 2026-12-11).
            paramValues: { ...reimbursementVariables(feature, payload, 'Team'), ...await evidenceDetails(feature, payload) },
            summaryMessage: text.message,
            // Approved claims also go to whoever pays them: the flow's payers, else Accounts (owner 2026-12-11).
            contextualUserIds: { requesterId: payload.requester_id, approverId: payload.manager_id ?? null, approverIds: approverIdsOf(payload), alwaysUserIds: await payerIdsFor(feature, payload) },
        });
    },

    /**
     * Shared dispatch: resolve recipients → read template → map ordered params → enqueue.
     */
    async dispatch(options: DispatchOptions): Promise<ResolvedWhatsAppUser[]> {
        const { featureKey, templateEventKey, organizationId, propertyId, entityId, paramValues, summaryMessage, contextualUserIds } = options;

        if (!organizationId) {
            console.warn(`[WhatsAppEventProcessor] ${templateEventKey}: missing organizationId, skipping`);
            return [];
        }

        const { enabled, users, config } = await WhatsAppRecipientResolver.resolveRecipients({
            organizationId,
            propertyId,
            featureKey,
            strictReads: options.durableBatch,
            contextualUsers: contextualUserIds ? {
                assigneeId: contextualUserIds.assigneeId,
                requesterId: contextualUserIds.requesterId,
                approverId: contextualUserIds.approverId,
                approverIds: contextualUserIds.approverIds,
                extraUserIds: contextualUserIds.extraUserIds,
                alwaysUserIds: contextualUserIds.alwaysUserIds
            } : undefined
        });

        if (!enabled) {
            console.log(`[WhatsAppEventProcessor] ${featureKey} WhatsApp disabled for org ${organizationId}`);
            return [];
        }

        const userMap = new Map<string, ResolvedWhatsAppUser>(users.map(u => [u.id, u]));

        const contextualIds: string[] = [];
        if (config.notify_assignee && contextualUserIds?.assigneeId) contextualIds.push(contextualUserIds.assigneeId);
        if (config.notify_requester && contextualUserIds?.requesterId) contextualIds.push(contextualUserIds.requesterId);
        if (config.notify_approver && contextualUserIds?.approverId) contextualIds.push(contextualUserIds.approverId);
        if ((config.notify_requester || config.notify_assignee) && contextualUserIds?.extraUserIds) {
            contextualIds.push(...contextualUserIds.extraUserIds);
        }

        const missingIds = contextualIds.filter(id => !userMap.has(id));
        if (missingIds.length > 0) {
            const { data: contextualUsers, error: contextualError } = await supabaseAdmin
                .from('users')
                .select('id, phone, full_name')
                .in('id', missingIds);

            if (contextualError && options.durableBatch) throw contextualError;

            const needEmpPhone = (contextualUsers || []).filter((u: any) => !u?.phone || !String(u.phone).trim() || String(u.phone).trim().toLowerCase() === 'n/a');
            const empPhoneMap = new Map<string, string>();
            if (needEmpPhone.length > 0) {
                const { data: emps } = await supabaseAdmin
                    .from('employee_profiles')
                    .select('user_id, phone')
                    .in('user_id', needEmpPhone.map((u: any) => u.id))
                    .not('phone', 'is', null);
                (emps || []).forEach((e: any) => {
                    if (e.phone && String(e.phone).trim() && String(e.phone).trim().toLowerCase() !== 'n/a') {
                        empPhoneMap.set(e.user_id, String(e.phone).trim());
                        supabaseAdmin.from('users').update({ phone: String(e.phone).trim() }).eq('id', e.user_id).then();
                    }
                });
            }

            (contextualUsers || []).forEach((u: any) => {
                const phone = (u?.phone && String(u.phone).trim() && String(u.phone).trim().toLowerCase() !== 'n/a')
                    ? String(u.phone).trim()
                    : empPhoneMap.get(u.id);
                if (phone) {
                    userMap.set(u.id, { id: u.id, phone, name: u.full_name || null });
                }
            });
        }

        // Strictly deduplicate by cleaned 10+ digit phone number so 1 phone number never receives multiple copies of the same alert
        const seenPhones = new Set<string>(
            (options.excludePhones || []).map(p => normalizePhoneKey(p)).filter(Boolean)
        );
        const recipients: ResolvedWhatsAppUser[] = [];
        for (const u of userMap.values()) {
            if (options.excludeUserIds?.includes(u.id)) continue;
            const normalizedPhone = normalizePhoneKey(u.phone);
            if (normalizedPhone && normalizedPhone.length >= 10 && !seenPhones.has(normalizedPhone)) {
                seenPhones.add(normalizedPhone);
                recipients.push(u);
            }
        }

        if (recipients.length === 0) {
            console.log(`[WhatsAppEventProcessor] ${templateEventKey}: no recipients for org ${organizationId}`);
            return [];
        }

        // Read the org's template map
        const { data: orgData, error: templateError } = await supabaseAdmin
            .from('organization_settings')
            .select('whatsapp_templates')
            .eq('organization_id', organizationId)
            .maybeSingle();

        if (templateError && options.durableBatch) throw templateError;
        const templatesMap = (orgData as any)?.whatsapp_templates || {};

        const DEFAULT_TEMPLATES: Record<string, { campaign_name: string; params: string[] }> = {
            ...REIMB_WHATSAPP_TEMPLATES,
            monthly_requisition_uploaded: { campaign_name: 'requisition_submitted_v1', params: ['user_name', 'property', 'month', 'year', 'items_count', 'total_amount', 'requested_by'] },
            requisition_submitted: { campaign_name: 'requisition_submitted_v1', params: ['user_name', 'property', 'month', 'year', 'items_count', 'total_amount', 'requested_by'] },
            requisition_approval_requested: { campaign_name: 'requisition_approval_requested_v1', params: ['approver_name', 'property', 'month', 'year', 'vendor_name', 'total_amount', 'notes'] },
            requisition_status_updated: { campaign_name: 'requisition_status_updated_v1', params: ['user_name', 'property', 'month', 'year', 'status', 'approver_name', 'total_amount', 'remarks'] },
            requisition_po_issued: { campaign_name: 'requisition_po_issued_v1', params: ['user_name', 'month', 'year', 'property', 'vendor_name', 'po_number', 'total_amount'] },
            meeting_room_booked: { campaign_name: 'meeting_room_booked_v3', params: ['user_name', 'room_name', 'property', 'date', 'start_time', 'end_time', 'booker', 'booker_phone'] },
            meeting_room_booked_v4: { campaign_name: 'meeting_room_booked_v4', params: ['user_name', 'room_name', 'property', 'date', 'start_time', 'end_time', 'booker', 'booker_phone'] },
            meeting_room_booked_v3: { campaign_name: 'meeting_room_booked_v3', params: ['user_name', 'room_name', 'property', 'date', 'start_time', 'end_time', 'booker', 'booker_phone'] },
            meeting_room_cancelled: { campaign_name: 'meeting_room_cancelled_v2', params: ['user_name', 'room_name', 'property', 'date', 'start_time', 'end_time', 'booker'] },
            meeting_room_start_reminder: { campaign_name: 'meeting_room_start_reminder_v1', params: ['user_name', 'room_name', 'property', 'remaining_minutes', 'start_time'] },
            meeting_room_end_reminder: { campaign_name: 'meeting_room_end_reminder_v1', params: ['user_name', 'room_name', 'property', 'remaining_minutes', 'end_time'] },
            lead_created: { campaign_name: 'crm_lead_created_v1', params: ['user_name', 'company_name', 'contact_person', 'phone', 'source', 'property_interest'] },
            crm_lead_created: { campaign_name: 'crm_lead_created_v1', params: ['user_name', 'company_name', 'contact_person', 'phone', 'source', 'property_interest'] },
            lead_assigned: { campaign_name: 'crm_lead_assigned_v1', params: ['user_name', 'company_name', 'contact_person', 'phone', 'property_interest', 'next_followup'] },
            crm_lead_assigned: { campaign_name: 'crm_lead_assigned_v1', params: ['user_name', 'company_name', 'contact_person', 'phone', 'property_interest', 'next_followup'] },
            ticket_created: { campaign_name: 'ticket_created_v3', params: ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone', 'ticket_id'] },
            ticket_created_media: { campaign_name: 'ticket_created_v3_media', params: ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone'] },
            client_ticket_created: { campaign_name: 'ticket_created_v3', params: ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone', 'ticket_id'] },
            client_ticket_created_media: { campaign_name: 'ticket_created_v3_media', params: ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone'] },
            critical_ticket_created: { campaign_name: 'ticket_created_v3', params: ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone', 'ticket_id'] },
            critical_ticket_created_media: { campaign_name: 'ticket_created_v3_media', params: ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone'] },
            ticket_assigned: { campaign_name: 'ticket_assigned_v2', params: ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone'] },
            ticket_completed: { campaign_name: 'ticket_completed_v1', params: ['user_name', 'ticket_number', 'title', 'property', 'resolved_by'] },
            ticket_completed_media: { campaign_name: 'ticket_completed_v1_media', params: ['user_name', 'ticket_number', 'title', 'property', 'resolved_by'] },
            ticket_reply: { campaign_name: 'ticket_reply_v1', params: ['user_name', 'replied_by', 'ticket_number', 'title', 'reply_text'] },
            daily_property_report: { campaign_name: 'ai_property_report_v1', params: ['user_name', 'org_name', 'date', 'critical_count', 'open_count', 'resolved_count', 'electricity_kwh', 'dg_liters', 'ppm_completed', 'ppm_missed', 'sop_compliance', 'property_summary', 'ai_insights'] },
            ai_property_report: { campaign_name: 'ai_property_report_v1', params: ['user_name', 'org_name', 'date', 'critical_count', 'open_count', 'resolved_count', 'electricity_kwh', 'dg_liters', 'ppm_completed', 'ppm_missed', 'sop_compliance', 'property_summary', 'ai_insights'] },
            material_request_created: { campaign_name: 'material_request_created_v4', params: ['user_name', 'ticket_number', 'property', 'requested_by', 'requester_phone', 'items_summary', 'ticket_id'] },
            comparative_uploaded: { campaign_name: 'comparative_approval_requested_v1', params: ['user_name', 'uploaded_by', 'ticket_number', 'title', 'property', 'total_cost', 'notes'] },
            comparative_approval_requested: { campaign_name: 'comparative_approval_requested_v1', params: ['user_name', 'uploaded_by', 'ticket_number', 'title', 'property', 'total_cost', 'notes'] },
            comparative_uploaded_info: { campaign_name: 'comparative_uploaded_info_v1', params: ['user_name', 'uploaded_by', 'ticket_number', 'title', 'property', 'total_cost', 'approver_name', 'notes'] },
            comparative_approved: { campaign_name: 'comparative_approved_v1', params: ['user_name', 'ticket_number', 'title', 'property', 'approved_by', 'total_cost', 'approver_comment', 'ticket_id'] },
            comparative_rejected: { campaign_name: 'comparative_rejected_v1', params: ['user_name', 'ticket_number', 'title', 'property', 'total_cost', 'action_by', 'rejection_reason', 'ticket_id'] },
            material_delivered: { campaign_name: 'material_delivered_v1', params: ['user_name', 'ticket_number', 'title', 'property', 'delivered_items', 'verified_by', 'ticket_id'] },
            procurement_vendor_tag: { campaign_name: 'procurement_vendor_tag_v1', params: ['user_name', 'ticket_number', 'title', 'property', 'tagged_by', 'note', 'assigned_procurement', 'ticket_id'] },
            procurement_vendor_aligned: { campaign_name: 'procurement_vendor_aligned_v1', params: ['user_name', 'ticket_number', 'title', 'property', 'vendor_details', 'arranged_by', 'ticket_id'] },
            reminder_ppm: { campaign_name: 'reminder_ppm_v2', params: ['user_name', 'system_name', 'property', 'due_date', 'vendor_name', 'location'] },
            ppm_reminder: { campaign_name: 'reminder_ppm_v2', params: ['user_name', 'system_name', 'property', 'due_date', 'vendor_name', 'location'] },
            reminder_ticket_sla: { campaign_name: 'reminder_ticket_sla_v1', params: ['user_name', 'ticket_number', 'title', 'property', 'priority', 'sla_time'] },
            reminder_lead_followup: { campaign_name: 'reminder_lead_followup_v1', params: ['user_name', 'company_name', 'contact_person', 'phone', 'followup_time', 'lead_id'] },
            checklist_slot_reminder: { campaign_name: 'checklist_slot_reminder_v2', params: ['user_name', 'checklist_name', 'property', 'due_time', 'property_id'] },
            checklist_started: { campaign_name: 'checklist_started_v1', params: ['user_name', 'checklist_name', 'property', 'start_time'] },
            checklist_completed: { campaign_name: 'checklist_completed_v1', params: ['user_name', 'checklist_name', 'property', 'completed_by', 'time'] },
            checklist_overdue_alert: { campaign_name: 'checklist_overdue_alert_v2', params: ['checklist_name', 'property', 'slot_time'] },
            checklist_rated: { campaign_name: 'checklist_rated', params: ['user_name', 'checklist_name', 'property', 'rating', 'rater_name'] },
            vendor_revenue_recorded: { campaign_name: 'vendor_revenue_recorded_v1', params: ['user_name', 'shop_name', 'property_name', 'date', 'revenue_amount', 'commission_rate', 'commission_due', 'property_id'] },
            vendor_revenue_reminder: { campaign_name: 'vendor_revenue_reminder_v1', params: ['user_name', 'shop_name', 'property_name', 'date', 'property_id'] },
            vendor_revenue_pending_digest: { campaign_name: 'vendor_revenue_pending_digest_v1', params: ['user_name', 'property_name', 'date', 'total_vendors', 'submitted_count', 'pending_count', 'pending_list', 'property_id'] },
            visitor_approval_requested: { campaign_name: 'visitor_approval_requested_v1', params: ['user_name', 'visitor_name', 'coming_from', 'category', 'property', 'checkin_time'] },
            visitor_approved: { campaign_name: 'visitor_approved_v1', params: ['user_name', 'visitor_name', 'whom_to_meet', 'property', 'approved_by'] },
            visitor_rejected: { campaign_name: 'visitor_rejected_v1', params: ['user_name', 'visitor_name', 'whom_to_meet', 'property', 'rejected_by'] },
            hr_ticket_created_submitter_v2: { campaign_name: 'hr_ticket_created_submitter_v2', params: ['user_name', 'ticket_number', 'category', 'date', 'assigned_owner'] },
            hr_ticket_submitted_v2: { campaign_name: 'hr_ticket_created_submitter_v2', params: ['user_name', 'ticket_number', 'category', 'date', 'assigned_owner'] },
            hr_ticket_created_submitter: { campaign_name: 'hr_ticket_created_submitter_v2', params: ['user_name', 'ticket_number', 'category', 'date', 'assigned_owner'] },
            hr_grievance_created_emp: { campaign_name: 'hr_ticket_created_submitter_v2', params: ['user_name', 'ticket_number', 'category', 'date', 'assigned_owner'] },
            hr_ticket_assigned_handler_v2: { campaign_name: 'hr_ticket_assigned_handler_v2', params: ['user_name', 'ticket_number', 'level', 'category', 'submitter', 'subject', 'sla_deadline'] },
            hr_ticket_assigned_v2: { campaign_name: 'hr_ticket_assigned_handler_v2', params: ['user_name', 'ticket_number', 'level', 'category', 'submitter', 'subject', 'sla_deadline'] },
            hr_ticket_assigned_handler: { campaign_name: 'hr_ticket_assigned_handler_v2', params: ['user_name', 'ticket_number', 'level', 'category', 'submitter', 'subject', 'sla_deadline'] },
            hr_grievance_assigned_mgr: { campaign_name: 'hr_ticket_assigned_handler_v2', params: ['user_name', 'ticket_number', 'level', 'category', 'submitter', 'subject', 'sla_deadline'] },
            hr_ticket_escalated_handler: { campaign_name: 'hr_ticket_escalated_handler', params: ['user_name', 'ticket_number', 'level', 'reason', 'category', 'submitter', 'subject', 'previous_level'] },
            hr_grievance_level_escalated: { campaign_name: 'hr_ticket_escalated_handler', params: ['user_name', 'ticket_number', 'level', 'reason', 'category', 'submitter', 'subject', 'previous_level'] },
            hr_ticket_comment_added: { campaign_name: 'hr_ticket_comment_added', params: ['user_name', 'ticket_number', 'commenter_name', 'comment_snippet', 'date'] },
            hr_grievance_comment_added: { campaign_name: 'hr_ticket_comment_added', params: ['user_name', 'ticket_number', 'commenter_name', 'comment_snippet', 'date'] },
            hr_ticket_resolved_ack: { campaign_name: 'hr_ticket_resolved_ack', params: ['user_name', 'ticket_number', 'resolver_name', 'resolution_note', 'date'] },
            hr_grievance_status_resolved: { campaign_name: 'hr_ticket_resolved_ack', params: ['user_name', 'ticket_number', 'resolver_name', 'resolution_note', 'date'] },
            hr_ticket_acknowledged_closed: { campaign_name: 'hr_ticket_acknowledged_closed', params: ['user_name', 'submitter_name', 'ticket_number', 'subject', 'date'] },
            hr_ticket_reportee_alert: { campaign_name: 'hr_ticket_reportee_alert', params: ['user_name', 'ticket_number', 'reportee_name', 'subject', 'category_name', 'date'] },
            hr_ticket_sla_warning: { campaign_name: 'hr_ticket_sla_warning', params: ['user_name', 'ticket_number', 'remaining_time', 'subject', 'sla_deadline', 'next_level'] },
            hr_grievance_sla_warning: { campaign_name: 'hr_ticket_sla_warning', params: ['user_name', 'ticket_number', 'remaining_time', 'subject', 'sla_deadline', 'next_level'] }
        };

        // Intelligent routing: if media exists and org or system default has a media-specific template, use it; otherwise standard template
        const isTicketAlertVariant = templateEventKey === 'client_ticket_created' || templateEventKey === 'critical_ticket_created';
        const hasMediaTemplate = Boolean(
            templatesMap[`${templateEventKey}_media`] ||
            DEFAULT_TEMPLATES[`${templateEventKey}_media`] ||
            (isTicketAlertVariant && (templatesMap['ticket_created_media'] || DEFAULT_TEMPLATES['ticket_created_media']))
        );
        const resolvedTemplateKey = (options.mediaUrl && hasMediaTemplate)
            ? `${templateEventKey}_media`
            : templateEventKey;

        const template = templatesMap[resolvedTemplateKey]
            || templatesMap[templateEventKey]
            || (isTicketAlertVariant && options.mediaUrl ? templatesMap['ticket_created_media'] : undefined)
            || (isTicketAlertVariant ? templatesMap['ticket_created'] : undefined)
            || DEFAULT_TEMPLATES[resolvedTemplateKey]
            || DEFAULT_TEMPLATES[templateEventKey];
        if (!template?.campaign_name) {
            console.warn(`[WhatsAppEventProcessor] No whatsapp_templates entry for "${resolvedTemplateKey}" in org ${organizationId}, skipping`);
            return [];
        }

        // Canonical parameter signatures for Meta / AiSensy approved templates
        const CANONICAL_CAMPAIGN_PARAMS: Record<string, string[]> = {
            ...Object.fromEntries(Object.values(REIMB_WHATSAPP_TEMPLATES).filter(template => template.campaign_name).map(template => [template.campaign_name, template.params])),
            'requisition_submitted_v1': ['user_name', 'property', 'month', 'year', 'items_count', 'total_amount', 'requested_by'],
            'monthly_requisition_uploaded': ['user_name', 'property', 'month', 'year', 'items_count', 'total_amount', 'requested_by'],

            'requisition_approval_requested_v1': ['approver_name', 'property', 'month', 'year', 'vendor_name', 'total_amount', 'notes'],
            'requisition_approval_requested': ['approver_name', 'property', 'month', 'year', 'vendor_name', 'total_amount', 'notes'],

            'requisition_status_updated_v1': ['user_name', 'property', 'month', 'year', 'status', 'approver_name', 'total_amount', 'remarks'],
            'requisition_status_updated': ['user_name', 'property', 'month', 'year', 'status', 'approver_name', 'total_amount', 'remarks'],

            'requisition_po_issued_v1': ['user_name', 'month', 'year', 'property', 'vendor_name', 'po_number', 'total_amount'],
            'requisition_po_issued': ['user_name', 'month', 'year', 'property', 'vendor_name', 'po_number', 'total_amount'],

            'meeting_room_booked_v4': ['user_name', 'room_name', 'property', 'date', 'start_time', 'end_time', 'booker', 'booker_phone'],
            'meeting_room_booked_v3': ['user_name', 'room_name', 'property', 'date', 'start_time', 'end_time', 'booker', 'booker_phone'],
            'meeting_room_booked': ['user_name', 'room_name', 'property', 'date', 'start_time', 'end_time', 'booker', 'booker_phone'],

            'meeting_room_cancelled_v2': ['user_name', 'room_name', 'property', 'date', 'start_time', 'end_time', 'booker'],
            'meeting_room_cancelled': ['user_name', 'room_name', 'property', 'date', 'start_time', 'end_time', 'booker'],

            'meeting_room_start_reminder_v1': ['user_name', 'room_name', 'property', 'remaining_minutes', 'start_time'],
            'meeting_room_start_reminder': ['user_name', 'room_name', 'property', 'remaining_minutes', 'start_time'],
            'meeting_room_end_reminder_v1': ['user_name', 'room_name', 'property', 'remaining_minutes', 'end_time'],
            'meeting_room_end_reminder': ['user_name', 'room_name', 'property', 'remaining_minutes', 'end_time'],

            'crm_lead_created_v1': ['user_name', 'company_name', 'contact_person', 'phone', 'source', 'property_interest'],
            'lead_created': ['user_name', 'company_name', 'contact_person', 'phone', 'source', 'property_interest'],

            'crm_lead_assigned_v1': ['user_name', 'company_name', 'contact_person', 'phone', 'property_interest', 'next_followup'],
            'lead_assigned': ['user_name', 'company_name', 'contact_person', 'phone', 'property_interest', 'next_followup'],

            'ticket_created_v3': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone', 'ticket_id'],
            'ticket_created_v3_media': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone'],
            'ticket_created': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone', 'ticket_id'],
            'ticket_created_media': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone'],
            'client_ticket_created': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone', 'ticket_id'],
            'client_ticket_created_media': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone'],
            'critical_ticket_created': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone', 'ticket_id'],
            'critical_ticket_created_media': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone', 'assigned_to', 'assigned_to_phone'],

            'ticket_reply_v1': ['user_name', 'replied_by', 'ticket_number', 'title', 'reply_text'],
            'ticket_reply': ['user_name', 'replied_by', 'ticket_number', 'title', 'reply_text'],

            'ticket_assigned_v2': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone'],
            'ticket_assigned_v1': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone'],
            'ticket_assigned': ['user_name', 'ticket_number', 'title', 'property', 'priority', 'raised_by', 'raised_by_phone'],

            'ticket_completed_v1': ['user_name', 'ticket_number', 'title', 'property', 'resolved_by'],
            'ticket_completed_v1_media': ['user_name', 'ticket_number', 'title', 'property', 'resolved_by'],
            'ticket_completed': ['user_name', 'ticket_number', 'title', 'property', 'resolved_by'],
            'ticket_completed_media': ['user_name', 'ticket_number', 'title', 'property', 'resolved_by'],

            'ai_property_report_v1': ['user_name', 'org_name', 'date', 'critical_count', 'open_count', 'resolved_count', 'electricity_kwh', 'dg_liters', 'ppm_completed', 'ppm_missed', 'sop_compliance', 'property_summary', 'ai_insights'],
            'daily_property_report': ['user_name', 'org_name', 'date', 'critical_count', 'open_count', 'resolved_count', 'electricity_kwh', 'dg_liters', 'ppm_completed', 'ppm_missed', 'sop_compliance', 'property_summary', 'ai_insights'],

            'material_request_created_v4': ['user_name', 'ticket_number', 'property', 'requested_by', 'requester_phone', 'items_summary', 'ticket_id'],
            'material_request_created_v3': ['user_name', 'ticket_number', 'property', 'requested_by', 'requester_phone', 'items_summary', 'ticket_id'],
            'material_request_created': ['user_name', 'ticket_number', 'property', 'requested_by', 'requester_phone', 'items_summary', 'ticket_id'],

            'comparative_approval_requested_v1': ['user_name', 'uploaded_by', 'ticket_number', 'title', 'property', 'total_cost', 'notes'],
            'comparative_approval_requested': ['user_name', 'uploaded_by', 'ticket_number', 'title', 'property', 'total_cost', 'notes'],
            'comparative_uploaded_v1': ['user_name', 'uploaded_by', 'ticket_number', 'title', 'property', 'total_cost', 'notes'],
            'comparative_uploaded': ['user_name', 'uploaded_by', 'ticket_number', 'title', 'property', 'total_cost', 'notes'],

            'comparative_uploaded_info_v1': ['user_name', 'uploaded_by', 'ticket_number', 'title', 'property', 'total_cost', 'approver_name', 'notes'],
            'comparative_uploaded_info': ['user_name', 'uploaded_by', 'ticket_number', 'title', 'property', 'total_cost', 'approver_name', 'notes'],

            'comparative_approved_v1': ['user_name', 'ticket_number', 'title', 'property', 'approved_by', 'total_cost', 'approver_comment', 'ticket_id'],
            'comparative_approved': ['user_name', 'ticket_number', 'title', 'property', 'approved_by', 'total_cost', 'approver_comment', 'ticket_id'],

            'comparative_rejected_v1': ['user_name', 'ticket_number', 'title', 'property', 'total_cost', 'action_by', 'rejection_reason', 'ticket_id'],
            'comparative_rejected': ['user_name', 'ticket_number', 'title', 'property', 'total_cost', 'action_by', 'rejection_reason', 'ticket_id'],

            'vendor_revenue_recorded_v1': ['user_name', 'shop_name', 'property_name', 'date', 'revenue_amount', 'commission_rate', 'commission_due', 'property_id'],
            'vendor_revenue_recorded': ['user_name', 'shop_name', 'property_name', 'date', 'revenue_amount', 'commission_rate', 'commission_due', 'property_id'],
            'vendor_revenue_reminder_v1': ['user_name', 'shop_name', 'property_name', 'date', 'property_id'],
            'vendor_revenue_reminder': ['user_name', 'shop_name', 'property_name', 'date', 'property_id'],
            'vendor_revenue_pending_digest_v1': ['user_name', 'property_name', 'date', 'total_vendors', 'submitted_count', 'pending_count', 'pending_list', 'property_id'],
            'vendor_revenue_pending_digest': ['user_name', 'property_name', 'date', 'total_vendors', 'submitted_count', 'pending_count', 'pending_list', 'property_id'],

            'material_delivered_v1': ['user_name', 'ticket_number', 'title', 'property', 'delivered_items', 'verified_by', 'ticket_id'],
            'material_delivered_v': ['user_name', 'ticket_number', 'title', 'property', 'delivered_items', 'verified_by', 'ticket_id'],
            'material_delivered': ['user_name', 'ticket_number', 'title', 'property', 'delivered_items', 'verified_by', 'ticket_id'],

            'procurement_vendor_tag_v1': ['user_name', 'ticket_number', 'title', 'property', 'tagged_by', 'note', 'assigned_procurement', 'ticket_id'],
            'procurement_vendor_tag': ['user_name', 'ticket_number', 'title', 'property', 'tagged_by', 'note', 'assigned_procurement', 'ticket_id'],

            'procurement_vendor_aligned_v1': ['user_name', 'ticket_number', 'title', 'property', 'vendor_details', 'arranged_by', 'ticket_id'],
            'procurement_vendor_aligned': ['user_name', 'ticket_number', 'title', 'property', 'vendor_details', 'arranged_by', 'ticket_id'],

            'reminder_ppm_v2': ['user_name', 'system_name', 'property', 'due_date', 'vendor_name', 'location'],
            'reminder_ppm': ['user_name', 'system_name', 'property', 'due_date', 'vendor_name', 'location'],
            'ppm_reminder': ['user_name', 'system_name', 'property', 'due_date', 'vendor_name', 'location'],

            'reminder_ticket_sla_v1': ['user_name', 'ticket_number', 'title', 'property', 'sla_deadline', 'priority', 'assignee_name'],
            'reminder_ticket_sla': ['user_name', 'ticket_number', 'title', 'property', 'sla_deadline', 'priority', 'assignee_name'],

            'reminder_lead_followup_v1': ['user_name', 'company_name', 'contact_person', 'phone', 'followup_time', 'lead_id'],
            'reminder_lead_followup': ['user_name', 'company_name', 'contact_person', 'phone', 'followup_time', 'lead_id'],

            'fms_welcome_onboarding_v1': ['user_name', 'helpdesk_contact'],

            'checklist_slot_reminder_v1': ['user_name', 'checklist_name', 'property', 'due_time', 'property_id'],
            'checklist_slot_reminder_v2': ['user_name', 'checklist_name', 'property', 'due_time', 'property_id'],
            'checklist_slot_reminder': ['user_name', 'checklist_name', 'property', 'due_time', 'property_id'],

            'checklist_started_v1': ['user_name', 'checklist_name', 'property', 'start_time'],
            'checklist_started': ['user_name', 'checklist_name', 'property', 'start_time'],

            'checklist_completed_v1': ['user_name', 'checklist_name', 'property', 'completed_by', 'time'],
            'checklist_completed': ['user_name', 'checklist_name', 'property', 'completed_by', 'time'],

            'checklist_overdue_alert_v1': ['user_name', 'checklist_name', 'property', 'slot_time'],
            'checklist_overdue_alert_v2': ['checklist_name', 'property', 'slot_time'],
            'checklist_overdue_alert': ['checklist_name', 'property', 'slot_time'],

            'checklist_rated_v1': ['user_name', 'checklist_name', 'property', 'rating', 'rater_name'],
            'checklist_rated': ['user_name', 'checklist_name', 'property', 'rating', 'rater_name'],

            'visitor_approval_requested_v1': ['user_name', 'visitor_name', 'coming_from', 'category', 'property', 'checkin_time'],
            'visitor_approval_requested': ['user_name', 'visitor_name', 'coming_from', 'category', 'property', 'checkin_time'],

            'visitor_approved_v1': ['user_name', 'visitor_name', 'whom_to_meet', 'property', 'approved_by'],
            'visitor_approved': ['user_name', 'visitor_name', 'whom_to_meet', 'property', 'approved_by'],

            'visitor_rejected_v1': ['user_name', 'visitor_name', 'whom_to_meet', 'property', 'rejected_by'],
            'visitor_rejected': ['user_name', 'visitor_name', 'whom_to_meet', 'property', 'rejected_by'],

            'hr_ticket_created_submitter_v2': ['user_name', 'ticket_number', 'category', 'date', 'assigned_owner'],
            'hr_ticket_submitted_v2': ['user_name', 'ticket_number', 'category', 'date', 'assigned_owner'],
            'hr_ticket_created_submitter': ['user_name', 'ticket_number', 'category', 'date', 'assigned_owner'],
            'hr_grievance_created_emp': ['user_name', 'ticket_number', 'category', 'date', 'assigned_owner'],
            'hr_ticket_assigned_handler_v2': ['user_name', 'ticket_number', 'level', 'category', 'submitter', 'subject', 'sla_deadline'],
            'hr_ticket_assigned_v2': ['user_name', 'ticket_number', 'level', 'category', 'submitter', 'subject', 'sla_deadline'],
            'hr_ticket_assigned_handler': ['user_name', 'ticket_number', 'level', 'category', 'submitter', 'subject', 'sla_deadline'],
            'hr_grievance_assigned_mgr': ['user_name', 'ticket_number', 'level', 'category', 'submitter', 'subject', 'sla_deadline'],
            'hr_ticket_escalated_handler': ['user_name', 'ticket_number', 'level', 'reason', 'category', 'submitter', 'subject', 'previous_level'],
            'hr_grievance_level_escalated': ['user_name', 'ticket_number', 'level', 'reason', 'category', 'submitter', 'subject', 'previous_level'],
            'hr_ticket_comment_added': ['user_name', 'ticket_number', 'commenter_name', 'comment_snippet', 'date'],
            'hr_grievance_comment_added': ['user_name', 'ticket_number', 'commenter_name', 'comment_snippet', 'date'],
            'hr_ticket_resolved_ack': ['user_name', 'ticket_number', 'resolver_name', 'resolution_note', 'date'],
            'hr_grievance_status_resolved': ['user_name', 'ticket_number', 'resolver_name', 'resolution_note', 'date'],
            'hr_ticket_acknowledged_closed': ['user_name', 'submitter_name', 'ticket_number', 'subject', 'date'],
            'hr_ticket_reportee_alert': ['user_name', 'ticket_number', 'reportee_name', 'subject', 'category_name', 'date'],
            'hr_ticket_sla_warning': ['user_name', 'ticket_number', 'remaining_time', 'subject', 'sla_deadline', 'next_level'],
            'hr_grievance_sla_warning': ['user_name', 'ticket_number', 'remaining_time', 'subject', 'sla_deadline', 'next_level']
        };

        const paramKeys = CANONICAL_CAMPAIGN_PARAMS[template.campaign_name]
            || CANONICAL_CAMPAIGN_PARAMS[templateEventKey]
            || template.params
            || [];

        // If using a text-only template, do not pass mediaUrl to prevent Meta API template mismatch
        const isMediaTemplate = template.campaign_name.includes('media') || !!template.is_media;
        const effectiveMediaUrl = isMediaTemplate ? (options.mediaUrl || undefined) : undefined;
        const effectiveMediaType = isMediaTemplate ? options.mediaType : undefined;

        // For meeting room bookings:
        // - Booker / Requester receives v4 template (hospitality notice without staff refreshment directive)
        // - Staff roles AND specific added users (+ Add user...) receive v3 template (staff operational directive: "Please ensure facilities and refreshments are arranged")
        const isMeetingRoomBooked = templateEventKey === 'meeting_room_booked';
        const requesterId = (isMeetingRoomBooked && contextualUserIds?.requesterId)
            ? String(contextualUserIds.requesterId).trim()
            : null;

        // Dispatch per recipient to personalize `user_name` / `approver_name` with recipient's actual name
        for (const recipient of recipients) {
            let recipientTemplateName = template.campaign_name;
            let currentParamKeys = paramKeys;

            if (isMeetingRoomBooked) {
                const isRequester = Boolean(requesterId && recipient.id === requesterId);
                if (isRequester) {
                    // Only the actual booker/requester receives v4
                    recipientTemplateName = templatesMap['meeting_room_booked_v4']?.campaign_name || 'meeting_room_booked_v4';
                } else {
                    // Staff, property admins, and specific added users (+ Add user...) receive v3
                    recipientTemplateName = templatesMap['meeting_room_booked_v3']?.campaign_name || templatesMap['meeting_room_booked']?.campaign_name || 'meeting_room_booked_v3';
                }
                currentParamKeys = CANONICAL_CAMPAIGN_PARAMS[recipientTemplateName] || paramKeys;
            }

            const recipientName = recipient.name?.trim() || paramValues['user_name'] || 'Team';

            const recipientParamValues: Record<string, string> = {
                ...paramValues,
                user_name: recipientName,
                // Only personalize approver_name when it is the leading greeting param; otherwise keep the actual approver.
                approver_name: currentParamKeys[0] === 'approver_name'
                    ? (recipient.name?.trim() || paramValues['approver_name'] || 'Approver')
                    : (paramValues['approver_name']?.trim() || recipient.name?.trim() || 'Approver')
            };

            const orderedParams: string[] = currentParamKeys.map((key: string) => {
                let value = recipientParamValues[key];
                // Resolve aliases if direct key is empty
                if (value === undefined || value === null || String(value).trim() === '') {
                    if (key === 'approver_name') value = recipientParamValues['user_name'] || recipientParamValues['action_by'] || 'Approver';
                    else if (key === 'user_name') value = recipientParamValues['approver_name'] || recipientParamValues['requested_by'] || recipientParamValues['uploaded_by'] || 'Procurement Team';
                    else if (key === 'requested_by') value = recipientParamValues['uploaded_by'] || recipientParamValues['user_name'] || 'Site Admin';
                    else if (key === 'remarks') value = recipientParamValues['notes'] || recipientParamValues['approver_comment'] || recipientParamValues['rejection_reason'] || 'No remarks';
                    else if (key === 'notes') value = recipientParamValues['remarks'] || recipientParamValues['approver_comment'] || 'Vendor quote attached';
                    else if (key === 'total_amount') value = recipientParamValues['total_cost'] || recipientParamValues['total_po_amount'] || recipientParamValues['amount'] || '0';
                    else if (key === 'vendor_name') value = recipientParamValues['vendor'] || recipientParamValues['selected_vendor'] || 'Selected Vendor';
                }
                return sanitizeWhatsAppParam(value, key);
            });

            await WhatsAppQueueService.enqueue({
                userIds: [recipient.id],
                message: summaryMessage,
                eventType: templateEventKey.toUpperCase(),
                organizationId,
                propertyId: propertyId || undefined,
                templateName: recipientTemplateName,
                templateParams: orderedParams,
                entityId: entityId || undefined,
                mediaUrl: effectiveMediaUrl,
                mediaType: effectiveMediaType,
                durableBatch: options.durableBatch
            });
        }

        return recipients;
    },

    async buildTicketCreatedAlertContext(payload: any) {
        const ticketId = payload.ticket_id || payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('tickets')
            .select('*, property:properties(id, name, organization_id), raised_by_user:users!tickets_raised_by_fkey(id, full_name, phone, email), assigned_to_user:users!tickets_assigned_to_fkey(id, full_name, phone, email)')
            .eq('id', ticketId)
            .maybeSingle();

        const propertyName = ticket?.property?.name || await this.getPropertyName(payload.property_id);
        const orgId = ticket?.property?.organization_id || payload.organization_id;
        const propId = ticket?.property_id || payload.property_id;
        const raiserId = ticket?.raised_by || payload.raised_by || null;
        const assigneeId = ticket?.assigned_to || payload.assigned_to || null;

        const raiser = await this.getUserDetails(raiserId, ticket?.raised_by_user);
        const assignee = await this.getUserDetails(assigneeId, ticket?.assigned_to_user);
        const photoBeforeUrl = ticket?.photo_before_url || payload.photo_before_url || null;
        const ticketNumber = ticket?.ticket_number || payload.ticket_number || 'N/A';
        const title = ticket?.title || payload.title || 'Support Request';
        const priority = ticket?.priority || payload.priority || 'Medium';

        return {
            ticketId,
            ticket,
            orgId,
            propId,
            raiserId,
            assigneeId,
            baseDispatchOptions: {
                organizationId: orgId,
                propertyId: propId,
                entityId: ticketId,
                mediaUrl: photoBeforeUrl,
                mediaType: (photoBeforeUrl ? 'image' : undefined) as 'image' | undefined,
                paramValues: {
                    user_name: 'Team',
                    ticket_number: ticketNumber,
                    title,
                    property: propertyName,
                    priority,
                    raised_by: raiser.name,
                    raised_by_phone: raiser.phone || 'N/A',
                    assigned_to: assignee.name || 'Unassigned',
                    assigned_to_phone: assignee.phone || 'N/A',
                    ticket_id: ticketId || ''
                },
                summaryMessage: `New ticket #${ticketNumber} (${title}) at ${propertyName} — Raised by ${raiser.name} (${raiser.phone || 'N/A'})`,
                contextualUserIds: {
                    requesterId: raiserId,
                    assigneeId
                }
            }
        };
    },

    async handleCriticalTicketEscalated(payload: any): Promise<void> {
        const ctx = await this.buildTicketCreatedAlertContext(payload);
        if (!ctx.orgId) return;
        await this.dispatch({
            ...ctx.baseDispatchOptions,
            featureKey: 'critical_ticket_created',
            templateEventKey: 'critical_ticket_created',
            summaryMessage: `CRITICAL priority ticket #${ctx.baseDispatchOptions.paramValues.ticket_number} (${ctx.baseDispatchOptions.paramValues.title}) at ${ctx.baseDispatchOptions.paramValues.property}`
        });
    },

    async handleTicketCreated(payload: any): Promise<void> {
        const ctx = await this.buildTicketCreatedAlertContext(payload);
        const { ticket, orgId, propId, raiserId, assigneeId, baseDispatchOptions } = ctx;

        const dispatchedUserIds = new Set<string>();
        const dispatchedPhones = new Set<string>();
        const recordDispatched = (users: ResolvedWhatsAppUser[]) => {
            users.forEach(u => {
                if (u.id) dispatchedUserIds.add(u.id);
                const phoneKey = normalizePhoneKey(u.phone);
                if (phoneKey) dispatchedPhones.add(phoneKey);
            });
        };

        // 1. Dispatch "ticket_created" to Admins & Requester (excluding the assigned person)
        const standardSent = await this.dispatch({
            ...baseDispatchOptions,
            featureKey: 'ticket_created',
            templateEventKey: 'ticket_created',
            contextualUserIds: { requesterId: raiserId },
            excludeUserIds: assigneeId ? [assigneeId] : []
        });
        recordDispatched(standardSent);

        // 2. Dispatch "client_ticket_created" to selected Omnichannel users when raised by a client/tenant
        const isClientRaised = await isTicketRaisedByClient({
            supabase: supabaseAdmin,
            raisedBy: raiserId,
            propertyId: propId,
            organizationId: orgId,
            isInternal: isInternalTicket(ticket, payload)
        });
        if (isClientRaised) {
            const clientSent = await this.dispatch({
                ...baseDispatchOptions,
                featureKey: 'client_ticket_created',
                templateEventKey: 'client_ticket_created',
                excludeUserIds: Array.from(dispatchedUserIds),
                excludePhones: Array.from(dispatchedPhones)
            });
            recordDispatched(clientSent);
        }

        // 3. Dispatch "critical_ticket_created" to selected Omnichannel users when priority is critical
        if (isCriticalPriority(ticket?.priority || payload.priority)) {
            const criticalSent = await this.dispatch({
                ...baseDispatchOptions,
                featureKey: 'critical_ticket_created',
                templateEventKey: 'critical_ticket_created',
                excludeUserIds: Array.from(dispatchedUserIds),
                excludePhones: Array.from(dispatchedPhones)
            });
            recordDispatched(criticalSent);
        }

        // 4. If ticket has an assigned person upon creation, send the dedicated "ticket_assigned_v1" template ONLY to the assigned technician
        if (assigneeId) {
            await this.handleTicketAssigned(payload);
        }
    },

    async handleTicketAssigned(payload: any): Promise<void> {
        const ticketId = payload.ticket_id || payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('tickets')
            .select('*, property:properties(id, name, organization_id), raised_by_user:users!tickets_raised_by_fkey(id, full_name, phone, email), assigned_to_user:users!tickets_assigned_to_fkey(id, full_name, phone, email)')
            .eq('id', ticketId)
            .maybeSingle();

        const assignedToId = ticket?.assigned_to || payload.assigned_to;
        if (!assignedToId) return;

        const propertyName = ticket?.property?.name || await this.getPropertyName(payload.property_id);
        const orgId = ticket?.property?.organization_id || payload.organization_id;
        const propId = ticket?.property_id || payload.property_id;

        const raiser = await this.getUserDetails(ticket?.raised_by || payload.raised_by, ticket?.raised_by_user);
        const assignee = await this.getUserDetails(assignedToId, ticket?.assigned_to_user);

        await this.dispatch({
            featureKey: 'ticket_assigned',
            templateEventKey: 'ticket_assigned',
            organizationId: orgId,
            propertyId: propId,
            entityId: ticketId,
            paramValues: {
                user_name: assignee.name || 'Technician',
                ticket_number: ticket?.ticket_number || payload.ticket_number || 'N/A',
                title: ticket?.title || payload.title || 'Support Request',
                property: propertyName,
                priority: ticket?.priority || payload.priority || 'Medium',
                raised_by: raiser.name,
                raised_by_phone: raiser.phone || 'N/A',
                requester: raiser.name,
                requester_phone: raiser.phone || 'N/A',
                target_sla: (ticket?.sla_deadline || payload.sla_deadline) ? formatWhatsAppDateTime(ticket?.sla_deadline || payload.sla_deadline) : 'Standard SLA',
                ticket_id: ticketId || ''
            },
            summaryMessage: `Ticket #${ticket?.ticket_number || payload.ticket_number || 'N/A'} (${ticket?.title || payload.title}) assigned to ${assignee.name}`,
            contextualUserIds: { assigneeId: assignedToId }
        });
    },

    async handleTicketCompleted(payload: any): Promise<void> {
        const ticketId = payload.ticket_id || payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('tickets')
            .select('*, property:properties(id, name, organization_id), raised_by_user:users!tickets_raised_by_fkey(id, full_name, phone, email), assigned_to_user:users!tickets_assigned_to_fkey(id, full_name, phone, email)')
            .eq('id', ticketId)
            .maybeSingle();

        const propertyName = ticket?.property?.name || await this.getPropertyName(payload.property_id);
        const orgId = ticket?.property?.organization_id || payload.organization_id;
        const propId = ticket?.property_id || payload.property_id;

        const raiser = await this.getUserDetails(ticket?.raised_by || payload.raised_by, ticket?.raised_by_user);
        const completer = await this.getUserDetails(payload.assigned_to || payload.updated_by || payload.action_by || ticket?.assigned_to, ticket?.assigned_to_user);

        const photoAfterUrl = ticket?.photo_after_url || payload.photo_after_url || null;

        await this.dispatch({
            featureKey: 'ticket_completed',
            templateEventKey: 'ticket_completed',
            organizationId: orgId,
            propertyId: propId,
            entityId: ticketId,
            mediaUrl: photoAfterUrl,
            mediaType: photoAfterUrl ? 'image' : undefined,
            paramValues: {
                user_name: raiser.name || 'Requester',
                ticket_number: ticket?.ticket_number || payload.ticket_number || 'N/A',
                title: ticket?.title || payload.title || 'Support Request',
                property: propertyName,
                resolved_by: completer.name || 'Technician',
                work_note: payload.resolution_note || payload.resolution_notes || ticket?.resolution_notes || ticket?.description || 'Service completed successfully.',
                ticket_id: ticketId || ''
            },
            summaryMessage: `Ticket #${ticket?.ticket_number || payload.ticket_number || 'N/A'} (${ticket?.title || payload.title}) resolved at ${propertyName} by ${completer.name}`,
            contextualUserIds: { requesterId: ticket?.raised_by || payload.raised_by }
        });
    },

    /**
     * A reply on a ticket. Who gets it was already decided by the DB trigger on ticket_comments (fn_ticket_comments_outbox),
     * so the rules live in one place for web, mobile and WhatsApp replies.
     * entityId is the COMMENT id: with the ticket id a second quick reply would be dropped by the queue's 2-minute dedup.
     * durableBatch stops a retried outbox event from sending the same comment again, however late the retry runs.
     */
    async handleTicketReply(payload: any): Promise<void> {
        if (!payload.comment_id) return;

        const ctx = await resolveTicketReplyContext(payload);
        if (!ctx.organizationId) return;

        const { data: sender } = await supabaseAdmin
            .from('users')
            .select('full_name')
            .eq('id', payload.sender_id)
            .maybeSingle();

        const repliedBy = sender?.full_name || 'Team Member';
        const ticketNumber = ctx.ticketNumber;
        const reply = sanitizeWhatsAppParam(payload.message, 'reply_text');

        await this.dispatch({
            featureKey: 'ticket_reply',
            templateEventKey: 'ticket_reply',
            organizationId: ctx.organizationId,
            propertyId: ctx.propertyId,
            entityId: payload.comment_id,
            durableBatch: true,
            paramValues: {
                user_name: 'Team',
                replied_by: repliedBy,
                ticket_number: ticketNumber,
                title: ctx.title,
                reply_text: reply.length > 300 ? `${reply.slice(0, 297)}...` : reply
            },
            summaryMessage: `${repliedBy} replied on ticket #${ticketNumber}`,
            // Who actually receives this is the Omnichannel rule's call (roles, added users,
            // notify_requester / notify_assignee). The person who wrote the comment never does.
            contextualUserIds: {
                ...(ctx.requesterId ? { requesterId: ctx.requesterId } : {}),
                ...(ctx.assigneeId ? { assigneeId: ctx.assigneeId } : {})
            },
            excludeUserIds: ctx.senderId ? [ctx.senderId] : []
        });
    },


    async handleMeetingRoomEvent(payload: any, isCancellation: boolean): Promise<void> {
        let propertyId = payload.property_id;
        const meetingRoomId = payload.meeting_room_id;

        if (!propertyId && meetingRoomId) {
            const { data: room } = await supabaseAdmin
                .from('meeting_rooms')
                .select('property_id')
                .eq('id', meetingRoomId)
                .maybeSingle();
            if (room?.property_id) {
                propertyId = room.property_id;
            }
        }

        if (!propertyId) return;

        const { data: property } = await supabaseAdmin
            .from('properties')
            .select('organization_id, name')
            .eq('id', propertyId)
            .maybeSingle();

        if (!property?.organization_id) return;

        const roomName = await this.getRoomName(meetingRoomId);
        const booker = await this.getUserDetails(payload.user_id);
        const formattedDate = formatWhatsAppDate(payload.booking_date);
        const formattedStartTime = formatTimeString(payload.start_time);
        const formattedEndTime = formatTimeString(payload.end_time);

        // Fetch company name and remaining credits if the booking or user is linked to a client company
        let companyName = '';
        let remainingHours: number | null = null;
        let effectiveCompanyId = payload.company_id || null;
        if (!effectiveCompanyId && payload.id) {
            const { data: bookingRow } = await supabaseAdmin
                .from('meeting_room_bookings')
                .select('company_id')
                .eq('id', payload.id)
                .maybeSingle();
            effectiveCompanyId = bookingRow?.company_id || null;
        }
        if (!effectiveCompanyId && payload.user_id) {
            const { data: member } = await supabaseAdmin
                .from('company_members')
                .select('company_id')
                .eq('user_id', payload.user_id)
                .maybeSingle();
            effectiveCompanyId = member?.company_id || null;
        }

        if (effectiveCompanyId) {
            const { data: comp } = await supabaseAdmin
                .from('companies')
                .select('name')
                .eq('id', effectiveCompanyId)
                .maybeSingle();
            if (comp?.name) companyName = comp.name;

            const { data: creditRow } = await supabaseAdmin
                .from('meeting_room_credits')
                .select('remaining_hours')
                .eq('property_id', propertyId)
                .eq('company_id', effectiveCompanyId)
                .maybeSingle();
            if (creditRow && creditRow.remaining_hours !== null && creditRow.remaining_hours !== undefined) {
                remainingHours = Number(creditRow.remaining_hours);
            }
        } else if (payload.user_id) {
            const { data: creditRow } = await supabaseAdmin
                .from('meeting_room_credits')
                .select('remaining_hours')
                .eq('property_id', propertyId)
                .eq('user_id', payload.user_id)
                .maybeSingle();
            if (creditRow && creditRow.remaining_hours !== null && creditRow.remaining_hours !== undefined) {
                remainingHours = Number(creditRow.remaining_hours);
            }
        }

        const creditsInfo = remainingHours !== null ? `${remainingHours} hrs left` : '';
        const clientCompanyInfo = companyName
            ? (creditsInfo ? `${companyName} • ${creditsInfo}` : companyName)
            : (creditsInfo ? `${creditsInfo}` : '');

        // In existing Meta template (v3/v4), {{7}} is `booker`.
        // Enrich booker string with company name and remaining credits so clients and admins see it without modifying the approved Meta template structure.
        const bookerDisplay = clientCompanyInfo
            ? `${booker.name} (${clientCompanyInfo})`
            : booker.name;

        const paramValues: Record<string, string> = {
            user_name: 'Front Desk / Admin',
            room_name: roomName,
            property: property.name || 'Site Property',
            date: formattedDate,
            start_time: formattedStartTime,
            end_time: formattedEndTime,
            booker: bookerDisplay,
            booker_phone: booker.phone || 'N/A',
            cancelled_by: booker.name,
            company_name: companyName,
            credits_left: creditsInfo
        };

        const summaryMessage = isCancellation
            ? `Meeting room cancelled: ${roomName} on ${formattedDate} at ${formattedStartTime}`
            : `Meeting room booked: ${roomName} at ${property.name} on ${formattedDate} (${formattedStartTime} - ${formattedEndTime}) by ${bookerDisplay}`;

        // Resolve any attendee emails into user IDs so custom invited users receive the v4 template
        let attendeeEmail = payload.attendee_email;
        if (!attendeeEmail && payload.id) {
            const { data: bookingRow } = await supabaseAdmin
                .from('meeting_room_bookings')
                .select('attendee_email')
                .eq('id', payload.id)
                .maybeSingle();
            if (bookingRow?.attendee_email) {
                attendeeEmail = bookingRow.attendee_email;
            }
        }

        const extraUserIds: string[] = [];
        if (attendeeEmail) {
            const emails = String(attendeeEmail)
                .split(/[,;]+/)
                .map(e => e.trim().toLowerCase())
                .filter(e => e.includes('@'));
            if (emails.length > 0) {
                const { data: attendeeUsers } = await supabaseAdmin
                    .from('users')
                    .select('id')
                    .in('email', emails);
                if (attendeeUsers && attendeeUsers.length > 0) {
                    extraUserIds.push(...attendeeUsers.map((u: any) => u.id));
                }
            }
        }

        await this.dispatch({
            featureKey: isCancellation ? 'meeting_room_cancelled' : 'meeting_room_booked',
            templateEventKey: isCancellation ? 'meeting_room_cancelled' : 'meeting_room_booked',
            organizationId: property.organization_id,
            propertyId,
            entityId: payload.id,
            contextualUserIds: { requesterId: payload.user_id, extraUserIds },
            paramValues,
            summaryMessage
        });
    },

    async handleMeetingRoomReminderEvent(payload: any, reminderType: 'start' | 'end', remainingMinutes: number): Promise<void> {
        const bookingId = payload.id;
        const meetingRoomId = payload.meeting_room_id;
        const propertyId = payload.property_id;

        const { data: property } = await supabaseAdmin
            .from('properties')
            .select('id, name, organization_id')
            .eq('id', propertyId)
            .maybeSingle();

        if (!property?.organization_id) return;

        const { data: room } = await supabaseAdmin
            .from('meeting_rooms')
            .select('name')
            .eq('id', meetingRoomId)
            .maybeSingle();

        const roomName = room?.name || 'Meeting Room';
        const booker = await this.getUserDetails(payload.user_id);

        const formatTime = (timeStr: string) => {
            if (!timeStr) return '';
            const [hours, minutes] = timeStr.split(':');
            let h = parseInt(hours, 10);
            const ampm = h >= 12 ? 'PM' : 'AM';
            h = h % 12;
            h = h ? h : 12;
            return `${h.toString().padStart(2, '0')}:${minutes} ${ampm}`;
        };

        const formattedDate = payload.booking_date
            ? payload.booking_date.split('-').reverse().join('/')
            : '';
        const formattedStartTime = formatTime(payload.start_time);
        const formattedEndTime = formatTime(payload.end_time);

        const isEnd = reminderType === 'end';
        const featureKey = isEnd ? 'meeting_room_end_reminder' : 'meeting_room_start_reminder';

        const paramValues: Record<string, string> = {
            user_name: '', // Injected per recipient
            room_name: roomName,
            property: property.name || 'Property',
            remaining_minutes: String(remainingMinutes || 10),
            start_time: formattedStartTime,
            end_time: formattedEndTime,
            date: formattedDate,
            booker: booker.name,
            booker_phone: booker.phone || 'N/A'
        };

        const summaryMessage = isEnd
            ? `Meeting room ending soon: ${roomName} in ${remainingMinutes} mins (ends at ${formattedEndTime})`
            : `Upcoming meeting reminder: ${roomName} begins in ${remainingMinutes} mins (starts at ${formattedStartTime})`;

        await this.dispatch({
            featureKey,
            templateEventKey: featureKey,
            organizationId: property.organization_id,
            propertyId,
            entityId: bookingId,
            contextualUserIds: { requesterId: payload.user_id },
            paramValues,
            summaryMessage
        });
    },

    async handleMaterialRequestCreated(payload: any): Promise<void> {
        const requestId = payload.id;
        const ticketId = payload.ticket_id;

        const { data: ticket } = await supabaseAdmin
            .from('tickets')
            .select('id, ticket_number, property_id, organization_id, property:properties(name)')
            .eq('id', ticketId)
            .maybeSingle();

        const organizationId = payload.organization_id || ticket?.organization_id;
        const propertyId = payload.property_id || ticket?.property_id;
        const propertyName = (ticket as any)?.property?.name
            || (Array.isArray((ticket as any)?.property) ? (ticket as any).property[0]?.name : null)
            || await this.getPropertyName(propertyId);

        let itemsList: any[] = [];
        if (Array.isArray(payload.items) && payload.items.length > 0) {
            itemsList = payload.items;
        } else if (requestId) {
            const { data: mr } = await supabaseAdmin
                .from('material_requests')
                .select('items')
                .eq('id', requestId)
                .maybeSingle();
            if (mr && Array.isArray(mr.items) && mr.items.length > 0) {
                itemsList = mr.items;
            } else {
                const { data: separateItems } = await supabaseAdmin
                    .from('material_request_items')
                    .select('name, quantity')
                    .eq('request_id', requestId);
                if (separateItems && separateItems.length > 0) {
                    itemsList = separateItems;
                } else {
                    // Retry once after 500ms in case line items insertion was slightly delayed
                    await new Promise(r => setTimeout(r, 500));
                    const { data: mrRetry } = await supabaseAdmin
                        .from('material_requests')
                        .select('items')
                        .eq('id', requestId)
                        .maybeSingle();
                    if (mrRetry && Array.isArray(mrRetry.items) && mrRetry.items.length > 0) {
                        itemsList = mrRetry.items;
                    } else {
                        const { data: sepRetry } = await supabaseAdmin
                            .from('material_request_items')
                            .select('name, quantity')
                            .eq('request_id', requestId);
                        if (sepRetry && sepRetry.length > 0) itemsList = sepRetry;
                    }
                }
            }
        }

        const itemsSummary = (itemsList || []).length > 0
            ? (itemsList || []).map((i: any) => `${i.name || i.title || i.item_name || 'Item'} x${i.quantity || i.qty || 1}`).join(', ')
            : (payload.notes || payload.comment || 'Requested items');

        const requester = await this.getUserDetails(payload.requested_by);

        await this.dispatch({
            featureKey: 'material_request_created',
            templateEventKey: 'material_request_created',
            organizationId,
            propertyId,
            entityId: requestId,
            paramValues: {
                user_name: 'Procurement Team',
                property: propertyName,
                property_name: propertyName,
                ticket_number: ticket?.ticket_number || 'N/A',
                requester: requester.name,
                requested_by: requester.name,
                requester_phone: requester.phone || 'N/A',
                items_summary: itemsSummary,
                ticket_id: ticket?.id || ticketId || requestId
            },
            summaryMessage: `Material request created at ${propertyName} for ticket #${ticket?.ticket_number || 'N/A'} by ${requester.name} (${requester.phone || 'N/A'}): ${itemsSummary}`
        });
    },

    async handleComparativeUploaded(payload: any): Promise<void> {
        const requestId = payload.request_id || payload.id;
        const { data: request } = await supabaseAdmin
            .from('material_requests')
            .select(`
                id,
                requested_by,
                ticket:tickets(id, ticket_number, title, property_id, organization_id, property:properties(name)),
                requester:users!requested_by(full_name),
                assignee:users!assignee_uid(full_name)
            `)
            .eq('id', requestId)
            .maybeSingle();

        if (!request) return;

        const ticket = Array.isArray(request.ticket) ? request.ticket[0] : (request.ticket as any);
        const orgId = ticket?.organization_id;
        const propId = ticket?.property_id;
        const propName = ticket?.property?.name || 'Site Property';
        const uploaderName = (request.assignee as any)?.full_name || 'Procurement User';
        const approver = await this.getUserDetails(payload.approver_uid);

        // 1. Send Action Required Approval Notification to the Assigned Approver
        if (payload.approver_uid) {
            await this.dispatch({
                featureKey: 'comparative_uploaded',
                templateEventKey: 'comparative_approval_requested',
                organizationId: orgId,
                propertyId: propId,
                entityId: payload.id || requestId,
                paramValues: {
                    user_name: approver.name || 'Approver',
                    total_cost: String(payload.total_cost || '0'),
                    uploaded_by: uploaderName,
                    ticket_number: ticket?.ticket_number || 'N/A',
                    title: ticket?.title || 'Maintenance Request',
                    property: propName,
                    notes: payload.notes || 'Comparative quotes attached',
                    ticket_id: ticket?.id || requestId
                },
                summaryMessage: `Action Required: Comparative quote of ₹${(payload.total_cost || 0).toLocaleString()} uploaded for Ticket #${ticket?.ticket_number || 'N/A'} (Awaiting Approval)`,
                contextualUserIds: { approverId: payload.approver_uid }
            });
        }

        // 2. Send Informational Notice to Other Team Members & Requester
        await this.dispatch({
            featureKey: 'comparative_uploaded',
            templateEventKey: 'comparative_uploaded_info',
            organizationId: orgId,
            propertyId: propId,
            entityId: payload.id || requestId,
            paramValues: {
                user_name: 'Team Member',
                total_cost: String(payload.total_cost || '0'),
                uploaded_by: uploaderName,
                ticket_number: ticket?.ticket_number || 'N/A',
                title: ticket?.title || 'Maintenance Request',
                property: propName,
                approver_name: approver.name || 'Assigned Approver',
                notes: payload.notes || 'Comparative quotes attached',
                ticket_id: ticket?.id || requestId
            },
            summaryMessage: `Comparative quote of ₹${(payload.total_cost || 0).toLocaleString()} uploaded for Ticket #${ticket?.ticket_number || 'N/A'} (Assigned to ${approver.name})`,
            contextualUserIds: { requesterId: request.requested_by }
        });
    },

    async handleComparativeApproved(payload: any): Promise<void> {
        const requestId = payload.request_id || payload.id;
        const { data: request } = await supabaseAdmin
            .from('material_requests')
            .select(`
                id,
                ticket:tickets(id, ticket_number, title, property_id, organization_id, property:properties(name))
            `)
            .eq('id', requestId)
            .maybeSingle();

        if (!request) return;

        const ticket = Array.isArray(request.ticket) ? request.ticket[0] : (request.ticket as any);
        const approver = await this.getUserDetails(payload.action_by);

        await this.dispatch({
            featureKey: 'comparative_approved',
            templateEventKey: 'comparative_approved',
            organizationId: ticket?.organization_id,
            propertyId: ticket?.property_id,
            entityId: payload.id || requestId,
            paramValues: {
                user_name: 'Procurement Team',
                total_cost: String(payload.total_cost || '0'),
                ticket_number: ticket?.ticket_number || 'N/A',
                title: ticket?.title || 'Maintenance Request',
                property: ticket?.property?.name || 'Property',
                approved_by: approver.name,
                approver_comment: payload.approver_comment || 'Approved',
                ticket_id: ticket?.id || requestId
            },
            summaryMessage: `Comparative quote approved for Ticket #${ticket?.ticket_number || 'N/A'} by ${approver.name}`
        });
    },

    async handleComparativeRejected(payload: any): Promise<void> {
        const requestId = payload.request_id || payload.id;
        const { data: request } = await supabaseAdmin
            .from('material_requests')
            .select(`
                id,
                ticket:tickets(id, ticket_number, title, property_id, organization_id, property:properties(name))
            `)
            .eq('id', requestId)
            .maybeSingle();

        if (!request) return;

        const ticket = Array.isArray(request.ticket) ? request.ticket[0] : (request.ticket as any);
        const actionBy = await this.getUserDetails(payload.action_by);

        await this.dispatch({
            featureKey: 'comparative_rejected',
            templateEventKey: 'comparative_rejected',
            organizationId: ticket?.organization_id,
            propertyId: ticket?.property_id,
            entityId: payload.id || requestId,
            paramValues: {
                user_name: 'Procurement Team',
                total_cost: String(payload.total_cost || '0'),
                ticket_number: ticket?.ticket_number || 'N/A',
                title: ticket?.title || 'Maintenance Request',
                property: ticket?.property?.name || 'Property',
                action_by: actionBy.name,
                rejection_reason: payload.approver_comment || 'Revision required',
                ticket_id: ticket?.id || requestId
            },
            summaryMessage: `Comparative quote marked for revision on Ticket #${ticket?.ticket_number || 'N/A'}`
        });
    },

    async handleMaterialDelivered(payload: any): Promise<void> {
        const requestId = payload.request_id || payload.id;
        const { data: request } = await supabaseAdmin
            .from('material_requests')
            .select(`
                id,
                requested_by,
                ticket:tickets(id, ticket_number, title, property_id, organization_id, property:properties(name)),
                items:material_request_items(name, quantity)
            `)
            .eq('id', requestId)
            .maybeSingle();

        if (!request) return;

        const ticket = Array.isArray(request.ticket) ? request.ticket[0] : (request.ticket as any);
        let itemsList = (request.items as any[]) || [];
        if (!itemsList || itemsList.length === 0) {
            const { data: mr } = await supabaseAdmin.from('material_requests').select('items').eq('id', requestId).maybeSingle();
            if (mr && Array.isArray(mr.items)) itemsList = mr.items;
        }
        const itemsSummary = itemsList.map(i => `${i.name || i.title || i.item_name || 'Item'} x${i.quantity || i.qty || 1}`).join(', ') || 'Delivered materials';
        const verifier = await this.getUserDetails(payload.delivered_by || payload.action_by);

        await this.dispatch({
            featureKey: 'material_delivered',
            templateEventKey: 'material_delivered',
            organizationId: ticket?.organization_id,
            propertyId: ticket?.property_id,
            entityId: requestId,
            paramValues: {
                user_name: 'Site Team',
                ticket_number: ticket?.ticket_number || 'N/A',
                title: ticket?.title || 'Maintenance Request',
                property: ticket?.property?.name || 'Property',
                items_summary: itemsSummary,
                delivered_items: itemsSummary,
                verified_by: verifier.name || 'Store Incharge',
                ticket_id: ticket?.id || requestId
            },
            summaryMessage: `Materials delivered for Ticket #${ticket?.ticket_number || 'N/A'}: ${itemsSummary}`,
            contextualUserIds: { requesterId: request.requested_by }
        });
    },

    async handleRequisitionUploaded(payload: any): Promise<void> {
        const { organization_id, property_id, requisition_month, requisition_year, file_name, uploaded_by } = payload;
        const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const monthName = months[(requisition_month || 1) - 1] || 'Month';
        const propertyName = await this.getPropertyName(property_id);
        const uploader = await this.getUserDetails(uploaded_by);

        let floorTag = payload.floor_tag && payload.floor_tag !== 'All Floors' ? ` (${payload.floor_tag})` : '';
        let itemsCount = payload.items_count || payload.items?.length;
        let totalAmount = payload.total_amount || payload.total_estimated_amount;
        let isOverBudget = !!payload.is_over_budget;
        let overBudgetAmount = Number(payload.over_budget_amount) || 0;
        let budgetLimit = Number(payload.budget_limit) || 0;

        // If itemsCount, totalAmount, or budget info is missing, query the record
        if (payload.requisition_id && (!itemsCount || !totalAmount || !isOverBudget)) {
            try {
                const { data: req } = await supabaseAdmin
                    .from('property_monthly_requisitions')
                    .select('notes, floor_tag, total_estimated_amount, is_over_budget, budget_limit, over_budget_amount')
                    .eq('id', payload.requisition_id)
                    .maybeSingle();

                if (req) {
                    if (req.floor_tag && req.floor_tag !== 'All Floors' && !floorTag) {
                        floorTag = ` (${req.floor_tag})`;
                    }
                    if (req.total_estimated_amount && !totalAmount) {
                        totalAmount = Number(req.total_estimated_amount);
                    }
                    if (req.is_over_budget) isOverBudget = true;
                    if (req.over_budget_amount && !overBudgetAmount) overBudgetAmount = Number(req.over_budget_amount);
                    if (req.budget_limit && !budgetLimit) budgetLimit = Number(req.budget_limit);

                    let parsedNotes: any = null;
                    if (typeof req.notes === 'object' && req.notes !== null) {
                        parsedNotes = req.notes;
                    } else if (typeof req.notes === 'string' && req.notes.trim().length > 0) {
                        try {
                            parsedNotes = JSON.parse(req.notes);
                        } catch {}
                    }

                    if (parsedNotes) {
                        if (!itemsCount && parsedNotes.requested_items_count) {
                            itemsCount = parsedNotes.requested_items_count;
                        } else if (!itemsCount && parsedNotes.total_items_count) {
                            itemsCount = parsedNotes.total_items_count;
                        } else if (!itemsCount && Array.isArray(parsedNotes.items)) {
                            const reqCount = parsedNotes.items.filter((i: any) => (i.requested_qty || 0) > 0).length;
                            itemsCount = reqCount > 0 ? reqCount : parsedNotes.items.length;
                        }
                        if (!totalAmount && parsedNotes.total_estimated_amount) {
                            totalAmount = Number(parsedNotes.total_estimated_amount);
                        }
                        if (!isOverBudget && parsedNotes.is_over_budget) {
                            isOverBudget = true;
                        }
                        if (!overBudgetAmount && parsedNotes.over_budget_amount) {
                            overBudgetAmount = Number(parsedNotes.over_budget_amount);
                        }
                        if (!budgetLimit && parsedNotes.budget_limit) {
                            budgetLimit = Number(parsedNotes.budget_limit);
                        }
                    }
                }
            } catch (err) {
                console.warn('[Requisition Hydrate Error]:', err);
            }
        }

        const propertyDisplay = isOverBudget
            ? `${propertyName}${floorTag} [⚠️ OVER BUDGET]`
            : `${propertyName}${floorTag}`;

        const itemsCountDisplay = itemsCount ? `${itemsCount} line items` : 'Multiple line items';
        
        let totalAmountDisplay = totalAmount ? `${Number(totalAmount).toLocaleString('en-IN')}` : '0';
        if (isOverBudget && overBudgetAmount > 0) {
            totalAmountDisplay = `${totalAmountDisplay} (⚠️ Over Budget +₹${overBudgetAmount.toLocaleString('en-IN')})`;
        } else if (isOverBudget) {
            totalAmountDisplay = `${totalAmountDisplay} (⚠️ Over Budget)`;
        }

        await this.dispatch({
            featureKey: 'monthly_requisition_uploaded',
            templateEventKey: 'monthly_requisition_uploaded',
            organizationId: organization_id,
            propertyId: property_id,
            entityId: payload.requisition_id,
            contextualUserIds: { requesterId: uploaded_by },
            paramValues: {
                user_name: 'Procurement Team',
                property: propertyDisplay,
                month: monthName,
                year: String(requisition_year || new Date().getFullYear()),
                items_count: itemsCountDisplay,
                total_amount: totalAmountDisplay,
                requested_by: uploader.name || 'Site Admin',
                file_name: file_name || 'Requisition_Sheet.xlsx',
                uploaded_by: uploader.name
            },
            summaryMessage: `Monthly requisition sheet uploaded for ${propertyDisplay} (${monthName} ${requisition_year})${isOverBudget ? ` ⚠️ OVER BUDGET: Total ₹${totalAmount ? Number(totalAmount).toLocaleString('en-IN') : '0'} exceeds limit by +₹${overBudgetAmount.toLocaleString('en-IN')}` : ''}`
        });
    },

    async handleRequisitionApprovalBatchRequested(payload: any) {
        const { data: records, error } = await supabaseAdmin.from('property_monthly_requisitions')
            .select('*,property:properties!property_id(id,name)').eq('organization_id', payload.organization_id)
            .in('id', payload.requisition_ids);
        if (error) throw error;
        // A replaced comparison file reuses the batch id; its revision_id picks out
        // only the sites saved with that replacement.
        const saved = (records || []).filter(record => {
            const quote = requisitionNotes(record).vendor_quotation;
            if (payload.revision_id) return quote?.revision_id === payload.revision_id;
            return quote?.batch_id === payload.batch_id;
        });
        if (!saved.length) return;
        await this.dispatch(payload.revision_id ? reapprovalWhatsAppOptions(saved, payload) : batchWhatsAppOptions(saved, payload));
    },

    async handleRequisitionApprovalRequested(payload: any): Promise<void> {
        let { organization_id, property_id, requisition_month, requisition_year, target_approver_id, vendor_name, total_final_amount, vendor_notes } = payload;
        let isOverBudget = !!payload.is_over_budget;
        let overBudgetAmount = Number(payload.over_budget_amount) || 0;
        let budgetLimit = Number(payload.budget_limit) || 0;

        if (usesBulkApprovalSummary({ notes: payload.notes })) return;
        if (payload.requisition_id) {
            try {
                const { data: req, error: hydrateError } = await supabaseAdmin
                    .from('property_monthly_requisitions')
                    .select('notes, total_estimated_amount, floor_tag, property_id, organization_id, requisition_month, requisition_year, is_over_budget, budget_limit, over_budget_amount')
                    .eq('id', payload.requisition_id)
                    .maybeSingle();

                if (hydrateError) throw hydrateError;
                if (req) {
                    if (usesBulkApprovalSummary(req)) return;
                    if (!organization_id) organization_id = req.organization_id;
                    if (!property_id) property_id = req.property_id;
                    if (!requisition_month) requisition_month = req.requisition_month;
                    if (!requisition_year) requisition_year = req.requisition_year;
                    if (req.is_over_budget) isOverBudget = true;
                    if (req.over_budget_amount && !overBudgetAmount) overBudgetAmount = Number(req.over_budget_amount);
                    if (req.budget_limit && !budgetLimit) budgetLimit = Number(req.budget_limit);

                    let parsedNotes: any = null;
                    if (typeof req.notes === 'object' && req.notes !== null) {
                        parsedNotes = req.notes;
                    } else if (typeof req.notes === 'string' && req.notes.trim().length > 0) {
                        try {
                            parsedNotes = JSON.parse(req.notes);
                        } catch {}
                    }

                    const siteQuote = siteVendorQuotation(req);
                    if (siteQuote) {
                        if (!vendor_name) vendor_name = siteQuote.vendor_name;
                        if (siteQuote.is_bulk || !total_final_amount) total_final_amount = siteQuote.total_quoted_amount;
                        if (!vendor_notes) vendor_notes = siteQuote.notes;
                    }
                    if (parsedNotes?.approver_info && !target_approver_id) {
                        target_approver_id = parsedNotes.approver_info.id;
                    }
                    if (!isOverBudget && parsedNotes?.is_over_budget) isOverBudget = true;
                    if (!overBudgetAmount && parsedNotes?.over_budget_amount) overBudgetAmount = Number(parsedNotes.over_budget_amount);
                }
            } catch (err) {
                console.warn('[Requisition Approval Hydrate Error]:', err);
                throw err;
            }
        }

        const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const monthName = months[(requisition_month || 1) - 1] || 'Month';
        const propertyName = await this.getPropertyName(property_id);
        const floorTag = payload.floor_tag && payload.floor_tag !== 'All Floors' ? ` (${payload.floor_tag})` : '';
        const propertyDisplay = isOverBudget
            ? `${propertyName}${floorTag} [⚠️ OVER BUDGET]`
            : `${propertyName}${floorTag}`;
        const approver = await this.getUserDetails(target_approver_id);

        let totalAmountDisplay = Number(total_final_amount || 0).toLocaleString('en-IN');
        if (isOverBudget && overBudgetAmount > 0) {
            totalAmountDisplay = `${totalAmountDisplay} (⚠️ Over Budget +₹${overBudgetAmount.toLocaleString('en-IN')})`;
        }

        let notesDisplay = vendor_notes || 'Vendor quotes attached for approval';
        if (isOverBudget && overBudgetAmount > 0) {
            notesDisplay = `⚠️ Note: Exceeds monthly budget limit by +₹${overBudgetAmount.toLocaleString('en-IN')}. ${notesDisplay}`;
        }

        await this.dispatch({
            featureKey: 'requisition_approval_requested',
            templateEventKey: 'requisition_approval_requested',
            organizationId: organization_id,
            propertyId: property_id,
            entityId: payload.requisition_id,
            contextualUserIds: { approverId: target_approver_id },
            paramValues: {
                approver_name: approver.name || 'Director',
                property: propertyDisplay,
                month: monthName,
                year: String(requisition_year || new Date().getFullYear()),
                vendor_name: vendor_name || 'Selected Vendor',
                total_amount: totalAmountDisplay,
                notes: notesDisplay
            },
            summaryMessage: `Approval requested for ${propertyDisplay} requisition (${monthName} ${requisition_year})`
        });
    },

    async handleRequisitionStatusUpdated(payload: any): Promise<void> {
        const { organization_id, property_id, requisition_month, requisition_year, status, approved_by, rejected_by, total_final_amount, rejection_reason, submitted_by } = payload;
        const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const monthName = months[(requisition_month || 1) - 1] || 'Month';
        const propertyName = await this.getPropertyName(property_id);
        const floorTag = payload.floor_tag && payload.floor_tag !== 'All Floors' ? ` (${payload.floor_tag})` : '';
        
        let isOverBudget = !!payload.is_over_budget;
        if (payload.requisition_id && !isOverBudget) {
            try {
                const { data: req } = await supabaseAdmin
                    .from('property_monthly_requisitions')
                    .select('is_over_budget')
                    .eq('id', payload.requisition_id)
                    .maybeSingle();
                if (req?.is_over_budget) isOverBudget = true;
            } catch {}
        }

        const propertyDisplay = isOverBudget
            ? `${propertyName}${floorTag} [⚠️ OVER BUDGET]`
            : `${propertyName}${floorTag}`;
        const actorId = approved_by || rejected_by;
        const actor = await this.getUserDetails(actorId);

        await this.dispatch({
            featureKey: 'requisition_status_updated',
            templateEventKey: 'requisition_status_updated',
            organizationId: organization_id,
            propertyId: property_id,
            entityId: payload.requisition_id,
            contextualUserIds: { requesterId: submitted_by },
            paramValues: {
                user_name: 'Procurement Team',
                property: propertyDisplay,
                month: monthName,
                year: String(requisition_year || new Date().getFullYear()),
                status: String(status || 'APPROVED').toUpperCase(),
                approver_name: actor.name || 'Approver',
                total_amount: Number(total_final_amount || 0).toLocaleString('en-IN'),
                remarks: rejection_reason || 'Approved as per comparative sheet'
            },
            summaryMessage: `Requisition for ${propertyDisplay} has been ${status} by ${actor.name}`
        });
    },

    async handleRequisitionPoIssued(payload: any): Promise<void> {
        const { organization_id, property_id, requisition_month, requisition_year, po_number, vendor_name, total_po_amount, submitted_by } = payload;
        const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const monthName = months[(requisition_month || 1) - 1] || 'Month';
        const propertyName = await this.getPropertyName(property_id);
        const floorTag = payload.floor_tag && payload.floor_tag !== 'All Floors' ? ` (${payload.floor_tag})` : '';
        const propertyDisplay = `${propertyName}${floorTag}`;
        const requester = await this.getUserDetails(submitted_by);

        await this.dispatch({
            featureKey: 'requisition_po_issued',
            templateEventKey: 'requisition_po_issued',
            organizationId: organization_id,
            propertyId: property_id,
            entityId: payload.requisition_id,
            contextualUserIds: { requesterId: submitted_by },
            paramValues: {
                user_name: requester.name || 'Site Admin',
                month: monthName,
                year: String(requisition_year || new Date().getFullYear()),
                property: propertyDisplay,
                vendor_name: vendor_name || 'Vendor',
                po_number: po_number || 'PO-1001',
                total_amount: Number(total_po_amount || 0).toLocaleString('en-IN')
            },
            summaryMessage: `PO issued for ${propertyDisplay} requisition (${monthName} ${requisition_year})`
        });
    },

    async handleVendorProcurementRequested(payload: any): Promise<void> {
        const propertyName = await this.getPropertyName(payload.property_id);
        const tagger = await this.getUserDetails(payload.tagged_by);
        const procurement = await this.getUserDetails(payload.assigned_procurement_user_id);

        await this.dispatch({
            featureKey: 'procurement_vendor_tag',
            templateEventKey: 'procurement_vendor_tag',
            organizationId: payload.organization_id,
            propertyId: payload.property_id,
            entityId: payload.ticket_id,
            paramValues: {
                user_name: procurement.name || 'Procurement Team',
                ticket_number: payload.ticket_number || 'N/A',
                title: payload.title || 'Site Issue',
                property: propertyName,
                tagged_by: tagger.name,
                note: payload.note || 'Vendor arrangement requested',
                assigned_procurement: procurement.name || 'Procurement Team',
                ticket_id: payload.ticket_id || ''
            },
            summaryMessage: `Vendor procurement tagged on Ticket #${payload.ticket_number} at ${propertyName}`,
            contextualUserIds: { assigneeId: payload.assigned_procurement_user_id }
        });
    },

    async handleVendorProcurementArranged(payload: any): Promise<void> {
        const propertyName = await this.getPropertyName(payload.property_id);
        const arranger = await this.getUserDetails(payload.arranged_by);
        const requesterId = payload.tagged_by || payload.raised_by;

        await this.dispatch({
            featureKey: 'procurement_vendor_aligned',
            templateEventKey: 'procurement_vendor_aligned',
            organizationId: payload.organization_id,
            propertyId: payload.property_id,
            entityId: payload.ticket_id,
            paramValues: {
                user_name: 'Site Staff',
                ticket_number: payload.ticket_number || 'N/A',
                title: payload.title || 'Site Issue',
                property: propertyName,
                vendor_details: payload.details || 'Vendor visit aligned',
                arranged_by: arranger.name || 'Procurement Team',
                ticket_id: payload.ticket_id || ''
            },
            summaryMessage: `Vendor arranged for Ticket #${payload.ticket_number} at ${propertyName}`,
            contextualUserIds: { requesterId, assigneeId: payload.assigned_to },
            excludeUserIds: payload.arranged_by ? [payload.arranged_by] : []
        });
    },

    async handleLeadCreated(payload: any): Promise<void> {
        const leadId = payload.lead_id || payload.id;
        const { data: lead } = await supabaseAdmin
            .from('crm_leads')
            .select('*, source_info:crm_lead_sources(id, name), property:properties(name), assignee:users!assigned_to(id, full_name, email, phone)')
            .eq('id', leadId)
            .maybeSingle();

        const organizationId = lead?.organization_id || payload.organization_id || await this.resolveLeadOrganizationId(payload);
        if (!organizationId) return;

        const leadData = lead || payload;

        const sourceName = lead?.source_info?.name || leadData.lead_source || await this.getLeadSourceName(payload.lead_source);
        const propName = lead?.property?.name || await this.getPropertyName(payload.property_interest);
        
        // Resolve location, campaign, and market for clear tracking in WhatsApp
        const location = (leadData.location || payload.location || '').trim();
        const campaign = (leadData.campaign || payload.campaign || '').trim();
        const city = (leadData.city || payload.city || '').trim();
        const requirement = (leadData.requirement || payload.requirement || '').trim();

        let locationLabel = '';
        if (propName) {
            locationLabel = propName;
            if (location && !propName.toLowerCase().includes(location.toLowerCase())) {
                locationLabel += ` (${location})`;
            } else if (campaign && !propName.toLowerCase().includes(campaign.toLowerCase())) {
                locationLabel += ` (${campaign})`;
            }
        } else if (location) {
            locationLabel = location;
            if (campaign && !location.toLowerCase().includes(campaign.toLowerCase())) {
                locationLabel += ` • ${campaign}`;
            } else if (city && !location.toLowerCase().includes(city.toLowerCase())) {
                locationLabel += ` (${city})`;
            }
        } else if (campaign) {
            locationLabel = campaign;
            if (city && !campaign.toLowerCase().includes(city.toLowerCase())) {
                locationLabel += ` (${city})`;
            }
        } else if (city) {
            locationLabel = city;
        } else {
            locationLabel = 'Direct / All';
        }

        const propertyInterestWithReq = requirement 
            ? `${locationLabel} | Req: ${requirement}` 
            : locationLabel;

        const enrichedSource = (campaign && sourceName && !sourceName.toLowerCase().includes(campaign.toLowerCase()))
            ? `${sourceName} (${campaign})`
            : (sourceName || campaign || 'Direct');

        await this.dispatch({
            featureKey: 'lead_created',
            templateEventKey: 'lead_created',
            organizationId,
            propertyId: leadData.property_interest,
            entityId: leadId,
            paramValues: {
                user_name: 'Sales Team',
                company_name: leadData.company_name || 'New Company',
                contact_person: leadData.contact_person || 'N/A',
                phone: leadData.contact_number || leadData.phone || 'N/A',
                source: enrichedSource,
                property_interest: propertyInterestWithReq
            },
            summaryMessage: `New CRM lead: ${leadData.company_name} (${leadData.contact_person || 'N/A'}) [📍 ${locationLabel}${requirement ? ` | Req: ${requirement}` : ''}]`
        });
    },

    async handleLeadAssigned(payload: any): Promise<void> {
        const leadId = payload.lead_id || payload.id;
        const { data: lead } = await supabaseAdmin
            .from('crm_leads')
            .select('*, source_info:crm_lead_sources(id, name), property:properties(name), assignee:users!assigned_to(id, full_name, email, phone)')
            .eq('id', leadId)
            .maybeSingle();

        const organizationId = lead?.organization_id || payload.organization_id || await this.resolveLeadOrganizationId(payload);
        if (!organizationId) return;

        const leadData = lead || payload;

        const assigneeId = lead?.assigned_to || payload.assigned_to;
        const assignee = lead?.assignee?.full_name 
            ? { name: lead.assignee.full_name, phone: lead.assignee.phone } 
            : await this.getUserDetails(assigneeId);
        const propName = lead?.property?.name || await this.getPropertyName(payload.property_interest);
        
        // Resolve location, campaign, and market for clear tracking in WhatsApp
        const location = (leadData.location || payload.location || '').trim();
        const campaign = (leadData.campaign || payload.campaign || '').trim();
        const city = (leadData.city || payload.city || '').trim();
        const requirement = (leadData.requirement || payload.requirement || '').trim();

        let locationLabel = '';
        if (propName) {
            locationLabel = propName;
            if (location && !propName.toLowerCase().includes(location.toLowerCase())) {
                locationLabel += ` (${location})`;
            } else if (campaign && !propName.toLowerCase().includes(campaign.toLowerCase())) {
                locationLabel += ` (${campaign})`;
            }
        } else if (location) {
            locationLabel = location;
            if (campaign && !location.toLowerCase().includes(campaign.toLowerCase())) {
                locationLabel += ` • ${campaign}`;
            } else if (city && !location.toLowerCase().includes(city.toLowerCase())) {
                locationLabel += ` (${city})`;
            }
        } else if (campaign) {
            locationLabel = campaign;
            if (city && !campaign.toLowerCase().includes(city.toLowerCase())) {
                locationLabel += ` (${city})`;
            }
        } else if (city) {
            locationLabel = city;
        } else {
            locationLabel = 'Direct / All';
        }

        const propertyInterestWithReq = requirement 
            ? `${locationLabel} | Req: ${requirement}` 
            : locationLabel;

        const followupDate = lead?.next_followup_date || payload.next_followup_date;
        const formattedFollowup = followupDate
            ? formatWhatsAppDateTime(followupDate)
            : (requirement ? `TAT: Immediate | Req: ${requirement}` : 'Immediate Follow-up');

        await this.dispatch({
            featureKey: 'lead_assigned',
            templateEventKey: 'lead_assigned',
            organizationId,
            propertyId: leadData.property_interest,
            entityId: leadId,
            paramValues: {
                user_name: assignee.name || 'Sales Agent',
                company_name: leadData.company_name || 'Company',
                contact_person: leadData.contact_person || 'N/A',
                phone: leadData.contact_number || leadData.phone || 'N/A',
                property_interest: propertyInterestWithReq,
                next_followup: formattedFollowup
            },
            summaryMessage: `Lead ${leadData.company_name} assigned to ${assignee.name} [📍 ${locationLabel}${requirement ? ` | Req: ${requirement}` : ''}]`,
            contextualUserIds: { assigneeId }
        });
    },

    async handleChecklistSlotReminder(payload: any): Promise<void> {
        const propertyName = await this.getPropertyName(payload.property_id);
        const assignedUser = await this.getUserDetails(payload.assigned_to);

        await this.dispatch({
            featureKey: 'checklist_slot_reminder',
            templateEventKey: 'checklist_slot_reminder',
            organizationId: payload.organization_id,
            propertyId: payload.property_id,
            entityId: payload.entity_id || payload.template_id,
            paramValues: {
                user_name: assignedUser.name || 'Technician',
                checklist_name: payload.template_title || 'SOP Checklist',
                property: propertyName,
                due_time: payload.due_time || '30 mins',
                property_id: payload.property_id || ''
            },
            summaryMessage: `Checklist "${payload.template_title}" at ${propertyName} is due at ${payload.due_time || 'soon'}`,
            contextualUserIds: { assigneeId: payload.assigned_to }
        });
    },

    async handleSOPStarted(payload: any): Promise<void> {
        const propertyName = await this.getPropertyName(payload.property_id);
        const assignedUser = await this.getUserDetails(payload.assigned_to);

        await this.dispatch({
            featureKey: 'checklist_started',
            templateEventKey: 'checklist_started',
            organizationId: payload.organization_id,
            propertyId: payload.property_id,
            entityId: payload.entity_id || payload.template_id,
            paramValues: {
                user_name: assignedUser.name || 'Technician',
                checklist_name: payload.template_title || 'SOP Checklist',
                property: propertyName,
                start_time: payload.start_time || 'Now'
            },
            summaryMessage: `Checklist "${payload.template_title}" shift started at ${propertyName} (${payload.start_time || 'Now'})`,
            contextualUserIds: { assigneeId: payload.assigned_to }
        });
    },

    async handleSOPCompleted(payload: any): Promise<void> {
        const propertyName = await this.getPropertyName(payload.property_id);
        const completedBy = await this.getUserDetails(payload.completed_by);

        // Resolve assigned approver for this property/completion if configured
        let approverId = payload.approver_id;
        if (!approverId && payload.property_id) {
            const { data: propSettings } = await supabaseAdmin
                .from('checklist_property_settings')
                .select('approver_user_id')
                .eq('property_id', payload.property_id)
                .maybeSingle();
            if (propSettings?.approver_user_id) {
                approverId = propSettings.approver_user_id;
            }
        }

        // Resolve completion timestamp in local timezone (Asia/Kolkata)
        let completedAt = payload.completed_at;
        if (!completedAt && payload.completion_id) {
            const { data: comp } = await supabaseAdmin
                .from('sop_completions')
                .select('completed_at')
                .eq('id', payload.completion_id)
                .maybeSingle();
            if (comp?.completed_at) {
                completedAt = comp.completed_at;
            }
        }

        const completionTime = formatWhatsAppTime(completedAt || new Date());

        await this.dispatch({
            featureKey: 'checklist_completed',
            templateEventKey: 'checklist_completed',
            organizationId: payload.organization_id,
            propertyId: payload.property_id,
            entityId: payload.completion_id,
            paramValues: {
                user_name: 'Operations Team',
                checklist_name: payload.template_title || 'SOP Checklist',
                property: propertyName,
                completed_by: completedBy.name,
                time: completionTime
            },
            summaryMessage: `Checklist "${payload.template_title}" completed at ${propertyName} by ${completedBy.name}`,
            contextualUserIds: { requesterId: payload.completed_by, approverId }
        });
    },

    async handleSOPOverdue(payload: any): Promise<void> {
        const propertyName = await this.getPropertyName(payload.property_id);
        const assignedUser = await this.getUserDetails(payload.assigned_to);

        await this.dispatch({
            featureKey: 'checklist_overdue_alert',
            templateEventKey: 'checklist_overdue_alert',
            organizationId: payload.organization_id,
            propertyId: payload.property_id,
            entityId: payload.entity_id || payload.template_id,
            paramValues: {
                user_name: assignedUser.name || 'Technician',
                checklist_name: payload.template_title || 'SOP Checklist',
                property: propertyName,
                slot_time: payload.slot_time || 'Scheduled Slot',
                scheduled_time: payload.slot_time || 'Scheduled Slot'
            },
            summaryMessage: `⚠️ Overdue Checklist: "${payload.template_title}" was missed at ${propertyName}`,
            contextualUserIds: { assigneeId: payload.assigned_to }
        });
    },

    async handleSOPRated(payload: any): Promise<void> {
        const propertyName = await this.getPropertyName(payload.property_id);
        const rater = await this.getUserDetails(payload.rated_by);
        const completedBy = await this.getUserDetails(payload.completed_by);

        await this.dispatch({
            featureKey: 'checklist_rated',
            templateEventKey: 'checklist_rated',
            organizationId: payload.organization_id,
            propertyId: payload.property_id,
            entityId: payload.completion_id,
            paramValues: {
                user_name: completedBy.name || 'Technician',
                checklist_name: payload.template_title || 'SOP Checklist',
                property: propertyName,
                rating: `${payload.rating}/3`,
                rater_name: rater.name || 'Supervisor'
            },
            summaryMessage: `SOP Completion "${payload.template_title}" rated ${payload.rating}/3 by ${rater.name}`,
            contextualUserIds: { requesterId: payload.completed_by }
        });
    },

    async handlePpmReminder(payload: any): Promise<void> {
        const propertyName = await this.getPropertyName(payload.property_id);

        await this.dispatch({
            featureKey: 'reminder_ppm',
            templateEventKey: 'reminder_ppm',
            organizationId: payload.organization_id,
            propertyId: payload.property_id,
            entityId: payload.entity_id || payload.schedule_id,
            paramValues: {
                user_name: payload.user_name || 'Operations Team',
                system_name: payload.system_name || 'Facility Equipment',
                property: propertyName,
                due_date: payload.due_date || 'Upcoming Date',
                vendor_name: payload.vendor_name || 'Assigned Vendor',
                location: payload.location || 'Site Plant Room'
            },
            summaryMessage: `🔧 PPM Reminder: ${payload.system_name} maintenance due on ${payload.due_date} at ${propertyName}`,
            contextualUserIds: payload.assigned_to ? { assigneeId: payload.assigned_to } : {}
        });
    },

    async getPropertyName(propertyId?: string | null): Promise<string> {
        if (!propertyId) return 'N/A';
        const { data: property } = await supabaseAdmin
            .from('properties')
            .select('name')
            .eq('id', propertyId)
            .maybeSingle();
        return property?.name || 'N/A';
    },

    async getUserDetails(
        userId?: string | string[] | null,
        prefetched?: { full_name?: string | null; phone?: string | null } | null
    ): Promise<{ name: string; phone: string | null }> {
        const cleanId = Array.isArray(userId) ? userId[0] : userId;
        let name = prefetched?.full_name || null;
        let phone = prefetched?.phone ? String(prefetched.phone).trim() : null;

        // If already has a valid phone (not empty, not 'n/a')
        if (phone && phone.toLowerCase() !== 'n/a') {
            return { name: name || 'Staff', phone };
        }

        if (!cleanId || typeof cleanId !== 'string' || !cleanId.trim()) {
            return { name: name || 'Staff', phone: null };
        }

        const trimmedId = cleanId.trim();

        // If name or phone is missing, fetch from users table
        if (!name || !phone) {
            const { data: user } = await supabaseAdmin
                .from('users')
                .select('full_name, phone')
                .eq('id', trimmedId)
                .maybeSingle();
            if (user) {
                if (!name && user.full_name) name = user.full_name;
                if (!phone && user.phone) phone = String(user.phone).trim();
            }
        }

        // If phone is still missing or 'n/a', fallback to employee_profiles table
        if (!phone || phone.toLowerCase() === 'n/a') {
            const { data: emp } = await supabaseAdmin
                .from('employee_profiles')
                .select('phone')
                .eq('user_id', trimmedId)
                .maybeSingle();
            if (emp?.phone && String(emp.phone).trim()) {
                phone = String(emp.phone).trim();
                // Opportunistically backfill users table so subsequent lookups are instant
                supabaseAdmin.from('users').update({ phone }).eq('id', trimmedId).then();
            }
        }

        return {
            name: name || 'Staff',
            phone: (phone && phone.toLowerCase() !== 'n/a') ? phone : null
        };
    },

    async getRoomName(meetingRoomId?: string | null): Promise<string> {
        if (!meetingRoomId) return 'Meeting Room';
        const { data: room } = await supabaseAdmin
            .from('meeting_rooms')
            .select('name')
            .eq('id', meetingRoomId)
            .maybeSingle();
        return room?.name || 'Meeting Room';
    },

    async getLeadSourceName(leadSourceId?: string | null): Promise<string> {
        if (!leadSourceId) return 'Direct';
        try {
            const { data: source } = await supabaseAdmin
                .from('crm_lead_sources')
                .select('name')
                .eq('id', leadSourceId)
                .maybeSingle();
            return source?.name || 'Direct';
        } catch {
            return 'Direct';
        }
    },

    async resolveLeadOrganizationId(payload: any): Promise<string | null> {
        if (payload.organization_id) return payload.organization_id;
        const leadId = payload.lead_id || payload.id;
        if (leadId) {
            const { data: lead } = await supabaseAdmin
                .from('crm_leads')
                .select('organization_id, property_interest, created_by')
                .eq('id', leadId)
                .maybeSingle();
            if (lead?.organization_id) return lead.organization_id;
            if (lead?.property_interest) {
                const { data: property } = await supabaseAdmin
                    .from('properties')
                    .select('organization_id')
                    .eq('id', lead.property_interest)
                    .maybeSingle();
                if (property?.organization_id) return property.organization_id;
            }
        }
        if (payload.property_interest) {
            const { data: property } = await supabaseAdmin
                .from('properties')
                .select('organization_id')
                .eq('id', payload.property_interest)
                .maybeSingle();
            if (property?.organization_id) return property.organization_id;
        }

        if (payload.created_by) {
            const { data: membership } = await supabaseAdmin
                .from('organization_memberships')
                .select('organization_id')
                .eq('user_id', payload.created_by)
                .eq('is_active', true)
                .limit(1)
                .maybeSingle();
            if (membership?.organization_id) return membership.organization_id;
        }

        const { data: defaultOrg } = await supabaseAdmin
            .from('organizations')
            .select('id')
            .limit(1)
            .maybeSingle();
        return defaultOrg?.id || null;
    },

    async resolveOrgId(payload: any): Promise<string | null> {
        if (payload?.organization_id) return payload.organization_id;
        if (payload?.property_id) {
            const { data: prop } = await supabaseAdmin
                .from('properties')
                .select('organization_id')
                .eq('id', payload.property_id)
                .maybeSingle();
            if (prop?.organization_id) return prop.organization_id;
        }
        const { data: defaultOrg } = await supabaseAdmin
            .from('organizations')
            .select('id')
            .limit(1)
            .maybeSingle();
        return defaultOrg?.id || null;
    },

    async handleVendorRevenueRecorded(payload: any): Promise<void> {
        const organizationId = payload.organization_id || await this.resolveOrgId(payload);
        const propertyId = payload.property_id;
        const propertyName = payload.property_name || await this.getPropertyName(propertyId);
        const shopName = payload.shop_name || 'Food Stall';
        const ownerName = payload.owner_name || payload.vendor_name || 'Vendor Partner';
        const revenueAmount = Number(payload.revenue_amount) || 0;
        const commissionRate = Number(payload.commission_rate) || 10;
        const commissionDue = payload.commission_due !== undefined ? Number(payload.commission_due) : Math.round(revenueAmount * (commissionRate / 100) * 100) / 100;
        const formattedDate = formatWhatsAppDate(payload.revenue_date || payload.entry_date);

        const summary = `💰 *Cafeteria Revenue Recorded*\nStall: *${shopName}* (${propertyName})\n📅 Date: ${formattedDate}\n💵 Daily Revenue: ₹${revenueAmount.toLocaleString('en-IN')}\n📊 Commission (${commissionRate}%): ₹${commissionDue.toLocaleString('en-IN')}`;

        await this.dispatch({
            featureKey: 'vendor_revenue_recorded',
            templateEventKey: 'vendor_revenue_recorded_v1',
            organizationId,
            propertyId,
            entityId: payload.revenue_id || payload.vendor_id,
            paramValues: {
                user_name: ownerName,
                shop_name: shopName,
                property_name: propertyName,
                date: formattedDate,
                revenue_amount: revenueAmount.toLocaleString('en-IN'),
                commission_rate: String(commissionRate),
                commission_due: commissionDue.toLocaleString('en-IN'),
                property_id: propertyId || ''
            },
            summaryMessage: summary,
            contextualUserIds: {
                requesterId: payload.vendor_user_id
            }
        });
    },

    async handleVendorRevenueReminder(payload: any): Promise<void> {
        const organizationId = payload.organization_id || await this.resolveOrgId(payload);
        const propertyId = payload.property_id;
        const propertyName = payload.property_name || await this.getPropertyName(propertyId);
        const shopName = payload.shop_name || 'Food Stall';
        const vendorName = payload.vendor_name || payload.owner_name || 'Vendor Partner';
        const formattedDate = formatWhatsAppDate(payload.revenue_date);

        const summary = `⏰ *Daily Revenue Submission Reminder*\nHello ${vendorName},\nThis is a reminder that daily sales revenue for *${shopName}* at *${propertyName}* has not been submitted for today (${formattedDate}). Please enter your today's total revenue in the vendor portal to ensure timely commission settlement.`;

        await this.dispatch({
            featureKey: 'vendor_revenue_reminder',
            templateEventKey: 'vendor_revenue_reminder_v1',
            organizationId,
            propertyId,
            entityId: payload.vendor_id,
            paramValues: {
                user_name: vendorName,
                shop_name: shopName,
                property_name: propertyName,
                date: formattedDate,
                property_id: propertyId || ''
            },
            summaryMessage: summary,
            contextualUserIds: {
                assigneeId: payload.vendor_user_id,
                requesterId: payload.vendor_user_id
            }
        });
    },

    async handleVendorRevenuePendingDigest(payload: any): Promise<void> {
        const organizationId = payload.organization_id || await this.resolveOrgId(payload);
        const propertyId = payload.property_id;
        const propertyName = payload.property_name || await this.getPropertyName(propertyId);
        const formattedDate = formatWhatsAppDate(payload.date || payload.revenue_date);
        const totalVendors = String(payload.total_vendors || 0);
        const submittedCount = String(payload.submitted_count || 0);
        const pendingCount = String(payload.pending_count || 0);
        const pendingList = payload.pending_list || 'None';

        const summary = `📊 *Cafeteria Revenue Pending Report*\n🏢 Property: *${propertyName}*\n📅 Date: ${formattedDate}\n🏪 Total Vendors: ${totalVendors} | ✅ Submitted: ${submittedCount} | ⚠️ Pending: ${pendingCount}\n\n📋 *Pending Vendors:*\n${pendingList}`;

        await this.dispatch({
            featureKey: 'vendor_revenue_pending_digest',
            templateEventKey: 'vendor_revenue_pending_digest_v1',
            organizationId,
            propertyId,
            entityId: propertyId ? `${propertyId}_${formattedDate}` : undefined,
            paramValues: {
                user_name: 'Operations Team',
                property_name: propertyName,
                date: formattedDate,
                total_vendors: totalVendors,
                submitted_count: submittedCount,
                pending_count: pendingCount,
                pending_list: pendingList,
                property_id: propertyId || ''
            },
            summaryMessage: summary
        });
    },

    async handleVisitorApprovalRequested(payload: any): Promise<void> {
        const visitorId = payload.visitor_log_id || payload.id;
        const { data: visitor } = await supabaseAdmin
            .from('visitor_logs')
            .select('*, property:properties(id, name, organization_id)')
            .eq('id', visitorId)
            .maybeSingle();

        const propertyName = visitor?.property?.name || await this.getPropertyName(payload.property_id);
        const orgId = visitor?.organization_id || payload.organization_id;
        const propId = visitor?.property_id || payload.property_id;
        const hostId = payload.host_id || visitor?.host_id;

        await this.dispatch({
            featureKey: 'visitor_approval_requested',
            templateEventKey: 'visitor_approval_requested',
            organizationId: orgId,
            propertyId: propId,
            entityId: visitorId,
            mediaUrl: visitor?.photo_url || payload.photo_url || null,
            mediaType: (visitor?.photo_url || payload.photo_url) ? 'image' : undefined,
            paramValues: {
                user_name: payload.host_name || 'Host',
                visitor_name: visitor?.name || payload.name || 'Visitor',
                coming_from: visitor?.coming_from || payload.coming_from || 'N/A',
                category: visitor?.category || payload.category || 'Visitor',
                property: propertyName,
                checkin_time: formatWhatsAppDateTime(visitor?.checkin_time || payload.checkin_time)
            },
            summaryMessage: `Visitor approval request: ${visitor?.name || payload.name} at ${propertyName}`,
            contextualUserIds: { assigneeId: hostId }
        });
    },

    async handleVisitorApproved(payload: any): Promise<void> {
        const visitorId = payload.visitor_log_id || payload.id;
        const { data: visitor } = await supabaseAdmin
            .from('visitor_logs')
            .select('*, property:properties(id, name, organization_id)')
            .eq('id', visitorId)
            .maybeSingle();

        const propertyName = visitor?.property?.name || await this.getPropertyName(payload.property_id);
        const orgId = visitor?.organization_id || payload.organization_id;
        const propId = visitor?.property_id || payload.property_id;

        const securityIds = Array.isArray(payload.security_ids) ? payload.security_ids : [];
        const requestedBy = payload.requested_by || payload.created_by || (visitor as any)?.created_by || null;

        const allRequesterIds = Array.from(new Set([
            requestedBy,
            ...securityIds
        ])).filter(Boolean) as string[];

        await this.dispatch({
            featureKey: 'visitor_approved',
            templateEventKey: 'visitor_approved',
            organizationId: orgId,
            propertyId: propId,
            entityId: visitorId,
            paramValues: {
                user_name: 'Security Team',
                visitor_name: visitor?.name || payload.name || 'Visitor',
                whom_to_meet: visitor?.whom_to_meet || payload.whom_to_meet || 'Host',
                property: propertyName,
                approved_by: payload.approved_by_name || 'Host'
            },
            summaryMessage: `Visitor approved: ${visitor?.name || payload.name} meeting ${visitor?.whom_to_meet || payload.whom_to_meet} at ${propertyName}`,
            contextualUserIds: {
                requesterId: requestedBy,
                extraUserIds: securityIds
            }
        });
    },

    async handleVisitorRejected(payload: any): Promise<void> {
        const visitorId = payload.visitor_log_id || payload.id;
        const { data: visitor } = await supabaseAdmin
            .from('visitor_logs')
            .select('*, property:properties(id, name, organization_id)')
            .eq('id', visitorId)
            .maybeSingle();

        const propertyName = visitor?.property?.name || await this.getPropertyName(payload.property_id);
        const orgId = visitor?.organization_id || payload.organization_id;
        const propId = visitor?.property_id || payload.property_id;

        const securityIds = Array.isArray(payload.security_ids) ? payload.security_ids : [];
        const requestedBy = payload.requested_by || payload.created_by || (visitor as any)?.created_by || null;

        const allRequesterIds = Array.from(new Set([
            requestedBy,
            ...securityIds
        ])).filter(Boolean) as string[];

        await this.dispatch({
            featureKey: 'visitor_rejected',
            templateEventKey: 'visitor_rejected',
            organizationId: orgId,
            propertyId: propId,
            entityId: visitorId,
            paramValues: {
                user_name: 'Security Team',
                visitor_name: visitor?.name || payload.name || 'Visitor',
                whom_to_meet: visitor?.whom_to_meet || payload.whom_to_meet || 'Host',
                property: propertyName,
                rejected_by: payload.rejected_by_name || 'Host'
            },
            summaryMessage: `Visitor rejected: ${visitor?.name || payload.name} meeting ${visitor?.whom_to_meet || payload.whom_to_meet} at ${propertyName}`,
            contextualUserIds: {
                requesterId: requestedBy,
                extraUserIds: securityIds
            }
        });
    },

    // ============================================================================
    // HR Tickets & Grievances Handlers
    // ============================================================================
    /**
     * Resolves every user configured as an owner at a given HR ticket escalation level.
     * Checks organization_settings hr_escalation_config / flow_assignees and maps them to users.
     */
    async resolveHrLevelOwners(ticket: any, level: number): Promise<{ id: string; email: string | null; phone: string | null; full_name: string | null }[]> {
        const ownersMap = new Map<string, { id: string; email: string | null; phone: string | null; full_name: string | null }>();

        if (ticket.assigned_to_user_id) {
            ownersMap.set(ticket.assigned_to_user_id, {
                id: ticket.assigned_to_user_id,
                email: ticket.assigned_to?.email || null,
                phone: ticket.assigned_to?.phone || null,
                full_name: ticket.assigned_to?.full_name || null
            });
        }

        try {
            const orgId = ticket.organization_id;
            if (!orgId) return Array.from(ownersMap.values());

            const { data: orgSettings } = await supabaseAdmin
                .from('organization_settings')
                .select('hr_escalation_config, notification_matrix')
                .eq('organization_id', orgId)
                .maybeSingle();

            const configObj = (orgSettings as any)?.notification_matrix?.hr_escalation_config
                || (orgSettings as any)?.hr_escalation_config
                || {};
            // Property-aware: Grievance / HR Query use the ticket property's people when a rule exists
            const candidateIds: string[] = getTicketLevelAssigneeIds(configObj, ticket, level);

            if (candidateIds.length > 0) {
                const { data: profiles } = await supabaseAdmin
                    .from('employee_profiles')
                    .select('id, user_id, email, phone, first_name, last_name')
                    .or(`id.in.(${candidateIds.join(',')}),user_id.in.(${candidateIds.join(',')})`);

                const userIdsToFetch = new Set<string>();
                (profiles || []).forEach((p: any) => {
                    if (p.user_id) userIdsToFetch.add(p.user_id);
                });
                candidateIds.forEach(cid => {
                    userIdsToFetch.add(cid);
                });

                if (userIdsToFetch.size > 0) {
                    const { data: matchedUsers } = await supabaseAdmin
                        .from('users')
                        .select('id, email, phone, full_name')
                        .in('id', Array.from(userIdsToFetch));

                    (matchedUsers || []).forEach((u: any) => {
                        const prof = (profiles || []).find((p: any) => p.user_id === u.id || p.id === u.id);
                        ownersMap.set(u.id, {
                            id: u.id,
                            email: u.email || prof?.email || null,
                            phone: u.phone || prof?.phone || null,
                            full_name: u.full_name || (prof ? `${prof.first_name || ''} ${prof.last_name || ''}`.trim() : null)
                        });
                    });
                }
            }
        } catch (err) {
            console.error('[WhatsAppEventProcessor] resolveHrLevelOwners error:', err);
        }

        // Submitter should never receive handler assignment notifications for their own ticket
        if (ticket.raised_by_user_id) {
            ownersMap.delete(ticket.raised_by_user_id);
        }

        return Array.from(ownersMap.values());
    },

    async handleHrTicketCreated(payload: any): Promise<void> {
        const ticketId = payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, raised_by:users!raised_by_user_id(full_name, email, phone), assigned_to:users!assigned_to_user_id(full_name, email, phone), category:hr_ticket_categories(category_name)')
            .eq('id', ticketId)
            .maybeSingle();

        const effectiveTicket = ticket || payload;
        const orgId = payload.organization_id || effectiveTicket?.organization_id;
        const isAnonymous = effectiveTicket?.is_anonymous || payload.is_anonymous || effectiveTicket?.ticket_type === 'anonymous_feedback';
        const empName = isAnonymous ? 'Anonymous Employee' : (effectiveTicket?.raised_by?.full_name || payload.employee_name || 'Employee');
        const ticketNo = effectiveTicket?.ticket_number || payload.ticket_number || 'HR-0000';
        const categoryName = effectiveTicket?.category?.category_name || payload.category_name || 'HR Request';
        const createdDate = formatWhatsAppDate(effectiveTicket?.created_at || payload.created_at || new Date());

        const level = effectiveTicket?.current_level || payload.current_level || 1;
        const levelOwners = await this.resolveHrLevelOwners(effectiveTicket, level);
        const primaryOwner = levelOwners[0] || effectiveTicket?.assigned_to;
        const assignedName = primaryOwner?.full_name || primaryOwner?.email || 'Reporting Manager / HR';
        const primaryAssigneeId = primaryOwner?.id || effectiveTicket?.assigned_to_user_id || payload.assigned_to_user_id;
        const extraAssigneeIds = levelOwners.slice(1).map(o => o.id).filter(Boolean);

        // 1. Notify Employee (Confirmation) - ONLY if NOT anonymous
        if (!isAnonymous && (effectiveTicket?.raised_by_user_id || payload.raised_by_user_id)) {
            await this.dispatch({
                featureKey: 'hr_ticket_created_submitter_v2',
                templateEventKey: 'hr_ticket_created_submitter_v2',
                organizationId: orgId,
                entityId: ticketId,
                paramValues: {
                    user_name: empName,
                    ticket_number: ticketNo,
                    category: categoryName,
                    date: createdDate,
                    assigned_owner: assignedName
                },
                summaryMessage: `HR Ticket #${ticketNo} created by ${empName}`,
                contextualUserIds: { requesterId: effectiveTicket?.raised_by_user_id || payload.raised_by_user_id }
            });
        }

        // 2. Notify Assigned Handler(s) (New Ticket Assignment) & Omnichannel matrix recipients
        if (primaryAssigneeId) {
            await this.dispatch({
                featureKey: 'hr_ticket_assigned_handler_v2',
                templateEventKey: 'hr_ticket_assigned_handler_v2',
                organizationId: orgId,
                entityId: ticketId,
                paramValues: {
                    user_name: assignedName,
                    ticket_number: ticketNo,
                    level: String(level),
                    category: categoryName,
                    submitter: empName,
                    subject: effectiveTicket?.subject || payload.subject || 'HR Request',
                    sla_deadline: formatWhatsAppDateTime(effectiveTicket?.sla_due_at || payload.sla_due_at)
                },
                summaryMessage: `HR Ticket #${ticketNo} assigned to ${assignedName}`,
                contextualUserIds: {
                    assigneeId: primaryAssigneeId,
                    extraUserIds: extraAssigneeIds
                }
            });
        }

        // 3. Trigger-Driven Email Dispatch (Resend / SMTP) - strictly respecting Omnichannel Matrix
        try {
            const { EmailRecipientResolver } = await import('./EmailRecipientResolver');
            const { EmailService } = await import('./EmailService');

            // 3a. Submitter Email (Ticket Submitted)
            if (!isAnonymous && effectiveTicket?.raised_by?.email) {
                const submitterEmailResult = await EmailRecipientResolver.resolveRecipients({
                    organizationId: orgId,
                    propertyId: effectiveTicket?.property_id || payload?.property_id,
                    featureKey: 'hr_ticket_created_submitter_v2',
                    contextualRecipients: {
                        requesterEmail: effectiveTicket.raised_by.email
                    }
                });

                if (submitterEmailResult.enabled && submitterEmailResult.emails.length > 0) {
                    for (const email of submitterEmailResult.emails) {
                        EmailService.sendHrTicketCreatedEmail({
                            emailTo: email,
                            ticket: effectiveTicket,
                            submitterName: empName,
                            assignedOwnerName: assignedName,
                            categoryName
                        }).catch(err => console.error('[WhatsAppEventProcessor] Submitter email error:', err));
                    }
                }
            }

            // 3b. Handler Email (New Ticket Assignment) - to all level owners & omnichannel recipients
            const primaryHandlerEmail = primaryOwner?.email || effectiveTicket?.assigned_to?.email;
            const extraHandlerEmails = levelOwners.slice(1).map(o => o.email).filter(Boolean) as string[];

            if (primaryHandlerEmail || extraHandlerEmails.length > 0) {
                const handlerEmailResult = await EmailRecipientResolver.resolveRecipients({
                    organizationId: orgId,
                    propertyId: effectiveTicket?.property_id || payload?.property_id,
                    featureKey: 'hr_ticket_assigned_handler_v2',
                    contextualRecipients: {
                        assigneeEmail: primaryHandlerEmail,
                        extraEmails: extraHandlerEmails
                    }
                });

                if (handlerEmailResult.enabled && handlerEmailResult.emails.length > 0) {
                    for (const email of handlerEmailResult.emails) {
                        EmailService.sendHrTicketAssignedEmail({
                            emailTo: email,
                            ticket: effectiveTicket,
                            assigneeName: assignedName,
                            submitterName: empName,
                            categoryName
                        }).catch(err => console.error('[WhatsAppEventProcessor] Handler assignment email error:', err));
                    }
                }
            }
        } catch (emailErr) {
            console.error('[WhatsAppEventProcessor] HR Ticket Created email dispatch error:', emailErr);
        }
    },

    async handleHrTicketAssigned(payload: any): Promise<void> {
        const ticketId = payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, raised_by:users!raised_by_user_id(full_name, email), assigned_to:users!assigned_to_user_id(full_name, email), category:hr_ticket_categories(category_name)')
            .eq('id', ticketId)
            .maybeSingle();

        const effectiveTicket = ticket || payload;
        const orgId = payload.organization_id || effectiveTicket?.organization_id;
        const isAnonymous = effectiveTicket?.is_anonymous || payload.is_anonymous || effectiveTicket?.ticket_type === 'anonymous_feedback';
        const empName = isAnonymous ? 'Anonymous Employee' : (effectiveTicket?.raised_by?.full_name || 'Employee');
        const ticketNo = effectiveTicket?.ticket_number || payload.ticket_number;
        const categoryName = effectiveTicket?.category?.category_name || payload.category_name || 'HR Request';
        const level = effectiveTicket?.current_level || payload.current_level || 1;

        const levelOwners = await this.resolveHrLevelOwners(effectiveTicket, level);
        const primaryOwner = levelOwners[0] || effectiveTicket?.assigned_to;
        const assignedName = primaryOwner?.full_name || primaryOwner?.email || 'Manager';
        const primaryAssigneeId = primaryOwner?.id || effectiveTicket?.assigned_to_user_id || payload.assigned_to_user_id;
        const extraAssigneeIds = levelOwners.slice(1).map(o => o.id).filter(Boolean);

        await this.dispatch({
            featureKey: 'hr_ticket_assigned_handler_v2',
            templateEventKey: 'hr_ticket_assigned_handler_v2',
            organizationId: orgId,
            entityId: ticketId,
            paramValues: {
                user_name: assignedName,
                ticket_number: ticketNo,
                level: String(level),
                category: categoryName,
                submitter: empName,
                subject: effectiveTicket?.subject || payload.subject || 'HR Request',
                sla_deadline: formatWhatsAppDateTime(effectiveTicket?.sla_due_at || payload.sla_due_at)
            },
            summaryMessage: `HR Ticket #${ticketNo} assigned to ${assignedName}`,
            contextualUserIds: {
                assigneeId: primaryAssigneeId,
                extraUserIds: extraAssigneeIds
            }
        });

        try {
            const { EmailRecipientResolver } = await import('./EmailRecipientResolver');
            const primaryHandlerEmail = primaryOwner?.email || effectiveTicket?.assigned_to?.email;
            const extraHandlerEmails = levelOwners.slice(1).map(o => o.email).filter(Boolean) as string[];

            const emailResult = await EmailRecipientResolver.resolveRecipients({
                organizationId: orgId,
                propertyId: effectiveTicket?.property_id || payload?.property_id,
                featureKey: 'hr_ticket_assigned_handler_v2',
                contextualRecipients: {
                    assigneeEmail: primaryHandlerEmail,
                    extraEmails: extraHandlerEmails
                }
            });

            if (emailResult.enabled && emailResult.emails.length > 0) {
                const { EmailService } = await import('./EmailService');
                for (const email of emailResult.emails) {
                    EmailService.sendHrTicketAssignedEmail({
                        emailTo: email,
                        ticket: effectiveTicket,
                        assigneeName: assignedName,
                        submitterName: empName,
                        categoryName
                    }).catch(err => console.error('[WhatsAppEventProcessor] Reassignment email error:', err));
                }
            }
        } catch (emailErr) {
            console.error('[WhatsAppEventProcessor] HR ticket reassignment email error:', emailErr);
        }
    },

    async handleHrTicketEscalated(payload: any): Promise<void> {
        const ticketId = payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, raised_by:users!raised_by_user_id(full_name, email), assigned_to:users!assigned_to_user_id(full_name, email), category:hr_ticket_categories(category_name)')
            .eq('id', ticketId)
            .maybeSingle();

        const effectiveTicket = ticket || payload;
        const orgId = payload.organization_id || effectiveTicket?.organization_id;
        const isAnonymous = effectiveTicket?.is_anonymous || payload.is_anonymous || effectiveTicket?.ticket_type === 'anonymous_feedback';
        const level = effectiveTicket?.current_level || payload.current_level || payload.to_level || 2;
        const ticketNo = effectiveTicket?.ticket_number || payload.ticket_number;
        const empName = isAnonymous ? 'Anonymous Employee' : (effectiveTicket?.raised_by?.full_name || 'Employee');
        const reason = payload.reason || (payload.is_sla_breach ? 'due to SLA timeout' : 'by handler escalation');

        const levelOwners = await this.resolveHrLevelOwners(effectiveTicket, level);
        const primaryOwner = levelOwners[0] || effectiveTicket?.assigned_to;
        const ownerName = primaryOwner?.full_name || primaryOwner?.email || 'Escalation Owner';
        const primaryAssigneeId = primaryOwner?.id || effectiveTicket?.assigned_to_user_id || payload.assigned_to_user_id;
        const extraAssigneeIds = levelOwners.slice(1).map(o => o.id).filter(Boolean);

        await this.dispatch({
            featureKey: 'hr_ticket_escalated_handler',
            templateEventKey: 'hr_ticket_escalated_handler',
            organizationId: orgId,
            entityId: ticketId,
            paramValues: {
                user_name: ownerName,
                ticket_number: ticketNo,
                level: String(level),
                reason,
                category: effectiveTicket?.category?.category_name || 'HR Request',
                submitter: empName,
                subject: effectiveTicket?.subject || payload.subject || 'HR Request',
                previous_level: String(Math.max(level - 1, 1))
            },
            summaryMessage: `HR Ticket #${ticketNo} escalated to Level ${level} (${ownerName})`,
            contextualUserIds: {
                assigneeId: primaryAssigneeId,
                extraUserIds: extraAssigneeIds
            }
        });

        try {
            const { EmailRecipientResolver } = await import('./EmailRecipientResolver');
            const primaryHandlerEmail = primaryOwner?.email || effectiveTicket?.assigned_to?.email;
            const extraHandlerEmails = levelOwners.slice(1).map(o => o.email).filter(Boolean) as string[];

            const emailResult = await EmailRecipientResolver.resolveRecipients({
                organizationId: orgId,
                propertyId: effectiveTicket?.property_id || payload?.property_id,
                featureKey: 'hr_ticket_escalated_handler',
                contextualRecipients: {
                    assigneeEmail: primaryHandlerEmail,
                    extraEmails: extraHandlerEmails
                }
            });

            if (emailResult.enabled && emailResult.emails.length > 0) {
                const { EmailService } = await import('./EmailService');
                for (const email of emailResult.emails) {
                    EmailService.sendHrTicketEscalatedEmail({
                        emailTo: email,
                        ticket: effectiveTicket,
                        assigneeName: ownerName,
                        level,
                        reason,
                        submitterName: empName
                    }).catch(err => console.error('[WhatsAppEventProcessor] Escalation email error:', err));
                }
            }
        } catch (err) {
            console.error('[WhatsAppEventProcessor] Escalation email resolve error:', err);
        }
    },

    async handleHrTicketSlaWarning(payload: any): Promise<void> {
        const ticketId = payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, assigned_to:users!assigned_to_user_id(full_name)')
            .eq('id', ticketId)
            .maybeSingle();

        const effectiveTicket = ticket || payload;
        const orgId = payload.organization_id || effectiveTicket?.organization_id;
        const level = effectiveTicket?.current_level || 1;
        const levelOwners = await this.resolveHrLevelOwners(effectiveTicket, level);
        const primaryOwner = levelOwners[0] || effectiveTicket?.assigned_to;
        const ownerName = primaryOwner?.full_name || primaryOwner?.email || 'Owner';
        const primaryAssigneeId = primaryOwner?.id || effectiveTicket?.assigned_to_user_id || payload.assigned_to_user_id;
        const extraAssigneeIds = levelOwners.slice(1).map(o => o.id).filter(Boolean);
        const ticketNo = effectiveTicket?.ticket_number || payload.ticket_number;

        await this.dispatch({
            featureKey: 'hr_ticket_sla_warning',
            templateEventKey: 'hr_ticket_sla_warning',
            organizationId: orgId,
            entityId: ticketId,
            paramValues: {
                user_name: ownerName,
                ticket_number: ticketNo,
                remaining_time: payload.remaining_hours || '4 hours',
                subject: effectiveTicket?.subject || payload.subject || 'HR Request',
                sla_deadline: formatWhatsAppDateTime(effectiveTicket?.sla_due_at || payload.sla_due_at),
                next_level: String(Math.min(level + 1, 4))
            },
            summaryMessage: `SLA warning for HR Ticket #${ticketNo}`,
            contextualUserIds: {
                assigneeId: primaryAssigneeId,
                extraUserIds: extraAssigneeIds
            }
        });
    },

    async handleHrTicketSlaBreached(payload: any): Promise<void> {
        const ticketId = payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, assigned_to:users!assigned_to_user_id(full_name), category:hr_ticket_categories(category_name)')
            .eq('id', ticketId)
            .maybeSingle();

        const effectiveTicket = ticket || payload;
        const orgId = payload.organization_id || effectiveTicket?.organization_id;
        const level = effectiveTicket?.current_level || 1;
        const levelOwners = await this.resolveHrLevelOwners(effectiveTicket, level);
        const primaryOwner = levelOwners[0] || effectiveTicket?.assigned_to;
        const ownerName = primaryOwner?.full_name || primaryOwner?.email || 'Unassigned';
        const primaryAssigneeId = primaryOwner?.id || effectiveTicket?.assigned_to_user_id || payload.assigned_to_user_id;
        const extraAssigneeIds = levelOwners.slice(1).map(o => o.id).filter(Boolean);
        const ticketNo = effectiveTicket?.ticket_number || payload.ticket_number;

        await this.dispatch({
            featureKey: 'hr_grievance_sla_breached',
            templateEventKey: 'hr_ticket_sla_warning',
            organizationId: orgId,
            entityId: ticketId,
            paramValues: {
                user_name: ownerName,
                ticket_number: ticketNo,
                remaining_time: '0 hours (BREACHED)',
                subject: effectiveTicket?.subject || payload.subject || 'HR Request',
                sla_deadline: formatWhatsAppDateTime(effectiveTicket?.sla_due_at || payload.sla_due_at),
                next_level: String(Math.min(level + 1, 4))
            },
            summaryMessage: `CRITICAL: HR Ticket #${ticketNo} SLA Breached`,
            contextualUserIds: {
                assigneeId: primaryAssigneeId,
                extraUserIds: extraAssigneeIds
            }
        });
    },

    async handleHrConfidentialAlert(payload: any): Promise<void> {
        const ticketId = payload.id;
        const orgId = payload.organization_id;
        const ticketNo = payload.ticket_number || 'HR-CONF-000';

        // Fetch full ticket details with assigned handler
        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, category:hr_ticket_categories(*), assigned_to:users!assigned_to_user_id(id, full_name, email, phone)')
            .eq('id', ticketId)
            .maybeSingle();

        const effectiveTicket = ticket || payload;
        const isAnon = Boolean(effectiveTicket.is_anonymous) || effectiveTicket.ticket_type === 'anonymous_feedback';
        const categoryLabel = isAnon ? 'Anonymous Feedback' : 'Confidential Grievance';
        const submitterLabel = isAnon ? 'Anonymous Employee' : 'Confidential Submitter';
        const level = effectiveTicket.current_level || 1;

        const levelOwners = await this.resolveHrLevelOwners(effectiveTicket, level);
        const primaryOwner = levelOwners[0] || effectiveTicket.assigned_to;
        const assignedName = primaryOwner?.full_name || primaryOwner?.email || 'Authority';
        const primaryAssigneeId = primaryOwner?.id || effectiveTicket.assigned_to_user_id || payload.assigned_to_user_id;
        const extraAssigneeIds = levelOwners.slice(1).map(o => o.id).filter(Boolean);

        // 1. WhatsApp Alert to Assigned Handler(s) & Omnichannel matrix recipients
        if (primaryAssigneeId) {
            await this.dispatch({
                featureKey: 'hr_ticket_assigned_handler_v2',
                templateEventKey: 'hr_ticket_assigned_handler_v2',
                organizationId: orgId,
                entityId: ticketId,
                paramValues: {
                    user_name: assignedName,
                    ticket_number: ticketNo,
                    level: String(level),
                    category: categoryLabel,
                    submitter: submitterLabel,
                    subject: effectiveTicket.subject || payload.subject || 'Confidential Submission',
                    sla_deadline: formatWhatsAppDateTime(effectiveTicket.sla_due_at || payload.sla_due_at)
                },
                summaryMessage: `Confidential HR alert received: #${ticketNo}`,
                contextualUserIds: {
                    assigneeId: primaryAssigneeId,
                    extraUserIds: extraAssigneeIds
                }
            });
        }

        // 2. Email Alert to Assigned Handler(s) - strictly respecting Omnichannel Matrix
        const primaryHandlerEmail = primaryOwner?.email || effectiveTicket.assigned_to?.email;
        const extraHandlerEmails = levelOwners.slice(1).map(o => o.email).filter(Boolean) as string[];

        if (primaryHandlerEmail || extraHandlerEmails.length > 0) {
            try {
                const { EmailRecipientResolver } = await import('./EmailRecipientResolver');
                const emailResult = await EmailRecipientResolver.resolveRecipients({
                    organizationId: orgId,
                    propertyId: effectiveTicket.property_id || payload?.property_id,
                    featureKey: 'hr_ticket_assigned_handler_v2',
                    contextualRecipients: {
                        assigneeEmail: primaryHandlerEmail,
                        extraEmails: extraHandlerEmails
                    }
                });

                if (emailResult.enabled && emailResult.emails.length > 0) {
                    const { EmailService } = await import('./EmailService');
                    for (const email of emailResult.emails) {
                        EmailService.sendHrTicketAssignedEmail({
                            emailTo: email,
                            ticket: effectiveTicket,
                            assigneeName: assignedName,
                            submitterName: submitterLabel,
                            categoryName: categoryLabel
                        }).catch(err => console.error('[WhatsAppEventProcessor] Confidential assigned email error:', err));
                    }
                }
            } catch (emailErr) {
                console.error('[WhatsAppEventProcessor] Confidential assigned email error:', emailErr);
            }
        }
    },

    async handleHrTicketResolved(payload: any): Promise<void> {
        const ticketId = payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, raised_by:users!raised_by_user_id(full_name, email), resolver:users!resolved_by_user_id(full_name)')
            .eq('id', ticketId)
            .maybeSingle();

        const orgId = payload.organization_id || ticket?.organization_id;
        const isAnonymous = ticket?.is_anonymous || payload.is_anonymous || ticket?.ticket_type === 'anonymous_feedback';
        const empName = isAnonymous ? 'Anonymous Employee' : (ticket?.raised_by?.full_name || 'Employee');
        const ticketNo = ticket?.ticket_number || payload.ticket_number;
        const resolverName = ticket?.resolver?.full_name || 'HR Team';
        const resolutionNote = ticket?.resolution_note || payload.resolution_note || 'Resolved by HR team';

        if (!isAnonymous && (ticket?.raised_by_user_id || payload.raised_by_user_id)) {
            await this.dispatch({
                featureKey: 'hr_ticket_resolved_ack',
                templateEventKey: 'hr_ticket_resolved_ack',
                organizationId: orgId,
                entityId: ticketId,
                paramValues: {
                    user_name: empName,
                    ticket_number: ticketNo,
                    resolver_name: resolverName,
                    resolution_note: resolutionNote,
                    date: formatWhatsAppDate(new Date())
                },
                summaryMessage: `HR Ticket #${ticketNo} resolved by ${resolverName}. Submitter acknowledgment requested.`,
                contextualUserIds: { requesterId: ticket?.raised_by_user_id || payload.raised_by_user_id }
            });
        }

        // Trigger-Driven Resolution Email (Resend / SMTP) - strictly respecting Omnichannel Matrix
        if (!isAnonymous && ticket?.raised_by?.email) {
            try {
                const { EmailRecipientResolver } = await import('./EmailRecipientResolver');
                const emailResult = await EmailRecipientResolver.resolveRecipients({
                    organizationId: orgId,
                    propertyId: ticket?.property_id || payload?.property_id,
                    featureKey: 'hr_ticket_resolved_ack',
                    contextualRecipients: {
                        requesterEmail: ticket.raised_by.email
                    }
                });

                if (emailResult.enabled && emailResult.emails.length > 0) {
                    const { EmailService } = await import('./EmailService');
                    for (const email of emailResult.emails) {
                        EmailService.sendHrTicketResolvedEmail({
                            emailTo: email,
                            ticket: ticket || payload,
                            submitterName: empName,
                            resolverName,
                            resolutionNote
                        }).catch(err => console.error('[WhatsAppEventProcessor] Trigger-driven resolution email error:', err));
                    }
                }
            } catch (emailErr) {
                console.error('[WhatsAppEventProcessor] Resolution email error:', emailErr);
            }
        }
    },

    async handleHrTicketCommentAdded(payload: any): Promise<void> {
        // Strictly exclude internal notes from WhatsApp to prevent internal discussion leaks
        if (payload.is_internal) {
            return;
        }

        const ticketId = payload.ticket_id || payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, raised_by:users!raised_by_user_id(full_name, email), assigned_to:users!assigned_to_user_id(full_name, email)')
            .eq('id', ticketId)
            .maybeSingle();

        const { data: sender } = await supabaseAdmin
            .from('users')
            .select('full_name')
            .eq('id', payload.sender_user_id)
            .maybeSingle();

        const effectiveTicket = ticket || payload;
        const orgId = payload.organization_id || effectiveTicket?.organization_id;
        const isAnonymous = effectiveTicket?.is_anonymous || effectiveTicket?.ticket_type === 'anonymous_feedback';
        const isSenderEmployee = payload.sender_user_id === effectiveTicket?.raised_by_user_id;

        const senderName = (isAnonymous && isSenderEmployee) ? 'Anonymous Employee' : (sender?.full_name || 'Team Member');
        const ticketNo = effectiveTicket?.ticket_number || payload.ticket_number;
        const msgSnippet = (payload.message || payload.content || '').slice(0, 100);

        const level = effectiveTicket?.current_level || 1;
        const levelOwners = isSenderEmployee ? await this.resolveHrLevelOwners(effectiveTicket, level) : [];
        const primaryTarget = isSenderEmployee ? (levelOwners[0] || effectiveTicket?.assigned_to) : effectiveTicket?.raised_by;
        const primaryTargetId = primaryTarget?.id || (isSenderEmployee ? effectiveTicket?.assigned_to_user_id : effectiveTicket?.raised_by_user_id);
        const extraTargetIds = isSenderEmployee ? levelOwners.slice(1).map(o => o.id).filter(Boolean) : [];
        const targetName = isSenderEmployee
            ? (primaryTarget?.full_name || primaryTarget?.email || 'Handler')
            : (isAnonymous ? 'Anonymous Employee' : (effectiveTicket?.raised_by?.full_name || 'Employee'));

        // If target is anonymous submitter, suppress WhatsApp since anonymous submitters have no registered phone
        if (!isSenderEmployee && isAnonymous) {
            return;
        }

        if (primaryTargetId) {
            await this.dispatch({
                featureKey: 'hr_ticket_comment_added',
                templateEventKey: 'hr_ticket_comment_added',
                organizationId: orgId,
                entityId: ticketId,
                paramValues: {
                    user_name: targetName,
                    ticket_number: ticketNo,
                    commenter_name: senderName,
                    comment_snippet: msgSnippet,
                    date: formatWhatsAppDate(new Date())
                },
                summaryMessage: `New comment on HR Ticket #${ticketNo} from ${senderName}`,
                contextualUserIds: {
                    assigneeId: isSenderEmployee ? primaryTargetId : undefined,
                    requesterId: !isSenderEmployee ? primaryTargetId : undefined,
                    extraUserIds: extraTargetIds
                }
            });
        }

        const primaryTargetEmail = primaryTarget?.email;
        const extraTargetEmails = isSenderEmployee ? levelOwners.slice(1).map(o => o.email).filter(Boolean) as string[] : [];

        if ((primaryTargetEmail || extraTargetEmails.length > 0) && (!isAnonymous || isSenderEmployee)) {
            try {
                const { EmailRecipientResolver } = await import('./EmailRecipientResolver');
                const emailResult = await EmailRecipientResolver.resolveRecipients({
                    organizationId: orgId,
                    propertyId: effectiveTicket?.property_id || payload?.property_id,
                    featureKey: 'hr_ticket_comment_added',
                    contextualRecipients: {
                        assigneeEmail: isSenderEmployee ? primaryTargetEmail : undefined,
                        extraEmails: isSenderEmployee ? extraTargetEmails : undefined,
                        requesterEmail: !isSenderEmployee ? primaryTargetEmail : undefined
                    }
                });

                if (emailResult.enabled && emailResult.emails.length > 0) {
                    const { EmailService } = await import('./EmailService');
                    for (const email of emailResult.emails) {
                        EmailService.sendHrTicketCommentAddedEmail({
                            emailTo: email,
                            ticket: effectiveTicket,
                            recipientName: targetName,
                            senderName,
                            commentSnippet: msgSnippet
                        }).catch(err => console.error('[WhatsAppEventProcessor] Comment email error:', err));
                    }
                }
            } catch (emailErr) {
                console.error('[WhatsAppEventProcessor] Comment email error:', emailErr);
            }
        }
    },

    async handleHrTicketAcknowledged(payload: any): Promise<void> {
        const ticketId = payload.id;
        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, raised_by:users!raised_by_user_id(full_name, email), assigned_to:users!assigned_to_user_id(full_name, email)')
            .eq('id', ticketId)
            .maybeSingle();

        const orgId = payload.organization_id || ticket?.organization_id;
        const isAnonymous = ticket?.is_anonymous || payload.is_anonymous || ticket?.ticket_type === 'anonymous_feedback';
        const empName = isAnonymous ? 'Anonymous Employee' : (ticket?.raised_by?.full_name || 'Employee');
        const ticketNo = ticket?.ticket_number || payload.ticket_number;
        const handlerName = ticket?.assigned_to?.full_name || 'HR Handler';

        await this.dispatch({
            featureKey: 'hr_ticket_acknowledged_closed',
            templateEventKey: 'hr_ticket_acknowledged_closed',
            organizationId: orgId,
            entityId: ticketId,
            paramValues: {
                user_name: handlerName,
                submitter_name: empName,
                ticket_number: ticketNo,
                subject: ticket?.subject || payload.subject || 'HR Request',
                date: formatWhatsAppDate(new Date())
            },
            summaryMessage: `HR Ticket #${ticketNo} acknowledged and closed by submitter ${empName}`,
            contextualUserIds: { assigneeId: ticket?.assigned_to_user_id || payload.assigned_to_user_id }
        });

        if (ticket?.assigned_to?.email) {
            try {
                const { EmailRecipientResolver } = await import('./EmailRecipientResolver');
                const emailResult = await EmailRecipientResolver.resolveRecipients({
                    organizationId: orgId,
                    propertyId: ticket?.property_id || payload?.property_id,
                    featureKey: 'hr_ticket_acknowledged_closed',
                    contextualRecipients: {
                        assigneeEmail: ticket.assigned_to.email
                    }
                });

                if (emailResult.enabled && emailResult.emails.length > 0) {
                    const { EmailService } = await import('./EmailService');
                    for (const email of emailResult.emails) {
                        EmailService.sendHrTicketAcknowledgedEmail({
                            emailTo: email,
                            ticket: ticket || payload,
                            handlerName,
                            submitterName: empName
                        }).catch(err => console.error('[WhatsAppEventProcessor] Acknowledged email error:', err));
                    }
                }
            } catch (emailErr) {
                console.error('[WhatsAppEventProcessor] Acknowledged email error:', emailErr);
            }
        }
    },

    async handleHrTicketReporteeAlert(payload: any): Promise<void> {
        const ticketId = payload.id;
        const orgId = payload.organization_id;
        const managerUserId = payload.manager_user_id;

        const { data: ticket } = await supabaseAdmin
            .from('hr_tickets')
            .select('*, category:hr_ticket_categories(category_name), assigned_to:users!assigned_to_user_id(full_name)')
            .eq('id', ticketId)
            .maybeSingle();

        const reporteeName = ticket?.assigned_to?.full_name || payload.reportee_name || 'Reportee';
        const ticketNo = ticket?.ticket_number || payload.ticket_number;

        if (managerUserId) {
            const { data: mgr } = await supabaseAdmin
                .from('users')
                .select('full_name')
                .eq('id', managerUserId)
                .maybeSingle();

            await this.dispatch({
                featureKey: 'hr_ticket_reportee_alert',
                templateEventKey: 'hr_ticket_reportee_alert',
                organizationId: orgId,
                entityId: ticketId,
                paramValues: {
                    user_name: mgr?.full_name || 'Manager',
                    ticket_number: ticketNo,
                    reportee_name: reporteeName,
                    subject: ticket?.subject || payload.subject || 'Grievance',
                    category_name: ticket?.category?.category_name || 'HR Query',
                    date: formatWhatsAppDate(new Date())
                },
                summaryMessage: `Department alert: Ticket #${ticketNo} assigned to reportee ${reporteeName}`,
                contextualUserIds: { extraUserIds: [managerUserId] }
            });
        }
    }
};
