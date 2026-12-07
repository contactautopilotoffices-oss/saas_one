import { supabaseAdmin } from '@/backend/lib/supabase/admin';

/**
 * A property_id for a notification row.
 *
 * NotificationService.send() resolves one for every notification it writes,
 * falling back to the organization's first property and then to any property
 * at all (backend/services/NotificationService.ts). Code only reaches that
 * hard for a column the table insists on, and the ABM alerts are the one path
 * that would otherwise omit it: a reply alert that fails to insert is an alert
 * nobody receives, discovered on the first real reply rather than in a test.
 *
 * So ABM follows the same resolution. If no property can be found the field is
 * left null, which is no worse than omitting it.
 *
 * Cached for the life of the process: it is the same answer every time and the
 * hourly cron would otherwise look it up on every run.
 */
const cache = new Map<string, string | null>();

export async function notificationPropertyId(organizationId: string | null | undefined): Promise<string | null> {
    const key = organizationId || '*';
    const hit = cache.get(key);
    if (hit !== undefined) return hit;

    let id: string | null = null;
    if (organizationId) {
        const { data } = await supabaseAdmin
            .from('properties')
            .select('id')
            .eq('organization_id', organizationId)
            .limit(1)
            .maybeSingle();
        id = (data as { id: string } | null)?.id ?? null;
    }
    if (!id) {
        const { data } = await supabaseAdmin.from('properties').select('id').limit(1).maybeSingle();
        id = (data as { id: string } | null)?.id ?? null;
    }

    cache.set(key, id);
    return id;
}

/** For tests. */
export function _resetPropertyCache(): void { cache.clear(); }
