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
 * A menu row asks for one of these keys with ShellNavItem.countKey. A source that fails simply shows no number.
 */
export type SidebarCounts = Record<string, number>;

/** Where a "needs you" row goes when the menu row draws itself and has no link of its own. */
export const NEEDS_HREF: Record<string, (orgId: string) => string> = {
    petty_cash: orgId => `/${orgId}/petty-cash`,
};

const REFRESH_MS = 120_000;
/** Coming back to the tab refreshes the numbers, but not more than once in this window. */
const FOCUS_MIN_GAP_MS = 30_000;
const DONE_STATUSES = '(resolved,closed,pending_validation)';

export function useSidebarCounts(): { counts: SidebarCounts; orgId: string } {
    const { user, membership } = useAuth();
    const params = useParams();
    const orgId = (typeof params?.orgId === 'string' ? params.orgId : '') || membership?.org_id || '';
    const userId = user?.id || '';
    const supabase = useMemo(() => createClient(), []);
    const [counts, setCounts] = useState<SidebarCounts>({});
    const lastLoad = useRef(0);

    useEffect(() => {
        if (!userId) return;
        let cancelled = false;

        const load = async () => {
            lastLoad.current = Date.now();
            const next: SidebarCounts = {};
            const [inbox, tickets, petty] = await Promise.allSettled([
                fetch('/api/pending-actions').then(r => (r.ok ? r.json() : null)),
                supabase.from('tickets').select('id', { count: 'exact', head: true })
                    .eq('assigned_to', userId).not('status', 'in', DONE_STATUSES),
                orgId
                    ? fetch(`/api/petty-cash/pending-actions?org_id=${encodeURIComponent(orgId)}`).then(r => (r.ok ? r.json() : null))
                    : Promise.resolve(null),
            ]);
            if (inbox.status === 'fulfilled' && Array.isArray(inbox.value?.actions)) {
                for (const a of inbox.value.actions as Array<{ domain?: string }>) {
                    if (!a?.domain) continue;
                    const key = `pa:${a.domain}`;
                    next[key] = (next[key] || 0) + 1;
                }
            }
            if (tickets.status === 'fulfilled' && !tickets.value.error && typeof tickets.value.count === 'number') {
                next['tickets:mine'] = tickets.value.count;
            }
            if (petty.status === 'fulfilled' && Array.isArray(petty.value?.actions)) {
                next.petty_cash = petty.value.actions.length;
            }
            // Keep the same object when nothing changed, so the sidebar does not redraw for nothing.
            if (!cancelled) setCounts(prev => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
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

    return { counts, orgId };
}

/** The number for one row: its own count if the console gave one, else the live count for its key(s). */
export function countFor(counts: SidebarCounts, count?: number, countKey?: string | string[]): number {
    if (typeof count === 'number') return count;
    if (!countKey) return 0;
    const keys = Array.isArray(countKey) ? countKey : [countKey];
    return keys.reduce((sum, k) => sum + (counts[k] || 0), 0);
}
