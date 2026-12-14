import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { isMissingTableError } from '@/backend/lib/crm/abmClient';

/**
 * Who made each ABM cold call.
 *
 * The ABM database records that a call happened and how it went, but has no
 * idea who anyone is, so the person is recorded here, where users live.
 *
 * Every function degrades quietly if the table has not been created yet: the
 * call is still stamped against the lead, and the tracker simply shows the
 * tick without a name rather than failing.
 */

export interface CallRecord {
    called_by: string | null;
    called_by_name: string | null;
    outcome: string;
    called_at: string;
}

export async function recordAbmCall(opts: {
    organizationId: string;
    leadId: string;
    userId: string;
    outcome: string;
}): Promise<{ stored: boolean }> {
    const { error } = await supabaseAdmin.from('abm_call_log').insert({
        organization_id: opts.organizationId,
        lead_id: opts.leadId,
        called_by: opts.userId,
        outcome: opts.outcome,
    });
    if (error) {
        if (!isMissingTableError(error)) {
            console.error('[crm/abm/callLog] insert failed:', error.message);
        }
        return { stored: false };
    }
    return { stored: true };
}

/** The most recent call for each of these leads, with the caller's name. */
export async function loadAbmCalls(organizationId: string, leadIds: string[]): Promise<Map<string, CallRecord>> {
    const out = new Map<string, CallRecord>();
    if (leadIds.length === 0) return out;

    const { data, error } = await supabaseAdmin
        .from('abm_call_log')
        .select('lead_id, called_by, outcome, called_at')
        .eq('organization_id', organizationId)
        .in('lead_id', leadIds.slice(0, 1000))
        .order('called_at', { ascending: false });

    if (error || !data) return out;

    const rows = data as { lead_id: string; called_by: string | null; outcome: string; called_at: string }[];
    // Ordered newest first, so the first row seen for a lead is the one to keep.
    for (const r of rows) {
        if (!out.has(r.lead_id)) {
            out.set(r.lead_id, { called_by: r.called_by, called_by_name: null, outcome: r.outcome, called_at: r.called_at });
        }
    }

    const ids = Array.from(new Set(rows.map((r) => r.called_by).filter((v): v is string => Boolean(v))));
    if (ids.length > 0) {
        const { data: users } = await supabaseAdmin.from('users').select('id, full_name').in('id', ids);
        const names = new Map((users || []).map((u: { id: string; full_name: string | null }) => [u.id, u.full_name]));
        for (const rec of out.values()) {
            if (rec.called_by) rec.called_by_name = names.get(rec.called_by) ?? null;
        }
    }
    return out;
}
