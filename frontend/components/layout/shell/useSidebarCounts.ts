'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { createClient } from '@/frontend/utils/supabase/client';
import { useAuth } from '@/frontend/context/AuthContext';

/**
 * Live "needs you" numbers for the app shell sidebar (owner 2026-12-17: "if any pending action is needed show that on
 * sidebar options, show numbers"). Read only, from sources the app already has, so no new table:
 *   pa:<domain>   open rows of the caller's pending_actions inbox (GET /api/pending-actions), counted per domain:
 *                 po_approval, aop_bounty, invoice_control, electricity_dispute, electricity_payment, ...
 *   tickets:mine  open requests assigned to the caller (tickets.assigned_to = me, not resolved / closed / awaiting validation)
 *   petty_cash    petty cash items waiting on the caller (GET /api/petty-cash/pending-actions)
 *   hr:assigned   HR requests / grievances assigned to the caller and still open (hr_tickets.assigned_to_user_id)
 *   hr:reply      the caller's own grievances where HR is waiting on their reply (status awaiting_employee_response)
 * A menu row asks for one of these keys with ShellNavItem.countKey. A source that fails simply shows no number.
 *
 * Owner 2026-12-17: "Needs you" lists the modules with a pending action for THIS USER, not what their role's menu
 * happens to contain. So the hook also returns `needs`: one entry per module with something waiting on the caller,
 * named after the module and linked to where it lives, whether or not the console has a row for it.
 */
export type SidebarCounts = Record<string, number>;

export interface NeedEntry {
    /** The count key (see above); a menu row with the same countKey is used to open it in place. */
    key: string;
    /** Module name shown in "Needs you". */
    label: string;
    count: number;
    /** Where it lives when no menu row matches (from the pending action's own deep link where there is one). */
    href?: string;
}

/** Names of the modules that write to the pending_actions inbox (domain -> name). Unknown domains are title-cased. */
const DOMAIN_LABELS: Record<string, string> = {
    po_approval: 'PO Approvals',
    aop_bounty: 'AOP Bounty',
    invoice_control: 'Invoice Control',
    electricity_dispute: 'Electricity disputes',
    electricity_payment: 'Electricity payments',
};
const domainLabel = (d: string) => DOMAIN_LABELS[d] || d.replace(/[_-]+/g, ' ').replace(/^\w/, c => c.toUpperCase());

const REFRESH_MS = 120_000;
/** Coming back to the tab refreshes the numbers, but not more than once in this window. */
const FOCUS_MIN_GAP_MS = 30_000;
const DONE_STATUSES = '(resolved,closed,pending_validation)';
const HR_DONE_STATUSES = '(resolved,closed,cancelled)';

export function useSidebarCounts(): { counts: SidebarCounts; needs: NeedEntry[]; orgId: string } {
    const { user, membership } = useAuth();
    const params = useParams();
    const orgId = (typeof params?.orgId === 'string' ? params.orgId : '') || membership?.org_id || '';
    const userId = user?.id || '';
    const supabase = useMemo(() => createClient(), []);
    const [state, setState] = useState<{ counts: SidebarCounts; needs: NeedEntry[] }>({ counts: {}, needs: [] });
    const lastLoad = useRef(0);

    useEffect(() => {
        if (!userId) return;
        let cancelled = false;

        const load = async () => {
            lastLoad.current = Date.now();
            const next: SidebarCounts = {};
            const links: Record<string, string> = {};
            const [inbox, tickets, petty, hrAssigned, hrReply] = await Promise.allSettled([
                fetch('/api/pending-actions').then(r => (r.ok ? r.json() : null)),
                supabase.from('tickets').select('id', { count: 'exact', head: true })
                    .eq('assigned_to', userId).not('status', 'in', DONE_STATUSES),
                orgId
                    ? fetch(`/api/petty-cash/pending-actions?org_id=${encodeURIComponent(orgId)}`).then(r => (r.ok ? r.json() : null))
                    : Promise.resolve(null),
                supabase.from('hr_tickets').select('id', { count: 'exact', head: true })
                    .eq('assigned_to_user_id', userId).not('status', 'in', HR_DONE_STATUSES),
                supabase.from('hr_tickets').select('id', { count: 'exact', head: true })
                    .eq('raised_by_user_id', userId).eq('status', 'awaiting_employee_response'),
            ]);
            if (inbox.status === 'fulfilled' && Array.isArray(inbox.value?.actions)) {
                // Newest first, so each module links to its most recent item.
                for (const a of inbox.value.actions as Array<{ domain?: string; deep_link?: string }>) {
                    if (!a?.domain) continue;
                    const key = `pa:${a.domain}`;
                    next[key] = (next[key] || 0) + 1;
                    if (!links[key] && typeof a.deep_link === 'string' && a.deep_link.startsWith('/')) links[key] = a.deep_link;
                }
            }
            if (tickets.status === 'fulfilled' && !tickets.value.error && typeof tickets.value.count === 'number') {
                next['tickets:mine'] = tickets.value.count;
            }
            if (petty.status === 'fulfilled' && Array.isArray(petty.value?.actions)) {
                next.petty_cash = petty.value.actions.length;
            }
            if (hrAssigned.status === 'fulfilled' && !hrAssigned.value.error && typeof hrAssigned.value.count === 'number') {
                next['hr:assigned'] = hrAssigned.value.count;
            }
            if (hrReply.status === 'fulfilled' && !hrReply.value.error && typeof hrReply.value.count === 'number') {
                next['hr:reply'] = hrReply.value.count;
            }

            // "Needs you": every module with something waiting on this person, in a fixed order.
            const needs: NeedEntry[] = [];
            const add = (key: string, label: string, href?: string) => { if ((next[key] || 0) > 0) needs.push({ key, label, count: next[key], href }); };
            add('tickets:mine', 'Requests', orgId ? `/${orgId}/dashboard?tab=requests` : undefined);
            add('hr:assigned', 'HR requests & grievances', orgId ? `/${orgId}/hr-tickets?tab=tickets` : undefined);
            add('hr:reply', 'Grievances awaiting your reply', orgId ? `/${orgId}/hr-tickets?tab=tickets` : undefined);
            add('petty_cash', 'Petty Cash', orgId ? `/${orgId}/petty-cash` : undefined);
            Object.keys(next).filter(k => k.startsWith('pa:')).sort().forEach(k => add(k, domainLabel(k.slice(3)), links[k]));

            const nextState = { counts: next, needs };
            // Keep the same object when nothing changed, so the sidebar does not redraw for nothing.
            if (!cancelled) setState(prev => (JSON.stringify(prev) === JSON.stringify(nextState) ? prev : nextState));
        };

        load();
        const timer = window.setInterval(load, REFRESH_MS);
        const onFocus = () => { if (Date.now() - lastLoad.current > FOCUS_MIN_GAP_MS) load(); };
        window.addEventListener('focus', onFocus);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
            window.removeEventListener('focus', onFocus);
        };
    }, [supabase, userId, orgId]);

    return { counts: state.counts, needs: state.needs, orgId };
}

/** The number for one row: its own count if the console gave one, else the live count for its key(s). */
export function countFor(counts: SidebarCounts, count?: number, countKey?: string | string[]): number {
    if (typeof count === 'number') return count;
    if (!countKey) return 0;
    const keys = Array.isArray(countKey) ? countKey : [countKey];
    return keys.reduce((sum, k) => sum + (counts[k] || 0), 0);
}
