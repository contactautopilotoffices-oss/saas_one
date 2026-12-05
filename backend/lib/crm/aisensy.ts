/**
 * AiSensy WhatsApp sender for the ABM cadence.
 *
 * Mirrors exactly what Make scenario 7121711 does in its HTTP modules: POST
 * the campaign name, destination and template parameters to AiSensy's v2
 * campaign endpoint. Moving it here is what lets the cadence run without a
 * third Make scenario, which that account's plan does not allow.
 *
 * Env, server-side only:
 *   AISENSY_API_KEY   the key from AiSensy, Manage, API Key
 *   AISENSY_ENDPOINT  override, defaults to the documented v2 endpoint
 *
 * NOTE: the three templates (abm_intro_v1, abm_followup_v1, abm_final_v1)
 * must exist in AiSensy and be approved by Meta, and have a live API campaign
 * of the same name. Until then AiSensy rejects the send and this reports it
 * rather than marking the touch as delivered.
 */

const DEFAULT_ENDPOINT = 'https://backend.aisensy.com/campaign/t1/api/v2';

export function isAisensyConfigured(): boolean {
    return Boolean(process.env.AISENSY_API_KEY);
}

export interface SendResult {
    ok: boolean;
    error?: string;
    detail?: string;
    /**
     * Exactly what AiSensy answered, kept on success as well as on failure.
     *
     * Accepting a request is not the same as Meta delivering it: a template
     * that is not approved, or an API campaign that is not Live, can still
     * come back 200. Without the body there is no way to tell afterwards
     * whether a stamped send reached a phone, which is the question that
     * matters when someone says nothing arrived.
     */
    response?: string;
    status?: number;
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
    const apiKey = process.env.AISENSY_API_KEY;
    if (!apiKey) return { ok: false, error: 'AISENSY_API_KEY is not set on this deployment' };

    try {
        const res = await fetch(process.env.AISENSY_ENDPOINT || DEFAULT_ENDPOINT, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                apiKey,
                campaignName: opts.campaignName,
                destination: opts.destination,
                userName: opts.userName,
                source: opts.source || 'abm',
                templateParams: opts.templateParams,
            }),
            signal: AbortSignal.timeout(20_000),
        });

        const text = await res.text().catch(() => '');
        const response = text.slice(0, 500);
        if (!res.ok) {
            return { ok: false, error: `AiSensy returned ${res.status}`, detail: response, response, status: res.status };
        }
        // AiSensy answers 200 with a body that can still describe a failure,
        // so a success string is required rather than assumed.
        if (/error|failed|invalid/i.test(text) && !/success/i.test(text)) {
            return { ok: false, error: 'AiSensy rejected the send', detail: response, response, status: res.status };
        }
        return { ok: true, response, status: res.status };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Could not reach AiSensy' };
    }
}
