import type { SupabaseClient } from "@supabase/supabase-js";
import { CandidateActionError } from "./records";
import { allRows } from "./paged-rows";
import { workingHoursBetween } from "./workdays";

export async function requireCompletedInterviews(client: SupabaseClient, orgId: string, positionId: string, candidateId: string) {
  const { error } = await client.rpc("recruitment_require_interviews", { p_org: orgId, p_position: positionId, p_candidate: candidateId });
  if (error) throw new CandidateActionError(error.code === "P4201" ? 409 : 503,
    error.code === "P4201" ? error.message : "Interview selection needs database migration 20261129000004.");
}

export async function managerReviews(client: SupabaseClient, orgId: string, positionId: string) {
  return allRows<{ meta: { memberId?: string; reviewStage?: string; decision?: string; proposedCtc?: number }; created_by: string }>((from, to) => client.from("candidate_actions")
    .select("id, meta, created_by").eq("organization_id", orgId).eq("position_id", positionId)
    .contains("meta", { kind: "hiring_manager_review" }).order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to));
}

export interface PlannedInterview { round: string | null; status: string; at: string; status_at: string | null }
export function overdueInterviewRounds(plan: string[], interviews: PlannedInterview[], enteredAt: string, now: Date, days: number, holidays: readonly string[]) {
  const overdue: { round: string; since: string }[] = [];
  for (let index = 0; index < plan.length; index++) {
    const round = plan[index];
    const matches = (name: string) => interviews.filter(i => i.round?.trim().toLowerCase() === name.toLowerCase());
    if (matches(round).some(i => i.status === "scheduled" || i.status === "done")) continue;
    const previous = index ? matches(plan[index - 1]).filter(i => i.status === "done").sort((a, b) => +new Date(b.status_at ?? b.at) - +new Date(a.status_at ?? a.at))[0] : null;
    if (index && !previous) continue;
    const since = previous?.status_at ?? previous?.at ?? enteredAt;
    if (workingHoursBetween(new Date(since), now, holidays) >= days * 24) overdue.push({ round, since });
  }
  return overdue;
}
