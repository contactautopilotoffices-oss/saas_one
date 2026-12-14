import { AiSensyService } from '@/backend/services/AiSensyService';

/**
 * WhatsApp for the ABM cadence.
 *
 * This is a thin adapter over AiSensyService, the sender the rest of this
 * application already uses for every other template. The first version of
 * this file posted to AiSensy itself, which meant ABM quietly missed what
 * that service does and what Meta requires:
 *
 *   - template parameters are sanitised. Meta rejects a parameter containing
 *     a newline, a tab, repeated spaces or an empty string, and a lead's
 *     company name comes out of a CSV, so any of those can arrive;
 *   - a phone is normalised the same way for every message the app sends;
 *   - "campaign inactive", "template not approved" and the like are told
 *     apart from a network blip, so a permanent fault is not retried forever;
 *   - the provider's message ids come back, which is how a message that was
 *     accepted but never delivered is traced in AiSensy.
 *
 * Env, server-side only: AISENSY_API_KEY, and AISENSY_API_URL to override the
 * endpoint. Both are already used by the rest of the app.
 *
 * NOTE: the three campaigns (abm_intro_v1, abm_followup_v1, abm_final_v1)
 * must exist in AiSensy, point at a Meta-approved template, and be set Live.
 * AiSensy accepting a message is not the same as Meta delivering it, so the
 * response is passed back for whoever is diagnosing a silent failure.
 */

export function isAisensyConfigured(): boolean {
    return Boolean(process.env.AISENSY_API_KEY);
}

export interface SendResult {
    ok: boolean;
    error?: string;
    detail?: string;
    /** What AiSensy answered, kept on success as well as on failure. */
    response?: string;
    /** AiSensy's own id for the message, for tracing a silent non-delivery. */
    messageId?: string;
    /** False when the fault is permanent: an inactive campaign, say. */
    retryable?: boolean;
}

/**
 * Send one templated WhatsApp message.
 *
 * `templateParams` must match the template's variable count exactly, in
 * order; AiSensy rejects a mismatch, which is the most common cause of a
 * template that works in preview and fails on send.
 */
export async function sendWhatsapp(opts: {
    campaignName: string;
    destination: string;
    userName: string;
    source?: string;
    templateParams: string[];
}): Promise<SendResult> {
    if (!process.env.AISENSY_API_KEY) {
        return { ok: false, error: 'AISENSY_API_KEY is not set on this deployment', retryable: false };
    }

    const res = await AiSensyService.sendTemplate({
        phone: opts.destination,
        campaignName: opts.campaignName,
        templateParams: opts.templateParams,
        userName: opts.userName,
    });

    if (!res.success) {
        return {
            ok: false,
            error: res.error || 'AiSensy rejected the send',
            detail: res.error,
            response: res.error,
            retryable: res.retryable !== false,
        };
    }

    return {
        ok: true,
        messageId: res.providerReference,
        response: res.messageIds?.length
            ? `accepted, message id ${res.messageIds.join(', ')}`
            : 'accepted',
        retryable: true,
    };
}
