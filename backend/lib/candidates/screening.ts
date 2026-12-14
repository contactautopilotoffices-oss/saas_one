import { positionDesignation } from "./position-designation";
import { z } from "zod";
import { positionStageList } from "./pipeline-workflow-store";
import { connectedMove, nextChoices } from "./stage-list";
import { channelEnabled } from "./hrms-notifications";
import { candidateFlowMessage } from "./flow-message";
import { defaultFlowDeps,type FlowDeps } from "./hiring";
/**
 * Screening (owner 2026-11-24, from the 23 Nov HR meeting; migration 20261124000003):
 *   "When a candidate moves to screening, a WhatsApp message with the screening questions should go out" — the
 *   message names the HR person, and carries the candidate's own link to HR's screening questions (Recruitment →
 *   Outreach → Screening). Their answers fill the record. No answer: a reminder at 24 h and 48 h (in working hours),
 *   then flags "No response" for HR review after the time HR set.
 *   On the HR side the candidate's Calls tab shows the job description, the questions and the answers beside the call
 *   upload (option A: the call is recorded on the phone and uploaded; a calling service comes later).
 *
 * One screening per person and position. Blacklisted people get nothing. The WhatsApp sender is injected, so no test
 * sends a message.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { recordAction, type Actor } from "./actions";
import { screeningForm, screeningLink, systemActor } from "./applications";
import { logMessage,markContacted } from "./audit";
import { parsePhone } from "./normalize";
import { fillTemplate,whatsappParams, type ApplicationField, type OutreachSettings } from "./outreach-settings";
import { workingHoursBetween } from "./workdays";
import { canContactCandidate } from "./candidate-consent";
import { withinSendingHours } from "./outreach";
import { CandidateActionError } from "./records";
import { loadRecruitmentConfig } from "./requisitions";
import { positionScreening, questionsFor } from "./screening-questions";
import { screeningReviews, type ScreeningReview } from "./screening-review";

const SCREENINGS = "recruitment_screenings";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SCREENING_MIGRATION_MESSAGE = "Screening needs a database update first: run 20261124000003_recruitment_screening_rsvp.sql in Supabase.";

export type ScreeningSender = (o: { phone: string; campaignName: string; templateParams: string[]; userName?: string }) => Promise<{ success: boolean; error?: string; providerReference?: string }>;
export const defaultScreeningSender: ScreeningSender = async (o) => {
  const { AiSensyService } = await import("@/backend/services/AiSensyService");
  return AiSensyService.sendTemplate(o);
};

const missing = (error: { code?: string; message?: string } | null | undefined) =>
  Boolean(error) && (["42P01", "42703", "PGRST205", "PGRST204"].includes(error?.code ?? "") || /recruitment_screening|does not exist|schema cache/i.test(error?.message ?? "") || (error?.code === "23514" && /kind_check/.test(error?.message ?? "")));

export interface ScreeningResult { status: "sent" | "failed" | "skipped"; note: string | null }

interface PersonCtx { fullName: string; phoneKey: string | null; blacklisted: boolean; role: string | null; location: string | null }
async function context(client: SupabaseClient, orgId: string, candidateId: string, positionId: string): Promise<PersonCtx> {
  const [{ data: person }, { data: pos }, contactAllowed] = await Promise.all([
    client.from("candidates").select("full_name, phone, blacklisted_at").eq("organization_id", orgId).eq("id", candidateId).maybeSingle(),
    client.from("candidate_positions").select("title, designation, department, location").eq("organization_id", orgId).eq("id", positionId).maybeSingle(),
    canContactCandidate(client, orgId, candidateId),
  ]);
  const p = person as { full_name?: string | null; phone?: string | null; blacklisted_at?: string | null } | null;
  const q = pos as { title?: string; location?: string | null } | null;
  return { fullName: (p?.full_name ?? "").trim(), phoneKey: parsePhone(p?.phone ?? "").key, blacklisted: !contactAllowed, role: positionDesignation(q), location: q?.location ?? null };
}

async function sendQuestions(settings: OutreachSettings, ctx: PersonCtx, senderName: string | null, link: string, send: ScreeningSender, event = "screening"): Promise<{ ok: boolean; note: string | null; uncertain?: boolean;templateId?:string;content?:string;recipient?:string }> {
  if (!channelEnabled(settings,event,'whatsapp')) return {ok:false,note:'WhatsApp disabled in HR Configs.'};
  const t = settings.templates.find((x) => x.id === settings.screening.whatsappTemplateId && x.channel === "whatsapp");
  if (!t) return { ok: false, note: "The screening WhatsApp template is missing (Outreach → Screening)." };
  if (!ctx.phoneKey) return { ok: false, note: "No valid Indian mobile number on record." };
  const { params, gaps } = whatsappParams(t, {
    first_name: ctx.fullName.split(/\s+/)[0] || null, full_name: ctx.fullName || null, recruiter_name: senderName, company: settings.companyName,
    role: ctx.role, location: ctx.location, screening_link: link, company_profile: settings.companyProfileUrl || null,
  });
  if (gaps.length) return { ok: false, note: `Nothing to fill ${gaps.map((g) => `{{${g}}}`).join(", ")}${gaps.includes("location") ? ": give the position a location" : ""}.` };
  const details={templateId:t.id,recipient:`91${ctx.phoneKey}`,content:fillTemplate(t.body,{first_name:ctx.fullName.split(/\s+/)[0],full_name:ctx.fullName,recruiter_name:senderName,company:settings.companyName,role:ctx.role,location:ctx.location,screening_link:link,company_profile:settings.companyProfileUrl}).text};
  try {
    const r = await send({ phone: `91${ctx.phoneKey}`, campaignName: t.campaign ?? "", templateParams: params, userName: ctx.fullName || undefined });
    return r.success ? { ...details,ok: true, note: null } : { ...details,ok: false, note: `WhatsApp did not accept the message: ${(r.error ?? "unknown error").slice(0, 200)}` };
  } catch (e) {
    return { ok: false, uncertain: true, note: `WhatsApp delivery is uncertain. Check AiSensy before retrying: ${e instanceof Error ? e.message.slice(0, 200) : "unknown error"}` };
  }
}

/**
 * Sends the screening questions to the person in this position, once. Called when HR moves someone to the screening
 * stage (and from the Calls tab's "Send"). Returns what happened, in words for HR; never throws for a send problem.
 */
