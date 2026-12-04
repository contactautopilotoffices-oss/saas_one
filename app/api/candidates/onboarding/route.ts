import { NextResponse } from "next/server";

import { documentFileUrl } from "@/backend/lib/candidates/assignments";
import { audit } from "@/backend/lib/candidates/audit";
import { CANDIDATE_ACCESS_ROLES, WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { listOnboarding, onboardingDocuments, onboardingInput, writeOnboarding } from "@/backend/lib/candidates/onboarding";
import { indiaDay } from "@/backend/lib/candidates/workdays";
import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, UUID } from "../_lib/auth";

export const runtime = "nodejs";

// Recruiters can prepare cases. Employee Directory writes require an HR administrator role.
const canActivate = (roles: string[]) => roles.some(role =>
  role.toLowerCase() !== "recruiter" && (CANDIDATE_ACCESS_ROLES as readonly string[]).includes(role.toLowerCase()));
const noStore = { headers: { "Cache-Control": "private, no-store" } };

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"), "hr");
  if (auth.error) return auth.error;
  const caseId = params.get("caseId");
  const fileId = params.get("fileId");
  try {
    if (caseId || fileId) {
      if (!caseId || !UUID.test(caseId) || (fileId && !UUID.test(fileId))) {
        return NextResponse.json({ error: "Choose an onboarding case." }, { status: 400 });
      }
      const documents = await onboardingDocuments(auth.admin, auth.orgId, caseId);
      if (!fileId) return NextResponse.json({ documents }, noStore);
      if (!documents.some(d => d.id === fileId)) return NextResponse.json({ error: "Document not found." }, { status: 404 });
      const url = await documentFileUrl(auth.admin, auth.orgId, fileId);
      await audit(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), { action: "document_view", entityType: "document", entityId: fileId });
      return NextResponse.redirect(url, { status: 303, ...noStore });
    }
    return NextResponse.json({
      rows: await listOnboarding(auth.admin, auth.orgId), canActivate: canActivate(auth.roles.orgRoles), today: indiaDay(new Date()),
    }, noStore);
  } catch (error) {
    return errorResponse(error, "Couldn't load onboarding.");
  }
}

export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, "hr");
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  const input = onboardingInput.safeParse(body);
  if (!input.success) return NextResponse.json({ error: input.error.issues[0].message }, { status: 400 });
  if (input.data.action === "activate" && !canActivate(auth.roles.orgRoles)) {
    return NextResponse.json({ error: "Only HR administrators can activate employees." }, { status: 403 });
  }
  try {
    const row = await writeOnboarding(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), input.data);
    return NextResponse.json({ row }, noStore);
  } catch (error) {
    return errorResponse(error, input.data.action === "remind" ? "Couldn't send the reminder." : "Couldn't update onboarding.");
  }
}
