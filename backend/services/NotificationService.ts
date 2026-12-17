import {loadHrRules, permits} from '@/backend/lib/candidates/hr-routing';
import { allowsChannel } from "@/backend/lib/candidates/hrms-notifications";
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { firebaseAdmin } from '@/backend/lib/firebase';
import { WhatsAppService } from './WhatsAppService';
import { WhatsAppQueueService } from './WhatsAppQueueService';
import { EmailService } from './EmailService';
import { EventProcessor } from './EventProcessor';
import { EmailRecipientResolver, ORG_SCOPED_ROLES, normalizeAndFilterRoles } from './EmailRecipientResolver';
import { WhatsAppRecipientResolver } from './WhatsAppRecipientResolver';
import { getTicketLevelAssigneeIds } from '@/backend/lib/hr/levelAssignees';


export interface NotificationPayload {
    userId: string;
    ticketId?: string;
    bookingId?: string;
    propertyId?: string;
    organizationId?: string;
    type: string;
    title: string;
    message: string;
    deepLink?: string;
    priority?: "LOW" | "NORMAL" | "HIGH" | "CRITICAL";
    /** Pre-built WhatsApp payload — skips ticket DB fetch inside send() entirely */
    whatsapp?: {
        message: string;
        mediaUrl?: string;
        mediaType?: 'image' | 'video';
    };
}

export interface Recipient {
    user_id: string;
    role: string;
}

export class NotificationService {
    /**
     * The afterTicket* methods below are no longer called (owner 2026-11-16). Ticket notifications now
     * start from trg_tickets_outbox and trg_ticket_comments_outbox, and EventProcessor /
     * WhatsAppEventProcessor resolve the recipients and the channels from the Omnichannel matrix, so
     * Settings -> Notifications -> Tickets is the only place that decides who is told and how.
     * They are kept for reference only: notifying from an API route again would put a second,
     * ungoverned path next to the matrix, which is exactly what this change removed.
     */
    static async afterTicketCreated(ticketId: string) {
        try {
            const { data: ticket, error: ticketError } = await supabaseAdmin
                .from('tickets')
                .select('*, properties(name), creator:users!raised_by(id, full_name), assignee:users!assigned_to(full_name)')
                .eq('id', ticketId)
                .single();

            if (ticketError || !ticket) {
                console.error('[NotificationService] Error fetching ticket:', ticketError);
                return;
            }

            const assigneeId = ticket.assigned_to ? String(ticket.assigned_to) : null;
            const assigneeName = ticket.assignee?.full_name || 'a team member';
            const creatorId = ticket.raised_by ? String(ticket.raised_by) : null;

            // Determine if the creator is a tenant
            const { data: creatorMembership } = await supabaseAdmin
                .from('property_memberships')
                .select('role')
                .eq('property_id', ticket.property_id)
                .eq('user_id', creatorId)
                .single();

            const isCreatorTenant = creatorMembership?.role?.toUpperCase() === 'TENANT';


            // 1. Resolve recipients with roles
            const prospectiveRecipients = await this.getRelevantRecipientsWithRoles(ticket.property_id);

            // Filter recipients based on user requirements:
            // "Tenant only receive the notification about the ticket created by himself and other tenant, not created by others"
            // If ticket is internal, tenants are excluded entirely
            const isInternal = !!ticket.is_internal;
            const recipients = prospectiveRecipients.filter((r: { userId: string; role: string }) => {
                const isRecipientTenant = r.role.toUpperCase() === 'TENANT';
                if (isRecipientTenant) {
                    // Internal tickets: never notify tenants
                    if (isInternal) {
                        return false;
                    }
                    // "Tenant only receive the notification about the ticket created by himself"
                    const shouldNotify = r.userId === creatorId;
                    return shouldNotify;
                }
                return true; // Staff/Admin/MST see everything
            }).map((r: { userId: string; role: string }) => r.userId);

            // 1b. Also include org_super_admin users for this organization
            if (ticket.organization_id) {
                const { data: orgAdmins } = await supabaseAdmin
                    .from('organization_memberships')
                    .select('user_id')
                    .eq('organization_id', ticket.organization_id)
                    .eq('role', 'org_super_admin');
                (orgAdmins || []).forEach((m: { user_id: string }) => {
                    if (!recipients.includes(String(m.user_id))) {
                        recipients.push(String(m.user_id));
                    }
                });
            }

            const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');

            // 2. Pre-build WhatsApp payload ONCE — poll for media up to 3x (ticket creation
            //    triggers media upload in background so photo may not exist yet)
            let waTicket: any = { ...ticket, raiser: (ticket.creator as any) };
            if (!ticket.photo_before_url && !ticket.photo_after_url && !ticket.video_before_url && !ticket.video_after_url) {
                for (let i = 0; i < 3; i++) {
                    await new Promise(r => setTimeout(r, 3_000));
                    const { data: polled } = await supabaseAdmin
                        .from('tickets')
                        .select('photo_before_url, photo_after_url, video_before_url, video_after_url')
                        .eq('id', ticketId)
                        .single();
                    if (polled?.photo_before_url || polled?.photo_after_url || polled?.video_before_url || polled?.video_after_url) {
                        waTicket = { ...waTicket, ...polled };
                        break;
                    }
                }
            }
            await this.injectAssigneePhone(waTicket);
            const waBody = this.buildWhatsAppBody(waTicket);
            const { mediaUrl: waMediaUrl, mediaType: waMediaType } = this.extractMedia(waTicket);

            // 3. Broadcast Logic
            if (assigneeId) {
                await this.send({
                    userId: assigneeId,
                    ticketId: ticket.id,
                    propertyId: ticket.property_id,
                    organizationId: ticket.organization_id,
                    type: 'TICKET_ASSIGNED',
                    title: 'New Ticket Created & Assigned',
                    message: `A new ticket "${ticket.title}" has been created and assigned to you.`,
                    deepLink: `/tickets/${ticket.id}?from=requests`,
                    whatsapp: {
                        message: `*New Ticket Created & Assigned*\n\n${waBody}${APP_URL ? `\n\n🔗 ${APP_URL}/tickets/${ticket.id}?from=requests` : ''}`,
                        mediaUrl: waMediaUrl,
                        mediaType: waMediaType
                    },
                });

                const others = recipients.filter((id: string) => id !== assigneeId);
                for (const userId of others) {
                    const isWhatsAppTicket = ticket.classification_source === 'whatsapp';
                    const isCreator = userId === creatorId;

                    await this.send({
                        userId,
                        ticketId: ticket.id,
                        propertyId: ticket.property_id,
                        organizationId: ticket.organization_id,
                        type: 'TICKET_CREATED',
                        title: 'New Ticket Created & Assigned',
                        message: `A new ticket "${ticket.title}" has been created and assigned to ${assigneeName}.`,
                        deepLink: `/tickets/${ticket.id}?from=requests`,
                        whatsapp: (isWhatsAppTicket && isCreator) ? undefined : {
                            message: `*New Ticket Created & Assigned*\n\n${waBody}${APP_URL ? `\n\n🔗 ${APP_URL}/tickets/${ticket.id}?from=requests` : ''}`,
                            mediaUrl: waMediaUrl,
                            mediaType: waMediaType
                        },
                    });
                }
            } else {
                for (const userId of recipients) {
                    const isWhatsAppTicket = ticket.classification_source === 'whatsapp';
                    const isCreator = userId === creatorId;

                    await this.send({
                        userId,
                        ticketId: ticket.id,
                        propertyId: ticket.property_id,
                        organizationId: ticket.organization_id,
                        type: 'TICKET_CREATED',
                        title: 'New Ticket Created',
                        message: `A new ticket "${ticket.title}" has been raised at ${ticket.properties?.name}.`,
                        deepLink: `/tickets/${ticket.id}?from=requests`,
                        whatsapp: (isWhatsAppTicket && isCreator) ? undefined : {
                            message: `*New Ticket Created*\n\n${waBody}${APP_URL ? `\n\n🔗 ${APP_URL}/tickets/${ticket.id}?from=requests` : ''}`,
                            mediaUrl: waMediaUrl,
                            mediaType: waMediaType
                        },
                    });
                }
            }
        } catch (error) {
            console.error('[NotificationService] afterTicketCreated CRASH:', error);
        }
    }

    /**
     * Triggered after a before-photo is uploaded to a ticket.
     * Sends WhatsApp messages to all recipients with the photo attached (no push/DB).
     */
    static async afterTicketPhotoUploaded(ticketId: string) {
        try {
            const { data: ticket, error } = await supabaseAdmin
                .from('tickets')
                .select('id, title, status, priority, ticket_number, photo_before_url, photo_after_url, video_before_url, video_after_url, property_id, organization_id, raised_by, assigned_to, properties(name), assignee:users!assigned_to(full_name)')
                .eq('id', ticketId)
                .single();

            if (error || !ticket) {
                console.error('[NotificationService] afterTicketPhotoUploaded: ticket not found', error);
                return;
            }

            const photo = ticket.photo_before_url || ticket.photo_after_url;
            const video = ticket.video_before_url || ticket.video_after_url;
            if (!photo && !video) {
                return;
            }

            const creatorId = ticket.raised_by ? String(ticket.raised_by) : null;

            const prospectiveRecipients = await this.getRelevantRecipientsWithRoles(ticket.property_id);
            const recipients = prospectiveRecipients
                .filter((r: { userId: string; role: string }) => {
                    if (r.role.toUpperCase() === 'TENANT') return r.userId === creatorId;
                    return true;
                })
                .map((r: { userId: string; role: string }) => r.userId);

            const priorityEmoji: Record<string, string> = {
                critical: '🔴', high: '🟠', medium: '🟡', low: '🟢'
            };
            const statusEmoji: Record<string, string> = {
                open: '📬', assigned: '👷', in_progress: '⚙️',
                resolved: '✅', closed: '🔒', waitlist: '⏳', blocked: '🚫'
            };
            const pEmoji = priorityEmoji[(ticket as any).priority] || '⚪';
            const sEmoji = statusEmoji[(ticket as any).status] || '📋';
            const propName = (ticket.properties as any)?.name || '';
            const assigneeName = (ticket.assignee as any)?.full_name || '';

            const message = [
                `*New Ticket*`,
                ``,
                `📋 *${ticket.title}*`,
                propName ? `🏢 ${propName}` : '',
                ticket.ticket_number ? `🎫 ${ticket.ticket_number}` : '',
                `${pEmoji} Priority: *${(ticket as any).priority?.toUpperCase()}*`,
                `${sEmoji} Status: *${(ticket as any).status?.replace(/_/g, ' ').toUpperCase()}*`,
                assigneeName ? `👷 Assigned to: *${assigneeName}*` : '',
            ].filter(Boolean).join('\n');


            await WhatsAppService.sendToUsers(recipients, {
                message,
                deepLink: `/tickets/${ticket.id}?from=requests`,
                mediaUrl: photo || video || undefined,
                mediaType: photo ? 'image' : 'video',
            });
        } catch (err) {
            console.error('[NotificationService] afterTicketPhotoUploaded error:', err);
        }
    }

    /**
     * Triggered after a ticket is added to waitlist.
     */
    static async afterTicketWaitlisted(ticketId: string) {
        try {
            const { data: ticket, error: ticketError } = await supabaseAdmin
                .from('tickets')
                .select('*, properties(name), assignee:users!assigned_to(full_name, phone), raiser:users!raised_by(full_name)')
                .eq('id', ticketId)
                .single();

            if (ticketError || !ticket) return;

            const creatorId = ticket.raised_by ? String(ticket.raised_by) : null;
            const prospectiveRecipients = await this.getRelevantRecipientsWithRoles(ticket.property_id);

            const recipients = prospectiveRecipients.filter((r: { userId: string; role: string }) => {
                if (r.role.toUpperCase() === 'TENANT') return r.userId === creatorId;
                return true;
            }).map((r: { userId: string; role: string }) => r.userId);

            await this.injectAssigneePhone(ticket);
            const waBody = this.buildWhatsAppBody(ticket);
            const { mediaUrl: waMediaUrl, mediaType: waMediaType } = this.extractMedia(ticket);

            for (const userId of recipients) {
                await this.send({
                    userId,
                    ticketId: ticket.id,
                    propertyId: ticket.property_id,
                    organizationId: ticket.organization_id,
                    type: 'TICKET_WAITLISTED',
                    title: 'Ticket Waitlisted ⏳',
                    message: `Ticket "${ticket.title}" has been added to the waitlist at ${ticket.properties?.name}.`,
                    deepLink: `/tickets/${ticket.id}?from=requests`,
                    whatsapp: { message: `*Ticket Waitlisted ⏳*\n\n${waBody}`, mediaUrl: waMediaUrl, mediaType: waMediaType },
                });
            }
        } catch (error) {
            console.error('[NotificationService] afterTicketWaitlisted error:', error);
        }
    }

    /**
     * Triggered when a ticket is manually reassigned to a different person.
     * Sends WhatsApp + push only to the new assignee.
     */
    static async afterTicketReassigned(ticketId: string) {
        try {
            const { data: ticket, error: ticketError } = await supabaseAdmin
                .from('tickets')
                .select('*, properties(name), assignee:users!assigned_to(full_name, phone), raiser:users!raised_by(full_name)')
                .eq('id', ticketId)
                .single();

            if (ticketError || !ticket || !ticket.assigned_to) {
                console.error('[NotificationService] afterTicketReassigned: ticket not found or no assignee', ticketError);
                return;
            }

            const assigneeId = String(ticket.assigned_to);
            await this.injectAssigneePhone(ticket);
            const waBody = this.buildWhatsAppBody(ticket);
            const { mediaUrl: waMediaUrl, mediaType: waMediaType } = this.extractMedia(ticket);

            await this.send({
                userId: assigneeId,
                ticketId: ticket.id,
                propertyId: ticket.property_id,
                organizationId: ticket.organization_id,
                type: 'TICKET_ASSIGNED',
                title: 'Ticket Reassigned to You',
                message: `Ticket "${ticket.title}" has been reassigned to you.`,
                deepLink: `/tickets/${ticket.id}?from=requests`,
                whatsapp: { message: `*Ticket Reassigned to You*\n\n${waBody}`, mediaUrl: waMediaUrl, mediaType: waMediaType },
            });
        } catch (error) {
            console.error('[NotificationService] afterTicketReassigned error:', error);
        }
    }

    static async afterTicketAssigned(ticketId: string, isAutoAssigned: boolean = false) {
        try {
            const { data: ticket, error: ticketError } = await supabaseAdmin
                .from('tickets')
                .select('*, properties(name), assignee:users!assigned_to(full_name, phone), raiser:users!raised_by(full_name)')
                .eq('id', ticketId)
                .single();

            if (ticketError || !ticket || !ticket.assigned_to) {
                console.error('[NotificationService] Ticket not found or not assigned:', ticketError);
                return;
            }

            const assigneeId = String(ticket.assigned_to);
            const assigneeName = ticket.assignee?.full_name || 'a team member';
            const creatorId = ticket.raised_by ? String(ticket.raised_by) : null;

            const prospectiveRecipients = await this.getRelevantRecipientsWithRoles(ticket.property_id);
            const filteredRecipients = prospectiveRecipients.filter((r: { userId: string; role: string }) => {
                if (r.role.toUpperCase() === 'TENANT') return r.userId === creatorId;
                return true;
            }).map((r: { userId: string; role: string }) => r.userId);

            await this.injectAssigneePhone(ticket);
            const waBody = this.buildWhatsAppBody(ticket);
            const { mediaUrl: waMediaUrl, mediaType: waMediaType } = this.extractMedia(ticket);

            // 1. Notify Assignee
            await this.send({
                userId: assigneeId,
                ticketId: ticket.id,
                propertyId: ticket.property_id,
                organizationId: ticket.organization_id,
                type: 'TICKET_ASSIGNED',
                title: 'Ticket Assigned to You',
                message: isAutoAssigned
                    ? `A new ticket "${ticket.title}" has been created and auto-assigned to you.`
                    : `Ticket "${ticket.title}" has been assigned to you.`,
                deepLink: `/tickets/${ticket.id}?from=requests`,
                whatsapp: { message: `*Ticket Assigned to You*\n\n${waBody}`, mediaUrl: waMediaUrl, mediaType: waMediaType },
            });

            // 2. Notify Others
            const others = filteredRecipients.filter(id => id !== assigneeId);
            for (const userId of others) {
                await this.send({
                    userId,
                    ticketId: ticket.id,
                    propertyId: ticket.property_id,
                    organizationId: ticket.organization_id,
                    type: 'TICKET_ASSIGNED',
                    title: 'Ticket Assigned',
                    message: `Ticket "${ticket.title}" has been assigned to ${assigneeName}.`,
                    deepLink: `/tickets/${ticket.id}?from=requests`,
                    whatsapp: { message: `*Ticket Assigned*\n\n${waBody}`, mediaUrl: waMediaUrl, mediaType: waMediaType },
                });
            }
        } catch (error) {
            console.error('[NotificationService] afterTicketAssigned error:', error);
        }
    }

