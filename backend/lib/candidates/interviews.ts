import {leadershipCopy} from './leadership-copy';
import {emailSchema,whatsappSchema,validWhatsApp} from './leadership-template';
import {leadership} from './leadership';
import {logDelivery} from './hr-routing';
import { messageEditsSchema } from "./message-edits";
import { positionDesignation } from "./position-designation";
import { channelEnabled } from "./hrms-notifications";
import { workflowEmail, type EmailSettings } from './workflow-email';
import { candidateFlowMessage,interviewCalendar } from "./flow-message";
/**
 * Interviews (owner 2026-11-19; HRMS meeting: "FMS meeting integration … generate meeting links directly within the
 * platform, with interviews recorded and auto-transcribed natively", "both physical and online meeting scheduling in
 * one flow", "invites should also be sent to the respective hiring managers"; migration 20261119000002).
 *
 * "Schedule interview" on a candidate in a position (owner 2026-11-19: online or in person, no hybrid):
 *   online    : makes the Meeting Assistant's online meeting (HR space, one link for everyone: the interviewers picked
 *               go straight in, the candidate waits to be let in; recorded in a team member's browser and written up
 *               as notes, tasks not looked for). HR joins it from the candidate's Interviews tab.
 *   in person : no call; the venue is in the invite. "Record interview" in the Interviews tab makes a recording (the
 *               Meeting Assistant's phone/laptop recorder) when the interview starts (startInterviewRecording).
 * Owner 2026-11-19: "it must be within the recruitment tab": these meetings are marked purpose "interview" and are not
 * listed in the Meeting Assistant.
 * The interview is a history entry under the position (`remark`, meta.kind "interview", as since 2026-11-17), with the
 * meeting it made. Optionally the person is moved to a stage. Then, only when HR ticked them, the invites: the
 * candidate on WhatsApp (Meta template candidate_interview_invite_v1, recorded in candidate_outreach) and by email,
 * and each interviewer by email (the same link). Scheduling is HR's click; nothing is sent on its own. A blacklisted
 * person is never messaged. A send that fails never undoes the interview: the form says what went and what did not.
 *
 * The notes of the call are shown on the candidate (listInterviews reads the meeting's summary).
 * Everything that reaches the outside (the meeting, WhatsApp, email) is passed in `deps`, so tests use fakes.
 */
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describeClashes, interviewClashes, requireInterviewSlot } from "./interview-availability";
import { positionWorkflow } from "./pipeline-workflow-store";
import { stepFor, workflowInterviewRounds } from "./pipeline-workflow";
import { interviewRoundKey, interviewRoundOptions } from "./stage-list";
import { canContactCandidate, canUseCandidate, candidateConsent } from "./candidate-consent";
import { z } from "zod";

import { assertInPosition, listActions, loadBlacklist, recordAction, REMARK_MAX, type Actor } from "./actions";
import { markContacted } from "./audit";
import { parsePhone } from "./normalize";
import { campaignFor, maskPhone, withinSendingHours } from "./outreach";
import { moveMember } from "./positions";
import { defaultFlowDeps, fileInterview, instantToIst, getScorecard, interviewExtras, scorecardLinks, type FlowDeps } from "./hiring";
import { loadInterviewAnalyses } from "./interview-analysis";
import { listMemberships } from './positions';
import { interviewPageUrl, newInterviewToken } from "./interview-page";
import { type PlaceholderValues } from "./outreach-settings";
import { loadRecruitmentConfig } from "./requisitions";
import { directoryInterviewers } from "./interviewer-directory";
import { CandidateActionError, getRecord } from "./records";
import { INTERVIEW_MODES, type Interview, type InterviewMode, type InterviewSend } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const INTERVIEWS_MIGRATION_MESSAGE = "The WhatsApp invite needs a database update first: run 20261119000002_recruitment_interviews.sql in Supabase.";

export interface InterviewDeps {
  /** Makes the meeting (MeetingService.create in the HR space): the video call, or a recording that starts now. Throws a sentence the form can show. */
  createMeeting: (userId: string, input: { title: string; attendeeIds: string[]; extraNames: string[]; kind: "online" | "room"; scheduledFor?: string; confidential?: boolean }) => Promise<{ id: string; joinPath: string | null }>;
  sendWhatsApp: (o: { phone: string; campaignName: string; templateParams: string[]; userName?: string }) => Promise<{ success: boolean; error?: string; providerReference?: string }>;
  sendEmail: (to: string, subject: string, html: string,attachments?:{filename:string;content:Buffer;contentType?:string}[]) => Promise<void>;
  /** Where the app is ("https://…"), for the link in the messages. */
  appUrl: string;
  now?: () => Date;
  /** Owner 2026-11-21: each interviewer's one-time scorecard link (hiring.ts); none when absent. */
  scorecardLink?: FlowDeps["scorecardLink"];

}

