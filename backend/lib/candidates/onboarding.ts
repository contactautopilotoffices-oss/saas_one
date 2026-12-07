import { channelEnabled } from "./hrms-notifications";
import { workflowEmail } from './workflow-email';
import { loadRecruitmentConfig } from './requisitions';
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Actor } from "./actions";
import { audit, logMessage } from "./audit";
import { canContactCandidate } from "./candidate-consent";
import { companyEmail } from "./company-email";
import { documentInvite } from "./onboarding-documents";
import { retryHandover } from "./hiring";
import { CandidateActionError } from "./records";

const email = z.string().trim().max(254).toLowerCase().pipe(z.email("Enter a valid email address."));
const person = z.object({
  name: z.string().trim().min(1, "Enter the candidate's name.").max(160),
  email,
  role: z.string().trim().min(1, "Enter the role.").max(160),
  department: z.string().trim().max(160).optional(),
  location: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(40).optional(),
});
const kinds = z.enum(["form", "document", "equipment"]);
const item = z.object({
  id: z.uuid(), kind: kinds, label: z.string().trim().min(1, "Name every checklist item.").max(120), required: z.boolean(),
  appointmentLetter: z.literal(true).optional(),
});
const version = { id: z.uuid(), revision: z.number().int().nonnegative() };
export const onboardingInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), person, joiningDate: z.iso.date().nullable() }),
  z.object({ action: z.literal("start"), id: z.uuid().optional(), offerId: z.uuid().optional() })
    .refine(p => Boolean(p.id) !== Boolean(p.offerId), "Choose a candidate or offer."),
  z.object({
    action: z.literal("setup"), ...version, joiningDate: z.iso.date().nullable(), previousJoiningDate: z.iso.date().nullable(),
    reason: z.string().trim().max(1000).optional(),
    items: z.array(item).max(30).refine(items => new Set(items.map(i => i.id)).size === items.length, "Checklist items must be distinct."),
    finalize: z.boolean(),
  }),
  z.object({ action: z.literal("review"), ...version, itemId: z.uuid(),
    status: z.enum(["pending", "received", "verified", "rejected"]), note: z.string().trim().max(500).optional() }),
  z.object({ action: z.literal("activate"), ...version, actualJoiningDate: z.iso.date() }),
  z.object({ action: z.literal("remind"), ...version }),
]);

export type OnboardingAction = z.infer<typeof onboardingInput>;
export type OnboardingItem = z.infer<typeof item> & {
  code?: string;
  status: "pending" | "received" | "verified" | "rejected";
  note?: string | null;
  hasOriginal?: boolean;
  originalId?: string;
  hasSubmission?: boolean;
};
export interface OnboardingRow {
  id: string;
  case_id: string | null;
  offer_id: string | null;
  candidate_id: string | null;
  position_id: string | null;
  offer_status: string | null;
  joining_date: string | null;
  actual_joining_date: string | null;
  portal_enabled: boolean;
  canReviewDocuments?: boolean;
  canReadDocuments?: boolean;
  managed?:boolean;
  person: { name: string; email: string | null; role: string | null; department?: string | null; location?: string | null };
  checklist: OnboardingItem[];
  revision: number;
  started_at: string | null;
  finalized_at: string | null;
  activated_at: string | null;
  employee_profile_id: string | null;
  cancelled: boolean;
  contact_blocked: boolean;
}
const QUEUE = "hr_onboarding_workspace";
const CASES = "recruitment_onboarding_cases";
const columns = "id, case_id, offer_id, candidate_id, position_id, offer_status, joining_date, actual_joining_date, portal_enabled, person, checklist, revision, started_at, finalized_at, activated_at, employee_profile_id, cancelled, contact_blocked";

function check(error: { code?: string; message: string } | null): void {
  if (!error) return;
  if (error.code === "P4000") throw new CandidateActionError(400, error.message);
  if (error.code === "P4040") throw new CandidateActionError(404, error.message);
  if (error.code === "42501") throw new CandidateActionError(403, "You do not have permission for this onboarding action.");
  if (error.code === "P4090") throw new CandidateActionError(409, error.message);
  if (error.code === "23505") throw new CandidateActionError(409, "An employee record changed. Refresh and try again.");
  if (["42P01", "42883", "PGRST202", "PGRST205"].includes(error.code ?? "")) {
    throw new CandidateActionError(503, "Apply the HR onboarding database migration first.");
  }
  throw error;
}

