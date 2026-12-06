import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { allRows } from '@/backend/lib/candidates/paged-rows';
import { indiaDay } from '@/backend/lib/candidates/workdays';

const label = z.string().trim().min(1).max(160);
const questionList = z.array(label).max(12).refine(items => new Set(items).size === items.length, 'Use a different label for each entry.');
const configSchema = z.object({
    reasons: questionList.refine(items => items.length > 0, 'Add at least one exit reason.'),
    questions: questionList,
    shortNoticeQuestions: questionList,
    feedbackQuestions: questionList,
});
const defaultConfig: ExitConfig = {
    reasons: ['Resignation', 'End of contract', 'Retirement', 'Other'],
    questions: [],
    shortNoticeQuestions: ['Why are you unable to serve the full notice period?'],
    feedbackQuestions: ['What led to your decision to leave?', 'What could we improve?'],
};
const answers = z.array(z.string().trim().min(1).max(2000)).max(12);
const version = { caseId: z.uuid(), revision: z.number().int().nonnegative() };
const taskVersion = { ...version, taskId: z.uuid() };
const money = z.number().int().nonnegative().max(100_000_000_00);
const resultNote = z.string().trim().max(2000);
export const exitInput = z.discriminatedUnion('action', [
    z.object({ action: z.literal('config'), config: configSchema }),
    z.object({ action: z.literal('resign'), profileId: z.uuid(), letter: z.string().trim().min(1, 'Enter the resignation letter.').max(10000), fullNotice: z.boolean(), answers, shortAnswers: answers }),
    z.object({ action: z.literal('start'), profileId: z.uuid() }),
    z.object({ action: z.literal('decide'), caseId: z.uuid(), approve: z.boolean(), note: resultNote })
        .refine(input => input.approve || input.note, 'Enter a reason for declining.'),
    z.object({
        action: z.literal('details'), ...version, reason: label, lastWorkingDay: z.iso.date(),
        noticeType: z.enum(['full', 'manual', 'waiver', 'buyout']), noticeDays: z.number().int().min(0).max(365).nullable(),
        waivedDays: z.number().int().min(1).max(365).nullable(), buyoutPaise: money.nullable(), accessThrough: z.iso.date().nullable(),
    }).refine(input => input.noticeType !== 'waiver' || (input.waivedDays !== null && input.noticeDays !== null && input.waivedDays <= input.noticeDays),
        'Enter the notice and waived days. The waiver cannot exceed the notice period.')
        .refine(input => input.noticeType !== 'buyout' || input.buyoutPaise !== null, 'Enter the notice buyout amount.'),
    z.object({ action: z.literal('authorize_access'), ...version }),
    z.object({ action: z.literal('cancel_access'), ...version }),
    z.object({
        action: z.literal('task_add'), ...version, kind: z.enum(['clearance', 'handover', 'asset', 'feedback', 'letter']),
        label, assigneeId: z.uuid(), notifyOn: z.iso.date(), dueOn: z.iso.date(), reportId: z.uuid().nullable(),
    }).refine(input => input.notifyOn <= input.dueOn, 'The notification date must be on or before the due date.'),
    z.object({
        action: z.literal('task_done'), ...taskVersion, note: resultNote,
        outcome: z.enum(['returned', 'damaged', 'lost']).optional(), chargePaise: money.optional(), answers: answers.optional(),
    }),
    z.object({ action: z.literal('task_cancel'), ...taskVersion }),
    z.object({ action: z.literal('release'), ...taskVersion }),
    z.object({ action: z.literal('settle'), ...version }),
    z.object({ action: z.literal('finish'), ...version }),
]);

