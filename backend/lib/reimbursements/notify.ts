import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { EmailService } from '@/backend/services/EmailService';
import { AiSensyService } from '@/backend/services/AiSensyService';

export type ReimbNotifyEvent =
    | 'reimb_submitted'
    | 'reimb_row_reviewed'
    | 'reimb_bill_resubmitted'
    | 'reimb_paid';

export interface ReimbNotifyInput {
    organizationId: string;
    recipientUserId: string;
    event: ReimbNotifyEvent;
    claimId: string;
    claimNumber: string;
    claimTitle: string;
    actorName?: string;
    itemDescription?: string;
    itemAmount?: number;
    rowStatus?: 'approved' | 'bill_requested' | 'rejected' | 'paid';
    remark?: string | null;
    utrNumber?: string | null;
    paymentDate?: string | null;
}

const APP_BASE = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || 'https://app.autopilot.ooo';

const DEFAULT_WA_CAMPAIGNS: Record<ReimbNotifyEvent, string> = {
    reimb_submitted: process.env.AISENSY_REIMB_SUBMITTED_CAMPAIGN || 'reimb_submitted_v1',
    reimb_row_reviewed: process.env.AISENSY_REIMB_REVIEWED_CAMPAIGN || 'reimb_action_update_v1',
    reimb_bill_resubmitted: process.env.AISENSY_REIMB_RESUBMITTED_CAMPAIGN || 'reimb_bill_resubmitted_v1',
    reimb_paid: process.env.AISENSY_REIMB_PAID_CAMPAIGN || 'reimb_paid_v1',
};

function normalisePhone(raw: string | null | undefined): string | null {
    const digits = String(raw ?? '').replace(/\D+/g, '');
    const full = digits.length === 10 ? `91${digits}` : digits;
    return /^[0-9]{11,15}$/.test(full) ? full : null;
}

function buildCopy(input: ReimbNotifyInput, recipientName: string) {
    const deepLink = `/${input.organizationId}/accounts/reimbursements?claim=${encodeURIComponent(input.claimId)}`;
    const buttonSuffix = `${input.organizationId}/accounts/reimbursements?claim=${encodeURIComponent(input.claimId)}`;
    const fullUrl = `${APP_BASE}${deepLink}`;
    const amtText = input.itemAmount !== undefined ? `Rs. ${Number(input.itemAmount).toLocaleString('en-IN')}` : '';
    const remarkPart = input.remark ? ` Remark: "${input.remark}"` : '';

    switch (input.event) {
        case 'reimb_submitted': {
            const title = `New Reimbursement ${input.claimNumber}`;
            const message = `${input.actorName || 'An employee'} submitted "${input.claimTitle}" (${amtText}) for your approval.`;
            return {
                title,
                message,
                deepLink,
                fullUrl,
                buttonSuffix,
                waParams: [recipientName, input.actorName || 'Employee', input.claimNumber, amtText || input.claimTitle],
            };
        }
        case 'reimb_row_reviewed': {
            const actionLabel =
                input.rowStatus === 'approved'
                    ? 'Approved'
                    : input.rowStatus === 'bill_requested'
                        ? 'Bill Requested'
                        : 'Rejected';
            const title = `Reimbursement ${actionLabel} — ${input.claimNumber}`;
            const itemPart = input.itemDescription ? ` "${input.itemDescription}" (${amtText})` : '';
            const message = `${input.actorName || 'Approver'} marked${itemPart} as ${actionLabel}.${remarkPart}`;
            return {
                title,
                message,
                deepLink,
                fullUrl,
                buttonSuffix,
                waParams: [recipientName, input.claimNumber, actionLabel, input.itemDescription || input.claimTitle, input.remark || 'None'],
            };
        }
        case 'reimb_bill_resubmitted': {
            const title = `Bill Uploaded — ${input.claimNumber}`;
            const message = `${input.actorName || 'Employee'} uploaded the requested bill for "${input.itemDescription || input.claimTitle}" (${amtText}).`;
            return {
                title,
                message,
                deepLink,
                fullUrl,
                buttonSuffix,
                waParams: [recipientName, input.actorName || 'Employee', input.claimNumber, input.itemDescription || input.claimTitle],
            };
        }
        case 'reimb_paid': {
            const title = `Reimbursement Paid — ${input.claimNumber}`;
            const message = `${amtText} for "${input.claimTitle}" has been paid on ${input.paymentDate || 'today'} (UTR: ${input.utrNumber || '—'}).${remarkPart}`;
            return {
                title,
                message,
                deepLink,
                fullUrl,
                buttonSuffix,
                waParams: [recipientName, input.claimNumber, amtText, input.utrNumber || '—', input.paymentDate || '—'],
            };
        }
    }
}