export async function startScreening(client: SupabaseClient, orgId: string, by: Actor, a: { positionId: string; candidateId: string; applicationId: string | null; memberId?: string | null; resend?: boolean; manual?: boolean }, send: ScreeningSender = defaultScreeningSender, sendEmail:FlowDeps["sendEmail"]|undefined=send===defaultScreeningSender?defaultFlowDeps(orgId).sendEmail:undefined): Promise<ScreeningResult> {
  const settings = (await loadRecruitmentConfig(client, orgId)).outreach;
  if (!settings.screening.enabled && !a.manual) return { status: "skipped", note: "Screening messages are switched off in Outreach settings." };
  const { data: member, error: memberError } = await client.from("candidate_position_members").select("id, application_id, stage, screening_completed_at").eq("organization_id", orgId).eq("position_id", a.positionId).eq("candidate_id", a.candidateId).is("deleted_at", null).maybeSingle();
  if (memberError) throw new CandidateActionError(500, "Couldn't check the candidate's position.");
  if (!member || (a.memberId && member.id !== a.memberId)) throw new CandidateActionError(400, "This person is not in that position.");
  if (member.stage !== "screening_pending" && member.stage !== "screening") throw new CandidateActionError(409,"Move the candidate to Screening Pending first.");
  if (member.screening_completed_at) throw new CandidateActionError(409,"Screening is already complete.");
  const ctx = await context(client, orgId, a.candidateId, a.positionId);
  if (ctx.blacklisted) return { status: "skipped", note: "Candidate contact is blocked. Check consent and contact restrictions." };

  let id: string;
  let linkUrl: string;
  if (a.resend) {
    const existing = await client.from(SCREENINGS).select("id,link_id,status,sent_at").eq("organization_id",orgId).eq("member_id",member.id).order("created_at",{ascending:false}).limit(1).maybeSingle();
    if (existing.error) throw existing.error;
    const row = existing.data;
    if (!row || !row.link_id || !["sent","no_response","failed"].includes(row.status)) throw new CandidateActionError(409,"Only unanswered questions can be resent.");
    const link = await client.from("recruitment_application_links").select("token").eq("organization_id",orgId).eq("id",row.link_id).is("disabled_at",null).single();
    if (link.error) throw link.error;
    const claim = await client.from(SCREENINGS).update({status:"sending"}).eq("id",row.id).eq("status",row.status).select("id").maybeSingle();
    if (claim.error) throw claim.error;
    if (!claim.data) throw new CandidateActionError(409,"The screening changed. Refresh before resending.");
    id = row.id;
    linkUrl = (await import("./applications")).applicationUrl(link.data.token);
  } else {
    // Claim the screening first (one per person and position), so a double move sends once.
    const { data: claimed, error } = await client.from(SCREENINGS).insert({
      organization_id: orgId, candidate_id: a.candidateId, application_id: member.application_id, position_id: a.positionId, member_id: member.id,
      question_snapshot: (await positionScreening(client,orgId,a.positionId)).fields,
      status: "sending", sent_by: by.id ?? null, sent_by_name: by.name,
    }).select("id").single();
    if (error) {
      if ((error as { code?: string }).code === "23505") return { status: "skipped", note: "The screening questions were already sent for this position." };
      if (missing(error)) return { status: "skipped", note: SCREENING_MIGRATION_MESSAGE };
      console.error("[candidates] screening: could not start", error);
      return { status: "failed", note: "The screening could not be started. Try again." };
    }
    id = (claimed as { id: string }).id;
    try {
      const link = await screeningLink(client, orgId, { candidateId: a.candidateId, applicationId: member.application_id, positionId: a.positionId, createdBy: by.id ?? null });
      const { error: linkError } = await client.from(SCREENINGS).update({ link_id: link.id }).eq("organization_id", orgId).eq("id", id);
      if (linkError) throw new Error("Couldn't save the screening link.");
      linkUrl = link.url;
    } catch (e) {
      await client.from(SCREENINGS).update({ status: "failed", error: "The screening link could not be made." }).eq("id", id);
      if (e instanceof CandidateActionError && e.status === 503) return { status: "skipped", note: SCREENING_MIGRATION_MESSAGE };
      return { status: "failed", note: "The screening link could not be made. Try again." };
    }
  }
  const sent = await sendQuestions(settings, ctx, by.name, linkUrl, send);
  const now = new Date().toISOString();
  // Uncertain delivery keeps the claim: another click must not send the same message again.
  const { error: savedError } = await client.from(SCREENINGS).update(sent.ok ? { status: "sent", sent_at: now, error: null } : { status: sent.uncertain ? "sending" : "failed", error: sent.note }).eq("organization_id", orgId).eq("id", id).eq("status","sending");
  if (savedError) throw new CandidateActionError(500, "Check WhatsApp delivery before retrying: the screening status could not be saved.");
  await logMessage(client,orgId,{candidateId:a.candidateId,channel:'whatsapp',kind:'screening',sourceRef:a.resend ? undefined : `q-${id}`,by:by.name,senderId:by.id,...sent});
  if (sent.ok) {
    await markContacted(client, orgId, a.candidateId);
    await recordAction(client, orgId, by, {
      candidateId: a.candidateId, applicationId: a.applicationId, positionId: a.positionId, action: "outreach_sent",
      toValue: "WhatsApp: screening questions", meta: { kind: "screening", screeningId: id, channel: "whatsapp" },
    });
  }
  if(sendEmail) await candidateFlowMessage(client,orgId,{sendEmail},'screening',a.candidateId,{role:ctx.role,screening_link:linkUrl});
  return sent.ok ? { status: "sent", note: null } : { status: "failed", note: sent.note };
}

