import { NextRequest, NextResponse } from 'next/server';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { loadAbmMessageSettings, saveAbmMessageSettings } from '@/backend/lib/crm/abmMessageSettings';
import {
    DEFAULT_LINKEDIN, LINKEDIN_KEYS, checkIcebreaker, validateLinkedin, type LinkedinOverrides,
} from '@/frontend/lib/crm/abmMessages';

/**
 * ABM message settings for this organization.
 *
 * GET  what is saved: LinkedIn edits and the icebreaker. The default wording
 *      and the WhatsApp templates are not sent; the page already has them
 *      from frontend/lib/crm/abmMessages.ts, the same file this validates with.
 *
 * PUT  save edits. CRM admins only. Every message is validated before
 *      anything is stored: variables must be real, names must not carry a
 *      fallback, and the connection note must fit LinkedIn's limit with a
 *      long name filled in. A message identical to the default is stored as
 *      "no override", so later improvements to the default still reach it.
 *
 * Saved edits apply to campaigns run afterwards. A LinkedIn sequence that is
 * already running in Oppora keeps the wording it was launched with.
 */

export async function GET(request: NextRequest) {
    const access = await resolveCrmAccess(request, readOrgId(request));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'ABM is restricted to CRM admins' }, { status: 403 });
    }

    const settings = await loadAbmMessageSettings(access.organizationId);
    return NextResponse.json({
        linkedin: settings.linkedin,
        icebreaker: settings.icebreaker,
        can_edit: true,
        storage_ready: settings.stored,
        updated_at: settings.updated_at,
    });
}

export async function PUT(request: NextRequest) {
    const body = (await request.json().catch(() => null)) as { linkedin?: unknown; icebreaker?: unknown } | null;
    if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });

    const access = await resolveCrmAccess(request, readOrgId(request, body as Record<string, unknown>));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'Only CRM admins can edit ABM messages' }, { status: 403 });
    }

    // Icebreaker: empty means "use the default".
    let icebreaker: string | null = null;
    const rawIce = typeof body.icebreaker === 'string' ? body.icebreaker.trim() : '';
    if (rawIce) {
        const checked = checkIcebreaker(rawIce);
        if (!checked.ok) return NextResponse.json({ error: checked.problem, field: 'icebreaker' }, { status: 400 });
        icebreaker = checked.value;
    }

    // LinkedIn: keep only real overrides.
    const overrides: LinkedinOverrides = {};
    const incoming = (body.linkedin && typeof body.linkedin === 'object' ? body.linkedin : {}) as Record<string, unknown>;
    for (const key of LINKEDIN_KEYS) {
        const v = incoming[key];
        if (typeof v !== 'string') continue;
        const text = v.replace(/\r\n/g, '\n').trim();
        const def = DEFAULT_LINKEDIN.find((t) => t.key === key)!.body;
        if (text && text !== def) overrides[key] = text;
    }

    const problems = validateLinkedin(overrides, icebreaker);
    if (problems.length > 0) {
        return NextResponse.json(
            { error: 'Some messages need fixing before they can be saved', problems },
            { status: 400 }
        );
    }

    const saved = await saveAbmMessageSettings(access.organizationId, access.user.id, { linkedin: overrides, icebreaker });
    if (!saved.ok) {
        if (saved.missingTable) {
            return NextResponse.json(
                {
                    error: 'Edits cannot be saved yet',
                    detail: 'The abm_message_settings table has not been created. Apply supabase/migrations/20261201000001_abm_message_settings.sql.',
                },
                { status: 503 }
            );
        }
        console.error('[crm/abm/messages] save failed:', saved.error);
        return NextResponse.json({ error: 'Could not save the messages' }, { status: 502 });
    }

    return NextResponse.json({ ok: true, linkedin: overrides, icebreaker });
}
