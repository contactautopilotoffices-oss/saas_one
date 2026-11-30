import { NextResponse } from "next/server";
import { recruitmentWorkspaceAccess } from "@/backend/lib/candidates/requisitions";
import { errorResponse, requireRecruitmentUser } from "../_lib/auth";

export async function GET(request: Request) {
  try {
    const auth = await requireRecruitmentUser(new URL(request.url).searchParams.get("orgId"));
    if (auth.error) return auth.error;
    const access = await recruitmentWorkspaceAccess(auth.admin, auth.user.id, auth.orgId);
    return NextResponse.json(access, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error, "Couldn't load recruitment permissions.");
  }
}
