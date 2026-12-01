import type { SupabaseClient, User } from "@supabase/supabase-js";
import { isIP } from "node:net";
import { headers } from "next/headers";
import { NextResponse } from "next/server";

import { candidateRoleFacts, getCandidatesAdmin, resolveCandidateAccess, type CandidatePermission, type CandidateRoleFacts } from "@/backend/lib/candidates/access";
import { SheetError } from "@/backend/lib/candidates/parse-sheet";
import { CandidateActionError } from "@/backend/lib/candidates/records";
import { createClient } from "@/frontend/utils/supabase/server";
import { checkRateLimit } from "@/frontend/utils/rate-limiter";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AuthResult =
  | { user: User; orgId: string; admin: SupabaseClient; roles: CandidateRoleFacts; error?: never }
  | { error: NextResponse };

/**
 * The signed-in user, allowed to use Candidate Search in `orgId` (HR roles, org super admin, Tech, master admin),
 * plus the service-role client to act with. Otherwise a 400/401/403 response to return as-is.
 */
export async function requireCandidateAccess(orgId: unknown, permission: CandidatePermission = "workspace"): Promise<AuthResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  if (typeof orgId !== "string" || !UUID.test(orgId)) {
    return { error: NextResponse.json({ error: "orgId is required" }, { status: 400 }) };
  }
  const roles = await candidateRoleFacts(user.id, orgId);
  if (!roles || !resolveCandidateAccess(roles, permission)) {
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  }
  return { user, orgId, admin: getCandidatesAdmin(), roles };
}

/**
 * Owner 2026-11-30: "all HR logins must see all pipeline and positions". Every login that reached here already has
 * Recruitment access, so this only checks that the position exists in the organisation; the 2026-11-29 rule that kept a
 * pipeline to its assigned recruiter (or creator) is gone. The Tech "configure" capability still skips the lookup.
 */
export async function requirePositionOwner(auth: Extract<AuthResult, { orgId: string }>, positionId: unknown) {
  if (resolveCandidateAccess(auth.roles, "configure")) return;
  if (typeof positionId !== "string" || !UUID.test(positionId)) throw new CandidateActionError(404, "Choose a position.");
  const { data, error } = await auth.admin.from("candidate_positions").select("id")
    .eq("organization_id", auth.orgId).eq("id", positionId).is("deleted_at", null).maybeSingle();
  if (error) throw error;
  if (!data) throw new CandidateActionError(404, "That position was not found.");
}

export async function requirePositionResource(
  auth: Extract<AuthResult, { orgId: string }>,
  table: "recruitment_interviews" | "recruitment_offers" | "recruitment_assignments" | "recruitment_documents",
  id: unknown,
) {
  if (resolveCandidateAccess(auth.roles, "configure")) return;
  if (typeof id !== "string" || !UUID.test(id)) throw new CandidateActionError(404, "That item was not found.");
  const { data, error } = await auth.admin.from(table).select("position_id")
    .eq("organization_id", auth.orgId).eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data) throw new CandidateActionError(404, "That item was not found.");
  await requirePositionOwner(auth, data.position_id);
}

/**
 * Who is acting, for the candidate's history (owner 2026-11-15): the signed-in person's name from the users table,
 * else the part of their email before the @. Never fails the request.
 */
export async function actorFor(admin: SupabaseClient, user: User): Promise<{ id: string; name: string | null; ip: string | null }> {
  const { data } = await admin.from("users").select("full_name").eq("id", user.id).maybeSingle();
  const name = (data?.full_name as string | null | undefined)?.trim() || user.email?.split("@")[0] || null;
  const h=await headers();
  const ip=h.get("x-forwarded-for")?.split(",")[0].trim()??"";
  return { id: user.id, name, ip:isIP(ip)?ip:null };
}

/** A 429 response if this user went over `limit` for `bucket`, else null. */
export function rateLimited(bucket: string, userId: string, limit: { maxRequests: number; windowMs: number }): NextResponse | null {
  const { allowed, resetTime } = checkRateLimit(`candidates:${bucket}:${userId}`, limit);
  if (allowed) return null;
  return NextResponse.json(
    { error: "Too many requests. Please wait a moment and try again." },
    { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((resetTime - Date.now()) / 1000))) } },
  );
}

/** Turn an error from a candidates action into a JSON response. */
export function errorResponse(error: unknown, fallback: string): NextResponse {
  if (error instanceof CandidateActionError || error instanceof SheetError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error(`[candidates] ${fallback}`, error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}

/** The JSON object body, or a 400 response to return as-is when it is missing or not a JSON object. */
export async function readJson(request: Request): Promise<Record<string, unknown> | NextResponse> {
  try {
    const body = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  return NextResponse.json({ error: "Expected a JSON object body" }, { status: 400 });
}