/** The screening's place in the pipeline: when someone moves to HR's screening stage, the questions go (if switched on). */
export async function onStageMove(client: SupabaseClient, orgId: string, by: Actor, positionId: string, member: { id: string; candidateId: string; applicationId: string | null; stage: string }, send?: ScreeningSender): Promise<ScreeningResult | null> {
  const settings = (await loadRecruitmentConfig(client, orgId)).outreach.screening;
  if (!settings.enabled || !["screening_pending","screening"].includes(member.stage)) return null;
  return startScreening(client, orgId, by, { positionId, candidateId: member.candidateId, applicationId: member.applicationId, memberId: member.id }, send);
}

// The reminders job ----------------------------------------------------------------------------------------------------

/**
 * For the hourly job: each screening still waiting gets a reminder at 24 h and 48 h (in working hours), and after the
 * time HR set it is "No response"; HR decides whether to change the stage.
 */
export async function runScreeningJobs(client: SupabaseClient, orgId: string, send: ScreeningSender = defaultScreeningSender, now = new Date()): Promise<{ chased: number; noResponse: number }> {
  let chased = 0;
  let noResponse = 0;
  const { data, error } = await client.from(SCREENINGS).select("id, candidate_id, application_id, position_id, member_id, link_id, sent_at, sent_by, sent_by_name, chased_24_at, chased_48_at").eq("organization_id", orgId).eq("status", "sent").limit(500);
  if (error) { if (!missing(error)) console.error("[candidates] screening jobs: read failed", error); return { chased, noResponse }; }
  const settings = (await loadRecruitmentConfig(client, orgId)).outreach;
  if (!settings.screening.enabled) return { chased, noResponse };
  const reviews = await screeningReviews(client, orgId);
  for (const row of (data ?? []) as { id: string; candidate_id: string; application_id: string | null; position_id: string; member_id: string | null; link_id: string | null; sent_at: string; sent_by: string | null; sent_by_name: string | null; chased_24_at: string | null; chased_48_at: string | null }[]) {
    const ctx = await context(client, orgId, row.candidate_id, row.position_id);
    if (ctx.blacklisted || !row.member_id || !row.link_id || reviews.has(row.member_id)) continue;
    const [{ data: member }, { data: link }] = await Promise.all([
      client.from("candidate_position_members").select("stage").eq("organization_id", orgId).eq("id", row.member_id).is("deleted_at", null).maybeSingle(),
      client.from("recruitment_application_links").select("token, disabled_at").eq("organization_id", orgId).eq("id", row.link_id).maybeSingle(),
    ]);
    if (!["screening","screening_pending"].includes(member?.stage) || !link || link.disabled_at) continue;
    const hours = workingHoursBetween(new Date(row.sent_at), now, settings.holidays);
    if (hours >= settings.screening.noResponseAfterHours) {
      const { data: claimed } = await client.from(SCREENINGS).update({ status: "no_response", no_response_at: now.toISOString() }).eq("id", row.id).eq("status", "sent").select("id");
      if (!(claimed ?? []).length) continue;
      noResponse += 1;
      const by = systemActor("Screening: no answer", row.sent_by);
      await recordAction(client, orgId, by, {
        candidateId: row.candidate_id, applicationId: row.application_id, positionId: row.position_id, action: "remark",
        toValue: `No answer to the screening questions in ${settings.screening.noResponseAfterHours} hours`, meta: { kind: "screening_no_response", screeningId: row.id },
      });
      // HR decides the next stage; a timeout records no response without rejecting or moving the candidate.
      continue;
    }
    const step = hours >= settings.requisitionTiming.screeningSecondReminderHours && !row.chased_48_at ? "chased_48_at" : hours >= settings.requisitionTiming.screeningFirstReminderHours && !row.chased_24_at ? "chased_24_at" : null;
    if (!step || !withinSendingHours(now) || !row.link_id) continue;
    const token = (link as { token?: string } | null)?.token;
    if (!token) continue;
    // Stamped before the send: a reminder never goes twice, even if the send is slow.
    const { data: stamped } = await client.from(SCREENINGS).update({ [step]: now.toISOString(), ...(step === "chased_48_at" && !row.chased_24_at ? { chased_24_at: now.toISOString() } : {}) }).eq("id", row.id).is(step, null).select("id");
    if (!(stamped ?? []).length) continue;
    const { applicationUrl } = await import("./applications");
    const r = await sendQuestions(settings, ctx, row.sent_by_name, applicationUrl(token), send, "screening_reminder");
    await logMessage(client,orgId,{candidateId:row.candidate_id,channel:'whatsapp',kind:'screening_reminder',by:row.sent_by_name,senderId:row.sent_by,...r});
    if (r.ok) chased += 1;
  }
  return { chased, noResponse };
}

