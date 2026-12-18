import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "./paged-rows";
import { CandidateActionError } from "./records";
import { loadRecruitmentConfig } from "./requisitions";
import { indiaDay, indiaWeekday } from "./workdays";

const HOUR = 3_600_000;
/** The longest booking the scheduler allows (8 h): how far back to look for one that is still running. */
const LONGEST = 8 * HOUR;

/** One booking that takes someone's time: an interview or another meeting. */
export interface BusyTime {
  start: number;
  end: number;
  kind: "interview" | "meeting";
  /** The panel members it takes (ids from the panel asked about). */
  people: string[];
  /** It is this candidate's own booking. */
  candidate: boolean;
  /** The interview round, when known. */
  round?: string | null;
}

type InterviewRow = { id: string; at: string; interviewer_ids: string[]; candidate_id: string; round?: string | null; duration_minutes?: number | null };

/**
 * The bookings of these panel members and this candidate that overlap [from, to). Owner 2026-12-17: an interview
 * lasts its planned length (migration 20261217000002); one saved before that, and every other meeting, counts as
 * 60 minutes.
 */
export async function interviewBusyTimes(client: SupabaseClient, orgId: string, panel: string[], candidateId: string | null, from: Date, to: Date, exclude?: { interviewId: string; meetingId: string | null }): Promise<BusyTime[]> {
  const read = (columns: string) => allRows<InterviewRow>((start, end) => client.from("recruitment_interviews")
    .select(columns).eq("organization_id", orgId).eq("status", "scheduled")
    .gte("at", new Date(+from - LONGEST).toISOString()).lt("at", to.toISOString()).order("id").range(start, end));
  let interviews: InterviewRow[];
  try { interviews = await read("id, at, interviewer_ids, candidate_id, round, duration_minutes"); }
  catch (error) {
    if (!["42703", "PGRST204"].includes((error as { code?: string }).code ?? "")) throw error;
    interviews = await read("id, at, interviewer_ids, candidate_id");
  }
  const times: BusyTime[] = [];
  for (const i of interviews) {
    if (i.id === exclude?.interviewId) continue;
    const people = (i.interviewer_ids ?? []).filter(id => panel.includes(id));
    const candidate = candidateId !== null && i.candidate_id === candidateId;
    if (!people.length && !candidate) continue;
    const start = +new Date(i.at);
    times.push({ start, end: start + (i.duration_minutes ? i.duration_minutes * 60_000 : HOUR), kind: "interview", people, candidate, round: i.round ?? null });
  }
  if (panel.length) {
    try {
      const meetings = await allRows<{ id: string; scheduled_for: string; attendee_ids: string[]; created_by: string; purpose: string | null }>((start, end) => client.from("meeting_notes")
        .select("id, scheduled_for, attendee_ids, created_by, purpose").eq("status", "scheduled")
        .gte("scheduled_for", new Date(+from - HOUR).toISOString()).lt("scheduled_for", to.toISOString()).order("id").range(start, end));
      // Recruitment's interview rows hold the current time, including reschedules.
      for (const m of meetings) {
        if (m.purpose === "interview" || m.id === exclude?.meetingId) continue;
        const people = panel.filter(id => id === m.created_by || m.attendee_ids?.includes(id));
        if (people.length) times.push({ start: +new Date(m.scheduled_for), end: +new Date(m.scheduled_for) + HOUR, kind: "meeting", people, candidate: false });
      }
    } catch (error) {
      if (!["42P01", "42703", "PGRST205", "PGRST204"].includes((error as { code?: string }).code ?? "")) throw error;
      // shortcut: older installations have recruitment bookings only, apply the meeting scheduling migrations to include other meetings.
    }
  }
  return times.filter(t => t.start < +to && t.end > +from);
}

const clock = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true });
const day = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });
const time = (ms: number) => clock.format(new Date(ms)).toUpperCase();

