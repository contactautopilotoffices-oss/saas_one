import {loadHrRules,permits,mutedEmails} from './hr-routing';
import { channelEnabled } from "./hrms-notifications";
/** Recruitment stage notifications use the company's saved recipient and delivery rules. */
import type { SupabaseClient } from "@supabase/supabase-js";

import { channelRecipients, defaultRules, ruleSchema, type OrgPerson, type Stage } from "./org-workflow";
import { workflowEmail } from "./workflow-email";
import { indiaDay, workingHoursBetween } from "./workdays";
import { APPROVAL_LEVEL_LABELS, experienceText, type Requisition, type RequisitionLevel } from "./types";
import { headOfDepartment, heldRequisitions, HR_ROLES, loadHiringRequestConfig, loadRecruitmentConfig, passFromDepartmentHead, unassignedRoles, waitingRequisitions, type RequisitionNotifier } from "./requisitions";

const NOTICES = "recruitment_requisition_notices";
const TOKEN_ENTITY = "recruitment_requisition";
/** Notification type used by the in-app bell. */
const IN_APP_TYPE = "requisition_update";
/** The Omnichannel matrix's event keys for the "recruitment" module (OmnichannelNotificationSettings.tsx lists the same). */
export const REQUISITION_EVENT_KEYS = {
  awaiting: "requisition_awaiting_approval",
  decided: "requisition_decided",
  director_informed: "requisition_director_informed",
  reminder: "requisition_reminder",
  escalation: "requisition_escalated",
} as const;

/** AiSensy campaign names; the templates are in docs/whatsapp_templates_hr.md §1c. Unset = no WhatsApp for that event. */
const CAMPAIGNS = {
  awaiting: process.env.AISENSY_REQUISITION_AWAITING_CAMPAIGN ?? "",
  decided: process.env.AISENSY_REQUISITION_DECIDED_CAMPAIGN ?? "",
  reminder: process.env.AISENSY_REQUISITION_REMINDER_CAMPAIGN ?? "",
  escalation: process.env.AISENSY_REQUISITION_ESCALATED_CAMPAIGN ?? "",
  /** Owner 2026-11-24: "for your information" to the department head, HR Head and Director (requisition_update_v1). */
  update: process.env.AISENSY_REQUISITION_UPDATE_CAMPAIGN ?? "",
};

export interface Person { id: string; name: string | null; email: string | null; phone: string | null }
export interface NotifyDeps {
  sendEmail: (to: string, subject: string, html: string) => Promise<void>;
  sendWhatsApp: (phone: string, campaign: string, params: string[], userName?: string) => Promise<void>;
  deferDelivery?: (work: () => Promise<void>) => void;
  /** The one-time decision link for this approver, or null when links are not available. */
  decisionLink: (orgId: string, requisition: Requisition, approverId: string, level: RequisitionLevel) => Promise<string | null>;
  /** Stops every unused decision link for this request (before new ones are issued). Optional: tests leave it out. */
  revokeLinks?: (requisitionId: string) => Promise<void>;
  /** Start the first background ranking batch after the approval response. */
  startMatching?: (orgId: string, requisition: Requisition) => Promise<void>;
  /** Deliver an organisation-scoped inbox notification. */
  notifyInApp?: (orgId: string, userIds: string[], note: { title: string; message: string; deepLink: string }) => Promise<void>;
  /** Extra recipients from the Omnichannel matrix for an event key. */
  matrixRecipients: (orgId: string, eventKey: string, contextual: { approverId?: string | null; requesterId?: string | null }) => Promise<{ emails: string[]; users: Person[] }>;
  appUrl: string;
  now?: () => Date;
}

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "").replace(/\/$/, "");

