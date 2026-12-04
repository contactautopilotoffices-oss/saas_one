import { NextResponse } from "next/server";

import { CANDIDATE_ACCESS_ROLES, WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { listOnboarding, onboardingInput, removeOnboarding, writeOnboarding } from "@/backend/lib/candidates/onboarding";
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
  if (params.has("caseId") || params.has("fileId")) return NextResponse.json({ error: "Document uploads are closed." }, { status: 410, ...noStore });
  try {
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
  if (body.action === "remove") {
    if (!canActivate(auth.roles.orgRoles)) {
      return NextResponse.json({ error: "Only HR administrators can remove onboarding entries." }, { status: 403 });
    }
    if (typeof body.id !== "string" || !UUID.test(body.id)) return NextResponse.json({ error: "Choose an onboarding entry." }, { status: 400 });
    try {
      const removed = await removeOnboarding(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), body.id);
      return NextResponse.json({ removed }, noStore);
    } catch (error) {
      return errorResponse(error, "Couldn't remove this onboarding entry.");
    }
  }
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
