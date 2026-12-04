'use client';

import React, { useEffect, useId, useState } from 'react';
import { DoorOpen, Plus, RefreshCw, X } from 'lucide-react';
import type { ExitConfig, ExitDetail, ExitInput, ExitPerson, ExitStatus, ExitTask, ExitTaskKind, ExitWorkspace } from '@/backend/lib/hr-exit/workflow';
import { api, qs } from '@/frontend/components/candidates/api';
import { formatDate } from '@/frontend/components/candidates/format';
import { Dialog, Spinner } from '@/frontend/components/candidates/ui';
import {
    EmptyBlock, K_AREA, K_BTN, K_BTN_GHOST, K_BTN_PRIMARY, K_CARD, K_FIELD, K_LABEL, K_SECTION_TITLE,
    K_TABLE, K_TABLE_WRAP, K_TD, K_TH, K_TR, K_WELL, Loading, PageHeader, SearchBox, Segmented, SelectPill, StatusPill, type PillTone,
} from '@/frontend/components/candidates/page-kit';

const API = '/api/hr/exit-management';
const status: Record<ExitStatus, { label: string; tone: PillTone }> = {
    pending: { label: 'Awaiting approval', tone: 'amber' }, declined: { label: 'Declined', tone: 'red' },
    active: { label: 'In progress', tone: 'blue' }, relieved: { label: 'Relieved', tone: 'green' },
};
const taskNames: Record<ExitTaskKind, string> = {
    clearance: 'Clearance', handover: 'Handover', asset: 'Asset recovery', feedback: 'Exit feedback', letter: 'Exit letter',
};
const PANES = [{ value: 'manage', label: 'Manage exits' }, { value: 'approvals', label: 'Approvals' },
    { value: 'tasks', label: 'Assigned tasks' }, { value: 'setup', label: 'Setup' }] as const;
type Pane = typeof PANES[number]['value'];
const SECTIONS = [{ value: 'employee', label: 'Employee Information' }, { value: 'clearances', label: 'Clearances' },
    { value: 'feedback', label: 'Exit Feedback' }, { value: 'letters', label: 'Certificates' }] as const;
type Detail = { row: ExitDetail; tasks: ExitTask[] };
type Save = (input: ExitInput, file?: File) => Promise<boolean>;
type Ui = { orgId: string; workspace: ExitWorkspace; busy: boolean; save: Save };
const personName = (p: ExitPerson) => `${p.first_name} ${p.last_name}`.trim();
const text = (form: FormData, key: string) => String(form.get(key) ?? '');
const lines = (input: string) => input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
const money = (paise: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);
function paise(value: string) {
    const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
    return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : NaN;
}

function Field({ label, children }: { label: string; children: React.ReactElement<{ id?: string }> }) {
    const id = useId();
    return <div className="grid min-w-0 gap-y-1">
        <label htmlFor={id} className={K_LABEL}>{label}</label>
        {React.cloneElement(children, { id })}
    </div>;
}