/** What the one-time decision page shows (kept on the token, so the page needs no id to render). */
export interface LinkSummary {
  updatedAt?:string;
  formDetails?: Requisition["formDetails"]; reportingManager?: string|null;
  route?: {level: RequisitionLevel; name: string}[];
  headcountAutomatic?: boolean;
  requisitionNo: string | null; roleTitle: string; department: string | null; location: string | null; positions: number; requestType: string; replacingName: string | null;
  budgetMinCtc: number | null; budgetMaxCtc: number | null; minExperienceYears: number | null; qualification: string | null; targetJoiningDate: string | null; justification: string | null;
  raisedByName: string | null;
  /** Owner 2026-11-24 (absent on links issued before). */
  structureNote?: string | null; internalMobility?: boolean | null; roleIsNew?: boolean;
  maxExperienceYears?: number | null; requestedInPlan?: boolean | null; jdFileName?: string | null;
  requiredSkills?: string[]; goodToHaveSkills?: string[]; jdText?: string | null;
}
export const linkSummary = (r: Requisition): LinkSummary => ({
  route:r.approvalRoute?.steps?.map(({level,name})=>({level,name})),
  updatedAt:r.updatedAt, formDetails:r.formDetails, reportingManager:r.reportingManager, headcountAutomatic: !!r.headcountCheck,
  requisitionNo: r.requisitionNo, roleTitle: r.roleTitle, department: r.department, location: r.location, positions: r.positions, requestType: r.requestType, replacingName: r.replacingName,
  budgetMinCtc: r.budgetMinCtc, budgetMaxCtc: r.budgetMaxCtc, minExperienceYears: r.minExperienceYears, qualification: r.qualification, targetJoiningDate: r.targetJoiningDate,
  justification: r.justification ? r.justification.slice(0, 1500) : null, raisedByName: r.raisedByName,
  structureNote: r.structureNote ? r.structureNote.slice(0, 1000) : null, internalMobility: r.internalMobility, roleIsNew: r.roleIsNew,
  maxExperienceYears: r.maxExperienceYears, requestedInPlan: r.requestedInPlan, jdFileName: r.jdFileName,
  requiredSkills: r.requiredSkills, goodToHaveSkills: r.goodToHaveSkills, jdText: r.jdText?.slice(0, 2000) ?? null,
});
/** "Yes", "No" or "—" for the internal mobility answer. */
export const mobilityText = (v: boolean | null | undefined) => (v === true ? "Yes: someone in the company may fill it" : v === false ? "No" : "—");

/** The real senders (the routes and the cron). */
export async function sendRecruitmentInbox(orgId: string, users: string[], note: {title:string; message:string; deepLink:string}, type: string) {
  if (!users.length) return;
  const { getCandidatesAdmin } = await import("./access");
  const db = getCandidatesAdmin();
  const property = await db.from("properties").select("id").eq("organization_id",orgId).order("id").limit(1).maybeSingle();
  if (property.error) throw property.error;
  const { error } = await db.from("notifications").insert(users.map(user_id => ({
    organization_id: orgId, property_id: property.data?.id ?? null, user_id, notification_type: type,
    title: note.title, message: note.message, deep_link: note.deepLink, is_read: false,
  })));
  if (error) throw error;
}

