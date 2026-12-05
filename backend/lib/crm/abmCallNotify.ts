import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { notificationPropertyId } from './abmNotifyShared';

/**
 * Tell the right BD person that a call is owed.
 *
 * "The right person" is whoever launched the campaign the lead came in on:
 * abm_campaign_requests.created_by. The ABM database has no owner column of
 * its own, and the launcher is the one person who certainly knows why these
 * people were chosen. If a campaign cannot be traced to a launcher (a lead
 * imported before the form existed, or a user since removed) the alert falls
 * back to every CRM admin, so a call is never silently owed to nobody.
 *
 * Dedup rides in deep_link, the same way reply alerts do: one notification
 * per lead per reason, however many hourly runs see the lead as due.
 */

export const ABM_CALL_NOTIFICATION_TYPE = 'abm_call_due';

export interface CallForNotify {
    id: string;
    first_name: string | null;
    last_name: string | null;
    company: string | null;
    designation: string | null;
    phone: string | null;
    campaign: string | null;
    reason: 'replied' | 'hot_window';
    /** Days left in the day 4–5 window, null for a reply. */
    daysLeft: number | null;
    /** Who launched the campaign, named in the alert so accountability is clear. */
    ownerName?: string | null;
}

export interface CampaignOwner {
    user_id: string;
    organization_id: string;
}

/**
 * Campaign name → the user who launched it. The most recent request wins when
 * a name has been reused. Optionally limited to one organization.
 */
export async function loadCampaignOwners(organizationId?: string): Promise<Map<string, CampaignOwner>> {
    const owners = new Map<string, CampaignOwner>();
    let q = supabaseAdmin
        .from('abm_campaign_requests')
        .select('campaign_name, created_by, organization_id, created_at')
        .not('created_by', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1000);
    if (organizationId) q = q.eq('organization_id', organizationId);

    const { data, error } = await q;
    // A missing table just means nothing can be traced; the caller falls back.
    if (error || !data) return owners;

    for (const r of data as { campaign_name: string; created_by: string; organization_id: string }[]) {
        const key = (r.campaign_name || '').trim().toLowerCase();
        if (key && !owners.has(key)) owners.set(key, { user_id: r.created_by, organization_id: r.organization_id });
    }
    return owners;
}

/**
 * The campaign names one organization has launched.
 *
 * Used to separate organizations when the ABM database has no
 * organization_id column of its own: a lead belongs to whichever organization
 * launched the campaign it came in on. The campaign requests live in this
 * app's database, which is properly tenant-scoped, so the separation holds
 * without any change to the ABM database. Lower-cased for comparison; the
 * original spellings are returned for use in a query filter.
 */
export async function loadOrgCampaignNames(organizationId: string): Promise<string[]> {
    const { data, error } = await supabaseAdmin
        .from('abm_campaign_requests')
        .select('campaign_name')
        .eq('organization_id', organizationId)
        .limit(2000);
    if (error || !data) return [];
    const names = new Set<string>();
    for (const r of data as { campaign_name: string | null }[]) {
        const n = (r.campaign_name || '').trim();
        if (n) names.add(n);
    }
    return Array.from(names);
}

export function ownerFor(owners: Map<string, CampaignOwner>, campaign: string | null): CampaignOwner | null {
    return owners.get((campaign || '').trim().toLowerCase()) ?? null;
}

export function callHeadline(c: CallForNotify): string {
    const name = [c.first_name, c.last_name].filter(Boolean).join(' ').trim() || 'A lead';
    if (c.reason === 'replied') return `Call ${name} today: they replied`;
    return c.daysLeft === 0
        ? `Last day to call ${name}`
        : `Call ${name}: day 4 call window is open`;
}

export function callBody(c: CallForNotify): string {
    const bits: string[] = [];
    if (c.company) bits.push(c.designation ? `${c.designation} at ${c.company}` : c.company);
    if (c.phone) bits.push(c.phone);
    if (c.campaign) bits.push(c.campaign);
    if (c.ownerName) bits.push(`campaign run by ${c.ownerName}`);
    bits.push(c.reason === 'replied' ? 'Log the call in the ABM tracker when done' : 'HOT lead, call on day 4 or 5 and log it');
    return bits.join(' · ');
}

function linkFor(c: CallForNotify): string {
    return `/crm/abm?call=${c.id}&why=${c.reason}`;
}

export async function notifyAbmCallsDue(calls: CallForNotify[]): Promise<{
    notified: number;
    to_owner: number;
    to_admins: number;
    error?: string;
}> {
    const out = { notified: 0, to_owner: 0, to_admins: 0 };
    if (calls.length === 0) return out;

    const links = calls.map(linkFor);
    const { data: existing } = await supabaseAdmin
        .from('notifications')
        .select('deep_link')
        .eq('notification_type', ABM_CALL_NOTIFICATION_TYPE)
        .in('deep_link', links);
    const announced = new Set((existing || []).map((n: { deep_link: string }) => n.deep_link));

    const fresh = calls.filter((c) => !announced.has(linkFor(c)));
    if (fresh.length === 0) return out;

    const owners = await loadCampaignOwners();

    // The whole BD team is told a call is due: one person's notification is
    // one person's holiday away from nobody calling. The owner is still named
    // in the body, so it is clear who is accountable for it.
    let admins: { user_id: string; organization_id: string }[] | null = null;
    const loadAdmins = async () => {
        if (admins) return admins;
        const { data } = await supabaseAdmin
            .from('organization_memberships')
            .select('user_id, organization_id, role')
            .eq('is_active', true)
            .in('role', ['bd_rep', 'bd_admin', 'bd_super_admin', 'org_admin', 'org_super_admin']);
        admins = (data || []) as { user_id: string; organization_id: string }[];
        return admins;
    };

    const rows: Record<string, unknown>[] = [];
    for (const c of fresh) {
        const base = {
            notification_type: ABM_CALL_NOTIFICATION_TYPE,
            title: callHeadline(c),
            message: callBody(c),
            deep_link: linkFor(c),
            is_read: false,
        };
        const owner = ownerFor(owners, c.campaign);
        const team = await loadAdmins();
        const recipients = new Map<string, { user_id: string; organization_id: string }>();
        if (owner) recipients.set(owner.user_id, owner);
        for (const a of team) {
            // Only the organization that owns the campaign, when it is known.
            if (owner && a.organization_id !== owner.organization_id) continue;
            if (!recipients.has(a.user_id)) recipients.set(a.user_id, a);
        }

        for (const r of recipients.values()) {
            rows.push({
                ...base,
                user_id: r.user_id,
                organization_id: r.organization_id,
                property_id: await notificationPropertyId(r.organization_id),
            });
        }
        if (owner) out.to_owner++; else out.to_admins++;
    }

    if (rows.length === 0) return out;
    const { error } = await supabaseAdmin.from('notifications').insert(rows);
    if (error) return { ...out, error: error.message };
    return { ...out, notified: rows.length };
}
