import { randomBytes, randomUUID } from 'crypto';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { TaskDatabaseService } from '../TaskDatabaseService';
import { isMissingSchema } from '../TaskLinks';
import { setTaskDue } from '../TaskDueService';
import type { TaskDue } from '../dueDates';
import { personLabel, sendTaskAssigned } from '../taskAlerts';
import { shortList, taskBell } from '../taskBell';
import { todayIST, isUuid } from '../WorkspaceService';
import { buildPeople, extractMeeting, hasOpenTaskDuplicate, isClockTime, isRealDate, type MeetingSummary } from './MeetingExtractor';
import { answerMeetingQuestion, expandQuestion, rankMeetingEvidence, type MeetingAskRecord, type MeetingAskTaskState } from './MeetingAsk';
import { SPACE_DEPARTMENT, canSee, type MeetingSpace } from './visibility';
import { MEETING_NOTES_CAMPAIGN, notesParams, notesPreview } from './meetingNotesMessage';
import { MEETING_LINK_CAMPAIGN, linkEmailHtml, linkEmailSubject, linkParams, linkPreview, meetingWhenLabel } from './meetingLinkMessage';
import { EmailService } from '@/backend/services/EmailService';
import { TaskMessagingService } from '../TaskMessagingService';
import {
    SARVAM_MAX_FILES, WHISPER_MAX_BYTES, baseMime, checkSarvamJob, meetingAudioExtension, startSarvamJob, transcribeWithWhisper,
    type AudioFile, type TranscriptLine,
} from './MeetingTranscriber';
import { advanceWindow, whisperWindow, windowDuration, type WhisperCursor } from './WhisperWindow';
import { TaskAccessService } from '../TaskAccessService';
import { health as voiceHealth, identify as voiceIdentify, voiceIdConfig, VOICEPRINT_DIM } from '../voice/VoiceIdClient';
import { applyNames, segmentsFor, voiceLabels } from './MeetingSpeakers';
import { mergeCapture, missingFromCapture, reportedSegments, type Capture } from './capture';
import { isEmptyRecordingPart } from './recordingAudio';
import { OnlineMeetingService } from './OnlineMeetingService';
import { meetingLinkPath, normalizeExternalContacts, onlineSetupGaps, parseScheduledFor, roomNameFor, type ExternalContact, type MeetingKind, type OnlineState } from './online';

/**
 * Meeting Notes → Tasks (owner 2026-10-29). The Tech dashboard's "Meetings" tab.
 *
 *   record (pieces uploaded straight to private storage) → finish → transcribe (Sarvam, Whisper as backup)
 *   → DELETE THE AUDIO → AI writes summary + draft tasks → a Tech user edits and presses Send.
 *
 * Owner rules: tasks are sent "from Autopilot" (no human sender) and do NOT go through the Task Manager's assignment
 * rules (no reporting chain, no department switches, no accept/decline). Only the Tech team can open the tab (checked
 * by the API routes). Keep the transcript, never the audio. A meeting marked confidential is visible to its creator only.
 *
 * Processing is moved forward one step at a time by `advance()`, which the review screen calls while it polls. A short
 * lease on the row stops two polls from running the same step twice.
 * Plan + Agent Spec Block: docs/MEETING_TASKS_SPEC.md
 */

export const MEETING_BUCKET = 'meeting-audio';
export const AUTOPILOT = 'Autopilot';

export class MeetingError extends Error {
    /** `details` (owner 2026-11-13): facts the screen can act on, e.g. how many pieces are missing. Never anything internal. */
    constructor(public readonly status: number, message: string, public readonly code?: string, public readonly details?: Record<string, unknown>) {
        super(message);
        this.name = 'MeetingError';
    }
}

// Owner 2026-11-18: 'scheduled' and 'live' are online meetings before and during the call (see ./online.ts)
export type MeetingStatus = 'scheduled' | 'live' | 'recording' | 'uploaded' | 'transcribing' | 'identifying' | 'extracting' | 'ready' | 'failed' | 'discarded';
// LiveVoice ID (2026-11-03): 'identifying' = naming who spoke from the voices people set up, while the audio still exists
export const PROCESSING: readonly MeetingStatus[] = ['uploaded', 'transcribing', 'identifying', 'extracting'];

interface MeetingRow {
    id: string; title: string; agenda?: string | null; meeting_date: string; created_by: string; attendee_ids: string[]; extra_names: string[];
    confidential: boolean; status: MeetingStatus; error: string | null; duration_seconds: number | null;
    stt: Record<string, unknown> | null; transcript: TranscriptLine[] | null; summary: MeetingSummary | null;
    llm: Record<string, unknown> | null; lease_until: string | null; attempts: number; created_at: string; updated_at: string;
    notes_sent_at?: string | null; notes_sent_count?: number | null;
    /** Owner 2026-10-29: which dashboard the meeting belongs to (absent before migration 20261029100005 = 'tech') */
    workspace?: MeetingSpace;
    /** Owner 2026-11-13: what the recording phone reported (absent before migration 20261113000001) */
    capture?: Capture | null;
    /** Owner 2026-11-18: online meetings (absent before migration 20261118000001 = 'room') */
    kind?: MeetingKind | null; scheduled_for?: string | null; online?: OnlineState | null;
    /** Owner 2026-11-19: 'interview' for Recruitment interviews (absent before 20261119000002) */
    purpose?: 'interview' | null;
}
/** The phone's account of the recording (heartbeats) lives in ./capture.ts. */
export type { Capture };
/** How many pieces per recording may be asked for in one go (upload links are made twenty at a time). */
export const UPLOAD_URL_BATCH = 20;
interface MeetingTaskRow {
    id: string; meeting_id: string; position: number; title: string; note: string | null; owner_name: string | null;
    /** Owner 2026-10-29: a task can be for several people. `owner_user_id` is kept as the first of them. */
    owner_user_id: string | null; owner_user_ids: string[] | null; due_date: string | null; due_time: string | null; quote: string | null;
    quote_at_seconds: number | null; quote_found: boolean | null; source: 'ai' | 'manual'; status: 'draft' | 'sending' | 'sent' | 'deleted';
    task_id: string | null; task_ids: string[] | null; sent_at: string | null; sent_by: string | null; error: string | null;
    /** LiveVoice ID (absent before migration 20261103000001) */
    asked_by_user_id?: string | null;
}
/** The people a task is for (rows from before several-people support only have `owner_user_id`). */
const ownersOf = (t: Pick<MeetingTaskRow, 'owner_user_id' | 'owner_user_ids'>) => (t.owner_user_ids?.length ? t.owner_user_ids : t.owner_user_id ? [t.owner_user_id] : []);
export const MAX_OWNERS = 20;

export interface MeetingPersonOption { id: string; name: string; department: string | null }

