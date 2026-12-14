import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OnboardingRow } from "@/backend/lib/candidates/onboarding";

import { CANDIDATE_ACCESS_ROLES, WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { listOnboarding, onboardingInput, removeOnboarding, writeOnboarding } from "@/backend/lib/candidates/onboarding";
import { indiaDay } from "@/backend/lib/candidates/workdays";
import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, UUID } from "../_lib/auth";

export const runtime = "nodejs";

// Recruiters can prepare cases. Employee Directory writes require an HR administrator role.
const canRemove = (roles: string[]) => roles.some(role =>
  role.toLowerCase() !== "recruiter" && (CANDIDATE_ACCESS_ROLES as readonly string[]).includes(role.toLowerCase()));
const canActivate = (roles: string[]) => roles.some(role => role.toLowerCase() === "hr_ops");
const noStore = { headers: { "Cache-Control": "private, no-store" } };

async function scopeDocumentDetails(db: SupabaseClient, orgId:string, userId:string, rows:OnboardingRow[]) {
  if (!rows.some(r=>r.portal_enabled)) return rows;
  const allowed = new Map<string,boolean>();
  const managed = new Set<string>();
  for (let start = 0; ; start += 200) {
    const {data,error} = await db.rpc("mh2_reviewable_cases",{p_org:orgId,p_actor:userId}).order("id").range(start,start+199);
    if (error) throw error;
    for (const row of data ?? []) {allowed.set(row.id,row.can_review);if(row.managed)managed.add(row.id);}
    if ((data?.length ?? 0) < 200) break;
  }
  return rows.map(row => ({...row,managed:managed.has(row.id),canReadDocuments:allowed.has(row.id),canReviewDocuments:allowed.get(row.id) === true,
    checklist:row.portal_enabled && !allowed.has(row.id) ? row.checklist.map(i=>({...i,note:null})) : row.checklist}));
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"), "hr");
  if (auth.error) return auth.error;
  if (params.has("caseId") || params.has("fileId")) return NextResponse.json({ error: "Document uploads are closed." }, { status: 410, ...noStore });
  try {
    return NextResponse.json({
      workflowEnabled:true, rows: await scopeDocumentDetails(auth.admin,auth.orgId,auth.user.id,await listOnboarding(auth.admin, auth.orgId,auth.user.id)), canActivate: canActivate(auth.roles.orgRoles), canRemove: canRemove(auth.roles.orgRoles), today: indiaDay(new Date()),
    }, noStore);
  } catch (error) {
    return errorResponse(error, "Couldn't load onboarding.");
  }
}

export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, "hr");
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  if (body.action === "remove" || body.action === "remind") {
    if (typeof body.id !== "string" || !UUID.test(body.id)) return NextResponse.json({error:"Choose an onboarding entry."},{status:400});
    const guard = await auth.admin.rpc("mh2_guard_entry",{p_org:auth.orgId,p_actor:auth.user.id,p_id:body.id,p_remove:body.action==="remove"});
    if (guard.error) return NextResponse.json({error:"Open your assigned onboarding case to continue."},{status:guard.error.code==="42501"?403:409});
  }
  if (body.action === "remove") {
    if (!canRemove(auth.roles.orgRoles)) {
      return NextResponse.json({ error: "Only HR administrators can remove onboarding entries." }, { status: 403 });
    }
    if (typeof body.id !== "string" || !UUID.test(body.id)) return NextResponse.json({ error: "Choose an onboarding entry." }, { status: 400 });
    try {
      const removed = await removeOnboarding(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), body.id,true);
      return NextResponse.json({ removed }, noStore);
    } catch (error) {
      return errorResponse(error, "Couldn't remove this onboarding entry.");
    }
  }
  const input = onboardingInput.safeParse(body);
  if (!input.success) return NextResponse.json({ error: input.error.issues[0].message }, { status: 400 });
  if (input.data.action === "activate" && !canActivate(auth.roles.orgRoles)) {
    return NextResponse.json({ error: "Only HR Operations can confirm joining." }, { status: 403 });
  }
  try {
    const row = await writeOnboarding(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), input.data);
    const [scoped] = await scopeDocumentDetails(auth.admin,auth.orgId,auth.user.id,[row]);
    return NextResponse.json({ row:scoped }, noStore);
  } catch (error) {
    return errorResponse(error, input.data.action === "remind" ? "Couldn't send the reminder." : "Couldn't update onboarding.");
  }
}