    static async afterTicketCompleted(ticketId: string) {
        try {
            const { data: ticket, error: ticketError } = await supabaseAdmin
                .from('tickets')
                .select('*, properties(name), assignee:users!assigned_to(full_name, phone), raiser:users!raised_by(full_name)')
                .eq('id', ticketId)
                .single();

            if (ticketError || !ticket) return;

            const creatorId = ticket.raised_by ? String(ticket.raised_by) : null;

            const prospectiveRecipients = await this.getRelevantRecipientsWithRoles(ticket.property_id);
            const recipients = prospectiveRecipients
                .filter((r: { userId: string; role: string }) => {
                    if (r.role.toUpperCase() === 'TENANT') return r.userId === creatorId;
                    return true;
                })
                .map((r: { userId: string; role: string }) => r.userId);

            await this.injectAssigneePhone(ticket);
            const waBody = this.buildWhatsAppBody(ticket);

            // For completion, send after media (proof of work done) — prefer after over before
            const afterPhoto = ticket.photo_after_url || null;
            const afterVideo = ticket.video_after_url || null;
            const waMediaUrl: string | undefined = afterPhoto || afterVideo || undefined;
            const waMediaType: 'image' | 'video' | undefined = afterPhoto ? 'image' : afterVideo ? 'video' : undefined;

            for (const userId of recipients) {
                await this.send({
                    userId,
                    ticketId: ticket.id,
                    propertyId: ticket.property_id,
                    organizationId: ticket.organization_id,
                    type: 'TICKET_COMPLETED',
                    title: 'Ticket Completed ✅',
                    message: `Ticket "${ticket.title}" has been marked as completed.`,
                    deepLink: `/tickets/${ticket.id}?from=requests`,
                    whatsapp: { message: `*Ticket Completed ✅*\n\n${waBody}`, mediaUrl: waMediaUrl, mediaType: waMediaType },
                });
            }
        } catch (error) {
            console.error('[NotificationService] afterTicketCompleted error:', error);
        }
    }

    /**
     * Triggered when MST completes a ticket — notifies the tenant to validate.
     */
    static async afterTicketPendingValidation(ticketId: string) {
        try {
            const { data: ticket, error: ticketError } = await supabaseAdmin
                .from('tickets')
                .select('id, title, property_id, organization_id, raised_by')
                .eq('id', ticketId)
                .single();

            if (ticketError || !ticket) return;

            // Only notify the tenant who raised the ticket
            if (!ticket.raised_by) return;

            const { data: creatorMembership } = await supabaseAdmin
                .from('property_memberships')
                .select('role')
                .eq('property_id', ticket.property_id)
                .eq('user_id', ticket.raised_by)
                .single();

            if (creatorMembership?.role?.toUpperCase() === 'TENANT') {
                await this.send({
                    userId: String(ticket.raised_by),
                    ticketId: ticket.id,
                    propertyId: ticket.property_id,
                    organizationId: ticket.organization_id,
                    type: 'TICKET_PENDING_VALIDATION',
                    title: 'Request Completed — Your Approval Needed',
                    message: `Your request "${ticket.title}" has been resolved. Please review and confirm.`,
                    deepLink: `/tickets/${ticket.id}?from=requests`
                });
            }
        } catch (error) {
            console.error('[NotificationService] afterTicketPendingValidation error:', error);
        }
    }

    /**
     * Triggered when tenant validates (approves or rejects) a ticket.
     */
    static async afterTicketValidated(ticketId: string, approved: boolean) {
        try {
            const { data: ticket, error: ticketError } = await supabaseAdmin
                .from('tickets')
                .select('id, title, property_id, organization_id, assigned_to')
                .eq('id', ticketId)
                .single();

            if (ticketError || !ticket) return;

            const recipientIds = new Set<string>();

            // Notify property admins
            const { data: team } = await supabaseAdmin
                .from('property_memberships')
                .select('user_id, role')
                .eq('property_id', ticket.property_id);

            if (team) {
                team.filter(t => t.role?.toLowerCase() === 'property_admin')
                    .forEach(t => recipientIds.add(String(t.user_id)));
            }

            // Notify assignee (MST)
            if (ticket.assigned_to) {
                recipientIds.add(String(ticket.assigned_to));
            }

            const message = approved
                ? `Ticket "${ticket.title}" has been approved and marked as resolved by the client.`
                : `Ticket "${ticket.title}" was rejected by the client and has been reopened.`;

            for (const userId of Array.from(recipientIds)) {
                await this.send({
                    userId,
                    ticketId: ticket.id,
                    propertyId: ticket.property_id,
                    organizationId: ticket.organization_id,
                    type: approved ? 'TICKET_VALIDATED' : 'TICKET_REJECTED',
                    title: approved ? 'Ticket Validated by Client' : 'Ticket Rejected by Client',
                    message,
                    deepLink: `/tickets/${ticket.id}?from=requests`
                });
            }
        } catch (error) {
            console.error('[NotificationService] afterTicketValidated error:', error);
        }
    }

    /**
     * Triggered when a tenant raises a CRITICAL priority ticket.
     * Sends an urgent alert to all property staff/admins/MST — not to tenants.
     */
    static async afterCriticalTicketCreated(ticketId: string) {
        try {
            const { data: ticket, error: ticketError } = await supabaseAdmin
                .from('tickets')
                .select('*, properties(name), creator:users!raised_by(full_name)')
                .eq('id', ticketId)
                .single();

            if (ticketError || !ticket) {
                console.error('[NotificationService] afterCriticalTicketCreated: ticket not found', ticketError);
                return;
            }

            const creatorName = (ticket.creator as any)?.full_name || 'A client';
            const propertyName = (ticket.properties as any)?.name || 'the property';

            // Notify all staff, admins, MST, security — exclude tenants
            const { data: members } = await supabaseAdmin
                .from('property_memberships')
                .select('user_id, role')
                .eq('property_id', ticket.property_id)
                .in('role', ['property_admin', 'staff', 'mst', 'security']);

            const recipientIds = (members || []).map(m => String(m.user_id));

            for (const userId of recipientIds) {
                await this.send({
                    userId,
                    ticketId: ticket.id,
                    propertyId: ticket.property_id,
                    organizationId: ticket.organization_id,
                    type: 'TICKET_CRITICAL',
                    title: 'Critical Request — Immediate Action Required',
                    message: `${creatorName} raised a CRITICAL request at ${propertyName}: "${ticket.title}". Please resolve this urgently.`,
                    deepLink: `/tickets/${ticket.id}?from=requests`,
                });
            }
        } catch (error) {
            console.error('[NotificationService] afterCriticalTicketCreated error:', error);
        }
    }

    static async afterRoomBooked(bookingIdOrPayload: any) {
        try {
            let booking = bookingIdOrPayload;
            if (typeof bookingIdOrPayload === 'string') {
                const { data } = await supabaseAdmin
                    .from('meeting_room_bookings')
                    .select('*, meeting_rooms(name), users(full_name, email, phone)')
                    .eq('id', bookingIdOrPayload)
                    .maybeSingle();
                booking = data;
            }
            if (!booking) return;

            // Note: Email and WhatsApp dispatch are handled asynchronously via event_outbox database trigger
            // (tr_meeting_room_booking_outbox_insert_update_delete -> webhook / sweep-outbox -> EventProcessor & WhatsAppEventProcessor)

            // In-App Notification dispatch
            const bookerName = booking.users?.full_name || 'A tenant';
            const roomName = booking.meeting_rooms?.name || 'a meeting room';
            const message = `${bookerName} has booked "${roomName}" for ${booking.booking_date} (${booking.start_time} - ${booking.end_time}).`;

            const { data: members } = await supabaseAdmin
                .from('property_memberships')
                .select('user_id')
                .eq('property_id', booking.property_id)
                .in('role', ['property_admin']);

            const uniqueRecipients = Array.from(new Set((members || []).map(m => String(m.user_id))));

            for (const userId of uniqueRecipients) {
                await this.send({
                    userId,
                    bookingId: booking.id,
                    propertyId: booking.property_id,
                    type: 'ROOM_BOOKED',
                    title: 'New Room Booking',
                    message,
                    deepLink: `/property-admin/bookings?date=${booking.booking_date}`
                });
            }
        } catch (error) {
            console.error('[NotificationService] afterRoomBooked error:', error);
        }
    }

    static async afterRoomCancelled(bookingIdOrPayload: any) {
        try {
            let booking = bookingIdOrPayload;
            if (typeof bookingIdOrPayload === 'string') {
                const { data } = await supabaseAdmin
                    .from('meeting_room_bookings')
                    .select('*, meeting_rooms(name), users(full_name, email, phone)')
                    .eq('id', bookingIdOrPayload)
                    .maybeSingle();
                booking = data;
            }
            if (!booking) return;

            // Note: Email and WhatsApp dispatch are handled asynchronously via event_outbox database trigger
            // (tr_meeting_room_booking_outbox_insert_update_delete -> webhook / sweep-outbox -> EventProcessor & WhatsAppEventProcessor)

            // In-App Notification dispatch
            const bookerName = booking.users?.full_name || 'A tenant';
            const roomName = booking.meeting_rooms?.name || 'a meeting room';
            const message = `${bookerName} has cancelled the booking for "${roomName}" on ${booking.booking_date}.`;

            const { data: members } = await supabaseAdmin
                .from('property_memberships')
                .select('user_id')
                .eq('property_id', booking.property_id)
                .in('role', ['property_admin']);

            const uniqueRecipients = Array.from(new Set((members || []).map(m => String(m.user_id))));

            for (const userId of uniqueRecipients) {
                await this.send({
                    userId,
                    bookingId: booking.id,
                    propertyId: booking.property_id,
                    type: 'ROOM_CANCELLED',
                    title: 'Room Booking Cancelled',
                    message,
                    deepLink: `/property-admin/bookings?date=${booking.booking_date}`
                });
            }
        } catch (error) {
            console.error('[NotificationService] afterRoomCancelled error:', error);
        }
    }

    static async afterSOPStarted(templateId: string, propertyId: string, organizationId?: string) {
        try {
            const { data: template } = await supabaseAdmin
                .from('sop_templates')
                .select('id, title, frequency, start_time, assigned_to')
                .eq('id', templateId)
                .single();

            if (!template) return;

            // Skip notifications for hourly checklists to avoid message spam
            const freq = (template.frequency || '').toLowerCase();
            if (freq === 'hourly' || freq.startsWith('every_') || freq.includes('hour')) {
                console.log(`[NotificationService] Skipping afterSOPStarted notification for hourly checklist ${templateId}`);
                return;
            }

            const templateTitle = template.title || 'Checklist';
            const startTime = template.start_time || 'Now';
            const assignedUsers = Array.isArray(template.assigned_to) ? template.assigned_to : [];

            const { WhatsAppRecipientResolver } = await import('./WhatsAppRecipientResolver');
            const { users: waUsers } = await WhatsAppRecipientResolver.resolveRecipients({
                organizationId: organizationId || '',
                propertyId,
                featureKey: 'checklist_started',
                contextualUserIds: assignedUsers
            });

            for (const u of waUsers) {
                await this.send({
                    userId: u.id,
                    propertyId,
                    organizationId,
                    type: 'SOP_STARTED',
                    title: 'Checklist Shift Started 🚀',
                    message: `"${templateTitle}" shift has started (${startTime}). Please begin your inspection.`,
                    deepLink: `/properties/${propertyId}/sop?templateId=${templateId}`
                });
            }

            const { WhatsAppEventProcessor } = await import('./WhatsAppEventProcessor');
            await WhatsAppEventProcessor.processEvent({
                event_type: 'SOP_STARTED',
                payload: {
                    organization_id: organizationId,
                    property_id: propertyId,
                    template_id: templateId,
                    template_title: templateTitle,
                    start_time: startTime,
                    assigned_to: assignedUsers[0] || null
                }
            });
        } catch (err) {
            console.error('[NotificationService] afterSOPStarted error:', err);
        }
    }

    static async afterSOPCompleted(completionId: string) {
        try {
            const { data: completion } = await supabaseAdmin
                .from('sop_completions')
                .select('id, property_id, organization_id, completed_by, completed_at, template:sop_templates(title, frequency)')
                .eq('id', completionId)
                .single();

            if (!completion) return;

            // Skip notifications for hourly checklists to avoid message spam
            const freq = ((completion.template as any)?.frequency || '').toLowerCase();
            if (freq === 'hourly' || freq.startsWith('every_') || freq.includes('hour')) {
                console.log(`[NotificationService] Skipping afterSOPCompleted notification for hourly checklist completion ${completionId}`);
                return;
            }

            const { data: completer } = await supabaseAdmin
                .from('users')
                .select('full_name')
                .eq('id', completion.completed_by)
                .single();

            const templateTitle = (completion.template as any)?.title || 'Checklist';
            const completerName = completer?.full_name || 'Staff';

            // Resolve assigned approver for this property
            let approverId: string | null = (completion as any)?.approver_id || null;
            if (!approverId && completion.property_id) {
                const { data: propSettings } = await supabaseAdmin
                    .from('checklist_property_settings')
                    .select('approver_user_id')
                    .eq('property_id', completion.property_id)
                    .maybeSingle();
                if (propSettings?.approver_user_id) {
                    approverId = propSettings.approver_user_id;
                }
            }

            const { WhatsAppRecipientResolver } = await import('./WhatsAppRecipientResolver');
            const { users: waUsers } = await WhatsAppRecipientResolver.resolveRecipients({
                organizationId: completion.organization_id,
                propertyId: completion.property_id,
                featureKey: 'checklist_completed',
                contextualUsers: {
                    requesterId: completion.completed_by,
                    approverId: approverId || undefined
                }
            });

            for (const u of waUsers) {
                const isApproverUser = approverId && u.id === approverId;
                await this.send({
                    userId: u.id,
                    propertyId: completion.property_id,
                    organizationId: completion.organization_id,
                    type: 'SOP_COMPLETED',
                    title: isApproverUser ? 'Checklist Ready for Review 📋' : 'Checklist Completed ✅',
                    message: isApproverUser 
                        ? `"${templateTitle}" was completed by ${completerName} and is waiting for your review.`
                        : `"${templateTitle}" was completed by ${completerName}.`,
                    deepLink: `/properties/${completion.property_id}/sop?completionId=${completionId}`
                });
            }

            const { WhatsAppEventProcessor } = await import('./WhatsAppEventProcessor');
            await WhatsAppEventProcessor.processEvent({
                event_type: 'SOP_COMPLETED',
                payload: {
                    organization_id: completion.organization_id,
                    property_id: completion.property_id,
                    completion_id: completionId,
                    template_title: templateTitle,
                    completed_by: completion.completed_by,
                    completed_at: completion.completed_at,
                    approver_id: approverId
                }
            });
        } catch (err) {
            console.error('[NotificationService] afterSOPCompleted error:', err);
        }
    }

    static async afterSOPItemRated(completionId: string, completionItemId: string, rating: number, raterId: string) {
        try {
            const { data: completion } = await supabaseAdmin
                .from('sop_completions')
                .select('id, property_id, organization_id, completed_by, template:sop_templates(title)')
                .eq('id', completionId)
                .single();

            if (!completion) return;

            const { data: rater } = await supabaseAdmin
                .from('users')
                .select('full_name')
                .eq('id', raterId)
                .single();

            const templateTitle = (completion.template as any)?.title || 'Checklist';
            const raterName = rater?.full_name || 'Supervisor';

            const { WhatsAppRecipientResolver } = await import('./WhatsAppRecipientResolver');
            const { users: waUsers } = await WhatsAppRecipientResolver.resolveRecipients({
                organizationId: completion.organization_id,
                propertyId: completion.property_id,
                featureKey: 'checklist_rated',
                contextualUserIds: [completion.completed_by]
            });

            for (const u of waUsers) {
                await this.send({
                    userId: u.id,
                    propertyId: completion.property_id,
                    organizationId: completion.organization_id,
                    type: 'SOP_RATED',
                    title: 'Checklist Rated ⭐',
                    message: `"${templateTitle}" was rated ${rating}/3 by ${raterName}.`,
                    deepLink: `/properties/${completion.property_id}/sop?completionId=${completionId}`
                });
            }

            const { WhatsAppEventProcessor } = await import('./WhatsAppEventProcessor');
            await WhatsAppEventProcessor.processEvent({
                event_type: 'SOP_RATED',
                payload: {
                    organization_id: completion.organization_id,
                    property_id: completion.property_id,
                    completion_id: completionId,
                    template_title: templateTitle,
                    completed_by: completion.completed_by,
                    rated_by: raterId,
                    rating
                }
            });
        } catch (err) {
            console.error('[NotificationService] afterSOPItemRated error:', err);
        }
    }


