import { z } from 'zod';

export const LIFECYCLE_ROLES = ['hr', 'hr_ops', 'hr_executive', 'hr_manager', 'hr_head', 'hr_admin'] as const;
export const LIFECYCLE_LEADS = ['hr_manager', 'hr_head', 'hr_admin'];
export const employmentTypes = ['on-roll', 'intern', 'contract'] as const;
export const exitTypes = ['Resignation', 'Authorized exit', 'End of contract', 'Probation separation', 'Abandonment'] as const;
export const clearanceItems = ['Reporting manager', 'IT', 'Admin', 'Finance', 'HR'] as const;
export const onboardingTasks = ['IT access', 'Asset allocation', 'HR induction', 'Department induction', 'Policy acknowledgement and training', '7-day check-in', '30-day check-in', '60-day check-in'] as const;
export const exitTasks = ['Handover', 'Exit interview', 'Asset return or recovery', 'Access revocation'] as const;
export const letterKinds = ['Joining confirmation', 'Probation extension', 'Resignation acknowledgement', 'Relieving', 'Experience'] as const;
export type LifecycleLetter = { version: number; body: string; draftedOn: string; releasedOn?: string };
type Letters = Partial<Record<typeof letterKinds[number], LifecycleLetter[]>>;

export const rehireOptions = ['Eligible', 'Ineligible', 'Eligible with conditions'] as const;

const text = (max: number) => z.string().trim().min(1).max(max);
const note = text(1000);
const date = z.string().date();
const id = z.string().uuid();
const amount = z.number().nonnegative().max(100_000_000);
const days = z.number().int().nonnegative().max(366);
const checklistName = text(80).refine(value => !['__proto__', 'constructor', 'prototype'].includes(value), 'Enter a department name.');
export const createCaseInput = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('onboarding'), offerId: id.optional(), personName: text(180),
        email: z.string().trim().toLowerCase().email().max(254), phone: z.string().trim().regex(/^\+?[\d ()-]{7,24}$/)
            .transform(value => value.replace(/\D/g, '')).pipe(z.string().min(7).max(15)),
        dateOfBirth: date.optional(), jobTitle: text(120), department: text(120), location: text(120),
        employmentType: z.enum(employmentTypes), plannedDate: date, managerId: id.optional(), rehireReason: note.optional() }),
    z.object({ kind: z.literal('offboarding'), employeeId: id, exitType: z.enum(exitTypes), reason: note,
        requestedDate: date, contactAttempts: z.array(date).max(20).optional(), absenceSince: date.optional() }),
]);

