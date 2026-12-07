import { supabaseAdmin } from '@/backend/lib/supabase/admin';

/**
 * Look up or insert a city by name (case-insensitive) and return its id and canonical name.
 * Returns null if cityName is empty or the cities table is not yet migrated.
 */
export async function ensureCity(cityName: string | null | undefined): Promise<{ id: string; name: string } | null> {
    const trimmed = cityName?.trim();
    if (!trimmed) return null;

    const { data: existing, error: selErr } = await supabaseAdmin
        .from('cities')
        .select('id, name')
        .ilike('name', trimmed)
        .limit(1)
        .maybeSingle();

    if (selErr) return null;
    if (existing) return existing;

    const { data: created, error: insErr } = await supabaseAdmin
        .from('cities')
        .insert({ name: trimmed })
        .select('id, name')
        .single();

    if (insErr) return null;
    return created;
}
