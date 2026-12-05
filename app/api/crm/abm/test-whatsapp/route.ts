import { NextRequest, NextResponse } from 'next/server';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { sendWhatsapp, isAisensyConfigured } from '@/backend/lib/crm/aisensy';
import { WHATSAPP_TEMPLATES, SAMPLE_LEAD, DEFAULT_ICEBREAKER } from '@/frontend/lib/crm/abmMessages';

/**
 * POST /api/crm/abm/test-whatsapp — send one real WhatsApp to a number you choose.
 *
 * The cadence only sends on days 2, 6 and 8, so without this the only way to
 * find out whether WhatsApp works at all is to wait for a due date and then
 * guess from an empty phone. This sends the same template, through the same
 * client, with the same parameter count, and hands back exactly what AiSensy
 * answered.
 *
 * It sends a REAL message, so it is a CRM admin pressing a button, never
 * anything automatic, and it writes nothing to the lead database: no touch is
 * stamped and no sequence is affected.
 */

export async function POST(request: NextRequest) {
    const body = (await request.json().catch(() => null)) as { phone?: unknown; template?: unknown } | null;
    if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });

    const access = await resolveCrmAccess(request, readOrgId(request, body as Record<string, unknown>));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'ABM is restricted to CRM admins' }, { status: 403 });
    }

    if (!isAisensyConfigured()) {
        return NextResponse.json(
            { error: 'WhatsApp is not connected', detail: 'AISENSY_API_KEY is not set on this deployment.' },
            { status: 503 }
        );
    }

    // Indian mobile, the only kind the cadence can send to. Same rule as
    // abm_is_sendable_phone in the database, so a number this accepts is a
    // number the real cadence would also accept.
    const digits = String(body.phone ?? '').replace(/[^0-9]/g, '').replace(/^0+/, '');
    const phone = digits.length === 10 ? `91${digits}` : digits;
    if (!/^91[6-9][0-9]{9}$/.test(phone)) {
        return NextResponse.json(
            { error: 'That is not an Indian mobile number', detail: 'Ten digits starting 6 to 9, with or without 91 in front.' },
            { status: 400 }
        );
    }

    const template = WHATSAPP_TEMPLATES.find((t) => t.key === body.template) ?? WHATSAPP_TEMPLATES[0];

    // The same values the cadence would fill in, so a mismatch in the number
    // of variables shows up here rather than on a real prospect.
    const byToken: Record<string, string> = {
        '{first_name}': SAMPLE_LEAD.first_name,
        '{company}': SAMPLE_LEAD.company,
        '{icebreaker}': DEFAULT_ICEBREAKER,
    };
    const templateParams = template.variables.map((v) => byToken[v.token] ?? '');

    const sent = await sendWhatsapp({
        campaignName: template.template,
        destination: phone,
        userName: SAMPLE_LEAD.first_name,
        source: 'abm-test',
        templateParams,
    });

    console.info('[crm/abm/test-whatsapp]', template.template, phone.slice(-4), sent.ok ? 'accepted' : 'refused', sent.response || '');

    return NextResponse.json({
        ok: sent.ok,
        template: template.template,
        destination: phone,
        params_sent: templateParams.length,
        error: sent.error,
        // Exactly what AiSensy said, so "accepted" can be told apart from
        // "delivered" without reading a cron log.
        aisensy_message_id: sent.messageId ?? null,
        aisensy_response: sent.response ?? null,
    }, { status: sent.ok ? 200 : 502 });
}