export default function ExitManagement({ orgId, initialTab, initialCase }: { orgId: string; initialTab?: string; initialCase?: string }) {
    const [workspace, setWorkspace] = useState<ExitWorkspace | null>(null);
    const [pane, setPane] = useState<Pane | null>(PANES.find(tab => tab.value === initialTab)?.value ?? null);
    const [selected, setSelected] = useState(initialCase ?? null);
    const [detail, setDetail] = useState<Detail | null>(null);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('all');
    const [start, setStart] = useState(false);
    const [reload, setReload] = useState(0);
    const [busy, setBusy] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [detailError, setDetailError] = useState('');
    const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

    useEffect(() => {
        const ctrl = new AbortController();
        void api<ExitWorkspace>(API + qs({ orgId }), { signal: ctrl.signal }).then(result => {
            if (ctrl.signal.aborted) return;
            if (result.ok) { setWorkspace(result.data); setLoadError(''); }
            else { setLoadError(result.noAccess ? 'You do not have access to Exit Management in this organization.' : result.error); if (result.noAccess) setWorkspace(null); }
        });
        return () => ctrl.abort();
    }, [orgId, reload]);

    useEffect(() => {
        if (!selected) return;
        const ctrl = new AbortController();
        void api<Detail>(API + qs({ orgId, caseId: selected }), { signal: ctrl.signal }).then(result => {
            if (ctrl.signal.aborted) return;
            if (result.ok) { setDetail(result.data); setDetailError(''); }
            else { setDetail(null); setDetailError(result.noAccess ? 'You do not have access to this exit.' : result.error); }
        });
        return () => ctrl.abort();
    }, [orgId, reload, selected]);

    const save: Save = async (input, file) => {
        if (busy) return false;
        setBusy(true);
        setNotice(null);
        const form = file ? new FormData() : null;
        if (form && file) { form.set('payload', JSON.stringify(input)); form.set('file', file); }
        const result = await api<{ caseId: string | null }>(API + qs({ orgId }), form ? { form } : { json: input });
        setBusy(false);
        if (!result.ok) {
            setNotice({ text: result.noAccess && result.status === 403 ? 'You cannot take this action on the exit.' : result.error, error: true });
            if (result.status === 409) setReload(n => n + 1);
            return false;
        }
        if (input.action === 'start' || input.action === 'resign') {
            setStart(false);
            setPane('manage');
            setFilter('all');
            setQuery('');
            setSelected(result.data.caseId);
        }
        setNotice({ text: input.action === 'resign' ? 'Resignation recorded and sent to the manager for review.' : 'Exit management updated.' });
        setReload(n => n + 1);
        return true;
    };

    const tabs = PANES.filter(tab => tab.value === 'tasks' || tab.value === 'approvals' || workspace?.canManage);
    const view = tabs.some(tab => tab.value === pane) ? pane! : workspace?.canManage ? 'manage'
        : workspace?.cases.some(c => c.manager_user_id === workspace.userId) ? 'approvals' : 'tasks';
    const matching = workspace?.cases.filter(c => (view === 'manage' || c.manager_user_id === workspace.userId && c.source === 'resignation')
        && (filter === 'all' || c.status === filter)
        && `${c.employee_name} ${c.employee_code}`.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
    const ui = workspace ? { orgId, workspace, busy, save } : null;
    const openDetail = selected && detail?.row.id === selected ? detail : null;
    return <div className="mx-auto w-full min-w-0 max-w-[1500px] space-y-4 pb-8">
        <PageHeader as="h1" title="Exit Management" sub="Review resignations, clearances and exit letters." actions={
            <button type="button" className={K_BTN} disabled={busy} onClick={() => setReload(n => n + 1)}><RefreshCw className="h-4 w-4" aria-hidden />Refresh</button>
        } />
        {loadError && <p role="alert" className={`${K_CARD} px-4 py-3 text-sm text-error`}>{loadError}</p>}
        {notice && <p role={notice.error ? 'alert' : 'status'} className={`${K_CARD} px-4 py-3 text-sm ${notice.error ? 'text-error' : 'text-success'}`}>{notice.text}</p>}
        {ui ? <>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <Segmented label="Exit management views" options={[...tabs]} value={view} onChange={tab => {
                    setPane(tab); setSelected(null); setDetailError(''); setQuery(''); setFilter('all');
                }} />
                {view === 'manage' && <button type="button" className={K_BTN_PRIMARY} disabled={busy} onClick={() => setStart(true)}>
                    <Plus className="h-4 w-4" aria-hidden />Initiate exit
                </button>}
            </div>
            {view === 'setup' ? <ExitSetup key={JSON.stringify(workspace!.config)} config={workspace!.config} busy={busy} save={save} /> :
                openDetail ? <div key={openDetail.row.id} className={`${K_CARD} space-y-4 px-4 py-4 sm:px-5`}>
                    <PageHeader title={openDetail.row.employee_name} sub={`${openDetail.row.employee_code} · ${openDetail.row.source === 'resignation' ? 'Resignation' : 'Administrative exit'}`}
                        actions={<><StatusPill tone={status[openDetail.row.status].tone}>{status[openDetail.row.status].label}</StatusPill>
                            <button type="button" className={K_BTN_GHOST} onClick={() => { setSelected(null); setDetailError(''); }} aria-label="Close exit details">
                                <X className="h-4 w-4" aria-hidden />
                            </button></>} />
                    <CasePanel ui={ui} detail={openDetail} view={view} />
                </div> : selected ? <div className={`${K_CARD} px-4 py-4`}>
                    <button type="button" className={K_BTN_GHOST} onClick={() => { setSelected(null); setDetailError(''); }}>Back to list</button>
                    {detailError ? <p role="alert" className="mt-2 text-sm text-error">{detailError}</p> : <Loading>Loading exit</Loading>}
                </div> : view === 'tasks' ?
                    workspace!.assigned.length ? <div className={`${K_CARD} divide-y divide-border px-4`}>
                        {workspace!.assigned.map(task => <div key={task.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3">
                            <div className="min-w-0"><p className="break-words font-semibold">{task.label}</p>
                                <p className="text-xs text-text-secondary">{taskNames[task.kind]} · Due {formatDate(task.due_on)}</p></div>
                            <button type="button" className={K_BTN} onClick={() => setSelected(task.exit_id)}>Open assignment</button>
                        </div>)}
                    </div> : <EmptyBlock icon={DoorOpen} title="No exit tasks assigned" />
                    : <>
                        <div className="flex flex-wrap gap-2">
                            <SearchBox value={query} onChange={setQuery} label="Search exit cases" placeholder="Search employee name or code" className="w-full max-w-sm" />
                            <SelectPill value={filter} onChange={setFilter} label="Filter by exit status">
                                <option value="all">All statuses</option>
                                {Object.entries(status).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
                            </SelectPill>
                        </div>
                        <div className={`${K_CARD} overflow-hidden`}>
                            {matching.length ? <div className={K_TABLE_WRAP}><table className={K_TABLE}>
                                <thead><tr><th className={K_TH} scope="col">Employee</th><th className={`${K_TH} hidden md:table-cell`} scope="col">Last working day</th>
                                    <th className={`${K_TH} hidden md:table-cell`} scope="col">Status</th><th className={K_TH} scope="col">Next action</th></tr></thead>
                                <tbody>{matching.map(exit => <tr key={exit.id} className={K_TR}>
                                    <td className={K_TD}><p className="break-words font-semibold">{exit.employee_name}</p><p className="text-xs text-text-secondary">{exit.employee_code}</p>
                                        <div className="mt-1 md:hidden"><StatusPill tone={status[exit.status].tone}>{status[exit.status].label}</StatusPill></div></td>
                                    <td className={`${K_TD} hidden md:table-cell`}>{formatDate(exit.last_working_day)}</td>
                                    <td className={`${K_TD} hidden md:table-cell`}><StatusPill tone={status[exit.status].tone}>{status[exit.status].label}</StatusPill></td>
                                    <td className={K_TD}><button type="button" className={`${K_BTN} whitespace-nowrap`} onClick={() => setSelected(exit.id)}>
                                        {view === 'approvals' && exit.status === 'pending' ? 'Review request' : 'Open exit'}
                                    </button></td>
                                </tr>)}</tbody>
                            </table></div> : <EmptyBlock icon={DoorOpen} title={view === 'approvals' ? 'No matching approvals' : 'No matching exits'} />}
                        </div>
                    </>}
            {start && <Initiate ui={ui} close={() => setStart(false)} />}
        </> : !loadError && <Loading>Loading Exit Management</Loading>}
        <span aria-live="polite" className="sr-only">{busy ? 'Saving' : ''}</span>
    </div>;
}

function ExitSetup({ config, busy, save }: { config: ExitConfig; busy: boolean; save: Save }) {
    const lists = [
        ['reasons', 'Exit reasons'], ['questions', 'Resignation questions'], ['shortNoticeQuestions', 'Questions for shorter notice'],
        ['feedbackQuestions', 'Exit feedback questions'],
    ] as const;
    return <form className={`${K_CARD} max-w-3xl space-y-4 px-4 py-4`} onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        void save({ action: 'config', config: {
            reasons: lines(text(form, 'reasons')), questions: lines(text(form, 'questions')),
            shortNoticeQuestions: lines(text(form, 'shortNoticeQuestions')), feedbackQuestions: lines(text(form, 'feedbackQuestions')),
        } });
    }}>
        <p className="text-sm text-text-secondary">Enter one reason or question per line. Existing cases keep the questions already recorded.</p>
        {lists.map(([key, label]) => <Field key={key} label={label}>
            <textarea name={key} className={K_AREA} defaultValue={config[key].join('\n')} rows={3} required={key === 'reasons'} maxLength={2000} disabled={busy} />
        </Field>)}
        <button type="submit" className={K_BTN_PRIMARY} disabled={busy}>Save setup</button>
    </form>;
}

function Initiate({ ui, close }: { ui: Ui; close: () => void }) {
    const [source, setSource] = useState<'resignation' | 'administrative'>('resignation');
    const [fullNotice, setFullNotice] = useState('yes');
    const { config, people, userId } = ui.workspace;
    return <Dialog open onClose={() => { if (!ui.busy) close(); }} title="Initiate exit" labelId="exit-initiate-title" size="lg"
        footer={<button type="submit" form="exit-initiate" className={K_BTN_PRIMARY} disabled={ui.busy}>{ui.busy && <Spinner />}
            {source === 'resignation' ? 'Send for manager approval' : 'Start administrative exit'}</button>}>
        <form id="exit-initiate" className="space-y-3" onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const profileId = text(form, 'employee');
            void ui.save(source === 'administrative' ? { action: 'start', profileId } : {
                action: 'resign', profileId, letter: text(form, 'letter'), fullNotice: fullNotice === 'yes',
                answers: config.questions.map((_, i) => text(form, `answer-${i}`)),
                shortAnswers: fullNotice === 'no' ? config.shortNoticeQuestions.map((_, i) => text(form, `short-${i}`)) : [],
            });
        }}>
            <Field label="Employee"><select name="employee" defaultValue="" required className={K_FIELD} disabled={ui.busy}>
                <option value="" disabled>Choose an employee</option>
                {people.filter(p => p.user_id !== userId).map(p => <option key={p.id} value={p.id}>{personName(p)} · {p.employee_code}</option>)}
            </select></Field>
            <Field label="Exit type"><select className={K_FIELD} value={source} disabled={ui.busy}
                onChange={e => setSource(e.target.value as typeof source)}>
                <option value="resignation">Record employee resignation</option><option value="administrative">Administrative exit</option>
            </select></Field>
            {source === 'resignation' ? <>
                <Field label="Resignation letter"><textarea name="letter" className={K_AREA} rows={4} required maxLength={10000} disabled={ui.busy} /></Field>
                <Field label="Will the employee serve the full notice period?"><select className={K_FIELD} value={fullNotice} onChange={e => setFullNotice(e.target.value)} disabled={ui.busy}>
                    <option value="yes">Yes</option><option value="no">No</option>
                </select></Field>
                {config.questions.map((question, i) => <Field key={question} label={question}><textarea name={`answer-${i}`} required rows={2} maxLength={2000} className={K_AREA} /></Field>)}
                {fullNotice === 'no' && config.shortNoticeQuestions.map((question, i) => <Field key={question} label={question}>
                    <textarea name={`short-${i}`} required rows={2} maxLength={2000} className={K_AREA} />
                </Field>)}
            </> : <p className="text-sm text-text-secondary">Use this for an exit initiated by HR. Employee resignations go to the reporting manager.</p>}
        </form>
    </Dialog>;
}

