import { NextResponse } from "next/server";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { linkPositionJd } from "@/backend/lib/candidates/jd-library";
import { deletePosition, getPosition, memberScores, updatePosition } from "@/backend/lib/candidates/positions";
import { notifyRecruiterAssigned } from "@/backend/lib/candidates/requisition-notify";

import { recruiterChoices } from "../../../recruitment/_lib/people";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, requirePositionOwner, UUID } from "../../_lib/auth";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/** One position with its job description. Query: orgId. */
export async function GET(request: Request, { params }: Params) {
  const query = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(query.get("orgId"));
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  try {
    const position = await getPosition(auth.admin, auth.orgId, id);
    const candidateId = query.get("candidateId");
    if (!candidateId || !UUID.test(candidateId)) return NextResponse.json({ position });
    const scores = await memberScores(auth.admin, auth.orgId, id, [candidateId]);
    return NextResponse.json({ position, score: scores.get(candidateId) ?? null });
  } catch (error) {
    return errorResponse(error, "Couldn't load the position");
  }
}

/**
 * Edit a position; { status: "closed" } closes it, { status: "open" } reopens it. Owner 2026-11-21: { recruiterId }
 * assigns the recruiter (someone in the HR team, or null for nobody); the person assigned is told by email.
 */
export async function PATCH(request: Request, { params }: Params) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  const fields = { ...body };
  delete fields.orgId;
  // Owner 2026-11-17: { jdId?, version?, save? } links or saves the position's JD in the library.
  const jdLibrary = fields.jdLibrary;
  delete fields.jdLibrary;
  try {
    await requirePositionOwner(auth, id);
    let added: string[] = [];
    if ('recruiterId' in fields || 'recruiterIds' in fields) {
      const { permitted, people } = await recruiterChoices(auth.admin, auth.orgId, auth.user.id, auth.roles);
      if (!permitted) return NextResponse.json({ error: "HR approval access is required to assign recruiters." }, { status: 403 });
      const ids = 'recruiterIds' in fields ? fields.recruiterIds : fields.recruiterId === null ? [] : [fields.recruiterId];
      if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !UUID.test(id))) return NextResponse.json({ error: 'Choose recruiters from the HR team.' }, { status: 400 });
      const before = await getPosition(auth.admin, auth.orgId, id);
      if (before.status !== 'open') return NextResponse.json({ error: 'This position is closed.' }, { status: 409 });
      added = [...new Set<string>(ids)].filter(id => !before.recruiterIds?.includes(id));
      if (added.some(id => !people.some(p => p.id === id))) return NextResponse.json({ error: 'Choose active members of this HR team.' }, { status: 400 });
      fields.recruiterIds = ids;
      if (fields.expectedUpdatedAt !== undefined && fields.expectedUpdatedAt !== before.updatedAt) return NextResponse.json({error:'The position changed. Reload before assigning recruiters.'},{status:409});
      fields.expectedUpdatedAt = before.updatedAt;
      delete fields.recruiterId;
    }
    const by = await actorFor(auth.admin, auth.user);
    const position = await updatePosition(auth.admin, auth.orgId, id, fields, by);
    await Promise.all(added.filter(id => id !== auth.user.id).map(id => notifyRecruiterAssigned(auth.admin, auth.orgId, position, id, by.name)));
    if (jdLibrary === undefined) return NextResponse.json({ position });
    const link = await linkPositionJd(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), {
      id: position.id, title: position.title, department: position.department,
      jdText: typeof fields.jdText === "string" ? fields.jdText : null, jdFileName: position.jdFileName,
    }, jdLibrary);
    return NextResponse.json({ position: { ...position, jd: link.jd ?? position.jd ?? null }, notice: link.notice });
  } catch (error) {
    return errorResponse(error, "Couldn't save the position");
  }
}

/**
 * Delete a position (owner 2026-11-16): it leaves every list, and the people in its pipeline are taken out, each with
 * an entry in their history. Nothing is erased. Query: orgId.
 */
export async function DELETE(request: Request, { params }: Params) {
  const auth = await requireCandidateAccess(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    await requirePositionOwner(auth, id);
    return NextResponse.json(await deletePosition(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), id));
  } catch (error) {
    return errorResponse(error, "Couldn't delete the position");
  }
}
