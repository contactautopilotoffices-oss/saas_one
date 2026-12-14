import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { notificationPropertyId } from './abmNotifyShared';

/**
 * Turn ABM replies into CRM notifications, shared by the webhook (the moment
 * a reply arrives) and the 15-minute sweeper cron (anything that slipped by).
 *
 * Both callers rely on the same dedup: the lead id rides in deep_link, so a
 * reply announced by the webhook is not announced again by the cron, and a
 * lead sitting unattended for days is announced once, not once per run.
 */

export const ABM_REPLY_NOTIFICATION_TYPE = 'abm_reply';

export interface ReplyForNotify {
    id: string;
    first_name: string | null;
    last_name: string | null;
    company: string | null;
    designation: string | null;
    phone: string | null;
    reply_channel: string | null;
    reply_intent: string | null;
    q_seats: number | null;
    q_move_date: string | null;
    q_preferred_area: string | null;
}

/** How interested they sounded, in the words a salesperson would use. */
export function replyHeadline(r: ReplyForNotify): string {
    const name = [r.first_name, r.last_name].filter(Boolean).join(' ').trim() || 'A lead';
    switch (r.reply_intent) {
        case 'interested': return `${name} is interested`;
        case 'question': return `${name} asked a question`;
        case 'later': return `${name} said not right now`;
        case 'not_interested': return `${name} declined`;
        default: return `${name} replied`;
    }
}

export function replyBody(r: ReplyForNotify): string {
    const bits: string[] = [];
    if (r.company) bits.push(r.designation ? `${r.designation} at ${r.company}` : r.company);
    if (r.reply_channel) bits.push(`replied on ${r.reply_channel}`);
    if (r.q_seats) bits.push(`${r.q_seats} seats`);
    if (r.q_move_date) bits.push(`moving ${r.q_move_date}`);
    if (r.q_preferred_area) bits.push(`wants ${r.q_preferred_area}`);
    if (r.phone) bits.push(r.phone);
    return bits.join(' · ') || 'Open the ABM tracker for details.';
}

/**
 * Notify every CRM admin about these replies, skipping any lead already
 * announced. Returns how many notification rows were written.
 */
export async function notifyAbmReplies(replies: ReplyForNotify[]): Promise<{
    notified: number;
    recipients: number;
    error?: string;
}> {
    if (replies.length === 0) return { notified: 0, recipients: 0 };

    // ABM is admin-only everywhere else in the module; the alert follows suit.
    const { data: members, error: memberErr } = await supabaseAdmin
        .from('organization_memberships')
        .select('user_id, organization_id, role')
        .eq('is_active', true)
        .in('role', ['bd_rep', 'bd_admin', 'bd_super_admin', 'org_admin', 'org_super_admin']);

    if (memberErr) return { notified: 0, recipients: 0, error: memberErr.message };
    const recipients = members || [];
    if (recipients.length === 0) return { notified: 0, recipients: 0 };

    const links = replies.map((r) => `/crm/abm?lead=${r.id}`);
    const { data: existing } = await supabaseAdmin
        .from('notifications')
        .select('deep_link')
        .eq('notification_type', ABM_REPLY_NOTIFICATION_TYPE)
        .in('deep_link', links);

    const announced = new Set((existing || []).map((n: { deep_link: string }) => n.deep_link));

    const rows: Record<string, unknown>[] = [];
    for (const r of replies) {
        const link = `/crm/abm?lead=${r.id}`;
        if (announced.has(link)) continue;
        for (const m of recipients) {
            rows.push({
                user_id: m.user_id,
                organization_id: m.organization_id,
                property_id: await notificationPropertyId(m.organization_id),
                notification_type: ABM_REPLY_NOTIFICATION_TYPE,
                title: replyHeadline(r),
                message: replyBody(r),
                deep_link: link,
                is_read: false,
            });
        }
    }

    if (rows.length === 0) return { notified: 0, recipients: recipients.length };

    const { error: insertErr } = await supabaseAdmin.from('notifications').insert(rows);
    if (insertErr) return { notified: 0, recipients: recipients.length, error: insertErr.message };

    return { notified: rows.length, recipients: recipients.length };
}