export function defaultNotifyDeps(mailOrgId?: string): NotifyDeps {
  return {
    async sendEmail(to, subject, html) {
      if(mailOrgId){const {companyEmail}=await import('./company-email');const {getCandidatesAdmin}=await import('./access');return companyEmail(getCandidatesAdmin(),mailOrgId,to,subject,html);}
      const { EmailService } = await import("@/backend/services/EmailService");
      await EmailService.sendEmail({ to, subject, html });
    },
    async sendWhatsApp(phone, campaign, params, userName) {
      const { AiSensyService } = await import("@/backend/services/AiSensyService");
      const result = await AiSensyService.sendTemplate({ phone, campaignName: campaign, templateParams: params, userName });
      if (!result.success) throw new Error(result.error ?? "WhatsApp send failed");
    },
    async decisionLink(orgId, requisition, approverId, level) {
      if (!APP_URL) return null;
      const { issueEmailActionToken } = await import("@/backend/lib/emailActions/tokens");
      const raw = await issueEmailActionToken({
        organizationId: orgId, userId: approverId, entityType: TOKEN_ENTITY, entityId: requisition.id, action: "decide",
        // The decision page (act/[token]) reads the request from here, so a peek at the token shows it without an id.
        payload: { level, summary: linkSummary(requisition) },
      });
      return raw ? `${APP_URL}/api/recruitment/requisitions/act/${raw}` : null;
    },
    async revokeLinks(requisitionId) {
      const { revokeTokensForEntity } = await import("@/backend/lib/emailActions/tokens");
      await revokeTokensForEntity(TOKEN_ENTITY, requisitionId);
    },
    async startMatching(_orgId, requisition) {
      const run=async()=>{
        const [{getCandidatesAdmin},{rankMatchBatch}]=await Promise.all([import('./access'),import('./request-matches')]);
        await rankMatchBatch(getCandidatesAdmin(),requisition.id);
      };
      const {after}=await import('next/server');
      after(run);
    },
    notifyInApp: (orgId, users, note) => sendRecruitmentInbox(orgId, users, note, IN_APP_TYPE),
    async matrixRecipients(orgId, eventKey, contextual) {
      const [{ EmailRecipientResolver }, { WhatsAppRecipientResolver }] = await Promise.all([
        import("@/backend/services/EmailRecipientResolver"),
        import("@/backend/services/WhatsAppRecipientResolver"),
      ]);
      const [email, wa] = await Promise.all([
        EmailRecipientResolver.resolveRecipients({ organizationId: orgId, featureKey: eventKey, contextualRecipients: {} }).catch(() => ({ enabled: false, emails: [] as string[] })),
        WhatsAppRecipientResolver.resolveRecipients({ organizationId: orgId, featureKey: eventKey, contextualUsers: { approverId: contextual.approverId ?? null, requesterId: contextual.requesterId ?? null } }).catch(() => ({ enabled: false, users: [] as { id: string; phone: string; name: string | null }[] })),
      ]);
      return {
        emails: email.enabled ? email.emails : [],
        users: wa.enabled ? wa.users.map((u) => ({ id: u.id, name: u.name ?? null, email: null, phone: u.phone })) : [],
      };
    },
    appUrl: APP_URL,
  };
}

async function people(client: SupabaseClient, ids: (string | null | undefined)[]): Promise<Map<string, Person>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const out = new Map<string, Person>();
  if (!wanted.length) return out;
  const { data } = await client.from("users").select("id, full_name, email, phone").in("id", wanted);
  for (const u of (data ?? []) as { id: string; full_name: string | null; email: string | null; phone: string | null }[]) {
    out.set(u.id, { id: u.id, name: u.full_name, email: u.email, phone: u.phone });
  }
  return out;
}

const digits = (phone: string | null) => {
  const d = (phone ?? "").replace(/\D/g, "");
  if (d.length === 10) return `91${d}`;
  if (d.length === 12 && d.startsWith("91")) return d;
  return null;
};
const esc = (s: string | null | undefined) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
const lpa = (v: number | null) => (v === null ? "—" : `₹${(v / 100_000).toLocaleString("en-IN", { maximumFractionDigits: 1 })} LPA`);
const firstName = (name: string | null) => (name ?? "").trim().split(/\s+/)[0] || "there";

