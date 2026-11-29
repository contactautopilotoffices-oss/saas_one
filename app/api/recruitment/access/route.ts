import { NextResponse } from "next/server";
import { candidateRoleFacts, resolveCandidateAccess } from "@/backend/lib/candidates/access";
import { requireOrgMember } from "../_lib/auth";

export async function GET(request: Request) {
  const auth = await requireOrgMember(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  const roles = await candidateRoleFacts(auth.user.id, auth.orgId, auth.admin);
  if (!roles) return NextResponse.json({ error: "Couldn't load recruitment permissions." }, { status: 503 });
  return NextResponse.json({
    hr: resolveCandidateAccess(roles, "hr"),
    configure: resolveCandidateAccess(roles, "configure"),
    reports: resolveCandidateAccess(roles, "reports"),
    audit: resolveCandidateAccess(roles, "audit"),
    privacy: resolveCandidateAccess(roles, "privacy_review"),
    requests: auth.access.canRaise || (auth.access.headOf?.length ?? 0) > 0 || auth.access.approverLevels.length > 0,
  }, { headers: { "Cache-Control": "private, no-store" } });
}