/**
 * Omnichannel reimbursement notification (In-App + Email + WhatsApp via AiSensy).
 * Fire-and-forget safe: never throws to callers if an external channel fails or template is not live yet.
 */
export async function sendReimbOmnichannelNotification(input: ReimbNotifyInput): Promise<void> {
    try {
        const [{ data: user }, { data: orgSettings }] = await Promise.all([
            supabaseAdmin
                .from('users')
                .select('id, full_name, email, phone')
                .eq('id', input.recipientUserId)
                .maybeSingle(),
            supabaseAdmin
                .from('organization_settings')
                .select('whatsapp_templates')
                .eq('organization_id', input.organizationId)
                .maybeSingle(),
        ]);

        if (!user) return;
        const recipientName = user.full_name || user.email || 'User';
        const copy = buildCopy(input, recipientName);

        // 1. In-App Notification
        await supabaseAdmin
            .from('notifications')
            .insert({
                user_id: user.id,
                organization_id: input.organizationId,
                notification_type: input.event.toUpperCase(),
                title: copy.title,
                message: copy.message,
                deep_link: copy.deepLink,
            })
            .then(({ error }) => {
                if (error) console.warn('[reimb notify] in-app insert:', error.message);
            });

        // 2. Email
        if (user.email) {
            const html = `
                <div style="font-family:system-ui,sans-serif;max-width:560px;margin:0 auto;padding:20px;border:1px solid #e2e8f0;border-radius:12px;">
                    <h2 style="margin:0 0 8px;font-size:18px;color:#0f172a;">${copy.title}</h2>
                    <p style="margin:0 0 16px;font-size:14px;color:#334155;line-height:1.5;">${copy.message}</p>
                    <a href="${copy.fullUrl}" style="display:inline-block;padding:10px 18px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:700;">Open Reimbursements</a>
                </div>
            `;
            await EmailService.sendTransactionalEmail({
                to: user.email,
                subject: copy.title,
                html,
                text: `${copy.title}\n\n${copy.message}\n\nOpen: ${copy.fullUrl}`,
                idempotencyKey: `${input.event}:${input.claimId}:${Date.now()}`,
            }).catch((e) => console.warn('[reimb notify] email failed:', e));
        }

        // 3. WhatsApp (AiSensy template — uses orgSettings.whatsapp_templates[event] if configured, else default campaign name)
        const phone = normalisePhone(user.phone);
        if (phone) {
            const waMap = (orgSettings?.whatsapp_templates as Record<string, { campaign_name?: string; enabled?: boolean }> | null)?.[input.event];
            if (waMap?.enabled === false) return;
            const campaignName = waMap?.campaign_name || DEFAULT_WA_CAMPAIGNS[input.event];
            await AiSensyService.sendTemplate({
                phone,
                campaignName,
                templateParams: copy.waParams,
                userName: recipientName,
                urlButtonParam: copy.buttonSuffix,
            }).catch((e) => console.warn('[reimb notify] whatsapp failed:', e));
        }
    } catch (err) {
        console.warn('[reimb notify] unexpected error:', err);
    }
}
