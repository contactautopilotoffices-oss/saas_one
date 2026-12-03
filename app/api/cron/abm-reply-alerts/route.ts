import { NextRequest, NextResponse } from 'next/server';
import { getAbmClient, isMissingTableError, isMissingColumnError } from '@/backend/lib/crm/abmClient';
import { notifyAbmReplies, type ReplyForNotify } from '@/backend/lib/crm/abmReplyNotify';

/**
 * GET /api/cron/abm-reply-alerts — the sweeper behind the reply webhook.
 *
 * The webhook at /api/webhooks/abm-reply alerts the moment a reply arrives.
 * This cron exists for everything that path can miss: a reply recorded before
 * the webhook was wired, a notify that failed mid-flight, or a reply recorded
 * by any other route into abm_record_reply. Every 15 minutes it reads
 * v_abm_new_replies, "anyone who replied and has not been dealt with yet",
 * and announces whoever has not been announced.
 *
 * Dedup lives in notifyAbmReplies, shared with the webhook: the lead id rides
 * in deep_link, so nobody is announced twice, however many paths fire.
 * A lead leaves the view when its stage moves off 'replied', so acting on
 * someone is what stops the alerts.
 */

export const dynamic = 'force-dynamic';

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
        .select('id, first_name, last_name, company, designation, phone, reply_channel, reply_intent, q_seats, q_move_date, q_preferred_area')
        .limit(100);

    if (error) {
        if (isMissingTableError(error) || isMissingColumnError(error)) {
            return NextResponse.json({ ok: true, skipped: 'ABM tables are not present yet' });
        }
        console.error('[cron/abm-reply-alerts] read failed:', error.message);
        return NextResponse.json({ error: 'Could not read ABM replies' }, { status: 502 });
    }

    const replies = (data || []) as unknown as ReplyForNotify[];
    if (replies.length === 0) {
        return NextResponse.json({ ok: true, replies: 0, notified: 0 });
    }

    const out = await notifyAbmReplies(replies);
    if (out.error) {
        console.error('[cron/abm-reply-alerts] notify failed:', out.error);
        return NextResponse.json({ error: 'Could not create notifications' }, { status: 502 });
    }

    return NextResponse.json({
        ok: true,
        replies: replies.length,
        notified: out.notified,
        recipients: out.recipients,
    });
}
