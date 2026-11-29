import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Actor } from "./actions";
import { allRows } from "./paged-rows";
import { CandidateActionError } from "./records";
import { RECORD_STATUSES, type RecordStatus } from "./types";
import { indiaDay } from "./workdays";

const table = "recruitment_retention_policies";
const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const bases = ["Applied directly", "Referral", "Job portal", "Consultant", "Existing database"] as const;
export type RetentionPolicy = Partial<Record<RecordStatus, number>>;

export async function getRetentionPolicy(client: SupabaseClient, orgId: string): Promise<RetentionPolicy> {
  const { data, error } = await client.from(table).select("days_by_status").eq("organization_id", orgId).maybeSingle();
  if (error && !["42P01", "PGRST205"].includes(error.code)) throw error;
  return (data?.days_by_status ?? {}) as RetentionPolicy;
}

export async function saveRetentionPolicy(client: SupabaseClient, orgId: string, actor: Actor, body: unknown): Promise<RetentionPolicy> {
  const parsed = z.partialRecord(z.enum(RECORD_STATUSES), z.number().int().min(1).max(36500)).safeParse(body);
  if (!parsed.success) throw new CandidateActionError(400, "Enter a whole number of days for each status you want to review.");
  const { error } = await client.rpc("recruitment_set_retention", { p_org: orgId, p_actor: actor.id, p_name: actor.name, p_days: parsed.data });
  if (error) throw error;
  return parsed.data;
}

export async function privacyQueue(client: SupabaseClient, orgId: string, kind: "consent" | "retention", page: number, month?: string) {
  const offset = (page - 1) * 50;
  if (kind === "consent") {
    const { data, error, count } = await client.from("candidates").select("id, full_name, created_at, consent_status", { count: "exact" })
      .eq("organization_id", orgId).eq("consent_status", "pending").is("removed_at", null).is("do_not_contact_at", null)
      .order("created_at").order("id").range(offset, offset + 49);
    if (error) throw error;
    return { month: null, total: count ?? 0, rows: (data ?? []).map(p => ({
      id: p.id as string, name: p.full_name as string, status: p.consent_status as string, at: p.created_at as string,
    })) };
  }
  const selected = month ?? indiaDay(new Date()).slice(0, 7);
  if (!monthPattern.test(selected)) throw new CandidateActionError(400, "Choose a valid retention review month.");
  const { data, error, count } = await client.from("recruitment_retention_queue").select("candidate_id, full_name, status, last_activity_at", { count: "exact" })
    .eq("organization_id", orgId).eq("month", `${selected}-01`).order("last_activity_at").order("candidate_id").range(offset, offset + 49);
  if (error) throw error;
  return { month: selected, total: count ?? 0, rows: (data ?? []).map(p => ({
    id: p.candidate_id as string, name: p.full_name as string, status: p.status as string, at: p.last_activity_at as string,
  })) };
}

const Review = z.object({
  candidateId: z.uuid(), decision: z.enum(["verify", "archive", "keep", "do_not_contact"]),
  basis: z.enum(bases).optional(), date: z.iso.date().optional(), evidence: z.string().trim().max(500).optional(),
  month: z.string().regex(monthPattern).optional(),
});

export async function reviewCandidatePrivacy(client: SupabaseClient, orgId: string, actor: Actor, body: unknown) {
  const result = Review.safeParse(body);
  if (!result.success) throw new CandidateActionError(400, "Check the candidate and privacy decision.");
  const review = result.data;
  const { data, error } = await client.rpc("recruitment_review_privacy", {
    p_org: orgId, p_candidate: review.candidateId, p_actor: actor.id, p_name: actor.name, p_decision: review.decision,
    p_basis: review.basis ?? null, p_date: review.date ? `${review.date}T00:00:00+05:30` : null,
    p_evidence: review.evidence ?? null, p_month: review.month ? `${review.month}-01` : null,
  });
  if (error?.code === "P4220") throw new CandidateActionError(409, error.message);
  if (error) throw error;
  if (!data) throw new CandidateActionError(404, "Candidate not found.");
}

export async function retentionOrganisations(client: SupabaseClient) {
  try {
    return (await allRows<{ organization_id: string }>((a, b) =>
      client.from(table).select("organization_id").order("organization_id").range(a, b))).map(r => r.organization_id);
  } catch (error) {
    if (["42P01", "PGRST205"].includes((error as { code?: string }).code ?? "")) return [];
    throw error;
  }
}

export async function generateRetentionQueue(client: SupabaseClient, orgId: string, now: Date): Promise<number> {
  const { data, error } = await client.rpc("recruitment_run_retention", { p_org: orgId, p_month: `${indiaDay(now).slice(0, 7)}-01` });
  if (error) throw error;
  return Number(data);
}
