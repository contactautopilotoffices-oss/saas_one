import { NextResponse } from "next/server";

import { applicationResumeUrl, listApplications, openLink } from "@/backend/lib/candidates/applications";
import { addMembers } from "@/backend/lib/candidates/positions";
import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";

import { actorFor, requirePositionOwner, UUID, errorResponse, rateLimited, readJson, requireCandidateAccess } from "../_lib/auth";

export const runtime = "nodejs";

/*
 * The job application form, for HR (owner 2026-11-24): the applications received, a resume file, and a position's open
 * link for postings. The public form itself is /apply/<token> (app/api/public/apply/[token]).
 */

/** Query: orgId, positionId?, page? → { applications, total, form }; or resume=<id> → a one-time link to that file. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"));
  if (auth.error) return auth.error;
  try {
    if (params.has("unread")) {
      const result = await auth.admin.from("recruitment_applications").select("id", {count:"exact", head:true}).eq("organization_id",auth.orgId).is("read_at",null);
      if (result.error) throw result.error;
      return NextResponse.json({count:result.count ?? 0}, {headers:{"Cache-Control":"no-store"}});
    }
    const resume = params.get("resume");
    if (resume) return NextResponse.json({ url: await applicationResumeUrl(auth.admin, auth.orgId, resume) });
    return NextResponse.json(await listApplications(auth.admin, auth.orgId, {
      positionId: params.get("positionId"), candidateId: params.get("candidateId"), page: Number(params.get("page") || 1),
    }), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error, "Couldn't load the applications");
  }
}

/** { orgId, action: "open-link", positionId | null } → the position's open link (made once). */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    if (body.action === "mark-read" || body.action === "add-to-position") {
      if (typeof body.id !== "string" || !UUID.test(body.id)) return NextResponse.json({error:"Choose an application."},{status:400});
      const query = auth.admin.from("recruitment_applications");
      if (body.action === "mark-read") {
        const result = await query.update({read_at:new Date().toISOString()}).eq("organization_id",auth.orgId).eq("id",body.id).is("read_at",null);
        if (result.error) throw result.error;
      } else {
        const result = await query.select("application_id,position_id").eq("organization_id",auth.orgId).eq("id",body.id).maybeSingle();
        if (result.error) throw result.error;
        if (!result.data?.application_id || !result.data.position_id) return NextResponse.json({error:"This application has no available position."},{status:409});
        await requirePositionOwner(auth,result.data.position_id);
        await addMembers(auth.admin,auth.orgId,await actorFor(auth.admin,auth.user),result.data.position_id,[result.data.application_id]);
      }
      return NextResponse.json({ok:true});
    }
    if (body.action !== "open-link") return NextResponse.json({ error: "Choose open-link." }, { status: 400 });
    const positionId = typeof body.positionId === "string" && body.positionId ? body.positionId : null;
    return NextResponse.json({ link: await openLink(auth.admin, auth.orgId, positionId, auth.user.id) });
  } catch (error) {
    return errorResponse(error, "Couldn't make the link");
  }
}
