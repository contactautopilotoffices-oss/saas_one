import { NextRequest, NextResponse } from "next/server";
import { canActAtApprovalLevel, candidateRoleFacts } from "@/backend/lib/candidates/access";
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
  if (!roles) return new NextResponse("We couldn't check your access. Please try again.", { status: 503, headers: { "Cache-Control": "no-store" } });
  return roles?.orgRoles.length && (!level || eligibleRole(roles, level)) ? null
    : new NextResponse("Your account does not currently have access to this review. Contact HR to restore access or reassign the review.", { status: 403, headers: { "Cache-Control": "no-store" } });
}
