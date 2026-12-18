import { NextResponse } from "next/server";

import { recruitmentDashboard, setScorecardDismissed, type DashboardTimings } from "@/backend/lib/candidates/recruitment-dashboard";
import { recruitmentReport } from "@/backend/lib/candidates/recruitment-report";
import { DAY } from "@/backend/lib/candidates/workdays";
import { resolveCandidateAccess } from "@/backend/lib/candidates/access";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { errorResponse, readJson, rateLimited, requireCandidateAccess, UUID } from "../_lib/auth";

export const runtime = "nodejs";

/** The recruitment dashboard (owner 2026-11-21; spec: Today, Roles, Funnel). Query: orgId. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"), "reports");
  if (auth.error) return auth.error;
  try {
    const now = new Date();
    const role = params.get("funnelPosition");
    if (role) {
      if (!UUID.test(role)) return NextResponse.json({ error: "Choose a valid position." }, { status: 400 });
      const { funnel } = await recruitmentReport(auth.admin, auth.orgId, new Date(+now - 90 * DAY), now, role);
      return NextResponse.json({ funnel });
    }
    const hr = resolveCandidateAccess(auth.roles, "hr");
    const timings: DashboardTimings = {};
    const dashboard = await recruitmentDashboard(auth.admin, auth.orgId, now, hr && params.get("hub") === "1",{userId:auth.user.id,roles:auth.roles}, false, timings);
    dashboard.canViewAudit = resolveCandidateAccess(auth.roles, "audit");
    if (!hr) { dashboard.today = { interviews: [], scorecardsPending: [], waiting: [], offersAwaiting: [] }; dashboard.myWork=dashboard.today; dashboard.myInterviewWeek=[]; }
    // Each step's time shows in the browser's Network tab; slow loads are also written to the server log.
    const serverTiming = Object.entries(timings).map(([step, ms]) => `${step.replace(/[^a-z0-9]+/gi, "-")};dur=${ms}`).join(", ");
    if ((timings.total ?? 0) > 5_000) console.warn("[candidates] slow dashboard", { orgId: auth.orgId, hub: params.get("hub") === "1", timings });
    return NextResponse.json(dashboard,{headers:{"Cache-Control":"private, no-store","Server-Timing":serverTiming}});
  } catch (error) {
    return errorResponse(error, "Couldn't load the dashboard");
  }
}

export async function PATCH(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, 'hr');
  if (auth.error) return auth.error;
  const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  if (typeof body.scorecardId !== 'string' || !UUID.test(body.scorecardId) || typeof body.dismissed !== 'boolean')
    return NextResponse.json({ error: 'Invalid scorecard update.' }, { status: 400 });
  try {
    await setScorecardDismissed(auth.admin, auth.orgId, auth.user.id, body.scorecardId, body.dismissed);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error, "Couldn't update scorecard visibility.");
  }
}
