/**
 * The hiring manager's view (owner 2026-11-24, product safety; 23 Nov meeting: "the hiring manager's opinion stays
 * unbiased"). The manager who raised a hiring request, and the head of its department, see the candidates in that
 * role's pipeline: where each one stands, their experience and current role, the interviews, the panel's scorecards and
 * the assignment they submitted. Never shown here: any salary figure (current, expected or offered CTC), the AI's
 * assignment score, contact details, or the HR team's notes.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { recordAction, type Actor } from "./actions";
import { createOffer, defaultFlowDeps, interviewExtras, type FlowDeps } from "./hiring";
import { managerReviews, requireCompletedInterviews } from "./interview-plan";
import { requireScreeningReview } from "./screening-review";
import { canUseCandidate, candidateConsent, eligibleCandidateIds } from "./candidate-consent";
import { allRows } from "./paged-rows";
import { listMembers, moveMember } from "./positions";
import { CandidateActionError } from "./records";
import { headOfDepartment, loadRecruitmentConfig } from "./requisitions";
import { loadStages } from "./stages";

export interface HmCandidate {
  memberId: string; name: string; stage: string; stageName: string; stageChangedAt: string;
  currentDesignation: string | null; currentOrganization: string | null; totalExpYears: number | null; noticePeriodDays: number | null;
  location: string | null;
  interviews: { round: string | null; at: string; mode: string | null; status: string; scorecards: { panelName: string | null; overall: number | null; recommendation: string | null; comments: string | null }[] }[];
  assignment: { title: string; status: string; submittedAt: string | null; submissionLink: string | null } | null;
  canDecide: boolean;
  reviewStage?: string;
}
export interface HmPosition { id: string; title: string; location: string | null; status: string; requisitionNo: string | null; candidates: HmCandidate[] }

/** The positions this person may follow: from the requests they raised, and (as its head) their department's. */
async function positionsFor(client: SupabaseClient, orgId: string, userId: string): Promise<{ id: string; title: string; location: string | null; status: string; requisitionNo: string | null }[]> {
  const { data: reqs, error } = await client.from("recruitment_requisitions").select("position_id, requisition_no")
    .eq("organization_id", orgId).eq("raised_by", userId).not("position_id", "is", null).is("deleted_at", null).limit(500);
  if (error) throw error;
  const mine = (reqs ?? []) as { position_id: string; requisition_no: string | null }[];
  if (!mine.length) return [];
  const reqNo = new Map(mine.map((r) => [r.position_id, r.requisition_no]));
  const { data: pos } = await client.from("candidate_positions").select("id, title, location, status").eq("organization_id", orgId).in("id", [...reqNo.keys()]).is("deleted_at", null);
  return ((pos ?? []) as { id: string; title: string; location: string | null; status: string }[]).map((p) => ({ ...p, requisitionNo: reqNo.get(p.id) ?? null }));
}

