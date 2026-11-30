import type { SupabaseClient, User } from "@supabase/supabase-js";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import { candidateRoleFacts, getCandidatesAdmin, type CandidateRoleFacts } from "@/backend/lib/candidates/access";
import { requisitionAccess } from "@/backend/lib/candidates/requisitions";
import type { RequisitionAccess, RecruitmentConfig } from "@/backend/lib/candidates/types";
import { createClient } from "@/frontend/utils/supabase/server";

import { actorFor, errorResponse, rateLimited, readJson, UUID } from "../../candidates/_lib/auth";

export { actorFor, errorResponse, rateLimited, readJson, UUID };

type Access = RequisitionAccess & { config: RecruitmentConfig; member: boolean };
type RecruitmentUser = { user: User; orgId: string; admin: SupabaseClient; error?: never };
type AuthResult =
  | (RecruitmentUser & { access: Access; roles: CandidateRoleFacts })
  | { error: NextResponse };

export async function requireRecruitmentUser(orgId: unknown): Promise<RecruitmentUser | { error: NextResponse }> {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (!user) {
    if (isAuthRetryableFetchError(error)) {
      return { error: NextResponse.json({ error: "Sign-in verification is temporarily unavailable." }, { status: 503 }) };
    }
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  if (typeof orgId !== "string" || !UUID.test(orgId)) return { error: NextResponse.json({ error: "orgId is required" }, { status: 400 }) };
  return { user, orgId, admin: getCandidatesAdmin() };
}

/**
 * Hiring requests (owner 2026-11-17) are for every active member of the organisation: a manager raises one, HR
 * follows all of them, the configured approvers decide. So the check is membership, not the HR-only Candidate Search
 * check; what the person may then do comes back as `access` (requisitions.ts decides the rest).
 */
export async function requireOrgMember(orgId: unknown): Promise<AuthResult> {
  const auth = await requireRecruitmentUser(orgId);
  if (auth.error) return auth;
  const { user, orgId: organizationId, admin } = auth;
  try {
    const facts = candidateRoleFacts(user.id, organizationId, admin);
    const [access, roles] = await Promise.all([requisitionAccess(admin, user.id, organizationId, facts), facts]);
    if (!roles) return { error: NextResponse.json({ error: "Couldn't load recruitment permissions." }, { status: 503 }) };
    if (!access.member) return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
    return { ...auth, access, roles };
  } catch (error) {
    return { error: errorResponse(error, "Couldn't load recruitment permissions.") };
  }
}