export const caseAction = z.discriminatedUnion('action', [
    z.object({ action: z.literal('document'), item: text(100), status: z.enum(['verified', 'rejected', 'waived']), reason: note }),
    z.object({ action: z.literal('verification'), outcome: z.enum(['clear', 'discrepancy', 'unable to verify', 'approved']), reason: note }),
    z.object({ action: z.literal('reschedule'), date, reason: note }),
    z.object({ action: z.literal('no_show'), reason: note }),
    z.object({ action: z.literal('withdraw_offer'), reason: note }),
    z.object({ action: z.literal('join'), date, probationEnd: date.optional() }),
    z.object({ action: z.literal('onboarding_task'), item: z.enum(onboardingTasks), reason: note, concern: z.boolean().optional() }),
    z.object({ action: z.literal('schedule_onboarding'), item: z.enum(onboardingTasks), date, ownerId: id, reason: note }),
    z.object({ action: z.literal('assign_buddy'), employeeId: id, reason: note }),
    z.object({ action: z.literal('probation_recommendation'), outcome: z.enum(['confirmed', 'extended', 'separation']), reason: note }),
    z.object({ action: z.literal('record_joining_contact'), status: z.enum(['confirmed', 'delayed', 'unreachable']), reason: note }),
    z.object({ action: z.literal('probation'), outcome: z.enum(['confirmed', 'extended', 'separation']), end: date.optional(), reason: note }),
    z.object({ action: z.literal('complete_onboarding'), reason: note }),
    z.object({ action: z.literal('notice'), days, decision: z.enum(['Served', 'Waived', 'Shortfall recovery', 'Buyout']), reason: note }),
    z.object({ action: z.literal('last_day'), date, reason: note }),
    z.object({ action: z.literal('settlement_deadline'), days: z.number().int().min(1).max(366), reason: note }),
    z.object({ action: z.literal('clearance'), item: checklistName, status: z.enum(['cleared', 'hold', 'pending']), reason: note }),
    z.object({ action: z.literal('plan_clearance'), item: checklistName, ownerId: id, date, mandatory: z.boolean(), reason: note }),
    z.object({ action: z.literal('handover_item'), work: text(200), receiverId: id, reference: note }),
    z.object({ action: z.literal('exit_interview'), theme: text(100), reference: note }),
    z.object({ action: z.literal('access_schedule'), date, time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), reason: note }),
    z.object({ action: z.literal('asset_recovery'), assetId: id, status: z.enum(['issued', 'returned', 'damaged', 'missing']), recovery: amount, reason: note }),
    z.object({ action: z.literal('exit_task'), item: z.enum(exitTasks), reason: note }),
    z.object({ action: z.literal('withdraw_exit'), reason: note }),
    z.object({ action: z.literal('reopen_case'), reason: note }),
    z.object({ action: z.literal('review_approval'), decision: z.enum(['approve', 'decline']), reason: note }),
    z.object({ action: z.literal('settlement'), attendanceDays: days, leaveDays: z.number().nonnegative().max(366), basis: text(180),
        recoveries: amount, assetRecoveries: amount, noticeAdjustment: z.number().min(-100_000_000).max(100_000_000) }),
    z.object({ action: z.literal('release'), reason: note }),
    z.object({ action: z.literal('paid'), date, reason: note }),
    z.object({ action: z.literal('exit_letters'), reason: note }),
    z.object({ action: z.literal('draft_letter'), kind: z.enum(letterKinds), template: text(8000), reason: note }),
    z.object({ action: z.literal('release_letter'), kind: z.enum(letterKinds), reason: note }),
    z.object({ action: z.literal('close_exit'), rehire: z.enum(rehireOptions), reason: note }),
]);
export const updateCaseInput = z.object({ id, version: z.number().int().min(0), command: caseAction });
export type CaseAction = z.infer<typeof caseAction>;
export type ApprovalProposal = Extract<CaseAction, { action: 'verification' | 'reschedule' | 'probation' | 'notice' | 'last_day' | 'withdraw_exit' | 'reopen_case' }>;
export type LifecycleApproval = {
    requestor: string; proposal: ApprovalProposal; status: 'pending' | 'approved' | 'declined';
    steps: { level: 'Department head' | 'HR Head' | 'Director'; userId: string }[];
    currentApproverId?: string; completed: number; requestVersion?: number;
};

