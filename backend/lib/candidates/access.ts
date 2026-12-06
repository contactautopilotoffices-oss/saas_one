/**
 * Who may use Candidate Search in an organisation. New, module-only check: it does not change any existing role or
 * permission. Roles are read from the database (never from user_metadata, which users can edit). Fails closed.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/frontend/utils/supabase/admin";
import { CANDIDATE_ACCESS_ROLES, HR_ROLES } from "./config";

let admin: SupabaseClient | undefined;

/** Service-role client. Callers must enforce organisation and operation scope. */
export function getCandidatesAdmin(): SupabaseClient {
  return (admin ??= createAdminClient());
}

export interface CandidateRoleFacts {
  isMasterAdmin: boolean;
  /** Roles of the user's ACTIVE memberships in the organisation being accessed. */
  orgRoles: string[];
}

export type CandidatePermission = "workspace" | "hr" | "candidate_data" | "remove_data" | "privacy_review" | "configure" | "reports" | "audit" | "integrations" | "director";

/** Pure decision, unit-tested. */
export function resolveCandidateAccess({ isMasterAdmin, orgRoles }: CandidateRoleFacts, permission: CandidatePermission = "workspace"): boolean {
  const roles = orgRoles.map(role => role.toLowerCase());
  const head = roles.some(role => ["hr_head", "hr_manager"].includes(role));
  const hr = roles.some(role => (CANDIDATE_ACCESS_ROLES as readonly string[]).includes(role));
  if (permission === "candidate_data") return roles.some(role => HR_ROLES.includes(role));
  if (permission === "remove_data" || permission === "privacy_review" || permission === "configure") return head;
  const director = roles.some(role => ["director", "org_super_admin"].includes(role));
  if (permission === "director") return director;
  if (permission === "reports") return hr || director;
  if (permission === "audit") return head || isMasterAdmin || roles.some(role => ["tech", "org_admin"].includes(role));
  if (permission === "integrations") return hr || isMasterAdmin || roles.some(role => ["tech", "org_admin"].includes(role));
  return hr;
}

export function canActAtApprovalLevel(roles: CandidateRoleFacts | null, level: string): boolean {
  if (!roles?.orgRoles.length) return false;
  // Callers separately require the named department-head assignment.
  if (level === "hod") return true;
  if (level === "director") return resolveCandidateAccess(roles, "director");
  if (roles.orgRoles.every(role => ["tech", "org_admin", "org_super_admin", "system_admin"].includes(role.toLowerCase()))) return false;
  if (level === "hr_head") return resolveCandidateAccess(roles, "configure");
  return level === "hiring_manager";
}

export function canApproveRequisitionAtLevel(roles: CandidateRoleFacts | null, level: string): boolean {
  return (level === "manager" && !!roles?.orgRoles.length) || canActAtApprovalLevel(roles, level) || ((level === "hr_head" || level === "director") &&
    Boolean(roles && (resolveCandidateAccess(roles, "hr") || roles.orgRoles.some(role => role.toLowerCase() === "tech"))));
}

export async function candidateRoleFacts(
  userId: string,
  organizationId: string,
  client: SupabaseClient = getCandidatesAdmin(),
): Promise<CandidateRoleFacts | null> {
  const [userRow, orgRows] = await Promise.all([
    client.from("users").select("is_master_admin").eq("id", userId).maybeSingle(),
    client
      .from("organization_memberships")
      .select("role")
      .eq("user_id", userId)
      .eq("organization_id", organizationId)
      .eq("is_active", true),
  ]);
  if (userRow.error || orgRows.error) {
    console.error("[candidates] failed to read roles", userRow.error ?? orgRows.error);
    return null;
  }
  return {
    isMasterAdmin: Boolean(userRow.data?.is_master_admin),
    orgRoles: (orgRows.data ?? []).map((row) => row.role).filter((role): role is string => Boolean(role)),
  };
}

export async function canManageRecruitmentIntegration(userId: string, organizationId: string, client?: SupabaseClient): Promise<boolean> {
  const facts = await candidateRoleFacts(userId, organizationId, client);
  return facts !== null && resolveCandidateAccess(facts, "integrations");
}
