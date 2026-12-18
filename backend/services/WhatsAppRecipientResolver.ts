import {loadHrRules, permits} from '@/backend/lib/candidates/hr-routing';
import { allowsChannel, type DisabledNotifications } from "@/backend/lib/candidates/hrms-notifications";
import { supabaseAdmin } from '@/backend/lib/supabase/admin';

export interface FeatureWhatsAppConfig {
    enabled?: boolean;
    roles?: string[];
    user_ids?: string[];
    property_overrides?: Record<string, {
        enabled?: boolean;
        roles?: string[];
        user_ids?: string[];
    }>;
    notify_assignee?: boolean;
    notify_requester?: boolean;
    notify_approver?: boolean;
    reminder_minutes?: number | null;
}

const ORG_SCOPED_ROLES = new Set([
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

function normalizeAndFilterRoles(roles: string[]): string[] {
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

export interface ResolvedWhatsAppUser {
    id: string;
    phone: string;
    name: string | null;
}

export interface ResolveWhatsAppRecipientsOptions {
    strictReads?: boolean;
    organizationId: string;
    propertyId?: string | null;
    featureKey: string;
    contextualUserIds?: (string | null | undefined)[];
    contextualUsers?: {
        assigneeId?: string | null;
        requesterId?: string | null;
        approverId?: string | null;
        /** Several approvers at once (e.g. every person on a reimbursement approval step). */
        approverIds?: string[];
        extraUserIds?: string[];
        /** Always included while the event's WhatsApp is on, whatever the tick boxes say (e.g. who pays an approved reimbursement). */
        alwaysUserIds?: string[];
    };
}

export interface ResolveWhatsAppRecipientsResult {
    enabled: boolean;
    users: ResolvedWhatsAppUser[];
    config: FeatureWhatsAppConfig;
}

const ALIAS_MAP: Record<string, string> = {
    meeting_rooms: 'meeting_room_booked',
    reminder_meeting_room: 'meeting_room_start_reminder',
    meeting_room_reminder: 'meeting_room_start_reminder',
    tickets: 'ticket_created',
    ticket_sla_reminder: 'reminder_ticket_sla',
    material_requests: 'material_request_created',
    comparative_quotes: 'comparative_uploaded',
    material_delivery: 'material_delivered',
    monthly_requisitions: 'monthly_requisition_uploaded',
    crm_leads: 'lead_created',
    checklists: 'checklist_slot_reminder',
    ppm: 'reminder_ppm',
    ppm_reminder: 'reminder_ppm',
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

export const DEFAULT_WHATSAPP_SERVICE_CONFIG: Record<string, FeatureWhatsAppConfig> = {
    // Approved HR Canonical Matrix Configs
    hr_ticket_created: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_requester: true, notify_assignee: true },
    hr_ticket_assigned: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_assignee: true },
    hr_ticket_escalated_handler: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    hr_ticket_sla_reminder: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_assignee: true },
    hr_ticket_status_updated: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    hr_ticket_created_submitter_v2: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_requester: true, notify_assignee: false },
    hr_ticket_assigned_handler_v2: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_assignee: true },
    hr_ticket_resolved_ack: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    hr_ticket_comment_added: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_assignee: true },
    hr_ticket_acknowledged_closed: { enabled: true, roles: [], user_ids: [], notify_assignee: true },

    // Legacy / Alias mappings
    hr_grievance_created_emp: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_requester: true, notify_assignee: true },
    hr_grievance_assigned_mgr: { enabled: true, roles: ['hr', 'hr_head'], user_ids: [], notify_assignee: true },
    hr_grievance_level_escalated: { enabled: true, roles: ['hr_head', 'org_super_admin', 'director'], user_ids: [], notify_assignee: true },
    hr_grievance_sla_warning: { enabled: true, roles: ['hr'], user_ids: [], notify_assignee: true },
    hr_grievance_sla_breached: { enabled: true, roles: ['hr_head', 'org_super_admin', 'director'], user_ids: [], notify_assignee: true },
    hr_confidential_director_alert: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    hr_grievance_status_resolved: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    hr_grievance_comment_added: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_assignee: true },

    vendor_revenue_recorded: { enabled: true, roles: ['property_admin', 'org_super_admin', 'accounts'], user_ids: [], notify_requester: true },
    vendor_revenue_reminder: { enabled: true, roles: ['property_admin'], user_ids: [], notify_assignee: true, notify_requester: true },
    vendor_revenue_pending_digest: { enabled: true, roles: ['property_admin', 'org_super_admin', 'accounts'], user_ids: [] },
    ticket_created: { enabled: true, roles: ['property_admin', 'staff'], user_ids: [], notify_assignee: true, notify_requester: true },
    client_ticket_created: { enabled: true, roles: [], user_ids: [], notify_assignee: false, notify_requester: false },
    critical_ticket_created: { enabled: true, roles: [], user_ids: [], notify_assignee: false, notify_requester: false },
    ticket_assigned: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    ticket_completed: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    ticket_reply: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_assignee: true },
    reminder_ticket_sla: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [], notify_assignee: true, reminder_minutes: 30 },
    checklist_slot_reminder: { enabled: true, roles: ['mst', 'staff'], user_ids: [], notify_assignee: true, reminder_minutes: 30 },
    checklist_started: { enabled: true, roles: ['mst', 'staff'], user_ids: [], notify_assignee: true },
    checklist_completed: { enabled: true, roles: ['property_admin', 'soft_service_manager', 'soft_service_supervisor'], user_ids: [], notify_approver: true, notify_requester: true },
    checklist_overdue_alert: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [], notify_assignee: true },
    checklist_rated: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    checklists: { enabled: true, roles: ['property_admin'], user_ids: [] },
    daily_property_report: { enabled: true, roles: ['org_super_admin', 'owner', 'admin'], user_ids: [] },
    material_request_created: { enabled: true, roles: ['procurement', 'org_super_admin'], user_ids: [], notify_assignee: true },
    material_requests: { enabled: true, roles: ['procurement', 'org_super_admin'], user_ids: [], notify_assignee: true },
    comparative_uploaded: { enabled: true, roles: ['org_super_admin', 'procurement'], user_ids: [], notify_approver: true },
    comparative_quotes: { enabled: true, roles: ['org_super_admin', 'procurement'], user_ids: [], notify_approver: true },
    comparative_approved: { enabled: true, roles: ['procurement'], user_ids: [], notify_requester: true },
    comparative_rejected: { enabled: true, roles: ['procurement'], user_ids: [] },
    material_delivered: { enabled: true, roles: ['property_admin', 'procurement'], user_ids: [], notify_requester: true },
    material_delivery: { enabled: true, roles: ['property_admin', 'procurement'], user_ids: [], notify_requester: true },
    monthly_requisition_uploaded: { enabled: true, roles: ['procurement', 'org_super_admin'], user_ids: [], notify_requester: true },
    monthly_requisitions: { enabled: true, roles: ['procurement', 'org_super_admin'], user_ids: [], notify_requester: true },
    requisition_submitted: { enabled: true, roles: ['procurement', 'org_super_admin'], notify_requester: true },
    requisition_approval_requested: { enabled: true, roles: ['org_super_admin'], user_ids: [], notify_approver: true },
    requisition_status_updated: { enabled: true, roles: ['procurement'], user_ids: [], notify_requester: true },
    requisition_po_issued: { enabled: true, roles: ['property_admin'], user_ids: [], notify_requester: true },
    procurement_vendor_tag: { enabled: true, roles: ['procurement'], user_ids: [] },
    procurement_vendor_aligned: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    monthly_requisition_feedback_submitted: { enabled: true, roles: ['procurement', 'purchase_manager', 'org_super_admin'], user_ids: [] },
    meeting_rooms: { enabled: true, roles: ['property_admin'], user_ids: [], notify_requester: true },
    meeting_room_booked: { enabled: true, roles: ['property_admin'], user_ids: [], notify_requester: true },
    meeting_room_cancelled: { enabled: true, roles: ['property_admin'], user_ids: [], notify_requester: true },
    meeting_room_start_reminder: { enabled: true, roles: ['property_admin'], user_ids: [], notify_requester: true, reminder_minutes: 10 },
    meeting_room_end_reminder: { enabled: true, roles: ['property_admin'], user_ids: [], notify_requester: true, reminder_minutes: 10 },
    reminder_ppm: { enabled: true, roles: ['property_admin', 'org_super_admin'], user_ids: [], reminder_minutes: 1440 },
    lead_created: { enabled: true, roles: ['sales', 'org_super_admin'], user_ids: [] },
    lead_assigned: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    crm_leads: { enabled: true, roles: ['sales', 'org_super_admin'], user_ids: [] },
    user_pending_approval: { enabled: true, roles: ['org_super_admin', 'property_admin'], user_ids: [] },
    user_approved: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    visitor_approval_requested: { enabled: true, roles: [], user_ids: [], notify_assignee: true },
    visitor_approved: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    visitor_rejected: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    facility_request_created: { enabled: true, roles: ['property_admin', 'mst', 'staff', 'soft_service_staff'], user_ids: [], notify_assignee: true },
    facility_request_resolved: { enabled: true, roles: ['property_admin'], user_ids: [] },
    // Reimbursement claims use the live reimb_* AiSensy campaigns (frontend/lib/notifications/reimbursementTemplates.ts).
    reimbursement_claim_submitted: { enabled: true, roles: [], user_ids: [], notify_approver: true },
    reimbursement_claim_approved: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    reimbursement_claim_rejected: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    reimbursement_claim_paid: { enabled: true, roles: [], user_ids: [], notify_requester: true },
    reimbursement_claim_evidence_requested: { enabled: true, roles: [], user_ids: [], notify_requester: true, notify_approver: false },
    reimbursement_claim_evidence_provided: { enabled: true, roles: [], user_ids: [], notify_requester: false, notify_approver: true }
};

