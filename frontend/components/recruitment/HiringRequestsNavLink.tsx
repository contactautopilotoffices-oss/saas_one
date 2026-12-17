'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useSearchParams } from 'next/navigation';
import { Briefcase } from 'lucide-react';
import { useAuth } from '@/frontend/context/AuthContext';
import { SHELL_ICON_CLASS, shellItemClass, shellLabelClass } from '@/frontend/components/layout/shell/shellLook';
import { pushDashboardTab } from '@/frontend/lib/dashboard/orgTabs';


const empty={canRaise:false,canOpen:false,pending:0};
const answers = new Map<string, Promise<typeof empty>>();
function canRaise(orgId: string, key: string): Promise<typeof empty> {
    let p = answers.get(key);
    if (!p) {
        p = fetch(`/api/recruitment/can-raise?orgId=${encodeURIComponent(orgId)}`, { cache: 'no-store' })
            .then(async res => { if (!res.ok) return empty; const body = await res.json(); return {canOpen:body?.canOpen===true,canRaise:body?.canRaise === true,pending:Number(body?.pending)||0}; })
            .catch(() => { answers.delete(key); return empty; });
        answers.set(key, p);
        void p.finally(() => { if (answers.get(key) === p) answers.delete(key); });
    }
    return p;
}

export function useHiringRequestsStatus(org: string, userId?: string) {
    const key = userId && org ? `${userId}:${org}` : '';
    const [shown, setShown] = useState<{ key: string; yes: typeof empty } | null>(null);
    useEffect(() => {
        if (!key) return;
        let live = true;
        let version = 0;
        const refresh = () => {
            if (document.visibilityState === 'hidden') return;
            const requested = ++version;
            void canRaise(org, key).then(yes => { if (live && version === requested) setShown({ key, yes }); });
        };
        const storage = (e: StorageEvent) => { if (e.key === 'hiring-permissions-changed') refresh(); };
        refresh();
        window.addEventListener('focus', refresh);
        document.addEventListener('visibilitychange', refresh);
        window.addEventListener('storage', storage);
        window.addEventListener('hiring-permissions-changed', refresh);
        const timer = window.setInterval(refresh, 30000);
        return () => { live = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh); window.removeEventListener('storage', storage); window.removeEventListener('hiring-permissions-changed', refresh); };
    }, [org, key]);
    return key && shown?.key === key ? shown.yes : empty;

}
export function useHiringRequestsPermission(org:string,userId?:string){return useHiringRequestsStatus(org,userId).canRaise;}
export default function HiringRequestsNavLink({ onNavigate, compact = false, rail = false, shell = false }: { onNavigate?: () => void; compact?: boolean; rail?: boolean; shell?: boolean } = {}) {
    const pathname = usePathname();
    const params = useParams();
    const searchParams = useSearchParams();
    const { membership, user } = useAuth();
    // Owner 2026-11-21: in every login but the tenant's; a property-only login (no organisation role) uses its property's organisation.
    const property = membership?.properties?.find(p => p.id === params?.propertyId);
    const org = (typeof params?.orgId === 'string' ? params.orgId : '') || property?.organization_id || membership?.org_id || membership?.properties?.find(p => p.organization_id)?.organization_id || '';
    const {canRaise:permitted,canOpen,pending} = useHiringRequestsStatus(org,user?.id);
    if (!permitted && !canOpen && !pending) return null;
    const label = 'Recruitment';

    // Owner 2026-12-17: on a console page (the org dashboard or a property console) Hiring requests open in place, in the
    // console's main area (PettyCashShell / PropertyFinanceSlot), instead of leaving for the Recruitment workspace.
    const inConsole = !!pathname && (/^\/(?:[^/]+\/)?dashboard$/.test(pathname) && !pathname.startsWith('/property/')
        || /^\/property\/[^/]+\/(dashboard|staff|mst|security|soft-service-manager)\/?$/.test(pathname));
    const active = !!pathname && (/\/recruitment(\/|$)/.test(pathname) || (inConsole && searchParams?.get('tab') === 'hiring-requests'));
    return (
        <Link
            onClick={event => {
                onNavigate?.();
                if (!inConsole || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                pushDashboardTab('hiring-requests');
            }}
            scroll={false}
            aria-current={active ? 'page' : undefined}
            title={label}
            href={`/${org}/recruitment`}
            className={shell ? shellItemClass(active, rail) : `flex items-center ${compact ? 'gap-2.5 px-2.5 rounded-lg' : 'gap-3 px-4 rounded-xl'} py-2.5 font-bold text-sm ${active ? 'bg-primary text-text-inverse shadow-sm' : 'text-text-secondary hover:bg-muted hover:text-text-primary'}`}
        >
            <Briefcase className={shell ? SHELL_ICON_CLASS : 'w-4 h-4 shrink-0'} />
            <span className={shell ? shellLabelClass(rail) : (rail ? 'sr-only' : '')}>{label}</span>{pending>0 && <span aria-label={pending+" pending"} className="rounded-full bg-primary/10 px-2 text-xs text-primary">{pending}</span>}
        </Link>
    );
}
