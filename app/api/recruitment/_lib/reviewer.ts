import { NextRequest, NextResponse } from "next/server";
import { canActAtApprovalLevel, candidateRoleFacts, getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { rolesOf, managementDirector } from "@/backend/lib/candidates/requisitions";
import { reviewNotice } from "@/backend/lib/candidates/review-page";
import { createClient } from "@/frontend/utils/supabase/server";

/** A forwarded link must not act as the assigned employee. */
export async function requireAssignedReviewer(request: NextRequest, token: { userId: string; organizationId: string }, level?: string, eligibleRole = canActAtApprovalLevel, allowManagement = false): Promise<NextResponse | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.id !== token.userId) {
    const login = new URL("/login", request.url);
    if (user) login.searchParams.set("mode", "switch-account");
    login.searchParams.set("redirect", request.nextUrl.pathname + request.nextUrl.search);
    return NextResponse.redirect(login, { status: 303, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  }
  const unavailable = (message: string, status: number) => new NextResponse(
    reviewNotice({ kind: "error", title: "Review unavailable", message }),
    { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } },
  );
  const lookupError = "We couldn't check your access. Please try again.";
  if (level === "manager" || level === "hod") {
    const roles = await rolesOf(getCandidatesAdmin(), user.id, token.organizationId).catch(() => null);
    if (!roles) return unavailable(lookupError, 503);
    return roles.length ? null : unavailable("An active employee login is required.", 403);
  }
  const roles = await candidateRoleFacts(user.id, token.organizationId);
  if (!roles) return unavailable(lookupError, 503);
  if (allowManagement && level === "director" && !eligibleRole(roles,level)) {
    const member = await managementDirector(getCandidatesAdmin(),token.organizationId,user.id).catch(()=>null);
    if(member === null) return unavailable(lookupError,503);
    if(member) return null;
  }
  return roles.orgRoles.length && (!level || eligibleRole(roles, level)) ? null
    : unavailable("Your account does not currently have access to this review. Contact HR to restore access or reassign the review.", 403);
}