    static async afterMaterialRequestCreated(requestId: string) {
        try {
            const { data: request, error } = await supabaseAdmin
                .from('material_requests')
                .select('*, requester:users!material_requests_requested_by_fkey(full_name), properties(name)')
                .eq('id', requestId)
                .single();

            if (error || !request) return;

            const recipientIds = new Set<string>();
            if (request.assignee_uid) {
                recipientIds.add(String(request.assignee_uid));
            }
            if (request.target_approver_ids && request.target_approver_ids.length > 0) {
                request.target_approver_ids.forEach((id: string) => recipientIds.add(String(id)));
            } else if (request.target_approver_id) {
                recipientIds.add(String(request.target_approver_id));
            }

            // Also find all property admins
            const { data: propMembers } = await supabaseAdmin
                .from('property_memberships')
                .select('user_id, role')
                .eq('property_id', request.property_id)
                .in('role', ['property_admin', 'procurement']);

            (propMembers || []).forEach(m => recipientIds.add(String(m.user_id)));

            // Procurement users are stored in organization_memberships, not property_memberships
            if (request.organization_id) {
                const { data: orgMembers } = await supabaseAdmin
                    .from('organization_memberships')
                    .select('user_id, role')
                    .eq('organization_id', request.organization_id)
                    .eq('role', 'procurement');

                (orgMembers || []).forEach(m => recipientIds.add(String(m.user_id)));
            }

            const amount = request.total_amount ? `(\u20b9${request.total_amount.toLocaleString()})` : '';

            await this.sendToMany(Array.from(recipientIds), {
                ticketId: request.ticket_id,
                propertyId: request.property_id,
                organizationId: request.organization_id,
                type: 'MATERIAL_REQUEST_PENDING',
                title: 'Material Request Pending Quotation 📥',
                message: `${request.requester?.full_name || 'A team member'} has requested materials ${amount} for ${request.properties?.name || 'the property'}. Please add vendor quotation.`,
                deepLink: `/procurement?tab=orders`,
                priority: 'HIGH',
            });
        } catch (err) {
            console.error('[NS] afterMaterialRequestCreated error:', err);
        }
    }

    static async afterMaterialRequestQuoted(requestId: string) {
        try {
            const { data: request, error } = await supabaseAdmin
                .from('material_requests')
                .select('*, requester:users!material_requests_requested_by_fkey(full_name), properties(name)')
                .eq('id', requestId)
                .single();

            if (error || !request) return;

            const recipientIds = new Set<string>();
            if (request.requested_by) recipientIds.add(String(request.requested_by));
            if (request.assignee_uid) recipientIds.add(String(request.assignee_uid));

            const amount = request.total_amount ? `(₹${request.total_amount.toLocaleString()})` : '';

            await this.sendToMany(Array.from(recipientIds), {
                ticketId: request.ticket_id,
                propertyId: request.property_id,
                organizationId: request.organization_id,
                type: 'MATERIAL_REQUEST_QUOTED',
                title: 'Quotation Added & Budget Deducted ✅',
                message: `Procurement has added a quotation ${amount} for ${request.properties?.name || 'the property'}. Budget has been deducted.`,
                deepLink: `/procurement?tab=orders`,
                priority: 'NORMAL',
            });
        } catch (err) {
            console.error('[NS] afterMaterialRequestQuoted error:', err);
        }
    }

    static async afterMaterialRequestEscalated(requestId: string) {
        try {
            const { data: request, error } = await supabaseAdmin
                .from('material_requests')
                .select('*, requester:users!material_requests_requested_by_fkey(full_name), properties(name)')
                .eq('id', requestId)
                .single();

            if (error || !request) return;

            const recipientIds = new Set<string>();
            if (request.target_approver_ids && request.target_approver_ids.length > 0) {
                request.target_approver_ids.forEach((id: string) => recipientIds.add(String(id)));
            } else if (request.target_approver_id) {
                recipientIds.add(String(request.target_approver_id));
            }

            // Also find all property admins
            const { data: propMembers } = await supabaseAdmin
                .from('property_memberships')
                .select('user_id, role')
                .eq('property_id', request.property_id)
                .in('role', ['property_admin', 'procurement']);

            (propMembers || []).forEach(m => recipientIds.add(String(m.user_id)));

            // Procurement users are stored in organization_memberships, not property_memberships
            if (request.organization_id) {
                const { data: orgMembers } = await supabaseAdmin
                    .from('organization_memberships')
                    .select('user_id, role')
                    .eq('organization_id', request.organization_id)
                    .eq('role', 'procurement');

                (orgMembers || []).forEach(m => recipientIds.add(String(m.user_id)));
            }

            const amount = request.total_amount ? `(₹${request.total_amount.toLocaleString()})` : '';

            // Also notify the original requester that their request has been escalated
            if (request.requested_by) {
                await this.send({
                    userId: String(request.requested_by),
                    ticketId: request.ticket_id,
                    propertyId: request.property_id,
                    organizationId: request.organization_id,
                    type: 'MATERIAL_REQUEST_STATUS_CHANGE',
                    title: 'Material Request Escalated ⏳',
                    message: `Your material request ${amount} has been escalated to higher management for approval.`,
                    deepLink: `/procurement?tab=orders`,
                    priority: 'NORMAL',
                });
            }

            // Notify the new target approver(s) and admins that a request was escalated to them for approval
            await this.sendToMany(Array.from(recipientIds), {
                ticketId: request.ticket_id,
                propertyId: request.property_id,
                organizationId: request.organization_id,
                type: 'MATERIAL_REQUEST_PENDING',
                title: 'Material Request Escalated — Approval Needed 📥',
                message: `A material request from ${request.requester?.full_name || 'a team member'} ${amount} has been escalated to you for approval at ${request.properties?.name || 'the property'}. Please review and approve.`,
                deepLink: `/procurement?tab=orders`,
                priority: 'HIGH',
            });
        } catch (err) {
            console.error('[NS] afterMaterialRequestEscalated error:', err);
        }
    }

    static async afterMaterialRequestAssigned(requestId: string) {
        try {
            const { data: request, error } = await supabaseAdmin
                .from('material_requests')
                .select('*, requester:users!material_requests_requested_by_fkey(full_name), properties(name)')
                .eq('id', requestId)
                .single();

            if (error || !request || !request.assignee_uid) return;

            await this.send({
                userId: String(request.assignee_uid),
                ticketId: request.ticket_id,
                propertyId: request.property_id,
                organizationId: request.organization_id,
                type: 'MATERIAL_REQUEST_ASSIGNED',
                title: 'Material Request Approved — Action Required 📦',
                message: `A material request from ${request.requester?.full_name || 'someone'} has been approved and assigned to you for ${request.properties?.name || 'the property'}. Please proceed with ordering.`,
                deepLink: `/procurement?tab=orders`,
                priority: 'HIGH',
            });
        } catch (err) {
            console.error('[NS] afterMaterialRequestAssigned error:', err);
        }
    }

    static async afterMaterialRequestStatusChanged(requestId: string, status: string) {
        try {
            const { data: request, error } = await supabaseAdmin
                .from('material_requests')
                .select('*, properties(name)')
                .eq('id', requestId)
                .single();

            if (error || !request) return;

            const recipientIds = new Set<string>();
            if (request.requested_by) recipientIds.add(String(request.requested_by));
            if (request.assignee_uid) recipientIds.add(String(request.assignee_uid));

            // If ordered/delivered, notify all procurement users and property admins
            if (['ordered', 'delivered'].includes(status)) {
                // 1. Property-level Admins & Procurement
                const { data: propMembers } = await supabaseAdmin
                    .from('property_memberships')
                    .select('user_id')
                    .eq('property_id', request.property_id)
                    .in('role', ['property_admin', 'procurement']);

                (propMembers || []).forEach(m => recipientIds.add(String(m.user_id)));

                // 2. Organization-level Procurement
                if (request.organization_id) {
                    const { data: orgMembers } = await supabaseAdmin
                        .from('organization_memberships')
                        .select('user_id')
                        .eq('organization_id', request.organization_id)
                        .eq('role', 'procurement');

                    (orgMembers || []).forEach(m => recipientIds.add(String(m.user_id)));
                }
            }

            const statusMap: Record<string, string> = {
                pending_quotation: 'Pending Quotation ⏳',
                quoted: 'Quoted & Budget Deducted ✅',
                approved: 'Approved ✅',
                rejected: 'Rejected ❌',
                ordered: 'Ordered 📦',
                delivered: 'Delivered/Received 🚚',
                cancelled: 'Cancelled 🚫'
            };

            const statusLabel = statusMap[status] || status.replace('_', ' ');

            for (const userId of Array.from(recipientIds)) {
                await this.send({
                    userId,
                    ticketId: request.ticket_id,
                    propertyId: request.property_id,
                    organizationId: request.organization_id,
                    type: 'MATERIAL_REQUEST_STATUS_CHANGE',
                    title: `Material Request ${statusLabel}`,
                    message: `Material request for ${request.properties?.name || 'the property'} has been marked as ${statusLabel}.`,
                    deepLink: `/procurement?tab=orders`
                });
            }
        } catch (err) {
            console.error('[NotificationService] afterMaterialRequestStatusChanged error:', err);
        }
    }

    static async afterMaterialRequestAcknowledged(requestId: string) {
        try {
            const { data: request, error } = await supabaseAdmin
                .from('material_requests')
                .select('*, properties(name)')
                .eq('id', requestId)
                .single();

            if (error || !request) return;

            if (request.requested_by) {
                await this.send({
                    userId: request.requested_by,
                    ticketId: request.ticket_id,
                    propertyId: request.property_id,
                    organizationId: request.organization_id,
                    type: 'MATERIAL_REQUEST_ACKNOWLEDGED',
                    title: `Request Acknowledged 👀`,
                    message: `Your material request for ${request.properties?.name || 'the property'} has been seen and acknowledged by the Procurement team.`,
                    deepLink: `/tickets/${request.ticket_id}`
                });
            }
        } catch (err) {
            console.error('[NotificationService] afterMaterialRequestAcknowledged error:', err);
        }
    }

    private static async getRelevantRecipientsWithRoles(propertyId: string) {
        const { data: members, error } = await supabaseAdmin
            .from('property_memberships')
            .select('user_id, role')
            .eq('property_id', propertyId)
            .in('role', ['mst', 'property_admin', 'security', 'staff', 'tenant']);

        if (error) console.error('[NotificationService] Recipients query error:', error);
        return (members || []).map((m: { user_id: string; role: string }) => ({
            userId: String(m.user_id),
            role: String(m.role)
        }));
    }

    private static async injectAssigneePhone(ticket: any): Promise<void> {
        if (!ticket?.assigned_to || ticket?.assignee?.phone) return;
        const { data } = await supabaseAdmin
            .from('users')
            .select('phone')
            .eq('id', ticket.assigned_to)
            .single();
        if (data?.phone && ticket.assignee) {
            ticket.assignee.phone = data.phone;
        }
    }

    private static buildWhatsAppBody(ticket: any): string {
        const priorityEmoji: Record<string, string> = { critical: '🔴', high: '🟠', medium: '🟡', low: '🟢' };
        const statusEmoji: Record<string, string> = { open: '📬', assigned: '👷', in_progress: '⚙️', resolved: '✅', closed: '🔒', waitlist: '⏳', blocked: '🚫' };
        return [
            `📋 *${ticket.title}*`,
            ticket.properties?.name ? `🏢 ${ticket.properties.name}` : '',
            ticket.ticket_number ? `🎫 ${ticket.ticket_number}` : '',
            ticket.priority ? `${priorityEmoji[ticket.priority] || '⚪'} Priority: *${ticket.priority.toUpperCase()}*` : '',
            ticket.status ? `${statusEmoji[ticket.status] || '📋'} Status: *${ticket.status.replace(/_/g, ' ').toUpperCase()}*` : '',
            ticket.assignee?.full_name ? `👷 Assigned to: *${ticket.assignee.full_name}*${ticket.assignee.phone ? ` (${ticket.assignee.phone})` : ''}` : '',
            ticket.raiser?.full_name ? `👤 Raised by: *${ticket.raiser.full_name}*` : '',
        ].filter(Boolean).join('\n');
    }

    private static extractMedia(ticket: any): { mediaUrl?: string; mediaType?: 'image' | 'video' } {
        const photo = ticket?.photo_before_url || ticket?.photo_after_url;
        const video = ticket?.video_before_url || ticket?.video_after_url;
        if (photo) return { mediaUrl: photo, mediaType: 'image' };
        if (video) return { mediaUrl: video, mediaType: 'video' };
        return {};
    }

    private static async hrTicketRecipients(payload: Omit<NotificationPayload, 'userId'>,ids:string[]) {
        if (!payload.organizationId || !payload.type.startsWith('HR_TICKET_')) return ids;
        const key = payload.type.toLowerCase();
        const aliases: Record<string,string> = {
            hr_ticket_created:'hr_ticket_created_submitter_v2', hr_ticket_assigned:'hr_ticket_assigned_handler_v2',
            hr_ticket_escalated:'hr_ticket_escalated_handler', hr_ticket_resolved:'hr_ticket_resolved_ack',
            hr_ticket_acknowledged:'hr_ticket_acknowledged_closed', hr_ticket_reportee_assigned:'hr_ticket_reportee_alert',
        };
        const {data,error} = await supabaseAdmin.from('organization_settings').select('hrms_disabled_notifications').eq('organization_id',payload.organizationId).maybeSingle();
        if (error) throw error;
        const event=aliases[key]??key;
        if(!allowsChannel(data?.hrms_disabled_notifications,event,'app')) return [];
        const rules=await loadHrRules(supabaseAdmin,payload.organizationId);
        return ids.filter(id=>permits(rules,id,event));
    }

    static async send(payload: NotificationPayload) {
        try {
            if (!(await this.hrTicketRecipients(payload,[payload.userId])).length) return;
            let propertyId = (payload.propertyId && payload.propertyId.trim()) ? payload.propertyId.trim() : null;
            if (!propertyId && payload.organizationId) {
                const { data: defaultProp } = await supabaseAdmin
                    .from('properties')
                    .select('id')
                    .eq('organization_id', payload.organizationId)
                    .limit(1)
                    .maybeSingle();
                if (defaultProp?.id) propertyId = defaultProp.id;
            }
            if (!propertyId) {
                const { data: anyProp } = await supabaseAdmin
                    .from('properties')
                    .select('id')
                    .limit(1)
                    .maybeSingle();
                if (anyProp?.id) propertyId = anyProp.id;
            }

            const { data: initialNotif, error: notifError } = await supabaseAdmin
                .from('notifications')
                .insert({
                    user_id: payload.userId,
                    ticket_id: (payload.ticketId && payload.ticketId.trim()) ? payload.ticketId.trim() : null,
                    booking_id: (payload.bookingId && payload.bookingId.trim()) ? payload.bookingId.trim() : null,
                    property_id: propertyId,
                    organization_id: (payload.organizationId && payload.organizationId.trim()) ? payload.organizationId.trim() : null,
                    notification_type: payload.type,
                    title: payload.title,
                    message: payload.message,
                    deep_link: payload.deepLink,
                    is_read: false
                })
                .select()
                .single();

            let notification = initialNotif;
            if (notifError) {
                if (notifError.message?.includes('notifications_ticket_id_fkey') || notifError.code === '23503') {
                    console.warn('[NS] FK constraint violation on ticket_id, retrying insert with ticket_id: null');
                    const { data: retryNotif, error: retryErr } = await supabaseAdmin
                        .from('notifications')
                        .insert({
                            user_id: payload.userId,
                            ticket_id: null,
                            booking_id: (payload.bookingId && payload.bookingId.trim()) ? payload.bookingId.trim() : null,
                            property_id: propertyId,
                            organization_id: (payload.organizationId && payload.organizationId.trim()) ? payload.organizationId.trim() : null,
                            notification_type: payload.type,
                            title: payload.title,
                            message: payload.message,
                            deep_link: payload.deepLink,
                            is_read: false
                        })
                        .select()
                        .single();
                    if (retryErr) {
                        console.error('[NS] DB insert fallback failed:', retryErr.message);
                        return;
                    }
                    notification = retryNotif;
                } else {
                    console.error('[NS] DB insert failed:', notifError.message);
                    return;
                }
            }

            const { data: tokenRows } = await supabaseAdmin
                .from('push_tokens')
                .select('token, browser, updated_at, is_active')
                .eq('user_id', payload.userId)
                .eq('is_active', true)
                .order('updated_at', { ascending: false });

            if (tokenRows?.length) {
                const seenBrowsers = new Set<string>();
                for (const t of tokenRows) {
                    if (t.browser) {
                        if (seenBrowsers.has(t.browser)) continue;
                        seenBrowsers.add(t.browser);
                    }
                    await this.dispatchPushNotification(t.token, notification, payload.priority);
                }
            }
        } catch (error) {
            console.error('[NS] Global send error:', error);
        }
    }

