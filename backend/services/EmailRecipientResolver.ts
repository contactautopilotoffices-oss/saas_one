import {loadHrRules, mutedEmails} from '@/backend/lib/candidates/hr-routing';
import { allowsChannel, type DisabledNotifications } from "@/backend/lib/candidates/hrms-notifications";
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

export interface FeatureEmailConfig {
    enabled?: boolean;
    roles?: string[];
    user_ids?: string[];
    custom_emails?: string[];
    property_overrides?: Record<string, {
        enabled?: boolean;
        roles?: string[];
        user_ids?: string[];
        custom_emails?: string[];
    }>;
    notify_assignee?: boolean;
    notify_requester?: boolean;
    notify_approver?: boolean;
    reminder_minutes?: number | null;
}

const ALIAS_MAP: Record<string, string> = {
    meeting_rooms: 'meeting_room_booked',
    reminder_meeting_room: 'meeting_room_start_reminder',
    meeting_room_reminder: 'meeting_room_start_reminder',
    tickets: 'ticket_created',
    material_requests: 'material_request_created',
    comparative_quotes: 'comparative_uploaded',
    material_delivery: 'material_delivered',
    monthly_requisitions: 'monthly_requisition_uploaded',
    crm_leads: 'lead_created',
    checklists: 'checklist_slot_reminder',
    ppm: 'reminder_ppm',
    cafeteria_revenue: 'vendor_revenue_recorded',
    vendor_revenue: 'vendor_revenue_recorded',
    user_management: 'user_pending_approval',
    user_pending_approval: 'user_pending_approval',
    user_approved: 'user_approved',
    visitor_management: 'visitor_approval_requested',
    visitor_approval_requested: 'visitor_approval_requested',
    visitor_approved: 'visitor_approved',
    visitor_rejected: 'visitor_rejected',
    hr_grievance_created: 'hr_ticket_created_submitter_v2',
    hr_ticket_created: 'hr_ticket_created_submitter_v2',
    hr_ticket_created_submitter_v2: 'hr_ticket_created_submitter_v2',
    hr_ticket_submitted_v2: 'hr_ticket_created_submitter_v2',
    hr_ticket_created_submitter: 'hr_ticket_created_submitter_v2',
    hr_grievance_created_emp: 'hr_ticket_created_submitter_v2',
    hr_grievance_assigned: 'hr_ticket_assigned_handler_v2',
    hr_grievance_assigned_mgr: 'hr_ticket_assigned_handler_v2',
    hr_ticket_assigned: 'hr_ticket_assigned_handler_v2',
    hr_ticket_assigned_handler_v2: 'hr_ticket_assigned_handler_v2',
    hr_ticket_assigned_v2: 'hr_ticket_assigned_handler_v2',
    hr_ticket_assigned_handler: 'hr_ticket_assigned_handler_v2',
    hr_confidential_director_alert: 'hr_ticket_assigned_handler_v2',
    hr_grievance_escalated: 'hr_ticket_escalated_handler',
    hr_grievance_level_escalated: 'hr_ticket_escalated_handler',
    hr_ticket_escalated_handler: 'hr_ticket_escalated_handler',
    hr_grievance_sla_warning: 'hr_ticket_sla_warning',
    hr_ticket_sla_warning: 'hr_ticket_sla_warning',
    hr_ticket_sla_reminder: 'hr_ticket_sla_warning',
    hr_grievance_sla_breached: 'hr_ticket_sla_warning',
    hr_grievance_resolved: 'hr_ticket_resolved_ack',
    hr_grievance_status_resolved: 'hr_ticket_resolved_ack',
    hr_ticket_resolved_ack: 'hr_ticket_resolved_ack',
    hr_ticket_acknowledged_closed: 'hr_ticket_acknowledged_closed',
    hr_ticket_status_updated: 'hr_ticket_status_updated',
    hr_grievance_comment_added: 'hr_ticket_comment_added',
    hr_ticket_comment_added: 'hr_ticket_comment_added',
    hr_ticket_reportee_alert: 'hr_ticket_reportee_alert'
};