export type ExitInput = z.infer<typeof exitInput>;
export type ExitConfig = z.infer<typeof configSchema>;
export type ExitStatus = 'pending' | 'declined' | 'active' | 'relieved';
export type ExitTaskKind = Extract<ExitInput, { action: 'task_add' }>['kind'];
export type ExitAnswer = { question: string; answer: string };
export type ExitResignation = { letter: string; fullNotice: boolean; answers: ExitAnswer[]; shortAnswers: ExitAnswer[] };
export interface ExitPerson {
    id: string;
    user_id: string | null;
    first_name: string;
    last_name: string;
    employee_code: string;
    reporting_manager_id: string | null;
}
export interface ExitSummary {
    id: string;
    employee_name: string;
    employee_code: string;
    employee_user_id: string | null;
    manager_user_id: string | null;
    source: 'resignation' | 'administrative';
    status: ExitStatus;
    submitted_on: string;
    last_working_day: string | null;
    revision: number;
}
export interface ExitDetail extends ExitSummary {
    resignation?: ExitResignation | null;
    decision_note?: string | null;
    reason?: string | null;
    notice_type?: Extract<ExitInput, { action: 'details' }>['noticeType'] | null;
    notice_days?: number | null;
    waived_days?: number | null;
    buyout_paise?: number | null;
    access_through?: string | null;
    access_approved_by?: string | null;
    access_revoked_at?: string | null;
    access_error?: string | null;
    settled_at?: string | null;
    relieved_at?: string | null;
}
export interface ExitTask {
    id: string;
    exit_id: string;
    kind: ExitTaskKind;
    label: string;
    assignee_id: string | null;
    report_id: string | null;
    notify_on: string;
    due_on: string;
    questions: string[];
    file_name: string | null;
    signed_name: string | null;
    result: { note?: string; outcome?: 'returned' | 'damaged' | 'lost'; chargePaise?: number; feedback?: ExitAnswer[] } | null;
    completed_at: string | null;
    notified_at: string | null;
    released_at: string | null;
    error: string | null;
}
export interface ExitWorkspace {
    userId: string;
    canManage: boolean;
    canManageAccess: boolean;
    today: string;
    config: ExitConfig;
    cases: ExitSummary[];
    assigned: ExitTask[];
    people: ExitPerson[];
}

export type ExitActor = { userId: string; orgId: string; canManage: boolean; canManageAccess: boolean };
type StoredTask = ExitTask & { file_path: string | null; signed_path: string | null };
const CASES = 'hr_exit_cases';
const TASKS = 'hr_exit_tasks';
const SETTINGS = 'hr_exit_settings';
const BUCKET = 'hr-exit-letters';
const summaryColumns = 'id, employee_name, employee_code, employee_user_id, manager_user_id, source, status, submitted_on, last_working_day, revision';
const taskColumns = 'id, exit_id, kind, label, assignee_id, report_id, notify_on, due_on, questions, file_name, signed_name, result, completed_at, notified_at, released_at, error';
const personColumns = 'id, user_id, first_name, last_name, employee_code, reporting_manager_id';
const detailColumns = `${summaryColumns}, resignation, decision_note, reason, notice_type, notice_days, waived_days, buyout_paise, access_through, access_approved_by, access_revoked_at, access_error, settled_at, relieved_at` as const;
const storedTaskColumns = `${taskColumns}, file_path, signed_path` as const;

export class ExitError extends Error {
    constructor(public readonly status: number, message: string) { super(message); }
}

function check(error: { code?: string; message: string } | null) {
    if (!error) return;
    const statuses: Record<string, number> = { P4000: 400, P4030: 403, P4040: 404, P4090: 409 };
    const status = statuses[error.code ?? ''];
    if (status) throw new ExitError(status, error.message);
    if (error.code === '23505') throw new ExitError(409, 'This employee already has an open exit or this reporting handover is assigned.');
    if (['42P01', '42883', 'PGRST202', 'PGRST205'].includes(error.code ?? '')) {
        throw new ExitError(503, 'Apply the exit management database migration first.');
    }
    throw error;
}

async function settings(db: SupabaseClient, orgId: string): Promise<ExitConfig> {
    const result = await db.from(SETTINGS).select('config').eq('organization_id', orgId).maybeSingle();
    check(result.error);
    return result.data ? configSchema.parse(result.data.config) : defaultConfig;
}

