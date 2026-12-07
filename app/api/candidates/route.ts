import { after, NextResponse } from "next/server";
import { resolveCandidateAccess } from "@/backend/lib/candidates/access";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { addRemark } from "@/backend/lib/candidates/actions";
import { indexPending } from "@/backend/lib/candidates/indexing";
import { createRecord, listRecords } from "@/backend/lib/candidates/records";
import { linkUnmatched } from "@/backend/lib/candidates/resume-text";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, UUID } from "./_lib/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Records, newest change first. Query: orgId, q, status, sheetId (an id or "manual"), deleted=1, page, pageSize. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"));
  if (auth.error) return auth.error;

  const sheetId = params.get("sheetId");
  if (sheetId && sheetId !== "manual" && sheetId !== "resume" && !UUID.test(sheetId)) {
    return NextResponse.json({ error: "Invalid sheetId" }, { status: 400 });
  }
  try {
    const deleted = params.get("deleted") === "1";
    const canRemoveData = resolveCandidateAccess(auth.roles, "candidate_data");
    const list = await listRecords(auth.admin, auth.orgId, {
      distinctCandidates: true,
      q: params.get("q"),
      status: params.get("status"),
      sheetId,
      deleted,
      // Owner 2026-11-15: blacklisted people are hidden unless asked for ("only" or "all").
      blacklisted: params.get("blacklisted") === "only" ? "only" : params.get("blacklisted") === "all" ? "all" : "hide",
      page: Number(params.get("page")) || 1,
      pageSize: Number(params.get("pageSize")) || 50,
    });
    if (deleted && canRemoveData && list.records.length) {
      const { data } = await auth.admin.from("candidates").select("id").eq("organization_id", auth.orgId)
        .in("id", list.records.map(record => record.candidateId))
        .not("removed_at", "is", null).is("removal_completed_at", null);
      return NextResponse.json({ ...list, canRemoveData, pendingRemovalIds: data?.map(candidate => candidate.id) });
    }
    return NextResponse.json({
      ...list,
      canRemoveData,
    });
  } catch (error) {
    return errorResponse(error, "Couldn't load candidates");
  }
}

/** Add a candidate record by hand. A person with the same email or phone gets the new record. */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;

  const fields = { ...body };
  delete fields.orgId;
  try {
    const { record, matchedExisting } = await createRecord(auth.admin, auth.orgId, auth.user.id, fields);
    if (record.remark && record.status !== 'rejected') {
      try {
        await addRemark(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), record.id, record.remark);
      } catch (error) {
        console.error("[candidates] record saved but recruiter remark could not be logged", error);
      }
    }
    after(() => indexPending(auth.admin, auth.orgId));
    // Phase 2: a stored resume with this person's email or phone is linked to them.
    after(() => linkUnmatched(auth.admin, auth.orgId));
    return NextResponse.json({ record, matchedExisting }, { status: 201 });
  } catch (error) {
    return errorResponse(error, "Couldn't save the candidate");
  }
}
