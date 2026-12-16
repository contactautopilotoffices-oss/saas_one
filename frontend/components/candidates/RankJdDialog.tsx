'use client';

import React, { useEffect, useState } from 'react';
import type { SearchFilters } from '@/backend/lib/candidates/filters';
import type { Position } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { likelyPosition } from './ranked';
import { BTN_PRIMARY, BTN_SECONDARY, Dialog, INPUT, Spinner, useUi } from './ui';

type PickerPosition = Pick<Position, 'id' | 'title' | 'designation' | 'location' | 'openings'>;

/*
 * Owner 2026-12-16, after the Legal Executive test: a ranking with no job description compared candidates with the
 * filters alone ("Resume sourced for: Legal Executive (HO)"), which every candidate in the list already matches, and
 * missed most of the right people. So "Rank with AI" without a JD asks first which open position the search is for.
 * Its JD (and its preferences) are used for the ranking only: HR's filters stay exactly as they are.
 */
export default function RankJdDialog({ orgId, filters, onRank, onClose }: {
    orgId: string;
    filters: SearchFilters;
    /** The chosen position, with its JD; null to rank against the filters only. */
    onRank: (position: Position | null) => void;
    onClose: () => void;
}) {
    const { notify, reportError } = useUi();
    const [positions, setPositions] = useState<PickerPosition[] | null>(null);
    const [value, setValue] = useState('');
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const ctrl = new AbortController();
        void api<{ positions: PickerPosition[] }>(`/api/candidates/positions${qs({ orgId, view: 'picker' })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            const list = res.ok ? res.data.positions : [];
            setPositions(list);
            setValue(likelyPosition(list, filters));
        });
        return () => ctrl.abort();
        // The list is read once when the dialog opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [orgId]);

    const rankAgainst = async () => {
        if (!value) return;
        setBusy(true);
        // The list leaves the JD text out; the position itself carries it.
        const res = await api<{ position: Position }>(`/api/candidates/positions/${encodeURIComponent(value)}${qs({ orgId })}`);
        setBusy(false);
        if (!res.ok) { notify(res.error, 'error'); if (res.noAccess) reportError(res); return; }
        if (!res.data.position.jdText?.trim()) { notify(`${res.data.position.title} has no job description saved. Pick another position, or paste the JD in the search box.`, 'error'); return; }
        onRank(res.data.position);
    };

    return (
        <Dialog
            open onClose={() => { if (!busy) onClose(); }} labelId="rank-jd-title" size="md"
            title="Rank against which job?"
            description="The AI ranks best when it can compare each resume with a job description. Without one it only sees your filters, which every candidate here already matches."
            footer={<>
                <button type="button" className={BTN_SECONDARY} disabled={busy} onClick={() => onRank(null)}>Rank without a JD</button>
                <button type="button" className={BTN_PRIMARY} disabled={busy || !value} onClick={() => void rankAgainst()}>
                    {busy && <Spinner />}Rank against this position
                </button>
            </>}
        >
            {positions === null ? <p className="flex items-center gap-2 text-sm text-text-secondary"><Spinner />Loading the open positions…</p>
                : positions.length === 0 ? <p className="text-sm text-text-secondary">There are no open positions. Close this and use “Paste a job description” in the search box, or rank without a JD.</p>
                : (
                    <div className="space-y-2">
                        <label htmlFor="rank-jd-position" className="block text-[13px] font-semibold text-text-primary">Open position</label>
                        <select id="rank-jd-position" value={value} onChange={e => setValue(e.target.value)} disabled={busy} className={INPUT}>
                            <option value="">Pick the position this search is for…</option>
                            {positions.map(p => <option key={p.id} value={p.id}>{p.title}{p.location ? ` · ${p.location}` : ''}{p.openings > 1 ? ` · ${p.openings} openings` : ''}</option>)}
                        </select>
                        <p className="text-xs text-text-secondary">Your filters stay as they are. The position’s job description and preferences are used to score the candidates.</p>
                    </div>
                )}
        </Dialog>
    );
}
