'use client';

import React, { useEffect, useState } from 'react';
import { AlarmClock, BadgeIndianRupee, BarChart3, BriefcaseBusiness, CalendarClock, ClipboardList, Clock3, Download, Hourglass, Percent, RefreshCw, Timer } from 'lucide-react';
import { INTERVIEW_STATUS_LABELS, OFFER_STATUS_LABELS, type RecruitmentDashboard, type RecruitmentReport } from '@/backend/lib/candidates/types';
import { useUi } from './ui';
import { api, qs } from './api';
import { downloadCsv as saveCsv,csvRecordCount, rowsToCsv as csv } from './export-csv';
import { exportWorkbook, databaseOverviewRows } from './export-xlsx';
import { AuditLog } from './PrivacyControls';
import MonthlyRecruitmentView from './MonthlyRecruitmentView';
import { EmptyBlock, K_BTN, K_BTN_GHOST, K_CARD, K_LABEL, K_SECTION_TITLE, K_TABLE, K_TABLE_WRAP, K_TD, K_TH, K_TR, KpiTile, Loading, PageHeader, Segmented, StatusPill } from './page-kit';

/*
 * The recruitment dashboard (owner 2026-11-21; spec "Dashboard views": Today for the recruiter; Roles for the HR Head
 * and Director, ageing roles first; Funnel for the HR Head). Each view exports to Excel (as CSV, which Excel opens).
 * Owner 2026-11-25: the workspace's "Reports" page; KPI tiles on top, only real numbers.
 */

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

