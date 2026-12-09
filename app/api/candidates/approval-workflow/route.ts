import { NextResponse } from 'next/server';
import { approvalAction, approvalLetter, candidateApprovalOverview } from '@/backend/lib/candidates/candidate-approval';
import { DEFAULT_APPROVAL_FORM } from '@/backend/lib/candidates/candidate-approval-types';
import { DEFAULT_CTC_FORM } from '@/backend/lib/candidates/ctc-calculator';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { defaultFlowDeps } from '@/backend/lib/candidates/hiring';
import { defaultInterviewDeps } from '@/backend/lib/candidates/interviews';
import { loadRecruitmentConfig } from '@/backend/lib/candidates/requisitions';
import { approvalReviewPreview } from '@/backend/lib/candidates/candidate-approval-review-page';
import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, UUID } from '../_lib/auth';

const headers = { 'Cache-Control': 'private, no-store' };
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(query.get('orgId'), 'hr');
  if (auth.error) return auth.error;
  try {
    const memberId = query.get('memberId') ?? '';
    if (query.get('view') === 'letter' && UUID.test(memberId)) {
      return NextResponse.json(await approvalLetter(auth.admin, auth.orgId, memberId, await actorFor(auth.admin, auth.user)), { headers });
    }
    const candidateId = query.get('candidateId') ?? '';
    if (!UUID.test(candidateId)) return NextResponse.json({ error: 'Choose a candidate.' }, { status: 400, headers });
    const [positions, config] = await Promise.all([
      candidateApprovalOverview(auth.admin, auth.orgId, candidateId), loadRecruitmentConfig(auth.admin, auth.orgId),
    ]);
    const offerEmail = config.outreach.templates.find(t => t.id === 'email_final_offer');
    return NextResponse.json({ positions, offerEmail, company: config.outreach.companyName, fields: config.candidateApprovalForm ?? DEFAULT_APPROVAL_FORM, ctcFields: config.ctcForm ?? DEFAULT_CTC_FORM }, { headers });
  } catch (error) { return errorResponse(error, 'Could not load candidate approvals.'); }
}

export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, 'hr');
  if (auth.error) return auth.error;
  const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  if (typeof body.memberId !== 'string' || !UUID.test(body.memberId) || (body.latestId != null && (typeof body.latestId !== 'string' || !UUID.test(body.latestId)))) {
    return NextResponse.json({ error: 'Choose a valid candidate and approval request.' }, { status: 400, headers });
  }
  try {
    const deps = defaultFlowDeps(auth.orgId);
    const result = await approvalAction(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), body, {
      ...deps,
      createMeeting: defaultInterviewDeps(new URL(request.url).origin, auth.orgId).createMeeting,
      async discardMeeting(userId, meetingId) {
        const { MeetingService } = await import('@/task-manager/meetings/MeetingService');
        await MeetingService.discard(userId, meetingId);
      },
    });
    // Owner 2026-12-09: the preview shows HR the HOD's approval page exactly as it will be rendered.
    if ('page' in result && result.page) {
      const { page, ...preview } = result;
      return NextResponse.json({ ...preview, pageHtml: await approvalReviewPreview(auth.admin, page.organizationId, page.details) }, { headers });
    }
    return NextResponse.json(result, { headers });
  } catch (error) { return errorResponse(error, 'Could not save this recruitment step.'); }
}
