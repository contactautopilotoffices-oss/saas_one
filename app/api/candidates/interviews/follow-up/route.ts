import {dispatchAlerts} from '@/backend/lib/candidates/leadership';
import { after, NextResponse } from "next/server";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { defaultFlowDeps, rescheduleInterview, setInterviewStatus, shareScorecard } from "@/backend/lib/candidates/hiring";
import { defaultInterviewDeps, inviteInterviewInterviewer } from "@/backend/lib/candidates/interviews";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, requirePositionResource, UUID } from "../../_lib/auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    if (typeof body.scorecardId !== "string" || !UUID.test(body.scorecardId)) return NextResponse.json({ error: "Scorecard not found." }, { status: 404 });
    const { data, error } = await auth.admin.from("recruitment_scorecards").select("interview_id").eq("organization_id", auth.orgId).eq("id", body.scorecardId).maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Scorecard not found." }, { status: 404 });
    await requirePositionResource(auth, "recruitment_interviews", data.interview_id);
    if (body.action === "invite") {
      const sent = await inviteInterviewInterviewer(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), data.interview_id,
        { scorecardId: body.scorecardId }, defaultInterviewDeps(new URL(request.url).origin, auth.orgId));
      return NextResponse.json({ sent });
    }
    const deps = defaultFlowDeps(auth.orgId, new URL(request.url).origin);
    return NextResponse.json(await shareScorecard(auth.admin, auth.orgId, body.scorecardId, body.action, deps), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error, "Could not share this scorecard."); }
}

/**
 * An interview's follow-up (owner 2026-11-21; spec Stage 6, T07, A12): { orgId, id, status: done | no_show | cancelled,
 * reason?, notify? }, { orgId, id, reschedule, reason?, notify? }, or { orgId, id, interviewerId }.
 * Adding sends an invite only to the new interviewer. Cancelling and moving honor the notify option.
 */
export async function PATCH(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    if (typeof body.id !== "string" || !UUID.test(body.id)) return NextResponse.json({ error: "Interview not found." }, { status: 404 });
    const id = body.id.toLowerCase();
    await requirePositionResource(auth, "recruitment_interviews", id);
    const by = await actorFor(auth.admin, auth.user);
    if ("interviewerId" in body) {
      const sent = await inviteInterviewInterviewer(auth.admin, auth.orgId, by, id, { interviewerId: body.interviewerId },
        defaultInterviewDeps(new URL(request.url).origin, auth.orgId));
      return NextResponse.json({ sent });
    }
    const deps = defaultFlowDeps(auth.orgId, new URL(request.url).origin);
    const result = typeof body.reschedule === 'string'
      ? await rescheduleInterview(auth.admin, auth.orgId, by, id, { at: body.reschedule, reason: body.reason, notify: body.notify }, deps)
      : await setInterviewStatus(auth.admin, auth.orgId, by, id, { status: body.status, reason: body.reason, notify: body.notify, scorecardChannel: body.scorecardChannel, scorecardChannels: body.scorecardChannels }, deps);
    if(typeof body.reschedule==='string'||body.status==='cancelled')after(()=>dispatchAlerts(auth.admin,()=>deps,Date.now()+30000,id));
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error, "Couldn't update the interview");
  }
}
