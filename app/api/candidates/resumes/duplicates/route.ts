import { NextResponse } from "next/server";

import { DANGER_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { deleteDuplicates, resumeStorage, updateDuplicates } from "@/backend/lib/candidates/resumes";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess } from "../../_lib/auth";

export const runtime = "nodejs";

/**
 * Many second CVs at once (owner 2026-12-17):
 * - { orgId, action: "update", ids } or { orgId, action: "update", all: true }: the new file becomes the CV. Returns { updated }.
 * - { orgId, action: "delete", ids }: the new copies are deleted and the CV on file kept. Returns { deleted }.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  if (body.action !== "update" && body.action !== "delete") return NextResponse.json({ error: 'Say what to do: "update" or "delete".' }, { status: 400 });
  const limited = rateLimited("danger", auth.user.id, DANGER_RATE_LIMIT);
  if (limited) return limited;
  try {
    const by = await actorFor(auth.admin, auth.user);
    if (body.action === "delete") return NextResponse.json(await deleteDuplicates(auth.admin, resumeStorage(auth.admin), auth.orgId, by, body.ids));
    return NextResponse.json(await updateDuplicates(auth.admin, auth.orgId, by, { ids: body.ids, all: body.all }));
  } catch (error) {
    return errorResponse(error, "Couldn't change the CVs");
  }
}
