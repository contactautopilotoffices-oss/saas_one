import {defaultEmail,emailSchema,defaultWhatsApp,whatsappSchema} from '@/backend/lib/candidates/leadership-template';
import {leadership,dispatchAlerts} from '@/backend/lib/candidates/leadership';
import {defaultFlowDeps} from '@/backend/lib/candidates/hiring';
import { after, NextResponse } from "next/server";

import { inviteSettings } from '@/backend/lib/candidates/interview-invite';
import { loadRecruitmentConfig } from '@/backend/lib/candidates/requisitions';
import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { resolveCandidateAccess } from "@/backend/lib/candidates/access";
import { canApproveOrganizationAccess } from "@/backend/lib/users/managementRoles";
import { ensureInterviewAnalysis, meetingLinkKnownMissing } from "@/backend/lib/candidates/interview-analysis";
import { listScorecardInterviews } from "@/backend/lib/candidates/hiring";
import { defaultInterviewDeps, interviewPanelPeople, listInterviews, scheduleInterview } from "@/backend/lib/candidates/interviews";
import { interviewsBetween } from "@/backend/lib/candidates/recruitment-dashboard";
import { describeClashes, interviewBusyTimes, suggestInterviewSlots } from "@/backend/lib/candidates/interview-availability";
import { directoryInterviewers } from "@/backend/lib/candidates/interviewer-directory";
import { getRecord } from "@/backend/lib/candidates/records";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, requirePositionOwner, UUID } from "../_lib/auth";

export const runtime = "nodejs";

