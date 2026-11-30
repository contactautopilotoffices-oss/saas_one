import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * ABM outbound system client.
 *
 * The ABM system lives in a SEPARATE Supabase project (`ABM_Project`), not in
 * this app's database. See docs/abm/CRM_ALIGNMENT.md for why it is federated
 * rather than ported: its tables are `abm_*`, have no organization_id, and its
 * RLS is on with zero policies so only service_role can read them.
 *
 * That last point is why this needs the ABM project's service-role key and not
 * its anon key: with no policies, anon reads nothing. The key is server-side
 * only and must never be exposed as NEXT_PUBLIC_*.
 *
 * Both variables are optional. When either is missing this returns null and
 * the caller reports "not configured" rather than throwing, so the CRM page
 * degrades to an explanatory empty state instead of a 500.
 */

let cached: SupabaseClient | null | undefined;

export function getAbmClient(): SupabaseClient | null {
    if (cached !== undefined) return cached;

    const url = process.env.ABM_SUPABASE_URL;
    const key = process.env.ABM_SUPABASE_SERVICE_ROLE_KEY;

    if (!url || !key) {
        cached = null;
        return cached;
    }

    cached = createClient(url, key, {
        auth: { autoRefreshToken: false, persistSession: false },
    });
    return cached;
}

/** True when both ABM env vars are present. */
export function isAbmConfigured(): boolean {
    return Boolean(process.env.ABM_SUPABASE_URL && process.env.ABM_SUPABASE_SERVICE_ROLE_KEY);
}

/**
 * True when a Supabase error means "that table isn't there yet", i.e. the ABM
 * migrations have not been applied.
 *
 * Worth being thorough: PostgREST does NOT pass Postgres's own
 * 'relation "x" does not exist' through. It answers from its schema cache with
 *   PGRST205: Could not find the table 'public.abm_leads' in the schema cache
 * An earlier version of this check only matched the Postgres wording, so a
 * perfectly normal "not migrated yet" state surfaced in the CRM as
 * "Could not load ABM data". Match the code first, the wording second.
 */
export function isMissingTableError(error: { code?: string; message?: string } | null): boolean {
    if (!error) return false;
    // PGRST205: unknown table. 42P01: undefined_table.
    if (error.code === 'PGRST205' || error.code === '42P01') return true;
    const msg = error.message || '';
    return /could not find the table/i.test(msg) || /relation .* does not exist/i.test(msg);
}

/**
 * True when a Supabase error means "that COLUMN isn't there".
 *
 * Distinct from a missing table and worth handling separately: the standalone
 * ABM project predates organization_id, so a tenant-scoped query against it
 * fails on the column, not the table. Treating that as a hard error put a red
 * "Could not read ABM leads" box in the CRM when the real answer was
 * "this database has not been migrated for multi-tenancy".
 *
 * PGRST204: column not found in schema cache. 42703: undefined_column.
 */
export function isMissingColumnError(error: { code?: string; message?: string } | null): boolean {
    if (!error) return false;
    if (error.code === 'PGRST204' || error.code === '42703') return true;
    const msg = error.message || '';
    return /could not find the .* column/i.test(msg) || /column .* does not exist/i.test(msg);
}