export async function hiringManagerView(client: SupabaseClient, orgId: string, userId: string): Promise<HmPosition[]> {
  const positions = await positionsFor(client, orgId, userId);
  if (!positions.length) return [];
  const { stages } = await loadStages(client, orgId);
  const stageName = new Map(stages.map((s) => [s.key, s.name]));
  const out: HmPosition[] = [];
  for (const p of positions) {
    const all = await listMembers(client, orgId, p.id);
    const visible = await eligibleCandidateIds(client, orgId, all.map(m => m.candidateId));
    const members = all.filter(m => visible.has(m.candidateId));
    const reviews = await managerReviews(client, orgId, p.id);
    const candidateIds = members.map((m) => m.candidateId);
    const [{ data: ivs }, { data: asg }] = candidateIds.length ? await Promise.all([
      client.from("recruitment_interviews").select("id, candidate_id, round, at, mode, status").eq("organization_id", orgId).eq("position_id", p.id).in("candidate_id", candidateIds).order("at", { ascending: true }),
      client.from("recruitment_assignments").select("candidate_id, title, status, submitted_at, submission_link, sent_at").eq("organization_id", orgId).eq("position_id", p.id).in("candidate_id", candidateIds).neq("status", "cancelled").order("sent_at", { ascending: false }),
    ]) : [{ data: [] }, { data: [] }];
    const interviews = (ivs ?? []) as { id: string; candidate_id: string; round: string | null; at: string; mode: string | null; status: string }[];
    const extras = interviews.length ? await interviewExtras(client, orgId, interviews.map((i) => i.id)) : new Map();
    const mine = interviews.length ? await client.from("recruitment_scorecards").select("interview_id, submitted_at")
      .eq("organization_id", orgId).eq("panel_user_id", userId).in("interview_id", interviews.map(i => i.id)) : { data: [], error: null };
    if (mine.error) throw mine.error;
    const blind = new Set((mine.data ?? []).filter(c => !c.submitted_at).map(c => c.interview_id));
    const assignments = new Map<string, { title: string; status: string; submitted_at: string | null; submission_link: string | null }>();
    for (const a of (asg ?? []) as { candidate_id: string; title: string; status: string; submitted_at: string | null; submission_link: string | null }[]) if (!assignments.has(a.candidate_id)) assignments.set(a.candidate_id, a);
    out.push({
      ...p,
      candidates: members.map((m) => {
        const r = m.record;
        const a = assignments.get(m.candidateId) ?? null;
        const reviewStage = m.stage === "on_hold" ? reviews.find(r => r.meta.memberId === m.id && r.meta.decision === "hold")?.meta.reviewStage : m.stage;
        return {
          memberId: m.id, name: r?.fullName ?? "Candidate", stage: m.stage, stageName: stageName.get(m.stage) ?? m.stage, stageChangedAt: m.stageChangedAt,
          currentDesignation: r?.currentDesignation ?? null, currentOrganization: r?.currentOrganization ?? null,
          totalExpYears: r?.totalExpMonths != null ? Math.round((r.totalExpMonths / 12) * 10) / 10 : null, noticePeriodDays: r?.noticePeriodDays ?? null,
          location: r?.location ?? null,
          canDecide: p.status === "open" && !!managerTargets(reviewStage ?? ""), reviewStage,
          interviews: interviews.filter((i) => i.candidate_id === m.candidateId).map((i) => ({
            round: i.round, at: i.at, mode: i.mode, status: extras.get(i.id)?.status ?? i.status,
            scorecards: blind.has(i.id) ? [] : (extras.get(i.id)?.scorecards ?? []).filter((c: { submittedAt: string | null }) => c.submittedAt).map((c: { panelName: string | null; overall: number | null; recommendation: string | null; comments: string | null }) => ({ panelName: c.panelName, overall: c.overall, recommendation: c.recommendation, comments: c.comments })),
          })),
          assignment: a ? { title: a.title, status: a.status, submittedAt: a.submitted_at, submissionLink: a.submission_link } : null,
        };
      }),
    });
  }
  return out;
}

const managerTargets = (stage: string) => stage === "l1_pending" ? { select: "l1_select", reject: "l1_reject" }
  : stage === "final_select" ? { select: "salary_pending", reject: "final_reject" } : null;

const Decision = z.object({
  positionId: z.uuid(), memberId: z.uuid(), expectedStage: z.string().min(1).max(40),
  decision: z.enum(["feedback", "select", "hold", "reject"]), note: z.string().trim().max(500),
  proposedCtc: z.number().int().positive().max(1_000_000_000).optional(),
});

