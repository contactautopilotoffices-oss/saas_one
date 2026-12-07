import { NextRequest, NextResponse } from "next/server";

import { UUID } from "@/app/api/candidates/_lib/auth";
import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { decisionFollowupSummary } from "@/backend/lib/candidates/recruitment-followups";
import { escapeReviewText as esc, reviewPage } from "@/backend/lib/candidates/review-page";
import { createClient } from "@/frontend/utils/supabase/server";

export const runtime = "nodejs";

const headers = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export async function GET(request: NextRequest, { params }: { params: Promise<{ orgId: string; memberId: string }> }) {
  const { orgId, memberId } = await params;
  const unavailable = () => new NextResponse(reviewPage("Recruitment follow-up", '<section class="rf-card"><h1>This follow-up is no longer available</h1></section>'), { status: 404, headers });
  if (!UUID.test(orgId) || !UUID.test(memberId)) return unavailable();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    const login = new URL("/login", request.url);
    login.searchParams.set("redirect", `/api/recruitment/followups/${orgId}/${memberId}`);
    return NextResponse.redirect(login, { headers: { "Cache-Control": "no-store" } });
  }
  try {
    const summary = await decisionFollowupSummary(getCandidatesAdmin(), orgId, memberId, user.id);
    if (!summary) return unavailable();
    return new NextResponse(reviewPage(summary.title, `<section class="rf-card"><h1>${esc(summary.title)}</h1>
      <p>${esc(summary.role)}</p><ul>${summary.lines.map(line => `<li>${esc(line)}</li>`).join("")}</ul></section>`), { headers });
  } catch (error) {
    console.error("[candidates] recruitment follow-up summary failed", error);
    return new NextResponse(reviewPage("Recruitment follow-up", '<section class="rf-card"><h1>Could not load this follow-up</h1></section>'), { status: 500, headers });
  }
}