export function defaultInterviewDeps(appUrl: string, mailOrgId?: string): InterviewDeps {
  return {
    async createMeeting(userId, input) {
      const { MeetingService, MeetingError } = await import("@/task-manager/meetings/MeetingService");
      try {
        return await MeetingService.create(userId, { ...input, findTasks: true, purpose: "interview" }, "hr", mailOrgId);
      } catch (error) {
        if (error instanceof MeetingError) throw new CandidateActionError(error.status >= 500 ? 503 : 400, error.message);
        throw error;
      }
    },
    async sendWhatsApp(o) {
      const { AiSensyService } = await import("@/backend/services/AiSensyService");
      return AiSensyService.sendTemplate(o);
    },
    async sendEmail(to, subject, html,attachments) {
      if(mailOrgId)return defaultFlowDeps(mailOrgId).sendEmail(to,subject,html,attachments?.map(a=>({...a,contentType:a.contentType??"application/octet-stream"})));
      const { EmailService } = await import("@/backend/services/EmailService");
      await EmailService.sendEmail({ to, subject, html,attachments });
    },
    appUrl: (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || appUrl).replace(/\/$/, ""),
    scorecardLink: defaultFlowDeps(mailOrgId, appUrl).scorecardLink,

  };
}

const Input = z.object({
  leadershipOptions:z.object({extraIds:z.array(z.uuid()).max(100),email:emailSchema.optional(),whatsapp:whatsappSchema.optional()}).optional(),
  leadershipIds:z.array(z.uuid()).max(100).optional(),
  edits: messageEditsSchema.optional(),
  applicationId: z.string().regex(UUID, "Pick the candidate."),
  positionId: z.string().regex(UUID, "Pick the position."),
  round: z.string().trim().min(1, "Say which round, e.g. L1.").max(60, "Keep the round under 60 characters."),
  /** India time from the form: "2026-11-21T11:00". */
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Pick the date and time of the interview."),
  /** Owner 2026-12-17: the planned length in minutes (5 min to 8 h). Only the plan: nothing closes the call at the end. */
  durationMinutes: z.number().int().min(5, "An interview is at least 5 minutes.").max(480, "An interview is at most 8 hours.").default(60),
  /** Owner 2026-12-17: book even though someone is busy then; the clash is noted in the history. */
  bookAnyway: z.boolean().default(false),
  mode: z.enum(INTERVIEW_MODES),
  venue: z.string().trim().max(200).optional(),
  interviewerIds: z.array(z.string().regex(UUID)).max(10, "Up to 10 interviewers.").default([]),
  note: z.string().trim().max(REMARK_MAX).optional(),
  /** A stage to move the person to as well (optional). */
  moveTo: z.string().max(40).optional(),
  notify: z.object({ whatsapp: z.boolean().default(false), email: z.boolean().default(false), interviewers: z.boolean().default(false), panelWhatsApp:z.boolean().optional() }).default({ whatsapp: false, email: false, interviewers: false }),
});

export { istLabel, istInstant } from './interview-invite';
import { istLabel, istInstant, inviteSettings, candidateInvite } from './interview-invite';

const esc = (s: string | null | undefined) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const firstName = (name: string) => name.trim().split(/\s+/)[0] || "there";
/** A WhatsApp template parameter is one line. */
const param = (s: string) => s.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();

function emailHtml(heading: string, rows: [string, string][], link: string | null, footer: string, scorecard: string | null = null): string {
  const table = rows.map(([k, v]) => `<tr><td style="padding:4px 14px 4px 0;color:#64748b;vertical-align:top">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`).join("");
  const button = link ? `<p style="margin:18px 0"><a href="${esc(link)}" style="background:#4f46e5;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Join the video call</a></p><p style="font-size:12px;color:#64748b">Or open: ${esc(link)}</p>` : "";
  // Owner 2026-11-21: the interviewer's own scorecard, from the phone, without a login.
  const card = scorecard ? `<p style="margin:18px 0"><a href="${esc(scorecard)}" style="background:#0f766e;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Fill your scorecard after the interview</a></p>` : "";
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#0f172a"><p style="font-size:16px;font-weight:600">${esc(heading)}</p><table style="border-collapse:collapse;font-size:14px">${table}</table>${button}${card}<p style="font-size:12px;color:#64748b;margin-top:18px">${esc(footer)}</p></div>`;
}

/**
 * Schedules one interview. Returns it, and what was sent. Throws (and makes nothing) when the form is incomplete, the
 * person is not in the position, or the video call cannot be made.
 */
