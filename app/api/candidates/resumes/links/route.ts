import { NextResponse } from "next/server";

import { RESUME_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { resumeLinks, resumeStorage } from "@/backend/lib/candidates/resumes";
import { audit } from "@/backend/lib/candidates/audit";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess } from "../../_lib/auth";

export const runtime = "nodejs";

/** Short-lived download links for up to 100 files: { orgId, ids }. Used by "Download all (ZIP)". */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("resumes", auth.user.id, RESUME_RATE_LIMIT);
  if (limited) return limited;
  try {
    const result = await resumeLinks(auth.admin, resumeStorage(auth.admin), auth.orgId, body.ids);
    if (result.links.length) await audit(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), { action: "resume_download", entityType: "resume", after: { count: result.links.length } });
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error, "Couldn't make the download links");
  }
}
