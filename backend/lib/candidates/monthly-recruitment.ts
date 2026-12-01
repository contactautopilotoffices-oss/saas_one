import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "./paged-rows";
import { CandidateActionError } from "./records";
import { recruitmentReport } from "./recruitment-report";
import { loadRecruitmentConfig } from "./requisitions";
import type { MonthlyRecruitmentPack } from "./types";
import { isWorkingDay,indiaDay, INDIA_OFFSET } from "./workdays";

const TABLE = "recruitment_monthly_reports";
const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/;
type PackRow = { month: string; generated_at: string; reviewed_at: string | null; report: MonthlyRecruitmentPack["report"] };
const dateOnly = (value: string | Date) => (value instanceof Date ? value.toISOString() : value).slice(0, 10);
const packOf = (row: PackRow): MonthlyRecruitmentPack => ({
  month: dateOnly(row.month).slice(0, 7), generatedAt: row.generated_at, reviewedAt: row.reviewed_at, report: row.report,
});

export async function monthlyReportOrgs(client: SupabaseClient): Promise<string[]> {
  const rows = await allRows<{ organization_id: string }>((a, b) => client.from("candidate_positions").select("organization_id")
    .is("deleted_at", null).order("id").range(a, b));
  return [...new Set(rows.map(r => r.organization_id))];
}

export async function generateMonthlyRecruitmentPack(client: SupabaseClient, orgId: string, now = new Date()): Promise<boolean> {
  const config=await loadRecruitmentConfig(client,orgId);
  if(!isWorkingDay(now,config.outreach.holidays))return false;
  const to = new Date(`${indiaDay(now).slice(0, 7)}-01T00:00:00+05:30`);
  const previous = new Date(+to + INDIA_OFFSET);
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  const from = new Date(+previous - INDIA_OFFSET);
  const month = indiaDay(from);
  const existing = await client.from(TABLE).select("month").eq("organization_id", orgId).eq("month", month).maybeSingle();
  if (existing.error) throw existing.error;
  if (existing.data) return false;
  const report = await recruitmentReport(client, orgId, from, to);
  const { error } = await client.from(TABLE).insert({ organization_id: orgId, month, report, generated_at: now.toISOString() });
  if (error?.code === "23505") return false;
  if (error) throw error;
  return true;
}

export async function canReviewMonthlyPack(client: SupabaseClient, orgId: string, userId: string) {
  const config = await loadRecruitmentConfig(client, orgId);
  if (![config.hrHead.userId, config.hrHead.backupUserId].includes(userId)) return false;
  const { data, error } = await client.from("organization_memberships").select("is_active").eq("organization_id", orgId).eq("user_id", userId);
  if (error) throw error;
  return (data ?? []).some(m => m.is_active !== false);
}

function monthKey(month: string): string {
  if (!monthPattern.test(month)) throw new CandidateActionError(400, "Choose a month in YYYY-MM format.");
  return `${month}-01`;
}

export async function getMonthlyRecruitmentPack(client: SupabaseClient, orgId: string, userId: string, month: string | null) {
  const canReview = await canReviewMonthlyPack(client, orgId, userId);
  const visible = () => {
    const query = client.from(TABLE).select("month, reviewed_at").eq("organization_id", orgId);
    return canReview ? query : query.not("reviewed_at", "is", null);
  };
  const available = await allRows<{ month: string; reviewed_at: string | null }>((a, b) =>
    visible().order("month", { ascending: false }).range(a, b));
  const selected = month ? monthKey(month) : available[0] && dateOnly(available[0].month);
  if (!selected) return { canReview, months: [], pack: null };
  let query = client.from(TABLE).select("month, generated_at, reviewed_at, report").eq("organization_id", orgId).eq("month", selected);
  if (!canReview) query = query.not("reviewed_at", "is", null);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return { canReview, months: available.map(r => dateOnly(r.month).slice(0, 7)), pack: data ? packOf(data as PackRow) : null };
}

export async function reviewMonthlyRecruitmentPack(client: SupabaseClient, orgId: string, userId: string, month: string, now = new Date()) {
  const key = monthKey(month);
  if (!await canReviewMonthlyPack(client, orgId, userId)) throw new CandidateActionError(403, "Only the assigned HR Head or backup can review this pack.");
  const result = await client.from(TABLE).update({ reviewed_at: now.toISOString(), reviewed_by: userId })
    .eq("organization_id", orgId).eq("month", key).is("reviewed_at", null).select("month");
  if (result.error) throw result.error;
  const { pack } = await getMonthlyRecruitmentPack(client, orgId, userId, month);
  if (!pack) throw new CandidateActionError(404, "This month's pack has not been generated yet.");
  return pack;
}
