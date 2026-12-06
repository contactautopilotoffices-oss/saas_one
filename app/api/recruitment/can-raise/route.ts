import { NextResponse } from "next/server";

import { requireOrgMember } from "../_lib/auth";

export const runtime = "nodejs";

/** Both sidebar flags reflect the named employee grant. */
export async function GET(request: Request) {
  const auth = await requireOrgMember(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  const canRaise = auth.access.canRaise === true;
  return NextResponse.json({ canRaise, canOpen: canRaise });
}