function CasePanel({ ui, detail, view }: { ui: Ui; detail: Detail; view: Pane }) {
    const { row, tasks } = detail;
    const [section, setSection] = useState<typeof SECTIONS[number]['value']>('employee');
    const [taskToComplete, setTaskToComplete] = useState<ExitTask | null>(null);
    const [confirm, setConfirm] = useState<{ title: string; text: string; action: ExitInput } | null>(null);
    const { workspace } = ui;
    const manage = view === 'manage' && workspace.canManage;
    const active = row.status === 'active';
    const edit = manage && active;
    const version = { caseId: row.id, revision: row.revision };
    const charge = tasks.reduce((sum, task) => sum + (task.kind === 'asset' ? task.result?.chargePaise ?? 0 : 0), 0);
    const directReports = row.employee_user_id ? workspace.people.filter(p => p.reporting_manager_id === row.employee_user_id) : [];
    const unfinished = tasks.some(task => task.kind !== 'letter' && !task.completed_at);
    const confirmAction = (title: string, text: string, action: ExitInput) => setConfirm({ title, text, action });
    const list = (kinds: ExitTaskKind[]) => <TaskList ui={ui} row={row} tasks={tasks.filter(task => kinds.includes(task.kind))} manage={edit}
        complete={setTaskToComplete} confirm={confirmAction} />;

    return <div className="space-y-4">
        {manage && <Segmented label="Exit formalities" value={section} options={[...SECTIONS]} onChange={setSection} />}
        {(manage ? section === 'employee' : view === 'approvals') && <>
            <div className={`${K_WELL} space-y-2 px-4 py-3`}>
                <p className="text-sm text-text-secondary">Recorded {formatDate(row.submitted_on)}</p>
                {row.resignation && <>
                    <p className="whitespace-pre-wrap break-words text-sm">{row.resignation.letter}</p>
                    <p className="text-sm font-semibold">{row.resignation.fullNotice ? 'Full notice period intended' : 'Shorter notice requested'}</p>
                    {[...row.resignation.answers, ...row.resignation.shortAnswers].map(({ question, answer }) =>
                        <div key={question}><p className={K_LABEL}>{question}</p><p className="whitespace-pre-wrap break-words text-sm">{answer}</p></div>)}
                </>}
                {row.decision_note && <p className="break-words text-sm">Manager decision note: {row.decision_note}</p>}
            </div>
            {row.status === 'pending' && row.manager_user_id === workspace.userId && <form className="max-w-xl space-y-3" onSubmit={e => {
                e.preventDefault();
                void ui.save({ action: 'decide', caseId: row.id, approve: (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'approve',
                    note: text(new FormData(e.currentTarget), 'note') });
            }}>
                <Field label="Decision note"><textarea className={K_AREA} name="note" rows={2} maxLength={2000} disabled={ui.busy} /></Field>
                <div className="flex flex-wrap gap-2">
                    <button type="submit" value="approve" className={K_BTN_PRIMARY} disabled={ui.busy}>Approve resignation</button>
                    <button type="submit" value="decline" className={K_BTN} disabled={ui.busy}>Decline</button>
                </div>
            </form>}
            {edit && !row.settled_at && <ExitDetailsForm key={row.revision} ui={ui} row={row} />}
            {manage && (!edit || row.settled_at) && row.last_working_day && <p className="text-sm">Last working day {formatDate(row.last_working_day)} · {row.reason}</p>}
        </>}
        {manage && section === 'clearances' && <>
            {row.status === 'pending' ? <p className="text-sm text-text-secondary">Clearances open after the manager approves the resignation.</p> : <>
                <section className={`${K_WELL} space-y-2 px-4 py-3`} aria-label="Access removal">
                    <h3 className={K_SECTION_TITLE}>Organization access</h3>
                    <p className="text-sm">{row.access_revoked_at ? `Access ended ${formatDate(row.access_revoked_at)}` : !row.employee_user_id
                        ? 'No app account is linked to this employee.' : row.access_through
                            ? `Access through ${formatDate(row.access_through)} (India time)` : 'Set the access end date in Employee Information.'}</p>
                    {row.access_error && <p role="alert" className="text-sm text-error">{row.access_error}</p>}
                    {edit && row.employee_user_id && row.access_through && !row.access_revoked_at &&
                        (row.access_approved_by && !row.access_error ? <div className="flex flex-wrap items-center gap-2">
                            <StatusPill tone="blue">Removal scheduled</StatusPill>
                            <button type="button" className={K_BTN_GHOST} disabled={ui.busy} onClick={() => confirmAction('Cancel scheduled access removal?',
                                'An account administrator will need to authorize a new schedule.', { action: 'cancel_access', ...version })}>Cancel schedule</button>
                        </div> :
                            workspace.canManageAccess ? <button type="button" className={K_BTN} disabled={ui.busy} onClick={() => confirmAction(
                                'Authorize access removal?', `Access to this organization ends after ${formatDate(row.access_through)}. Other organizations keep their access.`,
                                { action: 'authorize_access', ...version })}>Authorize access removal</button>
                                : <p className="text-sm text-text-secondary">An account administrator must authorize removal.</p>)}
                </section>
                {directReports.length > 0 && <p className="text-sm text-text-secondary">{directReports.length} active direct {directReports.length === 1 ? 'report needs' : 'reports need'} a reporting handover.</p>}
                {list(['clearance', 'handover', 'asset'])}
                {edit && !row.settled_at && row.last_working_day && <TaskForm key={`clearance-${row.revision}`} ui={ui} row={row}
                    kinds={['clearance', 'handover', 'asset']} reports={directReports.filter(p => !tasks.some(t => t.report_id === p.id))} />}
                <section className={`${K_WELL} space-y-2 px-4 py-3`} aria-label="Final settlement">
                    <h3 className={K_SECTION_TITLE}>Final settlement</h3>
                    <p className="text-sm">Asset recovery deductions recorded: <strong>{money(charge)}</strong></p>
                    {row.buyout_paise !== null && row.buyout_paise !== undefined && <p className="text-sm">Notice buyout recorded: {money(row.buyout_paise)}</p>}
                    {row.settled_at ? <StatusPill tone="green">Settlement confirmed</StatusPill> : edit && <button type="button" className={K_BTN}
                        disabled={ui.busy || unfinished || directReports.length > 0 || !row.last_working_day || Boolean(row.employee_user_id && !row.access_through)} onClick={() => confirmAction('Confirm final settlement?',
                            'Confirm that Finance has completed settlement. This locks the clearance and deduction records.', { action: 'settle', ...version })}>Confirm settlement</button>}
                </section>
            </>}
        </>}
        {manage && section === 'feedback' && <>
            {list(['feedback'])}
            {edit && !row.settled_at && row.last_working_day && <TaskForm key={`feedback-${row.revision}`} ui={ui} row={row} kinds={['feedback']} reports={[]} />}
        </>}
        {manage && section === 'letters' && <>
            {list(['letter'])}
            {edit && row.last_working_day && <TaskForm key={`letter-${row.revision}`} ui={ui} row={row} kinds={['letter']} reports={[]} />}
            {edit && <button type="button" className={K_BTN_PRIMARY} disabled={ui.busy || !row.settled_at || !row.last_working_day
                || row.last_working_day >= workspace.today || Boolean(row.employee_user_id && !row.access_revoked_at) || tasks.some(t => t.kind === 'letter' && !t.released_at)}
                onClick={() => confirmAction('Mark employee as relieved?', 'The employee will leave the active Employee Directory and this exit case will close.',
                    { action: 'finish', ...version })}>Mark relieved</button>}
            {edit && <p className="text-xs text-text-secondary">Relieve after the last working day, access removal, settlement and letter delivery are complete.</p>}
        </>}
        {!manage && view === 'tasks' && list(['clearance', 'handover', 'asset', 'feedback', 'letter'])}
        {taskToComplete && <CompleteTask ui={ui} row={row} task={taskToComplete} close={() => setTaskToComplete(null)} />}
        {confirm && <Dialog open onClose={() => { if (!ui.busy) setConfirm(null); }} title={confirm.title} description={confirm.text} labelId="exit-confirm-title"
            footer={<><button type="button" className={K_BTN} disabled={ui.busy} onClick={() => setConfirm(null)}>Cancel</button>
                <button type="button" className={K_BTN_PRIMARY} disabled={ui.busy} onClick={async () => {
                    if (await ui.save(confirm.action)) setConfirm(null);
                }}>{ui.busy && <Spinner />}Confirm</button></>} />}
    </div>;
}

function ExitDetailsForm({ ui, row }: { ui: Ui; row: ExitDetail }) {
    const [type, setType] = useState(row.notice_type ?? 'manual');
    const [lastDay, setLastDay] = useState(row.last_working_day ?? '');
    const reasons = [...new Set([...ui.workspace.config.reasons, ...(row.reason ? [row.reason] : [])])];
    return <form className="max-w-3xl space-y-4" onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const days = text(form, 'noticeDays');
        void ui.save({
            action: 'details', caseId: row.id, revision: row.revision, reason: text(form, 'reason'), lastWorkingDay: lastDay,
            noticeType: type, noticeDays: days ? Number(days) : null,
            waivedDays: type === 'waiver' ? Number(text(form, 'waivedDays')) : null,
            buyoutPaise: type === 'buyout' ? paise(text(form, 'buyout')) : null,
            accessThrough: row.access_revoked_at ? row.access_through ?? null : text(form, 'accessThrough') || null,
        });
    }}>
        <fieldset className="grid gap-x-4 gap-y-3 sm:grid-cols-2" disabled={ui.busy}>
            <Field label="Exit reason"><select className={K_FIELD} name="reason" required defaultValue={row.reason ?? ''}>
                <option value="" disabled>Choose a reason</option>{reasons.map(reason => <option key={reason}>{reason}</option>)}
            </select></Field>
            <Field label="Last working day"><input className={K_FIELD} type="date" required value={lastDay}
                min={row.source === 'resignation' ? row.submitted_on : undefined} onChange={e => setLastDay(e.target.value)} /></Field>
            <Field label="Notice treatment"><select className={K_FIELD} value={type} onChange={e => setType(e.target.value as typeof type)}>
                <option value="manual">Set last working day manually</option><option value="full">Full notice period</option>
                <option value="waiver">Notice waiver</option><option value="buyout">Notice buyout</option>
            </select></Field>
            {type !== 'manual' && <Field label="Notice period in days"><input type="number" min={0} max={365} step={1} required name="noticeDays" className={K_FIELD} defaultValue={row.notice_days ?? ''} /></Field>}
            {type === 'waiver' && <Field label="Waived notice days"><input type="number" min={1} max={365} step={1} required name="waivedDays" className={K_FIELD} defaultValue={row.waived_days ?? ''} /></Field>}
            {type === 'buyout' && <Field label="Notice buyout amount (₹)"><input type="number" min={0} step="0.01" required name="buyout" className={K_FIELD}
                defaultValue={row.buyout_paise == null ? '' : row.buyout_paise / 100} /></Field>}
            {row.employee_user_id && <Field label="Keep organization access through">
                <input type="date" name="accessThrough" className={K_FIELD} min={lastDay} defaultValue={row.access_through ?? ''} disabled={Boolean(row.access_revoked_at)} />
            </Field>}
        </fieldset>
        <button type="submit" className={K_BTN_PRIMARY} disabled={ui.busy}>Save exit details</button>
    </form>;
}

