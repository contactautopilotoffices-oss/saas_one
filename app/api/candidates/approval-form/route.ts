import { NextResponse } from 'next/server';
import { DEFAULT_APPROVAL_FORM } from '@/backend/lib/candidates/candidate-approval-types';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { loadRecruitmentConfig, saveCandidateApprovalForm } from '@/backend/lib/candidates/requisitions';
import { errorResponse, rateLimited, readJson, requireCandidateAccess } from '../_lib/auth';

export async function GET(request: Request) {
  const auth = await requireCandidateAccess(new URL(request.url).searchParams.get('orgId'));
  if (auth.error) return auth.error;
  const config = await loadRecruitmentConfig(auth.admin, auth.orgId);
  return NextResponse.json({ fields: config.candidateApprovalForm ?? DEFAULT_APPROVAL_FORM }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PUT(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, 'configure');
  if (auth.error) return auth.error;
  const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    return NextResponse.json({ fields: await saveCandidateApprovalForm(auth.admin, auth.orgId, body.fields) });
  } catch (error) { return errorResponse(error, 'Could not save the candidate approval form.'); }
}