export async function recordHiringManagerDecision(client: SupabaseClient, orgId: string, by: Actor, body: unknown, deps: FlowDeps = defaultFlowDeps(orgId)) {
  const parsed = Decision.safeParse(body);
  if (!parsed.success) throw new CandidateActionError(400, "Check the candidate, decision and proposed CTC.");
  const input = parsed.data;
  const [request, position, member] = await Promise.all([
    client.from("recruitment_requisitions").select("id").eq("organization_id", orgId).eq("position_id", input.positionId)
      .eq("raised_by", by.id).eq("status", "approved").is("deleted_at", null).limit(1).maybeSingle(),
    client.from("candidate_positions").select("id").eq("organization_id", orgId).eq("id", input.positionId)
      .eq("status", "open").is("deleted_at", null).maybeSingle(),
    client.from("candidate_position_members").select("id, candidate_id, application_id, stage").eq("organization_id", orgId)
      .eq("position_id", input.positionId).eq("id", input.memberId).is("deleted_at", null).maybeSingle(),
  ]);
  if (request.error || position.error || member.error) throw request.error ?? position.error ?? member.error;
  if (!request.data || !position.data || !member.data) throw new CandidateActionError(404, "That candidate is unavailable for this request.");
  const m = member.data;
  if (!canUseCandidate(await candidateConsent(client, orgId, m.candidate_id))) throw new CandidateActionError(404, "That candidate is unavailable for this request.");
  if (m.stage !== input.expectedStage) throw new CandidateActionError(409, "The candidate's stage changed. Refresh before sending a decision.");
  const previous = m.stage === "on_hold" ? (await managerReviews(client, orgId, input.positionId)).find(r => r.meta.memberId === m.id && r.meta.decision === "hold") : null;
  const reviewStage = m.stage === "on_hold" ? previous?.meta.reviewStage ?? "" : m.stage;
  if (input.decision !== "select" && !input.note) throw new CandidateActionError(400, "Add feedback or a reason for rejecting.");
  if (input.proposedCtc && (input.decision !== "select" || reviewStage !== "final_select")) {
    throw new CandidateActionError(400, "Propose CTC when recording final selection.");
  }
  if (input.decision !== "feedback") {
    const target = input.decision === "hold" && managerTargets(reviewStage) ? "on_hold" : managerTargets(reviewStage)?.[input.decision as "select" | "reject"];
    if (!target) throw new CandidateActionError(409, "This stage is not waiting for a hiring manager decision.");
    if (input.decision === "select") {
      const i = await client.from("recruitment_interviews").select("id").eq("organization_id", orgId).eq("position_id", input.positionId)
        .eq("candidate_id", m.candidate_id).eq("status", "done").limit(1).maybeSingle();
      if (i.error) throw i.error;
      if (!i.data) throw new CandidateActionError(409, "The interview must be marked done before selection.");
      if (reviewStage === "final_select") {
        if (!input.proposedCtc || !m.application_id) throw new CandidateActionError(400, "Give the proposed annual CTC to select the candidate and start offer approval.");
        await requireCompletedInterviews(client, orgId, input.positionId, m.candidate_id);
        await requireScreeningReview(client, orgId, input.positionId, m.candidate_id, m.id);
        const { data: existing, error } = await client.from("recruitment_offers").select("id, proposed_ctc")
          .eq("organization_id", orgId).eq("position_id", input.positionId).eq("candidate_id", m.candidate_id)
          .in("status", ["pending", "approved", "released", "accepted"]).limit(1).maybeSingle();
        if (error) throw error;
        if (existing && Number(existing.proposed_ctc) !== input.proposedCtc) throw new CandidateActionError(409, "An offer already exists with a different CTC. HR must revise it through offer approval.");
        await recordAction(client, orgId, by, { candidateId: m.candidate_id, applicationId: m.application_id, positionId: input.positionId,
          action: "remark", toValue: "Final selection: offer approval requested", remark: input.note || null,
          meta: { kind: "hiring_manager_review", memberId: m.id, reviewStage, decision: "select", proposedCtc: input.proposedCtc } });
        if (!existing) await createOffer(client, orgId, by, { applicationId: m.application_id, positionId: input.positionId, proposedCtc: input.proposedCtc, note: input.note }, deps);
        await moveMember(client, orgId, by, input.positionId, input.memberId, target, input.note || null, input.expectedStage);
        return;
      }
    }
    await moveMember(client, orgId, by, input.positionId, input.memberId, target, input.note || null, input.expectedStage);
  }
  await recordAction(client, orgId, by, {
    candidateId: m.candidate_id, applicationId: m.application_id, positionId: input.positionId, action: "remark",
    toValue: input.proposedCtc ? `Hiring manager proposed ₹${input.proposedCtc.toLocaleString("en-IN")} annual CTC` : "Hiring manager review",
    remark: input.note || null, meta: { kind: "hiring_manager_review", memberId: m.id, reviewStage, decision: input.decision, proposedCtc: input.proposedCtc ?? null },
  });
}

export async function departmentHiringSummary(client: SupabaseClient, orgId: string, userId: string) {
  const config = await loadRecruitmentConfig(client, orgId);
  if (!config.departmentHeads.some(row => row.userId === userId)) return [];
  const requests = await allRows<{ department: string | null; status: string; fulfilment_status: string }>((from, to) =>
    client.from("recruitment_requisitions").select("department, status, fulfilment_status").eq("organization_id", orgId)
      .is("deleted_at", null).order("id").range(from, to));
  const result = new Map<string, { department: string; open: number; waiting: number; onHold: number }>();
  for (const row of requests) {
    if (!row.department || headOfDepartment(config, row.department) !== userId) continue;
    const entry = result.get(row.department) ?? { department: row.department, open: 0, waiting: 0, onHold: 0 };
    if (row.status === "approved" && row.fulfilment_status !== "filled") entry.open += 1;
    if (row.status === "submitted") entry.waiting += 1;
    if (row.status === "on_hold") entry.onHold += 1;
    result.set(row.department, entry);
  }
  return [...result.values()];
}
