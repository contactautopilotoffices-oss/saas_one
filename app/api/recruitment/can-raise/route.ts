import { NextResponse } from "next/server";

import { pendingRequestCount } from "@/backend/lib/candidates/requisitions";
import { requireOrgMember, errorResponse } from "../_lib/auth";

export const runtime = "nodejs";

/** Both sidebar flags reflect the named employee grant. */
export async function GET(request: Request) {
  const auth = await requireOrgMember(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  const canRaise = auth.access.canRaise === true;
  try {
    return NextResponse.json({ canRaise, canOpen:canRaise, pending:await pendingRequestCount(auth.admin,auth.orgId,auth.user.id,auth.access) },{headers:{'Cache-Control':'private, no-store'}});
  }catch(e){return errorResponse(e,'Could not load pending reviews');}
}