function summaryHtml(r: Requisition): string {
  const rows: [string, string][] = [
    ["Request", r.requisitionNo ?? "—"],
    ["Role", `${r.roleTitle}${r.department ? ` · ${r.department}` : ""}${r.location ? ` · ${r.location}` : ""}`],
    ["Positions", `${r.positions} · ${r.requestType === "replacement" ? `replacement for ${r.replacingName ?? "—"}` : "new"}`],
    ["Budget band (CTC)", `${lpa(r.budgetMinCtc)} to ${lpa(r.budgetMaxCtc)}`],
    ["Experience", experienceText(r.minExperienceYears, r.maxExperienceYears) || "—"],
    ...(r.requestedInPlan == null ? [] : [["Requester’s plan status", r.requestedInPlan ? "In plan" : "Out of plan"] as [string, string]]),
    ...(r.jdFileName ? [["Job description PDF", `${r.jdFileName} (in Hiring requests)`] as [string, string]] : []),
    ["Qualification", r.qualification ?? "—"],
    ["Target joining", r.targetJoiningDate ?? "—"],
    ...(r.formDetails ? [["Property",r.formDetails.property?.name],["Industry experience",r.formDetails.industry],["Reports to",r.reportingManager],["Internal nominees",r.formDetails.nominees.map(p=>p.name).join(", ")]].filter((row): row is [string,string] => !!row[1]) : []),
    ["Raised by", r.raisedByName ?? "—"],
    ["Justification", r.justification ?? "—"],
    ...(r.structureNote ? [["Place in the structure", r.structureNote] as [string, string]] : []),
    ["Internal mobility", mobilityText(r.internalMobility)],
    ...(r.roleIsNew ? [["New designation", "Raised under “Others”: not in the department's list yet"] as [string, string]] : []),
  ];
  return `<table style="border-collapse:collapse;font-size:14px">${rows.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#64748b;vertical-align:top">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`).join("")}</table>`;
}

async function note(client: SupabaseClient, orgId: string, requisitionId: string, kind: string, level: RequisitionLevel | null, channel: "email" | "whatsapp" | "app", recipient: string, ok: boolean, error: string | null): Promise<void> {
  await client.from(NOTICES).insert({ organization_id: orgId, requisition_id: requisitionId, kind, level, channel, recipient, ok, error: error?.slice(0, 500) ?? null, created_at: new Date().toISOString() });
}

type WorkflowNotice = {
  settingsKey?: string;
  stage: Stage;
  kind: string;
  title: string;
  details: string;
  needsDecision?: boolean;
  reviewerId?: string | null;
};

async function sendWorkflowNotice(
  client: SupabaseClient,
  orgId: string,
  deps: NotifyDeps,
  r: Requisition,
  notice: WorkflowNotice,
) {
  const [settings, config, directory, memberships] = await Promise.all([
    client
      .from("organization_settings")
      .select("requisition_notification_rules")
      .eq("organization_id", orgId)
      .maybeSingle(),
    loadHiringRequestConfig(client, orgId),
    client.rpc("recruitment_org_people", { p_org: orgId }),
    client.rpc("recruitment_internal_roles", { p_org: orgId, p_user: null }),
  ]);
  for (const result of [settings, directory, memberships]) if (result.error) throw result.error;
  const rules = settings.data?.requisition_notification_rules
    ? ruleSchema.parse(settings.data.requisition_notification_rules)
    : defaultRules();
  const staff = (directory.data ?? []) as OrgPerson[];
  const roles = (memberships.data ?? []) as { role: string; user_id: string }[];
  const active = new Set([
    ...staff.filter((p) => p.login_active).map((p) => p.user_id),
    ...roles.map((p) => p.user_id),
  ]);
  const directors = [
    ...new Set([
      config.director.userId,
      config.director.backupUserId,
      ...staff.filter((p) => p.director).map((p) => p.user_id),
      ...roles.filter((p) => p.role === "director").map((p) => p.user_id),
    ]),
  ].filter((id): id is string => !!id && active.has(id));
  const requester = staff.find((p) => p.user_id === r.raisedBy);
  const hod = r.approvalRoute?.steps?.find(step => step.level === "hod")?.id ?? r.approvalRoute?.hod ?? headOfDepartment(config, r.department);
  const level = r.currentLevel,
    approver = r.currentApproverId;
  const eligibleHr = new Set(staff.filter((p) => p.hr_eligible && p.login_active).map((p) => p.user_id));
  const reviewers = level === 'hr_head' && r.status !== 'sent_back'
    ? r.approvalRoute?.hrReviewerIds ?? [r.approvalRoute?.hrHead?.userId ?? config.hrHead.userId,r.approvalRoute?.hrHead?.backupUserId ?? config.hrHead.backupUserId]
    : level === "director" && r.status !== "sent_back" ? [approver, config.director.userId, config.director.backupUserId] : [approver];
  const assigned = new Set(reviewers.filter((id): id is string => !!id && active.has(id) &&
    (id !== r.raisedBy || r.status === 'sent_back') && (!r.approvalRoute?.hrReviewerIds || level !== 'hr_head' || eligibleHr.has(id))));
  const destinations = channelRecipients(rules, notice.stage, {
    director: directors,
    hr: [
      ...(config.hrReviewerIds ?? [config.hrHead.userId, config.hrHead.backupUserId]),
      ...roles.filter((p) => HR_ROLES.includes(p.role)).map((p) => p.user_id),
    ],
    manager: [
      r.approvalRoute?.steps?.find(step => step.level === "manager")?.id ?? r.approvalRoute?.manager ?? staff.find((p) => p.id === requester?.manager_id)?.user_id,
    ],
    hod: [hod],
    requester: [r.raisedBy],
    approver: notice.reviewerId ? [notice.reviewerId] : [...assigned],
  });
  const preferences=await loadHrRules(client,orgId);
  const eventKey="request_"+(notice.settingsKey??notice.kind);
  for (const ids of Object.values(destinations)) for (const id of ids) if (!active.has(id)||!permits(preferences,id,eventKey)) ids.delete(id);
  const enabled = (channel: "app" | "email" | "whatsapp") => channelEnabled(config.outreach, 'request_' + (notice.settingsKey ?? notice.kind), channel);
  for (const channel of ['app','email','whatsapp'] as const) if (!enabled(channel)) destinations[channel].clear();
  const appPath = `/${orgId}/recruitment?view=requisitions&request=${encodeURIComponent(r.id)}`;
  const links = new Map<string, string | null>();
  if (notice.needsDecision && level)
    await Promise.all(
      [...assigned]
        .filter((id) => destinations.email.has(id) || destinations.whatsapp.has(id))
        .map(async (id) => {
          links.set(id, await deps.decisionLink(orgId, r, id, level));
        }),
    );
  const escalation = notice.kind === "approval_sla" || notice.kind === "escalation_72";
  const legacyEvent = escalation
    ? REQUISITION_EVENT_KEYS.escalation
    : notice.needsDecision
      ? notice.stage === "followup"
        ? REQUISITION_EVENT_KEYS.reminder
        : REQUISITION_EVENT_KEYS.awaiting
      : REQUISITION_EVENT_KEYS.decided;
  const delivery = async () => {
    const [who, extra] = await Promise.all([
      people(client, [...destinations.email, ...destinations.whatsapp, ...assigned]),
      !settings.data?.requisition_notification_rules
        ? deps.matrixRecipients(orgId, legacyEvent, { approverId: approver, requesterId: r.raisedBy })
        : { emails: [], users: [] },
    ]);
    if (notice.needsDecision && level) {
      const owners = [...assigned].map(id => who.get(id)?.name).filter(Boolean).join(' or ');
      notice = { ...notice, details: notice.details + ' · Pending with ' + (owners || r.currentApproverName || APPROVAL_LEVEL_LABELS[level]) };
    }
    const message = [notice.details, r.requisitionNo, r.roleTitle].filter(Boolean).join(" · ");
    const body = `<p>${esc(notice.details)}</p>${summaryHtml(r)}`;
    const delivered = new Set<string>();
    const recorded = async (
      id: string,
      channel: "email" | "whatsapp",
      address: string,
      send: () => Promise<void>,
    ) => {
      try {
        await send();
        delivered.add(id);
        await note(client, orgId, r.id, notice.kind, level, channel, address, true, null);
      } catch (error) {
        await note(client, orgId, r.id, notice.kind, level, channel, address, false, String(error));
      }
    };
    const emails = new Map<string, string>();
    const muted=await mutedEmails(client,preferences,eventKey);
    for (const mail of enabled("email") ? extra.emails : []) if(!muted.has(mail.toLowerCase()))emails.set(mail.toLowerCase(), "");
    for (const id of destinations.email) {
      const email = who.get(id)?.email;
      if (email) emails.set(email.toLowerCase(), id);
    }
    for (const [mail, id] of emails) {
      const action = assigned.has(id) && notice.needsDecision;
      const href = (action && links.get(id)) || deps.appUrl + appPath;
      await recorded(id, "email", mail, async () => {
        let template = notice.kind;
        if (notice.stage === "raised" || notice.stage === "review") {
          if (action) template = "awaiting";
          else if (notice.stage === "review") template = "decided_fyi";
          else if (id === hod) template = "department_head";
        } else if (notice.stage === "decided" || (notice.stage === "changes" && notice.kind !== "still_needed")) {
          template = id === r.raisedBy ? "decided" : "decided_fyi";
          if (notice.kind === "approved" && !r.needsDirector && directors.includes(id) && id !== r.raisedBy && id !== notice.reviewerId) {
            template = "director_informed";
          }
        }
        const subject = action && notice.stage !== "followup"
          ? `Hiring request ${r.requisitionNo ?? ""} awaits your approval · ${r.roleTitle}`
          : notice.title;
        const html = action && links.get(id)
          ? body + "<p>This link works once, for 7 days. Sign in with the assigned account.</p>"
          : body;
        const message = workflowEmail(config.outreach, `request_${template}`, subject, html,
          { url: href, label: action ? "Review and decide" : "Open hiring requests" },
          { role: r.roleTitle, department: r.department, recruiter_name: r.raisedByName });
        await deps.sendEmail(mail, message.subject, message.html);
      });
    }
    const phones = new Map<string, Person>();
    for (const person of [...(enabled("whatsapp") ? extra.users : []), ...[...destinations.whatsapp].flatMap((id) => who.get(id) ?? [])]) {
      const phone = digits(person.phone);
      if (phone && permits(preferences,person.id,eventKey)) phones.set(phone, person);
    }
    for (const [phone, person] of phones) {
      const action = assigned.has(person.id) && notice.needsDecision;
      const toRequester = person.id === r.raisedBy && notice.stage === "decided" && CAMPAIGNS.decided;
      const campaign = action
        ? notice.stage === "followup"
          ? CAMPAIGNS.reminder
          : CAMPAIGNS.awaiting
        : toRequester
          ? CAMPAIGNS.decided
          : escalation && CAMPAIGNS.escalation
            ? CAMPAIGNS.escalation
            : CAMPAIGNS.update;
      const params = toRequester
        ? [firstName(person.name), r.requisitionNo ?? "-", r.roleTitle, notice.kind, notice.details]
        : escalation && campaign === CAMPAIGNS.escalation
          ? [r.requisitionNo ?? "-", r.roleTitle, r.currentApproverName ?? "the approver", r.raisedByName ?? "-"]
          : action
            ? [
                firstName(person.name),
                r.requisitionNo ?? "",
                r.roleTitle,
                r.raisedByName ?? "",
                links.get(person.id) ?? deps.appUrl + appPath,
              ]
            : [r.requisitionNo ?? "", r.roleTitle, r.department ?? "-", notice.details];
      await recorded(person.id, "whatsapp", phone, async () => {
        if (!campaign) throw Error("WhatsApp template is not configured");
        await deps.sendWhatsApp(phone, campaign, params, person.name ?? undefined);
      });
    }
    for (const id of directors) if (enabled("app") && !delivered.has(id)) destinations.app.add(id);
    if (deps.notifyInApp && destinations.app.size) {
      const ids = [...destinations.app];
      let failure: string | null = null;
      try {
        await deps.notifyInApp(orgId, ids, { title: notice.title, message, deepLink: appPath });
      } catch (error) {
        failure = String(error);
      }
      const result = await client
        .from(NOTICES)
        .insert(
          ids.map((recipient) => ({
            organization_id: orgId,
            requisition_id: r.id,
            kind: notice.kind,
            level,
            channel: "app",
            recipient,
            ok: failure === null,
            error: failure?.slice(0, 500) ?? null,
          })),
        );
      if (result.error) throw result.error;
      if (failure) throw new Error(failure);
    }
  };
  if (deps.deferDelivery) deps.deferDelivery(delivery);
  else await delivery();
}

/** Owner 2026-11-21: a recruiter is told when they are assigned to a position (Recruitment → Positions). */
export async function notifyRecruiterAssigned(client: SupabaseClient, orgId: string, position: { id: string; title: string }, recruiterId: string, byName: string | null, deps: Pick<NotifyDeps, "sendEmail" | "appUrl"> = defaultNotifyDeps(orgId)): Promise<void> {
  const recruiter = (await people(client, [recruiterId])).get(recruiterId);
  if (!recruiter?.email) return;
  try {
    const { outreach } = await loadRecruitmentConfig(client, orgId);
    if (!channelEnabled(outreach, 'recruiter_assigned', 'email')) return;
    const mail = workflowEmail(outreach, 'recruiter_assigned', `You are the recruiter for ${position.title}`, `<p>Hello ${esc(firstName(recruiter.name))},</p>
      <p>${esc(byName ?? "HR")} made you the recruiter for <strong>${esc(position.title)}</strong>. You will find it under Recruitment → Positions.</p>`,
      { url: `${deps.appUrl}/${orgId}/recruitment?view=positions`, label: 'Open positions' }, { role: position.title });
    await deps.sendEmail(recruiter.email, mail.subject, mail.html);
  } catch (error) {
    console.error("[candidates] recruiter alert failed", error);
  }
}

async function revokeLinks(deps: NotifyDeps, requisitionId: string): Promise<void> {
  try {
    await deps.revokeLinks?.(requisitionId);
  } catch (error) {
    console.error("[candidates] revoking old decision links failed", error);
  }
}

// Everyone involved hears of it (owner 2026-11-24, 23 Nov meeting: "hiring manager, HOD, HR and directors, by mail,
// WhatsApp and in the system") ------------------------------------------------------------------------------------------



/** Deliver the channels selected for this approval transition. */
export function requisitionNotifier(
  client: SupabaseClient,
  orgId: string,
  deps: NotifyDeps = defaultNotifyDeps(orgId),
): RequisitionNotifier {
  return async (event) => {
    const r = event.requisition;
    // The approval transition already includes these informational recipients.
    if (event.kind === "director_informed" || event.kind === "department_head" || event.kind === "raised") return;
    if (event.kind === "awaiting" || (event.kind === "decided" && event.decision !== "resumed"))
      await revokeLinks(deps, r.id);
    let notice: WorkflowNotice;
    if (event.kind === "awaiting") {
      const details = event.initial ? "New hiring request" : (event.progress ?? "Request advanced");
      notice = {
        stage: event.initial ? "raised" : "review",
        settingsKey: event.approvedBy && event.approvedBy + "_approved",
        kind: event.initial ? "raised" : event.resubmitted ? "resubmitted" : "awaiting",
        title: details + " · " + r.roleTitle,
        details,
        needsDecision: true,
      };
    } else if (event.kind === "decided") {
      const decision = event.decision.replaceAll("_", " ");
      notice = {
        stage: ["approved", "rejected"].includes(event.decision) ? "decided" : "changes",
        kind: event.decision,
        reviewerId: event.decision === "sent_back" ? r.currentApproverId : event.decision === "withdrawn" ? null : event.byId,
        title: event.decision === "sent_back" ? `Hiring request ${r.requisitionNo ?? ""} sent back · ${r.roleTitle}` : `For your information: hiring request ${r.requisitionNo ?? ""} ${decision}`,
        details: [event.byName, decision, event.reason, event.decision === "sent_back" ? "Pending with " + (r.currentApproverName || r.raisedByName || "requester") : null].filter(Boolean).join(" · "),
      };
    } else if (event.kind === "role_opened") {
      notice = {
        stage: "opened",
        kind: "role_opened",
        title: "New role open: " + r.roleTitle + " · assign a recruiter",
        details: "Approved position is open for recruiter assignment.",
      };
    } else {
      notice = {
        stage: "changes",
        kind: "still_needed",
        title: "Still needed · " + r.roleTitle,
        details: event.note || "The requester confirmed this role is still needed.",
      };
    }
    try {
      await sendWorkflowNotice(client, orgId, deps, r, notice);
    } finally {
      if (event.kind === "role_opened" && deps.startMatching) await deps.startMatching(orgId, r);
    }
  };
}

/** Which of these notices this request already had at this level. */
async function sentKinds(client: SupabaseClient, orgId: string, requisitionId: string, level: RequisitionLevel): Promise<Set<string>> {
  const { data } = await client.from(NOTICES).select("kind").eq("organization_id", orgId).eq("requisition_id", requisitionId).eq("level", level).eq("ok", true);
  return new Set(((data ?? []) as { kind: string }[]).map((n) => n.kind));
}

/** The notices of these kinds this request had since `since` (any level). */
async function sentSince(client: SupabaseClient, orgId: string, requisitionId: string, kinds: string[], since: string | null): Promise<Set<string>> {
  let q = client.from(NOTICES).select("kind, created_at").eq("organization_id", orgId).eq("requisition_id", requisitionId).in("kind", kinds).eq("ok", true);
  if (since) q = q.gte("created_at", since);
  const { data } = await q;
  return new Set(((data ?? []) as { kind: string }[]).map((n) => n.kind));
}


/**
 * The reminders job (hourly): for every request waiting at a level, a reminder at 24 h and 48 h to its approver and
 * an escalation at 72 h, each once per level; for every request on hold, the spec's A24 chasers (day 15 and 20 to the
 * raiser, day 25 to the HR Head, once each per hold); for every role opened without a recruiter after 48 h, the HR Head
 * (A03, once). Returns what it sent, for the cron's log.
 */
export async function runRequisitionReminders(client: SupabaseClient, orgId: string, deps: NotifyDeps = defaultNotifyDeps(orgId), now = deps.now?.() ?? new Date()): Promise<{ reminders: number; escalations: number; holdChasers: number; unassigned: number }> {
  const { outreach } = await loadRecruitmentConfig(client, orgId);
  const timing = outreach.requisitionTiming;
  const follow = (r: Requisition, kind: string, title: string, needsDecision=false) => sendWorkflowNotice(client,orgId,deps,r,{stage:'followup',kind,title,details:title,needsDecision});
  let reminders = 0;
  let escalations = 0;
  let holdChasers = 0;
  let unassigned = 0;
  if (outreach.holidays.includes(indiaDay(now))) return { reminders, escalations, holdChasers, unassigned };
  for (const { requisition: r, hoursAtLevel } of await waitingRequisitions(client, orgId, now)) {
    const level = r.currentLevel;
    if (!level || !r.currentApproverId) continue;
    const overallOverdue = !!r.submittedAt && workingHoursBetween(new Date(r.submittedAt), now, outreach.holidays) >= outreach.deadlines.requisitionApproval * 24;
    let overallSent = false;
    if (overallOverdue
      && !(await sentSince(client, orgId, r.id, ["approval_sla"], r.submittedAt)).has("approval_sla")) {
      await follow(r,"approval_sla",`Escalation: overall approval overdue: ${r.requisitionNo ?? ""} · ${r.roleTitle}`);
      overallSent = true;
      escalations += 1;
    }
    // Owner 2026-11-24: the department head gets the 24 h reminder; at 48 h the request passes to the HR Head on its own
    // (who is then asked, and reminded and escalated on their own clock).
    if (level === "hod" && hoursAtLevel >= timing.hodDecisionHours) {
      if (await passFromDepartmentHead(client, orgId, r.id, { notify: requisitionNotifier(client, orgId, deps), now: () => now })) escalations += 1;
      continue;
    }
    if (overallSent || (overallOverdue && hoursAtLevel >= timing.escalationHours)) continue;
    const had = await sentKinds(client, orgId, r.id, level);
    if (hoursAtLevel >= timing.escalationHours) {
      if (!had.has("escalation_72")) { await follow(r,"escalation_72","Escalation: hiring request awaits a decision"); escalations += 1; }
      continue;
    }
    const due = ([ [timing.firstReminderHours, "reminder_24"], [timing.secondReminderHours, "reminder_48"] ] as const).filter(([hours]) => hoursAtLevel >= hours).map(([, kind]) => kind);
    // Only the latest due reminder: a request found at 50 h gets the 48 h one, not two.
    const latest = due[due.length - 1];
    if (latest && !had.has(latest)) { await follow(r,latest,"Reminder: hiring request awaits approval",true); reminders += 1; }
  }
  for (const { requisition: r, daysOnHold, confirmedAt } of await heldRequisitions(client, orgId, now)) {
    const had = await sentSince(client, orgId, r.id, ["hold_15", "hold_20", "hold_25"], r.holdSince);
    if (daysOnHold >= timing.holdEscalationDays) {
      if (!had.has("hold_25")) { await follow(r,"hold_25","On hold "+timing.holdEscalationDays+" days: HR review needed"); holdChasers += 1; }
      continue;
    }
    // A raiser who already confirmed it is still needed is not asked again in this hold.
    if (confirmedAt) continue;
    const due = ([ [timing.firstHoldDays, "hold_15"], [timing.secondHoldDays, "hold_20"] ] as const).filter(([days]) => daysOnHold >= days).map(([, kind]) => kind);
    const latest = due[due.length - 1];
    if (latest && !had.has(latest)) { await follow(r,latest,"Is this role still needed?"); holdChasers += 1; }
  }
  for (const r of await unassignedRoles(client, orgId, now, timing.unassignedHours)) {
    if ((await sentSince(client, orgId, r.id, ["unassigned_48"], null)).has("unassigned_48")) continue;
    await follow(r,"unassigned_48","No recruiter yet: "+r.roleTitle);
    unassigned += 1;
  }
  return { reminders, escalations, holdChasers, unassigned };
}