/**
 * Owner 2026-12-17: a clash names who is busy and with what, e.g. "Priya Shah has an interview (L1) 11:00 AM – 12:00 PM
 * (Fri, 18 Dec)". `names` maps panel ids to names; the candidate is "The candidate" unless named.
 */
export function describeClashes(clashes: BusyTime[], names: Map<string, string>, candidateName?: string | null): string {
  return clashes.map(c => {
    const who = [...(c.candidate ? [candidateName || "The candidate"] : []), ...c.people.map(id => names.get(id) ?? "A panel member")];
    const what = c.kind === "interview" ? (c.round ? `an interview (${c.round})` : "an interview") : "a meeting";
    const list = who.length > 1 ? `${who.slice(0, -1).join(", ")} and ${who[who.length - 1]}` : who[0];
    return `${list} ${who.length > 1 ? "have" : "has"} ${what} ${time(c.start)} – ${time(c.end)} (${day.format(new Date(c.start))})`;
  }).join("; ");
}

export async function suggestInterviewSlots(client: SupabaseClient, orgId: string, panel: string[], candidateId: string | null, from: Date, now = new Date(), length = HOUR) {
  const start = new Date(Math.max(+from, +now));
  const end = new Date(+start + 14 * 86_400_000);
  const [busy, config] = await Promise.all([interviewBusyTimes(client, orgId, panel, candidateId, start, end), loadRecruitmentConfig(client, orgId)]);
  const slots: string[] = [];
  for (let at = Math.ceil(+start / (HOUR / 2)) * (HOUR / 2); at + length <= +end && slots.length < 8; at += HOUR / 2) {
    const date = new Date(at);
    const hour = new Date(at + 5.5 * HOUR).getUTCHours();
    const minute = new Date(at + 5.5 * HOUR).getUTCMinutes();
    if (!indiaWeekday(date) || config.outreach.holidays.includes(indiaDay(date)) || hour < 9 || hour > 18 || hour === 18 && minute > 0) continue;
    if (!busy.some(b => b.start < at + length && b.end > at)) slots.push(new Date(at + 5.5 * HOUR).toISOString().slice(0, 16));
  }
  return slots;
}

/** Owner 2026-12-09: a reschedule is never blocked by a clash; HR gets this warning and the move is saved. */
export async function interviewSlotWarning(client: SupabaseClient, orgId: string, panel: string[], candidateId: string | null, at: Date, exclude?: { interviewId: string; meetingId: string | null }, length = HOUR) {
  const busy = await interviewBusyTimes(client, orgId, panel, candidateId, at, new Date(+at + length), exclude);
  return busy.length ? "The candidate or a panel member may already have another booking around this time. The interview was moved anyway." : null;
}

/** The bookings that overlap [at, at + length). */
export async function interviewClashes(client: SupabaseClient, orgId: string, panel: string[], candidateId: string | null, at: Date, length = HOUR, exclude?: { interviewId: string; meetingId: string | null }) {
  return interviewBusyTimes(client, orgId, panel, candidateId, at, new Date(+at + length), exclude);
}

/**
 * Refuses a booking that overlaps another (409). Owner 2026-12-17: the message names who is busy and when, when the
 * caller passes `names` (and the candidate's name); a scheduler can still choose Book anyway (see scheduleInterview).
 */
export async function requireInterviewSlot(client: SupabaseClient, orgId: string, panel: string[], candidateId: string | null, at: Date, exclude?: { interviewId: string; meetingId: string | null },
  opts: { length?: number; names?: Map<string, string>; candidateName?: string | null } = {}) {
  const busy = await interviewClashes(client, orgId, panel, candidateId, at, opts.length ?? HOUR, exclude);
  if (!busy.length) return;
  if (opts.names) throw new CandidateActionError(409, `Clash: ${describeClashes(busy, opts.names, opts.candidateName)}. Pick a free time, or use Book anyway.`);
  throw new CandidateActionError(409, candidateId
    ? "The candidate or a panel member already has a booking at this time. Choose another slot."
    : "This interviewer already has a booking at this time.");
}