export const DEFAULT_EMAIL_SERVICE_CONFIG: Record<string, FeatureEmailConfig> = {
    // HR Events
    hr_ticket_created: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_requester: true, notify_assignee: true },
    hr_ticket_created_submitter_v2: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_requester: true },
    hr_ticket_assigned: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_assignee: true },
    hr_ticket_assigned_handler_v2: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_assignee: true },
    hr_ticket_escalated_handler: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    hr_ticket_sla_reminder: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_assignee: true },
    hr_ticket_sla_warning: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_assignee: true },
    hr_ticket_status_updated: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    hr_ticket_resolved_ack: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    hr_ticket_acknowledged_closed: { enabled: true, roles: [], user_ids: [], notify_assignee: true, notify_approver: true },
    hr_ticket_reportee_alert: { enabled: true, roles: [], user_ids: [], notify_approver: true },
    hr_confidential_director_alert: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    hr_ticket_comment_added: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_assignee: true },

    vendor_revenue_recorded: { enabled: true, roles: ['property_admin', 'org_super_admin', 'accounts'], user_ids: [], notify_requester: true },
    vendor_revenue_reminder: { enabled: true, roles: ['property_admin'], user_ids: [], notify_assignee: true, notify_requester: true },
    ticket_created: { enabled: true, roles: ['property_admin', 'staff'], user_ids: [], notify_assignee: true, notify_requester: true },
    client_ticket_created: { enabled: false, roles: [], user_ids: [], notify_assignee: false, notify_requester: false },
    critical_ticket_created: { enabled: false, roles: [], user_ids: [], notify_assignee: false, notify_requester: false },
    ticket_assigned: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    ticket_completed: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    ticket_reply: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_assignee: true },
    ticket_waitlisted: { enabled: false, roles: [], user_ids: [], notify_requester: true, notify_assignee: true },
    ticket_pending_validation: { enabled: false, roles: [], user_ids: [], notify_requester: true },
    ticket_validated: { enabled: false, roles: [], user_ids: [], notify_assignee: true },
    reminder_ticket_sla: { enabled: false, roles: ['property_admin', 'org_super_admin'], user_ids: [], notify_assignee: true },
    checklist_slot_reminder: { enabled: false, roles: ['mst', 'staff'], user_ids: [], notify_assignee: true },
    checklist_started: { enabled: false, roles: ['mst', 'staff'], user_ids: [], notify_assignee: true },
    checklist_completed: { enabled: true, roles: ['property_admin', 'soft_service_manager', 'soft_service_supervisor'], user_ids: [], notify_approver: true, notify_requester: true },
    checklist_overdue_alert: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [], notify_assignee: true },
    checklist_rated: { enabled: false, roles: [], user_ids: [], notify_requester: true },
    checklists: { enabled: true, roles: ['property_admin'], user_ids: [] },
    daily_property_report: { enabled: true, roles: ['org_super_admin', 'owner', 'admin'], user_ids: [] },
    material_request_created: { enabled: true, roles: ['procurement', 'org_super_admin'], user_ids: [], notify_assignee: true },
    material_requests: { enabled: true, roles: ['procurement', 'org_super_admin'], user_ids: [], notify_assignee: true },
    comparative_uploaded: { enabled: true, roles: ['org_super_admin', 'procurement'], user_ids: [], notify_approver: true },
    comparative_quotes: { enabled: true, roles: ['org_super_admin', 'procurement'], user_ids: [], notify_approver: true },
    comparative_approved: { enabled: true, roles: ['procurement'], user_ids: [], notify_requester: true },
    comparative_rejected: { enabled: true, roles: ['procurement'], user_ids: [] },
    material_delivered: { enabled: true, roles: ['property_admin', 'procurement'], user_ids: [], notify_requester: true },
    reimbursement_claim_submitted: { enabled: true, roles: [], user_ids: [], notify_approver: true, notify_requester: false, notify_assignee: false },
    reimbursement_claim_approved: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_approver: false, notify_assignee: false },
    reimbursement_claim_rejected: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_approver: false, notify_assignee: false },
    reimbursement_claim_paid: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_approver: false, notify_assignee: false },
    reimbursement_claim_evidence_requested: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_approver: false, notify_assignee: false },
    reimbursement_claim_evidence_provided: { enabled: true, roles: [], user_ids: [], notify_requester: false, notify_approver: true, notify_assignee: false },
    material_delivery: { enabled: true, roles: ['property_admin', 'procurement'], user_ids: [], notify_requester: true },
    monthly_requisition_uploaded: { enabled: true, roles: ['procurement', 'org_super_admin'], user_ids: [], notify_requester: true },
    monthly_requisitions: { enabled: true, roles: ['procurement', 'org_super_admin'], user_ids: [] },
    requisition_approval_requested: { enabled: true, roles: ['org_super_admin'], user_ids: [], notify_approver: true },
    requisition_status_updated: { enabled: true, roles: ['procurement'], user_ids: [], notify_requester: true },
    requisition_po_issued: { enabled: true, roles: ['property_admin'], user_ids: [], notify_requester: true },
    procurement_vendor_tag: { enabled: true, roles: ['procurement'], user_ids: [] },
    procurement_vendor_aligned: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    meeting_rooms: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [], notify_requester: true },
    meeting_room_booked: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [], notify_requester: true },
    meeting_room_cancelled: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [], notify_requester: true },
    meeting_room_start_reminder: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [], notify_requester: true, reminder_minutes: 10 },
    meeting_room_end_reminder: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [], notify_requester: true, reminder_minutes: 10 },
    reminder_ppm: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [] },
    lead_created: { enabled: true, roles: ['sales', 'org_super_admin'], user_ids: [] },
    lead_assigned: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    crm_leads: { enabled: true, roles: ['org_super_admin'], user_ids: [], notify_assignee: true },
    user_pending_approval: { enabled: true, roles: ['org_super_admin', 'property_admin'], user_ids: [] },
    user_approved: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    visitor_approval_requested: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    visitor_approved: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    visitor_rejected: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    facility_request_created: { enabled: true, roles: ['property_admin', 'mst', 'staff', 'soft_service_staff'], user_ids: [] },
    facility_request_resolved: { enabled: true, roles: ['property_admin'], user_ids: [] }
};