export async function listOnboarding(client: SupabaseClient, orgId: string, actorId?: string): Promise<OnboardingRow[]> {
  const rows: OnboardingRow[] = [];
  const pageSize = 200;
  for (let offset = 0; ; offset += pageSize) {
    // PostgREST can only sort this RPC's result by fields in its projection.
    const query = actorId ? client.rpc("mh2_hr_queue",{p_org:orgId,p_actor:actorId}).select(`${columns}, created_at`) : client.from(QUEUE).select(columns).eq("organization_id", orgId);
    const { data, error } = await query
      .order("created_at", { ascending: false }).order("id").range(offset, offset + pageSize - 1);
    check(error);
    const page = (data ?? []) as OnboardingRow[];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

async function loadCase(client: SupabaseClient, orgId: string, id: string): Promise<OnboardingRow> {
  const { data, error } = await client.from(QUEUE).select(columns).eq("organization_id", orgId).eq("case_id", id).maybeSingle();
  check(error);
  if (!data) throw new CandidateActionError(404, "Onboarding case not found.");
  return data as OnboardingRow;
}

export async function removeOnboarding(client: SupabaseClient, orgId: string, actor: Actor, entryId: string, scoped=false) {
  const { data, error } = scoped ? await client.rpc("mh2_remove_scoped",{p_org:orgId,p_actor:actor.id,p_id:entryId}) : await client.rpc("recruitment_remove_onboarding", { p_org: orgId, p_entry: entryId });
  check(error);
  const removed = Number(data);
  if (removed) await audit(client, orgId, actor, { action: "onboarding", entityType: "onboarding", entityId: entryId,
    detail: "removed from onboarding", after: { removed } });
  return removed;
}

async function sendReminder(client: SupabaseClient, orgId: string, actor: Actor, input: Extract<OnboardingAction, { action: "remind" }>) {
  const row = await loadCase(client, orgId, input.id);
  const pending = row.checklist.filter(i => i.kind !== "equipment" && ["pending", "rejected"].includes(i.status));
  if (row.revision !== input.revision || !row.finalized_at || row.cancelled || row.activated_at || !pending.length) {
    throw new CandidateActionError(409, "Refresh the case and check for forms or documents the candidate still owes.");
  }
  const recipient = email.safeParse(row.person.email);
  if (!recipient.success || row.contact_blocked || (row.candidate_id && !await canContactCandidate(client, orgId, row.candidate_id))) {
    throw new CandidateActionError(409, "This candidate cannot be emailed. Check their email and contact permissions.");
  }
  const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const [{ outreach }, sender] = await Promise.all([loadRecruitmentConfig(client, orgId),
    client.from('users').select('email').eq('id', actor.id).maybeSingle()]);
  check(sender.error);
  if(!channelEnabled(outreach,'onboarding_checklist','email'))throw new CandidateActionError(409,'Onboarding reminders are disabled in HR Configs.');
  const details = `<p>Dear ${escape(row.person.name)},</p><p>Please send the following items to complete onboarding for ${escape(row.person.role || 'your new role')}.</p><ul>${pending.map(i => `<li>${escape(i.label)}${i.note ? `: ${escape(i.note)}` : ''}</li>`).join('')}</ul>`;
  const mail = workflowEmail(outreach, 'onboarding_checklist', `Your onboarding checklist · ${row.person.role || row.person.name}`, details,
    row.portal_enabled ? { url: documentInvite(orgId,row.id,recipient.data), label: 'Open your private checklist' }
      : { url: sender.data?.email ? `mailto:${sender.data.email}` : outreach.companyProfileUrl, label: sender.data?.email ? 'Contact HR' : 'View company profile' },
    {candidate_name: row.person.name, role: row.person.role, recruiter_name: actor.name});
  const message = {
    candidateId: row.candidate_id, channel: "email" as const, kind: "onboarding_reminder",
    recipient: recipient.data, subject: mail.subject, by: actor.name, senderId: actor.id, sourceRef: `onboarding:${input.id}`,
  };
  // Keep the claim on an ambiguous mail failure so a retry cannot immediately send the same email twice.
  const now = new Date();
  const earlier = new Date(+now - 5 * 60_000).toISOString();
  const claim = await client.from(CASES).update({ reminder_attempted_at: now.toISOString() })
    .eq("organization_id", orgId).eq("id", input.id).eq("revision", input.revision)
    .is("activated_at", null).neq("status", "cancelled")
    .or(`reminder_attempted_at.is.null,reminder_attempted_at.lt.${earlier}`).select("id");
  check(claim.error);
  if (!claim.data?.length) throw new CandidateActionError(409, "The case changed or a reminder was just attempted. Try again in five minutes.");

  try {
    await companyEmail(client, orgId, recipient.data, mail.subject, mail.html);
  } catch (error) {
    await logMessage(client, orgId, { ...message, ok: false, error: "Onboarding reminder delivery failed." });
    throw error;
  }
  await logMessage(client, orgId, { ...message, ok: true });
  return row;
}

export async function writeOnboarding(client: SupabaseClient, orgId: string, actor: Actor, input: OnboardingAction): Promise<OnboardingRow> {
  if (input.action === "remind") return sendReminder(client, orgId, actor, input);
  if (input.action === "start" && input.offerId) {
    const { data, error } = await client.from(QUEUE).select("id").eq("organization_id", orgId).eq("offer_id", input.offerId).maybeSingle();
    check(error);
    if (!data) throw new CandidateActionError(404, "Onboarding entry not found. Refresh the list.");
    await retryHandover(client, orgId, input.offerId);
  }
  const { data, error } = await client.rpc("recruitment_write_onboarding", {
    p_org: orgId, p_actor: actor.id, p_name: actor.name, p_input: input,
  });
  check(error);
  const row = await loadCase(client, orgId, data as string);
  await audit(client, orgId, actor, {
    action: "onboarding", entityType: "onboarding", entityId: row.id,
    detail: input.action === "setup" && input.finalize ? "finalized" : input.action,
    after: input.action === "review" ? { itemId: input.itemId, status: input.status } : undefined,
  });
  return row;
}
