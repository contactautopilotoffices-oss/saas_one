import { NextResponse } from "next/server";

import { hasHiringFeedback, pendingRequestCount } from "@/backend/lib/candidates/requisitions";
import { requireOrgMember, errorResponse } from "../_lib/auth";

export const runtime = "nodejs";

/** Interviewers and pending approvers may open Hiring independently of the grant to raise requests. */
export async function GET(request: Request) {
  const auth = await requireOrgMember(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  const canRaise = auth.access.canRaise === true;
  try {
    const [pending,feedback]=await Promise.all([pendingRequestCount(auth.admin,auth.orgId,auth.user.id,auth.access),canRaise ? Promise.resolve(false) : hasHiringFeedback(auth.admin,auth.orgId,auth.user.id)]);
    return NextResponse.json({ canRaise, canOpen:canRaise || pending>0 || feedback, pending },{headers:{'Cache-Control':'private, no-store'}});
  }catch(e){return errorResponse(e,'Could not load pending reviews');}
}