export const ORG_SCOPED_ROLES = new Set([
    'org_super_admin', 'master_admin', 'procurement', 'procurement_user', 'org_admin', 'owner', 'admin',
    'bd_admin', 'bd_super_admin', 'bd_rep', 'sales', 'sales_executive', 'accounts'
]);

const VALID_APP_ROLES = new Set([
    'master_admin', 'org_super_admin', 'property_admin', 'staff', 'tenant',
    'food_vendor', 'mst', 'security', 'vendor', 'soft_service_staff',
    'soft_service_supervisor', 'soft_service_manager', 'super_tenant',
    'maintenance_vendor', 'procurement', 'bd_rep', 'bd_admin', 'org_admin',
    'accounts', 'ops_super_admin', 'hr', 'hr_head', 'tech', 'it', 'design', 'legal'
]);

export function normalizeAndFilterRoles(roles: string[]): string[] {
    const out = new Set<string>();
    for (const r of roles) {
        const lower = (r || '').trim().toLowerCase();
        if (lower === 'soft_services' || lower === 'staff_soft_services') {
            out.add('soft_service_staff');
            out.add('soft_service_manager');
            out.add('soft_service_supervisor');
        } else if (VALID_APP_ROLES.has(lower)) {
            out.add(lower);
        }
    }
    return Array.from(out);
}

export interface ResolveRecipientsOptions {
    organizationId: string;
    propertyId?: string | null;
    featureKey: string;
    contextualEmails?: (string | null | undefined)[];
    contextualRecipients?: {
        assigneeEmail?: string | null;
        requesterEmail?: string | null;
        approverEmail?: string | null;
        /** Several approvers at once (e.g. every person on a reimbursement approval step). */
        approverEmails?: string[];
        extraEmails?: string[];
    };
}

export interface ResolvedRecipientsResult {
    enabled: boolean;
    emails: string[];
    config: FeatureEmailConfig;
}

const OPT_IN_CONTEXTUAL_FEATURES = new Set(['client_ticket_created', 'critical_ticket_created']);

const resolveContextualFlag = (overrideVal: any, ruleVal: any, fallbackIfUnset: boolean): boolean => {
    if (overrideVal !== undefined) return overrideVal === true;
    if (ruleVal !== undefined) return ruleVal === true;
    return fallbackIfUnset;
};

