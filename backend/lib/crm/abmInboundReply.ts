import { normalizeInbound } from '@/backend/lib/whatsapp/assistant/protocol.mjs';
import { getAbmClient, isMissingTableError, isMissingColumnError } from '@/backend/lib/crm/abmClient';
import { notifyAbmReplies } from '@/backend/lib/crm/abmReplyNotify';

/**
 * An ABM prospect answering their outreach, on the one inbound webhook.
 *
 * AiSensy allows a single webhook URL per project, and it is already pointed
 * at /api/webhooks/aisensy, which every other WhatsApp feature shares. So ABM
 * joins that route's claim chain rather than asking for a second hook it
 * cannot have.
 *
 * No LLM and no guessing, the same rule the ticket-reply claim follows: a
 * message is claimed only when its number matches a lead currently in an ABM
 * sequence. Anything else returns handled:false and carries on to the bots
 * exactly as before, because an ABM prospect and a staff member can both text
 * this number and only one of them should reach the assistant.
 *
 * On a match abm_record_reply classifies the intent, stops every channel for
 * that lead, and auto-DNCs a refusal. The BD team is told at once when the
 * reply is worth a human.
 */

export interface AbmClaim {
    handled: boolean;
    intent?: string;
    notified?: number;
}

export async function claimAbmReply(body: unknown): Promise<AbmClaim> {
    const abm = getAbmClient();
    if (!abm) return { handled: false };

    const arrived = normalizeInbound(body) as { phone?: string; text?: string } | null;
    const phone = arrived?.phone;
    if (!phone) return { handled: false };

    // Is this number a lead that is actually in a sequence? Asked before
    // anything is written, so a staff message is never claimed.
    let known = await abm
        .from('abm_leads')
        .select('id')
        .eq('phone', phone)
        .is('stopped_at', null)
        .limit(1);

    if (known.error) {
        if (isMissingTableError(known.error) || isMissingColumnError(known.error)) return { handled: false };
        console.error('[abm/inbound] lead lookup failed:', known.error.message);
        return { handled: false };
    }
    if ((known.data?.length ?? 0) === 0) {
        // A number stored with a leading zero or without the country code
        // still belongs to the lead it belongs to.
        const local = phone.replace(/^91/, '');
        known = await abm
            .from('abm_leads')
            .select('id')
            .in('phone', [local, `0${local}`, `+${phone}`])
            .is('stopped_at', null)
            .limit(1);
        if (known.error || (known.data?.length ?? 0) === 0) return { handled: false };
    }

    const { data, error } = await abm.rpc('abm_record_reply', {
        p_phone: phone,
        p_linkedin_url: null,
        p_channel: 'whatsapp',
        p_body: String(arrived?.text ?? '').slice(0, 2000),
    });

    if (error) {
        console.error('[abm/inbound] record failed:', error.message);
        // The number IS a lead, so it is still claimed: letting it fall
        // through to the assistant would have a bot answer a prospect.
        return { handled: true };
    }

    const result = data as { matched?: boolean; lead_id?: string; intent?: string; alert?: boolean } | null;
    if (!result?.matched) return { handled: true };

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
            if (out.error) console.error('[abm/inbound] notify failed:', out.error);
        }
    }

    console.info('[abm/inbound] claimed a prospect reply', JSON.stringify({ intent: result.intent ?? 'unknown', notified }));
    return { handled: true, intent: result.intent ?? 'unknown', notified };
}
