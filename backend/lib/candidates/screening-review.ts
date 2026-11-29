import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { recordAction, type Actor } from "./actions";
import { allRows } from "./paged-rows";
import { CandidateActionError } from "./records";

const annualCtc = z.number().int().min(0).max(1_000_000_000).nullable();
const ReviewInput = z.object({ note: z.string().trim().min(1, "Record the screening review first.").max(4000),
  currentAnnualCtc: annualCtc, expectedAnnualCtc: annualCtc });
export type ScreeningReview = z.infer<typeof ReviewInput> & { memberId: string; at: string; byName: string | null };

export async function screeningReviews(client: SupabaseClient, orgId: string, positionId?: string, candidateId?: string) {
  const rows = await allRows<{ meta: ScreeningReview; remark: string; created_at: string; created_by_name: string | null }>((from, to) => {
    let query = client.from("candidate_actions").select("id, meta, remark, created_at, created_by_name")
      .eq("organization_id", orgId).eq("action", "remark").contains("meta", { kind: "screening_review" });
    if (positionId) query = query.eq("position_id", positionId);
    if (candidateId) query = query.eq("candidate_id", candidateId);
    return query.order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to);
  });
  const reviews = new Map<string, ScreeningReview>();
  for (const row of rows) if (!reviews.has(row.meta.memberId)) reviews.set(row.meta.memberId,
    { ...row.meta, note: row.remark, at: row.created_at, byName: row.created_by_name });
  return reviews;
}

export async function requireScreeningReview(client: SupabaseClient, orgId: string, positionId: string, candidateId: string, memberId: string) {
  if (!(await screeningReviews(client, orgId, positionId, candidateId)).has(memberId)) {
    throw new CandidateActionError(409, "Complete the screening review in the candidate's Calls tab before moving forward or scheduling an interview.");
  }
}

export async function completeScreeningReview(client: SupabaseClient, orgId: string, by: Actor, memberId: string, body: unknown) {
  const input = ReviewInput.safeParse(body);
  if (!input.success) throw new CandidateActionError(400, input.error.issues[0].message);
  const { data: member, error } = await client.from("candidate_position_members").select("candidate_id, application_id, position_id")
    .eq("organization_id", orgId).eq("id", memberId).is("deleted_at", null).maybeSingle();
  if (error) throw new CandidateActionError(500, "Couldn't load the candidate's position.");
  if (!member) throw new CandidateActionError(404, "This person is no longer in that position.");
  const pay: Record<string, number> = {};
  if (input.data.currentAnnualCtc !== null) pay.current_ctc = input.data.currentAnnualCtc;
  if (input.data.expectedAnnualCtc !== null) pay.expected_ctc = input.data.expectedAnnualCtc;
  if (Object.keys(pay).length) {
    const update = await client.from("candidates").update({ ...pay, updated_by: by.id }).eq("organization_id", orgId).eq("id", member.candidate_id);
    if (update.error) throw new CandidateActionError(503, "Annual CTC needs the candidate search database migration.");
  }
  await recordAction(client, orgId, by, { candidateId: member.candidate_id, applicationId: member.application_id,
    positionId: member.position_id, action: "remark", remark: input.data.note,
    meta: { kind: "screening_review", memberId, currentAnnualCtc: input.data.currentAnnualCtc, expectedAnnualCtc: input.data.expectedAnnualCtc } });
}