/** The organisations with screenings waiting (for the hourly job). */
export async function organisationsWithScreenings(client: SupabaseClient): Promise<string[]> {
  const { data, error } = await client.from(SCREENINGS).select("organization_id").eq("status", "sent").limit(2000);
  if (error) return [];
  return [...new Set(((data ?? []) as { organization_id: string }[]).map((r) => r.organization_id))];
}

// For HR: the screening screen -------------------------------------------------------------------------------------------

export type ScreeningStatus = "sending" | "sent" | "failed" | "answered" | "no_response";
export interface ChecklistItem { id: string; label: string; asked: boolean; answer: string }
export interface ScreeningView {
  memberId: string; checklist: ChecklistItem[] | null; version: number; completedAt: string | null; screeningStage: string | null; startNeedsRemark: boolean; nextStages: {key:string; name:string; needsRemark: boolean}[]; open: boolean;
  editor?: import("./screening-questions").PositionScreening;
  review?: ScreeningReview | null;
  positionId: string; positionTitle: string; location: string | null; stage: string | null; jd: string | null;
  /** Owner 2026-11-25: the questions for this position (its own after the standard ones, when it has any). */
  questions?: ApplicationField[];
  screening: { id: string; status: ScreeningStatus; error: string | null; sentAt: string | null; sentByName: string | null; answeredAt: string | null; answers: Record<string, string | number | null> | null } | null;
}