const OPT_IN_CONTEXTUAL_FEATURES = new Set(['client_ticket_created', 'critical_ticket_created']);

const resolveContextualFlag = (overrideVal: any, ruleVal: any, fallbackIfUnset: boolean): boolean => {
    if (overrideVal !== undefined) return overrideVal === true;
    if (ruleVal !== undefined) return ruleVal === true;
    return fallbackIfUnset;
};

// Every WhatsApp event re-read the same organisation settings row (about 9,300 reads a day, mostly from cron jobs that
// resolve recipients many times per run). A successful read is reused for 30 seconds within one server instance, so a
// settings change reaches WhatsApp routing within 30 s. Callers that pass strictReads always read fresh.
const SETTINGS_TTL_MS = 30_000;
const fetchRecipientSettings = (organizationId: string) => supabaseAdmin
    .from('organization_settings')
    .select('notification_matrix, whatsapp_service_config, hrms_disabled_notifications')
    .eq('organization_id', organizationId)
    .maybeSingle();
type RecipientSettings = Awaited<ReturnType<typeof fetchRecipientSettings>>['data'];
const recipientSettingsCache = new Map<string, { at: number; data: RecipientSettings }>();
async function readRecipientSettings(organizationId: string, strict: boolean) {
    const cached = recipientSettingsCache.get(organizationId);
    if (!strict && cached && Date.now() - cached.at < SETTINGS_TTL_MS) return { data: cached.data, error: null };
    const result = await fetchRecipientSettings(organizationId);
    if (!result.error) recipientSettingsCache.set(organizationId, { at: Date.now(), data: result.data });
    return result;
}

