/**
 * VMS messages to visitors and hosts.
 *
 * WhatsApp goes through WhatsAppQueueService (whatsapp_queue + its retry cron), so a
 * failed send is retried and never rolls back a visit or invitation. Email is a
 * best-effort direct send. A message that cannot be sent is logged, never thrown.
 *
 * Template campaigns (create in AiSensy; see docs/vms/VMS_SECURITY_AND_PRIVACY.md §1.2).
 * Env names only — if a name is not set, that WhatsApp message is skipped:
 *   VMS_INVITE_WA_CAMPAIGN   params: visitor, host, property, date, time, link
 *   VMS_PASS_WA_CAMPAIGN     params: visitor, property, date, link
 *   VMS_UPDATE_WA_CAMPAIGN   params: visitor, property, date, status, note
 *   VMS_HOST_ARRIVED_WA_CAMPAIGN  params: host, visitor, company, property, time
 */
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { WhatsAppQueueService } from '@/backend/services/WhatsAppQueueService';
import { EmailService } from '@/backend/services/EmailService';
import { escapeHtml } from './otp';

export function appBaseUrl(): string {
    return (process.env.NEXT_PUBLIC_APP_URL || process.env.NEXT_PUBLIC_SITE_URL || process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

const fmtDate = (d: string) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const fmtTime = (iso: string | null | undefined) => iso
    ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })
    : 'any time';

async function whatsapp(args: { campaignEnv: string; phone: string | null; params: string[]; message: string; eventType: string; organizationId: string; propertyId: string; entityId: string }) {
    const campaign = process.env[args.campaignEnv];
    if (!campaign || !args.phone) return false;
    try {
        await WhatsAppQueueService.enqueue({
            userIds: [],
            customPhones: [args.phone],
            message: args.message,
            eventType: args.eventType,
            organizationId: args.organizationId,
            propertyId: args.propertyId,
            templateName: campaign,
            templateParams: args.params,
            entityId: args.entityId,
        });
        return true;
    } catch (e) {
        console.warn(`[vms] WhatsApp ${args.eventType} not queued:`, e instanceof Error ? e.message : e);
        return false;
    }
}

async function email(to: string | null | undefined, subject: string, title: string, bodyHtml: string) {
    if (!to) return false;
    try {
        return !!(await EmailService.sendEmail({
            to, subject,
            html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#111"><h2 style="font-size:18px">${escapeHtml(title)}</h2>${bodyHtml}</div>`,
        }));
    } catch (e) {
        console.warn('[vms] email not sent:', e instanceof Error ? e.message : e);
        return false;
    }
}

export interface InviteMessage {
    invitationId: string;
    organizationId: string;
    propertyId: string;
    propertyName: string;
    visitorName: string;
    mobile: string;
    email: string | null;
    hostName: string;
    visitDate: string;
    expectedArrivalAt: string | null;
}

export async function sendInvitation(m: InviteMessage & { registerUrl: string }) {
    const date = fmtDate(m.visitDate);
    const time = fmtTime(m.expectedArrivalAt);
    const wa = await whatsapp({
        campaignEnv: 'VMS_INVITE_WA_CAMPAIGN', phone: m.mobile, eventType: 'VMS_INVITATION_CREATED',
        organizationId: m.organizationId, propertyId: m.propertyId, entityId: m.invitationId,
        params: [m.visitorName, m.hostName, m.propertyName, date, time, m.registerUrl],
        message: `${m.hostName} invited you to ${m.propertyName} on ${date}. Register: ${m.registerUrl}`,
    });
    const em = await email(m.email, `Your visit to ${m.propertyName} on ${date}`, `You're invited to ${m.propertyName}`,
        `<p>Hi ${escapeHtml(m.visitorName)},</p><p>${escapeHtml(m.hostName)} has invited you to <b>${escapeHtml(m.propertyName)}</b> on <b>${date}</b> at ${time}.</p>
         <p>Please complete your registration before you arrive:</p>
         <p><a href="${m.registerUrl}" style="display:inline-block;background:#0f766e;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">Register for my visit</a></p>
         <p style="color:#666;font-size:12px">This link is personal. Do not forward it.</p>`);
    return { whatsapp: wa, email: em };
}

