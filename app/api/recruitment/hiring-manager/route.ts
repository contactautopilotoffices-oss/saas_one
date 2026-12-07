import { NextResponse } from "next/server";

import { departmentHiringSummary, hiringManagerView, recordHiringManagerDecision } from "@/backend/lib/candidates/hiring-manager";
import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";

import { actorFor, errorResponse, rateLimited, readJson, requireOrgMember } from "../_lib/auth";

export const runtime = "nodejs";

/**
 * The hiring manager's view (owner 2026-11-24): the candidates for the roles this person asked for (or heads, as the
 * department head). Any member may ask; the answer only covers their own requests. No CTC, no AI score, no contact
 * details: see backend/lib/candidates/hiring-manager.ts.
 */
export async function GET(request: Request) {
  const auth = await requireOrgMember(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  try {
    const [positions, departments] = await Promise.all([
      hiringManagerView(auth.admin, auth.orgId, auth.user.id), departmentHiringSummary(auth.admin, auth.orgId, auth.user.id),
    ]);
    return NextResponse.json({ positions, departments });
  } catch (error) {
    return errorResponse(error, "Couldn't load the candidates");
  }
}

export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireOrgMember(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    const result = await recordHiringManagerDecision(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), body);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return errorResponse(error, "Couldn't save the hiring manager review");
  }
}