export async function scheduleInterview(client: SupabaseClient, orgId: string, by: Actor, body: unknown, deps: InterviewDeps): Promise<{ interview: Interview; sent: InterviewSend[]; screeningNoteMissing: boolean }> {
  const parsed = Input.safeParse(body ?? {});
  if (!parsed.success) throw new CandidateActionError(400, parsed.error.issues[0]?.message ?? "Check the form.");
  const input = parsed.data;
  const now = deps.now?.() ?? new Date();
  const when = istInstant(input.at);
  if (!Number.isFinite(when.getTime())) throw new CandidateActionError(400, "Pick a real date and time.");
  if (when.getTime() < now.getTime() - 10 * 60_000) throw new CandidateActionError(400, "The interview time is in the past.");
  if (when.getTime() > now.getTime() + 366 * 86_400_000) throw new CandidateActionError(400, "The interview is more than a year away.");
  const online = input.mode === "online";
  const venue = input.venue || null;

  const record = await getRecord(client, orgId, input.applicationId);
  if (!canUseCandidate(await candidateConsent(client, orgId, record.candidateId))) throw new CandidateActionError(409, "This candidate is unavailable for scheduling an interview.");
  const positionId = await assertInPosition(client, orgId, record.candidateId, input.positionId);
  const { data: member, error: memberError } = await client.from("candidate_position_members").select("id,screening_completed_at")
    .eq("organization_id", orgId).eq("position_id", positionId).eq("candidate_id", record.candidateId).is("deleted_at", null).maybeSingle();
  if (memberError || !member) throw new CandidateActionError(409, "Couldn't confirm the candidate's position. Refresh and try again.");
  const workflow=await positionWorkflow(client,orgId,positionId);
  if ((!workflow || stepFor(workflow.steps,'screening_pending') || stepFor(workflow.steps,'screening')) && !member.screening_completed_at) throw new CandidateActionError(409,"Mark screening complete in Calls before scheduling an interview.");
  const { data: pos, error: posErr } = await client.from("candidate_positions").select("title, designation, department, interview_rounds").eq("organization_id", orgId).eq("id", positionId).is("deleted_at", null).maybeSingle();
  if (posErr) throw new CandidateActionError(500, "Couldn't load the position. Please try again.");
  if (!pos) throw new CandidateActionError(400, "That position no longer exists.");
  const rounds=workflow?workflowInterviewRounds(workflow.steps):pos.interview_rounds?.length?interviewRoundOptions(pos.interview_rounds):null;
  if (rounds && !rounds.some(round => interviewRoundKey(round) === interviewRoundKey(input.round))) throw new CandidateActionError(400, "Choose a round from this role's interview plan.");
  if(input.leadershipIds?.length){
    const audience=await leadership(client,orgId,pos.department,input.leadershipOptions?.extraIds);
    if(new Set(input.leadershipIds).size!==input.leadershipIds.length || input.leadershipIds.some(id=>!audience.some(p=>p.id===id)))throw new CandidateActionError(409,'Interview recipients changed. Reopen scheduling and review the names.');
  }
  const role = (pos as { title: string }).title;

  const ids = [...new Set(input.interviewerIds.map(id => id.toLowerCase()))];
  const eligible = ids.length ? await directoryInterviewers(client, orgId, ids) : [];
  const interviewers = ids.map(id => {
    const person = eligible.find(p => p.id === id);
    if (!person) throw new CandidateActionError(409, "An interviewer is unavailable. Refresh the Employee Directory list and select them again.");
    return person;
  });
  // Owner 2026-12-17: the hiring manager is no longer invited separately when outside the panel (removed from the form).
  const length = input.durationMinutes * 60_000;
  if(input.leadershipIds?.length && input.leadershipOptions?.whatsapp) {
    const copy = leadershipCopy('Scheduled', record.fullName, role, pos.department, input.round, input.at, interviewers.map(p=>p.name).join(', '), input.mode, venue);
    if (!validWhatsApp(copy,input.leadershipOptions.whatsapp))
      throw new CandidateActionError(400,'Shorten the leadership WhatsApp message before scheduling.');
  }
  const panelNames = new Map(interviewers.map(p => [p.id, p.name]));
  // Owner 2026-12-17: a clash names who is busy and when; "Book anyway" books regardless and notes it in the history.
  const clashes = await interviewClashes(client, orgId, interviewers.map(p => p.id), record.candidateId, when, length);
  if (clashes.length && !input.bookAnyway) {
    throw new CandidateActionError(409, `Clash: ${describeClashes(clashes, panelNames, record.fullName)}. Pick a free time, or use Book anyway.`);
  }
  const overridden = clashes.length ? `Booked anyway over a clash: ${describeClashes(clashes, panelNames, record.fullName)}.` : null;

  let meeting: { id: string; joinPath: string | null } | null = null;
  if (online) {
    meeting = await deps.createMeeting(by.id, {
      title: `Interview: ${record.fullName} · ${input.round} · ${role}`.slice(0, 150),
      attendeeIds: interviewers.filter(p => !p.guest).map(p => p.id),
      extraNames: [record.fullName, ...interviewers.filter(p => p.guest).map(p => p.name)],
      kind: "online",
      scheduledFor: when.toISOString(),
    });
  }
  const joinUrl = meeting?.joinPath ? `${deps.appUrl}${meeting.joinPath}` : null;
  const interviewId = randomUUID();
  const names = interviewers.map((p) => p.name).join(", ") || null;
  // Owner 2026-11-24: the interview's own page (the job, the company, the guidelines, how to join, Yes / No).
  const publicToken = newInterviewToken();

  await recordAction(client, orgId, by, {
    candidateId: record.candidateId, applicationId: record.id, positionId, action: "remark",
    toValue: "Interview scheduled", remark: [input.note, overridden].filter(Boolean).join("\n") || null,
    meta: {
      kind: "interview", interviewId, at: input.at, durationMinutes: input.durationMinutes, mode: input.mode, round: input.round, venue,
      ...(overridden ? { clashOverride: overridden } : {}),
      interviewer: names, interviewerIds: interviewers.map((p) => p.id), meetingId: meeting?.id ?? null, joinPath: meeting?.joinPath ?? null,
    },
  });
  // Owner 2026-11-21 (migration 20261121000003): the interview is filed for its follow-up, with a scorecard per interviewer.
  const cards = await fileInterview(client, orgId, by, {
    id: interviewId, candidateId: record.candidateId, applicationId: record.id, positionId, round: input.round, atLocal: input.at, durationMinutes: input.durationMinutes, mode: input.mode, venue,
    leadershipOptions:input.leadershipIds?.length ? input.leadershipOptions : undefined,
    interviewers, joinPath: meeting?.joinPath ?? null, publicToken, leadershipIds:input.leadershipIds,
  });
  // The page exists only once the interview was filed with its token (migration 20261124000003).
  const { data: filed } = await client.from("recruitment_interviews").select("public_token").eq("id", interviewId).maybeSingle();
  const pageUrl = (filed as { public_token?: string | null } | null)?.public_token ? interviewPageUrl(publicToken, deps.appUrl) : null;
  const settings = (await loadRecruitmentConfig(client, orgId)).outreach;
  const cardLinks = cards.size && deps.scorecardLink
    ? await scorecardLinks(client, orgId, { sendEmail: deps.sendEmail, scorecardLink: deps.scorecardLink, appUrl: deps.appUrl }, interviewId, cards,
      { candidate: record.fullName, role, round: input.round, when: istLabel(input.at), designation: record.currentDesignation ?? null }, new Map(interviewers.map((p) => [p.id, p.name])), when, interviewers.filter(p => p.guest).map(p => p.id))
    : new Map<string, string>();
  if (input.moveTo) await moveMember(client, orgId, by, positionId, member.id, input.moveTo, null);

  // The invites, only those HR ticked.
  const deliveries: Array<InterviewSend | Promise<InterviewSend>> = [];
  const label = istLabel(input.at);
  const [blacklist, contactable] = await Promise.all([
    loadBlacklist(client, orgId, record.candidateId), canContactCandidate(client, orgId, record.candidateId),
  ]);
  const blacklisted = Boolean(blacklist) || !contactable;
  const invite = candidateInvite(inviteSettings(settings, by.name), record.fullName, role, input.round, input.at, online, venue, pageUrl, joinUrl);
  const where = invite.where;

  if (input.notify.whatsapp && channelEnabled(settings,"interview_invite","whatsapp")) {
    const message = { campaign: invite.campaign ?? campaignFor("interview_invite"), params: invite.params };
    deliveries.push(inviteOnWhatsApp(client, orgId, by, deps, { record, positionId, role, interviewId, round: input.round, where, blacklisted, now, ...message }));
  }
  if (input.notify.email) {
    if (blacklisted) deliveries.push({ to: "candidate", channel: "email", name: record.fullName, ok: false, note: "This person is blacklisted. No message goes to them." });
    else if (!record.email) deliveries.push({ to: "candidate", channel: "email", name: record.fullName, ok: false, note: "No email address on record." });
    else {
      deliveries.push(candidateFlowMessage(client,orgId,{sendEmail:deps.sendEmail},'interview_invite',record.candidateId,invite.values,[interviewCalendar(interviewId,new Date(`${input.at}:00+05:30`).toISOString(),`Interview: ${role}`,where)],by,input.edits).then(count=>({to:'candidate' as const,channel:'email' as const,name:record.fullName,ok:count>0,note:count?null:'The email was not sent. Check the template and candidate contact details.'})));
    }
  }
  const inviteStaff = async (p: {name:string;phone:string|null}, to:InterviewSend["to"]):Promise<InterviewSend> => {
    const event = 'panel_invite';
    const destination = parsePhone(p.phone ?? '').key;
    const base = {to, name:p.name, channel:'whatsapp' as const};
    if (!destination || !channelEnabled(settings,event,'whatsapp')) return {...base,ok:false,note:destination ? 'WhatsApp disabled in HR Configs.' : 'No valid mobile number.'};
    try {
      const result = await deps.sendWhatsApp({phone:'91'+destination,userName:p.name,campaignName:process.env.AISENSY_STAFF_INTERVIEW_INVITE_CAMPAIGN || 'hr_staff_interview_invite_v1',
        templateParams:[p.name,record.fullName,role,input.round,label,joinUrl || venue || 'In person'].map(param)});
      return {...base,ok:result.success,note:result.error ?? null};
    } catch { return {...base,ok:false,note:'Could not confirm WhatsApp delivery.'}; }
  };
  if(input.notify.panelWhatsApp) for(const p of interviewers) deliveries.push(inviteStaff(p,'interviewer'));
  if (input.notify.interviewers) {
    const about = [record.currentDesignation, record.currentOrganization].filter(Boolean).join(" at ");
    for (const p of interviewers) {
      const email = p.email;
      if (!email) { deliveries.push({ to: "interviewer", channel: "email", name: p.name, ok: false, note: "No email address. Use Copy scorecard link to share the form." }); continue; }
      const html = emailHtml(`Interview: ${record.fullName} for ${role}`,
        [["Round", input.round], ["When", label], ["How", online ? "Video call" : "In person"],
          ...(venue && !online ? [["Where", venue] as [string, string]] : []), ...(about ? [["Candidate", about] as [string, string]] : []), ...(names ? [["Interviewers", names] as [string, string]] : []),
          ...(input.note ? [["Note", input.note] as [string, string]] : []), ["Scheduled by", by.name ?? "HR"]],
        joinUrl, p.guest ? "Anyone with the scorecard link can submit feedback once. For a video interview, a host will admit you to the call."
          : online ? "Join the call with your login. A panel member can admit the candidate." : "The interview notes appear on the candidate's profile.", cardLinks.get(p.id) ?? null);
      deliveries.push(tryEmail(settings, deps, { candidate_name: record.fullName, role, round: input.round, interview_time: label }, email, `Interview: ${record.fullName} · ${input.round} · ${label}`, html, { to: "interviewer", name: p.name },[interviewCalendar(interviewId,new Date(`${input.at}:00+05:30`).toISOString(),`Interview: ${role}`,where)]));
    }
  }

  const [sent, interviews] = await Promise.all([
    Promise.all(deliveries), listInterviews(client, orgId, record.candidateId, deps.appUrl),
  ]);
  await Promise.all(sent.filter(m=>m.to!=='candidate').map(m=>logDelivery(client,orgId,record.candidateId,m.channel,m.name,'Interview invitation · '+input.round,m.ok,positionId)));
  const [legacyInterview] = interviews.filter(i => i.meetingId === (meeting?.id ?? null) && i.at === input.at);
  return { interview: interviews.find(i => i.followUpId === interviewId) ?? legacyInterview, sent, screeningNoteMissing: false };
}

