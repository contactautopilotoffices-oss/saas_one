import { NextRequest, NextResponse } from "next/server";
import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { generateMonthlyRecruitmentPack, monthlyReportOrgs } from "@/backend/lib/candidates/monthly-recruitment";
import { generateRetentionQueue, retentionOrganisations } from "@/backend/lib/candidates/retention";
import { indiaWeekday } from "@/backend/lib/candidates/workdays";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const now = new Date();
  if (indiaWeekday(now) === 0) return NextResponse.json({ generated: 0, failed: 0 });
  const admin = getCandidatesAdmin();
  let generated = 0;
  let failed = 0;
  let flaggedForRetention = 0;
  const [monthly, retention] = await Promise.all([monthlyReportOrgs(admin), retentionOrganisations(admin)]);
  for (const orgId of retention) {
    if (Date.now() - +now >= 45_000) break;
    try { flaggedForRetention += await generateRetentionQueue(admin, orgId, now); }
    catch (error) { failed += 1; console.error(`[candidates] retention queue failed for ${orgId}`, error); }
  }
  for (const orgId of monthly) {
    if (Date.now() - +now >= 50_000) break;
    try {
      if (await generateMonthlyRecruitmentPack(admin, orgId, now)) generated += 1;
    } catch (error) {
      failed += 1;
      console.error(`[candidates] monthly recruitment pack failed for ${orgId}`, error);
    }
  }
  return NextResponse.json({ generated, flaggedForRetention, failed }, { status: failed ? 500 : 200 });
}
