import { after, NextResponse } from "next/server";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { moveMember, removeMember } from "@/backend/lib/candidates/positions";
import { loadRecruitmentConfig } from "@/backend/lib/candidates/requisitions";
import { defaultFlowDeps } from "@/backend/lib/candidates/hiring";
import { runRecruitmentFollowups, startsDecisionFollowup } from "@/backend/lib/candidates/recruitment-followups";
import { onStageMove } from "@/backend/lib/candidates/screening";
import { stageNotification } from "@/backend/lib/candidates/outreach-settings";
import type { StageNotification } from "@/backend/lib/candidates/types";
import { positionStageList } from "@/backend/lib/candidates/pipeline-workflow-store";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, requirePositionOwner, UUID } from "../../../../_lib/auth";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; memberId: string }> };

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/** Move one person: { orgId, stage, remark?, expectedStage? }. */
export async function PATCH(request: Request, { params }: Params) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const { id, memberId } = await params;
  if (!UUID.test(id) || !UUID.test(memberId)) return notFound();
  const expectedStage = body.expectedStage;
  if (expectedStage !== undefined && typeof expectedStage !== "string") return NextResponse.json({ error: "Invalid current stage." }, { status: 400 });
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    await requirePositionOwner(auth, id);
    const by = await actorFor(auth.admin, auth.user);
    const member = await moveMember(auth.admin, auth.orgId, by, id, memberId, body.stage, body.remark, expectedStage);
    if (startsDecisionFollowup(member.stage)) {
      after(async () => {
        try {
          await runRecruitmentFollowups(auth.admin, auth.orgId, defaultFlowDeps(auth.orgId), new Date(), { positionId: id, memberId });
        } catch (error) {
          console.error("[candidates] immediate decision follow-up failed", error);
        }
      });
    }
    let screening: Awaited<ReturnType<typeof onStageMove>> = null;
    try {
      screening = await onStageMove(auth.admin, auth.orgId, by, id, member);
    } catch (error) {
      console.error("[candidates] screening after a move failed", error);
      screening = { status: "failed", note: "The stage was saved, but screening could not be started. Retry from the Calls tab." };
    }
    let notification: StageNotification | null = null;
    try {
      const [list, config] = await Promise.all([positionStageList(auth.admin, auth.orgId, id), loadRecruitmentConfig(auth.admin, auth.orgId)]);
      const stage = list.stages.find((s) => s.key === member.stage);
      if (stage) notification = stageNotification(stage, list.source !== "legacy", config.outreach.rejectionEmailTemplateId);
    } catch { /* The stage move is already saved. */ }
    return NextResponse.json({ member, notification, screening });
  } catch (error) {
    return errorResponse(error, "Couldn't move the candidate");
  }
}

/** Take one person out of the position: { orgId, remark? }. */
export async function DELETE(request: Request, { params }: Params) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const { id, memberId } = await params;
  if (!UUID.test(id) || !UUID.test(memberId)) return notFound();
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    await requirePositionOwner(auth, id);
    await removeMember(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), id, memberId, body.remark);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error, "Couldn't remove from the position");
  }
}
