import { NextResponse } from "next/server";

import { z } from "zod";

import { FINAL_COMPARE, RANK_JD_CHARS, SEARCH_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { parseFilters } from "@/backend/lib/candidates/filter-search";
import { PreferSchema } from "@/backend/lib/candidates/query-spec";
import { ChecklistSchema } from "@/backend/lib/candidates/rerank";
import { compareRanked, rankFiltered } from "@/backend/lib/candidates/search";

import { errorResponse, rateLimited, readJson, requireCandidateAccess } from "../_lib/auth";

export const runtime = "nodejs";
// One ranking chain (RERANK_CALL's 100 s budget), or the checklist then the ranking on group 1, or the final comparison.
export const maxDuration = 120;

/** The final comparison (owner 2026-12-16): the best-ranked record ids with their first-pass score and findings. */
const FinalistsSchema = z.array(z.object({
  id: z.string().uuid(),
  score: z.number().min(0).max(100),
  reasons: z.array(z.string().max(300)).max(5).catch([]),
  missing: z.array(z.string().max(300)).max(5).catch([]),
})).min(2).max(FINAL_COMPARE);

/**
 * "Rank with AI": { orgId, filters, prefer, jobText, group?, checklist?, widen? } -> one group of the matched records
 * scored and explained. Group 1 is the first RANK_POOL in the list's order (the response's topN); the page asks for the
 * rest to rank everyone. Against a JD, group 1 also reads the JD into the checklist it returns, and the page sends that
 * checklist with every other group; `widen` ranks anyone with any starred keyword.
 * { orgId, jobText, checklist, compare: [{ id, score, reasons, missing }] } -> { order }: the final comparison.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("search", auth.user.id, SEARCH_RATE_LIMIT);
  if (limited) return limited;
  try {
    const jobText = typeof body.jobText === "string" ? body.jobText.slice(0, RANK_JD_CHARS) : "";
    // A checklist the page sends back is checked again; one that does not fit is read from the JD again.
    const checklist = body.checklist ? ChecklistSchema.safeParse(body.checklist).data ?? null : null;
    if (body.compare !== undefined) {
      const finalists = FinalistsSchema.safeParse(body.compare);
      if (!finalists.success || !jobText.trim() || !checklist) return NextResponse.json({ error: "Nothing to compare." }, { status: 400 });
      return NextResponse.json(await compareRanked(auth.admin, auth.orgId, auth.user.id, jobText, checklist, finalists.data));
    }
    const filters = parseFilters(body.filters);
    const prefer = PreferSchema.catch({}).parse(body.prefer ?? {});
    const group = typeof body.group === "number" && Number.isInteger(body.group) && body.group >= 1 ? body.group : 1;
    return NextResponse.json(await rankFiltered(auth.admin, auth.orgId, auth.user.id, filters, prefer, jobText, {}, group, { checklist, widen: body.widen === true }));
  } catch (error) {
    return errorResponse(error, "The ranking failed. Please try again.");
  }
}
