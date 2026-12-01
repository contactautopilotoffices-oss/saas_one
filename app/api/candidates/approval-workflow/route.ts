import { NextResponse } from 'next/server';
import { approvalAction, approvalLetter, approvalTeams, candidateApprovalOverview } from '@/backend/lib/candidates/candidate-approval';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { defaultFlowDeps } from '@/backend/lib/candidates/hiring';
import { loadRecruitmentConfig } from '@/backend/lib/candidates/requisitions';
import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, UUID } from '../_lib/auth';

const headers = { 'Cache-Control': 'private, no-store' };
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(query.get('orgId'), 'hr');
  if (auth.error) return auth.error;
  try {
    if (query.get('view') === 'teams') {
      const teams = await approvalTeams(auth.admin, auth.orgId);
      const choices = (users: typeof teams.hr) => users.map(({ id, name }) => ({ id, name }));
      return NextResponse.json({ hr: choices(teams.hr), tech: choices(teams.tech) }, { headers });
    }
    const memberId = query.get('memberId') ?? '';
    if (query.get('view') === 'letter' && UUID.test(memberId)) {
      return NextResponse.json(await approvalLetter(auth.admin, auth.orgId, memberId, await actorFor(auth.admin, auth.user)), { headers });
    }
    const candidateId = query.get('candidateId') ?? '';
    if (!UUID.test(candidateId)) return NextResponse.json({ error: 'Choose a candidate.' }, { status: 400, headers });
    const positions = await candidateApprovalOverview(auth.admin, auth.orgId, candidateId);
    const config = positions.some(p => p.stage === 'approval_granted') ? (await loadRecruitmentConfig(auth.admin, auth.orgId)).outreach.offer : null;
    const calculator = config ? { earnings: config.earnings, deductions: config.deductions, benefits: config.benefits } : null;
    return NextResponse.json({ positions, calculator }, { headers });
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
    return NextResponse.json(await approvalAction(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), body, defaultFlowDeps(auth.orgId)), { headers });
  } catch (error) { return errorResponse(error, 'Could not save this recruitment step.'); }
}