/**
 * Everything HR needs on a screening call, per position the person is in: the job description, the screening status,
 * and the answers. The questions come with it (HR's current list).
 */
export async function screeningViews(client: SupabaseClient, orgId: string, candidateId: unknown): Promise<{ questions: ApplicationField[]; views: ScreeningView[] }> {
  if (typeof candidateId !== "string" || !UUID.test(candidateId)) throw new CandidateActionError(404, "That candidate no longer exists.");
  const settings = (await loadRecruitmentConfig(client, orgId)).outreach;
  const { data: members, error: membersError } = await client.from("candidate_position_members").select("id, position_id, stage, screening_checklist, screening_version, screening_completed_at").eq("organization_id", orgId).eq("candidate_id", candidateId).is("deleted_at", null);
  if (membersError) throw new CandidateActionError(500, "Couldn't load the screening positions.");
  const ms = (members ?? []) as { id: string; position_id: string; stage: string | null; screening_checklist: ChecklistItem[] | null; screening_version: number; screening_completed_at: string | null }[];
  if (!ms.length) return { questions: screeningForm(settings).fields, views: [] };
  const [{ data: positions }, screenings, reviews] = await Promise.all([
    client.from("candidate_positions").select("id, status, title, designation, department, location, summary, jd_text, screening_questionnaire, screening_fields").eq("organization_id", orgId).is("deleted_at", null).in("id", ms.map((m) => m.position_id))
      .then((r) => (r.error ? client.from("candidate_positions").select("id, status, title, designation, department, location, summary, jd_text").eq("organization_id", orgId).is("deleted_at", null).in("id", ms.map((m) => m.position_id)) : r)),
    client.from(SCREENINGS).select("id, position_id, status, error, sent_at, sent_by_name, answered_at, answers, question_snapshot, created_at").eq("organization_id", orgId).eq("candidate_id", candidateId).order("created_at", { ascending: false }),
    screeningReviews(client, orgId, undefined, candidateId),
  ]);
  const rows = (screenings.error ? [] : (screenings.data ?? [])) as { id: string; position_id: string; status: ScreeningStatus; question_snapshot?: ApplicationField[]; error: string | null; sent_at: string | null; sent_by_name: string | null; answered_at: string | null; answers: Record<string, string | number | null> | null }[];
  const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);
  const views = await Promise.all(((positions ?? []) as { id: string; status: string; title: string; location: string | null; summary: string | null; jd_text: string | null; screening_questionnaire?: ApplicationField[] | null; screening_fields?: ApplicationField[] | null }[]).map(async (p) => {
    const s = rows.find((r) => r.position_id === p.id) ?? null;
    const m = ms.find(member => member.position_id === p.id)!;
    const { stages } = await positionStageList(client, orgId, p.id);
    const screeningStage = [settings.screening.stageKey, "screening_pending", "screening"].find(key => stages.some(stage => stage.key === key && !stage.hidden && stage.kind === "progress")) ?? null;
    const choices = screeningStage ? nextChoices(stages, screeningStage) : [];
    return {
      positionId: p.id, positionTitle: positionDesignation(p) ?? p.title, location: p.location, stage: m.stage, memberId: m.id,
      checklist: m.screening_checklist, version: m.screening_version, completedAt: iso(m.screening_completed_at),
      open: p.status === "open", screeningStage: screeningStage && m.stage === "sourced" && !connectedMove(stages, m.stage, screeningStage) ? null : screeningStage, startNeedsRemark: !!stages.find(s => s.key === screeningStage)?.needsRemark,
      nextStages: choices.map(s => ({key: s.key, name: s.column ?? s.name, needsRemark: s.needsRemark})),
      review: reviews.get(m.id) ?? null,
      jd: [p.summary, p.jd_text].filter((x): x is string => Boolean(x && x.trim())).join("\n\n").slice(0, 20_000) || null,
      // Owner 2026-11-25: this position's questions (its own after the standard ones, when it has any).
      editor: {standard:settings.screening.fields.filter(f=>f.target),fallback:settings.screening.fields,own:p.screening_fields ?? [],
        fields:p.screening_questionnaire ?? questionsFor(settings,p.screening_fields ?? null),max:settings.screening.maxQuestions,hasJd:!!(p.jd_text || p.summary)},
      questions: s?.question_snapshot ?? p.screening_questionnaire ?? questionsFor(settings, Array.isArray(p.screening_fields) && p.screening_fields.length ? p.screening_fields : null),
      screening: s ? { id: s.id, status: s.status, error: s.error, sentAt: iso(s.sent_at), sentByName: s.sent_by_name, answeredAt: iso(s.answered_at), answers: s.answers } : null,
    };
  }));
  return { questions: screeningForm(settings).fields, views };
}