    static async sendToMany(userIds: string[], payload: Omit<NotificationPayload, 'userId'>) {
        if (!userIds.length) return;
        userIds=await this.hrTicketRecipients(payload,userIds);
        if (!userIds.length) return;
        const unique = [...new Set(userIds)];

        // Check Omnichannel Matrix for push channel enablement
        if (payload.organizationId) {
            try {
                const featureKey = payload.type.toLowerCase();
                const { data: orgData } = await supabaseAdmin
                    .from('organization_settings')
                    .select('notification_matrix')
                    .eq('organization_id', payload.organizationId)
                    .maybeSingle();

                const matrix = orgData?.notification_matrix || {};
                let matrixRule: any = null;
                for (const mod of Object.values(matrix)) {
                    if (mod && typeof mod === 'object' && (mod as any)[featureKey]) {
                        matrixRule = (mod as any)[featureKey];
                        break;
                    }
                }

                if (matrixRule) {
                    const propOverride = (payload.propertyId && matrixRule.property_overrides) ? matrixRule.property_overrides[payload.propertyId] : null;
                    const isPushEnabled = (propOverride && propOverride.channels && propOverride.channels.push !== undefined)
                        ? (propOverride.channels.push === true)
                        : (matrixRule.channels?.push !== false);
                    if (!isPushEnabled) {
                        console.log(`[NotificationService] Push disabled via Omnichannel Matrix for ${featureKey}`);
                        return;
                    }
                }
            } catch (matrixErr) {
                console.error('[NotificationService] Error checking push matrix:', matrixErr);
            }
        }

        let fallbackPropertyId = (payload.propertyId && payload.propertyId.trim()) ? payload.propertyId.trim() : null;
        if (!fallbackPropertyId && payload.organizationId) {
            const { data: defaultProp } = await supabaseAdmin
                .from('properties')
                .select('id')
                .eq('organization_id', payload.organizationId)
                .limit(1)
                .maybeSingle();
            if (defaultProp?.id) fallbackPropertyId = defaultProp.id;
        }
        if (!fallbackPropertyId) {
            const { data: anyProp } = await supabaseAdmin
                .from('properties')
                .select('id')
                .limit(1)
                .maybeSingle();
            if (anyProp?.id) fallbackPropertyId = anyProp.id;
        }

        const rows = unique.map(userId => ({
            user_id: userId,
            ticket_id: (payload.ticketId && payload.ticketId.trim()) ? payload.ticketId.trim() : null,
            booking_id: (payload.bookingId && payload.bookingId.trim()) ? payload.bookingId.trim() : null,
            property_id: fallbackPropertyId,
            organization_id: (payload.organizationId && payload.organizationId.trim()) ? payload.organizationId.trim() : null,
            notification_type: payload.type,
            title: payload.title,
            message: payload.message,
            deep_link: payload.deepLink,
            is_read: false,
        }));

        const { data: initialInserted, error: insertErr } = await supabaseAdmin
            .from('notifications')
            .insert(rows)
            .select();

        let inserted = initialInserted;
        if (insertErr) {
            if (insertErr.message?.includes('notifications_ticket_id_fkey') || insertErr.code === '23503') {
                console.warn('[NS] sendToMany FK constraint violation on ticket_id, retrying insert with ticket_id: null');
                const nullTicketRows = rows.map(r => ({ ...r, ticket_id: null }));
                const { data: retryInserted, error: retryErr } = await supabaseAdmin
                    .from('notifications')
                    .insert(nullTicketRows)
                    .select();
                if (retryErr) {
                    console.error('[NS] sendToMany DB insert fallback failed:', retryErr.message);
                    return;
                }
                inserted = retryInserted;
            } else {
                console.error('[NS] sendToMany DB insert failed:', insertErr.message);
                return;
            }
        }

        const { data: tokenRows } = await supabaseAdmin
            .from('push_tokens')
            .select('user_id, token, browser, is_active')
            .in('user_id', unique)
            .eq('is_active', true);

        const notifByUser: Record<string, any> = {};
        for (const n of inserted || []) notifByUser[n.user_id] = n;

        const seenPerUser: Record<string, Set<string>> = {};
        for (const t of tokenRows || []) {
            const uid = t.user_id;
            if (!seenPerUser[uid]) seenPerUser[uid] = new Set();
            if (t.browser && seenPerUser[uid].has(t.browser)) continue;
            if (t.browser) seenPerUser[uid].add(t.browser);

            const notif = notifByUser[uid];
            if (notif) await this.dispatchPushNotification(t.token, notif, payload.priority);
        }
    }



    static async afterTicketSLABreached(ticketId: string, slaMinutes: number) {
        try {
            const { data: ticket } = await supabaseAdmin
                .from('tickets')
                .select('id, title, ticket_number, property_id, organization_id, assigned_to, properties(name)')
                .eq('id', ticketId)
                .single();

            if (!ticket) return;

            const { data: members } = await supabaseAdmin
                .from('property_memberships')
                .select('user_id')
                .eq('property_id', ticket.property_id)
                .in('role', ['property_admin']);

            const recipientIds = new Set<string>((members || []).map(m => String(m.user_id)));
            if (ticket.assigned_to) recipientIds.add(String(ticket.assigned_to));

            await this.sendToMany([...recipientIds], {
                ticketId: ticket.id,
                propertyId: ticket.property_id,
                organizationId: ticket.organization_id,
                type: 'SLA_BREACH',
                title: '⚠️ SLA Breached',
                message: `Ticket "${ticket.title}" (${ticket.ticket_number}) has exceeded its ${slaMinutes}-minute SLA at ${(ticket.properties as any)?.name}.`,
                deepLink: `/tickets/${ticket.id}?via=sla`,
                priority: 'CRITICAL',
            });
        } catch (err) {
            console.error('[NS] afterTicketSLABreached error:', err);
        }
    }

    /** Outbox-only push/in-app adapter. Recipient authorization is resolved by the caller's Omnichannel rule. */
    static async sendOutboxPush(payload: NotificationPayload & { deliveryId: string }): Promise<{ success: boolean; ambiguous?: boolean; error?: string; providerReference?: string }> {
        const { error: insertError } = await supabaseAdmin.from('notifications').upsert({
            id: payload.deliveryId, user_id: payload.userId, organization_id: payload.organizationId,
            ...(payload.ticketId ? { ticket_id: payload.ticketId } : {}),
            property_id: payload.propertyId, notification_type: payload.type, title: payload.title,
            message: payload.message, deep_link: payload.deepLink, is_read: false
        }, { onConflict: 'id', ignoreDuplicates: true });
        if (insertError) throw new Error(insertError.message);
        const { data: notification, error: readError } = await supabaseAdmin.from('notifications').select('*').eq('id', payload.deliveryId).single();
        if (readError || !notification) throw new Error(readError?.message || 'Push notification unavailable');
        const { data: tokens, error: tokenError } = await supabaseAdmin.from('push_tokens').select('token,browser').eq('user_id', payload.userId).eq('is_active', true).order('updated_at', { ascending: false });
        if (tokenError) throw new Error(tokenError.message);
        const { data: previous, error: previousError } = await supabaseAdmin.from('notification_delivery').select('push_token,delivery_status').eq('notification_id', payload.deliveryId);
        if (previousError) throw new Error(previousError.message);
        const sent = new Set((previous || []).filter(row => row.delivery_status === 'SENT').map(row => row.push_token));
        const seen = new Set<string>();
        for (const row of tokens || []) {
            const key = row.browser || row.token;
            if (seen.has(key)) continue;
            seen.add(key);
            if (sent.has(row.token)) continue;
            await this.dispatchPushNotification(row.token, notification, payload.priority, true);
        }
        const { data: deliveries, error: deliveryError } = await supabaseAdmin.from('notification_delivery').select('delivery_status').eq('notification_id', payload.deliveryId);
        if (deliveryError) throw new Error(deliveryError.message);
        if (deliveries?.some(row => row.delivery_status !== 'SENT')) return { success: false, ambiguous: true, error: 'Push provider outcome needs reconciliation' };
        // Users without an active device still receive the standard in-app notification.
        return { success: true, providerReference: payload.deliveryId };
    }

    private static async dispatchPushNotification(token: string, notification: any, priority: "LOW" | "NORMAL" | "HIGH" | "CRITICAL" = 'NORMAL', requireTrackedAttempt = false) {
        const fcmPriority: 'high' | 'normal' = (priority === 'CRITICAL' || priority === 'HIGH') ? 'high' : 'normal';
        const { data: delivery, error: trackingError } = await supabaseAdmin
            .from('notification_delivery')
            .insert({
                notification_id: notification.id,
                push_token: token,
                delivery_status: 'PENDING'
            })
            .select()
            .single();

        if (requireTrackedAttempt && (trackingError || !delivery)) throw new Error(trackingError?.message || 'Push attempt could not be persisted');

        try {
            const message = {
                token,
                ...(requireTrackedAttempt && notification.deep_link ? { webpush: { fcmOptions: { link: notification.deep_link } } } : {}),
                notification: {
                    title: notification.title,
                    body: notification.message,
                },
                data: {
                    notificationId: notification.id,
                    type: notification.notification_type,
                    deepLink: notification.deep_link || '',
                    ticketId: notification.ticket_id || '',
                    bookingId: notification.booking_id || '',
                },
                android: {
                    priority: fcmPriority,
                    notification: {
                        channelId: priority === 'CRITICAL' ? 'emergency' : 'default',
                        clickAction: 'FLUTTER_NOTIFICATION_CLICK',
                    },
                },
                apns: {
                    payload: {
                        aps: {
                            sound: priority === 'CRITICAL' ? 'emergency.caf' : 'default',
                            'content-available': 1,
                        },
                    },
                },
            };

            await firebaseAdmin.messaging().send(message);
            if (delivery) {
                await supabaseAdmin
                    .from('notification_delivery')
                    .update({ delivery_status: 'SENT' })
                    .eq('id', delivery.id);
            }
        } catch (error: any) {
            // Suppress the huge stack trace if it's just a sender-id-mismatch (common when testing mobile vs web mismatch)
            if (error?.codePrefix === 'messaging' || error?.message?.includes('SenderId mismatch')) {
                console.warn(`[FCM] Push skipped for ${delivery?.id}: SenderId mismatch (check FIREBASE_PROJECT_ID in .env)`);
            } else {
                console.error('[FCM] Push dispatch failed:', error);
            }
            if (delivery) {
                await supabaseAdmin
                    .from('notification_delivery')
                    .update({ delivery_status: 'FAILED' })
                    .eq('id', delivery.id);
            }
        }
    }
    static async afterSOPReminderTriggered(templateId: string, propertyId: string, organizationId?: string, assignedUserIds: string[] = []) {
        try {
            const { data: template } = await supabaseAdmin
                .from('sop_templates')
                .select('title')
                .eq('id', templateId)
                .single();

            if (!template) return;

            let recipientIds = [...assignedUserIds];

            if (!recipientIds.length) {
                // Find all staff, admins, mst in property
                const { data: members } = await supabaseAdmin
                    .from('property_memberships')
                    .select('user_id')
                    .eq('property_id', propertyId)
                    .in('role', ['property_admin', 'staff', 'mst']);
                recipientIds = (members || []).map(m => String(m.user_id));
            }

            if (!recipientIds.length) return;

            await this.sendToMany(recipientIds, {
                propertyId,
                organizationId,
                type: 'SOP_REMINDER',
                title: 'Checklist Reminder 🕒',
                message: `Checklist "${template.title}" is due in 30 minutes. Please ensure it is completed on time.`,
                deepLink: `/properties/${propertyId}/sop`,
                priority: 'HIGH',
            });
        } catch (err) {
            console.error('[NS] afterSOPReminderTriggered error:', err);
        }
    }

    static async afterLeadCreated(leadId: string) {
        try {
            const { data: lead, error } = await supabaseAdmin
                .from('crm_leads')
                .select('*, organization_id, assigned_to, company_name, contact_person, contact_number, requirement, lead_source, campaign, source_info:crm_lead_sources(id, name)')
                .eq('id', leadId)
                .single();

            if (error || !lead) return;

            const orgId = lead.organization_id;
            if (!orgId) return;

            const recipientIds = new Set<string>();
            if (lead.assigned_to) recipientIds.add(String(lead.assigned_to));

            // Add CRM Admins (bd_admin, bd_super_admin, org_admin, org_super_admin)
            const { data: admins } = await supabaseAdmin
                .from('organization_memberships')
                .select('user_id')
                .eq('organization_id', orgId)
                .in('role', ['bd_admin', 'bd_super_admin', 'org_admin', 'org_super_admin'])
                .eq('is_active', true);

            (admins || []).forEach(m => recipientIds.add(String(m.user_id)));

            // Also fetch Saniel's user explicitly if they aren't somehow mapped
            const { data: sanielUsers } = await supabaseAdmin
                .from('users')
                .select('id')
                .eq('email', 'saniel@worksquare.in');
            (sanielUsers || []).forEach(u => recipientIds.add(String(u.id)));

            if (recipientIds.size === 0) return;

            const sourceName = lead.source_info?.name || lead.lead_source || 'Manual/Other';
            await this.sendToMany(Array.from(recipientIds), {
                organizationId: orgId,
                propertyId: lead.property_interest,
                type: 'LEAD_CREATED',
                title: '🎯 New CRM Lead',
                message: `New Lead: ${lead.contact_person || lead.company_name} via ${sourceName}${lead.requirement ? ' · ' + lead.requirement : ''}`,
                deepLink: `/crm/leads`,
                priority: 'NORMAL',
            });
        } catch (err) {
            console.error('[NS] afterLeadCreated error:', err);
        }
    }

