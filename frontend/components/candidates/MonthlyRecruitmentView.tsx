'use client';

import { useEffect, useState } from 'react';
import type { MonthlyRecruitmentPack } from '@/backend/lib/candidates/types';
import { api, qs } from './api';
import { K_BTN, K_BTN_PRIMARY, K_CARD, K_SECTION_TITLE, K_TABLE, K_TABLE_WRAP, K_TD, K_TH, K_TR, Loading, StatusPill } from './page-kit';

type PackResponse = { canReview: boolean; months: string[]; pack: MonthlyRecruitmentPack | null };
const endpoint = '/api/candidates/reports/monthly';
const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export default function MonthlyRecruitmentView({ orgId }: { orgId: string }) {
    const [month, setMonth] = useState('');
    const [data, setData] = useState<PackResponse | null>(null);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [reload, setReload] = useState(0);
    useEffect(() => {
        const ctrl = new AbortController();
        setError('');
        void api<PackResponse>(endpoint + qs({ orgId, ...(month ? { month } : {}) }), { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (res.ok) setData(res.data); else setError(res.error);
        });
        return () => ctrl.abort();
    }, [orgId, month, reload]);

    const review = async () => {
        const reportMonth = data?.pack?.month;
        if (!reportMonth) return;
        setBusy(true); setError('');
        const res = await api<{ pack: MonthlyRecruitmentPack }>(endpoint, { method: 'PATCH', json: { orgId, month: reportMonth } });
        setBusy(false);
        if (!res.ok) { setError(res.error); return; }
        setData(current => current?.pack?.month === reportMonth ? { ...current, pack: res.data.pack } : current);
    };
    if (!data) return error ? <section className={`${K_CARD} space-y-2 p-4`}><p role="alert">{error}</p><button type="button" className={K_BTN} onClick={() => setReload(n => n + 1)}>Retry</button></section> : <Loading />;
    const pack = data.pack;
    if (!pack) return <section className={`${K_CARD} p-4`}><h3 className={K_SECTION_TITLE}>Monthly recruitment pack</h3><p className="mt-1 text-sm text-text-secondary">{data.canReview ? 'The monthly pack is generated on the first working day of the next month.' : 'Reviewed packs will appear here.'}</p></section>;
    const { metrics, openRoles, hires, funnel } = pack.report;
    const sections: { title: string; headings: string[]; rows: (string | number | null)[][] }[] = [
        { title: 'Open roles', headings: ['Role', 'Department', 'Recruiter', 'Working days open', 'Candidates'],
            rows: openRoles.map(r => [r.role, r.department, r.recruiter, r.workingDaysOpen, r.candidates]) },
        { title: 'Hires', headings: ['Role', 'Department', 'Source', 'Joined'], rows: hires.map(r => [r.role, r.department, r.source, r.joined]) },
        { title: 'Funnel', headings: ['Stage', 'Reached', 'Advanced', 'Rejected'], rows: funnel.map(r => [r.column, r.reached, r.advanced, r.rejected]) },
        { title: 'Sources', headings: ['Source', 'Sourced', 'Shortlisted', 'Interviewed', 'Joined'],
            rows: metrics.sourceEffectiveness.map(r => [r.source, r.sourced, r.shortlisted, r.interviewed, r.joined]) },
        { title: 'Offer outcomes', headings: ['Measure', 'Value'], rows: [
            ['Released', metrics.offerAcceptance.released], ['Accepted', metrics.offerAcceptance.accepted], ['Declined', metrics.offerAcceptance.declined],
            ['Waiting', metrics.offerAcceptance.waiting], ['Acceptance rate (%)', metrics.offerAcceptance.ratePct], ['Dropped', metrics.offerDrop.dropped],
            ['Drop rate (%)', metrics.offerDrop.ratePct], ...metrics.offerDrop.reasons.map(r => [r.reason, r.count]),
        ] },
    ];
    return <section className={`${K_CARD} space-y-4 p-4`} aria-label="Monthly recruitment pack">
        <div className="flex flex-wrap items-end justify-between gap-2">
            <div className="space-y-1">
                <h3 className={K_SECTION_TITLE}>Monthly recruitment pack</h3>
                <label className="flex items-center gap-2 text-sm">Month<select value={month || pack.month} disabled={busy}
                    onChange={e => setMonth(e.target.value)} className="rounded-md border border-border bg-surface p-2">
                    {data.months.map(key => <option key={key} value={key}>{monthLabel(key)}</option>)}
                </select></label>
            </div>
            <StatusPill tone={pack.reviewedAt ? 'green' : 'amber'}>{pack.reviewedAt ? 'Reviewed' : 'Awaiting HR Head review'}</StatusPill>
        </div>
        {error && <p role="alert" className="text-sm text-error">{error}</p>}
        {sections.map(section => <details key={section.title} className="rounded-md border border-border px-3 py-2">
            <summary className="cursor-pointer text-sm font-semibold">{section.title}</summary>
            {section.rows.length ? <div className={K_TABLE_WRAP}><table className={K_TABLE}>
                <thead><tr>{section.headings.map(h => <th key={h} scope="col" className={K_TH}>{h}</th>)}</tr></thead>
                <tbody>{section.rows.map((row, i) => <tr key={i} className={K_TR}>{row.map((value, j) => <td key={j} className={K_TD}>{value ?? '—'}</td>)}</tr>)}</tbody>
            </table></div> : <p className="mt-1 text-sm text-text-secondary">No entries this month.</p>}
        </details>)}
        {pack.reviewedAt ? <a className={K_BTN} href={endpoint + qs({ orgId, month: pack.month, download: '1' })}>Download Excel</a>
            : data.canReview && <button type="button" className={K_BTN_PRIMARY} disabled={busy || !!month && month !== pack.month} onClick={() => void review()}>Mark pack reviewed</button>}
    </section>;
}