function TaskForm({ ui, row, kinds, reports }: { ui: Ui; row: ExitDetail; kinds: ExitTaskKind[]; reports: ExitPerson[] }) {
    const [kind, setKind] = useState(kinds[0]);
    const [report, setReport] = useState('');
    const selectedReport = reports.find(p => p.id === report);
    const assignable = ui.workspace.people.filter(p => p.user_id && p.user_id !== row.employee_user_id && p.user_id !== selectedReport?.user_id);
    return <form className={`${K_WELL} space-y-3 px-4 py-3`} onSubmit={e => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const file = form.get('letter');
        void ui.save({
            action: 'task_add', caseId: row.id, revision: row.revision, kind, assigneeId: text(form, 'assignee'),
            label: selectedReport && kind === 'handover' ? `Reporting handover for ${personName(selectedReport)}` : text(form, 'label'),
            reportId: kind === 'handover' ? report || null : null, notifyOn: text(form, 'notify'), dueOn: text(form, 'due'),
        }, file instanceof File ? file : undefined);
    }}>
        <h3 className={K_SECTION_TITLE}>Assign {kinds.length > 1 ? 'a clearance task' : taskNames[kind].toLowerCase()}</h3>
        <fieldset className="grid gap-x-4 gap-y-3 sm:grid-cols-2" disabled={ui.busy}>
            {kinds.length > 1 && <Field label="Task type"><select className={K_FIELD} value={kind}
                onChange={e => { setKind(e.target.value as ExitTaskKind); setReport(''); }}>
                {kinds.map(key => <option key={key} value={key}>{taskNames[key]}</option>)}
            </select></Field>}
            {kind === 'handover' && reports.length > 0 && <Field label="Direct report"><select className={K_FIELD} value={report} onChange={e => setReport(e.target.value)}>
                <option value="">Other responsibility</option>{reports.map(p => <option key={p.id} value={p.id}>{personName(p)}</option>)}
            </select></Field>}
            {!selectedReport && <Field label={kind === 'letter' ? 'Letter name' : kind === 'asset' ? 'Asset name or code' : 'Task name'}>
                <input name="label" className={K_FIELD} required maxLength={160} placeholder={kind === 'letter' ? 'Relieving letter' : undefined} />
            </Field>}
            <Field label={kind === 'letter' ? 'Signing authority' : kind === 'feedback' ? 'Interviewer' : kind === 'asset' ? 'Asset manager' : selectedReport ? 'New reporting manager' : 'Point of contact'}>
                <select name="assignee" className={K_FIELD} required defaultValue="">
                    <option value="" disabled>Choose an active colleague</option>
                    {assignable.map(p => <option key={p.id} value={p.user_id ?? ''}>{personName(p)} · {p.employee_code}</option>)}
                </select>
            </Field>
            <Field label={kind === 'letter' ? 'Signing trigger date' : 'Notify on'}><input type="date" className={K_FIELD} name="notify" defaultValue={ui.workspace.today} required /></Field>
            <Field label={kind === 'handover' ? 'Handover date' : kind === 'letter' ? 'Signing due date' : 'Due date'}>
                <input type="date" name="due" className={K_FIELD} defaultValue={row.last_working_day ?? undefined} required />
            </Field>
            {kind === 'letter' && <Field label="Letter file (PDF or DOCX)"><input type="file" name="letter" className="min-w-0 text-sm" accept=".pdf,.docx" required /></Field>}
        </fieldset>
        <button type="submit" className={K_BTN_PRIMARY} disabled={ui.busy}>Assign {kinds.length > 1 ? 'task' : taskNames[kind].toLowerCase()}</button>
    </form>;
}