    /**
     * Dispatched when a new user registers and is waiting for approval.
     * Uses the omnichannel notification matrix to notify configured roles and explicitly selected user_ids.
     */
    static async afterUserRegisteredPendingApproval(params: {
        userId: string;
        propertyId?: string;
        organizationId?: string;
        requestedRole?: string;
    }) {
        try {
            const { userId, propertyId, requestedRole = 'member' } = params;

            // Fetch user info
            const { data: user, error: userError } = await supabaseAdmin
                .from('users')
                .select('id, full_name, email, phone')
                .eq('id', userId)
                .single();

            if (userError || !user) {
                console.error('[NS] afterUserRegisteredPendingApproval: user not found', userError);
                return;
            }

            // Resolve Property & Org
            let orgId = params.organizationId;
            let propertyName = '';

            if (propertyId) {
                const { data: prop } = await supabaseAdmin
                    .from('properties')
                    .select('name, organization_id')
                    .eq('id', propertyId)
                    .maybeSingle();

                if (prop) {
                    propertyName = prop.name;
                    if (!orgId) orgId = prop.organization_id;
                }
            }

            if (!orgId) {
                // Fallback to default autopilot org
                orgId = process.env.NEXT_PUBLIC_AUTOPILOT_ORG_ID || undefined;
            }

            const formatRole = (r: string) => {
                if (r === 'property_admin') return 'Property Admin';
                if (r === 'tenant') return 'Client / Tenant';
                if (r === 'staff') return 'Soft Services Staff';
                if (r === 'mst') return 'Maintenance Staff (MST)';
                if (r === 'procurement') return 'Procurement';
                if (r === 'vendor') return 'Vendor';
                return r.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
            };

            const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://autopilotoffices.com').replace(/\/$/, '');
            const roleLabel = formatRole(requestedRole);

            // 1. Resolve WhatsApp recipients using the omnichannel matrix
            if (orgId) {
                try {
                    const waResult = await WhatsAppRecipientResolver.resolveRecipients({
                        organizationId: orgId,
                        propertyId,
                        featureKey: 'user_pending_approval',
                    });

                    if (waResult.enabled && waResult.users.length > 0) {
                        const message = [
                            `*🔔 New User Awaiting Approval*`,
                            ``,
                            `A new user has completed onboarding and is waiting for administrator approval.`,
                            ``,
                            `👤 *Name:* ${user.full_name}`,
                            `📧 *Email:* ${user.email}`,
                            propertyName ? `🏢 *Property:* ${propertyName}` : '',
                            `💼 *Requested Role:* ${roleLabel}`,
                            user.phone ? `📱 *Phone:* ${user.phone}` : '',
                            ``,
                            `Review & approve user in User Management:`,
                            `🔗 ${APP_URL}/org/${orgId}/dashboard?tab=users`
                        ].filter(Boolean).join('\n');

                        for (const targetUser of waResult.users) {
                            if (targetUser.phone) {
                                WhatsAppService.send(targetUser.phone, {
                                    message,
                                    templateName: 'user_pending_approval_v1',
                                    templateParams: [
                                        targetUser.name || 'Admin',
                                        user.full_name || 'New User',
                                        user.email || '',
                                        propertyName || 'AutoPilot',
                                        roleLabel
                                    ],
                                    deepLink: `/org/${orgId}/dashboard?tab=users`
                                });
                            }
                        }
                    }
                } catch (waErr) {
                    console.error('[NS] WhatsApp dispatch failed for user_pending_approval:', waErr);
                }

                // 2. Resolve Email recipients using the omnichannel matrix
                try {
                    const emailResult = await EmailRecipientResolver.resolveRecipients({
                        organizationId: orgId,
                        propertyId,
                        featureKey: 'user_pending_approval',
                    });

                    if (emailResult.enabled && emailResult.emails.length > 0) {
                        for (const email of emailResult.emails) {
                            await EmailService.sendGenericNotificationEmail({
                                emailTo: email,
                                subject: `🔔 New User Pending Approval: ${user.full_name} (${roleLabel})`,
                                title: `New User Registration Awaiting Approval`,
                                htmlBody: `
                                    <div style="font-family: sans-serif; line-height: 1.6; color: #333;">
                                        <p>A new user has registered and is awaiting approval:</p>
                                        <table style="border-collapse: collapse; width: 100%; margin: 16px 0;">
                                            <tr><td style="padding: 6px; font-weight: bold;">Name:</td><td style="padding: 6px;">${user.full_name}</td></tr>
                                            <tr><td style="padding: 6px; font-weight: bold;">Email:</td><td style="padding: 6px;">${user.email}</td></tr>
                                            ${propertyName ? `<tr><td style="padding: 6px; font-weight: bold;">Property:</td><td style="padding: 6px;">${propertyName}</td></tr>` : ''}
                                            <tr><td style="padding: 6px; font-weight: bold;">Role:</td><td style="padding: 6px;">${roleLabel}</td></tr>
                                            ${user.phone ? `<tr><td style="padding: 6px; font-weight: bold;">Phone:</td><td style="padding: 6px;">${user.phone}</td></tr>` : ''}
                                        </table>
                                        <p><a href="${APP_URL}/org/${orgId}/dashboard?tab=users" style="display:inline-block; padding: 10px 20px; background: #000; color: #fff; text-decoration: none; border-radius: 8px; font-weight: bold;">Open User Management to Approve</a></p>
                                    </div>
                                `
                            });
                        }
                    }
                } catch (emailErr) {
                    console.error('[NS] Email dispatch failed for user_pending_approval:', emailErr);
                }
            }

            // 3. In-App Notification to Org / Property Admins
            const adminUserIds = new Set<string>();
            if (orgId) {
                const { data: orgAdmins } = await supabaseAdmin
                    .from('organization_memberships')
                    .select('user_id')
                    .eq('organization_id', orgId)
                    .in('role', ['org_super_admin', 'admin', 'owner'])
                    .eq('is_active', true);
                (orgAdmins || []).forEach(m => adminUserIds.add(String(m.user_id)));
            }

            if (propertyId) {
                const { data: propAdmins } = await supabaseAdmin
                    .from('property_memberships')
                    .select('user_id')
                    .eq('property_id', propertyId)
                    .eq('role', 'property_admin')
                    .eq('is_active', true);
                (propAdmins || []).forEach(m => adminUserIds.add(String(m.user_id)));
            }

            if (adminUserIds.size > 0) {
                await this.sendToMany(Array.from(adminUserIds), {
                    organizationId: orgId,
                    propertyId,
                    type: 'USER_PENDING_APPROVAL',
                    title: '⏳ New User Awaiting Approval',
                    message: `${user.full_name} registered as ${roleLabel}${propertyName ? ' for ' + propertyName : ''}. Tap to review.`,
                    deepLink: orgId ? `/org/${orgId}/dashboard?tab=users` : `/property/${propertyId}/dashboard`,
                    priority: 'HIGH'
                });
            }

        } catch (err) {
            console.error('[NS] afterUserRegisteredPendingApproval error:', err);
        }
    }

    /**
     * Dispatched when an administrator approves a pending user.
     * Sends approval confirmation to the applicant via WhatsApp, Email, and in-app.
     */
    static async afterUserApproved(params: {
        userId: string;
        approverId: string;
        propertyId?: string;
        organizationId?: string;
    }) {
        try {
            const { userId, approverId, propertyId, organizationId } = params;

            // Fetch approved user and approver
            const [userRes, approverRes] = await Promise.all([
                supabaseAdmin.from('users').select('id, full_name, email, phone').eq('id', userId).single(),
                supabaseAdmin.from('users').select('id, full_name').eq('id', approverId).single()
            ]);

            const user = userRes.data;
            const approver = approverRes.data;
            if (!user) return;

            const approverName = approver?.full_name || 'an Administrator';
            let propertyName = '';

            if (propertyId) {
                const { data: prop } = await supabaseAdmin
                    .from('properties')
                    .select('name')
                    .eq('id', propertyId)
                    .maybeSingle();
                if (prop) propertyName = prop.name;
            }

            const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://autopilotoffices.com').replace(/\/$/, '');

            // 1. WhatsApp confirmation to the approved user
            if (user.phone) {
                const waMessage = [
                    `*🎉 Account Approved!*`,
                    ``,
                    `Hi *${user.full_name}*,`,
                    `Your account${propertyName ? ' for *' + propertyName + '*' : ''} has been approved by *${approverName}*.`,
                    ``,
                    `You now have full access to your workspace dashboard.`,
                    ``,
                    `Sign in to access your dashboard:`,
                    `🔗 ${APP_URL}/login`
                ].join('\n');

                try {
                    WhatsAppService.send(user.phone, {
                        message: waMessage,
                        templateName: 'user_approved_v1',
                        templateParams: [
                            user.full_name || 'User',
                            propertyName || 'AutoPilot',
                            approverName
                        ],
                        deepLink: '/login'
                    });
                } catch (waErr) {
                    console.error('[NS] WhatsApp dispatch failed for user_approved:', waErr);
                }
            }

            // 2. Email confirmation to the approved user
            if (user.email) {
                try {
                    await EmailService.sendGenericNotificationEmail({
                        emailTo: user.email,
                        subject: `🎉 Account Approved - Welcome to ${propertyName || 'Autopilot'}`,
                        title: `Your Account Has Been Approved!`,
                        htmlBody: `
                            <div style="font-family: sans-serif; line-height: 1.6; color: #333;">
                                <p>Hi <strong>${user.full_name}</strong>,</p>
                                <p>Great news! Your account registration${propertyName ? ' for <strong>' + propertyName + '</strong>' : ''} has been reviewed and approved by <strong>${approverName}</strong>.</p>
                                <p>You now have full access to your workspace and tools.</p>
                                <p style="margin: 24px 0;">
                                    <a href="${APP_URL}/login" style="display:inline-block; padding: 12px 24px; background: #22c55e; color: #fff; text-decoration: none; border-radius: 8px; font-weight: bold;">Log In to Dashboard</a>
                                </p>
                            </div>
                        `
                    });
                } catch (emailErr) {
                    console.error('[NS] Email dispatch failed for user_approved:', emailErr);
                }
            }

            // 3. In-App Notification
            await this.send({
                userId: user.id,
                propertyId,
                organizationId,
                type: 'USER_APPROVED',
                title: 'Account Approved! 🎉',
                message: `Your account${propertyName ? ' for ' + propertyName : ''} has been approved by ${approverName}. You now have full access.`,
                deepLink: '/login',
                priority: 'HIGH'
            });

        } catch (err) {
            console.error('[NS] afterUserApproved error:', err);
        }
    }

    /**
     * Dispatched when a new facility request is submitted via QR code scan.
     * Uses the omnichannel matrix (facility_requests -> facility_request_created)
     * to notify configured roles and users across WhatsApp, Email, and Push/In-App.
     */
    static async afterFacilityRequestCreated(guestRequestId: string) {
        try {
            const { data: request, error } = await supabaseAdmin
                .from('guest_requests')
                .select(`
                    *,
                    qr_facility_zones (
                        zone_name,
                        floor
                    ),
                    properties (
                        id,
                        name,
                        organization_id
                    )
                `)
                .eq('id', guestRequestId)
                .single();

            if (error || !request) {
                console.error('[NS] afterFacilityRequestCreated: request not found', error);
                return;
            }

            const property = request.properties as any;
            const zone = request.qr_facility_zones as any;
            const orgId = property?.organization_id || process.env.NEXT_PUBLIC_AUTOPILOT_ORG_ID;
            const propertyId = request.property_id;
            const propertyName = property?.name || 'Facility';
            const zoneName = zone?.zone_name || 'Designated Area';
            const floor = zone?.floor ? `${zone.floor}` : '';
            const locationStr = floor ? `${zoneName} (${floor})` : zoneName;
            const ticketNumber = request.ticket_number || `GR-${request.id.substring(0, 6).toUpperCase()}`;
            const photoUrl = request.photo_urls?.[0]
                ? `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/guest-photos/${request.photo_urls[0]}`
                : null;

            const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://app.saasone.com').replace(/\/$/, '');
            const dashboardDeepLink = orgId && propertyId ? `/${orgId}/properties/${propertyId}/guest-requests` : '/guest-requests';
            const dashboardFullUrl = `${APP_URL}${dashboardDeepLink}`;

            const processName = request.ai_category || 'Facility Request';

            // 1. WhatsApp Dispatch via Omnichannel Matrix
            if (orgId) {
                try {
                    const waResult = await WhatsAppRecipientResolver.resolveRecipients({
                        organizationId: orgId,
                        propertyId,
                        featureKey: 'facility_request_created'
                    });

                    if (waResult.enabled && waResult.users.length > 0) {
                        const message = [
                            `*🏢 New Facility Request Raised*`,
                            ``,
                            `🎫 *Ticket:* #${ticketNumber}`,
                            `⚙️ *Process:* ${processName}`,
                            `📍 *Location:* ${locationStr}`,
                            `🏢 *Property:* ${propertyName}`,
                            `📝 *Issue:* ${request.description}`,
                            `👤 *Reported By:* ${request.guest_name || 'Visitor'}`,
                            ``,
                            `⚠️ Please dispatch on-duty staff immediately to inspect and resolve this issue:`,
                            `🔗 ${dashboardFullUrl}`
                        ].join('\n');

                        const templateName = photoUrl ? 'facility_request_created_v1_media' : 'facility_request_created_v1';

                        for (const targetUser of waResult.users) {
                            if (targetUser.phone) {
                                WhatsAppService.send(targetUser.phone, {
                                    message,
                                    templateName,
                                    templateParams: [
                                        targetUser.name || 'Team',
                                        ticketNumber,
                                        processName,
                                        locationStr,
                                        propertyName,
                                        request.description,
                                        request.guest_name || 'Visitor'
                                    ],
                                    mediaUrl: photoUrl || undefined,
                                    mediaType: photoUrl ? 'image' : undefined,
                                    deepLink: dashboardDeepLink
                                });
                            }
                        }
                    }
                } catch (waErr) {
                    console.error('[NS] WhatsApp dispatch failed for facility_request_created:', waErr);
                }

                // 2. Email Dispatch via Omnichannel Matrix
                try {
                    const emailResult = await EmailRecipientResolver.resolveRecipients({
                        organizationId: orgId,
                        propertyId,
                        featureKey: 'facility_request_created'
                    });

                    if (emailResult.enabled && emailResult.emails.length > 0) {
                        for (const email of emailResult.emails) {
                            if (email) {
                                EmailService.sendGenericNotificationEmail({
                                    emailTo: email,
                                    subject: `[Facility Request] #${ticketNumber} - ${locationStr} at ${propertyName}`,
                                    title: `New Facility Request Raised`,
                                    htmlBody: `
                                        <p>A new facility issue was reported via QR code scan:</p>
                                        <table style="width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 14px;">
                                            <tr><td style="padding: 6px; font-weight: bold; width: 140px;">Ticket #:</td><td style="padding: 6px;">${ticketNumber}</td></tr>
                                            <tr><td style="padding: 6px; font-weight: bold;">Location:</td><td style="padding: 6px;">${locationStr}</td></tr>
                                            <tr><td style="padding: 6px; font-weight: bold;">Property:</td><td style="padding: 6px;">${propertyName}</td></tr>
                                            <tr><td style="padding: 6px; font-weight: bold;">Reported By:</td><td style="padding: 6px;">${request.guest_name || 'Visitor'}</td></tr>
                                            <tr><td style="padding: 6px; font-weight: bold;">Details:</td><td style="padding: 6px;">${request.description}</td></tr>
                                        </table>
                                        ${photoUrl ? `<div style="margin: 15px 0;"><img src="${photoUrl}" alt="Issue Photo" style="max-width: 100%; max-height: 280px; border-radius: 8px;" /></div>` : ''}
                                        <p><a href="${dashboardFullUrl}" style="display:inline-block; padding: 10px 20px; background: #708F96; color: #fff; text-decoration: none; border-radius: 8px; font-weight: bold;">View in Guest Requests</a></p>
                                    `
                                });
                            }
                        }
                    }
                } catch (emailErr) {
                    console.error('[NS] Email dispatch failed for facility_request_created:', emailErr);
                }
            }

            // 3. In-App & Push Notification via Omnichannel Matrix
            try {
                if (orgId) {
                    const rule = await this.getOmnichannelRule(orgId, propertyId, 'facility_request_created');
                    const pushEnabled = rule ? (rule.enabled !== false && rule.channels?.push === true) : true;
                    if (pushEnabled) {
                        const targetRoles = rule?.roles || ['property_admin', 'staff', 'mst', 'soft_service_staff'];
                        const targetUserIds = rule?.user_ids || [];
                        const recipientUserIds = await this.resolveMatrixRecipientIds({
                            organizationId: orgId,
                            propertyId,
                            roles: targetRoles,
                            userIds: targetUserIds
                        });

                        if (recipientUserIds.length > 0) {
                            await this.sendToMany(recipientUserIds, {
                                organizationId: orgId,
                                propertyId,
                                type: 'TICKET_CREATED',
                                title: `🏢 Facility Request #${ticketNumber}`,
                                message: `${locationStr}: ${request.description.substring(0, 80)}`,
                                deepLink: dashboardDeepLink,
                                priority: 'HIGH'
                            });
                        }
                    }
                }
            } catch (inAppErr) {
                console.error('[NS] In-App / Push dispatch failed for facility_request_created:', inAppErr);
            }
        } catch (err) {
            console.error('[NS] afterFacilityRequestCreated error:', err);
        }
    }