export type Onboarding = {
    email: string; phone: string; dateOfBirth?: string; jobTitle: string; department: string; employmentType: typeof employmentTypes[number];
    plannedDate: string; managerId?: string; previousEmployeeId?: string; joinedDate?: string; probationEnd?: string;
    documents: Record<string, 'verified' | 'rejected' | 'waived'>; verification?: 'clear' | 'discrepancy' | 'unable to verify' | 'approved';
    tasks: Partial<Record<typeof onboardingTasks[number], string>>;
    probation?: 'confirmed' | 'extended' | 'separation'; pfEligible?: boolean | null;
    plan?: Partial<Record<typeof onboardingTasks[number], { date: string; ownerId: string }>>;
    buddyId?: string; concerns?: Partial<Record<typeof onboardingTasks[number], string>>;
    recommendation?: { outcome: NonNullable<Onboarding['probation']>; reason: string };
    reconfirmation?: { status: 'confirmed' | 'delayed' | 'unreachable'; date: string }; letters?: Letters; approval?: LifecycleApproval;
};
export type Offboarding = {
    employeeCode: string; exitType: typeof exitTypes[number]; reason: string; requestedDate: string;
    absenceSince?: string; contactAttempts?: string[]; notice?: { days: number; decision: string }; lastDay?: string;
    deadlineDays?: number; clearance: Partial<Record<string, 'cleared' | 'hold' | 'pending'>>;
    clearancePlan?: Record<string, { date: string; ownerId: string; mandatory: boolean }>;
    department?: string; letters?: Letters; approval?: LifecycleApproval; accessSchedule?: { date: string; time: string };
    handoverItems?: { work: string; receiverId: string; reference: string }[];
    exitInterview?: { theme: string; reference: string };
    assetRecoveries?: Record<string, { title: string; status: 'issued' | 'returned' | 'damaged' | 'missing'; recovery: number }>;
    settlementHistory?: { inputs: NonNullable<Offboarding['settlement']>; releasedOn?: string }[];
    tasks: Partial<Record<typeof exitTasks[number], string>>;
    settlement?: Omit<Extract<CaseAction, {action: 'settlement'}>, 'action'>; paidOn?: string; lettersRecorded?: boolean;
    rehire?: typeof rehireOptions[number];
};
export type LifecycleStage = 'prejoining' | 'induction' | 'no_show' | 'offer_withdrawn' | 'notice' | 'clearance' | 'settlement_ready' | 'released' | 'paid' | 'withdrawn' | 'closed';
export const stageLabels: Record<LifecycleStage, string> = {
    prejoining: 'Pre-joining', induction: 'Induction & probation', no_show: 'No-show', offer_withdrawn: 'Offer withdrawn',
    notice: 'Notice', clearance: 'Clearance', settlement_ready: 'Settlement ready', released: 'Settlement handed off',
    paid: 'Paid', withdrawn: 'Withdrawn', closed: 'Closed',
};
export type LifecycleCase = {
    id: string; person_name: string; location: string; stage: LifecycleStage; version: number;
    employee_id: string | null; source_offer_id: string | null; created_at: string;
    history: { action: string; detail?: string; at: string; by: string }[];
} & ({kind: 'onboarding'; data: Onboarding} | {kind: 'offboarding'; data: Offboarding});

export function documentItems(type: Onboarding['employmentType']) {
    const required = ['Photograph', 'Proof of identity and address', 'PAN', 'Bank proof', 'Signed appointment letter'];
    if (type !== 'contract') required.push('Education certificates');
    if (type === 'on-roll') required.push('Previous relieving letter', 'Three salary slips', 'Provident fund details');
    return required;
}

const india = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
export const indiaDate = (now = new Date()) => india.format(now);
export function addDays(value: string, count: number) {
    const next = new Date(`${value}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + count);
    return next.toISOString().slice(0, 10);
}
function sixMonthsAfter(value: string) {
    const next = new Date(`${value.slice(0, 7)}-01T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth() + 6);
    const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
    next.setUTCDate(Math.min(Number(value.slice(8)), lastDay));
    return next.toISOString().slice(0, 10);
}
export function daysBetween(from: string, to: string) {
    return (Date.parse(to) - Date.parse(from)) / 86_400_000;
}

export class LifecycleError extends Error {
    constructor(message: string, readonly status = 409) { super(message); }
}
function check(condition: unknown, message: string): asserts condition {
    if (!condition) throw new LifecycleError(message);
}
function leadOnly(isLead: boolean) {
    if (!isLead) throw new LifecycleError('This decision requires an HR lead.', 403);
}
export const missingDocuments = (data: Onboarding) => documentItems(data.employmentType)
    .filter(item => !['verified', 'waived'].includes(data.documents[item]));
export const listedClearance = (data: Offboarding) => [...new Set([...clearanceItems, ...Object.keys(data.clearancePlan ?? {})])];
export const pendingClearance = (data: Offboarding, includeOptional = false) => listedClearance(data)
    .filter(item => data.clearance[item] !== 'cleared' && (includeOptional || data.clearancePlan?.[item]?.mandatory !== false));

export function availableLetters(record: LifecycleCase): (typeof letterKinds[number])[] {
    if (record.kind === 'onboarding') {
        if (record.stage !== 'induction') return [];
        if (record.data.probation === 'confirmed' || (record.data.joinedDate && !record.data.probationEnd)) return ['Joining confirmation'];
        return record.data.probation === 'extended' ? ['Probation extension'] : [];
    }
    if (record.stage === 'notice') return record.data.exitType === 'Resignation' ? ['Resignation acknowledgement'] : [];
    if (['clearance', 'settlement_ready', 'released', 'paid'].includes(record.stage)) {
        return record.data.exitType === 'Resignation' ? ['Resignation acknowledgement', 'Relieving', 'Experience'] : ['Relieving', 'Experience'];
    }
    return [];
}