/**
 * Interviews (owner 2026-11-19). GET: the candidate's interviews, newest first, each with its video meeting's notes
 * once written (query: orgId, candidateId; or people=1 for the interviewers to pick from).
 * Owner 2026-11-25: or from + to (ISO instants, up to 42 days) for every interview in that span, for the calendar.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const params = url.searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"), "hr");
  if (auth.error) return auth.error;
  try {
    if(params.has('leadership')){
      const position=params.get('leadership')!;
      if(!UUID.test(position))return NextResponse.json({error:'Invalid position.'},{status:400});
      await requirePositionOwner(auth,position);
      const {data,error}=await auth.admin.from('candidate_positions').select('department,title').eq('organization_id',auth.orgId).eq('id',position).single();
      if(error)throw error;
      const [directory, settings] = await Promise.all([
        leadership(auth.admin, auth.orgId, data.department, 'directory'),
        auth.admin.from('organization_settings').select('interview_leadership_email,interview_leadership_whatsapp').eq('organization_id',auth.orgId).maybeSingle(),
      ]);
      if (settings.error) throw settings.error;
      const email = emailSchema.safeParse(settings.data?.interview_leadership_email).data ?? defaultEmail;
      const whatsapp = whatsappSchema.safeParse(settings.data?.interview_leadership_whatsapp).data ?? defaultWhatsApp;
      return NextResponse.json({...data,whatsapp,directory,people:directory.filter(p=>p.automatic),email,canConfigure:resolveCandidateAccess(auth.roles,'configure')},{headers:{'Cache-Control':'private, no-store'}});
    }
    if (params.get("slots") === "1") {
      const panel = (params.get("panel") || "").split(",").filter(Boolean).map(id => id.toLowerCase());
      const from = new Date(params.get("from") || Date.now());
      const positionId = params.get("positionId") || "";
      const applicationId = params.get("applicationId") || "";
      if (panel.length > 10 || panel.some(id => !UUID.test(id)) || !UUID.test(positionId) || !UUID.test(applicationId) || !Number.isFinite(+from)) {
        return NextResponse.json({ error: "Choose the position, candidate, panel and a valid starting time." }, { status: 400 });
      }
      await requirePositionOwner(auth, positionId);
      const people = panel.length ? await directoryInterviewers(auth.admin, auth.orgId, panel) : [];
      if (panel.some(id => !people.some(p => p.id === id))) return NextResponse.json({ error: "Choose panel members from the interviewer list." }, { status: 400 });
      const record = await getRecord(auth.admin, auth.orgId, applicationId);
      // Owner 2026-12-17: the scheduler's planned length (minutes), and with `to` (up to 42 days on) who is busy when,
      // named, for its calendar and time list.
      const minutes = Number(params.get("length") || 60);
      const length = (Number.isInteger(minutes) && minutes >= 5 && minutes <= 480 ? minutes : 60) * 60_000;
      const slots = await suggestInterviewSlots(auth.admin, auth.orgId, panel, record.candidateId, from, new Date(), length);
      const to = params.get("to") ? new Date(params.get("to") as string) : null;
      if (!to || !Number.isFinite(+to) || +to <= +from || +to - +from > 42 * 86_400_000) return NextResponse.json({ slots });
      const names = new Map(people.map(p => [p.id, p.name]));
      const busy = (await interviewBusyTimes(auth.admin, auth.orgId, panel, record.candidateId, from, to)).map(b => ({
        start: new Date(b.start).toISOString(), end: new Date(b.end).toISOString(),
        who: [...(b.candidate ? [record.fullName] : []), ...b.people.map(id => names.get(id) ?? "A panel member")],
        what: describeClashes([b], names, record.fullName),
      }));
      return NextResponse.json({ slots, busy });
    }
    if (["1", "organization"].includes(params.get("people") ?? "")) {
      const includeInactive = params.get("includeInactive") === "1";
      const canReactivate = auth.roles.isMasterAdmin || auth.roles.orgRoles.some(canApproveOrganizationAccess);
      const people = await interviewPanelPeople(auth.admin, auth.orgId, includeInactive, canReactivate);
      if (params.get('invitePreview') === '1') {
        const [{outreach}, by] = await Promise.all([loadRecruitmentConfig(auth.admin, auth.orgId), actorFor(auth.admin, auth.user)]);
        return NextResponse.json({ people, settings: inviteSettings(outreach, by.name) });
      }
      return NextResponse.json({ people });
    }
    const from = params.get("from");
    const to = params.get("to");
    if (from || to) {
      const span = [new Date(from ?? ""), new Date(to ?? "")];
      if (span.some((d) => Number.isNaN(d.getTime()))) return NextResponse.json({ error: "from and to must be dates" }, { status: 400 });
      return NextResponse.json({ interviews: await interviewsBetween(auth.admin, auth.orgId, span[0], span[1], { userId: auth.user.id, all: resolveCandidateAccess(auth.roles, "configure"),mine:params.get("scope")==="mine" }) });
    }
    const candidateId = params.get("candidateId") ?? "";
    if (!UUID.test(candidateId)) return NextResponse.json({ error: "candidateId is required" }, { status: 400 });
    if (params.get("view") === "scorecards") {
      return NextResponse.json({ interviews: await listScorecardInterviews(auth.admin, auth.orgId, candidateId.toLowerCase()) });
    }
    const {lockedInterviewAnalysis}=await import('@/backend/lib/candidates/interview-feedback');
    const locked=new Set((await lockedInterviewAnalysis(auth.admin,auth.orgId,auth.user.id,candidateId.toLowerCase())).map(i=>i.meeting_id));
    const interviews = await listInterviews(auth.admin, auth.orgId, candidateId.toLowerCase(), defaultInterviewDeps(url.origin, auth.orgId).appUrl);
    for(const iv of interviews) if(iv.meetingId && locked.has(iv.meetingId)) delete iv.analysis;
    if (!meetingLinkKnownMissing()) {
      const pending = [...new Set(interviews.flatMap(i => i.meetingId && i.meeting?.status === "ready" && (!i.analysis || i.analysis.status === "uploaded") ? [i.meetingId] : []))].slice(0, 3);
      if (pending.length) {
        after(async () => {
          for (const meetingId of pending) {
            await ensureInterviewAnalysis(auth.admin, meetingId, { orgId: auth.orgId });
          }
        });
      }
    }
    return NextResponse.json({ interviews });
  } catch (error) {
    return errorResponse(error, "Couldn't load the interviews");
  }
}

/**
 * Schedule an interview: { orgId, applicationId, positionId, round, at ("2026-11-21T11:00", India time), mode
 * (online | in_person), venue?, interviewerIds?, note?, moveTo?, notify: { whatsapp, email, interviewers } }.
 * Online creates a video meeting. Invites go only where HR ticked.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  if (Array.isArray(body.leadershipIds) && body.leadershipIds.length && !resolveCandidateAccess(auth.roles,"hr")) return NextResponse.json({error:"HR access required."},{status:403});
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    await requirePositionOwner(auth, body.positionId);
    const fields = { ...body };
    delete fields.orgId;
    const result = await scheduleInterview(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), fields, defaultInterviewDeps(new URL(request.url).origin, auth.orgId));
    const id=result.interview?.followUpId;
    if(id&&Array.isArray(body.leadershipIds)&&body.leadershipIds.length)after(()=>dispatchAlerts(auth.admin,org=>defaultFlowDeps(org,new URL(request.url).origin),Date.now()+30000,id));
    return NextResponse.json(result);
  } catch (error) {
    return errorResponse(error, "Couldn't schedule the interview");
  }
}

export async function PATCH(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, 'configure');
  if (auth.error) return auth.error;
  const limited = rateLimited('write',auth.user.id,WRITE_RATE_LIMIT);
  if (limited) return limited;
  const isWhatsApp = body.whatsapp !== undefined;
  const template = isWhatsApp ? whatsappSchema.safeParse(body.whatsapp) : emailSchema.safeParse(body.email);
  if (!template.success) return NextResponse.json({error:'Check your template and its fields.'},{status:400});
  try {
    const {error} = await auth.admin.from('organization_settings').upsert({
      organization_id:auth.orgId, [isWhatsApp?'interview_leadership_whatsapp':'interview_leadership_email']:template.data,
    },{onConflict:'organization_id'});
    if (error) throw error;
    return NextResponse.json({ok:true});
  } catch (error) {
    return errorResponse(error, "Couldn't save the default template");
  }
}