export const EmailRecipientResolver = {
    /**
     * Resolves target email addresses for a specific feature event dynamically based on org email settings.
     */
    async resolveRecipients(options: ResolveRecipientsOptions): Promise<ResolvedRecipientsResult> {
        const { organizationId, propertyId, featureKey, contextualEmails = [] } = options;

        if (!organizationId) {
            return { enabled: true, emails: [], config: DEFAULT_EMAIL_SERVICE_CONFIG[featureKey] || {} };
        }

        // 1. Fetch organization settings
        const { data: orgData, error: settingsError } = await supabaseAdmin
            .from('organization_settings')
            .select('notification_matrix, email_service_config, email_preferences, hrms_disabled_notifications')
            .eq('organization_id', organizationId)
            .maybeSingle();

        const matrix = orgData?.notification_matrix || {};
        const orgConfigMap = orgData?.email_service_config || {};

        // Find matrix rule for this featureKey across all modules, prioritizing canonical v2 key
        const canonicalKey = ALIAS_MAP[featureKey] || featureKey;
        if (canonicalKey.startsWith('hr_ticket_')) {
            if (settingsError) throw settingsError;
            if (!allowsChannel((orgData as {hrms_disabled_notifications?: DisabledNotifications} | null)?.hrms_disabled_notifications,canonicalKey,'email'))
                return { enabled: false, emails: [], config: {enabled:false} };
        }
        const searchKeys = Array.from(new Set([canonicalKey, featureKey].filter(Boolean)));
        let matrixRule: any = null;
        for (const key of searchKeys) {
            for (const mod of Object.values(matrix)) {
                if (mod && typeof mod === 'object' && (mod as any)[key]) {
                    matrixRule = (mod as any)[key];
                    break;
                }
            }
            if (matrixRule) break;
        }

        let featureConfig: FeatureEmailConfig;
        if (matrixRule) {
            let propOverride: any = null;
            if (propertyId && matrixRule.property_overrides && matrixRule.property_overrides[propertyId]) {
                propOverride = matrixRule.property_overrides[propertyId];
            }

            const isMasterEnabled = (propOverride && propOverride.enabled !== undefined)
                ? propOverride.enabled !== false
                : (matrixRule.enabled !== false);

            const isEmailEnabled = isMasterEnabled && (
                (propOverride && propOverride.channels && propOverride.channels.email !== undefined)
                    ? (propOverride.channels.email === true)
                    : (matrixRule.channels?.email === true)
            );

            const isOptInContextual = OPT_IN_CONTEXTUAL_FEATURES.has(canonicalKey);
            featureConfig = {
                enabled: isEmailEnabled,
                roles: propOverride?.roles || matrixRule.roles || [],
                user_ids: propOverride?.user_ids || matrixRule.user_ids || [],
                custom_emails: propOverride?.custom_emails || matrixRule.custom_emails || [],
                notify_assignee: resolveContextualFlag(propOverride?.notify_assignee, matrixRule.notify_assignee, !isOptInContextual),
                notify_requester: resolveContextualFlag(propOverride?.notify_requester, matrixRule.notify_requester, !isOptInContextual),
                notify_approver: resolveContextualFlag(propOverride?.notify_approver, matrixRule.notify_approver, !isOptInContextual),
                property_overrides: matrixRule.property_overrides || {}
            };
        } else {
            featureConfig = orgConfigMap[featureKey] || DEFAULT_EMAIL_SERVICE_CONFIG[featureKey] || {
                enabled: false,
                roles: [],
                user_ids: [],
                custom_emails: []
            };

            // Check if property-specific override exists in legacy orgConfigMap
            if (propertyId && featureConfig.property_overrides && featureConfig.property_overrides[propertyId]) {
                const override = featureConfig.property_overrides[propertyId];
                featureConfig = {
                    ...featureConfig,
                    ...override,
                    enabled: override.enabled !== undefined ? override.enabled : featureConfig.enabled
                };
            }
        }

        // Check if feature email channel is disabled
        if (!featureConfig.enabled) {
            return { enabled: false, emails: [], config: featureConfig };
        }

        const targetRoles = normalizeAndFilterRoles(featureConfig.roles || []);
        const targetUserIds = featureConfig.user_ids || [];
        const customEmails = featureConfig.custom_emails || [];

        const orgRoles = targetRoles.filter(r => ORG_SCOPED_ROLES.has(r.toLowerCase()));
        const propertyRoles = targetRoles.filter(r => !ORG_SCOPED_ROLES.has(r.toLowerCase()));

        const recipientEmails = new Set<string>();

        // Include explicit custom emails
        customEmails.forEach(e => {
            if (e && typeof e === 'string' && e.trim()) {
                recipientEmails.add(e.trim().toLowerCase());
            }
        });

        // Include contextual emails strictly according to each individual flag in the Omnichannel matrix
        if (options.contextualRecipients) {
            const { assigneeEmail, requesterEmail, approverEmail, approverEmails, extraEmails } = options.contextualRecipients;
            if (featureConfig.notify_assignee && assigneeEmail) recipientEmails.add(assigneeEmail.trim().toLowerCase());
            if (featureConfig.notify_requester && requesterEmail) recipientEmails.add(requesterEmail.trim().toLowerCase());
            if (featureConfig.notify_approver && approverEmail) recipientEmails.add(approverEmail.trim().toLowerCase());
            if (featureConfig.notify_approver) approverEmails?.forEach(e => { if (e?.trim()) recipientEmails.add(e.trim().toLowerCase()); });
            if ((featureConfig.notify_assignee || featureConfig.notify_requester) && extraEmails) {
                extraEmails.forEach(e => { if (e?.trim()) recipientEmails.add(e.trim().toLowerCase()); });
            }
        } else if (contextualEmails && contextualEmails.length > 0) {
            // Fallback for legacy calls passing an un-tagged array
            if (featureConfig.notify_requester !== false || featureConfig.notify_assignee !== false || featureConfig.notify_approver !== false) {
                contextualEmails.forEach(e => {
                    if (e && typeof e === 'string' && e.trim()) {
                        recipientEmails.add(e.trim().toLowerCase());
                    }
                });
            }
        }

        // 2. Parallel Database Lookups
        const tasks: Promise<any>[] = [];

        // Task A: Org Memberships by role
        if (orgRoles.length > 0) {
            tasks.push(
                Promise.resolve(
                    supabaseAdmin
                        .from('organization_memberships')
                        .select('users:user_id(email)')
                        .eq('organization_id', organizationId)
                        .eq('is_active', true)
                        .in('role', orgRoles)
                )
            );
        } else {
            tasks.push(Promise.resolve(null));
        }

        // Task B: Property Memberships by role (Strictly scoped by property_id)
        if (propertyId && propertyRoles.length > 0) {
            tasks.push(
                Promise.resolve(
                    supabaseAdmin
                        .from('property_memberships')
                        .select('users:user_id(email)')
                        .eq('property_id', propertyId)
                        .eq('is_active', true)
                        .in('role', propertyRoles)
                )
            );
        } else {
            tasks.push(Promise.resolve(null));
        }

        // Task C: Direct Users by ID
        if (targetUserIds.length > 0) {
            tasks.push(
                Promise.resolve(
                    supabaseAdmin
                        .from('users')
                        .select('email')
                        .in('id', targetUserIds)
                )
            );
        } else {
            tasks.push(Promise.resolve(null));
        }

        // Task D: Procurement User fallback if procurement role is requested
        if (targetRoles.some(r => r.toLowerCase().includes('procurement'))) {
            tasks.push(
                Promise.resolve(
                    supabaseAdmin
                        .from('users')
                        .select('email, role')
                        .or('role.eq.procurement,role.eq.procurement_user,email.ilike.%procurement%,email.ilike.%purchase%')
                )
            );
        } else {
            tasks.push(Promise.resolve(null));
        }

        const [orgMemsRes, propMemsRes, directUsersRes, procurementUsersRes] = await Promise.all(tasks);

        // Process Org Memberships
        if (orgMemsRes?.data) {
            orgMemsRes.data.forEach((m: any) => {
                const email = m.users?.email || (Array.isArray(m.users) ? m.users[0]?.email : null);
                if (email) recipientEmails.add(email.toLowerCase());
            });
        }

        // Process Property Memberships
        if (propMemsRes?.data) {
            propMemsRes.data.forEach((m: any) => {
                const email = m.users?.email || (Array.isArray(m.users) ? m.users[0]?.email : null);
                if (email) recipientEmails.add(email.toLowerCase());
            });
        }

        // Process Explicit Users
        if (directUsersRes?.data) {
            directUsersRes.data.forEach((u: any) => {
                if (u?.email) recipientEmails.add(u.email.toLowerCase());
            });
        }

        // Process Procurement Fallback Users
        if (procurementUsersRes?.data) {
            procurementUsersRes.data.forEach((u: any) => {
                if (u?.email) recipientEmails.add(u.email.toLowerCase());
            });
        }

        // Process Explicit / Hardcoded Custom Email Addresses
        if (featureConfig.custom_emails && Array.from(featureConfig.custom_emails).length > 0) {
            featureConfig.custom_emails.forEach((email: string) => {
                if (email && email.trim()) {
                    recipientEmails.add(email.trim().toLowerCase());
                }
            });
        }

        if (canonicalKey.startsWith('hr_ticket_')) {
            const muted = await mutedEmails(supabaseAdmin,await loadHrRules(supabaseAdmin,organizationId),canonicalKey);
            for(const email of muted) recipientEmails.delete(email);
        }
        return {
            enabled: true,
            emails: Array.from(recipientEmails),
            config: featureConfig
        };
    }
};