function changeLetter(record: LifecycleCase, command: Extract<CaseAction, { action: 'draft_letter' | 'release_letter' }>, today: string) {
    check(availableLetters(record).includes(command.kind), 'This letter is not available at the current workflow stage.');
    const versions = record.data.letters?.[command.kind] ?? [];
    const last = versions.at(-1);
    const data = { ...record.data };
    if (command.action === 'draft_letter') {
        check(versions.length < 20, 'This letter has reached its version limit.');
        const fields: Record<string, string | undefined> = { employee_name: record.person_name, location: record.location, date: today };
        if (record.kind === 'onboarding') Object.assign(fields, {
            joining_date: record.data.joinedDate, probation_end: record.data.probationEnd, job_title: record.data.jobTitle,
        });
        else Object.assign(fields, { employee_code: record.data.employeeCode, last_working_day: record.data.lastDay });
        const body = command.template.replace(/{{\s*([a-z_]+)\s*}}/gi, (placeholder, key: string) => fields[key.toLowerCase()] || placeholder);
        check(!/({{|}})/.test(body), 'Resolve every template placeholder before saving this letter draft.');
        data.letters = { ...data.letters, [command.kind]: [...versions, { version: versions.length + 1, body, draftedOn: today }] };
    } else {
        check(last && !last.releasedOn, 'Create a new letter draft before recording release.');
        if (record.kind === 'offboarding' && command.kind !== 'Resignation acknowledgement') {
            check(!pendingClearance(record.data, true).length, 'Complete all clearance lines before release.');
        }
        data.letters = { ...data.letters, [command.kind]: [...versions.slice(0, -1), { ...last, releasedOn: today }] };
        if (record.kind === 'offboarding' && ['Relieving', 'Experience'].every(kind =>
            data.letters?.[kind as 'Relieving' | 'Experience']?.at(-1)?.releasedOn)) {
            (data as Offboarding).lettersRecorded = true;
        }
    }
    return { stage: record.stage, data, detail: `${command.kind} · ${command.reason}`, employee: null };
}