const NOT_READY = 'Meetings are not set up yet. Please ask the admin to apply the latest database update (meeting notes).';
/** Turns a database error into a plain sentence; a missing table means the migration has not been run. */
function dbFail(error: unknown, fallback: string): never {
    if (isMissingSchema(error)) throw new MeetingError(503, NOT_READY, 'NOT_READY');
    console.error(`[MeetingService] ${fallback}:`, (error as { message?: string } | null)?.message ?? error);
    throw new MeetingError(500, fallback);
}

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const MIME_FOR_EXT: Record<string, string> = { webm: 'audio/webm', ogg: 'audio/ogg', m4a: 'audio/mp4', mp4: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac' };

/**
 * A recording left in 'recording' this long (the phone died, the tab was closed for good) is given up — processed if
 * audio arrived, failed if not. Owner 2026-11-13: 12 h (was 6), so a phone that comes back online the same day can
 * still deliver the pieces it kept before the meeting is closed to new audio.
 */
const ABANDONED_AFTER_MS = 12 * 60 * 60 * 1000;
/** A failed meeting keeps its audio this long so "Try again" can work; then the audio is deleted. */
const FAILED_AUDIO_KEPT_MS = 24 * 60 * 60 * 1000;
/** If Sarvam has not finished by then, the Whisper backup is used. */
const SARVAM_GIVE_UP_MS = 40 * 60 * 1000;
const LEASE_MS = 280_000;
/** A step cut off by the platform this many times in a row is given up (no endless paid retries). */
const MAX_CUT_OFF = 3;
/** A task left "sending" this long (the request was cut off) goes back to draft so it can be checked and sent. */
const STUCK_SENDING_MS = 10 * 60 * 1000;
/** LiveVoice ID: a sleeping voice server takes 1 to 2 minutes to wake. Wait this long for it, then go on without names. */
const VOICE_WAIT_MS = 6 * 60 * 1000;
/** Signed links to the audio pieces, for the voice server only. Long enough for a slow download, short enough to be useless later. */
const VOICE_LINK_SECONDS = 15 * 60;

/** What the review screen shows about voice naming (no scores, no voiceprints). */
export interface VoiceSummary { state: 'pending' | 'done' | 'skipped'; reason: string | null; matched: number; voices: number }

/** The review screen's view of voice naming. Older meetings (no record) show nothing. */
function voiceSummary(stt: Record<string, unknown> | null): VoiceSummary | null {
    const v = (stt ?? {}).speakerId as Record<string, unknown> | undefined;
    if (!v || typeof v !== 'object') return null;
    const state = v.state === 'done' || v.state === 'pending' ? v.state : 'skipped';
    return { state, reason: typeof v.reason === 'string' ? v.reason : null, matched: Number(v.matched ?? 0) || 0, voices: Number(v.voices ?? 0) || 0 };
}

export class MeetingService {
    // ── people ────────────────────────────────────────────────────────────────

    /** Everyone in the Task Manager (all departments) — the "who was present" list and the "send to" list. */
    static async people(): Promise<MeetingPersonOption[]> {
        const all = await TaskDatabaseService.getAllEmployees();
        return all.filter(e => e.active).map(e => ({ id: e.id, name: e.name, department: e.department_name }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }

    /** LiveVoice ID: the people whose voice is set up (ids only, never the voiceprint). Empty before the migration. */
    static async voiceReadyIds(): Promise<Set<string>> {
        const { data, error } = await supabaseAdmin.from('voice_profiles').select('user_id').limit(10_000);
        if (error) return new Set();
        return new Set((data ?? []).map(r => (r as { user_id: string }).user_id));
    }

    /** The "who was present" list with a "voice ready" mark per person. */
    static async peopleWithVoice(): Promise<Array<MeetingPersonOption & { voiceReady: boolean }>> {
        const [people, ready] = await Promise.all([this.people(), this.voiceReadyIds()]);
        return people.map(p => ({ ...p, voiceReady: ready.has(p.id) }));
    }

    // ── reading ───────────────────────────────────────────────────────────────

    private static async row(id: string): Promise<MeetingRow> {
        if (!isUuid(id)) throw new MeetingError(400, 'Unknown meeting.');
        const { data, error } = await supabaseAdmin.from('meeting_notes').select('*').eq('id', id).maybeSingle();
        if (error) dbFail(error, 'Could not load the meeting');
        if (!data) throw new MeetingError(404, 'This meeting does not exist.', 'NOT_FOUND');
        return data as MeetingRow;
    }

    private static async visible(userId: string, id: string): Promise<MeetingRow> {
        const m = await this.row(id);
        if (!canSee(m, userId) || m.status === 'discarded') throw new MeetingError(404, 'This meeting does not exist.', 'NOT_FOUND');
        return m;
    }

    /** Owner 2026-11-13: code FINISHED lets the phone know its leftover pieces are no longer wanted (and can be dropped). */
    private static stillRecording(m: MeetingRow): void {
        if (m.status !== 'recording') throw new MeetingError(409, 'This meeting has already finished recording.', 'FINISHED');
    }

    private static async owned(userId: string, id: string): Promise<MeetingRow> {
        const m = await this.visible(userId, id);
        if (m.created_by !== userId) throw new MeetingError(403, 'Only the person who started this meeting can do that.');
        return m;
    }

    /**
     * Owner 2026-10-29: each dashboard (Tech / HR / Super Admin) has its own meetings. The API checks the person's role
     * for the space; this checks the meeting is IN that space, before any other action on it (else "does not exist").
     */
    static async assertSpace(id: string, space: MeetingSpace): Promise<void> {
        if (!isUuid(id)) throw new MeetingError(400, 'Unknown meeting.');
        const { data, error } = await supabaseAdmin.from('meeting_notes').select('workspace').eq('id', id).maybeSingle();
        if (error) dbFail(error, 'Could not load the meeting');
        if (!data || (data.workspace ?? 'tech') !== space) throw new MeetingError(404, 'This meeting does not exist.');
    }

    static async list(userId: string, space: MeetingSpace, cursor?: string) {
        if (cursor) {
            const parts = cursor.split('|');
            if (cursor.length > 100 || parts.length !== 2
                || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(parts[0])
                || !Number.isFinite(Date.parse(parts[0])) || !isUuid(parts[1])) {
                throw new MeetingError(400, 'This meeting page is no longer available.');
            }
        }
        if (!cursor) await this.sweep().catch(err => console.warn('[MeetingService] sweep failed:', err instanceof Error ? err.message : err));
        const PAGE_SIZE = 30;
        const [cursorDate, cursorId] = cursor ? cursor.split('|') : [null, null];
        const BASE = 'id, title, meeting_date, created_by, attendee_ids, extra_names, confidential, status, error, duration_seconds, created_at';
        const query = (cols: string, hideInterviews = true) => {
            let q = supabaseAdmin.from('meeting_notes').select(cols).eq('workspace', space);
            // Owner 2026-11-19: interviews made from Recruitment live there only ("hide it"; column from migration 20261119000002)
            if (hideInterviews) q = q.is('purpose', null);
            q = q.neq('status', 'discarded');
            if (cursorDate && cursorId) {
                const cursorCondition = `or(created_at.lt.${cursorDate},and(created_at.eq.${cursorDate},id.lt.${cursorId}))`;
                q = q.or(`and(confidential.eq.false,${cursorCondition}),and(created_by.eq.${userId},${cursorCondition})`);
            } else {
                q = q.or(`confidential.eq.false,created_by.eq.${userId}`);
            }
            return q.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(PAGE_SIZE + 1);
        };
        // Owner 2026-11-18: online meetings carry their kind and planned time (columns from migration 20261118000001)
        let { data, error } = await query(`${BASE}, kind, scheduled_for`);
        if (error && isMissingSchema(error)) ({ data, error } = await query(`${BASE}, kind, scheduled_for`, false));
        if (error && isMissingSchema(error)) ({ data, error } = await query(BASE, false));
        if (error) dbFail(error, 'Could not load meetings');
        const allRows = (data ?? []) as unknown as Array<Pick<MeetingRow, 'id' | 'title' | 'meeting_date' | 'created_by' | 'attendee_ids' | 'extra_names' | 'confidential' | 'status' | 'error' | 'duration_seconds' | 'created_at' | 'kind' | 'scheduled_for'>>;
        const hasMore = allRows.length > PAGE_SIZE;
        const rows = allRows.slice(0, PAGE_SIZE);
        const ids = rows.map(r => r.id);
        const [tasksRes, namesRes] = await Promise.all([
            ids.length ? supabaseAdmin.from('meeting_note_tasks').select('meeting_id, status').in('meeting_id', ids).neq('status', 'deleted') : Promise.resolve({ data: [], error: null }),
            ids.length ? supabaseAdmin.from('users').select('id, full_name').in('id', [...new Set(rows.map(r => r.created_by))]) : Promise.resolve({ data: [], error: null }),
        ]);
        if (tasksRes.error) dbFail(tasksRes.error, 'Could not load meetings');
        const counts = new Map<string, { total: number; sent: number }>();
        for (const t of (tasksRes.data ?? []) as Array<{ meeting_id: string; status: string }>) {
            const c = counts.get(t.meeting_id) ?? { total: 0, sent: 0 };
            c.total++; if (t.status === 'sent') c.sent++;
            counts.set(t.meeting_id, c);
        }
        const nameOf = new Map(((namesRes.data ?? []) as Array<{ id: string; full_name: string | null }>).map(u => [u.id, u.full_name || 'Someone']));
        return {
            meetings: rows.map(r => ({
                id: r.id, title: r.title, meetingDate: r.meeting_date, status: r.status, error: r.error, confidential: r.confidential,
                durationSeconds: r.duration_seconds, createdAt: r.created_at, createdByName: nameOf.get(r.created_by) || 'Someone', mine: r.created_by === userId,
                peopleCount: (r.attendee_ids?.length ?? 0) + (r.extra_names?.length ?? 0),
                tasks: counts.get(r.id) ?? { total: 0, sent: 0 },
                kind: (r.kind ?? 'room') as MeetingKind, scheduledFor: r.scheduled_for ?? null,
            })),
            hasMore,
            nextCursor: hasMore && rows.length ? `${rows[rows.length - 1].created_at}|${rows[rows.length - 1].id}` : null,
        };
    }

    static async ask(userId: string, space: MeetingSpace, input: {
        question?: unknown; scope?: unknown; meetingId?: unknown; history?: unknown;
    }) {
        const question = typeof input.question === 'string' ? input.question.trim() : '';
        if (!question || question.length > 1500) throw new MeetingError(400, 'Enter a question up to 1,500 characters.');
        const scope = input.scope ?? 'all';
        if (scope !== 'all' && scope !== 'mine') throw new MeetingError(400, 'Choose a valid meeting search scope.');
        const validHistory = (value: unknown): value is string[] => Array.isArray(value)
            && value.length <= 4 && value.every(item => typeof item === 'string' && item.length <= 500);
        if (input.history !== undefined && !validHistory(input.history)) {
            throw new MeetingError(400, 'The conversation context is not valid.');
        }
        const history = input.history?.map(item => item.trim()).filter(Boolean) ?? [];
        let meetingId: string | null = null;
        if (input.meetingId !== undefined && input.meetingId !== null) {
            if (typeof input.meetingId !== 'string' || !isUuid(input.meetingId)) throw new MeetingError(400, 'Choose a valid meeting.');
            meetingId = input.meetingId;
            const meeting = await this.visible(userId, meetingId);
            if ((meeting.workspace ?? 'tech') !== space || meeting.status !== 'ready') {
                throw new MeetingError(404, 'This meeting is not available to search.', 'NOT_FOUND');
            }
        }

        const PAGE_SIZE = 50;
        // Owner 2026-12-15: the notes (summary) are evidence too
        const select = 'id, title, meeting_date, created_by, transcript, summary';
        const query = (offset: number, includePurpose: boolean) => {
            let q = supabaseAdmin.from('meeting_notes').select(includePurpose ? `${select}, purpose` : select)
                .eq('workspace', space).eq('status', 'ready');
            if (includePurpose) q = q.is('purpose', null);
            if (meetingId) q = q.eq('id', meetingId);
            else if (scope === 'mine') q = q.eq('created_by', userId);
            else q = q.or(`confidential.eq.false,created_by.eq.${userId}`);
            return q.order('created_at', { ascending: false }).order('id', { ascending: false })
                .range(offset, offset + PAGE_SIZE - 1);
        };
        const meetings: MeetingAskRecord[] = [];
        let offset = 0;
        let includePurpose = true;
        for (;;) {
            let result = await query(offset, includePurpose);
            if (result.error && includePurpose && isMissingSchema(result.error)) {
                includePurpose = false;
                result = await query(offset, false);
            }
            if (result.error) dbFail(result.error, 'Could not search meeting transcripts');
            const rows = (result.data ?? []) as unknown as Array<{
                id: string; title: string; meeting_date: string; transcript: TranscriptLine[] | null; summary: MeetingSummary | null;
            }>;
            meetings.push(...rows.map(row => ({
                id: row.id, title: row.title, meetingDate: row.meeting_date, transcript: row.transcript ?? [],
                notes: row.summary ? {
                    summary: typeof row.summary.summary === 'string' ? row.summary.summary : '',
                    decisions: Array.isArray(row.summary.decisions) ? row.summary.decisions.filter(d => typeof d === 'string') : [],
                    openQuestions: Array.isArray(row.summary.openQuestions) ? row.summary.openQuestions.filter(q => typeof q === 'string') : [],
                    topics: Array.isArray(row.summary.notes) ? row.summary.notes.map(n => n?.topic).filter((t): t is string => typeof t === 'string' && !!t) : [],
                } : null,
            })));
            if (rows.length < PAGE_SIZE) break;
            offset += PAGE_SIZE;
        }
        await this.attachAskTasks(meetings);

        // shortcut: scans all accessible ready transcripts per question, upgrade to indexed chunks when meeting volume makes this slow.
        // Owner 2026-12-15: the search uses the question plus the model's extra words (which already account for the
        // earlier questions), not the earlier questions' own words.
        const extraTerms = await expandQuestion({ question, history });
        const evidence = rankMeetingEvidence(question, meetings, extraTerms);
        return answerMeetingQuestion({ question, history, evidence });
    }

    /**
     * Owner 2026-12-15: each meeting's task list for Ask, with who it is for and its real state — "not sent" until it
     * was sent, then the Task Manager task's own status (several people: done only when every copy is done).
     */
    private static async attachAskTasks(meetings: MeetingAskRecord[]) {
        const ids = meetings.map(m => m.id);
        const rows: Array<{ meeting_id: string; title: string; owner_name: string | null; owner_user_ids: string[] | null; due_date: string | null; status: string; task_ids: string[] | null }> = [];
        for (let i = 0; i < ids.length; i += 200) {
            const { data, error } = await supabaseAdmin.from('meeting_note_tasks')
                .select('meeting_id, title, owner_name, owner_user_ids, due_date, status, task_ids, position')
                .in('meeting_id', ids.slice(i, i + 200)).neq('status', 'deleted').order('position', { ascending: true });
            if (error) dbFail(error, 'Could not search meeting tasks');
            rows.push(...((data ?? []) as unknown as typeof rows));
        }
        if (!rows.length) return;
        const userIds = [...new Set(rows.flatMap(r => r.owner_user_ids ?? []))];
        const taskIds = [...new Set(rows.flatMap(r => (r.status === 'sent' ? r.task_ids ?? [] : [])))];
        const nameOf = new Map<string, string>();
        const taskStatus = new Map<string, string>();
        for (let i = 0; i < userIds.length; i += 200) {
            const { data, error } = await supabaseAdmin.from('users').select('id, full_name').in('id', userIds.slice(i, i + 200));
            if (error) dbFail(error, 'Could not search meeting tasks');
            for (const u of (data ?? []) as Array<{ id: string; full_name: string | null }>) nameOf.set(u.id, u.full_name || 'Someone');
        }
        for (let i = 0; i < taskIds.length; i += 200) {
            const { data, error } = await supabaseAdmin.from('task_assignments').select('id, status').in('id', taskIds.slice(i, i + 200));
            if (error) dbFail(error, 'Could not search meeting tasks');
            for (const t of (data ?? []) as Array<{ id: string; status: string }>) taskStatus.set(t.id, t.status);
        }
        const stateOf = (r: typeof rows[number]): MeetingAskTaskState => {
            if (r.status !== 'sent') return 'not_sent';
            const states = (r.task_ids ?? []).map(id => taskStatus.get(id)).filter((s): s is string => !!s);
            if (states.length && states.every(s => s === 'completed')) return 'completed';
            return states.includes('in_progress') ? 'in_progress' : 'pending';
        };
        const byMeeting = new Map(meetings.map(m => [m.id, m]));
        for (const r of rows) {
            const meeting = byMeeting.get(r.meeting_id);
            if (!meeting) continue;
            const owners = (r.owner_user_ids ?? []).map(id => nameOf.get(id) || 'Former employee');
            (meeting.tasks ??= []).push({ title: r.title, owners: owners.length ? owners : r.owner_name ? [r.owner_name] : [], dueDate: r.due_date, state: stateOf(r) });
        }
    }

    static async get(userId: string, id: string) {
        const m = await this.visible(userId, id);
        // A Send cut off mid-way leaves a card "sending": give it back as a draft, with a warning to check first
        await supabaseAdmin.from('meeting_note_tasks')
            .update({ status: 'draft', error: 'Sending was interrupted. Check the person\'s task list before sending again.' })
            .eq('meeting_id', id).eq('status', 'sending').is('task_id', null).eq('task_ids', '{}')
            .lt('updated_at', new Date(Date.now() - STUCK_SENDING_MS).toISOString());
        const [tasksRes, people, me] = await Promise.all([
            supabaseAdmin.from('meeting_note_tasks').select('*').eq('meeting_id', id).neq('status', 'deleted').order('position', { ascending: true }),
            this.people(),
            this.senderFor(userId, m.workspace ?? 'tech'),
        ]);
        if (tasksRes.error) dbFail(tasksRes.error, 'Could not load the tasks');
        const taskRows = (tasksRes.data ?? []) as MeetingTaskRow[];
        const giverOf = await this.giversOf(taskRows);
        const draftTasks = taskRows.filter(t => t.status === 'draft');
        const ownerIds = [...new Set(draftTasks.flatMap(ownersOf))];
        const openTasksForOwners: Array<{ employee_id: string; title: string }> = [];
        for (let offset = 0; ownerIds.length; offset += 1000) {
            const { data: openTasks, error } = await supabaseAdmin.from('task_assignments')
                .select('employee_id, title').in('employee_id', ownerIds).neq('status', 'completed')
                .order('assigned_date', { ascending: false }).order('id', { ascending: true }).range(offset, offset + 999);
            if (error) dbFail(error, 'Could not check for existing tasks');
            const rows = (openTasks ?? []) as Array<{ employee_id: string; title: string }>;
            openTasksForOwners.push(...rows);
            if (rows.length < 1000 || draftTasks.every(t => !ownersOf(t).length || hasOpenTaskDuplicate(t.title, ownersOf(t), openTasksForOwners))) break;
        }
        return {
            meeting: this.shapeMeeting(m, userId, people),
            tasks: taskRows.map(t => ({
                ...this.shapeTask(t, people, giverOf),
                possibleDuplicate: t.status === 'draft' && hasOpenTaskDuplicate(t.title, ownersOf(t), openTasksForOwners),
            })),
            people,
            // For "Send as: me" — how the person pressing Send is shown to the people who get the tasks
            me: { name: me.name, department: me.department },
        };
    }

    /**
     * Owner 2026-11-02: the "Sent" tab shows who each task went out as. Not stored on the card: it is the giver on the
     * Task Manager task it created (none = "Autopilot", a person = "Send as: me"). A read only; absent = no longer known.
     */
    private static async giversOf(taskRows: MeetingTaskRow[]): Promise<Map<string, string | null>> {
        const linkedIds = taskRows.filter(t => t.status === 'sent').map(t => t.task_ids?.[0] ?? t.task_id).filter((x): x is string => !!x);
        const giverOf = new Map<string, string | null>();
        for (let i = 0; i < linkedIds.length; i += 150) {
            const { data: linked, error: linkedError } = await supabaseAdmin.from('task_assignments').select('id, assigned_by').in('id', linkedIds.slice(i, i + 150));
            if (linkedError) console.warn('[MeetingService] could not read who the tasks were sent as:', linkedError.message);
            for (const r of (linked ?? []) as Array<{ id: string; assigned_by: string | null }>) giverOf.set(r.id, r.assigned_by);
        }
        return giverOf;
    }

    /** The meeting as the screens see it (shared by `get` and `bulk`). */
    private static shapeMeeting(m: MeetingRow, userId: string, people: MeetingPersonOption[]) {
        const nameOf = new Map(people.map(p => [p.id, p.name]));
        const capture = m.capture ?? null;
        return {
            id: m.id, title: m.title, agenda: m.agenda ?? null, meetingDate: m.meeting_date, status: m.status, error: m.error, confidential: m.confidential,
            durationSeconds: m.duration_seconds, mine: m.created_by === userId, createdAt: m.created_at,
            attendees: m.attendee_ids.map(a => ({ id: a, name: nameOf.get(a) || 'Former employee' })), extraNames: m.extra_names,
            transcript: m.transcript ?? [], summary: m.summary, provider: (m.stt?.provider as string | undefined) ?? null,
            canRetry: m.status === 'failed' && (!!m.transcript?.length || m.stt?.audioDeleted !== true),
            notesSentAt: m.notes_sent_at ?? null, notesSentCount: m.notes_sent_count ?? null,
            voice: voiceSummary(m.stt),
            // Owner 2026-11-13: what the review screen says about the recording itself (pieces that never arrived, auto-finish)
            recording: capture ? {
                missingPieces: capture.finishedWith?.missing ?? 0,
                missingSeconds: (capture.finishedWith?.missing ?? 0) * (capture.pieceSeconds ?? 30),
                autoFinished: capture.autoFinished === true,
                // Time on the clock so far (the recorder continues from here after "Continue recording")
                elapsedSeconds: capture.elapsedSeconds ?? 0,
                segments: Object.keys(capture.segments ?? {}).length,
            } : null,
            // Owner 2026-11-18: online meetings — the link and the call's times (the video is never recorded)
            // Owner 2026-11-19: false when "Find tasks in this meeting" was unticked
            findTasks: m.llm?.findTasks !== false,
            kind: (m.kind ?? 'room') as MeetingKind,
            scheduledFor: m.scheduled_for ?? null,
            online: m.kind === 'online' ? {
                // Owner 2026-11-18: one link for everyone (team straight in, others wait to be let in)
                joinPath: meetingLinkPath(m.id, m.online?.guestToken),
                startedAt: m.online?.startedAt ?? null, endedAt: m.online?.endedAt ?? null,
                problem: m.online?.problem ?? null, joinedCount: m.online?.joined?.length ?? 0,
                // Stage 2: the guest link and who asked to join through it (never a guest's own key)
                guests: OnlineMeetingService.guestsView(m),
                externalContacts: m.online?.externalContacts ?? [],
                linkSentAt: m.online?.linkSentAt ?? null,
                linkSentCount: m.online?.linkSentCount ?? null,
            } : null,
        };
    }

    private static shapeTask(t: MeetingTaskRow, people: MeetingPersonOption[], giverOf: Map<string, string | null>) {
        const nameOf = new Map(people.map(p => [p.id, p.name]));
        const labelOf = new Map(people.map(p => [p.id, p.department ? `${p.name} (${p.department})` : p.name]));
        const linkedId = t.task_ids?.[0] ?? t.task_id;
        let sentAs: string | null = null;
        if (t.status === 'sent' && linkedId && giverOf.has(linkedId)) {
            const giver = giverOf.get(linkedId);
            sentAs = giver ? labelOf.get(giver) || 'Former employee' : AUTOPILOT;
        }
        return {
            id: t.id, title: t.title, note: t.note, ownerName: t.owner_name,
            ownerUserIds: ownersOf(t), ownerNames: ownersOf(t).map(o => nameOf.get(o) || 'Former employee'),
            dueDate: t.due_date, dueTime: t.due_time, quote: t.quote, quoteAtSeconds: t.quote_at_seconds, quoteFound: t.quote_found,
            source: t.source, status: t.status, sentAt: t.sent_at, sentAs, error: t.error,
            askedByUserId: t.asked_by_user_id ?? null,
            askedByName: t.asked_by_user_id ? nameOf.get(t.asked_by_user_id) || 'Former employee' : null,
        };
    }

    /** Owner 2026-11-13: how many meetings one bulk download may hold. */
    static readonly BULK_MAX = 50;

    /**
     * Owner 2026-11-13: several meetings' notes in one go, for the bulk download (one combined PDF or Word file, built
     * on the phone). Only meetings in this space the person can see, and only ready ones (the others have no notes).
     * Unlike `get`, this never moves processing forward. Unknown or invisible ids are left out, not an error.
     */
    static async bulk(userId: string, space: MeetingSpace, idsInput: unknown) {
        const ids = [...new Set((Array.isArray(idsInput) ? idsInput : []).filter(isUuid))].slice(0, this.BULK_MAX) as string[];
        if (!ids.length) throw new MeetingError(400, 'Choose at least one meeting.');
        const { data, error } = await supabaseAdmin.from('meeting_notes').select('*').in('id', ids).eq('workspace', space).eq('status', 'ready');
        if (error) dbFail(error, 'Could not load the meetings');
        const rows = ((data ?? []) as MeetingRow[]).filter(m => canSee(m, userId));
        const byId = new Map(rows.map(m => [m.id, m]));
        const ordered = ids.map(id => byId.get(id)).filter((m): m is MeetingRow => !!m);
        if (!ordered.length) return { items: [] as Array<{ meeting: ReturnType<typeof MeetingService.shapeMeeting>; tasks: ReturnType<typeof MeetingService.shapeTask>[] }> };
        const [tasksRes, people] = await Promise.all([
            supabaseAdmin.from('meeting_note_tasks').select('*').in('meeting_id', ordered.map(m => m.id)).neq('status', 'deleted').order('position', { ascending: true }),
            this.people(),
        ]);
        if (tasksRes.error) dbFail(tasksRes.error, 'Could not load the tasks');
        const taskRows = (tasksRes.data ?? []) as MeetingTaskRow[];
        const giverOf = await this.giversOf(taskRows);
        const items = ordered.map(m => ({
            meeting: this.shapeMeeting(m, userId, people),
            tasks: taskRows.filter(t => t.meeting_id === m.id).map(t => this.shapeTask(t, people, giverOf)),
        }));
        await TaskDatabaseService.logAudit({ eventType: 'meeting_notes_bulk_download', actorId: userId, details: { space, meetings: items.length } });
        return { items };
    }

    /**
     * The person pressing Send, as the task's giver: their Task Manager name and department; someone on Tech who is not
     * in the Task Manager is shown with their account name and the dashboard's team ("Tech", "HR", "Management").
     */
    private static async senderFor(userId: string, space: MeetingSpace): Promise<{ id: string; name: string; department: string }> {
        const team = SPACE_DEPARTMENT[space];
        const emp = await TaskDatabaseService.getEmployeeById(userId).catch(() => null);
        if (emp?.name) return { id: userId, name: emp.name, department: emp.department_name || team };
        const { data } = await supabaseAdmin.from('users').select('full_name').eq('id', userId).maybeSingle();
        return { id: userId, name: (data?.full_name as string | undefined) || `${team} team`, department: team };
    }

    // ── recording ─────────────────────────────────────────────────────────────

    /**
     * Owner 2026-11-18: `kind` 'online' makes a video call with its own link instead of a phone recording; it may be
     * planned for later (`scheduledFor`, an ISO date-time). It starts as 'scheduled' and goes live when someone joins.
     */
    static async create(userId: string, input: { title?: unknown; agenda?: unknown; attendeeIds?: unknown; extraNames?: unknown; extraContacts?: unknown; confidential?: unknown; kind?: unknown; scheduledFor?: unknown; findTasks?: unknown; purpose?: unknown }, space: MeetingSpace, interviewOrgId?: string) {
        const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
        if (title.length < 1 || title.length > 150) throw new MeetingError(400, 'Give the meeting a name (up to 150 characters).');
        let agenda: string | null = null;
        if (input.agenda !== undefined && input.agenda !== null) {
            if (typeof input.agenda !== 'string') throw new MeetingError(400, 'The agenda must be text.');
            if (input.agenda.length > 4000) throw new MeetingError(400, 'Keep the agenda under 4,000 characters.');
            agenda = input.agenda.trim();
            if (!agenda) agenda = null;
        }
        const online = input.kind === 'online';
        let scheduledFor: string | null = null;
        if (online) {
            const gaps = onlineSetupGaps();
            if (gaps.length) throw new MeetingError(503, `Online meetings are not set up yet. ${gaps.join(' ')}`, 'NOT_READY');
            try { scheduledFor = parseScheduledFor(input.scheduledFor); } catch (e) { throw new MeetingError(400, e instanceof Error ? e.message : 'The meeting time is not valid.'); }
        }
        const { attendeeIds, extraNames, externalContacts } = await this.checkPeople(input, undefined, interviewOrgId);
        // The meeting's date is the planned day (India time) when it is scheduled, else today
        const meetingDate = scheduledFor ? new Date(Date.parse(scheduledFor) + 330 * 60_000).toISOString().slice(0, 10) : todayIST();
        const id = randomUUID();
        // Owner 2026-11-18: the meeting's one link — a secret nobody can guess, made with the meeting
        const linkSecret = online ? randomBytes(24).toString('base64url') : null;
        const row = {
            id, title, created_by: userId, attendee_ids: attendeeIds, extra_names: extraNames, confidential: input.confidential === true,
            meeting_date: meetingDate, status: online ? 'scheduled' : 'recording', workspace: space,
            ...(agenda ? { agenda } : {}),
            // Owner 2026-11-19: "Find tasks in this meeting" (ticked by default); kept in `llm`, which the notes step keeps
            ...(input.findTasks === false ? { llm: { findTasks: false } } : {}),
            ...(online ? { kind: 'online', scheduled_for: scheduledFor, online: { room: roomNameFor(id), guestToken: linkSecret, ...(externalContacts.length ? { externalContacts } : {}) } satisfies OnlineState } : {}),
        };
        // Owner 2026-11-19: an interview made from Recruitment is not listed in the Meeting Assistant (`purpose`,
        // migration 20261119000002; before it, the meeting is made without it and shows in the list as before)
        const insert = (values: Record<string, unknown>) => supabaseAdmin.from('meeting_notes').insert(values).select('id').single();
        let { data, error } = await insert(input.purpose === 'interview' ? { ...row, purpose: 'interview' } : row);
        if (error && input.purpose === 'interview' && isMissingSchema(error)) ({ data, error } = await insert(row));
        if (error || !data) dbFail(error, 'Could not start the meeting');
        await TaskDatabaseService.logAudit({ eventType: 'meeting_created', actorId: userId, details: { meetingId: data.id, people: attendeeIds.length + extraNames.length, kind: online ? 'online' : 'room' } });
        return { id: data.id as string, joinPath: online ? meetingLinkPath(data.id as string, linkSecret) : null };
    }

    /** The recordings already stored for a meeting: folder s00, s01, … — one per continuous recording. */
    private static async segments(id: string): Promise<string[]> {
        const { data, error } = await supabaseAdmin.storage.from(MEETING_BUCKET).list(id, { limit: 100, sortBy: { column: 'name', order: 'asc' } });
        if (error) throw new MeetingError(500, 'Could not read the recording.');
        return (data ?? []).map(f => f.name).filter(n => /^s\d{2}$/.test(n)).sort();
    }

    /** A new continuous recording (first start, or after the page was reloaded): returns its number. */
    static async startSegment(userId: string, id: string, input: { minSegment?: unknown } = {}) {
        const m = await this.owned(userId, id);
        this.stillRecording(m);
        // Owner 2026-11-13: a recording the phone reported (heartbeat) counts as used even if none of its pieces have
        // arrived yet — otherwise a reload during a signal drop would reuse the number and the late pieces would mix in.
        // `minSegment`: the phone's own floor (it still holds audio of lower-numbered recordings that the server has
        // not heard of yet, e.g. closed before the first heartbeat). The higher of the two wins; a number is never reused.
        const floor = Number(input.minSegment);
        const used = [...(await this.segments(id)).map(s => Number(s.slice(1))), ...reportedSegments(m.capture)];
        let next = used.length ? Math.max(...used) + 1 : 0;
        if (Number.isInteger(floor) && floor > next && floor < SARVAM_MAX_FILES) next = floor;
        if (next >= SARVAM_MAX_FILES) throw new MeetingError(409, `A meeting can be restarted at most ${SARVAM_MAX_FILES} times. Please finish it.`);
        return { segment: next };
    }

    private static piecePath(id: string, segment: number, seq: number, ext: string) {
        return `${id}/s${pad(segment, 2)}/c${pad(seq, 5)}.${ext}`;
    }

    private static checkPieceNumbers(input: { segment?: unknown; seq?: unknown; mimeType?: unknown }) {
        const segment = Number(input.segment), seq = Number(input.seq);
        if (!Number.isInteger(segment) || segment < 0 || segment >= SARVAM_MAX_FILES) throw new MeetingError(400, 'Bad recording number.');
        if (!Number.isInteger(seq) || seq < 0 || seq > 99_999) throw new MeetingError(400, 'Bad piece number.');
        const ext = meetingAudioExtension(typeof input.mimeType === 'string' ? input.mimeType : '');
        if (!ext) throw new MeetingError(400, 'This kind of audio file is not supported. Use MP3, M4A, WAV, OGG or WEBM.');
        return { segment, seq, ext };
    }

    private static uploadLinkFailed(error: { message?: string } | null): never {
        console.error('[MeetingService] upload link failed:', error?.message);
        const notFound = /not found/i.test(error?.message || '');
        throw new MeetingError(notFound ? 503 : 500, notFound ? NOT_READY : 'Could not prepare the upload.');
    }

    /** A one-time private upload link for one piece of audio; the phone uploads straight to storage. */
    static async uploadUrl(userId: string, id: string, input: { segment?: unknown; seq?: unknown; mimeType?: unknown }) {
        const m = await this.owned(userId, id);
        this.stillRecording(m);
        const { segment, seq, ext } = this.checkPieceNumbers(input);
        const { data, error } = await supabaseAdmin.storage.from(MEETING_BUCKET).createSignedUploadUrl(this.piecePath(id, segment, seq, ext), { upsert: true });
        if (error || !data) this.uploadLinkFailed(error);
        // Keeps a long recording from looking abandoned
        await supabaseAdmin.from('meeting_notes').update({ updated_at: new Date().toISOString() }).eq('id', id);
        return { bucket: MEETING_BUCKET, path: data.path, token: data.token, contentType: baseMime(input.mimeType as string) };
    }

    /**
     * Owner 2026-11-13: upload links for up to twenty pieces in a row (`from`, `from+1`, …), so the phone needs ONE
     * round trip per piece (the PUT to storage) and no call to our server when it retries. Links are good for 2 hours.
     */
    static async uploadUrls(userId: string, id: string, input: { segment?: unknown; from?: unknown; count?: unknown; mimeType?: unknown }) {
        const m = await this.owned(userId, id);
        this.stillRecording(m);
        return this.pieceUploadUrls(id, input);
    }

    /**
     * The upload links themselves, after the caller has checked who may upload. Owner 2026-11-19: also used by an online
     * call's recording browser (OnlineMeetingService.uploadUrls), so call pieces land exactly where phone pieces do.
     */
    static async pieceUploadUrls(id: string, input: { segment?: unknown; from?: unknown; count?: unknown; mimeType?: unknown }) {
        const { segment, seq: from, ext } = this.checkPieceNumbers({ segment: input.segment, seq: input.from, mimeType: input.mimeType });
        const count = Math.min(UPLOAD_URL_BATCH, Math.max(1, Number(input.count) || 1));
        const urls: Array<{ seq: number; path: string; token: string; signedUrl: string }> = [];
        for (let seq = from; seq < from + count && seq <= 99_999; seq++) {
            const { data, error } = await supabaseAdmin.storage.from(MEETING_BUCKET).createSignedUploadUrl(this.piecePath(id, segment, seq, ext), { upsert: true });
            if (error || !data) this.uploadLinkFailed(error);
            urls.push({ seq, path: data.path, token: data.token, signedUrl: data.signedUrl });
        }
        await supabaseAdmin.from('meeting_notes').update({ updated_at: new Date().toISOString() }).eq('id', id);
        return { bucket: MEETING_BUCKET, contentType: baseMime(input.mimeType as string), urls };
    }

    /**
     * Owner 2026-11-13: the phone's half-minute report while recording: pieces recorded per continuous recording and
     * the time on the clock. Kept in `capture` (merged: a count never goes down, and recordings reported by an earlier
     * page stay). Also keeps the meeting from looking abandoned. Quiet before migration 20261113000001.
     */
    static async heartbeat(userId: string, id: string, input: { segments?: unknown; elapsedSeconds?: unknown; pieceSeconds?: unknown }) {
        const m = await this.owned(userId, id);
        this.stillRecording(m);
        const capture = mergeCapture(m.capture, input);
        const { error } = await supabaseAdmin.from('meeting_notes').update({ capture, updated_at: new Date().toISOString() }).eq('id', id).eq('status', 'recording');
        if (error && !isMissingSchema(error)) console.warn('[MeetingService] heartbeat not saved:', error.message);
        if (error && isMissingSchema(error)) await supabaseAdmin.from('meeting_notes').update({ updated_at: new Date().toISOString() }).eq('id', id);
        return { ok: true };
    }

    /**
     * Owner 2026-11-13: what the phone said it recorded against what storage has. `missing` counts pieces reported but
     * not arrived; `brokenSegments` are recordings whose FIRST piece (which carries the file header) is absent, so the
     * speech service could not read them at all.
     */
    private static async missingPieces(id: string, capture: Capture | null | undefined) {
        const stored = new Map((await this.audioPieces(id)).map(p => [Number(p.seg.slice(1)), p.names]));
        return missingFromCapture(capture, stored);
    }

    /**
     * Recording done → processing. Owner 2026-11-13: refuses (409 PIECES_MISSING, with the counts in `details`) while
     * pieces the phone recorded have not arrived, unless `force` is set — the screen first lets the phone finish
     * uploading, and only offers "finish anyway" when the phone has nothing left to send.
     */
    static async finish(userId: string, id: string, input: { force?: unknown } = {}) {
        const m = await this.owned(userId, id);
        const gap = await this.missingPieces(id, m.capture);
        if (!gap.anyStored) throw new MeetingError(409, 'No audio has been received yet. Please wait for the upload, or record again.', 'NO_AUDIO');
        const force = input.force === true;
        if ((gap.missing > 0 || gap.brokenSegments.length > 0) && !force) {
            const mins = Math.max(1, Math.round(gap.missingSeconds / 60));
            throw new MeetingError(409,
                gap.missing > 0
                    ? `About ${mins} minute${mins === 1 ? '' : 's'} of the recording (${gap.missing} piece${gap.missing === 1 ? '' : 's'}) has not reached the server yet. If it is still on the phone it will upload by itself — wait for it, or finish without it.`
                    : 'The start of one recording never reached the server, so that recording cannot be used. Wait for the phone to finish uploading, or finish without it.',
                'PIECES_MISSING', { missing: gap.missing, missingSeconds: gap.missingSeconds, brokenSegments: gap.brokenSegments });
        }
        const capture: Capture = { ...(m.capture ?? {}), finishedWith: { missing: gap.missing, forced: force } };
        const patch: Record<string, unknown> = { status: 'uploaded', error: null, updated_at: new Date().toISOString() };
        let { data, error } = await supabaseAdmin.from('meeting_notes').update({ ...patch, capture }).eq('id', id).eq('status', 'recording').select('id');
        if (error && isMissingSchema(error)) ({ data, error } = await supabaseAdmin.from('meeting_notes').update(patch).eq('id', id).eq('status', 'recording').select('id'));
        if (error) dbFail(error, 'Could not finish the meeting');
        if (!data?.length) throw new MeetingError(409, 'This meeting has already finished recording.', 'FINISHED');
        await TaskDatabaseService.logAudit({ eventType: 'meeting_recorded', actorId: userId, details: { meetingId: id, missingPieces: gap.missing, forced: force } });
        return { ok: true };
    }

    static async discard(userId: string, id: string) {
        const m = await this.owned(userId, id);
        // Owner 2026-11-18: an online meeting's call and its sound recording are stopped too (the sound is deleted below)
        if (m.kind === 'online') await OnlineMeetingService.cleanup(m);
        // Deleting removes the transcript and notes too; tasks already sent stay with the people
        const { error } = await supabaseAdmin.from('meeting_notes')
            .update({ status: 'discarded', transcript: null, summary: null, stt: null, updated_at: new Date().toISOString() }).eq('id', id);
        if (error) dbFail(error, 'Could not delete the meeting');
        await supabaseAdmin.from('meeting_note_tasks').update({ status: 'deleted' }).eq('meeting_id', id).eq('status', 'draft');
        await this.deleteAudio(id);
        await TaskDatabaseService.logAudit({ eventType: 'meeting_discarded', actorId: userId, details: { meetingId: id } });
        return { ok: true };
    }

    /**
     * Owner 2026-10-30: "Start over" — a recording started by mistake. Deletes every audio piece recorded so far and keeps
     * the meeting open for recording (name, people and confidential setting stay). Only the person who started it, and
     * only while it is still recording. If any piece could not be deleted, nothing is reset and the person is told —
     * old audio must never be mixed into the new recording.
     */
    static async resetRecording(userId: string, id: string) {
        const m = await this.owned(userId, id);
        this.stillRecording(m);
        try {
            await this.removeAudioFiles(id);
        } catch (err) {
            console.error('[MeetingService] reset: could not delete the audio:', id, err instanceof Error ? err.message : err);
            throw new MeetingError(500, 'Could not delete the recording. Please try again.');
        }
        // Check: no audio file may be left (an empty folder may still be listed for a moment, that is fine)
        for (const seg of await this.segments(id)) {
            const { data, error } = await supabaseAdmin.storage.from(MEETING_BUCKET).list(`${id}/${seg}`, { limit: 1 });
            if (error || data?.length) throw new MeetingError(500, 'Could not delete the whole recording. Please try again.');
        }
        // The phone's report starts again too (quietly skipped before migration 20261113000001)
        let { error } = await supabaseAdmin.from('meeting_notes').update({ stt: null, error: null, capture: null, updated_at: new Date().toISOString() })
            .eq('id', id).eq('status', 'recording');
        if (error && isMissingSchema(error)) ({ error } = await supabaseAdmin.from('meeting_notes').update({ stt: null, error: null, updated_at: new Date().toISOString() }).eq('id', id).eq('status', 'recording'));
        if (error) dbFail(error, 'Could not reset the recording');
        await TaskDatabaseService.logAudit({ eventType: 'meeting_recording_reset', actorId: userId, details: { meetingId: id } });
        return { ok: true };
    }

    /** The people picked for a meeting, checked the same way at creation and when changed later. */
    private static async checkPeople(
        input: { attendeeIds?: unknown; extraNames?: unknown; extraContacts?: unknown },
        existingContacts?: ExternalContact[],
        interviewOrgId?: string,
    ) {
        const wanted = Array.isArray(input.attendeeIds) ? input.attendeeIds.filter(isUuid) : [];
        const directory = interviewOrgId && wanted.length
            ? await (await import('@/backend/lib/candidates/interviewer-directory')).directoryInterviewers(supabaseAdmin, interviewOrgId, wanted) : [];
        const known = new Set((interviewOrgId ? directory.filter(p => !p.guest) : await this.people()).map(p => p.id));
        const attendeeIds = [...new Set(wanted.filter(id => known.has(id)))];
        const extraNames = [...new Set([...(Array.isArray(input.extraNames) ? input.extraNames : []), ...directory.filter(p => p.guest).map(p => p.name)]
            .map(n => (typeof n === 'string' ? n.replace(/\s+/g, ' ').trim() : '')).filter(n => n.length >= 1 && n.length <= 80))].slice(0, 30);
        let externalContacts: ExternalContact[] = [];
        try {
            externalContacts = normalizeExternalContacts(extraNames, input.extraContacts, existingContacts);
        } catch (e) {
            throw new MeetingError(400, e instanceof Error ? e.message : 'Check the external guest phone or email.');
        }
        return { attendeeIds, extraNames, externalContacts };
    }

    /**
     * Owner 2026-11-13: change who is present — during the recording (someone joined late) or afterwards. Anyone who
     * can open the meeting, like rename. While recording, the new names reach the speech service and the notes as
     * usual; after the notes exist, "rewrite_notes" writes them again with the new people.
     */
    static async updateAttendees(userId: string, id: string, input: { attendeeIds?: unknown; extraNames?: unknown; extraContacts?: unknown }) {
        const m = await this.visible(userId, id);
        const { attendeeIds, extraNames, externalContacts } = await this.checkPeople(input, m.online?.externalContacts);
        const patch: Record<string, unknown> = { attendee_ids: attendeeIds, extra_names: extraNames, updated_at: new Date().toISOString() };
        const { error } = await supabaseAdmin.from('meeting_notes').update(patch).eq('id', id);
        if (error) dbFail(error, 'Could not change who is present');
        if (m.kind === 'online') {
            const patched = (m.status === 'scheduled' || m.status === 'live')
                ? await OnlineMeetingService.patchOnline(id, online => ({ ...online, externalContacts }))
                : false;
            if (!patched) {
                await supabaseAdmin.from('meeting_notes')
                    .update({ online: { room: roomNameFor(id), ...(m.online ?? {}), externalContacts }, updated_at: new Date().toISOString() })
                    .eq('id', id);
            }
        }
        const added = attendeeIds.filter(a => !m.attendee_ids.includes(a)).length + extraNames.filter(n => !m.extra_names.includes(n)).length;
        const removed = m.attendee_ids.filter(a => !attendeeIds.includes(a)).length + m.extra_names.filter(n => !extraNames.includes(n)).length;
        await TaskDatabaseService.logAudit({ eventType: 'meeting_attendees_changed', actorId: userId, details: { meetingId: id, added, removed, people: attendeeIds.length + extraNames.length } });
        const nameOf = new Map((await this.people()).map(p => [p.id, p.name]));
        return { attendees: attendeeIds.map(a => ({ id: a, name: nameOf.get(a) || 'Former employee' })), extraNames, externalContacts, canRewrite: m.status === 'ready' && !!m.transcript?.length };
    }

    /**
     * Owner 2026-11-13: a ready meeting whose people changed — write the summary and the draft tasks again from the
     * kept transcript (one AI call, no audio needed). The extract step replaces AI drafts that were never sent; sent
     * tasks and tasks added by hand stay.
     */
    static async rewriteNotes(userId: string, id: string) {
        const m = await this.visible(userId, id);
        if (m.status !== 'ready' || !m.transcript?.length) throw new MeetingError(409, 'The notes can only be rewritten once they are ready.');
        const { data, error } = await supabaseAdmin.from('meeting_notes')
            .update({ status: 'extracting', error: null, lease_until: null, attempts: 0, updated_at: new Date().toISOString() })
            .eq('id', id).eq('status', 'ready').select('id');
        if (error) dbFail(error, 'Could not rewrite the notes');
        if (!data?.length) throw new MeetingError(409, 'This meeting is already being processed.');
        await TaskDatabaseService.logAudit({ eventType: 'meeting_notes_rewrite', actorId: userId, details: { meetingId: id } });
        return { ok: true };
    }

    /** Owner 2026-10-29: change the meeting's name (anyone who can open the meeting). */
    static async rename(userId: string, id: string, input: { title?: unknown }) {
        await this.visible(userId, id);
        const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
        if (title.length < 1 || title.length > 150) throw new MeetingError(400, 'Give the meeting a name (up to 150 characters).');
        const { error } = await supabaseAdmin.from('meeting_notes').update({ title, updated_at: new Date().toISOString() }).eq('id', id);
        if (error) dbFail(error, 'Could not rename the meeting');
        return { title };
    }

    /**
     * Owner 2026-10-29: the notes on WhatsApp to everyone present who is in the Task Manager (typed names have no phone):
     * summary, decisions, and that person's own tasks from the meeting. One approved-template message each, through the
     * existing message sender (kill switches, sandbox and Pretend Mode apply).
     */
    static async sendNotes(userId: string, id: string) {
        const m = await this.visible(userId, id);
        if (m.status !== 'ready' || !m.summary) throw new MeetingError(409, 'The notes are not ready yet.');
        if (!m.attendee_ids.length) throw new MeetingError(409, 'Nobody from the Task Manager was marked as present, so there is no one to send the notes to.');

        const { data: rows, error } = await supabaseAdmin.from('meeting_note_tasks').select('*').eq('meeting_id', id).neq('status', 'deleted').order('position', { ascending: true });
        if (error) dbFail(error, 'Could not load the tasks');
        const tasks = (rows ?? []) as MeetingTaskRow[];

        let sent = 0, failed = 0, noPhone = 0;
        for (const personId of m.attendee_ids) {
            const person = await TaskDatabaseService.getEmployeeById(personId).catch(() => null);
            if (!person?.active || !person.phone_number || person.phone_number.replace(/\D/g, '').length < 10) { noPhone++; continue; }
            const theirs = tasks.filter(t => ownersOf(t).includes(personId)).map(t => (t.due_date ? `${t.title} (by ${t.due_date})` : t.title));
            const params = notesParams({
                name: person.name, meetingTitle: m.title, meetingDate: m.meeting_date,
                summary: m.summary.summary, decisions: m.summary.decisions, tasks: theirs,
            });
            try {
                const ok = await TaskMessagingService.sendMessage(person.phone_number, notesPreview(params), {
                    messageType: 'meeting_notes', departmentId: person.department_id || undefined,
                    campaignName: MEETING_NOTES_CAMPAIGN, templateParams: params, templateOnly: true,
                });
                if (ok) sent++; else failed++;
            } catch (err) {
                failed++;
                console.error('[MeetingService] meeting notes message failed:', err instanceof Error ? err.message : err);
            }
        }
        if (sent > 0) {
            await supabaseAdmin.from('meeting_notes').update({ notes_sent_at: new Date().toISOString(), notes_sent_count: sent }).eq('id', id);
        }
        await TaskDatabaseService.logAudit({ eventType: 'meeting_notes_sent', actorId: userId, details: { meetingId: id, sent, failed, noPhone } });
        return { sent, failed, noPhone };
    }

    /**
     * Owner 2026-11-26: sends the online meeting join link via WhatsApp (Meta-approved AiSensy template) and/or Email
     * to picked Task Manager attendees and any external guests with phone/email details.
     */
    static async sendLink(userId: string, id: string, input: { whatsapp?: unknown; email?: unknown; origin?: unknown }) {
        const m = await this.visible(userId, id);
        if (m.kind !== 'online') throw new MeetingError(409, 'Only online meetings have a link to send.');
        if ((m.status !== 'scheduled' && m.status !== 'live') || m.online?.endedAt) {
            throw new MeetingError(409, 'This meeting has already ended.');
        }
        const sendWa = input.whatsapp === true;
        const sendEmail = input.email === true;
        if (!sendWa && !sendEmail) throw new MeetingError(400, 'Tick WhatsApp, Email, or both to send the link.');

        const totalRecipients = m.attendee_ids.length + m.extra_names.length;
        if (!totalRecipients) throw new MeetingError(409, 'Nobody is picked for this meeting yet. Click Change to add people first.');

        const origin = typeof input.origin === 'string' && /^https?:\/\//i.test(input.origin) ? input.origin.replace(/\/+$/, '') : '';
        if (!origin) throw new MeetingError(500, 'Could not build the meeting link.');
        const joinUrl = `${origin}${meetingLinkPath(m.id, m.online?.guestToken)}`;

        const userIds = [...new Set([m.created_by, ...m.attendee_ids])];
        const [{ data: userRows }, { data: profileRows }] = await Promise.all([
            supabaseAdmin.from('users').select('id, full_name, email').in('id', userIds),
            m.attendee_ids.length
                ? supabaseAdmin.from('employee_profiles').select('user_id, email').in('user_id', m.attendee_ids)
                : Promise.resolve({ data: [] }),
        ]);
        const userMap = new Map(((userRows ?? []) as Array<{ id: string; full_name: string | null; email: string | null }>).map(u => [u.id, u]));
        const profileEmailMap = new Map(((profileRows ?? []) as Array<{ user_id: string; email: string | null }>).map(p => [p.user_id, p.email]));
        const hostName = userMap.get(m.created_by)?.full_name || 'Your team';
        const when = meetingWhenLabel(m.scheduled_for, m.meeting_date);

        type Recipient = { key: string; name: string; phone: string | null; email: string | null; departmentId?: string; isExternal: boolean };
        const recipients: Recipient[] = [];
        for (const personId of m.attendee_ids) {
            const person = await TaskDatabaseService.getEmployeeById(personId).catch(() => null);
            const u = userMap.get(personId);
            const active = person ? person.active : Boolean(u);
            recipients.push({
                key: `u:${personId}`,
                name: person?.name || u?.full_name || 'Team member',
                phone: active ? (person?.phone_number || null) : null,
                email: active ? (u?.email || profileEmailMap.get(personId) || null) : null,
                departmentId: person?.department_id || undefined,
                isExternal: false,
            });
        }
        const extMap = new Map((m.online?.externalContacts ?? []).map(c => [c.name.toLowerCase(), c]));
        for (const extName of m.extra_names) {
            const c = extMap.get(extName.toLowerCase());
            recipients.push({
                key: `x:${extName.toLowerCase()}`,
                name: extName,
                phone: c?.phone || null,
                email: c?.email || null,
                isExternal: true,
            });
        }

        const wa = sendWa ? { sent: 0, failed: 0, noContact: 0 } : undefined;
        const em = sendEmail ? { sent: 0, failed: 0, noContact: 0 } : undefined;
        const seenPhones = new Set<string>();
        const seenEmails = new Set<string>();
        const reached = new Set<string>();

        for (const r of recipients) {
            if (wa) {
                const digits = (r.phone ?? '').replace(/\D/g, '');
                if (digits.length < 10) {
                    wa.noContact++;
                } else {
                    const dedupePhone = digits.length === 10 ? `91${digits}` : digits;
                    if (!seenPhones.has(dedupePhone)) {
                        seenPhones.add(dedupePhone);
                        const params = linkParams({ recipientName: r.name, meetingTitle: m.title, hostName, when, joinUrl });
                        try {
                            const ok = await TaskMessagingService.sendMessage(r.phone!, linkPreview(params), {
                                messageType: 'meeting_link',
                                departmentId: r.departmentId,
                                campaignName: MEETING_LINK_CAMPAIGN,
                                templateParams: params,
                                templateOnly: true,
                            });
                            if (ok) { wa.sent++; reached.add(r.key); } else wa.failed++;
                        } catch (err) {
                            wa.failed++;
                            console.error('[MeetingService] meeting link WhatsApp failed:', err instanceof Error ? err.message : err);
                        }
                    }
                }
            }

            if (em) {
                const addr = (r.email ?? '').trim().toLowerCase();
                if (!addr || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
                    em.noContact++;
                } else if (!seenEmails.has(addr)) {
                    seenEmails.add(addr);
                    try {
                        const ok = await EmailService.sendEmail({
                            to: addr,
                            subject: linkEmailSubject(m.title, when),
                            html: linkEmailHtml({ recipientName: r.name, meetingTitle: m.title, hostName, when, joinUrl, isExternal: r.isExternal }),
                        });
                        if (ok) { em.sent++; reached.add(r.key); } else em.failed++;
                    } catch (err) {
                        em.failed++;
                        console.error('[MeetingService] meeting link email failed:', err instanceof Error ? err.message : err);
                    }
                }
            }
        }

        if (reached.size > 0) {
            const stamp = new Date().toISOString();
            await OnlineMeetingService.patchOnline(id, online => ({
                ...online,
                linkSentAt: stamp,
                linkSentCount: reached.size,
            }));
        }
        await TaskDatabaseService.logAudit({ eventType: 'meeting_link_sent', actorId: userId, details: { meetingId: id, whatsapp: wa, email: em, totalRecipients } });
        return { whatsapp: wa, email: em, totalRecipients };
    }

    static async retry(userId: string, id: string) {
        const m = await this.visible(userId, id);
        if (m.status !== 'failed') throw new MeetingError(409, 'Only a meeting that failed can be tried again.');
        const next: MeetingStatus | null = m.transcript?.length ? 'extracting' : m.stt?.audioDeleted === true ? null : m.stt?.split ? 'transcribing' : 'uploaded';
        if (!next) throw new MeetingError(409, 'The recording has already been deleted, so this meeting cannot be tried again.');
        const stt = next === 'transcribing' ? { ...m.stt, split: { ...(m.stt!.split as WhisperCursor), failures: 0 } } : next === 'uploaded' ? null : m.stt;
        const { data, error } = await supabaseAdmin.from('meeting_notes')
            .update({ status: next, error: null, stt, lease_until: null, attempts: 0, updated_at: new Date().toISOString() })
            .eq('id', id).eq('status', 'failed').select('id');
        if (error) dbFail(error, 'Could not try again');
        if (!data?.length) throw new MeetingError(409, 'This meeting is already being processed.');
        return { ok: true };
    }

    // ── audio ─────────────────────────────────────────────────────────────────

    /**
     * All received chunks, including empty fragments, count towards upload completeness.
     */
    private static async audioPieces(id: string, onlySegment?: string): Promise<Array<{ seg: string; names: string[] }>> {
        const out: Array<{ seg: string; names: string[] }> = [];
        for (const seg of onlySegment ? [onlySegment] : await this.segments(id)) {
            const { data, error } = await supabaseAdmin.storage.from(MEETING_BUCKET).list(`${id}/${seg}`, { limit: 10_000, sortBy: { column: 'name', order: 'asc' } });
            if (error) throw new Error(`could not list ${seg}`);
            const names = (data ?? []).map(f => f.name).filter(n => /^c\d{5}\.\w+$/.test(n)).sort();
            if (names.length) out.push({ seg, names });
        }
        return out;
    }

    /** Every continuous recording as one file: its pieces joined in order (pieces of one recording form one valid file). */
    private static async readAudio(id: string, onlySegment?: string): Promise<Array<AudioFile & { segment: string }>> {
        const files: Array<AudioFile & { segment: string }> = [];
        for (const { seg, names } of await this.audioPieces(id, onlySegment)) {
            const parts: Buffer[] = [];
            for (let i = 0; i < names.length; i += 10) {
                const batch = await Promise.all(names.slice(i, i + 10).map(async n => {
                    const { data: blob, error: e } = await supabaseAdmin.storage.from(MEETING_BUCKET).download(`${id}/${seg}/${n}`);
                    if (e || !blob) throw new Error(`could not read ${seg}/${n}`);
                    return Buffer.from(await blob.arrayBuffer());
                }));
                parts.push(...batch);
            }
            const ext = names[0].split('.').pop() || 'webm';
            const bytes = Buffer.concat(parts);
            if (isEmptyRecordingPart(bytes)) continue;
            files.push({ segment: seg, name: `part${files.length + 1}.${ext}`, mimeType: MIME_FOR_EXT[ext] || 'audio/webm', bytes });
        }
        return files;
    }

    /** Owner rule: transcript only. Removes every stored piece of this meeting's audio. */
    /** Removes every stored audio piece of a meeting. Throws if anything could not be listed or removed. */
    private static async removeAudioFiles(id: string): Promise<void> {
        const paths: string[] = [];
        for (const seg of await this.segments(id)) {
            const { data, error } = await supabaseAdmin.storage.from(MEETING_BUCKET).list(`${id}/${seg}`, { limit: 10_000 });
            if (error) throw error;
            for (const f of data ?? []) paths.push(`${id}/${seg}/${f.name}`);
        }
        for (let i = 0; i < paths.length; i += 500) {
            const { error } = await supabaseAdmin.storage.from(MEETING_BUCKET).remove(paths.slice(i, i + 500));
            if (error) throw error;
        }
    }

    private static async deleteAudio(id: string): Promise<void> {
        try {
            await this.removeAudioFiles(id);
            const m = await supabaseAdmin.from('meeting_notes').select('stt').eq('id', id).maybeSingle();
            await supabaseAdmin.from('meeting_notes').update({ stt: { ...((m.data?.stt as Record<string, unknown> | null) ?? {}), audioDeleted: true } }).eq('id', id);
        } catch (err) {
            console.error('[MeetingService] could not delete meeting audio:', id, err instanceof Error ? err.message : err);
        }
    }

    /**
     * Gives up abandoned recordings and removes old audio of failed meetings. Runs when the list is opened and from the
     * cron (tick). Owner 2026-11-13: a recording nobody finished but whose audio DID arrive is processed anyway
     * (`capture.autoFinished`), so the audio is not wasted; only one with no audio at all is marked failed.
     */
    private static async sweep(): Promise<void> {
        const now = Date.now();
        const { data: stale } = await supabaseAdmin.from('meeting_notes').select('*').eq('status', 'recording')
            .lt('updated_at', new Date(now - ABANDONED_AFTER_MS).toISOString()).limit(10);
        for (const r of (stale ?? []) as Array<{ id: string; capture?: Capture | null }>) {
            const hasAudio = (await this.segments(r.id).catch(() => [])).length > 0;
            if (!hasAudio) {
                await supabaseAdmin.from('meeting_notes').update({ status: 'failed', error: 'The recording was never finished.' }).eq('id', r.id).eq('status', 'recording');
                continue;
            }
            const capture: Capture = { ...(r.capture ?? {}), autoFinished: true };
            const { error } = await supabaseAdmin.from('meeting_notes').update({ status: 'uploaded', error: null, capture, updated_at: new Date().toISOString() }).eq('id', r.id).eq('status', 'recording');
            if (error && isMissingSchema(error)) await supabaseAdmin.from('meeting_notes').update({ status: 'uploaded', error: null, updated_at: new Date().toISOString() }).eq('id', r.id).eq('status', 'recording');
            await TaskDatabaseService.logAudit({ eventType: 'meeting_auto_finished', details: { meetingId: r.id } }).catch(() => undefined);
        }
        // Audio not yet marked deleted: failed/discarded after the grace period, and any finished meeting (in case the
        // delete right after transcription did not work)
        const notDeleted = 'stt.is.null,stt->>audioDeleted.is.null';
        const [{ data: old }, { data: done }] = await Promise.all([
            supabaseAdmin.from('meeting_notes').select('id').in('status', ['failed', 'discarded']).or(notDeleted)
                .lt('updated_at', new Date(now - FAILED_AUDIO_KEPT_MS).toISOString()).order('updated_at', { ascending: true }).limit(10),
            supabaseAdmin.from('meeting_notes').select('id').in('status', ['extracting', 'ready']).or(notDeleted).order('updated_at', { ascending: true }).limit(10),
        ]);
        for (const r of [...(old ?? []), ...(done ?? [])]) await this.deleteAudio(r.id);
    }

    // ── processing (one step per call) ───────────────────────────────────────

    /**
     * Owner 2026-11-13: one run of the background job (`/api/cron/meeting-assistant`, every minute). Before this, a
     * meeting only moved forward while someone kept its page open; now the notes are written even if the tab was
     * closed. Takes the few meetings that are processing and not currently leased (oldest first), one step each, then
     * the usual sweep. The review screen's polling still works alongside: the lease stops both running the same step.
     */
    static async tick(limit = 3): Promise<{ advanced: string[]; swept: boolean; live?: string[] }> {
        const swept = await this.sweep().then(() => true).catch(err => { console.warn('[MeetingService] sweep failed:', err instanceof Error ? err.message : err); return false; });
        // Owner 2026-11-18: online calls that ended are handed to the steps below once their recordings are saved
        const live = await OnlineMeetingService.tickLive().catch(err => { console.warn('[MeetingService] live check failed:', err instanceof Error ? err.message : err); return [] as string[]; });
        const { data, error } = await supabaseAdmin.from('meeting_notes').select('id')
            .in('status', PROCESSING as MeetingStatus[]).or(`lease_until.is.null,lease_until.lt.${new Date().toISOString()}`)
            .order('updated_at', { ascending: true }).limit(limit);
        if (error) { if (!isMissingSchema(error)) console.warn('[MeetingService] tick could not list meetings:', error.message); return { advanced: [], swept }; }
        const advanced: string[] = [];
        for (const r of (data ?? []) as Array<{ id: string }>) {
            await this.advance(r.id);
            advanced.push(r.id);
        }
        return { advanced, swept, live };
    }

    /** Moves a processing meeting forward by one step. Safe to call from several polls at once. Never throws. */
    static async advance(id: string): Promise<void> {
        try {
            const nowIso = new Date().toISOString();
            const lease = new Date(Date.now() + LEASE_MS).toISOString();
            const { data: claimed } = await supabaseAdmin.from('meeting_notes')
                .update({ lease_until: lease })
                .eq('id', id).in('status', PROCESSING as MeetingStatus[]).or(`lease_until.is.null,lease_until.lt.${nowIso}`)
                .select('*');
            const m = (claimed?.[0] ?? null) as MeetingRow | null;
            if (!m) return;
            // `attempts` only goes up when a step was cut off before it could finish (the platform stopped it): the
            // normal end of every step puts it back to 0. A step cut off again and again is given up, not repeated forever.
            if ((m.attempts ?? 0) >= MAX_CUT_OFF) {
                await this.update(id, { status: 'failed', error: 'Processing kept stopping before it finished (the recording may be too long). Press "Try again", or upload a shorter recording.', lease_until: null }, lease);
                return;
            }
            await supabaseAdmin.from('meeting_notes').update({ attempts: (m.attempts ?? 0) + 1 }).eq('id', id).eq('lease_until', lease);
            try {
                if (m.status === 'uploaded') await this.stepStart(m);
                else if (m.status === 'transcribing') await this.stepCheck(m);
                else if (m.status === 'identifying') await this.stepIdentify(m);
                else if (m.status === 'extracting') await this.stepExtract(m);
            } catch (err) {
                console.error('[MeetingService] processing failed:', id, err instanceof Error ? err.message : err);
                await this.update(id, { status: 'failed', error: 'Something went wrong while processing. Press "Try again".' }, lease).catch(() => undefined);
            }
            // Only release OUR lease: a poll that took over after a very slow step keeps its own
            await supabaseAdmin.from('meeting_notes').update({ lease_until: null, attempts: 0 }).eq('id', id).eq('lease_until', lease);
        } catch (err) {
            console.error('[MeetingService] advance failed:', id, err instanceof Error ? err.message : err);
        }
    }

    /**
     * Saves a processing step's result. Only while the meeting is still processing: if it was deleted (or reset) in the
     * meantime, the late result is dropped instead of bringing the meeting back.
     */
    private static async update(id: string, patch: Record<string, unknown>, lease?: string | null) {
        let query = supabaseAdmin.from('meeting_notes').update({ ...patch, updated_at: new Date().toISOString() })
            .eq('id', id).in('status', PROCESSING as MeetingStatus[]);
        if (lease) query = query.eq('lease_until', lease);
        const { data, error } = await query.select('id');
        if (error) throw new Error(`could not save the meeting: ${error.message}`);
        return !!data?.length;
    }

    private static async namesPresent(m: MeetingRow): Promise<string[]> {
        const people = await this.people();
        const nameOf = new Map(people.map(p => [p.id, p.name]));
        return [...m.attendee_ids.map(a => nameOf.get(a)).filter((n): n is string => !!n), ...m.extra_names];
    }

    /** uploaded → start the Sarvam job (→ transcribing), or transcribe with Whisper straight away (→ extracting). */
    private static async stepStart(m: MeetingRow) {
        const files = await this.readAudio(m.id);
        if (!files.length) { await this.update(m.id, { status: 'failed', error: 'No audio was received for this meeting.' }); return; }
        const sarvam = await startSarvamJob({ files, names: await this.namesPresent(m) });
        if (sarvam.ok) {
            await this.update(m.id, { status: 'transcribing', stt: { provider: 'sarvam', jobId: sarvam.jobId, files: sarvam.files, segments: files.map(f => f.segment), startedAt: new Date().toISOString() } });
            return;
        }
        console.warn(`[MeetingService] Sarvam could not start (${sarvam.reason}): ${sarvam.detail} — using Whisper`);
        await this.whisper(m, files, `sarvam: ${sarvam.reason}`);
    }

    /** transcribing → is Sarvam done? Done → save the transcript; failed or too slow → Whisper. */
    private static async stepCheck(m: MeetingRow) {
        const stt = m.stt ?? {};
        if (stt.split) { await this.stepWhisperWindow(m, stt.split as WhisperCursor); return; }
        const check = await checkSarvamJob({ jobId: String(stt.jobId ?? ''), files: Array.isArray(stt.files) ? stt.files.map(String) : [] });
        if (check.state === 'done') { await this.afterTranscript(m, check.lines, { ...stt, finishedAt: new Date().toISOString(), fileOffsets: check.offsets }); return; }
        const tooSlow = Date.now() - Date.parse(String(stt.startedAt ?? m.updated_at)) > SARVAM_GIVE_UP_MS;
        if (check.state === 'running' && !tooSlow) return;
        const why = check.state === 'failed' ? check.detail : 'took too long';
        console.warn(`[MeetingService] Sarvam job ${String(stt.jobId)}: ${why} — using Whisper`);
        await this.whisper(m, await this.readAudio(m.id), `sarvam: ${why}`);
    }

    private static async whisper(m: MeetingRow, files: AudioFile[], sarvamProblem: string) {
        const large = files.reduce((total, file) => total + file.bytes.length, 0) >= WHISPER_MAX_BYTES;
        const w = large ? null : await transcribeWithWhisper(files);
        if (!w || (!w.ok && w.reason === 'too_large')) {
            const segments = (await this.audioPieces(m.id)).map(part => part.seg);
            if (!segments.length) throw new Error('No recording available to split');
            const split: WhisperCursor = { segments, index: 0, sample: 0, elapsedSamples: 0, lines: [], failures: 0 };
            await this.update(m.id, { status: 'transcribing', stt: { provider: 'whisper', sarvamProblem, split } }, m.lease_until);
            return;
        }
        if (!w.ok) {
            const msg = w.reason === 'silent' ? 'No speech was found in the recording.'
                : 'The recording could not be turned into text. Press "Try again" in a few minutes.';
            await this.update(m.id, { status: 'failed', error: msg, stt: { provider: 'none', problems: [sarvamProblem, `whisper: ${w.reason}`] } });
            return;
        }
        await this.saveTranscript(m, w.lines, { provider: 'whisper', model: w.model, sarvamProblem });
    }

    /** Each poll processes one playable section. Keep partial text private until all sections have succeeded. */
    private static async stepWhisperWindow(m: MeetingRow, cursor: WhisperCursor) {
        const [source] = await this.readAudio(m.id, cursor.segments[cursor.index]);
        if (!source) throw new Error('Original recording section is missing');
        const window = await whisperWindow(source, cursor.sample, cursor.windowSamples);
        const result = await transcribeWithWhisper([window.file], { signal: AbortSignal.timeout(90000), preferredKey: process.env.GROQ_WHISPER });
        // A provider limit can be lower than our configured cap. Retry the same audio at half the size.
        if (!result.ok && result.reason === 'too_large' && window.samples > 16000) {
            const split = { ...cursor, windowSamples: Math.floor(window.samples / 2) };
            await this.update(m.id, { stt: { ...m.stt, split } }, m.lease_until);
            return;
        }
        if (!result.ok && result.reason !== 'silent') {
            const failures = cursor.failures + 1;
            const retry = failures < 4 && (result.reason === 'rate_limited' || result.reason === 'failed');
            await this.update(m.id, {
                status: retry ? 'transcribing' : 'failed',
                error: retry ? null : 'A recording section could not be transcribed. Try again to resume from this section.',
                attempts: 0, lease_until: retry ? new Date(Date.now() + failures * 60000).toISOString() : null,
                stt: { ...m.stt, split: { ...cursor, failures } },
            }, m.lease_until);
            return;
        }
        const next = advanceWindow(cursor, window, result.ok ? result.lines : []);
        const stt = { provider: 'whisper', model: result.ok ? result.model : m.stt?.model, sarvamProblem: m.stt?.sarvamProblem };
        if (next.index < next.segments.length) {
            await this.update(m.id, { stt: { ...stt, split: next } }, m.lease_until);
        } else if (next.lines.length) {
            await this.saveTranscript(m, next.lines, stt, windowDuration(next));
        } else {
            await this.update(m.id, { status: 'failed', error: 'No speech was found in the recording.', stt }, m.lease_until);
        }
    }

    /** Saves the text, then deletes the audio (owner rule: transcript only). */
    private static async saveTranscript(m: MeetingRow, lines: TranscriptLine[], stt: Record<string, unknown>, duration?: number) {
        const saved = await this.update(m.id, {
            status: 'extracting', transcript: lines, duration_seconds: duration ?? (lines.length ? Math.round(Math.max(...lines.map(l => l.end))) : null), stt,
        }, m.lease_until);
        if (saved) await this.deleteAudio(m.id);
    }

    // ── LiveVoice ID: naming who spoke (plan: docs/LIVEVOICE_ID_PLAN.md) ───────────────────────────────────────

    /**
     * Voiceprints of the people picked as present, if this meeting should be named at all. Returns why not otherwise.
     * Reading `voice_id` and `voice_profiles` successfully also proves migration 20261103000001 ran, which is what allows
     * the 'identifying' status.
     */
    private static async voicePlan(m: MeetingRow, lines: TranscriptLine[]): Promise<
        { ok: true; candidates: Array<{ id: string; voiceprint: number[] }> } | { ok: false; reason: string }> {
        if (!voiceLabels(lines).length) return { ok: false, reason: 'no_speaker_labels' };
        if (!voiceIdConfig()) return { ok: false, reason: 'server_not_configured' };
        const creator = await TaskDatabaseService.getEmployeeById(m.created_by).catch(() => null);
        const switches = await TaskAccessService.getVoiceIdDepartments();
        if (switches.columnMissing) return { ok: false, reason: 'not_set_up' };
        if (!creator?.department_id || !switches.departments.has(creator.department_id)) return { ok: false, reason: 'switched_off' };
        if (!m.attendee_ids.length) return { ok: false, reason: 'nobody_picked' };
        const { data, error } = await supabaseAdmin.from('voice_profiles').select('user_id, voiceprint').in('user_id', m.attendee_ids);
        if (error) return { ok: false, reason: 'not_set_up' };
        const candidates = ((data ?? []) as Array<{ user_id: string; voiceprint: number[] | null }>)
            .filter(r => Array.isArray(r.voiceprint) && r.voiceprint.length === VOICEPRINT_DIM)
            .map(r => ({ id: r.user_id, voiceprint: r.voiceprint!.map(Number) }));
        if (!candidates.length) return { ok: false, reason: 'nobody_enrolled' };
        return { ok: true, candidates };
    }

    /** Sarvam is done: name the voices first (audio kept a little longer), or save straight away as before. */
    private static async afterTranscript(m: MeetingRow, lines: TranscriptLine[], stt: Record<string, unknown>) {
        const plan = await this.voicePlan(m, lines).catch(err => ({ ok: false as const, reason: `error: ${err instanceof Error ? err.message : 'unknown'}`.slice(0, 120) }));
        if (!plan.ok) {
            await this.saveTranscript(m, lines, { ...stt, speakerId: { state: 'skipped', reason: plan.reason } });
            return;
        }
        const duration = lines.length ? Math.round(Math.max(...lines.map(l => l.end))) : null;
        await this.update(m.id, {
            status: 'identifying', transcript: lines, duration_seconds: duration,
            stt: { ...stt, speakerId: { state: 'pending', since: new Date().toISOString(), candidates: plan.candidates.length } },
        });
    }

    /** Leaves 'identifying' for 'extracting' (with or without names) and deletes the audio. */
    private static async finishIdentify(m: MeetingRow, speakerId: Record<string, unknown>, lines?: TranscriptLine[]) {
        await this.update(m.id, { status: 'extracting', stt: { ...(m.stt ?? {}), speakerId }, ...(lines ? { transcript: lines } : {}) });
        await this.deleteAudio(m.id);
        const matched = Number(speakerId.matched ?? 0);
        await TaskDatabaseService.logAudit({ eventType: 'meeting_speakers_identified', details: { meetingId: m.id, state: speakerId.state, reason: speakerId.reason ?? null, matched } });
    }

    /** identifying → ask the voice server who each "Speaker N" is → names on the lines → extracting. Never fails the meeting. */
    private static async stepIdentify(m: MeetingRow) {
        const lines = m.transcript ?? [];
        const prev = ((m.stt ?? {}).speakerId ?? {}) as Record<string, unknown>;
        const waited = Date.now() - Date.parse(String(prev.since ?? m.updated_at));
        const skip = (reason: string) => this.finishIdentify(m, { ...prev, state: 'skipped', reason });
        const waitOrSkip = async (reason: string) => {
            if (waited < VOICE_WAIT_MS) { await this.update(m.id, { stt: { ...(m.stt ?? {}), speakerId: { ...prev, lastProblem: reason } } }); return; }
            await skip(reason);
        };

        const plan = await this.voicePlan(m, lines);
        if (!plan.ok) { await skip(plan.reason); return; }

        // A sleeping server is woken by this call; the next polls wait for it
        const server = await voiceHealth();
        if (server.state === 'not_configured') { await skip('server_not_configured'); return; }
        if (server.state !== 'online') { await waitOrSkip(`server_${server.state}`); return; }

        const offsets = Array.isArray((m.stt ?? {}).fileOffsets) ? ((m.stt ?? {}).fileOffsets as unknown[]).map(Number) : [0];
        const stored = await this.audioPieces(m.id);
        const segments = m.stt?.segments;
        const pieces = Array.isArray(segments) ? stored.filter(p => segments.includes(p.seg)) : stored;
        if (!pieces.length) { await skip('audio_gone'); return; }
        if (pieces.length !== offsets.length) { await skip('recordings_mismatch'); return; }
        const files: string[][] = [];
        for (const { seg, names } of pieces) {
            const { data, error } = await supabaseAdmin.storage.from(MEETING_BUCKET).createSignedUrls(names.map(n => `${m.id}/${seg}/${n}`), VOICE_LINK_SECONDS);
            if (error || !data || data.some(d => !d.signedUrl)) { await skip('links_failed'); return; }
            files.push(data.map(d => d.signedUrl as string));
        }

        const result = await voiceIdentify({ files, segments: segmentsFor(lines, offsets), candidates: plan.candidates });
        if (!result.ok) {
            console.warn(`[MeetingService] voice naming: ${result.reason}${result.detail ? ` (${result.detail})` : ''}`);
            if (result.retryable) await waitOrSkip(result.reason); else await skip(result.reason);
            return;
        }
        const nameOf = new Map((await this.people()).map(p => [p.id, p.name]));
        const named = applyNames(lines, result.speakers, nameOf);
        await this.finishIdentify(m, {
            state: 'done', since: prev.since ?? null, at: new Date().toISOString(), matched: named.matched, voices: voiceLabels(lines).length,
            model: result.model, threshold: result.threshold, margin: result.margin, timingMs: result.timingMs, mapping: named.mapping,
        }, named.lines);
    }

    /** extracting → one AI call → summary + draft tasks → ready. */
    private static async stepExtract(m: MeetingRow) {
        const lines = m.transcript ?? [];
        if (!lines.length) { await this.update(m.id, { status: 'failed', error: 'The transcript is empty.' }); return; }
        const everyone = await this.people();
        const people = buildPeople({ everyone, attendeeIds: m.attendee_ids, extraNames: m.extra_names });
        // LiveVoice ID: names on the lines (which also proves migration 20261103000001 ran, so asked_by_user_id exists)
        const namedSpeakers = lines.some(l => !!l.speakerUserId);
        let result;
        try {
            result = await extractMeeting({ title: m.title, agenda: m.agenda, meetingDate: m.meeting_date, people, lines, namedSpeakers });
        } catch (err) {
            console.error('[MeetingService] summary failed:', err instanceof Error ? err.message : err);
            await this.update(m.id, { status: 'failed', error: 'The AI could not write the notes. Press "Try again".' });
            return;
        }
        // A retry replaces earlier drafts that were never sent
        await supabaseAdmin.from('meeting_note_tasks').delete().eq('meeting_id', m.id).eq('status', 'draft').eq('source', 'ai');
        // Owner 2026-11-19: "Find tasks in this meeting" was unticked — the notes are written the same way (same AI call,
        // same prompt), only the tasks it found are not kept. Tasks added by hand still work.
        const findTasks = m.llm?.findTasks !== false;
        if (findTasks && result.tasks.length) {
            const { error } = await supabaseAdmin.from('meeting_note_tasks').insert(result.tasks.map((t, i) => ({
                meeting_id: m.id, position: i, title: t.title, note: t.note, owner_name: t.ownerName, owner_user_id: t.ownerUserId, owner_user_ids: t.ownerUserId ? [t.ownerUserId] : [],
                due_date: t.dueDate, due_time: t.dueTime, quote: t.quote, quote_at_seconds: t.quoteAtSeconds, quote_found: t.quoteFound,
                source: 'ai', original: t, status: 'draft',
                ...(namedSpeakers ? { asked_by_user_id: t.askedByUserId } : {}),
            })));
            if (error) throw new Error(`could not save the tasks: ${error.message}`);
        }
        await this.update(m.id, {
            status: 'ready', error: null, summary: result.summary,
            llm: { model: result.model, tokensIn: result.tokensIn, tokensOut: result.tokensOut, failures: result.failures, tasks: findTasks ? result.tasks.length : 0, ...(findTasks ? {} : { findTasks: false }) },
        });
        await TaskDatabaseService.logAudit({ eventType: 'meeting_ready', details: { meetingId: m.id, tasks: findTasks ? result.tasks.length : 0, findTasks, model: result.model, provider: m.stt?.provider ?? null } });
        if (m.purpose === 'interview') {
            try {
                const { ensureInterviewAnalysis } = await import('@/backend/lib/candidates/interview-analysis');
                await ensureInterviewAnalysis(supabaseAdmin, m.id);
            } catch (err) {
                console.error('[MeetingService] interview analysis failed:', err instanceof Error ? err.message : err);
            }
        }
    }

    // ── the task list ─────────────────────────────────────────────────────────

    private static async taskRow(meetingId: string, taskId: unknown): Promise<MeetingTaskRow> {
        if (!isUuid(taskId)) throw new MeetingError(400, 'Unknown task.');
        const { data, error } = await supabaseAdmin.from('meeting_note_tasks').select('*').eq('id', taskId).eq('meeting_id', meetingId).maybeSingle();
        if (error) dbFail(error, 'Could not load the task');
        if (!data || data.status === 'deleted') throw new MeetingError(404, 'This task no longer exists.');
        return data as MeetingTaskRow;
    }

    /** Checks the editable fields. Only the ones present in `input` are returned. */
    private static async fields(input: Record<string, unknown>): Promise<Record<string, unknown>> {
        const out: Record<string, unknown> = {};
        if ('title' in input) {
            const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
            if (title.length < 1 || title.length > 200) throw new MeetingError(400, 'A task needs a title (up to 200 characters).');
            out.title = title;
        }
        if ('note' in input) {
            const note = typeof input.note === 'string' ? input.note.trim() : '';
            if (note.length > 1000) throw new MeetingError(400, 'The note can be at most 1000 characters.');
            out.note = note || null;
        }
        // Owner 2026-10-29: one or several people
        if ('ownerUserIds' in input) {
            const raw = input.ownerUserIds ?? [];
            if (!Array.isArray(raw) || raw.some(x => !isUuid(x))) throw new MeetingError(400, 'Choose people who are in the Task Manager.');
            const wanted = [...new Set(raw as string[])];
            if (wanted.length > MAX_OWNERS) throw new MeetingError(400, `A task can be for at most ${MAX_OWNERS} people.`);
            const active = new Set((await this.people()).map(p => p.id));
            if (wanted.some(id => !active.has(id))) throw new MeetingError(400, 'Choose people who are in the Task Manager.');
            out.owner_user_ids = wanted;
            out.owner_user_id = wanted[0] ?? null;
        }
        if ('dueDate' in input) {
            if (input.dueDate && !isRealDate(input.dueDate)) throw new MeetingError(400, 'The due date is not a real date.');
            out.due_date = input.dueDate || null;
            if (!input.dueDate) out.due_time = null;
        }
        if ('dueTime' in input && !(out.due_date === null)) {
            if (input.dueTime && !isClockTime(input.dueTime)) throw new MeetingError(400, 'The due time must look like 17:30.');
            out.due_time = input.dueTime || null;
        }
        return out;
    }

    static async updateTask(userId: string, meetingId: string, input: Record<string, unknown>) {
        const m = await this.visible(userId, meetingId);
        if (m.status !== 'ready') throw new MeetingError(409, 'The notes are not ready yet.');
        const t = await this.taskRow(meetingId, input.taskId);
        if (t.status !== 'draft') throw new MeetingError(409, 'This task has already been sent.');
        const patch = await this.fields(input);
        if (!Object.keys(patch).length) return { ok: true };
        const { error } = await supabaseAdmin.from('meeting_note_tasks').update({ ...patch, error: null, updated_at: new Date().toISOString() }).eq('id', t.id).eq('status', 'draft');
        if (error) dbFail(error, 'Could not save the task');
        return { ok: true };
    }

    static async addTask(userId: string, meetingId: string, input: Record<string, unknown>) {
        const m = await this.visible(userId, meetingId);
        if (m.status !== 'ready') throw new MeetingError(409, 'Tasks can be added once the notes are ready.');
        const patch = await this.fields({ title: input.title, ...input });
        // Owner 2026-10-29: a task added by hand goes to the TOP of the list, where the person can see it
        const { data: first } = await supabaseAdmin.from('meeting_note_tasks').select('position').eq('meeting_id', meetingId).order('position', { ascending: true }).limit(1);
        const { data, error } = await supabaseAdmin.from('meeting_note_tasks')
            .insert({ ...patch, meeting_id: meetingId, position: ((first?.[0]?.position as number | undefined) ?? 1) - 1, source: 'manual', status: 'draft' })
            .select('id').single();
        if (error || !data) dbFail(error, 'Could not add the task');
        return { id: data.id as string };
    }

    static async deleteTask(userId: string, meetingId: string, taskId: unknown) {
        const m = await this.visible(userId, meetingId);
        if (m.status !== 'ready') throw new MeetingError(409, 'The notes are not ready yet.');
        const t = await this.taskRow(meetingId, taskId);
        if (t.status !== 'draft') throw new MeetingError(409, 'A task that was sent cannot be removed here.');
        const { error } = await supabaseAdmin.from('meeting_note_tasks').update({ status: 'deleted', updated_at: new Date().toISOString() }).eq('id', t.id).eq('status', 'draft');
        if (error) dbFail(error, 'Could not remove the task');
        return { ok: true };
    }

    /**
     * Sends tasks, each into that person's list, with a bell and the usual WhatsApp alert. Owner rule: no Task Manager
     * assignment rules apply. Each task is sent at most once — the row is claimed (draft → sending) before anything is
     * created. Owner 2026-10-29: `sendAs`
     *   'autopilot' (default)  no human sender; shown as "Autopilot (meeting …)"
     *   'me'                   the person pressing Send is the giver (their name + department), so the task shows as
     *                          given by them and they hear when it is done
     */
    static async send(userId: string, meetingId: string, taskIds: unknown, sendAs: unknown = 'autopilot') {
        const m = await this.visible(userId, meetingId);
        if (m.status !== 'ready') throw new MeetingError(409, 'The notes are not ready yet.');
        const ids = (Array.isArray(taskIds) ? taskIds : [taskIds]).filter(isUuid).slice(0, 200);
        if (!ids.length) throw new MeetingError(400, 'Choose the tasks to send.');
        if (sendAs !== 'autopilot' && sendAs !== 'me') throw new MeetingError(400, 'Choose who the tasks are sent from.');
        const me = sendAs === 'me' ? await this.senderFor(userId, m.workspace ?? 'tech') : null;
        const fromLine = me ? `From ${me.name} (${me.department}) — meeting "${m.title}" on ${m.meeting_date}` : `From ${AUTOPILOT} — meeting "${m.title}" on ${m.meeting_date}`;

        const sent: Array<{ id: string; name: string }> = [];
        const skipped: Array<{ id: string; title: string; why: string }> = [];
        const today = todayIST();
        const byPerson = new Map<string, { titles: string[]; notes: Array<string | null>; dues: Array<TaskDue | null>; phone: string; departmentId: string | null; departmentName: string | null }>();

        for (const id of ids) {
            const { data: claimed, error: claimError } = await supabaseAdmin.from('meeting_note_tasks')
                .update({ status: 'sending', error: null, updated_at: new Date().toISOString() })
                .eq('id', id).eq('meeting_id', meetingId).eq('status', 'draft').select('*');
            if (claimError) dbFail(claimError, 'Could not send the tasks');
            const t = (claimed?.[0] ?? null) as MeetingTaskRow | null;
            if (!t) { skipped.push({ id, title: '', why: 'already sent' }); continue; }
            const release = async (why: string) => {
                await supabaseAdmin.from('meeting_note_tasks').update({ status: 'draft', error: why }).eq('id', t.id);
                skipped.push({ id: t.id, title: t.title, why });
            };
            const owners = ownersOf(t);
            if (!owners.length) { await release('Choose who this task is for.'); continue; }
            // Owner 2026-10-29: one Task Manager task per person. The card counts as sent once at least one copy exists;
            // anyone who could not get it is named on the card (it is NOT put back to draft, so nobody gets a second copy).
            const description = [t.note || '', fromLine].filter(Boolean).join('\n').slice(0, 1000);
            const created: Array<{ taskId: string; personId: string; name: string; slot: number }> = [];
            const missed: string[] = [];
            for (const ownerId of owners) {
                const person = await TaskDatabaseService.getEmployeeById(ownerId).catch(() => null);
                if (!person?.active) { missed.push(person?.name || 'someone no longer in the Task Manager'); continue; }
                try {
                    const taskId = (await TaskDatabaseService.createTaskAssignment({ employeeId: person.id, title: t.title, description, assignedDate: today, assignedBy: me?.id })).id;
                    const g = byPerson.get(person.id) ?? { titles: [], notes: [], dues: [], phone: person.phone_number, departmentId: person.department_id, departmentName: person.department_name };
                    g.titles.push(t.title);
                    g.notes.push(t.note);
                    g.dues.push(null); // filled in below once the due date is really saved
                    byPerson.set(person.id, g);
                    created.push({ taskId, personId: person.id, name: person.name, slot: g.titles.length - 1 });
                } catch (err) {
                    console.error('[MeetingService] could not create a task:', err instanceof Error ? err.message : err);
                    missed.push(person.name);
                }
            }
            if (!created.length) { await release(`Could not send this task${missed.length ? ` (${missed.join(', ')})` : ''}. Please try again.`); continue; }

            const taskIdsMade = created.map(c => c.taskId);
            const { error: markError } = await supabaseAdmin.from('meeting_note_tasks').update({
                status: 'sent', task_id: taskIdsMade[0], task_ids: taskIdsMade, sent_at: new Date().toISOString(), sent_by: userId,
                error: missed.length ? `Not sent to: ${missed.join(', ')}. Add a new task for them if needed.` : null,
            }).eq('id', t.id);
            if (markError) console.error('[MeetingService] task created but not marked sent (left "sending", never re-sent):', t.id, taskIdsMade, markError.message);
            sent.push({ id: t.id, name: created.map(c => c.name).join(', ') });
            try {
                if (t.due_date) {
                    const due: TaskDue = { date: t.due_date, time: t.due_time };
                    if (await setTaskDue(taskIdsMade, due)) {
                        // Owner 2026-11-02: the WhatsApp alert shows it on the Task line — only once it was really saved
                        for (const c of created) { const g = byPerson.get(c.personId); if (g) g.dues[c.slot] = due; }
                    } else {
                        await supabaseAdmin.from('meeting_note_tasks').update({ error: 'Sent, but the due date could not be saved.' }).eq('id', t.id);
                    }
                }
                for (const c of created) {
                    await TaskDatabaseService.logAudit({ eventType: 'meeting_task_sent', actorId: userId, targetEmployeeId: c.personId, taskId: c.taskId, details: { meetingId, meetingTaskId: t.id, from: me ? 'sender' : AUTOPILOT } });
                }
            } catch (err) {
                console.warn('[MeetingService] after-send step failed (the task was sent):', err instanceof Error ? err.message : err);
            }
        }

        // One bell + one WhatsApp alert per person (the existing message sender, with its kill switches and sandbox)
        const from = me ? personLabel(me.name, me.department) : `${AUTOPILOT} (meeting "${m.title.slice(0, 60)}")`;
        const giver = me ? me.name : AUTOPILOT;
        await Promise.all([...byPerson.entries()].map(async ([personId, g]) => {
            // Sending to yourself as yourself: it is already in your list, no alert needed
            if (me && personId === me.id) return;
            void taskBell({ userId: personId, kind: 'TASK_ASSIGNED', title: `New task${g.titles.length === 1 ? '' : 's'} from ${giver}`, message: `From the meeting "${m.title}": ${shortList(g.titles)}`, departmentName: g.departmentName });
            await sendTaskAssigned(g.phone, { titles: g.titles, notes: g.notes, dues: g.dues, fromLabel: from, date: today, departmentId: g.departmentId || undefined });
        }));
        return { sent, skipped };
    }
}
