import { NextResponse } from "next/server";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { positionSourcing, updatePositionSourcing } from "@/backend/lib/candidates/sourcing";
import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, requirePositionOwner, UUID } from "../../../_lib/auth";

export const runtime = "nodejs";
type Params = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Params) {
  const auth = await requireCandidateAccess(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    return NextResponse.json(await positionSourcing(auth.admin, auth.orgId, id));
  } catch (error) {
    return errorResponse(error, "Couldn't load sourcing and job postings");
  }
}

export async function POST(request: Request, { params }: Params) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    await requirePositionOwner(auth, id);
    return NextResponse.json(await updatePositionSourcing(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), id, body));
  } catch (error) {
    return errorResponse(error, "Couldn't save sourcing and job postings");
  }
}
