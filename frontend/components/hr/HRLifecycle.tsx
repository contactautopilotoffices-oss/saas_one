'use client';

import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/frontend/components/ui/button';
import { Input } from '@/frontend/components/ui/input';
import { Label } from '@/frontend/components/ui/label';
import {
    addDays, availableLetters, daysBetween, listedClearance, documentItems, employmentTypes, exitTasks, exitTypes, indiaDate,
    missingDocuments, onboardingTasks, pendingClearance, rehireOptions, stageLabels, type CaseAction, type LifecycleCase,
} from '@/backend/lib/hr/lifecycle';
import { canRunSettlementAction, type SettlementPermissions } from '@/backend/lib/hr/lifecycleAccess';

type Offer = { id: string; personName?: string; email?: string; phone?: string; jobTitle?: string; department?: string; location?: string; plannedDate: string | null };
type Employee = { id: string; name: string; code: string };
type Workspace = SettlementPermissions & { assets?: { id: string; name: string; asset_code: string }[]; cases: LifecycleCase[]; employees: Employee[]; offers: Offer[]; isHr: boolean; viewerId?: string; isLead: boolean; location: string | null };
type Kind = LifecycleCase['kind'];
type Option = string | { value: string; label: string };

const panel = 'min-w-0 space-y-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900';
const selectStyle = 'h-10 w-full rounded-md border border-border bg-surface px-3 text-sm text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary';
const done = ['closed', 'no_show', 'offer_withdrawn', 'withdrawn'];
const dateLabel = (value?: string) => value ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`)) : 'Pending';
const dateTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });

function Field({ label, name, type = 'text', value, required = true, step, min, max, readOnly, maxLength }: {
    label: string; name: string; type?: string; value?: string; required?: boolean;
    step?: string; min?: string; max?: string; readOnly?: boolean; maxLength?: number;
}) {
    const id = useId();
    return <div className="space-y-1"><Label htmlFor={id}>{label}</Label><Input id={id} name={name} type={type}
        defaultValue={value} required={required} step={step} min={min} max={max} readOnly={readOnly} maxLength={maxLength} /></div>;
}

function Choice({ name, label, options, value, onChange, placeholder }: {
    name: string; label: string; options: readonly Option[]; value?: string; onChange?: (value: string) => void; placeholder?: string;
}) {
    const id = useId();
    return <div className="space-y-1"><Label htmlFor={id}>{label}</Label><select id={id} name={name} className={selectStyle}
        value={onChange ? value : undefined} defaultValue={onChange ? undefined : value} onChange={event => onChange?.(event.target.value)}>
        {placeholder && <option value="">{placeholder}</option>}
        {options.map(option => typeof option === 'string' ? <option key={option}>{option}</option> : <option key={option.value} value={option.value}>{option.label}</option>)}
    </select></div>;
}

const actionLabels: Record<CaseAction['action'], string> = {
    document: 'Verify or reject a document', verification: 'Record background verification', reschedule: 'Change proposed joining date',
    schedule_onboarding: 'Schedule an onboarding task', assign_buddy: 'Assign onboarding buddy',
    probation_recommendation: 'Record manager recommendation', record_joining_contact: 'Record joining reconfirmation',
    plan_clearance: 'Assign clearance owner and deadline', handover_item: 'Add handover item', exit_interview: 'Record confidential exit interview',
    access_schedule: 'Record approved access revocation time', asset_recovery: 'Record registered asset return or recovery',
    no_show: 'Record no-show', withdraw_offer: 'Withdraw offer', join: 'Confirm joining', onboarding_task: 'Record onboarding task',
    probation: 'Record probation decision', complete_onboarding: 'Close onboarding', notice: 'Record acknowledgement and notice decision',
    last_day: 'Confirm or revise last working day', settlement_deadline: 'Record confirmed settlement deadline', clearance: 'Record department clearance',
    exit_task: 'Record handover, interview, asset or access task', withdraw_exit: 'Approve resignation withdrawal',
    settlement: 'Prepare settlement inputs', release: 'Record settlement handoff', paid: 'Record Finance payment confirmation',
    reopen_case: 'Reopen closed case with reason', review_approval: 'Record approval decision', draft_letter: 'Draft HR letter', release_letter: 'Record reviewed letter release',
    exit_letters: 'Record external exit letter references', close_exit: 'Close exit and record rehire eligibility',
};

function actions(record: LifecycleCase, isLead: boolean, today: string): CaseAction['action'][] {
    if (record.kind === 'onboarding') {
        if (record.stage === 'prejoining') {
            const result: CaseAction['action'][] = ['document', 'reschedule', 'record_joining_contact'];
            const exception = ['discrepancy', 'unable to verify'].includes(record.data.verification ?? '');
            if (!missingDocuments(record.data).length) result.push('verification');
            if (!missingDocuments(record.data).length && ['clear', 'approved'].includes(record.data.verification ?? '')) result.push('join');
            if (today >= addDays(record.data.plannedDate, 7)) result.push('no_show');
            if (isLead && exception) result.push('withdraw_offer');
            return result;
        }
        if (record.stage === 'induction') {
            const { data } = record;
            const result: CaseAction['action'][] = ['onboarding_task', 'schedule_onboarding', 'assign_buddy'];
            if (data.probationEnd && data.probation !== 'confirmed' && today >= addDays(data.probationEnd, -30)) {
                result.push('probation_recommendation');
                result.push('probation');
            }
            if ((!data.probationEnd || data.probation === 'confirmed') && onboardingTasks.every(item => data.tasks[item])) result.push('complete_onboarding');
            return result;
        }
        if (isLead && ((record.stage === 'closed' && record.data.probation !== 'separation') ||
            (!record.source_offer_id && ['no_show', 'offer_withdrawn'].includes(record.stage)))) return ['reopen_case'];
        return [];
    }
    const { stage, data } = record;
    const result: CaseAction['action'][] = [];
    if (stage === 'notice' && data.notice) result.push('last_day');
    if (stage === 'notice') result.push('notice');
    if (stage === 'settlement_ready') result.push('release');
    if (stage === 'clearance' || stage === 'settlement_ready') result.push('clearance', 'exit_task', 'asset_recovery', 'last_day');
    if (stage === 'clearance') {
        result.push('handover_item', 'exit_interview');
        if (isLead) result.push('plan_clearance', 'access_schedule');
    }
    if (isLead && ['notice', 'clearance'].includes(stage)) result.push('settlement_deadline');
    if (['notice', 'clearance', 'settlement_ready'].includes(stage) && data.exitType === 'Resignation' &&
        today < (data.lastDay ?? data.requestedDate)) result.push('withdraw_exit');
    if (stage === 'clearance' || stage === 'settlement_ready') {
        if (!pendingClearance(data).length && data.tasks['Asset return or recovery'] && data.deadlineDays) result.push('settlement');
    }
    if (stage === 'released') result.push('paid');
    if (isLead && stage === 'closed') result.push('reopen_case');
    if (['clearance', 'settlement_ready', 'released', 'paid'].includes(stage) && !data.lettersRecorded && !pendingClearance(data, true).length) result.push('exit_letters');
    if (isLead && stage === 'paid' && data.lettersRecorded && exitTasks.every(item => data.tasks[item])) result.push('close_exit');
    return result;
}

function ActionForm({ action, record, workspace, today, saving, onSave }: {
    action: CaseAction['action']; record: LifecycleCase; workspace: Workspace; today: string; saving: boolean; onSave: (body: object) => void;
}) {
    const [probation, setProbation] = useState('confirmed');
    const isLead = workspace.isLead;
    const people = workspace.employees.map(person => ({ value: person.id, label: `${person.name} · ${person.code}` }));
    const on = record.kind === 'onboarding' ? record.data : null;
    const off = record.kind === 'offboarding' ? record.data : null;
    let fields: ReactNode = null;
    let note = 'Reason or reference';
    switch (action) {
        case 'document':
            if (on) fields = <><Choice label="Document" name="item" options={documentItems(on.employmentType)} />
                <Choice label="Decision" name="status" options={isLead ? ['verified', 'rejected', 'waived'] : ['verified', 'rejected']} /></>;
            break;
        case 'verification': {
            const exception = ['discrepancy', 'unable to verify'].includes(on?.verification ?? '');
            fields = <Choice label="Outcome" name="outcome" options={exception ? ['approved', 'clear', 'discrepancy', 'unable to verify'] : ['clear', 'discrepancy', 'unable to verify']} />;
            note = 'Verification reference or decision rationale';
            break;
        }
        case 'reschedule':
            fields = <Field label="New joining date" name="date" type="date" min={today} />;
            break;
        case 'join':
            fields = <><Field label="Actual joining date" name="date" type="date" max={today} value={today} />
                {on?.employmentType !== 'intern' && <Field label="Probation end override (optional)" name="probationEnd" type="date" required={false} />}</>;
            break;
        case 'onboarding_task':
            fields = <><Choice label="Task" name="item" options={onboardingTasks} />
                <label className="flex items-center gap-2 text-sm"><input name="concern" type="checkbox" value="true" /> Flag for HR follow-up</label></>;
            break;
        case 'record_joining_contact':
            fields = <Choice label="Response" name="status" options={['confirmed', 'delayed', 'unreachable']} />;
            break;
        case 'schedule_onboarding':
            fields = <><Choice label="Task" name="item" options={onboardingTasks} /><Field label="Due date" type="date" name="date" />
                <Choice label="Task owner" name="ownerId" options={people} placeholder="Select owner" /></>;
            break;
        case 'assign_buddy':
            fields = <Choice label="Buddy" name="employeeId" options={people} placeholder="Select buddy" />;
            break;
        case 'probation_recommendation':
            fields = <Choice label="Manager recommendation" name="outcome" options={['confirmed', 'extended', 'separation']} />;
            break;
        case 'probation':
            fields = <><Choice label="Approved outcome" name="outcome" value={probation} onChange={setProbation} options={['confirmed', 'extended', 'separation']} />
                {probation === 'extended' && <Field label="Revised end date" name="end" type="date" />}</>;
            note = 'Decision and approval or letter reference';
            break;
        case 'notice':
            fields = <><Field label="Notice days" name="days" type="number" min="0" max="366" step="1" value={off?.notice && String(off.notice.days)} />
                <Choice label="Decision" name="decision" options={['Served', 'Waived', 'Shortfall recovery', 'Buyout']} /></>;
            note = 'Acknowledgement or approval reference';
            break;
        case 'last_day':
            fields = <Field label="Confirmed last working day" name="date" type="date" value={off?.lastDay ?? off?.requestedDate} />;
            break;
        case 'settlement_deadline':
            fields = <Field label="Confirmed days from last working day" name="days" type="number" min="1" max="366" step="1" value={off?.deadlineDays ? String(off.deadlineDays) : undefined} />;
            note = 'HR or compliance approval reference';
            break;
        case 'clearance':
            fields = <><Choice label="Clearance owner" name="item" options={off ? listedClearance(off) : []} />
                <Choice label="Status" name="status" options={['cleared', 'hold', 'pending']} /></>;
            note = 'Owner confirmation or hold reason';
            break;
        case 'plan_clearance':
            fields = <><Field label="Department or clearance line" name="item" /><Choice label="Clearance owner" name="ownerId" options={people} placeholder="Select owner" />
                <Field label="Clearance due date" name="date" type="date" min={today} />
                <Choice label="Required for settlement" name="mandatory" options={[{ value: 'true', label: 'Mandatory' }, { value: 'false', label: 'Optional' }]} /></>;
            break;
        case 'handover_item':
            fields = <><Field label="Responsibility or open work" name="work" maxLength={200} />
                <Choice label="Receiving employee" name="receiverId" options={people} placeholder="Select receiver" />
                <Field label="Handover evidence" name="reference" maxLength={1000} /></>;
            break;
        case 'exit_interview':
            fields = <><Field label="Exit theme" name="theme" maxLength={100} /><Field label="Restricted interview reference" name="reference" maxLength={1000} /></>;
            break;
        case 'access_schedule':
            fields = <><Field label="Approved revocation date" name="date" type="date" /><Field label="Approved time (IST)" name="time" type="time" /></>;
            note = 'Approver and access ticket reference';
            break;
        case 'asset_recovery':
            fields = <><Choice label="FMS asset" name="assetId" options={(workspace.assets ?? []).map(asset => ({ value: asset.id, label: `${asset.asset_code} · ${asset.name}` }))} placeholder="Select registered asset" />
                <Choice label="Asset outcome" name="status" options={['issued', 'returned', 'damaged', 'missing']} />
                <Field label="Approved asset recovery (₹)" name="recovery" type="number" min="0" step="0.01" value="0" /></>;
            break;
        case 'exit_task':
            fields = <Choice label="Task" name="item" options={exitTasks} />;
            note = 'Completion or evidence reference';
            break;
        case 'settlement': {
            const existing = off?.settlement;
            fields = <>
                <Field label="Attendance days" name="attendanceDays" type="number" min="0" max="366" step="1" value={existing && String(existing.attendanceDays)} />
                <Field label="Leave days to encash" name="leaveDays" type="number" min="0" max="366" step="0.01" value={existing && String(existing.leaveDays)} />
                <Field label="Approved encashment basis" name="basis" maxLength={180} value={existing?.basis} />
                <Field label="Other recoveries (₹)" name="recoveries" type="number" min="0" step="0.01" value={String(existing?.recoveries ?? 0)} />
                <Field label="Asset recoveries (₹)" name="assetRecoveries" type="number" min="0" step="0.01" value={String(existing?.assetRecoveries ?? 0)} />
                <Field label="Notice adjustment (₹)" name="noticeAdjustment" type="number" step="0.01" value={String(existing?.noticeAdjustment ?? 0)} />
            </>;
            break;
        }
        case 'review_approval':
            fields = <Choice label="Approval decision" name="decision" options={['approve', 'decline']} />;
            break;
        case 'draft_letter':
        case 'release_letter':
            fields = <><Choice label="Letter" name="kind" options={availableLetters(record)} />
                {action === 'draft_letter' && <label className="block space-y-1 text-sm sm:col-span-2"><span>Approved template text</span>
                    <textarea name="template" required maxLength={8000} rows={6} className="w-full rounded-md border border-border bg-surface p-3 text-sm text-text-primary" />
                    <span className="block text-xs text-text-secondary">Available fields: {'{{employee_name}}'}, {'{{location}}'}, {'{{date}}'}, {record.kind === 'onboarding' ? '{{joining_date}}, {{job_title}}, {{probation_end}}' : '{{employee_code}}, {{last_working_day}}'}.</span></label>}</>;
            break;
        case 'paid':
            fields = <Field label="Payment date" name="date" type="date" min={off?.lastDay} max={today} value={today} />;
            note = 'Finance confirmation reference';
            break;
        case 'close_exit':
            fields = <Choice label="Rehire eligibility" name="rehire" options={rehireOptions} />;
            break;
        case 'exit_letters': note = 'Relieving and experience letter references'; break;
        case 'release': note = 'Payroll and Finance handoff reference'; break;
        case 'complete_onboarding': note = 'Closure, confirmation letter or payroll input reference'; break;
    }
    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const payload = Object.fromEntries(new FormData(event.currentTarget));
        const numeric = ['days', 'attendanceDays', 'leaveDays', 'recoveries', 'assetRecoveries', 'noticeAdjustment', 'recovery'];
        const values = Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== '').map(([key, value]) =>
            [key, numeric.includes(key) ? Number(value) : ['concern', 'mandatory'].includes(key) ? value === 'true' : value]));
        onSave({ ...values, action });
    }
    return <form onSubmit={submit} className="space-y-3">
        <fieldset disabled={saving} className="grid gap-3 sm:grid-cols-2">{fields}
            {!['join', 'settlement', 'handover_item', 'exit_interview'].includes(action) && <Field label={note} name="reason" maxLength={1000} />}
        </fieldset>
        <Button type="submit" disabled={saving}>{saving ? 'Saving…' : actionLabels[action]}</Button>
    </form>;
}

function IntakeForm({ kind, workspace, saving, onSave, onCancel, initialOffer }: {
    kind: Kind; workspace: Workspace; saving: boolean; onSave: (body: object) => void; onCancel: () => void; initialOffer?: string;
}) {
    const [offerId, setOfferId] = useState(initialOffer ?? '');
    const [exitType, setExitType] = useState<string>(exitTypes[0]);
    const offer = workspace.offers.find(item => item.id === offerId);
    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const values = Object.fromEntries([...form].filter(([name, value]) => name !== 'contactAttempt' && value !== ''));
        const contactAttempts = form.getAll('contactAttempt').filter(Boolean);
        onSave({ kind, ...values, ...(contactAttempts.length ? { contactAttempts } : {}) });
    }
    return <form onSubmit={submit} className={panel}>
        <h2 className="text-base font-bold">{kind === 'onboarding' ? 'Start onboarding' : 'Start offboarding'}</h2>
        <fieldset disabled={saving} className="space-y-3">
            {kind === 'onboarding' ? <>
                <Choice label="Intake source" name="offerId" value={offerId} onChange={setOfferId} placeholder="Direct hire / rehire"
                    options={workspace.offers.map(item => ({ value: item.id, label: `${item.personName ?? 'Candidate'}${item.jobTitle ? ` · ${item.jobTitle}` : ''}` }))} />
                <div key={offerId} className="grid gap-3 sm:grid-cols-2">
                    <Field label="Full name" name="personName" value={offer?.personName} maxLength={180} />
                    <Field label="Personal email" name="email" type="email" value={offer?.email} />
                    <Field label="Mobile" name="phone" type="tel" value={offer?.phone} />
                    <Field label="Date of birth (optional)" name="dateOfBirth" type="date" required={false} max={indiaDate()} />
                    <Field label="Role" name="jobTitle" value={offer?.jobTitle} maxLength={120} />
                    <Field label="Department" name="department" value={offer?.department} maxLength={120} />
                    <Field label="Location" name="location" value={workspace.location ?? offer?.location} readOnly={!!workspace.location} maxLength={120} />
                    <Field label="Proposed joining date" name="plannedDate" type="date" value={offer?.plannedDate ?? ''} readOnly={!!offer?.plannedDate} />
                    <Choice label="Employment type" name="employmentType" options={employmentTypes} />
                    <Choice label="Reporting manager" name="managerId" placeholder="Select if assigned"
                        options={workspace.employees.map(employee => ({ value: employee.id, label: `${employee.name} · ${employee.code}` }))} />
                    {workspace.isLead && <Field label="Rehire approval reason (if applicable)" name="rehireReason" required={false} maxLength={1000} />}
                </div>
            </> : <div className="grid gap-3 sm:grid-cols-2">
                <Choice label="Employee" name="employeeId" placeholder="Choose an employee"
                    options={workspace.employees.map(employee => ({ value: employee.id, label: `${employee.name} · ${employee.code}` }))} />
                <Choice label="Exit route" name="exitType" value={exitType} onChange={setExitType}
                    options={workspace.isLead ? exitTypes : exitTypes.filter(item => item !== 'Abandonment')} />
                <Field label="Requested last working day" name="requestedDate" type="date" />
                <Field label="Reason or authorized decision reference" name="reason" maxLength={1000} />
                {exitType === 'Abandonment' && <>
                    <Field label="Absent since" name="absenceSince" type="date" />
                    {[1, 2, 3].map(index => <Field key={index} label={`Contact attempt ${index}`} name="contactAttempt" type="date" />)}
                </>}
            </div>}
        </fieldset>
        <div className="flex flex-wrap gap-2"><Button type="submit" disabled={saving || (kind === 'offboarding' && !workspace.employees.length)}>{saving ? 'Creating…' : 'Create case'}</Button>
            <Button type="button" variant="solid" disabled={saving} onClick={onCancel}>Cancel</Button></div>
    </form>;
}

function EvidenceList({ title, items }: { title: string; items: { name: string; value: string }[] }) {
    return <section className="space-y-2"><h3 className="text-sm font-semibold">{title}</h3>
        <ul className="divide-y divide-border rounded-xl border border-border">{items.map(item => <li key={item.name} className="flex flex-wrap justify-between gap-1 px-3 py-2 text-sm">
            <span>{item.name}</span><span className="text-text-secondary">{item.value}</span>
        </li>)}</ul></section>;
}

function downloadSettlement(record: Extract<LifecycleCase, {kind: 'offboarding'}>) {
    const value = record.data.settlement;
    if (!value) return;
    const csvCell = (cell: string | number | undefined) => {
        const safe = typeof cell === 'string' && /^[\s]*[=+@\-\t\r]/.test(cell) ? `'${cell}` : String(cell ?? '');
        return `"${safe.replaceAll('"', '""')}"`;
    };
    const assetLines = Object.values(record.data.assetRecoveries ?? {}).filter(asset => asset.status === 'missing' || asset.status === 'damaged')
        .map(asset => `${asset.title} · ${asset.status} · INR ${asset.recovery}`).join('\n');
    const lines = [
        ['Case ID', 'Employee code', 'Name', 'Last working day', 'Attendance days', 'Leave days', 'Encashment basis',
            'Other recoveries (INR)', 'Asset recoveries (INR)', 'Notice adjustment (INR)', ...listedClearance(record.data), 'Asset recovery lines'],
        [record.id, record.data.employeeCode, record.person_name, record.data.lastDay, value.attendanceDays, value.leaveDays,
            value.basis, value.recoveries, value.assetRecoveries, value.noticeAdjustment, ...listedClearance(record.data).map(item => record.data.clearance[item]), assetLines],
    ];
    const url = URL.createObjectURL(new Blob([lines.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `settlement-${record.id.slice(0, 8)}.csv`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CaseDetail({ record, workspace, saving, onSave }: {
    record: LifecycleCase; workspace: Workspace; saving: boolean; onSave: (command: object) => void;
}) {
    const today = indiaDate();
    const [selectedAction, setSelectedAction] = useState<CaseAction['action']>();
    const approval = record.data.approval;
    const awaiting = approval?.status === 'pending' && approval.currentApproverId === workspace.viewerId && !!workspace.viewerId;
    const letterActions = availableLetters(record).length ? ['draft_letter', 'release_letter'] as const : [];
    const available = (approval?.status === 'pending' ? awaiting ? ['review_approval' as const] : [] :
        [...actions(record, workspace.isLead, today), ...letterActions]).filter(item => (workspace.isHr || item === 'paid' || item === 'review_approval') &&
        canRunSettlementAction(item, workspace));
    const action = selectedAction && available.includes(selectedAction) ? selectedAction : available[0];
    const on = record.kind === 'onboarding' ? record.data : null;
    const off = record.kind === 'offboarding' ? record.data : null;
    const staffName = (id?: string) => workspace.employees.find(employee => employee.id === id)?.name;
    const employeeCode = workspace.employees.find(employee => employee.id === record.employee_id)?.code;
    const settlementDate = off?.lastDay && off.deadlineDays ? addDays(off.lastDay, off.deadlineDays) : undefined;
    const elapsed = settlementDate && off?.lastDay && off.deadlineDays ? daysBetween(off.lastDay, today) / off.deadlineDays : 0;
    const escalation = elapsed > 1 ? 'Overdue' : elapsed >= .9 ? 'Director attention' : elapsed >= .75 ? 'HR Head attention' : elapsed >= .5 ? 'HR Operations attention' : '';
    return <article className={panel}>
        <header className="flex flex-wrap justify-between gap-2">
            <div><h2 className="text-base font-bold">{record.person_name}</h2>
                <p className="text-sm text-text-secondary">{[record.location, on?.jobTitle, off?.employeeCode ?? employeeCode].filter(Boolean).join(' · ')}</p></div>
            <span className="self-start rounded-full border border-border px-3 py-1 text-xs font-semibold">{stageLabels[record.stage]}</span>
        </header>
        {approval && <section className="space-y-1 rounded-xl border border-border px-3 py-2 text-sm">
            <h3 className="font-semibold">Approval · {approval.status}</h3>
            <p>{actionLabels[approval.proposal.action]}{approval.status === 'pending' && ` · ${approval.steps[approval.completed]?.level}`}</p>
            {(awaiting || workspace.isHr) && <p>{approval.proposal.reason}</p>}
        </section>}
        {on && workspace.isHr && <>
            <div className="space-y-1 text-sm"><p>Planned joining · {dateLabel(on.plannedDate)}</p>
                {on.joinedDate && <p>Actual joining · {dateLabel(on.joinedDate)} · PF {on.pfEligible === null ? 'eligibility to confirm' : on.pfEligible ? 'eligible' : 'not applicable'}</p>}
                {on.probationEnd && <p>Probation ends · {dateLabel(on.probationEnd)}{on.probation ? ` · ${on.probation}` : ''}
                    {record.stage === 'induction' && on.probation !== 'confirmed' && today >= on.probationEnd && ' · HR decision overdue'}</p>}
                <p>Background verification · {on.verification ?? 'Pending'}</p>
                {on.reconfirmation && <p>Joining reconfirmation · {on.reconfirmation.status} · {dateLabel(on.reconfirmation.date)}</p>}
                {on.buddyId && <p>Buddy · {staffName(on.buddyId) ?? 'Assigned'}</p>}
                {on.recommendation && <p>Manager recommendation · {on.recommendation.outcome}</p>}
            </div>
            <EvidenceList title="Documents" items={documentItems(on.employmentType).map(item => ({ name: item, value: on.documents[item] ?? 'Pending' }))} />
            {on.joinedDate && <EvidenceList title="Induction and check-ins" items={onboardingTasks.map(item => {
                const day = /^(7|30|60)-day/.exec(item);
                const plan = on.plan?.[item];
                const due = plan ? dateLabel(plan.date) : day && on.joinedDate ? dateLabel(addDays(on.joinedDate, Number(day[1]))) : undefined;
                return { name: item, value: [on.tasks[item] ? `Recorded ${dateLabel(on.tasks[item])}` : due ? `Due ${due}` : 'Pending',
                    plan && staffName(plan.ownerId), on.concerns?.[item] && 'HR follow-up'].filter(Boolean).join(' · ') };
            })} />}
        </>}
        {off && <>
            <div className="space-y-1 text-sm">{off.exitType && <p>{off.exitType} · {off.reason}</p>}
                <p>Requested last working day · {dateLabel(off.requestedDate)}</p>
                {off.notice && <p>Notice · {off.notice.days} days · {off.notice.decision}</p>}
                {off.lastDay && <p>Confirmed last working day · {dateLabel(off.lastDay)}</p>}
                {off.lastDay && record.stage !== 'withdrawn' && <p>Settlement deadline · {settlementDate ? dateLabel(settlementDate) : 'Pending HR lead confirmation'}
                    {escalation && !off.paidOn && <strong className="text-error"> · {escalation}</strong>}</p>}
                {off.paidOn && <p>Finance confirmed payment · {dateLabel(off.paidOn)}</p>}
                {off.lettersRecorded && <p>Relieving and experience letters recorded</p>}
                {off.rehire && <p>Rehire · {off.rehire}</p>}
            </div>
            {off.lastDay && <><EvidenceList title="Department clearance" items={listedClearance(off).map(item => {
                const plan = off.clearancePlan?.[item];
                const due = plan?.date ?? off.lastDay;
                const overdue = due ? daysBetween(due, today) : 0;
                const status = off.clearance[item] ?? 'Pending';
                const attention = overdue >= 7 ? 'Director attention' : overdue >= 3 ? 'HOD attention' : overdue > 0 ? 'Overdue' : '';
                return { name: item, value: [status, plan && (staffName(plan.ownerId) ?? 'Assigned'), plan && `Due ${dateLabel(plan.date)}`,
                    plan?.mandatory === false && 'Optional', status !== 'cleared' && record.stage !== 'withdrawn' && attention].filter(Boolean).join(' · ') };
            })} />{workspace.isHr && <EvidenceList title="Exit tasks" items={exitTasks.map(item => ({ name: item, value: off.tasks[item] ? `Recorded ${dateLabel(off.tasks[item])}` : 'Pending' }))} />}</>}
            {workspace.isHr && off.accessSchedule && <p className="text-sm">Approved IT revocation · {dateLabel(off.accessSchedule.date)} at {off.accessSchedule.time} IST</p>}
            {workspace.isHr && off.exitInterview && <p className="text-sm">Confidential interview · {off.exitInterview.theme} · {off.exitInterview.reference}</p>}
            {!!off.handoverItems?.length && <EvidenceList title="Assigned handover" items={off.handoverItems.map(item => ({ name: item.work, value: staffName(item.receiverId) ?? 'Assigned' }))} />}
            {off.assetRecoveries && <EvidenceList title="Registered assets" items={Object.values(off.assetRecoveries).map(asset => ({ name: asset.title, value: workspace.canReadSettlement ? `${asset.status} · ₹${asset.recovery}` : asset.status }))} />}
            {workspace.canReadSettlement && off.settlement && record.kind === 'offboarding' && <Button type="button" variant="solid" onClick={() => downloadSettlement(record)}>Download settlement inputs</Button>}
        </>}
        {workspace.canManageSettlement && record.data.letters && <section className="space-y-2">
            <h3 className="text-sm font-semibold">HR letters</h3>
            {Object.entries(record.data.letters).map(([kind, versions]) => versions.map(letter => <details key={`${kind}:${letter.version}`} className="rounded-xl border border-border p-3 text-sm">
                <summary className="cursor-pointer font-medium">{kind} · v{letter.version} · {letter.releasedOn ? 'Release recorded' : 'Draft'}</summary>
                <p className="mt-2 whitespace-pre-wrap break-words">{letter.body}</p>
                <Button className="mt-3" type="button" variant="solid" onClick={async () => {
                    const { jsPDF } = await import('jspdf');
                    const pdf = new jsPDF();
                    if (!letter.releasedOn) pdf.text('DRAFT', 20, 18);
                    const lines = pdf.splitTextToSize(letter.body, 170) as string[];
                    for (let i = 0; i < lines.length; i += 40) {
                        if (i) pdf.addPage();
                        pdf.text(lines.slice(i, i + 40), 20, 30);
                    }
                    pdf.save(`${kind.toLowerCase().replaceAll(' ', '-')}-v${letter.version}.pdf`);
                }}>Download letter PDF</Button>
            </details>))}
        </section>}
        {action && <section className="space-y-3 border-t border-border pt-4">
            <Choice name="action" label="Case action" value={action} onChange={value => setSelectedAction(value as CaseAction['action'])}
                options={available.map(value => ({ value, label: actionLabels[value] }))} />
            <ActionForm key={`${record.version}:${action}`} action={action} record={record} workspace={workspace} today={today} saving={saving} onSave={onSave} />
        </section>}
        {workspace.isHr && <details className="border-t border-border pt-3 text-sm"><summary className="cursor-pointer font-semibold">Case history ({record.history.length})</summary>
            <ol className="mt-2 space-y-2">{[...record.history].reverse().map((entry, index) => <li key={index} className="border-l-2 border-border pl-3">
                <p>{actionLabels[entry.action as CaseAction['action']] ?? entry.action}{entry.detail && ` · ${entry.detail}`}</p>
                <p className="text-xs text-text-secondary">{entry.by} · {dateTime.format(new Date(entry.at))}</p>
            </li>)}</ol>
        </details>}
    </article>;
}

export default function HRLifecycle({ orgId, initialCase }: { orgId: string; initialCase?: string | null }) {
    const [workspace, setWorkspace] = useState<Workspace>();
    const [kind, setKind] = useState<Kind>('onboarding');
    const [selected, setSelected] = useState<string | undefined>(initialCase ?? undefined);
    const [creating, setCreating] = useState(false);
    const [intakeOffer, setIntakeOffer] = useState<string>();
    const [search, setSearch] = useState('');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [refresh, setRefresh] = useState(0);
    const endpoint = `/api/hr/lifecycle?${new URLSearchParams({ orgId })}`;

    useEffect(() => {
        const controller = new AbortController();
        async function load() {
            setLoading(true);
            try {
                const response = await fetch(endpoint, { signal: controller.signal, cache: 'no-store' });
                const data = await response.json();
                if (!response.ok) throw new Error(data.error ?? 'Could not load HR lifecycle.');
                if (!controller.signal.aborted) {
                    setWorkspace(data);
                    if (initialCase) setKind(data.cases.find((item: LifecycleCase) => item.id === initialCase)?.kind ?? data.cases[0]?.kind ?? (data.isHr ? 'onboarding' : 'offboarding'));
                    else if (!data.isHr) setKind(data.cases[0]?.kind ?? 'offboarding');
                }
            } catch (problem) {
                if (!controller.signal.aborted) { setWorkspace(undefined); setError(problem instanceof Error ? problem.message : 'Could not load HR lifecycle.'); }
            } finally { if (!controller.signal.aborted) setLoading(false); }
        }
        void load();
        return () => controller.abort();
    }, [endpoint, refresh, initialCase]);

    async function save(method: 'POST' | 'PATCH', payload: object) {
        if (saving) return;
        setError('');
        setSaving(true);
        try {
            const response = await fetch(endpoint, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
            const data = await response.json();
            if (!response.ok) {
                const invalid = Object.keys(data.fields ?? {}).map(key => key.replace(/([A-Z])/g, ' $1').toLowerCase());
                throw new Error(`${data.error ?? 'Could not save the case.'}${invalid.length ? ` Check ${invalid.join(', ')}.` : ''}`);
            }
            setSelected(data.case.id);
            setCreating(false);
            setWorkspace(previous => previous && ({ ...previous, cases: [data.case, ...previous.cases.filter(item => item.id !== data.case.id)] }));
            setRefresh(value => value + 1);
        } catch (problem) {
            setError(problem instanceof Error ? problem.message : 'Could not save the case.');
        } finally { setSaving(false); }
    }

    const rows = (workspace?.cases ?? []).filter(item => item.kind === kind &&
        `${item.person_name} ${item.location} ${item.kind === 'offboarding' ? item.data.employeeCode : item.data.jobTitle}`.toLowerCase().includes(search.trim().toLowerCase()));
    const current = rows.find(item => item.id === selected) ?? rows[0];
    return <div className="space-y-4 text-text-primary">
        <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="Lifecycle module" className="flex flex-wrap gap-2">{(['onboarding', 'offboarding'] as const).filter(item => item === 'offboarding' || workspace?.isHr || workspace?.cases.some(record => record.kind === item)).map(item =>
                <Button type="button" key={item} variant={kind === item ? 'primary' : 'solid'} aria-pressed={kind === item} disabled={saving}
                    onClick={() => { setKind(item); setCreating(false); setSelected(undefined); setError(''); setSearch(''); }}>{item === 'onboarding' ? 'Onboarding' : 'Offboarding'}</Button>)}</div>
            {workspace?.isHr && <Button type="button" disabled={saving} onClick={() => { setIntakeOffer(undefined); setCreating(true); setError(''); }}>Start {kind}</Button>}
        </div>
        {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-error/40 bg-error/5 px-4 py-3 text-sm text-error">
            <span>{error}</span><Button type="button" variant="solid" size="sm" disabled={loading || saving} onClick={() => { setError(''); setRefresh(value => value + 1); }}>Refresh</Button>
        </div>}
        {loading && !workspace && <p role="status" className="text-sm text-text-secondary">Loading HR lifecycle…</p>}
        {workspace && <div className="grid items-start gap-4 lg:grid-cols-[minmax(230px,1fr)_minmax(0,2fr)]">
            <aside className={panel} aria-label={`${kind} cases`}>
                {workspace.isHr && kind === 'onboarding' && !!workspace.offers.length && <details className="space-y-2 rounded-xl border border-border p-3 text-sm">
                    <summary className="cursor-pointer font-semibold">Accepted offers awaiting HR intake ({workspace.offers.length})</summary>
                    <ul className="space-y-2">{workspace.offers.map(offer => <li key={offer.id} className="flex flex-wrap items-center justify-between gap-2">
                        <span>{offer.personName ?? 'Candidate'} · {dateLabel(offer.plannedDate ?? undefined)}</span>
                        <Button type="button" variant="solid" size="sm" disabled={saving} onClick={() => { setIntakeOffer(offer.id); setCreating(true); setError(''); }}>Open intake</Button>
                    </li>)}</ul>
                </details>}
                <label className="block space-y-1 text-sm font-medium"><span>Search cases</span>
                    <Input type="search" value={search} onChange={event => setSearch(event.target.value)} />
                </label>
                {rows.length ? <ul className="space-y-1">{rows.map(item => <li key={item.id}>
                    <button type="button" aria-current={current?.id === item.id && !creating ? true : undefined} disabled={saving}
                        onClick={() => { setSelected(item.id); setCreating(false); setError(''); }}
                        className="w-full rounded-lg border border-transparent px-3 py-2 text-left text-sm hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary aria-[current=true]:border-primary/40 aria-[current=true]:bg-primary/5">
                        <span className="block break-words font-semibold">{item.person_name}</span>
                        <span className={done.includes(item.stage) ? 'text-text-tertiary' : 'text-text-secondary'}>
                            {stageLabels[item.stage]} · {dateLabel(item.kind === 'onboarding' ? item.data.joinedDate ?? item.data.plannedDate : item.data.lastDay ?? item.data.requestedDate)}
                        </span>
                    </button></li>)}</ul> : <p className="text-sm text-text-secondary">{search ? 'No cases match your search.' : `No ${kind} cases yet.`}</p>}
            </aside>
            {creating ? <IntakeForm key={`${kind}:${intakeOffer ?? ''}`} kind={kind} initialOffer={intakeOffer} workspace={workspace} saving={saving} onSave={body => void save('POST', body)} onCancel={() => setCreating(false)} /> :
                current && <CaseDetail key={`${current.id}:${current.stage}`} record={current} workspace={workspace} saving={saving}
                    onSave={command => void save('PATCH', { id: current.id, version: current.version, command })} />}
        </div>}
    </div>;
}
