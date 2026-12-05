import { NextResponse } from "next/server";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { removeArchivedPersonData, removePersonData } from "@/backend/lib/candidates/privacy";
import { CandidateActionError, matchingArchivedRecordIds } from "@/backend/lib/candidates/records";
import { ARCHIVE_ERASURE_BATCH, type ArchiveErasureResult } from "@/backend/lib/candidates/types";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, UUID } from "../_lib/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Snapshot the archived records matching the Candidates view before confirmation. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"), "candidate_data");
  if (auth.error) return auth.error;
  const sheetId = params.get("sheetId");
  if (sheetId && sheetId !== "manual" && sheetId !== "resume" && !UUID.test(sheetId)) {
    return NextResponse.json({ error: "Invalid sheetId" }, { status: 400 });
  }
  const blacklist = params.get("blacklisted");
  try {
    const recordIds = await matchingArchivedRecordIds(auth.admin, auth.orgId, {
      q: params.get("q"), status: params.get("status"), sheetId,
      blacklisted: blacklist === "hide" || blacklist === "only" ? blacklist : "all",
    });
    return NextResponse.json({ recordIds });
  } catch (error) {
    return errorResponse(error, "Couldn't load archived profiles for erasure");
  }
}

export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, "candidate_data");
  if (auth.error) return auth.error;
  const limited = rateLimited(body.recordIds === undefined ? "write" : "archive-erasure", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason || reason.length > 500) return NextResponse.json({ error: "Enter a reason for erasure (up to 500 characters)." }, { status: 400 });
  try {
    const actor = await actorFor(auth.admin, auth.user);
    if (body.recordIds === undefined) {
      return NextResponse.json(await removePersonData(auth.admin, auth.orgId, actor, body.candidateId, reason));
    }
    if (!Array.isArray(body.recordIds) || !body.recordIds.length || body.recordIds.length > ARCHIVE_ERASURE_BATCH
      || !body.recordIds.every((id): id is string => typeof id === "string" && UUID.test(id))) {
      return NextResponse.json({ error: "Choose archived profiles to erase." }, { status: 400 });
    }
    const results: ArchiveErasureResult[] = [];
    for (const recordId of new Set<string>(body.recordIds)) {
      try {
        await removeArchivedPersonData(auth.admin, auth.orgId, actor, recordId, reason);
        results.push({ recordId });
      } catch (error) {
        if (!(error instanceof CandidateActionError)) console.error("[candidates] archive erasure failed", error);
        results.push({ recordId, error: error instanceof CandidateActionError ? error.message : "Couldn't erase this profile. Try again." });
      }
    }
    return NextResponse.json({ results });
  } catch (error) {
    return errorResponse(error, "Couldn't remove the data");
  }
}