export async function sendPass(m: InviteMessage & { passUrl: string }) {
    const date = fmtDate(m.visitDate);
    const wa = await whatsapp({
        campaignEnv: 'VMS_PASS_WA_CAMPAIGN', phone: m.mobile, eventType: 'VMS_PASS_ISSUED',
        organizationId: m.organizationId, propertyId: m.propertyId, entityId: m.invitationId,
        params: [m.visitorName, m.propertyName, date, m.passUrl],
        message: `Your visit to ${m.propertyName} on ${date} is confirmed. Pass: ${m.passUrl}`,
    });
    const em = await email(m.email, `Your visitor pass for ${m.propertyName}`, 'Your visit is confirmed',
        `<p>Hi ${escapeHtml(m.visitorName)},</p><p>Your visit to <b>${escapeHtml(m.propertyName)}</b> on <b>${date}</b> is confirmed.</p>
         <p>Show this pass at reception:</p><p><a href="${m.passUrl}" style="display:inline-block;background:#0f766e;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">Open my visitor pass</a></p>`);
    return { whatsapp: wa, email: em };
}

export async function sendVisitUpdate(m: InviteMessage & { status: 'rejected' | 'cancelled' | 'rescheduled'; note: string }) {
    const date = fmtDate(m.visitDate);
    const wa = await whatsapp({
        campaignEnv: 'VMS_UPDATE_WA_CAMPAIGN', phone: m.mobile, eventType: 'VMS_VISIT_UPDATE',
        organizationId: m.organizationId, propertyId: m.propertyId, entityId: m.invitationId,
        params: [m.visitorName, m.propertyName, date, m.status, m.note || '-'],
        message: `Your visit to ${m.propertyName} on ${date} has been ${m.status}. ${m.note}`,
    });
    const em = await email(m.email, `Your visit to ${m.propertyName} has been ${m.status}`, `Visit ${m.status}`,
        `<p>Hi ${escapeHtml(m.visitorName)},</p><p>Your visit to <b>${escapeHtml(m.propertyName)}</b> on <b>${date}</b> has been <b>${m.status}</b>.</p>${m.note ? `<p>${escapeHtml(m.note)}</p>` : ''}`);
    return { whatsapp: wa, email: em };
}

/** Tell the host their visitor is in (for visits that needed no approval). */
export async function notifyHostArrived(args: {
    visitId: string;
    hostId: string | null;
    organizationId: string;
    propertyId: string;
    propertyName: string;
    visitorName: string;
    company: string | null;
}) {
    if (!args.hostId) return;
    const { data: host } = await supabaseAdmin.from('users').select('full_name, email, phone').eq('id', args.hostId).maybeSingle();
    if (!host) return;
    const when = fmtTime(new Date().toISOString());
    await whatsapp({
        campaignEnv: 'VMS_HOST_ARRIVED_WA_CAMPAIGN', phone: (host.phone as string | null) ?? null, eventType: 'VMS_VISITOR_ARRIVED',
        organizationId: args.organizationId, propertyId: args.propertyId, entityId: args.visitId,
        params: [String(host.full_name || 'there'), args.visitorName, args.company || '-', args.propertyName, when],
        message: `${args.visitorName} has arrived at ${args.propertyName}.`,
    });
    await email(host.email as string | null, `${args.visitorName} has arrived`, 'Your visitor has arrived',
        `<p>${escapeHtml(args.visitorName)}${args.company ? ` from ${escapeHtml(args.company)}` : ''} checked in at <b>${escapeHtml(args.propertyName)}</b> at ${when}.</p>`);
}

/** Ask the host to approve an invitation (in-app link; email + WhatsApp approval template reused). */
export async function askHostToApprove(args: { hostId: string | null; invitationId: string; visitorName: string; propertyName: string; visitDate: string; organizationId: string; propertyId: string }) {
    if (!args.hostId) return;
    const { data: host } = await supabaseAdmin.from('users').select('full_name, email').eq('id', args.hostId).maybeSingle();
    if (!host) return;
    await email(host.email as string | null, `Approve visitor: ${args.visitorName}`, 'A visitor is waiting for your approval',
        `<p>${escapeHtml(args.visitorName)} has registered for a visit to <b>${escapeHtml(args.propertyName)}</b> on <b>${fmtDate(args.visitDate)}</b>.</p>
         <p>Open Visitor Management in Autopilot to approve or reject.</p>
         <p><a href="${appBaseUrl()}/" style="display:inline-block;background:#0f766e;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none">Open Autopilot</a></p>`);
}