export async function readExitWorkspace(db: SupabaseClient, actor: ExitActor): Promise<ExitWorkspace> {
    const { orgId, userId, canManage } = actor;
    const [config, cases, assigned, people] = await Promise.all([
        settings(db, orgId),
        allRows<ExitSummary>((from, to) => {
            const cases = db.from(CASES).select(summaryColumns).eq('organization_id', orgId).eq('mh6_managed', false);
            return (canManage ? cases : cases.eq('manager_user_id', userId).eq('source', 'resignation'))
                .order('created_at', { ascending: false }).order('id').range(from, to);
        }),
        allRows<ExitTask>((from, to) => db.from(TASKS).select(taskColumns).eq('organization_id', orgId)
            .eq('assignee_id', userId).is('cancelled_at', null).order('due_on').order('id').range(from, to)),
        canManage ? allRows<ExitPerson>((from, to) => db.from('employee_profiles').select(personColumns)
            .eq('organization_id', orgId).or('is_active.eq.true,is_active.is.null').order('first_name').order('id').range(from, to)) : [],
    ]);
    return { ...actor, today: indiaDay(new Date()), config, cases, assigned, people };
}

async function loadCase(db: SupabaseClient, orgId: string, id: string): Promise<ExitDetail> {
    const result = await db.from(CASES).select(detailColumns).eq('organization_id', orgId).eq('mh6_managed', false).eq('id', id).maybeSingle();
    check(result.error);
    if (!result.data) throw new ExitError(404, 'Exit case not found.');
    return result.data as ExitDetail;
}

async function loadTask(db: SupabaseClient, orgId: string, caseId: string, taskId: string): Promise<StoredTask> {
    const result = await db.from(TASKS).select(storedTaskColumns)
        .eq('organization_id', orgId).eq('exit_id', caseId).eq('id', taskId).is('cancelled_at', null).maybeSingle();
    check(result.error);
    if (!result.data) throw new ExitError(404, 'Exit task not found.');
    return result.data as StoredTask;
}

export async function readExit(db: SupabaseClient, actor: ExitActor, id: string) {
    const { orgId, userId, canManage } = actor;
    const row = await loadCase(db, orgId, id);
    const manager = row.source === 'resignation' && row.manager_user_id === userId;
    const query = db.from(TASKS).select(taskColumns).eq('organization_id', orgId).eq('exit_id', id).is('cancelled_at', null);
    const result = await (canManage ? query : query.eq('assignee_id', userId))
        .order('created_at').order('id');
    check(result.error);
    const tasks = (result.data ?? []) as ExitTask[];
    if (!canManage && !manager && tasks.length === 0) throw new ExitError(404, 'Exit case not found.');
    if (canManage) return { row, tasks };
    const { id: caseId, employee_name, employee_code, employee_user_id, manager_user_id, source, status, submitted_on, last_working_day, revision } = row;
    const publicRow = { id: caseId, employee_name, employee_code, employee_user_id, manager_user_id, source, status, submitted_on, last_working_day, revision };
    return {
        row: manager ? { ...publicRow, resignation: row.resignation, decision_note: row.decision_note } : publicRow,
        tasks,
    };
}

export async function signedExitDownload(db: SupabaseClient, actor: ExitActor, caseId: string, taskId: string) {
    const task = await loadTask(db, actor.orgId, caseId, taskId);
    const canSign = task.assignee_id === actor.userId && task.notify_on <= indiaDay(new Date());
    if (!actor.canManage && !canSign) throw new ExitError(404, 'Letter not found.');
    const path = task.signed_path ?? task.file_path;
    if (!path) throw new ExitError(404, 'Letter not found.');
    const { data, error } = await db.storage.from(BUCKET).createSignedUrl(path, 60, { download: task.signed_name ?? task.file_name ?? true });
    if (error || !data?.signedUrl) throw new ExitError(500, 'Could not open this letter.');
    return data.signedUrl;
}

function answerSnapshot(questions: string[], responses: string[] = []): ExitAnswer[] {
    if (questions.length !== responses.length) throw new ExitError(400, 'Answer every question on the current form.');
    return questions.map((question, index) => ({ question, answer: responses[index] }));
}

