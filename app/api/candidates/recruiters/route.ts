import { NextResponse } from "next/server";

import { recruiterChoices } from "../../recruitment/_lib/people";
import { errorResponse, requireCandidateAccess } from "../_lib/auth";

export const runtime = "nodejs";

/**
 * Who can be a position's recruiter (owner 2026-11-21; spec A03 "assign a recruiter"): the HR team, as in the HR Head
 * dropdown (the Task Manager's Human Resources department, and anyone with an HR role). Query: orgId. { people }.
 */
export async function GET(request: Request) {
  const auth = await requireCandidateAccess(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  try {
    return NextResponse.json(await recruiterChoices(auth.admin, auth.orgId, auth.user.id, auth.roles));
  } catch (error) {
    return errorResponse(error, "Couldn't load the HR team");
  }
}