function TaskList({ ui, row, tasks, manage, complete, confirm }: {
    ui: Ui; row: ExitDetail; tasks: ExitTask[]; manage: boolean; complete: (task: ExitTask) => void;
    confirm: (title: string, text: string, action: ExitInput) => void;
}) {
    return tasks.length ? <ul className="space-y-2">{tasks.map(task => {
        const action = { caseId: row.id, revision: row.revision, taskId: task.id };
        const letter = task.kind === 'letter';
        const mayComplete = row.status === 'active' && !task.completed_at && !task.report_id && (letter
            ? task.assignee_id === ui.workspace.userId && task.notify_on <= ui.workspace.today
            : manage || task.assignee_id === ui.workspace.userId);
        const assignee = ui.workspace.people.find(p => p.user_id === task.assignee_id);
        const overdue = !task.completed_at && task.due_on < ui.workspace.today;
        return <li key={task.id} className={`${K_WELL} space-y-2 px-4 py-3`}>
            <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                <div className="min-w-0"><p className="break-words font-semibold">{task.label}</p>
                    <p className="text-xs text-text-secondary">{taskNames[task.kind]} · Due {formatDate(task.due_on)}{assignee ? ` · ${personName(assignee)}` : ''}</p></div>
                <StatusPill tone={task.completed_at ? 'green' : overdue || task.error ? 'red' : 'grey'}>
                    {task.released_at ? 'Delivered' : task.completed_at ? letter ? 'Signed' : 'Complete' : task.error ? 'Needs attention' : overdue ? 'Overdue' : 'Pending'}
                </StatusPill>
            </div>
            {task.error && <p className="text-sm text-error">{task.error}</p>}
            {!task.notified_at && !task.completed_at && <p className="text-xs text-text-secondary">Notify on {formatDate(task.notify_on)}</p>}
            {task.result?.outcome && <p className="text-sm capitalize">{task.result.outcome} · Recovery {money(task.result.chargePaise ?? 0)}</p>}
            {task.result?.note && <p className="break-words text-sm text-text-secondary">{task.result.note}</p>}
            {task.result?.feedback?.map(item => <div key={item.question}><p className={K_LABEL}>{item.question}</p><p className="break-words text-sm">{item.answer}</p></div>)}
            <div className="flex flex-wrap items-center gap-2">
                {letter && task.file_name && (manage || ui.workspace.canManage || task.notify_on <= ui.workspace.today) && <a className={K_BTN}
                    href={API + qs({ orgId: ui.orgId, caseId: row.id, file: task.id })}>{task.signed_name ? 'Download signed letter' : 'Download draft'}</a>}
                {mayComplete && <button type="button" className={K_BTN_PRIMARY} disabled={ui.busy} onClick={() => complete(task)}>
                    {letter ? 'Upload signed letter' : task.kind === 'asset' ? 'Record recovery' : task.kind === 'feedback' ? 'Submit feedback' : 'Complete task'}
                </button>}
                {manage && !task.completed_at && (!row.settled_at || letter) && <button type="button" className={K_BTN_GHOST} disabled={ui.busy}
                    onClick={() => confirm('Cancel assignment?', task.label, { action: 'task_cancel', ...action })}>Cancel assignment</button>}
                {manage && letter && task.completed_at && row.settled_at && !task.released_at && <button type="button" className={K_BTN}
                    disabled={ui.busy} onClick={() => confirm('Record letter delivery?', 'Confirm that HR delivered the signed letter to the employee.', { action: 'release', ...action })}>Record delivery</button>}
            </div>
        </li>;
    })}</ul> : <p className="text-sm text-text-secondary">No tasks assigned here.</p>;
}

