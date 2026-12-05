import { NextRequest, NextResponse } from "next/server";
import { canActAtApprovalLevel, candidateRoleFacts } from "@/backend/lib/candidates/access";
import { reviewNotice } from "@/backend/lib/candidates/review-page";
import { createClient } from "@/frontend/utils/supabase/server";

/** A forwarded link must not act as the assigned employee. */
export async function requireAssignedReviewer(request: NextRequest, token: { userId: string; organizationId: string }, level?: string, eligibleRole = canActAtApprovalLevel): Promise<NextResponse | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.id !== token.userId) {
    const login = new URL("/login", request.url);
    if (user) login.searchParams.set("mode", "switch-account");
    login.searchParams.set("redirect", request.nextUrl.pathname + request.nextUrl.search);
    return NextResponse.redirect(login, { status: 303, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  }
  const roles = await candidateRoleFacts(user.id, token.organizationId);
  const unavailable = (message: string, status: number) => new NextResponse(
    reviewNotice({ kind: "error", title: "Review unavailable", message }),
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } },
  );
  if (!roles) return unavailable("We couldn't check your access. Please try again.", 503);
  return roles?.orgRoles.length && (!level || eligibleRole(roles, level)) ? null
    : unavailable("Your account does not currently have access to this review. Contact HR to restore access or reassign the review.", 403);
}
