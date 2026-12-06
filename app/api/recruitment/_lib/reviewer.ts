import { NextRequest, NextResponse } from "next/server";
import { canActAtApprovalLevel, candidateRoleFacts } from "@/backend/lib/candidates/access";
import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { rolesOf } from "@/backend/lib/candidates/requisitions";
import { createClient } from "@/frontend/utils/supabase/server";

/** A forwarded link must not act as the assigned employee. */
export async function requireAssignedReviewer(request: NextRequest, token: { userId: string; organizationId: string }, level?: string, eligibleRole = canActAtApprovalLevel): Promise<NextResponse | null> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    const login = new URL("/login", request.url);
    login.searchParams.set("redirect", request.nextUrl.pathname + request.nextUrl.search);
    return NextResponse.redirect(login, { status: 303, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  }
  const roles = user.id === token.userId ? await candidateRoleFacts(user.id, token.organizationId) : null;
  if ((level === "manager" || level === "hod") && roles) {
    const internal = (await rolesOf(getCandidatesAdmin(), user.id, token.organizationId)).length > 0;
    if (internal) return null;
    return new NextResponse("An active employee login is required.", { status: 403 });
  }
  return roles?.orgRoles.length && (!level || eligibleRole(roles, level)) ? null
    : new NextResponse("This review requires the assigned account and an active reviewer role.", { status: 403, headers: { "Cache-Control": "no-store" } });
}