// The route writes this transition and its audit entry together with any employee change.
export function transitionCase(record: LifecycleCase, command: CaseAction, isLead: boolean, today = indiaDate(), assetTitle?: string) {
    if (command.action === 'draft_letter' || command.action === 'release_letter') return changeLetter(record, command, today);
    const { stage } = record;
    let next = stage;
    let detail = 'reason' in command ? command.reason : undefined;
    const change = { employee: null as 'join' | 'exit' | null };

    if (record.kind === 'onboarding') {
        const data: Onboarding = { ...record.data };
        const docsReady = missingDocuments(data);
        switch (command.action) {
            case 'document':
                check(stage === 'prejoining' && documentItems(data.employmentType).includes(command.item), 'This document cannot be changed.');
                if (command.status === 'waived') {
                    leadOnly(isLead);
                    check(command.item === 'Previous relieving letter', 'Only the previous relieving letter can be waived.');
                }
                data.documents = { ...data.documents, [command.item]: command.status };
                detail = `${command.item} ${command.status} · ${command.reason}`;
                break;
            case 'verification':
                check(stage === 'prejoining' && !docsReady.length, 'Verify all required documents before recording background verification.');
                if (command.outcome === 'approved' || ['discrepancy', 'unable to verify'].includes(data.verification ?? '')) leadOnly(isLead);
                if (command.outcome === 'approved') check(['discrepancy', 'unable to verify'].includes(data.verification ?? ''), 'Record a verification exception first.');
                data.verification = command.outcome;
                detail = `${command.outcome} · ${command.reason}`;
                break;
            case 'reschedule':
                check(stage === 'prejoining' && command.date >= today && command.date !== data.plannedDate, 'Choose a different joining date today or later.');
                detail = `${data.plannedDate} → ${command.date} · ${command.reason}`;
                data.plannedDate = command.date;
                break;
            case 'no_show':
                check(stage === 'prejoining' && today >= addDays(data.plannedDate, 7), 'No-show can be recorded seven days after the planned joining date.');
                next = 'no_show';
                break;
            case 'withdraw_offer':
                leadOnly(isLead);
                check(stage === 'prejoining' && ['discrepancy', 'unable to verify'].includes(data.verification ?? ''), 'Record a verification exception before withdrawing the offer.');
                next = 'offer_withdrawn';
                break;
            case 'join':
                check(stage === 'prejoining' && command.date <= today, 'Choose an actual joining date today or earlier.');
                check(!docsReady.length, `Verify required documents first: ${docsReady.join(', ')}.`);
                check(data.verification === 'clear' || data.verification === 'approved', 'Background verification must be clear or approved by an HR lead.');
                check(!command.probationEnd || (data.employmentType !== 'intern' && command.probationEnd > command.date), 'Probation must end after the actual joining date and does not apply to interns.');
                data.joinedDate = command.date;
                data.probationEnd = command.probationEnd ?? (data.employmentType === 'on-roll' ? sixMonthsAfter(command.date) : undefined);
                data.pfEligible = data.employmentType === 'contract' ? null : data.employmentType === 'on-roll';
                change.employee = 'join';
                next = 'induction';
                detail = `Actual joining date ${command.date}`;
                break;
            case 'record_joining_contact':
                check(stage === 'prejoining', 'Joining contact is only recorded before joining.');
                data.reconfirmation = { status: command.status, date: today };
                detail = `${command.status} · ${command.reason}`;
                break;
            case 'schedule_onboarding':
                check(stage === 'induction' && data.joinedDate && command.date >= data.joinedDate && !data.tasks[command.item], 'Choose an incomplete task and a date on or after joining.');
                data.plan = { ...data.plan, [command.item]: { date: command.date, ownerId: command.ownerId } };
                detail = `${command.item} · ${command.date} · ${command.reason}`;
                break;
            case 'assign_buddy':
                check(stage === 'induction' && command.employeeId !== record.employee_id, 'Choose a different employee during induction.');
                data.buddyId = command.employeeId;
                break;
            case 'probation_recommendation':
                check(stage === 'induction' && data.probationEnd && data.probation !== 'confirmed' &&
                    today >= addDays(data.probationEnd, -30), 'Probation review is not open.');
                data.recommendation = { outcome: command.outcome, reason: command.reason };
                detail = `${command.outcome} · ${command.reason}`;
                break;
            case 'onboarding_task':
                check(stage === 'induction' && data.joinedDate, 'Confirm joining first.');
                { const day = /^(7|30|60)-day/.exec(command.item);
                    if (day) check(today >= (data.plan?.[command.item]?.date ?? addDays(data.joinedDate, Number(day[1]))), 'This check-in is not due yet.'); }
                data.tasks = { ...data.tasks, [command.item]: today };
                if (command.concern) data.concerns = { ...data.concerns, [command.item]: command.reason };
                detail = `${command.item} · ${command.reason}`;
                break;
            case 'probation':
                leadOnly(isLead);
                check(stage === 'induction' && data.probationEnd && data.probation !== 'confirmed', 'No pending probation review.');
                check(today >= addDays(data.probationEnd, -30), 'Probation review opens 30 days before the end date.');
                if (command.outcome === 'extended') {
                    check(command.end && command.end > data.probationEnd && command.end > today, 'Enter a future probation end date after the current end date.');
                    detail = `Extended: ${data.probationEnd} → ${command.end} · ${command.reason}`;
                    data.probationEnd = command.end;
                    delete data.recommendation;
                } else {
                    detail = `${command.outcome} · ${command.reason}`;
                }
                data.probation = command.outcome;
                if (command.outcome === 'separation') next = 'closed';
                break;
            case 'reopen_case':
                leadOnly(isLead);
                if (stage === 'closed') {
                    check(data.joinedDate && data.probation !== 'separation', 'Resolve the linked probation exit before revisiting onboarding.');
                    next = 'induction';
                } else {
                    check(['no_show', 'offer_withdrawn'].includes(stage) && !record.source_offer_id,
                        'Reopen a direct hire here, or restore a linked offer in Recruitment first.');
                    next = 'prejoining';
                }
                break;
            case 'complete_onboarding': {
                check(stage === 'induction', 'Only an induction case can be closed.');
                const outstanding = onboardingTasks.filter(item => !data.tasks[item]);
                check(!outstanding.length, `Complete onboarding tasks first: ${outstanding.join(', ')}.`);
                check(!data.probationEnd || data.probation === 'confirmed', 'Record the approved probation outcome first.');
                next = 'closed';
                break;
            }
            default:
                throw new LifecycleError('Choose an onboarding action.');
        }
        return { stage: next, data, detail, ...change };
    }

    const data: Offboarding = { ...record.data };
    switch (command.action) {
        case 'notice':
            check(stage === 'notice', 'Notice is already finalized.');
            if (command.decision !== 'Served') leadOnly(isLead);
            data.notice = { days: command.days, decision: command.decision };
            detail = `${command.decision}, ${command.days} days · ${command.reason}`;
            break;
        case 'last_day':
            check(['notice', 'clearance', 'settlement_ready'].includes(stage) && data.notice, 'Record notice first. The last working day is locked after settlement handoff.');
            check(command.date !== data.lastDay, 'Choose a different last working day.');
            detail = `${data.lastDay ? `${data.lastDay} → ` : ''}${command.date} · ${command.reason}`;
            if (data.lastDay && data.clearancePlan) {
                const shift = daysBetween(data.lastDay, command.date);
                data.clearancePlan = Object.fromEntries(Object.entries(data.clearancePlan).map(([item, plan]) =>
                    [item, { ...plan, date: addDays(plan.date, shift) }]));
            }
            if (data.lastDay && data.accessSchedule && !data.tasks['Access revocation']) {
                data.accessSchedule = { ...data.accessSchedule, date: addDays(data.accessSchedule.date, daysBetween(data.lastDay, command.date)) };
            }
            data.lastDay = command.date;
            delete data.settlement;
            next = 'clearance';
            break;
        case 'settlement_deadline':
            leadOnly(isLead);
            check(stage === 'notice' || stage === 'clearance', 'The settlement deadline is locked after preparation.');
            data.deadlineDays = command.days;
            detail = `${command.days} days after the last working day · ${command.reason}`;
            break;
        case 'plan_clearance':
            leadOnly(isLead);
            check(stage === 'clearance' && data.lastDay && command.date >= today && !data.lettersRecorded,
                'Set the owner and due date during clearance, before issuing letters.');
            check(command.mandatory || !(clearanceItems as readonly string[]).includes(command.item), 'The core five clearance departments are mandatory.');
            data.clearancePlan = { ...data.clearancePlan, [command.item]: { date: command.date, ownerId: command.ownerId, mandatory: command.mandatory } };
            detail = `${command.item} · Due ${command.date} · ${command.reason}`;
            break;
        case 'handover_item':
            check(stage === 'clearance' && (data.handoverItems?.length ?? 0) < 100, 'Handover is tracked during clearance, up to 100 items.');
            data.handoverItems = [...(data.handoverItems ?? []), { work: command.work, receiverId: command.receiverId, reference: command.reference }];
            detail = command.work;
            break;
        case 'exit_interview':
            check(stage === 'clearance', 'Record exit interview evidence during clearance.');
            data.exitInterview = { theme: command.theme, reference: command.reference };
            data.tasks = { ...data.tasks, 'Exit interview': today };
            detail = 'Restricted HR interview record updated';
            break;
        case 'access_schedule':
            leadOnly(isLead);
            check(stage === 'clearance' && data.lastDay && command.date >= today, 'Set an approved access revocation time during clearance.');
            check(command.date >= data.lastDay || ['Authorized exit', 'Abandonment'].includes(data.exitType), 'Only an authorised exit or abandonment allows early revocation.');
            data.accessSchedule = { date: command.date, time: command.time };
            detail = `${command.date} ${command.time} IST · ${command.reason}`;
            break;
        case 'asset_recovery':
            check(stage === 'clearance' || stage === 'settlement_ready', 'Asset recovery is locked after handoff.');
            check(assetTitle && (data.assetRecoveries?.[command.assetId] || Object.keys(data.assetRecoveries ?? {}).length < 100), 'Choose a registered asset.');
            check(command.status === 'damaged' || command.status === 'missing' || command.recovery === 0, 'Only damaged and missing assets can have a recovery.');
            data.assetRecoveries = { ...data.assetRecoveries, [command.assetId]: { title: assetTitle, status: command.status, recovery: command.recovery } };
            if (stage === 'settlement_ready') { delete data.settlement; next = 'clearance'; }
            detail = `${assetTitle} ${command.status} · ${command.reason}`;
            break;
        case 'clearance':
            check(listedClearance(data).includes(command.item), 'Choose a listed clearance line.');
            check(stage === 'clearance' || stage === 'settlement_ready', 'Clearance is available after the last working day is confirmed and before handoff.');
            data.clearance = { ...data.clearance, [command.item]: command.status };
            if (stage === 'settlement_ready') { delete data.settlement; next = 'clearance'; }
            if (command.status !== 'cleared') delete data.lettersRecorded;
            detail = `${command.item} ${command.status} · ${command.reason}`;
            break;
        case 'exit_task':
            check(stage === 'clearance' || stage === 'settlement_ready', 'Exit tasks are available during clearance.');
            data.tasks = { ...data.tasks, [command.item]: today };
            if (stage === 'settlement_ready') { delete data.settlement; next = 'clearance'; }
            detail = `${command.item} · ${command.reason}`;
            break;
        case 'withdraw_exit':
            leadOnly(isLead);
            check(data.exitType === 'Resignation' && ['notice', 'clearance', 'settlement_ready'].includes(stage) &&
                today < (data.lastDay ?? data.requestedDate), 'Only a resignation before the last working day can be withdrawn.');
            delete data.settlement;
            next = 'withdrawn';
            break;
        case 'settlement': {
            check(stage === 'clearance' || stage === 'settlement_ready', 'Settlement is locked after handoff.');
            const pending = pendingClearance(data);
            check(!pending.length, `Clearance pending: ${pending.join(', ')}.`);
            check(data.deadlineDays, 'An HR lead must record the confirmed settlement timeline first.');
            check(data.tasks['Asset return or recovery'], 'Record asset return or recovery first.');
            const { attendanceDays, leaveDays, basis, recoveries, assetRecoveries, noticeAdjustment } = command;
            const registered = data.assetRecoveries && Object.values(data.assetRecoveries);
            check(!registered?.some(asset => asset.status === 'issued'), 'Record return or recovery for each registered asset first.');
            data.settlement = { attendanceDays, leaveDays, basis, recoveries, noticeAdjustment,
                assetRecoveries: registered?.length ? Math.round(registered.reduce((sum, asset) => sum + asset.recovery, 0) * 100) / 100 : assetRecoveries };
            next = 'settlement_ready';
            break;
        }
        case 'release':
            check(stage === 'settlement_ready' && data.settlement && !pendingClearance(data).length, 'Prepare settlement inputs and complete mandatory clearance first.');
            next = 'released';
            break;
        case 'paid':
            check(stage === 'released' && data.lastDay && command.date >= data.lastDay && command.date <= today, 'Record a payment date from the last working day through today after handoff.');
            data.paidOn = command.date;
            detail = `${command.date} · ${command.reason}`;
            next = 'paid';
            break;
        case 'exit_letters':
            check(['clearance', 'settlement_ready', 'released', 'paid'].includes(stage) && !pendingClearance(data, true).length, 'Complete every clearance before releasing exit letters.');
            data.lettersRecorded = true;
            break;
        case 'reopen_case':
            leadOnly(isLead);
            check(stage === 'closed' && data.paidOn, 'Only an approved closed exit can be reopened for review.');
            next = 'paid';
            break;
        case 'close_exit': {
            leadOnly(isLead);
            check(stage === 'paid' && data.lettersRecorded && !pendingClearance(data).length, 'Record payment, exit letters and all clearances before closing.');
            const pending = exitTasks.filter(item => !data.tasks[item]);
            check(!pending.length, `Record exit tasks first: ${pending.join(', ')}.`);
            data.rehire = command.rehire;
            detail = `${command.rehire} · ${command.reason}`;
            change.employee = 'exit';
            next = 'closed';
            break;
        }
        default:
            throw new LifecycleError('Choose an offboarding action.');
    }
    return { stage: next, data, detail, ...change };
}