function CompleteTask({ ui, row, task, close }: { ui: Ui; row: ExitDetail; task: ExitTask; close: () => void }) {
    const [outcome, setOutcome] = useState<'returned' | 'damaged' | 'lost'>('returned');
    const letter = task.kind === 'letter';
    return <Dialog open onClose={() => { if (!ui.busy) close(); }} title={letter ? 'Upload signed letter' : taskNames[task.kind]} description={task.label}
        labelId="exit-completion-title" footer={<button type="submit" form="exit-completion" className={K_BTN_PRIMARY} disabled={ui.busy}>Save result</button>}>
        <form id="exit-completion" className="space-y-3" onSubmit={async e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            const file = form.get('signed');
            const done = await ui.save({ action: 'task_done', caseId: row.id, revision: row.revision, taskId: task.id, note: text(form, 'note'),
                ...(task.kind === 'asset' ? { outcome, chargePaise: outcome === 'returned' ? 0 : paise(text(form, 'charge')) } : {}),
                ...(task.kind === 'feedback' ? { answers: task.questions.map((_, i) => text(form, `feedback-${i}`)) } : {}),
            }, file instanceof File ? file : undefined);
            if (done) close();
        }}>
            {letter ? <Field label="Signed PDF or DOCX"><input type="file" className="min-w-0 text-sm" name="signed" accept=".pdf,.docx" required disabled={ui.busy} /></Field> : <>
                {task.kind === 'asset' && <>
                    <Field label="Asset condition"><select className={K_FIELD} value={outcome} onChange={e => setOutcome(e.target.value as typeof outcome)}>
                        <option value="returned">Returned</option><option value="damaged">Damaged</option><option value="lost">Lost</option>
                    </select></Field>
                    {outcome !== 'returned' && <Field label="Recovery amount (₹)"><input className={K_FIELD} type="number" min={0} step="0.01" name="charge" required /></Field>}
                </>}
                {task.kind === 'feedback' && task.questions.map((question, i) => <Field key={question} label={question}>
                    <textarea className={K_AREA} name={`feedback-${i}`} rows={2} required maxLength={2000} />
                </Field>)}
                <Field label="Notes"><textarea className={K_AREA} name="note" rows={2} maxLength={2000} required={task.kind === 'asset' && outcome !== 'returned'} /></Field>
            </>}
        </form>
    </Dialog>;
}