export const WhatsAppRecipientResolver = {
    /**
     * Resolves target WhatsApp recipients (users with phone numbers) for a feature event
     * based on the org's whatsapp_service_config or omnichannel matrix.
     */
    async resolveRecipients(options: ResolveWhatsAppRecipientsOptions): Promise<ResolveWhatsAppRecipientsResult> {
        const { organizationId, propertyId, featureKey, contextualUserIds = [] } = options;

        if (!organizationId) {
            return { enabled: false, users: [], config: DEFAULT_WHATSAPP_SERVICE_CONFIG[featureKey] || {} };
        }

        // 1. Fetch organization settings (reused for 30 s per organisation; see readRecipientSettings)
        const { data: orgData, error: settingsError } = await readRecipientSettings(organizationId, Boolean(options.strictReads));

        if (settingsError && options.strictReads) throw settingsError;
        const matrix = orgData?.notification_matrix || {};
        const orgConfigMap = (orgData as any)?.whatsapp_service_config || {};

        // Find matrix rule for this featureKey across all modules, prioritizing canonical v2 key
        const canonicalKey = ALIAS_MAP[featureKey] || featureKey;
        if (canonicalKey.startsWith('hr_ticket_')) {
            const settingsKey = featureKey === 'hr_grievance_sla_breached' ? 'hr_ticket_sla_breached' : canonicalKey;
            if (settingsError) throw settingsError;
            if (!allowsChannel((orgData as {hrms_disabled_notifications?: DisabledNotifications} | null)?.hrms_disabled_notifications,settingsKey,'whatsapp'))
                return { enabled: false, users: [], config: {enabled:false} };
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

        let featureConfig: FeatureWhatsAppConfig;
        if (matrixRule) {
            let propOverride: any = null;
            if (propertyId && matrixRule.property_overrides && matrixRule.property_overrides[propertyId]) {
                propOverride = matrixRule.property_overrides[propertyId];
            }

            const isMasterEnabled = (propOverride && propOverride.enabled !== undefined)
                ? propOverride.enabled !== false
                : (matrixRule.enabled !== false);

            const isWhatsAppEnabled = isMasterEnabled && (
                (propOverride && propOverride.channels && propOverride.channels.whatsapp !== undefined)
                    ? (propOverride.channels.whatsapp === true)
                    : (matrixRule.channels?.whatsapp === true)
            );

            const isOptInContextual = OPT_IN_CONTEXTUAL_FEATURES.has(canonicalKey);
            featureConfig = {
                enabled: isWhatsAppEnabled,
                roles: propOverride?.roles || matrixRule.roles || [],
                user_ids: propOverride?.user_ids || matrixRule.user_ids || [],
                notify_assignee: resolveContextualFlag(propOverride?.notify_assignee, matrixRule.notify_assignee, !isOptInContextual),
                notify_requester: resolveContextualFlag(
                    propOverride?.notify_requester,
                    matrixRule.notify_requester,
                    !isOptInContextual && featureKey !== 'ticket_assigned'
                ),
                notify_approver: resolveContextualFlag(propOverride?.notify_approver, matrixRule.notify_approver, !isOptInContextual),
                reminder_minutes: propOverride?.reminder_minutes ?? matrixRule.reminder_minutes ?? null,
                property_overrides: matrixRule.property_overrides || {}
            };
        } else {
            featureConfig = orgConfigMap[featureKey] || DEFAULT_WHATSAPP_SERVICE_CONFIG[featureKey] || {
                enabled: false,
                roles: [],
                user_ids: [],
                notify_requester: true,
                notify_assignee: true,
                notify_approver: true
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

        const isChannelEnabled = featureConfig.enabled !== false;

        // If WhatsApp is disabled for this feature/event, return early immediately
        if (!isChannelEnabled) {
            return { enabled: false, users: [], config: featureConfig };
        }

        const targetRoles = normalizeAndFilterRoles(featureConfig.roles || []);
        const targetUserIds = featureConfig.user_ids || [];

        const orgRoles = targetRoles.filter(r => ORG_SCOPED_ROLES.has(r.toLowerCase()));
        const propertyRoles = targetRoles.filter(r => !ORG_SCOPED_ROLES.has(r.toLowerCase()));

        const recipientIds = new Set<string>();

        // Include specific configured individual users
        targetUserIds.forEach(id => {
            if (id && typeof id === 'string' && id.trim()) {
                recipientIds.add(id.trim());
            }
        });

        // Include contextual users strictly according to each individual flag in the Omnichannel matrix
        if (options.contextualUsers) {
            const { assigneeId, requesterId, approverId, approverIds, extraUserIds, alwaysUserIds } = options.contextualUsers;
            alwaysUserIds?.forEach(id => { if (id?.trim()) recipientIds.add(id.trim()); });
            if (featureConfig.notify_assignee && assigneeId) recipientIds.add(assigneeId.trim());
            if (featureConfig.notify_requester && requesterId) recipientIds.add(requesterId.trim());
            if (featureConfig.notify_approver && approverId) recipientIds.add(approverId.trim());
            if (featureConfig.notify_approver) approverIds?.forEach(id => { if (id?.trim()) recipientIds.add(id.trim()); });
            if ((featureConfig.notify_assignee || featureConfig.notify_requester) && extraUserIds) {
                extraUserIds.forEach(id => { if (id?.trim()) recipientIds.add(id.trim()); });
            }
        } else if (contextualUserIds && contextualUserIds.length > 0) {
            // Fallback for legacy calls passing an un-tagged array
            if (featureConfig.notify_requester !== false || featureConfig.notify_assignee !== false || featureConfig.notify_approver !== false) {
                contextualUserIds.forEach(id => {
                    if (id && typeof id === 'string' && id.trim()) {
                        recipientIds.add(id.trim());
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
                        .select('user_id')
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
                        .select('user_id')
                        .eq('property_id', propertyId)
                        .eq('is_active', true)
                        .in('role', propertyRoles)
                )
            );
        } else {
            tasks.push(Promise.resolve(null));
        }

        const [orgMemsRes, propMemsRes] = await Promise.all(tasks);

        if (options.strictReads && (orgMemsRes?.error || propMemsRes?.error)) {
            throw orgMemsRes?.error || propMemsRes?.error;
        }
        if (orgMemsRes?.data) {
            orgMemsRes.data.forEach((m: any) => { if (m?.user_id) recipientIds.add(m.user_id); });
        }

        if (propMemsRes?.data) {
            propMemsRes.data.forEach((m: any) => { if (m?.user_id) recipientIds.add(m.user_id); });
        }

        // Explicit user ids from config
        targetUserIds.forEach(id => { if (id) recipientIds.add(id); });

        if (canonicalKey.startsWith('hr_ticket_')) {
            const rules=await loadHrRules(supabaseAdmin,organizationId);
            const event=featureKey==='hr_grievance_sla_breached'?'hr_ticket_sla_breached':canonicalKey;
            for(const id of recipientIds) if(!permits(rules,id,event)) recipientIds.delete(id);
        }
        if (recipientIds.size === 0) {
            return { enabled: true, users: [], config: featureConfig };
        }

        // 3. Fetch user rows from public.users table
        const { data: users, error: usersError } = await supabaseAdmin
            .from('users')
            .select('id, phone, full_name')
            .in('id', Array.from(recipientIds));

        if (usersError && options.strictReads) throw usersError;
        const userMap = new Map<string, any>((users || []).map(u => [u.id, u]));

        // Check for any recipient IDs whose phone is missing from public.users table
        const missingPhoneIds = Array.from(recipientIds).filter(id => {
            const u = userMap.get(id);
            return !u?.phone || String(u.phone).replace(/[^0-9+]/g, '').trim().length < 10;
        });

        if (missingPhoneIds.length > 0) {
            // First check employee_profiles table for missing phones
            try {
                const { data: empProfiles } = await supabaseAdmin
                    .from('employee_profiles')
                    .select('user_id, phone, full_name')
                    .in('user_id', missingPhoneIds);

                (empProfiles || []).forEach((emp: any) => {
                    const rawPhone = emp?.phone;
                    const cleanPhone = rawPhone ? String(rawPhone).replace(/[^0-9+]/g, '').trim() : '';
                    if (cleanPhone.length >= 10) {
                        userMap.set(emp.user_id, {
                            id: emp.user_id,
                            phone: cleanPhone,
                            full_name: emp.full_name || userMap.get(emp.user_id)?.full_name || null
                        });
                        // Opportunistically sync back to users table
                        supabaseAdmin.from('users').update({ phone: cleanPhone }).eq('id', emp.user_id).then();
                    }
                });
            } catch {
                // ignore
            }

            // For any remaining IDs without phone, check Supabase Auth
            const remainingMissingIds = missingPhoneIds.filter(id => {
                const u = userMap.get(id);
                return !u?.phone || String(u.phone).replace(/[^0-9+]/g, '').trim().length < 10;
            });

            if (remainingMissingIds.length > 0) {
                await Promise.all(
                    remainingMissingIds.map(async (uid) => {
                        try {
                            const { data: authUser, error: authLookupError } = await supabaseAdmin.auth.admin.getUserById(uid);
                            if (authLookupError && options.strictReads && authLookupError.status !== 404) throw authLookupError;
                            if (authUser?.user) {
                                const rawPhone = authUser.user.phone || authUser.user.user_metadata?.phone;
                                if (rawPhone) {
                                    const cleanPhone = String(rawPhone).replace(/[^0-9+]/g, '').trim();
                                    if (cleanPhone.length >= 10) {
                                        userMap.set(uid, {
                                            id: uid,
                                            phone: cleanPhone,
                                            full_name: authUser.user.user_metadata?.full_name || userMap.get(uid)?.full_name || null
                                        });
                                        // Auto-sync back to public.users table in the background
                                        supabaseAdmin
                                            .from('users')
                                            .update({ phone: cleanPhone })
                                            .eq('id', uid)
                                            .then();
                                    }
                                }
                            }
                        } catch (e) {
                            if (options.strictReads) throw e;
                            // ignore background fallback errors
                        }
                    })
                );
            }
        }

        const resolvedUsers: ResolvedWhatsAppUser[] = Array.from(userMap.values())
            .map((u: any) => {
                const rawPhone = u?.phone;
                const cleanPhone = rawPhone ? String(rawPhone).replace(/[^0-9+]/g, '').trim() : '';
                return {
                    id: u.id,
                    phone: cleanPhone,
                    name: u.full_name || null
                };
            })
            .filter(u => u.phone && u.phone.length >= 10);

        return {
            enabled: isChannelEnabled,
            users: resolvedUsers,
            config: featureConfig
        };
    }
};
