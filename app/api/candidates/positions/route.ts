import { NextResponse } from "next/server";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { resolveCandidateAccess } from "@/backend/lib/candidates/access";
import { openRequisitionPosition } from "@/backend/lib/candidates/requisitions";
import { linkPositionJd } from "@/backend/lib/candidates/jd-library";
import { createPosition, listPositions } from "@/backend/lib/candidates/positions";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, UUID } from "../_lib/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Positions (owner 2026-11-15). Query: orgId, status (open | closed | all; open by default). */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"));
  if (auth.error) return auth.error;
  const status = params.get("status");
  try {
    const yours = params.get("scope") === "mine" && !resolveCandidateAccess(auth.roles, "configure");
    if (params.get("view") === "picker") {
      let picker = auth.admin.from("candidate_positions").select("id, title, designation, department, location, openings")
        .eq("organization_id", auth.orgId).is("deleted_at", null);
      if (status !== "all") picker = picker.eq("status", status === "closed" ? "closed" : "open");
      if (yours) picker = picker.or(`recruiter_ids.cs.{${auth.user.id}},and(recruiter_id.is.null,created_by.eq.${auth.user.id})`);
      const { data, error } = await picker.order("created_at", { ascending: false }).order("id").limit(200);
      if (!error) return NextResponse.json({ positions: data });
      if (!["42703", "PGRST204"].includes(error.code)) throw error;
    }
    const positions = await listPositions(auth.admin, auth.orgId, status === "closed" || status === "all" ? status : "open", false, yours ? auth.user.id : undefined, params.get("view") !== "pipeline");
    if (params.get("view") === "cards" && positions.length && resolveCandidateAccess(auth.roles, "hr")) {
      const { data, error } = await auth.admin.from("recruitment_match_targets").select("position_id,requisition_id,match_id")
        .eq("organization_id", auth.orgId).in("position_id", positions.map(p => p.id)).order("requisition_id");
      if (error) throw error;
      const targets = new Map((data ?? []).map(row => [row.position_id, row]));
      for (const p of positions) {
        const target = targets.get(p.id);
        p.approvedRequisitionId = target?.requisition_id ?? undefined;
        if (p.status === "open") p.matchId = target?.match_id;
      }
    }
    return NextResponse.json({ positions });
  } catch (error) {
    return errorResponse(error, "Couldn't load the positions");
  }
}

/**
 * Save a job description as a position: { orgId, title, location?, department?, jdText?, jdFileName?, filters?, prefer?,
 * targetDays?, jdLibrary? }. jdLibrary (owner 2026-11-17): { jdId?, version?, save? }, the library JD it came from, or
 * save its text to the library. `notice` says when the library could not be updated (the position is saved anyway).
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    const by = await actorFor(auth.admin, auth.user);
    if (body.requisitionId !== undefined) {
      if (typeof body.requisitionId !== "string" || !UUID.test(body.requisitionId)) return NextResponse.json({ error: "Choose a valid hiring request." }, { status: 400 });
      return NextResponse.json({ position: await openRequisitionPosition(auth.admin, auth.orgId, by, body.requisitionId) });
    }
    if (body.recruiterId !== undefined || body.recruiterIds !== undefined) return NextResponse.json({ error: "Assign a recruiter after creating the position." }, { status: 400 });
    const position = await createPosition(auth.admin, auth.orgId, by, body);
    if (body.jdLibrary === undefined) return NextResponse.json({ position });
    const link = await linkPositionJd(auth.admin, auth.orgId, by, {
      id: position.id, title: position.title, department: position.department, jdText: typeof body.jdText === "string" ? body.jdText : null, jdFileName: position.jdFileName,
    }, body.jdLibrary);
    return NextResponse.json({ position: { ...position, jd: link.jd }, notice: link.notice });
  } catch (error) {
    return errorResponse(error, "Couldn't save the position");
  }
}