export async function interviewPanelPeople(client: SupabaseClient, orgId: string, includeInactive = false, canReactivate = false) {
  return (await directoryInterviewers(client, orgId, undefined, includeInactive)).map(p => ({
    id: p.id, name: p.name, department: p.department, guest: p.guest, hasOrgRole: !!p.role,
    ...(!p.available && p.role ? { inactiveRole: p.role } : {}),
    ...(!p.available && (!canReactivate || !p.role) ? { accessBlocked: true } : {}),
  }));
}

export async function inviteInterviewInterviewer(client: SupabaseClient, orgId: string, by: Actor, id: string,
  recipient: { interviewerId: unknown } | { scorecardId: string }, deps: InterviewDeps): Promise<InterviewSend> {
  const card = "scorecardId" in recipient ? await getScorecard(client, recipient.scorecardId) : null;
  if (card && (card.organizationId !== orgId || card.interviewId !== id)) throw new CandidateActionError(404, "Scorecard not found.");
  const requested = "interviewerId" in recipient ? recipient.interviewerId : card?.panelUserId ?? card?.panelProfileId;
  if (typeof requested !== "string" || !UUID.test(requested)) throw new CandidateActionError(400, "Choose an interviewer.");
  const interviewerId = requested.toLowerCase();

  const { data: row, error } = await client.from("recruitment_interviews")
    .select("candidate_id, application_id, position_id, round, at, at_local, mode, venue, join_path, status, interviewer_ids")
    .eq("organization_id", orgId).eq("id", id).maybeSingle();
  if (error) throw error;
  if (!row) throw new CandidateActionError(404, "That interview is no longer there.");
  if (row.status !== "scheduled") throw new CandidateActionError(409, "Only scheduled interviews can send an interviewer invite.");
  const assigned = row.interviewer_ids.includes(interviewerId);
  if (!card && assigned) throw new CandidateActionError(409, "This interviewer is already assigned.");
  if (card && (!assigned || card.submittedAt)) throw new CandidateActionError(409, "This interviewer no longer has a pending scorecard.");
  if (!row.application_id || !canUseCandidate(await candidateConsent(client, orgId, row.candidate_id))) {
    throw new CandidateActionError(409, "This candidate is unavailable for an interview invite.");
  }

  const [people, record, position, original] = await Promise.all([
    directoryInterviewers(client, orgId, [interviewerId]),
    getRecord(client, orgId, row.application_id),
    client.from("candidate_positions").select("title, designation, department").eq("organization_id", orgId).eq("id", row.position_id).maybeSingle(),
    client.from("candidate_actions").select("remark, meta, created_by_name").eq("organization_id", orgId).eq("candidate_id", row.candidate_id)
      .contains("meta", { kind: "interview", interviewId: id }).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (position.error || original.error) throw position.error ?? original.error;
  if (record.deletedAt) throw new CandidateActionError(409, "This candidate record is archived.");
  const person = people.find(p => p.id === interviewerId);
  if (!person) throw new CandidateActionError(400, "Choose an active interviewer in this organization.");
  const email = person.email?.trim();
  if (!deps.scorecardLink) throw new CandidateActionError(503, "Scorecard links are unavailable. Please try again.");

  const online = row.mode === "online";
  const joinUrl = online && row.join_path ? `${deps.appUrl}${row.join_path}` : null;
  if (online && !joinUrl) throw new CandidateActionError(409, "This interview has no video call link.");
  const when = new Date(row.at);
  let cardId = card?.id;
  if (!cardId) {
    await requireInterviewSlot(client, orgId, [interviewerId], null, when, { interviewId: id, meetingId: original.data?.meta?.meetingId ?? null });
    const added = await client.rpc("recruitment_add_interviewer", {
      p_org: orgId, p_interview: id, p_at: when.toISOString(), p_interviewer: interviewerId, p_name: person.name, p_actor: by.id, p_actor_name: by.name,
    });
    if (["42883", "PGRST202"].includes(added.error?.code ?? "")) throw new CandidateActionError(503, "Adding interviewers requires database migration 20261130000002.");
    if (added.error?.code === "PT409") throw new CandidateActionError(409, added.error.message);
    if (added.error) throw added.error;
    cardId = added.data as string;
  }

  const who = { to: "interviewer" as const, name: person.name };
  if (!email) return { ...who, channel: "email", ok: false, note: "No directory email. Use Copy scorecard link to share the scorecard." };
  const role = positionDesignation(position.data) ?? "the role";
  const label = istLabel(row.at_local);
  const round = row.round ?? "Interview";
  let scorecard: string | undefined;
  try {
    scorecard = (await scorecardLinks(client, orgId, { ...deps, scorecardLink: deps.scorecardLink }, id,
      new Map([[interviewerId, cardId]]), { candidate: record.fullName, role, round, when: label, designation: record.currentDesignation },
      new Map([[interviewerId, person.name]]), new Date(Math.max(+when, +(deps.now?.() ?? new Date()))), person.guest ? [person.id] : [])).get(interviewerId);
  } catch (error) {
    console.error("[candidates] interview scorecard link failed", error);
  }
  if (!scorecard) return { ...who, channel: "email", ok: false, note: "The personal scorecard link could not be created. Retry the invite." };
  const where = row.venue ?? "Our office";
  const html = emailHtml(`Interview: ${record.fullName} for ${role}`,
    [["Round", round], ["When", label], ["How", online ? "Video call" : "In person"],
      ...(online ? [] : [["Where", where] as [string, string]]),
      ...(original.data?.remark ? [["Note", original.data.remark] as [string, string]] : []),
      ["Scheduled by", original.data?.created_by_name ?? "HR"]],
    joinUrl, "This is your personal invitation and scorecard link.", scorecard);
  const { outreach } = await loadRecruitmentConfig(client, orgId);
  const result=await tryEmail(outreach, deps, { candidate_name: record.fullName, role, round, interview_time: label }, email, `Interview: ${record.fullName} · ${round} · ${label}`, html, who,
    [interviewCalendar(id, when.toISOString(), `Interview: ${role}`, joinUrl ?? where)]);
  await logDelivery(client,orgId,record.candidateId,'email',person.name,'Interviewer invitation · '+round,result.ok,row.position_id);
  return result;
}

async function tryEmail(settings: EmailSettings, deps: InterviewDeps, values: PlaceholderValues, to: string, subject: string, html: string, who: { to: InterviewSend["to"]; name: string },attachments?:{filename:string;content:Buffer;contentType?:string}[]): Promise<InterviewSend> {
  try {
    if (!channelEnabled(settings,who.to === 'manager' ? 'stakeholder_update' : 'panel_invite','email')) return {...who,channel:'email',ok:false,note:'Panel invites are disabled in HR Configs.'};
    const mail = workflowEmail(settings, 'panel_invite', subject, html, { url: `${deps.appUrl}/recruitment?view=interviews`, label: 'Open interviews' }, { ...values, reviewer_name: who.name });
    await deps.sendEmail(to, mail.subject, mail.html, attachments);
    return { ...who, channel: "email", ok: true, note: null };
  } catch (error) {
    console.error("[candidates] interview email failed", error);
    return { ...who, channel: "email", ok: false, note: "The email could not be sent." };
  }
}

/** The candidate's WhatsApp invite: the same checks and record as the other candidate messages (outreach.ts). */
async function inviteOnWhatsApp(client: SupabaseClient, orgId: string, by: Actor, deps: InterviewDeps, a: {
  record: { id: string; candidateId: string; fullName: string; phone: string | null }; positionId: string; role: string; interviewId: string; round: string; where: string; blacklisted: boolean; now: Date;
  /** The template and its parameters (HR's invite template, or the older fixed one). */
  campaign: string; params: string[];
}): Promise<InterviewSend> {
  const out = (ok: boolean, note: string | null): InterviewSend => ({ to: "candidate", channel: "whatsapp", name: a.record.fullName, ok, note });
  if (a.blacklisted) return out(false, "This person is blacklisted. No message goes to them.");
  const phone = a.record.phone ? parsePhone(a.record.phone).key : null;
  if (!phone) return out(false, "No valid Indian mobile number on record.");
  // The invite is recorded with its interview: refuse before sending when that column is not there yet.
  const probe = await client.from("candidate_outreach").select("interview_id").limit(1);
  if (probe.error) return out(false, INTERVIEWS_MIGRATION_MESSAGE);

  const campaign = a.campaign;
  const destination = `91${phone}`;
  // Claim before sending (as outreach.ts does): the row goes in first, so the unique index stops a second invite for
  // the same interview before it leaves, and no invite is ever sent without its record.
  const { data: saved, error: claimError } = await client.from("candidate_outreach").insert({
    organization_id: orgId, candidate_id: a.record.candidateId, application_id: a.record.id, position_id: a.positionId,
    kind: "interview_invite", channel: "whatsapp", phone: destination, campaign, role_title: a.role, interview_id: a.interviewId,
    message: param(a.where), status: "sent", error: null, provider_message_id: null, created_by: by.id, created_by_name: by.name,
  }).select("id").single();
  if (claimError) {
    if ((claimError as { code?: string }).code === "23505") return out(false, "The WhatsApp invite for this interview was already sent.");
    console.error("[candidates] interview invite: could not record it, so it was not sent", claimError);
    return out(false, "The invite could not be recorded, so it was not sent. Try again.");
  }
  const outreachId = (saved as { id: string }).id;

  let result: { success: boolean; error?: string; providerReference?: string };
  try {
    result = await deps.sendWhatsApp({
      phone: destination, campaignName: campaign, userName: a.record.fullName, templateParams: a.params,
    });
  } catch (sendError) {
    result = { success: false, error: sendError instanceof Error ? sendError.message : "WhatsApp send failed" };
  }
  const { error } = await client.from("candidate_outreach").update(result.success
    ? { provider_message_id: result.providerReference ?? null }
    : { status: "failed", error: (result.error ?? "WhatsApp did not accept the message").slice(0, 500) },
  ).eq("organization_id", orgId).eq("id", outreachId);
  if (error) console.error("[candidates] interview invite: the send result was not recorded", error);
  if (!result.success) return out(false, `WhatsApp did not accept the message: ${(result.error ?? "unknown error").slice(0, 200)}`);
  await markContacted(client, orgId, a.record.candidateId);
  await recordAction(client, orgId, by, {
    candidateId: a.record.candidateId, applicationId: a.record.id, positionId: a.positionId, action: "outreach_sent",
    toValue: `Interview invite: ${a.round}`,
    meta: { kind: "interview_invite", channel: "whatsapp", campaign, position: a.role, phone: maskPhone(phone), outreachId, interviewId: a.interviewId },
  });
  return out(true, withinSendingHours(a.now) ? null : "Sent outside 9 am – 7 pm IST.");
}

/** The interviews scheduled for a person, newest first, each with its meeting's notes once they are written. */
export async function listInterviews(client: SupabaseClient, orgId: string, candidateId: string, appUrl: string): Promise<Interview[]> {
  const all = await listActions(client, orgId, candidateId);
  const actions = all.filter((a) => a.action === "remark" && a.meta.kind === "interview");
  // An in-person interview's recording (startInterviewRecording): the latest one per interview (the list is newest first).
  const recordingOf = new Map<string, string>();
  for (const a of all) {
    if (a.action === "remark" && a.meta.kind === "interview_recording" && typeof a.meta.entryId === "string" && typeof a.meta.meetingId === "string" && !recordingOf.has(a.meta.entryId)) {
      recordingOf.set(a.meta.entryId, a.meta.meetingId);
    }
  }
  const meetingOf = (a: (typeof actions)[number]): string | null => (typeof a.meta.meetingId === "string" && a.meta.meetingId ? a.meta.meetingId : recordingOf.get(a.id) ?? null);
  const meetingIds = [...new Set(actions.map(meetingOf).filter((id): id is string => typeof id === "string" && UUID.test(id)))];
  const positionIds = [...new Set(actions.map((a) => a.positionId).filter((id): id is string => !!id))];
  const [meetings, positions, analyses] = await Promise.all([
    meetingIds.length ? client.from("meeting_notes").select("id, status, summary").in("id", meetingIds) : Promise.resolve({ data: [], error: null }),
    positionIds.length ? client.from("candidate_positions").select("id, title").eq("organization_id", orgId).in("id", positionIds) : Promise.resolve({ data: [], error: null }),
    loadInterviewAnalyses(client, orgId, candidateId, meetingIds),
  ]);
  const byMeeting = new Map(((meetings.data ?? []) as { id: string; status: string; summary: { summary?: string; decisions?: string[]; openQuestions?: string[] } | null }[]).map((m) => [m.id, m]));
  const titles = new Map(((positions.data ?? []) as { id: string; title: string }[]).map((p) => [p.id, p.title]));
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  // Owner 2026-11-21: each interview's status and scorecards (filed under its interviewId; none before the migration).
  const extras = await interviewExtras(client, orgId, actions.map((a) => a.meta.interviewId).filter((id): id is string => typeof id === "string" && UUID.test(id)));
  // The latest reschedule, if any, gives the time.
  const movedTo = new Map<string, string>();
  for (const x of all) if (x.action === "remark" && x.meta.kind === "interview_rescheduled" && typeof x.meta.interviewId === "string" && typeof x.meta.at === "string" && !movedTo.has(x.meta.interviewId)) movedTo.set(x.meta.interviewId, x.meta.at);
  const interviews: Interview[] = actions.map((a) => {
    const extra = typeof a.meta.interviewId === "string" ? extras.get(a.meta.interviewId) : undefined;
    const meetingId = meetingOf(a);
    const m = meetingId ? byMeeting.get(meetingId) : undefined;
    const joinPath = text(a.meta.joinPath);
    return {
      id: a.id,
      positionId: a.positionId,
      positionTitle: a.positionId ? titles.get(a.positionId) ?? null : null,
      round: text(a.meta.round),
      at: (typeof a.meta.interviewId === "string" ? movedTo.get(a.meta.interviewId) : undefined) ?? text(a.meta.at) ?? "",
      followUpId: typeof a.meta.interviewId === "string" && extra ? a.meta.interviewId : null,
      status: extra?.status ?? "scheduled",
      statusReason: extra?.statusReason ?? null,
      scorecards: extra?.scorecards ?? [],
      rsvp: extra?.rsvp ?? null,
      rsvpNote: extra?.rsvpNote ?? null,
      mode: text(a.meta.mode),
      venue: text(a.meta.venue),
      interviewers: extra?.interviewers ?? text(a.meta.interviewer),
      interviewerIds: extra?.interviewerIds,
      note: a.remark,
      meetingId,
      joinUrl: joinPath ? `${appUrl.replace(/\/$/, "")}${joinPath}` : null,
      meeting: m ? {
        status: m.status,
        summary: m.status === "ready" && m.summary ? { summary: m.summary.summary ?? "", decisions: m.summary.decisions ?? [], openQuestions: m.summary.openQuestions ?? [] } : null,
      } : meetingId ? { status: "deleted", summary: null } : null,
      ...(meetingId && analyses.has(meetingId) ? { analysis: analyses.get(meetingId) ?? null } : {}),
      byName: a.byName,
      createdAt: a.at,
    };
  });
  const memberships = await listMemberships(client, orgId, candidateId);
  if (memberships.length) {
    const positions = new Map(memberships.map(({ member, position }) => [member.id, position]));
    const { data, error } = await client.from('recruitment_candidate_approvals')
      .select('id,member_id,salary_meeting_id,salary_meeting_at,meeting_url,created_at')
      .eq('organization_id', orgId).in('member_id', [...positions.keys()]).not('salary_meeting_id', 'is', null);
    if (error && !['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code)) throw error;
    for (const row of data ?? []) {
      const position = positions.get(row.member_id);
      if (!position || !row.salary_meeting_at) continue;
      interviews.push({ id: row.id, kind: 'salary', positionId: position.id, positionTitle: position.title,
        round: 'Salary discussion', at: instantToIst(new Date(row.salary_meeting_at)), mode: 'online', venue: null,
        interviewers: null, note: null, meetingId: row.salary_meeting_id, joinUrl: row.meeting_url, meeting: null,
        byName: null, createdAt: row.created_at });
    }
  }
  const now = instantToIst(new Date());
  const upcoming = (i: Interview) => (i.status ?? 'scheduled') === 'scheduled' && i.at >= now;
  return interviews.sort((a, b) => Number(upcoming(b)) - Number(upcoming(a)) || b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
}

export const isInterviewMode = (v: unknown): v is InterviewMode => typeof v === "string" && (INTERVIEW_MODES as readonly string[]).includes(v);

/**
 * "Record interview" on an in-person interview (owner 2026-11-19): makes its recording (a Meeting Assistant recording
 * in the HR space, not listed there) with the interviewers and the candidate as the people present, and files it under
 * the interview. A recording still going is handed back instead of starting a second one.
 */
export async function startInterviewRecording(client: SupabaseClient, orgId: string, by: Actor, body: unknown, deps: Pick<InterviewDeps, "createMeeting">): Promise<{ meetingId: string; title: string }> {
  const parsed = z.object({ interviewId: z.string().regex(UUID), candidateId: z.string().regex(UUID) }).safeParse(body ?? {});
  if (!parsed.success) throw new CandidateActionError(400, "Pick the interview to record.");
  const interviewId = parsed.data.interviewId.toLowerCase();
  const candidateId = parsed.data.candidateId.toLowerCase();
  const entry = (await listActions(client, orgId, candidateId)).find((a) => a.id === interviewId && a.action === "remark" && a.meta.kind === "interview");
  if (!entry) throw new CandidateActionError(404, "That interview is no longer there.");
  if (entry.meta.mode === "online") throw new CandidateActionError(400, "An online interview is recorded in its video call: use Join call.");
  const interview = (await listInterviews(client, orgId, candidateId, "")).find((i) => i.id === interviewId)!;
  const name = await candidateName(client, orgId, candidateId);
  const title = `Interview: ${name} · ${interview.round ?? "Interview"}${interview.positionTitle ? ` · ${interview.positionTitle}` : ""}`.slice(0, 150);
  if (interview.meetingId && interview.meeting?.status === "recording") return { meetingId: interview.meetingId, title };
  if (interview.meetingId && interview.meeting && !["failed", "deleted", "discarded"].includes(interview.meeting.status)) {
    throw new CandidateActionError(409, "This interview was already recorded. Its notes show in the Interviews tab.");
  }
  const attendeeIds = interview.interviewerIds ?? (Array.isArray(entry.meta.interviewerIds) ? entry.meta.interviewerIds.filter((id): id is string => typeof id === "string") : []);
  const meeting = await deps.createMeeting(by.id, { title, attendeeIds, extraNames: [name], kind: "room" });
  await recordAction(client, orgId, by, {
    candidateId: entry.candidateId, applicationId: entry.applicationId, positionId: entry.positionId, action: "remark",
    toValue: "Interview recording started", remark: null, meta: { kind: "interview_recording", entryId: interviewId, meetingId: meeting.id },
  });
  return { meetingId: meeting.id, title };
}

async function candidateName(client: SupabaseClient, orgId: string, candidateId: string): Promise<string> {
  const { data } = await client.from("candidates").select("full_name").eq("organization_id", orgId).eq("id", candidateId).maybeSingle();
  return ((data as { full_name: string | null } | null)?.full_name ?? "Candidate").trim() || "Candidate";
}
