import { NextResponse } from "next/server";
import { resolveCandidateAccess } from "@/backend/lib/candidates/access";
import { candidateConsent } from "@/backend/lib/candidates/candidate-consent";
import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { getRetentionPolicy, privacyQueue, reviewCandidatePrivacy, saveRetentionPolicy } from "@/backend/lib/candidates/retention";
import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, UUID } from "../_lib/auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const id = params.get("candidateId");
  const auth = await requireCandidateAccess(params.get("orgId"), id ? "hr" : "privacy_review");
  if (auth.error) return auth.error;
  try {
    if (id) {
      if (!UUID.test(id)) return NextResponse.json({ error: "Candidate not found." }, { status: 404 });
      const candidate = await candidateConsent(auth.admin, auth.orgId, id);
      if (!candidate || candidate.removed_at) return NextResponse.json({ error: "Candidate not found." }, { status: 404 });
      return NextResponse.json({ candidate, canReview: resolveCandidateAccess(auth.roles, "privacy_review") }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const kind = params.get("kind") === "retention" ? "retention" : "consent";
    const page = Math.max(1, Math.min(10000, Math.floor(Number(params.get("page")) || 1)));
    const [policy, queue] = await Promise.all([
      getRetentionPolicy(auth.admin, auth.orgId),
      privacyQueue(auth.admin, auth.orgId, kind, page, params.get("month") ?? undefined),
    ]);
    return NextResponse.json({ policy, queue }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error, "Couldn't load recruitment privacy");
  }
}

export async function PATCH(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, "privacy_review");
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    const actor = await actorFor(auth.admin, auth.user);
    if (body.action === "policy") return NextResponse.json({ policy: await saveRetentionPolicy(auth.admin, auth.orgId, actor, body.policy) });
    await reviewCandidatePrivacy(auth.admin, auth.orgId, actor, body);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error, "Couldn't save the privacy decision");
  }
}
