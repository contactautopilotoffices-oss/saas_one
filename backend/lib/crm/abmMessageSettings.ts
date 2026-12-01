import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { isMissingTableError } from '@/backend/lib/crm/abmClient';
import { LINKEDIN_KEYS, type LinkedinOverrides } from '@/frontend/lib/crm/abmMessages';

/**
 * An organization's saved ABM message edits and icebreaker.
 *
 * `stored` is false when the abm_message_settings table has not been created
 * yet. That is a setup state, not a failure: everything falls back to the
 * default wording, and the UI says saving is not available yet.
 */
export interface AbmMessageSettings {
    linkedin: LinkedinOverrides;
    icebreaker: string | null;
    stored: boolean;
    updated_at: string | null;
}

export const EMPTY_SETTINGS: AbmMessageSettings = { linkedin: {}, icebreaker: null, stored: true, updated_at: null };

function cleanOverrides(raw: unknown): LinkedinOverrides {
    const out: LinkedinOverrides = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const key of LINKEDIN_KEYS) {
        const v = (raw as Record<string, unknown>)[key];
        if (typeof v === 'string' && v.trim()) out[key] = v;
    }
    return out;
}

export async function loadAbmMessageSettings(organizationId: string): Promise<AbmMessageSettings> {
    const { data, error } = await supabaseAdmin
        .from('abm_message_settings')
        .select('linkedin, icebreaker, updated_at')
        .eq('organization_id', organizationId)
        .maybeSingle();

    if (error) {
        if (isMissingTableError(error)) return { ...EMPTY_SETTINGS, stored: false };
        // Unreadable settings must not stop a campaign: fall back to defaults.
        console.error('[crm/abm/messages] settings read failed:', error.message);
        return EMPTY_SETTINGS;
    }
    if (!data) return EMPTY_SETTINGS;

    const row = data as { linkedin: unknown; icebreaker: string | null; updated_at: string | null };
    return {
        linkedin: cleanOverrides(row.linkedin),
        icebreaker: (row.icebreaker || '').trim() || null,
        stored: true,
        updated_at: row.updated_at,
    };
}

export async function saveAbmMessageSettings(
    organizationId: string,
    userId: string,
    next: { linkedin: LinkedinOverrides; icebreaker: string | null }
): Promise<{ ok: true } | { ok: false; missingTable: boolean; error: string }> {
    const { error } = await supabaseAdmin
        .from('abm_message_settings')
        .upsert(
            {
                organization_id: organizationId,
                linkedin: cleanOverrides(next.linkedin),
                icebreaker: next.icebreaker,
                updated_by: userId,
                updated_at: new Date().toISOString(),
            },
            { onConflict: 'organization_id' }
        );
    if (error) return { ok: false, missingTable: isMissingTableError(error), error: error.message };
    return { ok: true };
}
