'use client';

import React, { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import type { RecruitmentConfig } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { CARD, Spinner } from './ui';

/*
 * Owner 2026-12-08: while candidates are brought over from the old HR records, Tech can let HR users move them straight
 * to the stage they reached there, past interview rounds and scorecards that are not on the platform. Approvals still
 * apply. Saved on toggle in organization_settings.recruitment_config.freeStageMoves (/api/recruitment/settings).
 */
export default function PipelineMigrationSetting({ orgId }: { orgId: string }) {
    const [on, setOn] = useState<boolean | null>(null);
    const [canConfigure, setCanConfigure] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ config: RecruitmentConfig; canConfigure: boolean }>(`/api/recruitment/settings${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { setError(res.error); return; }
            setOn(!!res.data.config.freeStageMoves);
            setCanConfigure(res.data.canConfigure);
        });
        return () => ctrl.abort();
    }, [orgId]);

    const toggle = async (value: boolean) => {
        setBusy(true);
        setError('');
        const res = await api<{ config: RecruitmentConfig }>('/api/recruitment/settings', { method: 'PATCH', json: { orgId, freeStageMoves: value } });
        setBusy(false);
        if (!res.ok) { setError(res.error); return; }
        setOn(!!res.data.config.freeStageMoves);
    };

    if (on === null && !error) return <p className="flex items-center gap-x-2 text-sm text-text-tertiary"><Spinner className="h-3.5 w-3.5" />Loading the pipeline setting</p>;

    return (
        <section className={`${CARD} px-5 py-4`} aria-label="Move candidates from old HR records">
            <label className="flex items-center justify-between gap-4">
                <span className="min-w-0">
                    <span className="flex items-center gap-2 font-display text-lg font-semibold text-text-primary">
                        <History className="h-5 w-5 text-primary" aria-hidden />
                        Move candidates from old HR records
                    </span>
                    <span className="mt-1 block text-sm text-text-secondary">
                        While on, HR can drag candidates past interview rounds held before the platform. Approvals still apply.
                    </span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                    {busy && <Spinner className="h-3.5 w-3.5" />}
                    <input
                        type="checkbox"
                        role="switch"
                        className="org-switch"
                        checked={!!on}
                        disabled={busy || !canConfigure || on === null}
                        onChange={e => void toggle(e.target.checked)}
                    />
                </span>
            </label>
            {error && <p role="alert" className="mt-3 text-sm font-medium text-error">{error}</p>}
        </section>
    );
}
