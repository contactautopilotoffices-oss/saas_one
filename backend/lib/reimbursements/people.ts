import { allRows } from '@/backend/lib/candidates/paged-rows';
import { isInternalPettyCashRole } from '@/backend/lib/pettyCash/access';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import type { VisibilityPerson } from '@/frontend/lib/reimbursements/visibility';

/** Active internal members eligible for approval assignments and visibility rules. */
export async function eligibleReimbursementPeople(org: string) {
    try {
        const memberships = await Promise.all(['organization_memberships', 'property_memberships'].map(table =>
            allRows<{ user_id: string; role: string }>((from, to) => supabaseAdmin.from(table).select('user_id, role')
                .eq('organization_id', org).eq('is_active', true).order('user_id').order('role').range(from, to))));
        const roles = new Map<string, Set<string>>();
        for (const member of memberships.flat()) {
            if (!isInternalPettyCashRole(member.role)) continue;
            const set = roles.get(member.user_id) ?? new Set<string>();
            set.add(member.role);
            roles.set(member.user_id, set);
        }
        const ids = [...roles.keys()];
        const people: VisibilityPerson[] = [];
        for (let offset = 0; offset < ids.length; offset += 200) {
            const { data, error } = await supabaseAdmin.from('users').select('id, full_name, email').in('id', ids.slice(offset, offset + 200));
            if (error) return { error };
            for (const user of data ?? []) people.push({ id: user.id, full_name: user.full_name || user.email || 'User', email: user.email, roles: [...(roles.get(user.id) ?? [])] });
        }
        people.sort((a, b) => a.full_name.localeCompare(b.full_name));
        return { people };
    } catch (error) {
        return { error: error as { code?: string; message: string } };
    }
}
