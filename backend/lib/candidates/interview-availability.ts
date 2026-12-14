import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "./paged-rows";
import { CandidateActionError } from "./records";
import { loadRecruitmentConfig } from "./requisitions";
import { indiaDay, indiaWeekday } from "./workdays";

const HOUR = 3_600_000;
// shortcut: bookings without a planned duration occupy 60 minutes, add explicit durations when variable-length interviews are needed.
export async function interviewBusyTimes(client: SupabaseClient, orgId: string, panel: string[], candidateId: string | null, from: Date, to: Date, exclude?: { interviewId: string; meetingId: string | null }) {
  const interviews = await allRows<{ id: string; at: string; interviewer_ids: string[]; candidate_id: string }>((start, end) => client.from("recruitment_interviews")
    .select("id, at, interviewer_ids, candidate_id").eq("organization_id", orgId).eq("status", "scheduled")
    .gte("at", new Date(+from - HOUR).toISOString()).lt("at", to.toISOString()).order("id").range(start, end));
  const times = interviews.filter(i => i.id !== exclude?.interviewId && (i.candidate_id === candidateId || i.interviewer_ids.some(id => panel.includes(id))))
    .map(i => ({ start: +new Date(i.at), end: +new Date(i.at) + HOUR }));
  if (panel.length) {
    try {
      const meetings = await allRows<{ id: string; scheduled_for: string; attendee_ids: string[]; created_by: string; purpose: string | null }>((start, end) => client.from("meeting_notes")
        .select("id, scheduled_for, attendee_ids, created_by, purpose").eq("status", "scheduled")
        .gte("scheduled_for", new Date(+from - HOUR).toISOString()).lt("scheduled_for", to.toISOString()).order("id").range(start, end));
      // Recruitment's interview rows hold the current time, including reschedules.
      for (const m of meetings) if (m.purpose !== "interview" && m.id !== exclude?.meetingId && (panel.includes(m.created_by) || m.attendee_ids?.some(id => panel.includes(id)))) {
        times.push({ start: +new Date(m.scheduled_for), end: +new Date(m.scheduled_for) + HOUR });
      }
    } catch (error) {
      if (!["42P01", "42703", "PGRST205", "PGRST204"].includes((error as { code?: string }).code ?? "")) throw error;
      // shortcut: older installations have recruitment bookings only, apply the meeting scheduling migrations to include other meetings.
    }
  }
  return times;
}

export async function suggestInterviewSlots(client: SupabaseClient, orgId: string, panel: string[], candidateId: string | null, from: Date, now = new Date()) {
  const start = new Date(Math.max(+from, +now));
  const end = new Date(+start + 14 * 86_400_000);
  const [busy, config] = await Promise.all([interviewBusyTimes(client, orgId, panel, candidateId, start, end), loadRecruitmentConfig(client, orgId)]);
  const slots: string[] = [];
  for (let at = Math.ceil(+start / (HOUR / 2)) * (HOUR / 2); at + HOUR <= +end && slots.length < 8; at += HOUR / 2) {
    const date = new Date(at);
    const hour = new Date(at + 5.5 * HOUR).getUTCHours();
    const minute = new Date(at + 5.5 * HOUR).getUTCMinutes();
    if (!indiaWeekday(date) || config.outreach.holidays.includes(indiaDay(date)) || hour < 9 || hour > 18 || hour === 18 && minute > 0) continue;
    if (!busy.some(b => b.start < at + HOUR && b.end > at)) slots.push(new Date(at + 5.5 * HOUR).toISOString().slice(0, 16));
  }
  return slots;
}

/** Owner 2026-12-09: a reschedule is never blocked by a clash; HR gets this warning and the move is saved. */
export async function interviewSlotWarning(client: SupabaseClient, orgId: string, panel: string[], candidateId: string | null, at: Date, exclude?: { interviewId: string; meetingId: string | null }) {
  const busy = await interviewBusyTimes(client, orgId, panel, candidateId, at, new Date(+at + HOUR), exclude);
  return busy.some(b => b.start < +at + HOUR && b.end > +at)
    ? "The candidate or a panel member may already have another booking around this time. The interview was moved anyway." : null;
}

export async function requireInterviewSlot(client: SupabaseClient, orgId: string, panel: string[], candidateId: string | null, at: Date, exclude?: { interviewId: string; meetingId: string | null }) {
  const busy = await interviewBusyTimes(client, orgId, panel, candidateId, at, new Date(+at + HOUR), exclude);
  if (busy.some(b => b.start < +at + HOUR && b.end > +at)) throw new CandidateActionError(409, candidateId
    ? "The candidate or a panel member already has a booking at this time. Choose another slot."
    : "This interviewer already has a booking at this time.");
}