const checklistInput = z.object({
  items: z.array(z.object({id: z.string().min(1).max(100), label: z.string().trim().min(1).max(500),
    asked: z.boolean(), answer: z.string().max(4000)})).max(100).refine(items => new Set(items.map(item => item.id)).size === items.length),
  version: z.number().int().nonnegative(), complete: z.boolean(),
});

export async function saveChecklist(client: SupabaseClient, orgId: string, userId: string, candidateId: string, positionId: string, body: unknown) {
  const input = checklistInput.safeParse(body);
  if (!input.success) throw new CandidateActionError(400, "Check the screening questions and answers.");
  const { views } = await screeningViews(client, orgId, candidateId);
  const view = views.find(v => v.positionId === positionId);
  if (!view?.open || !view.screeningStage || view.stage !== view.screeningStage)
    throw new CandidateActionError(409, "Start screening on an open position first.");
  const { items, version, complete } = input.data;
  const { data, error } = await client.from("candidate_position_members")
    .update({screening_checklist: items, screening_version: version + 1, updated_by: userId, updated_at: new Date().toISOString(),
      ...(complete ? {screening_completed_at: view.completedAt ?? new Date().toISOString()} : {})})
    .eq("organization_id", orgId).eq("id", view.memberId).eq("stage", view.stage)
    .eq("screening_version", version).is("deleted_at", null).select("id").maybeSingle();
  if (error) throw error;
  if (!data) throw new CandidateActionError(409, "Another update was saved. Reopen Calls to load it.");
  return {version: version + 1};
}
