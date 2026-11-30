import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { getAbmClient, isMissingTableError, isMissingColumnError } from '@/backend/lib/crm/abmClient';

/**
 * GET /api/cron/abm-reply-alerts
 *
 * Someone replying to ABM outreach is the only moment in the whole 8-day
 * sequence that needs a human the same day, and until now it happened
 * silently in a database nobody watches. This turns each new reply into a
 * notification in the CRM, so it lands where the team already looks.
 *
 * Reads v_abm_new_replies, which the ABM schema already defines as "anyone
 * who replied and has not been dealt with yet", ranked interested first. A
 * lead leaves that view once its stage moves off 'replied', so acting on
 * someone is what stops them being re-alerted.
 *
 * Notifications are deduplicated on the lead id carried in deep_link, so a
 * lead that sits unattended for days is announced once, not once per run.
 */

export const dynamic = 'force-dynamic';

interface AbmReply {
    id: string;
    first_name: string | null;
    last_name: string | null;
    company: string | null;
    designation: string | null;
    phone: string | null;
    reply_channel: string | null;
    reply_intent: string | null;
    replied_at: string | null;
    q_seats: number | null;
    q_move_date: string | null;
    q_preferred_area: string | null;
}

const NOTIFICATION_TYPE = 'abm_reply';

/** How interested they sounded, in the words a salesperson would use. */
function headline(r: AbmReply): string {
    const name = [r.first_name, r.last_name].filter(Boolean).join(' ').trim() || 'A lead';
    switch (r.reply_intent) {
        case 'interested': return `${name} is interested`;
        case 'question': return `${name} asked a question`;
        case 'later': return `${name} said not right now`;
        case 'not_interested': return `${name} declined`;
        default: return `${name} replied`;
    }
}

function body(r: AbmReply): string {
    const bits: string[] = [];
    if (r.company) bits.push(r.designation ? `${r.designation} at ${r.company}` : r.company);
    if (r.reply_channel) bits.push(`replied on ${r.reply_channel}`);
    if (r.q_seats) bits.push(`${r.q_seats} seats`);
    if (r.q_move_date) bits.push(`moving ${r.q_move_date}`);
    if (r.q_preferred_area) bits.push(`wants ${r.q_preferred_area}`);
    if (r.phone) bits.push(r.phone);
    return bits.join(' · ') || 'Open the ABM tracker for details.';
}

export async function GET(request: NextRequest) {
    const authHeader = request.headers.get('authorization');
    if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const abm = getAbmClient();
    if (!abm) {
        return NextResponse.json({ ok: true, skipped: 'ABM is not configured on this deployment' });
    }

    const { data, error } = await abm
        .from('v_abm_new_replies')
        .select('id, first_name, last_name, company, designation, phone, reply_channel, reply_intent, replied_at, q_seats, q_move_date, q_preferred_area')
        .limit(100);

    if (error) {
        // Not migrated yet is a setup state, not a failure to alert on.
        if (isMissingTableError(error) || isMissingColumnError(error)) {
            return NextResponse.json({ ok: true, skipped: 'ABM tables are not present yet' });
        }
        console.error('[cron/abm-reply-alerts] read failed:', error.message);
        return NextResponse.json({ error: 'Could not read ABM replies' }, { status: 502 });
    }

    const replies = (data || []) as unknown as AbmReply[];
    if (replies.length === 0) {
        return NextResponse.json({ ok: true, replies: 0, notified: 0 });
    }

    // Who should hear about it: the CRM admins of each org. ABM is admin-only
    // everywhere else in this module, so the alert follows the same rule.
    const { data: members } = await supabaseAdmin
        .from('organization_memberships')
        .select('user_id, organization_id, role')
        .eq('is_active', true)
        .in('role', ['bd_admin', 'bd_super_admin', 'org_admin', 'org_super_admin']);

    const recipients = members || [];
    if (recipients.length === 0) {
        return NextResponse.json({ ok: true, replies: replies.length, notified: 0, reason: 'no CRM admins to notify' });
    }

    // Already announced? deep_link carries the lead id, so one query covers
    // every lead in this batch rather than one per lead.
    const links = replies.map((r) => `/crm/abm?lead=${r.id}`);
    const { data: existing } = await supabaseAdmin
        .from('notifications')
        .select('deep_link')
        .eq('notification_type', NOTIFICATION_TYPE)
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
                notification_type: NOTIFICATION_TYPE,
                title: headline(r),
                message: body(r),
                deep_link: link,
                is_read: false,
            });
        }
    }

    if (rows.length === 0) {
        return NextResponse.json({ ok: true, replies: replies.length, notified: 0, note: 'all already announced' });
    }

    const { error: insertError } = await supabaseAdmin.from('notifications').insert(rows);
    if (insertError) {
        console.error('[cron/abm-reply-alerts] insert failed:', insertError.message);
        return NextResponse.json({ error: 'Could not create notifications' }, { status: 502 });
    }

    return NextResponse.json({
        ok: true,
        replies: replies.length,
        notified: rows.length,
        recipients: recipients.length,
    });
}