    /**
     * Dispatched when a facility request (client support ticket) is marked RESOLVED.
     * Uses the omnichannel matrix (facility_requests -> facility_request_resolved)
     * to notify configured roles and users across WhatsApp, Email, and Push/In-App.
     */
    static async afterFacilityRequestResolved(guestRequestId: string) {
        try {
            const { data: request, error } = await supabaseAdmin
                .from('guest_requests')
                .select(`
                    *,
                    qr_facility_zones (
                        zone_name,
                        floor
                    ),
                    properties (
                        id,
                        name,
                        organization_id
                    )
                `)
                .eq('id', guestRequestId)
                .single();

            if (error || !request) {
                console.error('[NS] afterFacilityRequestResolved: request not found', error);
                return;
            }

            const property = request.properties as any;
            const zone = request.qr_facility_zones as any;
            const orgId = property?.organization_id || process.env.NEXT_PUBLIC_AUTOPILOT_ORG_ID;
            const propertyId = request.property_id;
            const propertyName = property?.name || 'Facility';
            const zoneName = zone?.zone_name || 'Designated Area';
            const floor = zone?.floor ? `${zone.floor}` : '';
            const locationStr = floor ? `${zoneName} (${floor})` : zoneName;
            const ticketNumber = request.ticket_number || `GR-${request.id.substring(0, 6).toUpperCase()}`;

            const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://app.saasone.com').replace(/\/$/, '');
            const dashboardDeepLink = orgId && propertyId ? `/${orgId}/properties/${propertyId}/guest-requests` : '/guest-requests';
            const dashboardFullUrl = `${APP_URL}${dashboardDeepLink}`;

            if (orgId) {
                // 1. WhatsApp Dispatch via Omnichannel Matrix
                try {
                    const waResult = await WhatsAppRecipientResolver.resolveRecipients({
                        organizationId: orgId,
                        propertyId,
                        featureKey: 'facility_request_resolved'
                    });

                    if (waResult.enabled && waResult.users.length > 0) {
                        const message = [
                            `*✅ Facility Request Resolved*`,
                            ``,
                            `🎫 *Ticket:* #${ticketNumber}`,
                            `📍 *Location:* ${locationStr}`,
                            `🏢 *Property:* ${propertyName}`,
                            `📝 *Issue:* ${request.description}`,
                            `👤 *Reported By:* ${request.guest_name || 'Visitor'}`,
                            ``,
                            `This issue has been marked as resolved.`,
                            `🔗 ${dashboardFullUrl}`
                        ].join('\n');

                        for (const targetUser of waResult.users) {
                            if (targetUser.phone) {
                                WhatsAppService.send(targetUser.phone, {
                                    message,
                                    templateName: 'facility_request_resolved_v1',
                                    templateParams: [
                                        targetUser.name || 'Team',
                                        ticketNumber,
                                        locationStr,
                                        propertyName,
                                        'On-duty Staff'
                                    ],
                                    deepLink: dashboardDeepLink
                                });
                            }
                        }
                    }
                } catch (waErr) {
                    console.error('[NS] WhatsApp dispatch failed for facility_request_resolved:', waErr);
                }

                // 2. Email Dispatch via Omnichannel Matrix
                try {
                    const emailResult = await EmailRecipientResolver.resolveRecipients({
                        organizationId: orgId,
                        propertyId,
                        featureKey: 'facility_request_resolved'
                    });

                    if (emailResult.enabled && emailResult.emails.length > 0) {
                        for (const email of emailResult.emails) {
                            if (email) {
                                EmailService.sendGenericNotificationEmail({
                                    emailTo: email,
                                    subject: `[Resolved] Facility Request #${ticketNumber} at ${propertyName}`,
                                    title: `Facility Request Resolved ✅`,
                                    htmlBody: `
                                        <p>The following client support request has been marked as <strong>RESOLVED</strong>:</p>
                                        <table style="width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 14px;">
                                            <tr><td style="padding: 6px; font-weight: bold; width: 140px;">Ticket #:</td><td style="padding: 6px;">${ticketNumber}</td></tr>
                                            <tr><td style="padding: 6px; font-weight: bold;">Location:</td><td style="padding: 6px;">${locationStr}</td></tr>
                                            <tr><td style="padding: 6px; font-weight: bold;">Property:</td><td style="padding: 6px;">${propertyName}</td></tr>
                                            <tr><td style="padding: 6px; font-weight: bold;">Details:</td><td style="padding: 6px;">${request.description}</td></tr>
                                        </table>
                                        <p><a href="${dashboardFullUrl}" style="display:inline-block; padding: 10px 20px; background: #059669; color: #fff; text-decoration: none; border-radius: 8px; font-weight: bold;">View Request</a></p>
                                    `
                                });
                            }
                        }
                    }
                } catch (emailErr) {
                    console.error('[NS] Email dispatch failed for facility_request_resolved:', emailErr);
                }

                // 3. In-App & Push Notification via Omnichannel Matrix
                try {
                    const rule = await this.getOmnichannelRule(orgId, propertyId, 'facility_request_resolved');
                    const pushEnabled = rule ? (rule.enabled !== false && rule.channels?.push === true) : true;
                    if (pushEnabled) {
                        const targetRoles = rule?.roles || ['property_admin'];
                        const targetUserIds = rule?.user_ids || [];
                        const recipientUserIds = await this.resolveMatrixRecipientIds({
                            organizationId: orgId,
                            propertyId,
                            roles: targetRoles,
                            userIds: targetUserIds
                        });

                        if (recipientUserIds.length > 0) {
                            await this.sendToMany(recipientUserIds, {
                                organizationId: orgId,
                                propertyId,
                                type: 'TICKET_UPDATED',
                                title: `✅ Facility Request Resolved #${ticketNumber}`,
                                message: `${locationStr}: marked resolved`,
                                deepLink: dashboardDeepLink,
                                priority: 'NORMAL'
                            });
                        }
                    }
                } catch (inAppErr) {
                    console.error('[NS] In-App / Push dispatch failed for facility_request_resolved:', inAppErr);
                }
            }
        } catch (err) {
            console.error('[NS] afterFacilityRequestCreated error:', err);
        }
    }

    /**
     * Turns an Omnichannel rule's roles and added users into user ids for the in-app / push channel,
     * the way EmailRecipientResolver and WhatsAppRecipientResolver turn the same rule into addresses
     * and phone numbers. Only active memberships count, exactly as those two resolvers require, so one
     * role chosen in the matrix means the same set of people on all three channels.
     */
    static async resolveMatrixRecipientIds(params: {
        organizationId: string;
        propertyId?: string | null;
        roles?: string[];
        userIds?: string[];
    }): Promise<string[]> {
        const ids = new Set<string>((params.userIds || []).map(id => String(id).trim()).filter(Boolean));
        const roles = normalizeAndFilterRoles(params.roles || []);
        const orgRoles = roles.filter(r => ORG_SCOPED_ROLES.has(r.toLowerCase()));
        const propertyRoles = roles.filter(r => !ORG_SCOPED_ROLES.has(r.toLowerCase()));

        try {
            if (orgRoles.length > 0 && params.organizationId) {
                const { data } = await supabaseAdmin
                    .from('organization_memberships')
                    .select('user_id')
                    .eq('organization_id', params.organizationId)
                    .eq('is_active', true)
                    .in('role', orgRoles);
                (data || []).forEach((m: { user_id: string }) => { if (m?.user_id) ids.add(String(m.user_id)); });
            }

            if (propertyRoles.length > 0 && params.propertyId) {
                const { data } = await supabaseAdmin
                    .from('property_memberships')
                    .select('user_id')
                    .eq('property_id', params.propertyId)
                    .eq('is_active', true)
                    .in('role', propertyRoles);
                (data || []).forEach((m: { user_id: string }) => { if (m?.user_id) ids.add(String(m.user_id)); });
            }
        } catch (err) {
            console.error('[NotificationService] resolveMatrixRecipientIds error:', err);
        }

        return Array.from(ids);
    }

    static async getOmnichannelRule(organizationId: string, propertyId: string | null | undefined, eventKey: string) {
        try {
            const { data: orgData } = await supabaseAdmin
                .from('organization_settings')
                .select('notification_matrix')
                .eq('organization_id', organizationId)
                .maybeSingle();

            const matrix = orgData?.notification_matrix || {};
            let rule: any = null;

            if (matrix.visitor_management && matrix.visitor_management[eventKey]) {
                rule = matrix.visitor_management[eventKey];
            } else {
                for (const mod of Object.values(matrix)) {
                    if (mod && typeof mod === 'object' && (mod as any)[eventKey]) {
                        rule = (mod as any)[eventKey];
                        break;
                    }
                }
            }

            if (rule && propertyId && rule.property_overrides && rule.property_overrides[propertyId]) {
                const override = rule.property_overrides[propertyId];
                rule = {
                    ...rule,
                    ...override,
                    channels: {
                        ...(rule.channels || {}),
                        ...(override.channels || {})
                    }
                };
            }

            const isMasterEnabled = rule?.enabled !== false;
            const channels = {
                email: isMasterEnabled && (rule?.channels?.email ?? true),
                whatsapp: isMasterEnabled && (rule?.channels?.whatsapp ?? true),
                push: isMasterEnabled && (rule?.channels?.push ?? true),
                voice: isMasterEnabled && (rule?.channels?.voice ?? (eventKey === 'visitor_approval_requested'))
            };

            return {
                enabled: isMasterEnabled,
                channels,
                roles: rule?.roles || [],
                user_ids: rule?.user_ids || [],
                custom_emails: rule?.custom_emails || [],
                notify_assignee: rule?.notify_assignee !== false,
                notify_requester: rule?.notify_requester !== false,
                voice_template: rule?.voice_template,
                voice_id: rule?.voice_id,
                speech_speed: rule?.speech_speed
            };
        } catch (err) {
            console.error('[NotificationService] getOmnichannelRule error:', err);
            return {
                enabled: true,
                channels: { email: true, whatsapp: true, push: true, voice: eventKey === 'visitor_approval_requested' },
                roles: [],
                user_ids: [],
                custom_emails: [],
                notify_assignee: true,
                notify_requester: true
            };
        }
    }

    static async afterVisitorCheckedIn(visitorId: string, propertyId: string, organizationId: string, hostId?: string | null) {
        try {
            const { data: visitor } = await supabaseAdmin
                .from('visitor_logs')
                .select('*, properties(name)')
                .eq('id', visitorId)
                .maybeSingle();

            if (!visitor) return;

            const rule = await this.getOmnichannelRule(organizationId, propertyId, 'visitor_approval_requested');
            if (!rule.enabled) {
                console.log(`[NotificationService] visitor_approval_requested is disabled in Omnichannel matrix.`);
                return;
            }

            let targetHostId = hostId || (visitor as any).host_id || null;
            let hostUser: any = null;

            if (targetHostId) {
                const { data: u } = await supabaseAdmin
                    .from('users')
                    .select('id, email, full_name, phone')
                    .eq('id', targetHostId)
                    .maybeSingle();
                hostUser = u;
            }

            // If targetHostId is missing, attempt to resolve host user by whom_to_meet name or email
            if (!targetHostId && visitor.whom_to_meet) {
                const { data: matchedUser } = await supabaseAdmin
                    .from('users')
                    .select('id, email, full_name, phone')
                    .or(`full_name.ilike.%${visitor.whom_to_meet}%,email.ilike.%${visitor.whom_to_meet}%`)
                    .limit(1)
                    .maybeSingle();
                if (matchedUser?.id) {
                    targetHostId = matchedUser.id;
                    hostUser = matchedUser;
                }
            }

            const propertyName = (visitor.properties as any)?.name || 'the property';

            // Gather additional target recipients explicitly configured in Omnichannel matrix (user_ids)
            const additionalUserIds = new Set<string>(rule.user_ids || []);

            // 1. In-App / Push Notification (Controlled by Omnichannel matrix)
            if (rule.channels.push) {
                if (targetHostId && rule.notify_assignee !== false) {
                    await this.send({
                        userId: String(targetHostId),
                        propertyId,
                        organizationId,
                        type: 'VISITOR_CHECKED_IN',
                        title: 'Visitor Waiting for Approval 👤',
                        message: `${visitor.name} (${visitor.coming_from || 'Guest'}) has arrived at ${propertyName} to meet you.`,
                        deepLink: `/vms/approvals?visitorId=${visitor.id}`,
                        priority: 'HIGH'
                    });
                }
                for (const uId of Array.from(additionalUserIds)) {
                    if (uId !== String(targetHostId)) {
                        await this.send({
                            userId: uId,
                            propertyId,
                            organizationId,
                            type: 'VISITOR_CHECKED_IN',
                            title: 'Visitor Waiting for Approval 👤',
                            message: `${visitor.name} (${visitor.coming_from || 'Guest'}) has arrived at ${propertyName} to meet ${visitor.whom_to_meet}.`,
                            deepLink: `/vms/approvals?visitorId=${visitor.id}`,
                            priority: 'HIGH'
                        });
                    }
                }
            }

            // 2. Email Notification (Controlled by Omnichannel matrix)
            if (rule.channels.email) {
                const targetEmails = new Set<string>(rule.custom_emails || []);
                if (hostUser?.email && rule.notify_assignee !== false) {
                    targetEmails.add(hostUser.email);
                }

                if (additionalUserIds.size > 0) {
                    const { data: explicitUsers } = await supabaseAdmin
                        .from('users')
                        .select('email')
                        .in('id', Array.from(additionalUserIds));
                    (explicitUsers || []).forEach((u: any) => { if (u?.email) targetEmails.add(u.email); });
                }

                for (const email of Array.from(targetEmails).filter(Boolean)) {
                    await EmailService.sendGenericNotificationEmail({
                        emailTo: email,
                        subject: `[Autopilot FMS] Visitor Arrival & Approval: ${visitor.name}`,
                        title: `Visitor Arrived & Waiting for Gate Approval 🏢`,
                        htmlBody: `
                            <p>A visitor has checked in at <strong>${propertyName}</strong> to meet <strong>${visitor.whom_to_meet}</strong>:</p>
                            <table style="width:100%; max-width:500px; border-collapse:collapse; margin:16px 0; font-size:14px;">
                                <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Visitor Name:</td><td style="padding:8px 0; font-weight:bold;">${visitor.name}</td></tr>
                                <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Visitor ID:</td><td style="padding:8px 0;">${visitor.visitor_id || 'N/A'}</td></tr>
                                <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Category:</td><td style="padding:8px 0;">${visitor.category || 'Guest'}</td></tr>
                                <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Coming From:</td><td style="padding:8px 0;">${visitor.coming_from || 'N/A'}</td></tr>
                                <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Check-in Time:</td><td style="padding:8px 0;">${new Date(visitor.checkin_time).toLocaleString('en-IN')}</td></tr>
                            </table>
                            <p style="margin-top:16px;">Please log in to your Autopilot Portal to approve or reject gate entry.</p>
                        `
                    }).catch(err => console.error('[NotificationService] Visitor email dispatch error:', err));
                }
            }

            // 3. Outbound AI Voice Call (Controlled by Omnichannel matrix)
            if (rule.channels.voice && hostUser?.phone && rule.notify_assignee !== false) {
                const { VoiceCallingService } = await import('./VoiceCallingService');
                await VoiceCallingService.triggerCall({
                    organizationId,
                    propertyId,
                    recipientPhone: hostUser.phone,
                    recipientUserId: String(targetHostId),
                    recipientName: hostUser.full_name,
                    eventType: 'visitor_approval_requested',
                    customTemplate: rule.voice_template,
                    voiceId: rule.voice_id,
                    speechSpeed: rule.speech_speed,
                    variables: {
                        userName: hostUser.full_name || 'Host',
                        visitorName: visitor.name,
                        comingFrom: visitor.coming_from || 'Guest',
                        propertyName,
                        whomToMeet: visitor.whom_to_meet
                    }
                }).catch(err => console.error('[NotificationService] Visitor voice call dispatch error:', err));
            }

            // 4. WhatsApp Event (Controlled by Omnichannel matrix)
            if (rule.channels.whatsapp) {
                const { WhatsAppEventProcessor } = await import('./WhatsAppEventProcessor');
                await WhatsAppEventProcessor.processEvent({
                    event_type: 'VISITOR_APPROVAL_REQUESTED',
                    payload: {
                        visitor_log_id: visitor.id,
                        property_id: propertyId,
                        organization_id: organizationId,
                        host_id: targetHostId,
                        host_name: visitor.whom_to_meet,
                        name: visitor.name,
                        coming_from: visitor.coming_from,
                        category: visitor.category,
                        checkin_time: visitor.checkin_time,
                        photo_url: visitor.photo_url
                    }
                });
            }
        } catch (err) {
            console.error('[NotificationService] afterVisitorCheckedIn error:', err);
        }
    }

    static async afterVisitorApproved(visitorId: string, propertyId: string, organizationId: string, approvedByUserId?: string | null) {
        try {
            const { data: visitor } = await supabaseAdmin
                .from('visitor_logs')
                .select('*, properties(name)')
                .eq('id', visitorId)
                .maybeSingle();

            if (!visitor) return;

            const propertyName = (visitor.properties as any)?.name || 'the property';

            const rule = await this.getOmnichannelRule(organizationId, propertyId, 'visitor_approved');
            if (!rule.enabled) {
                console.log(`[NotificationService] visitor_approved is disabled in Omnichannel matrix.`);
                return;
            }

            // 1. Resolve recipients: Contextual (requester/creator + host) + explicit user_ids
            const recipientIds = new Set<string>(rule.user_ids || []);
            const contextualEmails = new Set<string>(rule.custom_emails || []);
            const contextualPhones = new Map<string, { id: string; name: string; phone: string }>();

            const creatorId = (visitor as any).created_by || (visitor as any).user_id;
            const hostId = visitor.host_id || (visitor as any).whom_to_meet_uid;

            // Notify Requester/Creator if notify_requester !== false
            if (creatorId && rule.notify_requester !== false) {
                recipientIds.add(String(creatorId));
            }

            // Notify Host if notify_assignee is true
            if (hostId && rule.notify_assignee === true) {
                recipientIds.add(String(hostId));
            }

            // Fetch user details for all target recipients
            const directIds = Array.from(recipientIds).filter(Boolean);
            if (directIds.length > 0) {
                const { data: directUsers } = await supabaseAdmin
                    .from('users')
                    .select('id, email, full_name, phone')
                    .in('id', directIds);
                (directUsers || []).forEach((u: any) => {
                    if (u.id) recipientIds.add(String(u.id));
                    if (u.email) contextualEmails.add(u.email);
                    if (u.phone) contextualPhones.set(u.phone, { id: u.id, name: u.full_name || 'Requester', phone: u.phone });
                });
            }

            // 1. In-App / Push Notification
            if (rule.channels.push) {
                for (const userId of Array.from(recipientIds)) {
                    await this.send({
                        userId,
                        propertyId,
                        organizationId,
                        type: 'VISITOR_APPROVED',
                        title: 'Visitor Entry Approved ✅',
                        message: `Entry for ${visitor.name} meeting ${visitor.whom_to_meet} at ${propertyName} has been APPROVED.`,
                        deepLink: `/vms/admin?propertyId=${propertyId}`
                    });
                }
            }

            // 2. Email Dispatch
            if (rule.channels.email) {
                try {
                    const targetEmails = Array.from(contextualEmails).filter(Boolean);

                    for (const email of targetEmails) {
                        EmailService.sendGenericNotificationEmail({
                            emailTo: email,
                            subject: `[Autopilot FMS] Visitor Entry Approved: ${visitor.name}`,
                            title: `Visitor Entry Approved ✅`,
                            htmlBody: `
                                <p>Gate entry for visitor <strong>${visitor.name}</strong> has been <strong>APPROVED</strong> at <strong>${propertyName}</strong>.</p>
                                <table style="width:100%; max-width:500px; border-collapse:collapse; margin:16px 0; font-size:14px;">
                                    <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Visitor Name:</td><td style="padding:8px 0; font-weight:bold;">${visitor.name}</td></tr>
                                    <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Visitor ID:</td><td style="padding:8px 0;">${visitor.visitor_id || 'N/A'}</td></tr>
                                    <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Whom to Meet:</td><td style="padding:8px 0;">${visitor.whom_to_meet}</td></tr>
                                    <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Approved By:</td><td style="padding:8px 0;">${approvedByUserId || 'Host'}</td></tr>
                                </table>
                            `
                        }).catch(err => console.error('[NotificationService] Visitor approved email send error:', err));
                    }
                } catch (emailErr) {
                    console.error('[NotificationService] Visitor approved email dispatch failed:', emailErr);
                }
            }

            // 3. Outbound AI Voice Call
            if (rule.channels.voice && contextualPhones.size > 0) {
                const { VoiceCallingService } = await import('./VoiceCallingService');
                const seenPhones = new Set<string>();
                for (const target of Array.from(contextualPhones.values())) {
                    if (!target.phone || seenPhones.has(target.phone)) continue;
                    seenPhones.add(target.phone);

                    await VoiceCallingService.triggerCall({
                        organizationId,
                        propertyId,
                        recipientPhone: target.phone,
                        recipientUserId: target.id,
                        recipientName: target.name,
                        eventType: 'visitor_approved',
                        customTemplate: rule.voice_template,
                        voiceId: rule.voice_id,
                        speechSpeed: rule.speech_speed,
                        variables: {
                            userName: target.name || 'User',
                            visitorName: visitor.name,
                            whomToMeet: visitor.whom_to_meet,
                            propertyName,
                            approvedBy: approvedByUserId || 'Host'
                        }
                    }).catch(err => console.error('[NotificationService] Visitor approved voice call error:', err));
                }
            }

            // 4. WhatsApp Event
            if (rule.channels.whatsapp) {
                const { WhatsAppEventProcessor } = await import('./WhatsAppEventProcessor');
                const primaryRequester = creatorId || null;

                await WhatsAppEventProcessor.processEvent({
                    event_type: 'VISITOR_APPROVED',
                    payload: {
                        visitor_log_id: visitor.id,
                        property_id: propertyId,
                        organization_id: organizationId,
                        name: visitor.name,
                        whom_to_meet: visitor.whom_to_meet,
                        approved_by_name: approvedByUserId || 'Host',
                        requested_by: primaryRequester
                    }
                });
            }
        } catch (err) {
            console.error('[NotificationService] afterVisitorApproved error:', err);
        }
    }

