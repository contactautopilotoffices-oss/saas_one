'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { api, qs } from '@/frontend/components/candidates/api';
import HiringRequestsPage from './HiringRequestsPage';

type Access = { hr: boolean; configure: boolean; reports: boolean; audit: boolean; requests: boolean; director?: boolean };

/**
 * Hiring requests inside the console the person is already in (owner 2026-12-17: moving between modules from the
 * sidebar should be instant, with no app reload). The sidebar's Recruitment row used to leave for the Recruitment
 * workspace, a separate full-screen app with its own sidebar; for the managers who reach it from a console it showed
 * only their hiring requests. This draws that same screen (HiringRequestsPage, embedded) in the console's main area,
 * with the same access check the workspace makes, and keeps a link to the full workspace for HR and directors.
 */
export default function HiringRequestsPanel({ orgId }: { orgId: string }) {
    const [state, setState] = useState<{ orgId: string; access: Access | null } | null>(null);

    useEffect(() => {
        const ctrl = new AbortController();
        api<Access>(`/api/recruitment/access${qs({ orgId })}`, { signal: ctrl.signal, timeoutMs: 15_000 })
            .then(res => { if (!ctrl.signal.aborted) setState({ orgId, access: res.ok ? res.data : null }); })
            .catch(() => { if (!ctrl.signal.aborted) setState({ orgId, access: null }); });
        return () => ctrl.abort();
    }, [orgId]);

    if (!state || state.orgId !== orgId) return <p role="status" className="p-4 sm:p-6 lg:p-8 text-sm text-text-secondary">Checking Recruitment access…</p>;
    const access = state.access;
    const fullWorkspace = !!(access?.hr || access?.director || access?.configure);

    return (
        <div className="space-y-4 p-4 sm:p-6 lg:p-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-black tracking-tight text-text-primary">Hiring requests</h2>
                {fullWorkspace && (
                    <Link href={`/${orgId}/recruitment`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-border px-3.5 py-2 text-xs font-bold text-text-primary transition-colors hover:bg-muted">
                        Open Recruitment workspace <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                    </Link>
                )}
            </div>
            <HiringRequestsPage orgId={orgId} mode={access?.reports ? 'hr' : 'manager'} embedded />
        </div>
    );
}