function useAuditedCsv(orgId:string){
 const {notify}=useUi();
 return async(name:string,contents:string)=>{
 const r=await api('/api/candidates/audit',{json:{orgId,action:'export',count:csvRecordCount(contents),what:name}});
 if(!r.ok){notify('Export stopped: the audit record could not be saved.','error');return;}
 saveCsv(name,contents);
 };
}
export default function RecruitmentDashboardView({ orgId, restricted = false }: { orgId: string; restricted?: boolean }) {
    const downloadCsv=useAuditedCsv(orgId);
    const { notify } = useUi();
    const [report, setReport] = useState<'overview' | 'roles' | 'funnel' | 'sources' | 'monthly' | 'audit' | 'database'>('overview');
    const [role, setRole] = useState('');
    const [roleFunnel, setRoleFunnel] = useState<{ id: string; funnel: RecruitmentReport['funnel'] } | null>(null);
    const [funnelError, setFunnelError] = useState('');
    const [data, setData] = useState<RecruitmentDashboard | null>(null);
    const [error, setError] = useState('');
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<RecruitmentDashboard>(`/api/candidates/dashboard${qs({ orgId })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (!res.ok) { setError(res.error); return; }
            setError('');
            setData(res.data);
        });
        return () => ctrl.abort();
    }, [orgId, nonce]);
    useEffect(() => {
        if (!role) return;
        const ctrl = new AbortController();
        void api<{ funnel: RecruitmentReport['funnel'] }>(`/api/candidates/dashboard${qs({ orgId, funnelPosition: role })}`, { signal: ctrl.signal }).then(res => {
            if (ctrl.signal.aborted) return;
            if (res.ok) {setFunnelError('');setRoleFunnel({ id: role, funnel: res.data.funnel });} else setFunnelError(res.error);
        });
        return () => ctrl.abort();
    }, [orgId, role, nonce]);
    const refresh = <button type="button" onClick={() => setNonce(n => n + 1)} className={K_BTN}><RefreshCw className="h-4 w-4" aria-hidden />Refresh</button>;
    if (error) return <div className="space-y-5"><PageHeader title="Reports" actions={refresh} /><p role="alert" className={`${K_CARD} px-4 py-3 text-sm text-error`}>{error}</p></div>;
    if (!data) return <div className="space-y-5"><PageHeader title="Reports" /><Loading /></div>;
    const t = data.today;
    const ageing = data.roles.filter(r => r.ageing).length;
    const head = (title: string, onExport: () => void, sub?: string) => (
        <div className="flex flex-wrap items-start justify-between gap-2 px-5 pt-4">
            <div className="min-w-0">
                <h3 className={K_SECTION_TITLE}>{title}</h3>
                {sub && <p className="mt-0.5 text-xs text-text-tertiary">{sub}</p>}
            </div>
            <button type="button" onClick={onExport} className={K_BTN_GHOST} aria-label={`Export ${title} to Excel`}><Download className="h-4 w-4" aria-hidden />Excel</button>
        </div>
    );
    const exportToday = () => downloadCsv('recruitment-today.csv', csv([
        ['Section', 'Candidate', 'Detail', 'When / days'],
        ...t.interviews.map(i => ['Interview today', i.candidateName, `${i.round ?? ''} ${i.positionTitle ?? ''} (${INTERVIEW_STATUS_LABELS[i.status]})`, time(i.at)]),
        ...t.scorecardsPending.map(s => ['Scorecard pending', s.candidateName, `${s.panelName ?? ''} · ${s.round ?? ''}`, s.at.slice(0, 10)]),
        ...t.waiting.map(w => ['Screening overdue', w.candidateName, `${w.positionTitle} · ${w.stageName}`, w.days]),
        ...t.offersAwaiting.map(o => ['Offer waiting', o.candidateName, `${o.positionTitle ?? ''} · ${OFFER_STATUS_LABELS[o.status]}`, o.days]),
    ]));
    const funnel = role ? roleFunnel?.id === role ? roleFunnel.funnel : null
        : data.conversion ?? data.funnel.map(f => ({ column: f.column, reached: f.count, rejected: f.rejected, advanced: null }));
    const max = Math.max(1, ...(funnel ?? []).map(x => x.reached));
    const sources = data.metrics?.sourceEffectiveness ?? [];
    return (
        <div className="space-y-5">
            <PageHeader title="Reports"
                sub={`${data.roles.length} open ${data.roles.length === 1 ? 'role' : 'roles'}${ageing ? ` · ${ageing} ageing` : ''} · ${t.interviews.length} ${t.interviews.length === 1 ? 'interview' : 'interviews'} today`}
                actions={refresh} />

            <Segmented label="Report sections" value={report} onChange={setReport} options={[{value:'overview',label:'Hiring overview'}, {value:'roles',label:'Role health'}, {value:'funnel',label:'Conversion funnel'}, {value:'sources',label:'Sources'}, {value:'monthly',label:'Monthly pack'},{value:'database',label:'Database'}, ...(data.canViewAudit ? [{value:'audit' as const,label:'Activity & audit'}] : [])]} />
            {report==='database' && <section className={`${K_CARD} grid gap-3 p-4 sm:grid-cols-3`} aria-label="Database overview">
                <div className="sm:col-span-3">{head('Database overview', () => void exportWorkbook(orgId, 'recruitment-database.xlsx', databaseOverviewRows(data), message => notify(message, 'error')))}</div><KpiTile icon={BriefcaseBusiness} label="Total candidates" value={data.database?.total??'—'}/><KpiTile icon={CalendarClock} label="Added this month" value={data.database?.addedThisMonth??'—'}/><KpiTile icon={Percent} label="Database reuse" value={data.metrics?.databaseReuse.ratePct==null?'—':`${data.metrics.databaseReuse.ratePct}%`}/></section>}
            {!restricted && <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5" role="group" aria-label="Today at a glance">
                <KpiTile icon={CalendarClock} label="Interviews today" value={t.interviews.length} />
                <KpiTile icon={ClipboardList} label="Scorecards pending" value={t.scorecardsPending.length} />
                <KpiTile icon={Hourglass} label="Screening overdue" value={t.waiting.length} />
                <KpiTile icon={BadgeIndianRupee} label="Offers waiting" value={t.offersAwaiting.length} />
                <KpiTile icon={BriefcaseBusiness} label="Open roles" value={data.roles.length} note={ageing ? `${ageing} ageing` : undefined} />
            </div>}

            <section hidden={restricted || report !== 'overview'} className={`${K_CARD} pb-4`} aria-label="Today">
                {head('Today', exportToday)}
                <div className="mt-3 grid gap-x-6 gap-y-5 px-5 md:grid-cols-2">
                    <List title={`Interviews today · ${t.interviews.length}`} empty="No interviews today." items={t.interviews.map(i => [i.id, `${time(i.at)} · ${i.candidateName}`, `${i.round ?? 'Interview'} · ${i.positionTitle ?? ''} · ${INTERVIEW_STATUS_LABELS[i.status]}`])} />
                    <List title={`Scorecards pending · ${t.scorecardsPending.length}`} empty="Every scorecard is in." items={t.scorecardsPending.map((s, k) => [`${s.interviewId}-${k}`, `${s.panelName ?? 'Interviewer'} for ${s.candidateName}`, `${s.round ?? 'Interview'} on ${s.at.slice(0, 10)}`])} />
                    <List title={`Screening overdue · ${t.waiting.length}`} empty="Nobody waiting in the early rounds." items={t.waiting.slice(0, 30).map((w, k) => [`${w.candidateName}-${k}`, `${w.candidateName} · ${w.days} days`, `${w.positionTitle} · ${w.stageName}`])} />
                    <List title={`Offers waiting · ${t.offersAwaiting.length}`} empty="No offer waiting." items={t.offersAwaiting.map(o => [o.id, `${o.candidateName} · ${o.days} days`, `${o.positionTitle ?? ''} · ${OFFER_STATUS_LABELS[o.status]}`])} />
                </div>
            </section>

            <section hidden={report !== 'roles'} className={`${K_CARD} overflow-hidden`} aria-label="Roles">
                {head('Roles', () => downloadCsv('recruitment-roles.csv', csv([['Role', 'Location', 'Recruiter', 'Days open', 'Target days', 'Ageing', 'In pipeline', 'Next action'], ...data.roles.map(r => [r.title, r.location, r.recruiterName, r.daysOpen, r.targetDays, r.ageing ? 'yes' : 'no', r.inPipeline, r.nextAction])])), 'Ageing roles first')}
                {data.roles.length === 0 ? <EmptyBlock icon={BriefcaseBusiness} title="No open roles">Open roles show here with their age and next step.</EmptyBlock> : (
                    <div className={`${K_TABLE_WRAP} mt-3`}>
                        <table className={`${K_TABLE} min-w-[640px]`}>
                            <thead><tr><th scope="col" className={K_TH}>Role</th><th scope="col" className={K_TH}>Recruiter</th><th scope="col" className={K_TH}>Working days open</th><th scope="col" className={K_TH}>In pipeline</th><th scope="col" className={K_TH}>Next action</th></tr></thead>
                            <tbody>
                                {data.roles.map(r => (
                                    <tr key={r.id} className={K_TR}>
                                        <td className={K_TD}><span className="font-semibold text-text-primary">{r.title}</span>{r.location ? <span className="text-text-secondary"> · {r.location}</span> : null} {r.ageing && <StatusPill tone="amber">Ageing</StatusPill>}</td>
                                        <td className={`${K_TD} text-text-secondary`}>{r.recruiterName ?? <span className="font-medium text-amber-800 dark:text-amber-300">Not assigned</span>}</td>
                                        <td className={`${K_TD} whitespace-nowrap font-medium tabular-nums ${r.ageing ? 'text-red-700 dark:text-red-400' : 'text-text-primary'}`}>{r.daysOpen} <span className="text-xs font-normal text-text-tertiary">of {r.targetDays}</span></td>
                                        <td className={`${K_TD} font-medium tabular-nums text-text-primary`}>{r.inPipeline}</td>
                                        <td className={`${K_TD} text-text-secondary`}>{r.nextAction}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <div hidden={report !== 'overview'}>{data.metrics && <Metrics orgId={orgId} m={data.metrics} />}</div>

            <section hidden={report !== 'funnel'} className={`${K_CARD} pb-4`} aria-label="Funnel">
                {head('Funnel', () => downloadCsv('recruitment-funnel.csv', csv([['Round', 'Reached', 'Advanced later', 'Rejected'], ...(funnel ?? []).map(f => [f.column, f.reached, f.advanced, f.rejected])])), 'Candidates who entered the pipeline in the last 90 days.')}
                <label className="mx-5 mt-2 flex flex-wrap items-center gap-2 text-sm">Role<select value={role} onChange={e => { setRole(e.target.value); setFunnelError(''); }} className="rounded-md border border-border bg-surface p-2">
                    <option value="">All roles</option>{(data.conversionRoles ?? data.roles.map(r => ({ id: r.id, role: r.title, location: r.location }))).map(r => <option key={r.id} value={r.id}>{r.role}{r.location ? ` · ${r.location}` : ''}</option>)}
                </select></label>
                {funnelError ? <p role="alert" className="px-5 text-sm text-error">{funnelError}</p> : !funnel ? <Loading /> : funnel.length === 0 ? <EmptyBlock icon={BarChart3} title="No rounds yet">The funnel fills as people move through the pipeline.</EmptyBlock> : (
                    <ul className="mt-4 space-y-2.5 px-5">
                        {funnel.map(f => (
                            <li key={f.column} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-x-3 text-sm sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto]">
                                <span className="truncate text-text-primary" title={f.column}>{f.column}</span>
                                <span className="h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden><span className="block h-full rounded-full bg-primary" style={{ width: `${(f.reached / max) * 100}%` }} /></span>
                                <span className="text-right"><span className="font-semibold tabular-nums text-text-primary">{f.reached} reached</span><span className="text-xs text-text-tertiary">{f.advanced !== null ? ` · ${f.advanced} advanced` : ''} · {f.rejected} rejected</span></span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section hidden={report !== 'sources'} className={`${K_CARD} pb-4`} aria-label="Source effectiveness">
                {head('Source effectiveness', () => downloadCsv('recruitment-sources.csv', csv([['Source', 'Sourced', 'Shortlisted', 'Interviewed', 'Joined'], ...sources.map(r => [r.source, r.sourced, r.shortlisted, r.interviewed, r.joined])])), 'Recruitment activity by source in the last 90 days.')}
                {!sources.length ? <EmptyBlock icon={BarChart3} title="No sources recorded" /> : <div className={K_TABLE_WRAP}><table className={K_TABLE}>
                    <thead><tr>{['Source', 'Sourced', 'Shortlisted', 'Interviewed', 'Joined'].map(label => <th key={label} className={K_TH} scope="col">{label}</th>)}</tr></thead>
                    <tbody>{sources.map(r => <tr key={r.source} className={K_TR}><th scope="row" className={`${K_TD} text-left font-medium`}>{r.source}</th>{[r.sourced, r.shortlisted, r.interviewed, r.joined].map((n, i) => <td key={i} className={K_TD}>{n}</td>)}</tr>)}</tbody>
                </table></div>}
            </section>

            {report === 'monthly' && <MonthlyRecruitmentView orgId={orgId} />}

            {/* Owner 2026-11-24 (product safety): exports, salary and offer changes, data removals. */}
            {data.canViewAudit && report === 'audit' && <AuditLog orgId={orgId} />}
        </div>
    );
}

/** Owner 2026-11-24: the last 90 days at a glance. */
function Metrics({ m,orgId }: {orgId:string; m: NonNullable<RecruitmentDashboard['metrics']> }) {
    const downloadCsv=useAuditedCsv(orgId);
    const hours = (h: number | null) => (h === null ? '—' : h >= 48 ? `${Math.round(h / 24 * 10) / 10} days` : `${h} h`);
    const exportMetrics = () => downloadCsv('recruitment-metrics.csv', csv([
        ['Measure', 'Value', 'Note'],
        ['Time to fill (days)', m.timeToFill.days, `${m.timeToFill.offers} offers`],
        ['Time to hire (days)', m.timeToHire?.days ?? null, `${m.timeToHire?.offers ?? 0} offers`],
        ['Offer acceptance (%)', m.offerAcceptance.ratePct, `${m.offerAcceptance.accepted} accepted, ${m.offerAcceptance.declined} declined, ${m.offerAcceptance.waiting} waiting`],
        ['Offer drop (%)', m.offerDrop?.ratePct ?? null, `${m.offerDrop?.dropped ?? 0} drops`],
        ['Database reuse (%)', m.databaseReuse?.ratePct ?? null, `${m.databaseReuse?.reused ?? 0} pipelines with an existing candidate`],
        ['Interview feedback (days)', m.feedbackTurnaround?.days ?? null, `${m.feedbackTurnaround?.scorecards ?? 0} scorecards`],
        ['Hiring request approval (hours)', m.approvalTurnaround.requisitionHours, `${m.approvalTurnaround.requisitions} requests`],
        ['Offer approval (hours)', m.approvalTurnaround.offerHours, `${m.approvalTurnaround.offers} offers`],
        ...m.rejectionReasons.map(r => ['Rejection reason', r.count, [r.stage, r.reason].filter(Boolean).join(' · ')]),
        ...(m.offerDrop?.reasons ?? []).map(r => ['Offer drop reason', r.count, r.reason]),
        ...(m.timeToFillBreakdown ?? []).map(r => ['Time to fill (days)', r.days, [r.role, r.department, r.recruiter, `${r.offers} offers`].filter(Boolean).join(' · ')]),
        ...(m.timeToHireBreakdown ?? []).map(r => ['Time to hire (days)', r.days, `${r.role} · ${r.source} · ${r.offers} offers`]),
        ...(m.feedbackTurnaround?.byPanel ?? []).map(r => ['Feedback by panel member (days)', r.days, `${r.panel} · ${r.scorecards} scorecards`]),
        ...(m.approvalByApprover ?? []).map(r => ['Approval by person (hours)', r.hours, `${r.kind} · ${r.approver} · ${r.count} approvals`]),
        ...m.recruiterLoad.map(r => ['Recruiter load', r.inPipeline, `${r.recruiter}: ${r.openRoles} roles, ${r.ageing} ageing`]),
    ]));
    return (
        <section className="space-y-3" aria-label="Metrics">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className={K_SECTION_TITLE}>The last {m.periodDays} days</h3>
                <button type="button" onClick={exportMetrics} className={K_BTN_GHOST} aria-label="Export the metrics to Excel"><Download className="h-4 w-4" aria-hidden />Excel</button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <KpiTile icon={Timer} label="Time to fill" value={m.timeToFill.days === null ? '—' : `${m.timeToFill.days} days`} note={`request approval to acceptance · ${m.timeToFill.offers} offers`} />
                <KpiTile icon={Timer} label="Time to hire" value={m.timeToHire?.days == null ? '—' : `${m.timeToHire.days} days`} note={`pipeline entry to acceptance · ${m.timeToHire?.offers ?? 0} offers`} />
                <KpiTile icon={Percent} label="Offer acceptance" value={m.offerAcceptance.ratePct === null ? '—' : `${m.offerAcceptance.ratePct}%`} note={`${m.offerAcceptance.accepted} accepted of ${m.offerAcceptance.released} released`} />
                <KpiTile icon={Percent} label="Offer drop rate" value={m.offerDrop?.ratePct == null ? '—' : `${m.offerDrop.ratePct}%`} note={`${m.offerDrop?.dropped ?? 0} drops · ${m.offerDrop?.accepted ?? 0} accepted`} />
                <KpiTile icon={BriefcaseBusiness} label="Database reuse" value={m.databaseReuse?.ratePct == null ? '—' : `${m.databaseReuse.ratePct}%`} note={`${m.databaseReuse?.reused ?? 0} of ${m.databaseReuse?.pipelines ?? 0} pipelines`} />
                <KpiTile icon={ClipboardList} label="Interview feedback" value={m.feedbackTurnaround?.days == null ? '—' : `${m.feedbackTurnaround.days} days`} note={`${m.feedbackTurnaround?.scorecards ?? 0} submitted scorecards`} />
                <KpiTile icon={Clock3} label="Hiring request approval" value={hours(m.approvalTurnaround.requisitionHours)} note={`submit to decision · ${m.approvalTurnaround.requisitions} requests`} />
                <KpiTile icon={AlarmClock} label="Offer approval" value={hours(m.approvalTurnaround.offerHours)} note={`proposal to final approval · ${m.approvalTurnaround.offers} offers`} />
            </div>
            <div className={`${K_CARD} grid gap-x-6 gap-y-5 px-5 py-4 md:grid-cols-2`}>
                <List title="Rejection reasons" empty="No rejections in this time." items={m.rejectionReasons.map(r => [`${r.stage}/${r.reason}`, `${r.count} · ${r.reason}`, r.stage ?? ''])} />
                <List title="Offer drop reasons" empty="No drops in this time." items={(m.offerDrop?.reasons ?? []).map(r => [r.reason, `${r.count} · ${r.reason}`, ''])} />
                <List title="Feedback by panel member" empty="No submitted scorecards." items={(m.feedbackTurnaround?.byPanel ?? []).map(r => [r.panel, `${r.panel} · ${r.days ?? '—'} days`, `${r.scorecards} scorecards`])} />
                <List title="Approval turnaround by approver" empty="No approvals in this time." items={(m.approvalByApprover ?? []).map(r => [`${r.kind}/${r.approver}`, `${r.approver} · ${hours(r.hours)}`, `${r.kind} · ${r.count} approvals`])} />
                <List title="Recruiter load (open roles)" empty="No open roles." items={m.recruiterLoad.map(r => [r.recruiter, `${r.recruiter} · ${r.inPipeline} in pipeline`, `${r.openRoles} roles${r.ageing ? ` · ${r.ageing} ageing` : ''}`])} />
            </div>
        </section>
    );
}

function List({ title, empty, items }: { title: string; empty: string; items: [string, string, string][] }) {
    return (
        <div className="min-w-0">
            <p className={K_LABEL}>{title}</p>
            {items.length === 0 ? <p className="mt-2 text-sm text-text-tertiary">{empty}</p> : (
                <ul className="mt-1.5 divide-y divide-border">{items.map(([k, a, b]) => <li key={k} className="py-2 text-sm"><span className="font-medium text-text-primary">{a}</span>{b && <span className="block text-xs text-text-tertiary">{b}</span>}</li>)}</ul>
            )}
        </div>
    );
}
