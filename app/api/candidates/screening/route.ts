import { NextResponse } from "next/server";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { getRecord } from "@/backend/lib/candidates/records";
import { saveChecklist, screeningViews, startScreening } from "@/backend/lib/candidates/screening";
import { completeScreeningReview } from "@/backend/lib/candidates/screening-review";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, requirePositionOwner, UUID } from "../_lib/auth";

export const runtime = "nodejs";

/** Query: orgId, candidateId → { questions, views }. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"));
  if (auth.error) return auth.error;
  try {
    return NextResponse.json(await screeningViews(auth.admin, auth.orgId, params.get("candidateId")));
  } catch (error) {
    return errorResponse(error, "Couldn't load the screening");
  }
}

/** Saves HR’s screening notes or checklist for this candidate and position. */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  if (typeof body.applicationId !== "string" || !UUID.test(body.applicationId) || typeof body.positionId !== "string" || !UUID.test(body.positionId)) {
    return NextResponse.json({ error: "Pick the candidate and the position." }, { status: 400 });
  }
  try {
    await requirePositionOwner(auth, body.positionId);
    const record = await getRecord(auth.admin, auth.orgId, body.applicationId);
      const { data: member, error: memberError } = await auth.admin.from("candidate_position_members").select("id").eq("organization_id", auth.orgId).eq("position_id", body.positionId).eq("candidate_id", record.candidateId).is("deleted_at", null).maybeSingle();
      if (memberError) throw memberError;
      if (!member) return NextResponse.json({ error: "This person is not in that position." }, { status: 400 });
    if (body.action === "complete_review") {
      await completeScreeningReview(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), member.id, body);
      return NextResponse.json({ result: { status: "reviewed", note: null } });
    }
    if (body.action === "save_checklist") return NextResponse.json(await saveChecklist(auth.admin, auth.orgId, auth.user.id, record.candidateId, body.positionId, body));
    if (body.action !== undefined && body.action !== "resend") return NextResponse.json({ error: "Unknown screening action." }, { status: 400 });
    const result = await startScreening(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), {
      positionId: body.positionId, candidateId: record.candidateId, applicationId: record.id, memberId: member.id, manual:true, resend: body.action === "resend",
    });
    return NextResponse.json({ result });
  } catch (error) {
    return errorResponse(error, "Couldn't save the screening");
  }
}
