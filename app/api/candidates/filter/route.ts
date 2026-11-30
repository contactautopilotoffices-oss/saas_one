import { after, NextResponse } from "next/server";

import { FILTER_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { countSearchMatches, filterRecords, parseFilters } from "@/backend/lib/candidates/filter-search";
import { audit } from "@/backend/lib/candidates/audit";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess } from "../_lib/auth";

export const runtime = "nodejs";

/** The filter panel: { orgId, filters, page, pageSize } -> one page of matching records. No AI, so it answers at once. */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("filter", auth.user.id, FILTER_RATE_LIMIT);
  if (limited) return limited;
  try {
    const filters = parseFilters(body.filters);
    if (body.countOnly === true) return NextResponse.json({ total: await countSearchMatches(auth.admin, auth.orgId, filters) });
    const result = await filterRecords(auth.admin, auth.orgId, filters, Number(body.page) || 1, Number(body.pageSize) || 20, undefined, true);
    if (result.page === 1 && result.total > 0 && result.pageSize > 1) {
      // Read-only search results can return while the audit entry is recorded.
      const by = { id: auth.user.id, name: null, ip: null };
      after(async () => {
        try { Object.assign(by, await actorFor(auth.admin, auth.user)); } catch (error) { console.error("[candidates] search auditor lookup failed", error); }
        await audit(auth.admin, auth.orgId, by, { action: "search", entityType: "candidate_search", after: { count: result.total } });
      });
    }
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error, "Couldn't load candidates");
  }
}
