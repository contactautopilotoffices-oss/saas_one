import { NextRequest, NextResponse } from 'next/server';
import { getAbmClient, isMissingTableError, isMissingColumnError } from '@/backend/lib/crm/abmClient';
import { notifyAbmReplies } from '@/backend/lib/crm/abmReplyNotify';

/**
 * POST /api/webhooks/abm-reply — where AiSensy delivers WhatsApp replies.
 *
 * This replaces Make scenario 7121719 ("ABM - Catch replies"), which is
 * inactive and cannot be turned on alongside the others under the Make
 * account's two-scenario limit. With replies handled here, Make holds one
 * scenario and the plan cap stops mattering anywhere in the chain.
 *
 * On a reply it calls abm_record_reply, which classifies the intent, stops
 * every channel for that lead, and auto-DNCs a refusal. If the intent is
 * worth a human (interested or a question), CRM admins are notified
 * immediately rather than waiting for the 15-minute sweeper.
 *
 * Auth: AiSensy cannot sign requests, so the URL pasted into its webhook
 * setting carries ?token=..., checked against ABM_REPLY_WEBHOOK_TOKEN. A
 * dedicated token, not CRON_SECRET: this URL lives in AiSensy's dashboard,
 * and a leak there must not open every cron route.
 *
 * Payload tolerance: KNOWN_ISSUES.md records that the exact field names
 * AiSensy sends were never verified ("the most likely thing to break"). So
 * this reads the phone and text from every plausible spelling, and when it
 * cannot find them it logs the key names it did receive, so the first real
 * reply documents the true shape instead of vanishing.
 */

export const dynamic = 'force-dynamic';

function firstString(obj: Record<string, unknown> | null, keys: string[]): string | null {
    if (!obj) return null;
    for (const k of keys) {
        const v = obj[k];
        if (typeof v === 'string' && v.trim()) return v.trim();
        if (typeof v === 'number') return String(v);
    }
    return null;
}

/** Dig one level into common wrapper objects before giving up. */
function extract(payload: Record<string, unknown>, keys: string[]): string | null {
    const direct = firstString(payload, keys);
    if (direct) return direct;
    for (const wrapper of ['data', 'message', 'payload', 'contact', 'sender']) {
        const inner = payload[wrapper];
        if (inner && typeof inner === 'object') {
            const found = firstString(inner as Record<string, unknown>, keys);
            if (found) return found;
        }
    }
    return null;
}

const PHONE_KEYS = ['phone', 'destination', 'from', 'mobile', 'waId', 'wa_id', 'whatsappNumber', 'contactNumber', 'number'];
const TEXT_KEYS = ['text', 'body', 'message', 'messageText', 'reply', 'content', 'messageBody'];

export async function POST(request: NextRequest) {
    const expected = process.env.ABM_REPLY_WEBHOOK_TOKEN;
    if (!expected) {
        // Refusing everything until configured beats accepting anonymous
        // writes into the lead database.
        return NextResponse.json(
            { error: 'ABM_REPLY_WEBHOOK_TOKEN is not set on this deployment' },
            { status: 503 }
        );
    }
    const token = new URL(request.url).searchParams.get('token');
    if (token !== expected) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const payload = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload) {
        return NextResponse.json({ ok: false, error: 'Body was not JSON' }, { status: 400 });
    }

    const phone = extract(payload, PHONE_KEYS);
    const text = extract(payload, TEXT_KEYS) || '';

    if (!phone) {
        // Answer 200 so AiSensy does not retry-hammer, but say what arrived,
        // because this log line is how the real payload shape gets learned.
        console.error('[webhooks/abm-reply] no phone in payload. Top-level keys:', Object.keys(payload).join(', '));
        return NextResponse.json({ ok: false, error: 'No phone found in payload', keys_seen: Object.keys(payload) });
    }

    const abm = getAbmClient();
    if (!abm) {
        return NextResponse.json({ error: 'ABM is not configured on this deployment' }, { status: 503 });
    }

    const { data, error } = await abm.rpc('abm_record_reply', {
        p_phone: phone,
        p_linkedin_url: null,
        p_channel: 'whatsapp',
        p_body: text.slice(0, 2000),
    });

    if (error) {
        if (isMissingTableError(error) || isMissingColumnError(error)) {
            return NextResponse.json({ error: 'ABM tables are not present yet' }, { status: 503 });
        }
        console.error('[webhooks/abm-reply] record failed:', error.message);
        return NextResponse.json({ ok: false, error: 'Could not record the reply' }, { status: 502 });
    }

    const result = data as {
        matched?: boolean;
        lead_id?: string;
        name?: string;
        company?: string;
        intent?: string;
        alert?: boolean;
    } | null;

    if (!result?.matched) {
        // A reply from a number that is not a lead: WhatsApp spam, a wrong
        // number, or a lead whose phone was stored differently. Logged, not
        // an error.
        console.warn('[webhooks/abm-reply] no lead matched phone ending', phone.slice(-4));
        return NextResponse.json({ ok: true, matched: false });
    }

    // Alert the humans straight away for the intents worth a same-day call.
    let notified = 0;
    if (result.alert && result.lead_id) {
        const { data: lead } = await abm
            .from('abm_leads')
            .select('id, first_name, last_name, company, designation, phone, reply_channel, reply_intent, q_seats, q_move_date, q_preferred_area')
            .eq('id', result.lead_id)
            .maybeSingle();
        if (lead) {
            const out = await notifyAbmReplies([lead as never]);
            notified = out.notified;
            if (out.error) console.error('[webhooks/abm-reply] notify failed:', out.error);
        }
    }

    return NextResponse.json({
        ok: true,
        matched: true,
        intent: result.intent ?? 'unknown',
        notified,
    });
}