    static async afterVisitorRejected(visitorId: string, propertyId: string, organizationId: string, rejectedByUserId?: string | null) {
        try {
            const { data: visitor } = await supabaseAdmin
                .from('visitor_logs')
                .select('*, properties(name)')
                .eq('id', visitorId)
                .maybeSingle();

            if (!visitor) return;

            const propertyName = (visitor.properties as any)?.name || 'the property';

            const rule = await this.getOmnichannelRule(organizationId, propertyId, 'visitor_rejected');
            if (!rule.enabled) {
                console.log(`[NotificationService] visitor_rejected is disabled in Omnichannel matrix.`);
                return;
            }

            // 1. Resolve recipients: Contextual (requester/creator + host) + explicit user_ids
            const recipientIds = new Set<string>(rule.user_ids || []);
            const contextualEmails = new Set<string>(rule.custom_emails || []);
            const contextualPhones = new Map<string, { id: string; name: string; phone: string }>();

            const creatorId = (visitor as any).created_by || (visitor as any).user_id;
            const hostId = visitor.host_id || (visitor as any).whom_to_meet_uid;

            // Notify Requester/Creator if notify_requester !== false
            if (creatorId && rule.notify_requester !== false) {
                recipientIds.add(String(creatorId));
            }

            // Notify Host if notify_assignee is true
            if (hostId && rule.notify_assignee === true) {
                recipientIds.add(String(hostId));
            }

            // Fetch user details for all target recipients
            const directIds = Array.from(recipientIds).filter(Boolean);
            if (directIds.length > 0) {
                const { data: directUsers } = await supabaseAdmin
                    .from('users')
                    .select('id, email, full_name, phone')
                    .in('id', directIds);
                (directUsers || []).forEach((u: any) => {
                    if (u.id) recipientIds.add(String(u.id));
                    if (u.email) contextualEmails.add(u.email);
                    if (u.phone) contextualPhones.set(u.phone, { id: u.id, name: u.full_name || 'Requester', phone: u.phone });
                });
            }

            // 1. In-App / Push Notification
            if (rule.channels.push) {
                for (const userId of Array.from(recipientIds)) {
                    await this.send({
                        userId,
                        propertyId,
                        organizationId,
                        type: 'VISITOR_REJECTED',
                        title: 'Visitor Entry Rejected ❌',
                        message: `Entry for ${visitor.name} meeting ${visitor.whom_to_meet} at ${propertyName} has been REJECTED.`,
                        deepLink: `/vms/admin?propertyId=${propertyId}`
                    });
                }
            }

            // 2. Email Dispatch
            if (rule.channels.email) {
                try {
                    const targetEmails = Array.from(contextualEmails).filter(Boolean);

                    for (const email of targetEmails) {
                        EmailService.sendGenericNotificationEmail({
                            emailTo: email,
                            subject: `[Autopilot FMS] Visitor Entry Rejected: ${visitor.name}`,
                            title: `Visitor Entry Rejected ❌`,
                            htmlBody: `
                                <p>Gate entry for visitor <strong>${visitor.name}</strong> has been <strong>REJECTED</strong> at <strong>${propertyName}</strong>.</p>
                                <table style="width:100%; max-width:500px; border-collapse:collapse; margin:16px 0; font-size:14px;">
                                    <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Visitor Name:</td><td style="padding:8px 0; font-weight:bold;">${visitor.name}</td></tr>
                                    <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Visitor ID:</td><td style="padding:8px 0;">${visitor.visitor_id || 'N/A'}</td></tr>
                                    <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Whom to Meet:</td><td style="padding:8px 0;">${visitor.whom_to_meet}</td></tr>
                                    <tr style="border-bottom:1px solid #eee;"><td style="padding:8px 0; font-weight:bold; color:#555;">Rejected By:</td><td style="padding:8px 0;">${rejectedByUserId || 'Host'}</td></tr>
                                </table>
                            `
                        }).catch(err => console.error('[NotificationService] Visitor rejected email send error:', err));
                    }
                } catch (emailErr) {
                    console.error('[NotificationService] Visitor rejected email dispatch failed:', emailErr);
                }
            }

            // 3. Outbound AI Voice Call
            if (rule.channels.voice && contextualPhones.size > 0) {
                const { VoiceCallingService } = await import('./VoiceCallingService');
                const seenPhones = new Set<string>();
                for (const target of Array.from(contextualPhones.values())) {
                    if (!target.phone || seenPhones.has(target.phone)) continue;
                    seenPhones.add(target.phone);

                    await VoiceCallingService.triggerCall({
                        organizationId,
                        propertyId,
                        recipientPhone: target.phone,
                        recipientUserId: target.id,
                        recipientName: target.name,
                        eventType: 'visitor_rejected',
                        customTemplate: rule.voice_template,
                        voiceId: rule.voice_id,
                        speechSpeed: rule.speech_speed,
                        variables: {
                            userName: target.name || 'User',
                            visitorName: visitor.name,
                            whomToMeet: visitor.whom_to_meet,
                            propertyName,
                            rejectedBy: rejectedByUserId || 'Host'
                        }
                    }).catch(err => console.error('[NotificationService] Visitor rejected voice call error:', err));
                }
            }

            // 4. WhatsApp Event
            if (rule.channels.whatsapp) {
                const { WhatsAppEventProcessor } = await import('./WhatsAppEventProcessor');
                const primaryRequester = creatorId || visitor.host_id || Array.from(recipientIds)[0];

                await WhatsAppEventProcessor.processEvent({
                    event_type: 'VISITOR_REJECTED',
                    payload: {
                        visitor_log_id: visitor.id,
                        property_id: propertyId,
                        organization_id: organizationId,
                        name: visitor.name,
                        whom_to_meet: visitor.whom_to_meet,
                        rejected_by_name: rejectedByUserId || 'Host',
                        requested_by: primaryRequester
                    }
                });
            }
        } catch (err) {
            console.error('[NotificationService] afterVisitorRejected error:', err);
        }
    }

    /**
     * Triggered after a Property Admin submits monthly requisition feedback.
     * Dispatches notifications to selected recipients from Omnichannel UI across:
     * 1. Email (HTML evaluation report & ratings)
     * 2. Push / In-App Notifications
     * 3. WhatsApp (Meta approved template with fallback message)
     * 4. AI Voice Call (Outbound audio alerts)
     */
    static async afterMonthlyFeedbackSubmitted(feedbackId: string) {
        try {
            const { data: fb, error } = await supabaseAdmin
                .from('monthly_requisition_feedback')
                .select('*, properties(name, organization_id), submitter:users!submitted_by(full_name, email, phone)')
                .eq('id', feedbackId)
                .single();

            if (error || !fb) {
                console.error('[NotificationService] afterMonthlyFeedbackSubmitted feedback record not found:', error);
                return;
            }

            const featureKey = 'monthly_requisition_feedback_submitted';

            const monthNames = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
            const monthShortNames = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const monthStr = `${monthNames[fb.month] || fb.month} ${fb.year}`;
            const propertyName = (fb.properties as any)?.name || 'Property';
            const submitterName = (fb.submitter as any)?.full_name || 'Property Admin';
            const organizationId = fb.organization_id || (fb.properties as any)?.organization_id;

            const remarksText = fb.remarks ? `\n\n💬 *Remarks:* ${fb.remarks}` : '';

            // 1. Resolve WhatsApp recipients dynamically via Omnichannel Notification Matrix
            const { WhatsAppRecipientResolver } = await import('./WhatsAppRecipientResolver');
            const waResult = await WhatsAppRecipientResolver.resolveRecipients({
                organizationId,
                propertyId: fb.property_id,
                featureKey,
                contextualUserIds: [fb.submitted_by]
            });

            // 2. Resolve Email recipients dynamically via Omnichannel Notification Matrix
            const { EmailRecipientResolver } = await import('./EmailRecipientResolver');
            const emailResult = await EmailRecipientResolver.resolveRecipients({
                organizationId,
                propertyId: fb.property_id,
                featureKey,
                contextualEmails: [(fb.submitter as any)?.email].filter(Boolean)
            });

            const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://autopilotoffices.com').replace(/\/$/, '');
            const feedbackUrl = `${APP_URL}/procurement?tab=feedback&id=${fb.id}`;

            // --- CHANNEL 1: WhatsApp Dispatch ---
            if (waResult.enabled && waResult.users.length > 0) {
                const waMessage = [
                    `📋 *Monthly Requisition Feedback Submitted*`,
                    ``,
                    `🏢 *Property:* ${propertyName}`,
                    `📅 *Month:* ${monthStr}`,
                    `👤 *Submitted By:* ${submitterName}`,
                    `🕒 *Time:* ${new Date(fb.created_at).toLocaleString('en-IN')}`,
                    ``,
                    `📊 *Ratings Summary:*`,
                    `• HK & Materials: ${fb.hk_received_as_approved === 'Yes' ? 'Approved' : 'Mismatch'} (${fb.hk_material_quality} Quality)`,
                    `• Manpower: ${fb.manpower_quality_satisfaction} (Reliever On Time: ${fb.manpower_reliever_on_time})`,
                    `• AMC Vendors: Services ${fb.amc_services_on_schedule === 'Yes' ? 'On Schedule' : 'Delayed'}`,
                    remarksText,
                    ``,
                    `View report in app:`,
                    `🔗 ${feedbackUrl}`
                ].join('\n');

                const templateName = 'monthly_requisition_feedback_submitted_v1';

                for (const u of waResult.users) {
                    if (u.phone) {
                        const templateParams = [
                            u.name || 'Manager',
                            propertyName,
                            monthShortNames[fb.month] || String(fb.month),
                            String(fb.year),
                            submitterName,
                            `${fb.hk_received_as_approved === 'Yes' ? 'Approved' : 'Mismatch'} (${fb.hk_material_quality})`,
                            `${fb.manpower_quality_satisfaction} (Reliever: ${fb.manpower_reliever_on_time})`,
                            `Report: ${fb.amc_service_report_on_time} | Service: ${fb.amc_services_on_schedule}`
                        ];

                        WhatsAppService.send(u.phone, {
                            message: waMessage,
                            templateName,
                            templateParams,
                            deepLink: `/procurement?tab=feedback`
                        });
                    }
                }
            }

            // --- CHANNEL 2: Email Dispatch ---
            if (emailResult.enabled && emailResult.emails.length > 0) {
                const subject = `📋 [Autopilot] Monthly Requisition Feedback Submitted: ${propertyName} (${monthStr})`;

                const remarksHtml = fb.remarks
                    ? `<p style="font-size:13px; color:#4b5563; margin-top:12px; font-style:italic;"><strong>💬 Submitter Remarks:</strong> "${fb.remarks}"</p>`
                    : '';

                const htmlBody = `
                    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1f2937; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
                        <div style="background-color: #2563eb; padding: 20px; text-align: center; color: #ffffff;">
                            <h2 style="margin: 0; font-size: 20px;">📋 Monthly Requisition Evaluation Submitted</h2>
                            <p style="margin: 4px 0 0 0; opacity: 0.9; font-size: 14px;">${propertyName} &bull; ${monthStr}</p>
                        </div>
                        <div style="padding: 24px;">
                            <p style="margin-top: 0;">Hello,</p>
                            <p>Monthly requisition feedback has been submitted by <strong>${submitterName}</strong> for <strong>${propertyName}</strong>.</p>

                            <h3 style="font-size: 15px; color: #111827; border-bottom: 1px solid #e5e7eb; padding-bottom: 8px; margin-top: 20px;">Evaluation Breakdown</h3>
                            <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin: 12px 0;">
                                <tr style="border-bottom: 1px solid #f3f4f6;">
                                    <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">HK & Tissue Requisition:</td>
                                    <td style="padding: 8px 0; font-weight: 600;">Received: ${fb.hk_received_as_approved} | Quality: <span style="color: ${fb.hk_material_quality === 'Low' ? '#dc2626' : '#16a34a'};">${fb.hk_material_quality}</span></td>
                                </tr>
                                <tr style="border-bottom: 1px solid #f3f4f6;">
                                    <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">Manpower Services:</td>
                                    <td style="padding: 8px 0; font-weight: 600;">Satisfaction: <span style="color: ${fb.manpower_quality_satisfaction === 'Poor' ? '#dc2626' : '#16a34a'};">${fb.manpower_quality_satisfaction}</span> | Reliever On-Time: ${fb.manpower_reliever_on_time}</td>
                                </tr>
                                <tr style="border-bottom: 1px solid #f3f4f6;">
                                    <td style="padding: 8px 0; color: #6b7280; font-weight: bold;">AMC Vendor Compliance:</td>
                                    <td style="padding: 8px 0; font-weight: 600;">Report On-Time: ${fb.amc_service_report_on_time} | Service On-Schedule: ${fb.amc_services_on_schedule}</td>
                                </tr>
                            </table>

                            ${remarksHtml}

                            <div style="margin-top: 28px; text-align: center;">
                                <a href="${feedbackUrl}" style="background-color: #2563eb; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 14px; display: inline-block;">Open Feedback Dashboard</a>
                            </div>
                        </div>
                    </div>
                `;

                for (const email of emailResult.emails) {
                    await EmailService.sendGenericNotificationEmail({
                        emailTo: email,
                        subject,
                        title: 'Monthly Requisition Feedback Submitted 📋',
                        htmlBody
                    }).catch(err => console.error('[NotificationService] Feedback email send error:', err));
                }
            }

            // --- CHANNEL 3: In-App / Push Notification Dispatch ---
            const targetUserIds = Array.from(new Set([
                ...(waResult.users || []).map(u => u.id),
                fb.submitted_by
            ])).filter(Boolean);

            if (targetUserIds.length > 0) {
                await this.sendToMany(targetUserIds, {
                    propertyId: fb.property_id,
                    organizationId,
                    type: 'MONTHLY_FEEDBACK_SUBMITTED',
                    title: `Monthly Requisition Feedback Submitted 📋`,
                    message: `Monthly requisition feedback for ${propertyName} (${monthStr}) submitted by ${submitterName}.`,
                    deepLink: `/procurement?tab=feedback&id=${fb.id}`
                });
            }

            // --- CHANNEL 4: AI Voice Call Dispatch ---
            const voiceUsers = (waResult.users || []).filter(u => u.phone);
            if (voiceUsers.length > 0) {
                const { VoiceCallingService } = await import('./VoiceCallingService');
                for (const u of voiceUsers) {
                    VoiceCallingService.triggerCall({
                        organizationId,
                        propertyId: fb.property_id,
                        recipientPhone: u.phone,
                        recipientUserId: u.id,
                        recipientName: u.name || submitterName,
                        eventType: featureKey,
                        variables: {
                            userName: u.name || 'Manager',
                            propertyName,
                            month: monthStr,
                            submitterName
                        }
                    }).catch(err => console.error('[NotificationService] Feedback voice call error for user:', u.id, err));
                }
            }
        } catch (err) {
            console.error('[NotificationService] afterMonthlyFeedbackSubmitted error:', err);
        }
    }