async function storeLetter(db: SupabaseClient, orgId: string, caseId: string, file: File | null) {
    if (!file?.size || file.size > 3_500_000) throw new ExitError(400, 'Choose a PDF or DOCX up to 3.5 MB.');
    const bytes = Buffer.from(await file.arrayBuffer());
    const pdf = /\.pdf$/i.test(file.name) && bytes.subarray(0, 5).toString() === '%PDF-';
    const docx = /\.docx$/i.test(file.name) && bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))
        && bytes.includes('word/document.xml') && bytes.includes('[Content_Types].xml') && !bytes.includes('vbaProject.bin');
    if (!pdf && !docx) throw new ExitError(400, 'Choose a valid PDF or DOCX.');
    const path = `${orgId}/${caseId}/${randomUUID()}.${pdf ? 'pdf' : 'docx'}`;
    const name = (file.name.split(/[\\/]/).pop() || 'Letter').slice(-180);
    const stored = await db.storage.from(BUCKET).upload(path, bytes, {
        contentType: pdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    if (stored.error) throw new ExitError(500, 'Could not store the letter. Try again.');
    return { path, name };
}

export async function writeExit(db: SupabaseClient, actor: ExitActor, input: ExitInput, file: File | null) {
    const { orgId, userId, canManage } = actor;
    if (input.action !== 'decide' && input.action !== 'task_done' && !canManage) throw new ExitError(403, 'HR access is required.');
    if (input.action === 'config') {
        const result = await db.from(SETTINGS).upsert({ organization_id: orgId, config: input.config }, { onConflict: 'organization_id' });
        check(result.error);
        return null;
    }
    let body: Record<string, unknown> = { ...input };
    let uploaded: string | null = null;
    if (input.action === 'resign') {
        const config = await settings(db, orgId);
        body = { action: input.action, profileId: input.profileId, resignation: {
            letter: input.letter, fullNotice: input.fullNotice, answers: answerSnapshot(config.questions, input.answers),
            shortAnswers: answerSnapshot(input.fullNotice ? [] : config.shortNoticeQuestions, input.shortAnswers),
        } };
    }
    if (input.action === 'details') {
        const config = await settings(db, orgId);
        if (!config.reasons.includes(input.reason) && (await loadCase(db, orgId, input.caseId)).reason !== input.reason) {
            throw new ExitError(400, 'Choose a configured exit reason.');
        }
        body = { ...input, waivedDays: input.noticeType === 'waiver' ? input.waivedDays : null,
            buyoutPaise: input.noticeType === 'buyout' ? input.buyoutPaise : null };
    }
    if (input.action === 'task_add') {
        body = { ...input, taskId: randomUUID(), questions: input.kind === 'feedback' ? (await settings(db, orgId)).feedbackQuestions : [] };
        if (input.kind === 'letter') {
            const row = await loadCase(db, orgId, input.caseId);
            if (row.status !== 'active' || row.revision !== input.revision) throw new ExitError(409, 'Refresh the active exit before uploading.');
            const draft = await storeLetter(db, orgId, row.id, file);
            uploaded = draft.path;
            Object.assign(body, { filePath: draft.path, fileName: draft.name });
        }
    }
    if (input.action === 'task_done') {
        const task = await loadTask(db, orgId, input.caseId, input.taskId);
        if (!canManage && task.assignee_id !== userId) throw new ExitError(404, 'Exit task not found.');
        body = { ...input, result: { note: input.note } };
        if (task.kind === 'asset') {
            if (!input.outcome || (input.outcome !== 'returned' && (!input.note || input.chargePaise === undefined))) {
                throw new ExitError(400, 'Select the asset condition and record any damage or loss and recovery amount.');
            }
            body.result = { note: input.note, outcome: input.outcome, chargePaise: input.outcome === 'returned' ? 0 : input.chargePaise };
        }
        if (task.kind === 'feedback') body.result = { note: input.note, feedback: answerSnapshot(task.questions, input.answers) };
        if (task.kind === 'letter') {
            if (task.assignee_id !== userId || task.notify_on > indiaDay(new Date())) throw new ExitError(403, 'Only the signer can upload from the trigger date.');
            if (task.completed_at) throw new ExitError(409, 'This letter is already signed.');
            const signed = await storeLetter(db, orgId, input.caseId, file);
            uploaded = signed.path;
            Object.assign(body, { signedPath: signed.path, signedName: signed.name });
        }
    }
    const result = await db.rpc('hr_exit_write', { p_org: orgId, p_actor: userId, p_admin: canManage, p_input: body });
    // Only discard bytes when Postgres confirms the transaction failed. A lost response may still have saved the file.
    if (uploaded && result.error && /^(P[0-9]{4}|23[0-9]{3})$/.test(result.error.code ?? '')) {
        await db.storage.from(BUCKET).remove([uploaded]);
    }
    check(result.error);
    return result.data as string;
}
