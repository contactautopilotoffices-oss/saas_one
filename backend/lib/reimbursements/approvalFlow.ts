// Loads approval flows and people for monthly reimbursement claims. The rules live in approvalRules.ts.
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import type { Person } from '@/frontend/lib/reimbursements/monthly';
import { chooseFlow, homeProperty, type FlowRow, type ResolvedFlow } from './approvalRules';

export * from './approvalRules';

export async function loadFlows(org: string) {
    return supabaseAdmin.from('reimbursement_approval_flows')
        .select('property_id, steps, payer_ids, updated_at').eq('organization_id', org);
}

export async function requesterPropertyIds(org: string, userId: string) {
    const { data, error } = await supabaseAdmin.from('property_memberships')
        .select('property_id, role').eq('organization_id', org).eq('user_id', userId).eq('is_active', true);
    if (error) return { error };
    return { ids: (data ?? []).filter(row => row.role && !/tenant|vendor/i.test(row.role)).map(row => row.property_id as string) };
}

export async function resolveFlowFor(org: string, userId: string): Promise<{ flow: ResolvedFlow } | { error: { code?: string; message: string } }> {
    const [memberships, flows] = await Promise.all([requesterPropertyIds(org, userId), loadFlows(org)]);
    if ('error' in memberships && memberships.error) return { error: memberships.error };
    if (flows.error) return { error: flows.error };
    const propertyId = homeProperty((memberships as { ids: string[] }).ids);
    return { flow: chooseFlow((flows.data ?? []) as FlowRow[], propertyId) };
}

export async function peopleByIds(ids: string[]): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const unique = [...new Set(ids.filter(Boolean))];
    for (let offset = 0; offset < unique.length; offset += 200) {
        const { data } = await supabaseAdmin.from('users').select('id, full_name, email').in('id', unique.slice(offset, offset + 200));
        for (const user of data ?? []) names.set(user.id, user.full_name || user.email || 'User');
    }
    return names;
}

export const toPeople = (ids: string[], names: Map<string, string>): Person[] =>
    ids.map(id => ({ id, full_name: names.get(id) || 'Unknown user' }));