    // ============================================================================
    // HR Tickets & Grievances Notification Methods
    // ============================================================================
    // Resolves every user who owns an HR ticket at a given escalation level.
    // hr_tickets.assigned_to_user_id holds only the primary handler, so the HR Admin Config
    // step assignee roster is read here and all of them are notified, not just the first one.
    private static async resolveHrLevelRecipients(ticket: any, level: number): Promise<string[]> {
        const recipients = new Set<string>();
        if (ticket.assigned_to_user_id) recipients.add(ticket.assigned_to_user_id);

        try {
            const { data: orgSettings } = await supabaseAdmin
                .from('organization_settings')
                .select('hr_escalation_config, notification_matrix')
                .eq('organization_id', ticket.organization_id)
                .maybeSingle();

            const configObj = (orgSettings as any)?.notification_matrix?.hr_escalation_config
                || (orgSettings as any)?.hr_escalation_config
                || {};
            // Property-aware: Grievance / HR Query use the ticket property's people when a rule exists
            const levelAssignees = getTicketLevelAssigneeIds(configObj, ticket, level);
            if (levelAssignees.length === 0) {
                return Array.from(recipients);
            }

            const filterOr = levelAssignees.map((cid: string) => `id.eq.${cid},user_id.eq.${cid}`).join(',');
            const { data: profiles } = await supabaseAdmin
                .from('employee_profiles')
                .select('id, user_id')
                .or(filterOr);

            (profiles || []).forEach((prof: any) => {
                if (prof.user_id) recipients.add(prof.user_id);
            });
        } catch (err) {
            console.error('[NotificationService] resolveHrLevelRecipients error:', err);
        }

        // The submitter is never notified as a handler of their own ticket
        if (ticket.raised_by_user_id) recipients.delete(ticket.raised_by_user_id);

        return Array.from(recipients);
    }

    static async afterHrTicketCreated(ticketId: string) {
        try {
            const { data: ticket, error } = await supabaseAdmin
                .from('hr_tickets')
                .select('*, category:hr_ticket_categories(*), raised_by:users!raised_by_user_id(id, full_name, email, phone), assigned_to:users!assigned_to_user_id(id, full_name, email, phone)')
                .eq('id', ticketId)
                .maybeSingle();

            if (error || !ticket) return;

            const categoryName = ticket.category?.category_name || ticket.ticket_type?.replace(/_/g, ' ') || 'Grievance';
            const submitterName = ticket.is_anonymous ? 'Anonymous Employee' : (ticket.employee_snapshot?.name || ticket.raised_by?.full_name || 'Employee');
            const assigneeName = ticket.assigned_to?.full_name || ticket.assigned_to?.email || `Level ${ticket.current_level} Authority`;

            // 1. Send Omnichannel Notification to Submitter
            if (ticket.raised_by_user_id) {
                await this.send({
                    userId: ticket.raised_by_user_id,
                    organizationId: ticket.organization_id,
                    type: 'HR_TICKET_CREATED',
                    title: `HR Ticket #${ticket.ticket_number} Submitted`,
                    message: `Your HR request "${ticket.subject}" (${categoryName}) has been successfully submitted and assigned to ${assigneeName} for Level ${ticket.current_level} review.`,
                    deepLink: `/hr-tickets?tab=tickets&id=${ticket.id}`
                });
            }

            // 2. Send Omnichannel Notification to EVERY handler configured at this level
            const levelRecipients = await this.resolveHrLevelRecipients(ticket, ticket.current_level || 1);
            for (const recipientId of levelRecipients) {
                await this.send({
                    userId: recipientId,
                    organizationId: ticket.organization_id,
                    type: 'HR_TICKET_ASSIGNED',
                    title: `New HR Ticket Assigned #${ticket.ticket_number}`,
                    message: `New HR request "${ticket.subject}" assigned to you for Level ${ticket.current_level} review. Submitter: ${submitterName}, Priority: ${ticket.priority?.toUpperCase()}.`,
                    deepLink: `/hr-tickets?tab=tickets&id=${ticket.id}`
                });
            }

            // Note: WhatsApp & Email dispatch are handled asynchronously via PostgreSQL database trigger
            // (trg_hr_tickets_outbox -> public.event_outbox -> webhook/sweep-outbox -> WhatsAppEventProcessor)
        } catch (err) {
            console.error('[NotificationService] afterHrTicketCreated error:', err);
        }
    }

    static async afterHrTicketEscalated(ticketId: string, fromLevel: number, toLevel: number, isSlaBreach: boolean = false, actorUserId?: string | null) {
        try {
            const { data: ticket } = await supabaseAdmin
                .from('hr_tickets')
                .select('*, category:hr_ticket_categories(*), raised_by:users!raised_by_user_id(id, full_name, email, phone), assigned_to:users!assigned_to_user_id(id, full_name, email, phone)')
                .eq('id', ticketId)
                .maybeSingle();

            if (!ticket) return;

            const submitterName = ticket.is_anonymous ? 'Anonymous Employee' : (ticket.employee_snapshot?.name || ticket.raised_by?.full_name || 'Employee');
            const newAssigneeName = ticket.assigned_to?.full_name || ticket.assigned_to?.email || `Level ${toLevel} Authority`;
            const reason = isSlaBreach ? 'due to SLA timeout' : 'by handler escalation';

            // 1. Notify EVERY level owner configured at the new level, not only the primary assignee
            const newLevelRecipients = await this.resolveHrLevelRecipients(ticket, toLevel);
            for (const recipientId of newLevelRecipients) {
                await this.send({
                    userId: recipientId,
                    organizationId: ticket.organization_id,
                    type: 'HR_TICKET_ESCALATED',
                    title: `⚠️ HR Ticket Escalated to Level ${toLevel} #${ticket.ticket_number}`,
                    message: `HR Ticket "${ticket.subject}" has been ESCALATED to Level ${toLevel} (${newAssigneeName}) ${reason}. Submitter: ${submitterName}.`,
                    deepLink: `/hr-tickets?tab=tickets&id=${ticket.id}`
                });
            }

            // 2. Notify Submitter of Progress/Escalation
            if (ticket.raised_by_user_id) {
                await this.send({
                    userId: ticket.raised_by_user_id,
                    organizationId: ticket.organization_id,
                    type: 'HR_TICKET_ESCALATED',
                    title: `HR Ticket #${ticket.ticket_number} Escalated to Level ${toLevel}`,
                    message: `Your HR request "${ticket.subject}" has been escalated to Level ${toLevel} for higher-level review by ${newAssigneeName}.`,
                    deepLink: `/hr-tickets?tab=tickets&id=${ticket.id}`
                });
            }

            // Note: WhatsApp Escalation dispatch is handled asynchronously via PostgreSQL database trigger
            // (trg_hr_tickets_outbox -> public.event_outbox -> webhook/sweep-outbox -> WhatsAppEventProcessor)
        } catch (err) {
            console.error('[NotificationService] afterHrTicketEscalated error:', err);
        }
    }

    static async afterHrTicketStatusUpdated(ticketId: string, oldStatus: string, newStatus: string, actorUserId?: string | null) {
        try {
            const { data: ticket } = await supabaseAdmin
                .from('hr_tickets')
                .select('*, resolved_by:users!resolved_by_user_id(id, full_name, email)')
                .eq('id', ticketId)
                .maybeSingle();

            if (!ticket) return;

            const isPendingAck = newStatus === 'pending_acknowledgement' || newStatus === 'resolved';
            const isClosed = newStatus === 'closed';
            const resolverName = ticket.resolved_by?.full_name || 'HR Handler';

            if (ticket.raised_by_user_id) {
                let notifTitle = `HR Ticket #${ticket.ticket_number} Status Updated`;
                let notifMessage = `Status changed to ${newStatus.toUpperCase().replace(/_/g, ' ')}.`;

                if (isPendingAck) {
                    notifTitle = `✅ HR Ticket #${ticket.ticket_number} Resolved — Please Acknowledge`;
                    notifMessage = `Your HR request "${ticket.subject}" has been marked RESOLVED at Level ${ticket.current_level} by ${resolverName}.${ticket.resolution_note ? ` Note: "${ticket.resolution_note}".` : ''} Please review and confirm acknowledgment.`;
                } else if (isClosed) {
                    notifTitle = `✅ HR Ticket #${ticket.ticket_number} Closed`;
                    notifMessage = `Your HR request "${ticket.subject}" has been confirmed and closed.`;
                }

                await this.send({
                    userId: ticket.raised_by_user_id,
                    organizationId: ticket.organization_id,
                    type: isPendingAck ? 'HR_TICKET_RESOLVED' : isClosed ? 'HR_TICKET_ACKNOWLEDGED' : 'HR_TICKET_STATUS_UPDATED',
                    title: notifTitle,
                    message: notifMessage,
                    deepLink: `/hr-tickets?tab=tickets&id=${ticket.id}`
                });
            }

            // Note: WhatsApp & Email resolution dispatch are handled asynchronously via PostgreSQL database trigger
            // (trg_hr_tickets_outbox -> public.event_outbox -> webhook/sweep-outbox -> WhatsAppEventProcessor)
        } catch (err) {
            console.error('[NotificationService] afterHrTicketStatusUpdated error:', err);
        }
    }

    static async afterHrTicketCommentAdded(commentId: string) {
        try {
            const { data: comment } = await supabaseAdmin
                .from('hr_ticket_comments')
                .select('*, ticket:hr_tickets(*)')
                .eq('id', commentId)
                .maybeSingle();

            if (!comment || !comment.ticket) return;

            const ticket = comment.ticket;
            const orgId = ticket.organization_id;
            const deepLink = orgId ? `/${orgId}/hr-tickets?ticketId=${ticket.id}` : `/hr-tickets?ticketId=${ticket.id}`;
            const snippet = comment.content.substring(0, 75) + (comment.content.length > 75 ? '...' : '');

            // 1. If INTERNAL NOTE: notify the assigned handler + HR authorities in the organization
            // Strictly exclude internal notes from external WhatsApp / Email channels
            if (comment.is_internal) {
                const recipients = new Set<string>();
                const levelOwners = await this.resolveHrLevelRecipients(ticket, ticket.current_level || 1);
                levelOwners.forEach(uid => {
                    if (uid !== comment.sender_user_id) recipients.add(uid);
                });

                if (orgId) {
                    const { data: hrMembers } = await supabaseAdmin
                        .from('organization_memberships')
                        .select('user_id, org_role')
                        .eq('organization_id', orgId)
                        .in('org_role', ['hr', 'hr_head', 'hr_manager', 'org_admin', 'org_super_admin']);

                    (hrMembers || []).forEach(m => {
                        if (m.user_id && m.user_id !== comment.sender_user_id) {
                            recipients.add(m.user_id);
                        }
                    });
                }

                for (const recipientId of Array.from(recipients)) {
                    await this.send({
                        userId: recipientId,
                        organizationId: orgId,
                        ticketId: ticket.id,
                        type: 'HR_TICKET_INTERNAL_NOTE',
                        title: `🔒 Internal Note: Ticket #${ticket.ticket_number}`,
                        message: `${comment.sender_name || 'HR Handler'}: "${snippet}"`,
                        deepLink
                    });
                }
                return;
            }

            // 2. If PUBLIC REPLY / COMMENT
            const isSenderSubmitter = comment.sender_user_id === ticket.raised_by_user_id;

            if (isSenderSubmitter) {
                // Submitter replied -> notify every handler at the current level and HR authorities
                const recipients = new Set<string>();
                const levelOwners = await this.resolveHrLevelRecipients(ticket, ticket.current_level || 1);
                levelOwners.forEach(uid => {
                    if (uid !== comment.sender_user_id) recipients.add(uid);
                });
                if ((ticket.current_level >= 2 || !ticket.assigned_to_user_id) && orgId) {
                    const { data: hrMembers } = await supabaseAdmin
                        .from('organization_memberships')
                        .select('user_id')
                        .eq('organization_id', orgId)
                        .in('org_role', ['hr', 'hr_head', 'hr_manager']);

                    (hrMembers || []).forEach(m => {
                        if (m.user_id && m.user_id !== comment.sender_user_id) {
                            recipients.add(m.user_id);
                        }
                    });
                }

                for (const recipientId of Array.from(recipients)) {
                    await this.send({
                        userId: recipientId,
                        organizationId: orgId,
                        ticketId: ticket.id,
                        type: 'HR_TICKET_COMMENT_ADDED',
                        title: `💬 New Reply on #${ticket.ticket_number}`,
                        message: `${comment.sender_name || 'Employee'}: "${snippet}"`,
                        deepLink
                    });
                }
            } else {
                // Support / Handler replied -> notify the submitter
                if (ticket.raised_by_user_id && ticket.raised_by_user_id !== comment.sender_user_id) {
                    await this.send({
                        userId: ticket.raised_by_user_id,
                        organizationId: orgId,
                        ticketId: ticket.id,
                        type: 'HR_TICKET_COMMENT_ADDED',
                        title: `💬 Reply from HR on #${ticket.ticket_number}`,
                        message: `${comment.sender_name || 'HR Team'}: "${snippet}"`,
                        deepLink
                    });
                }
            }

            // Note: WhatsApp dispatch for comments is handled asynchronously via PostgreSQL database trigger
            // (trg_hr_ticket_discussion_outbox -> public.event_outbox -> webhook/sweep-outbox -> WhatsAppEventProcessor)
        } catch (err) {
            console.error('[NotificationService] afterHrTicketCommentAdded error:', err);
        }
    }

    static async afterHrTicketCreatedForReportee(ticketId: string, managerUserId: string) {
        try {
            const { data: ticket } = await supabaseAdmin
                .from('hr_tickets')
                .select('*, assigned_to:users!assigned_to_user_id(full_name)')
                .eq('id', ticketId)
                .maybeSingle();

            if (!ticket || !managerUserId) return;

            const assigneeName = ticket.assigned_to?.full_name || 'Reportee';
            await this.send({
                userId: managerUserId,
                organizationId: ticket.organization_id,
                type: 'HR_TICKET_REPORTEE_ASSIGNED',
                title: `Department Alert: Ticket Assigned to Reportee #${ticket.ticket_number}`,
                message: `Ticket "${ticket.subject}" has been assigned to your department reportee ${assigneeName}.`,
                deepLink: `/hr-tickets?tab=tickets&id=${ticket.id}`
            });

            // Push event into event_outbox so recipients and platforms are resolved exclusively via Omnichannel matrix
            await supabaseAdmin.from('event_outbox').insert({
                event_type: 'HR_TICKET_REPORTEE_ALERT',
                entity_id: ticket.id,
                payload: {
                    ...ticket,
                    manager_user_id: managerUserId,
                    reportee_name: assigneeName
                }
            });
        } catch (err) {
            console.error('[NotificationService] afterHrTicketCreatedForReportee error:', err);
        }
    }

    static async afterHrTicketAcknowledged(ticketId: string) {
        try {
            const { data: ticket } = await supabaseAdmin
                .from('hr_tickets')
                .select('*, submitter:users!raised_by_user_id(full_name)')
                .eq('id', ticketId)
                .maybeSingle();

            if (!ticket) return;

            const submitterName = ticket.employee_snapshot?.name || ticket.submitter?.full_name || 'Employee';
            const recipientId = ticket.assigned_to_user_id;

            if (recipientId) {
                await this.send({
                    userId: recipientId,
                    organizationId: ticket.organization_id,
                    type: 'HR_TICKET_ACKNOWLEDGED',
                    title: `🎉 Ticket Closed & Acknowledged #${ticket.ticket_number}`,
                    message: `${submitterName} reviewed and acknowledged resolution for "${ticket.subject}". Status is now CLOSED.`,
                    deepLink: `/hr-tickets?tab=tickets&id=${ticket.id}`
                });
            }

            // Note: WhatsApp & Email dispatch are handled asynchronously via PostgreSQL database trigger
            // (trg_hr_tickets_outbox -> public.event_outbox -> webhook/sweep-outbox -> WhatsAppEventProcessor)
        } catch (err) {
            console.error('[NotificationService] afterHrTicketAcknowledged error:', err);
        }
    }
}



