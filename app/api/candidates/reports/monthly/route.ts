import { NextResponse } from "next/server";
import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { requireAudit } from "@/backend/lib/candidates/audit";
import { getMonthlyRecruitmentPack, reviewMonthlyRecruitmentPack } from "@/backend/lib/candidates/monthly-recruitment";
import { recruitmentWorkbook } from "@/backend/lib/candidates/recruitment-workbook";
import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess } from "../../_lib/auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"), "reports");
  if (auth.error) return auth.error;
  try {
    const data = await getMonthlyRecruitmentPack(auth.admin, auth.orgId, auth.user.id, params.get("month"));
    if (params.get("download") !== "1") return NextResponse.json(data, { headers: { "Cache-Control": "private, no-store" } });
    if (!data.pack?.reviewedAt) return NextResponse.json({ error: "The HR Head must review this pack before it can be downloaded." }, { status: 409 });
    const file = await recruitmentWorkbook(data.pack);
    const { openRoles, hires, funnel, metrics } = data.pack.report;
    await requireAudit(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), { action: "export", entityType: "monthly_recruitment_pack",
      after: { month: data.pack.month, count: openRoles.length + hires.length + funnel.length + metrics.sourceEffectiveness.length } });
    return new NextResponse(file, { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="recruitment-${data.pack.month}.xlsx"`,
      "Cache-Control": "private, no-store",
    } });
  } catch (error) {
    return errorResponse(error, "Couldn't load the monthly recruitment pack");
  }
}

export async function PATCH(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, "privacy_review");
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    return NextResponse.json({ pack: await reviewMonthlyRecruitmentPack(auth.admin, auth.orgId, auth.user.id, String(body.month ?? "")) });
  } catch (error) {
    return errorResponse(error, "Couldn't review the monthly recruitment pack");
  }
}
