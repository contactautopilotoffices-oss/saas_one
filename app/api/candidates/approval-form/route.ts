import { NextResponse } from 'next/server';
import { DEFAULT_APPROVAL_FORM } from '@/backend/lib/candidates/candidate-approval-types';
import { DEFAULT_CTC_FORM } from '@/backend/lib/candidates/ctc-calculator';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { loadRecruitmentConfig, saveCandidateApprovalForm, saveCtcForm } from '@/backend/lib/candidates/requisitions';
import { errorResponse, rateLimited, readJson, requireCandidateAccess } from '../_lib/auth';

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(query.get('orgId'));
  if (auth.error) return auth.error;
  const config = await loadRecruitmentConfig(auth.admin, auth.orgId);
  const fields = query.get('kind') === 'ctc' ? config.ctcForm ?? DEFAULT_CTC_FORM : config.candidateApprovalForm ?? DEFAULT_APPROVAL_FORM;
  return NextResponse.json({ fields }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function PUT(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, 'configure');
  if (auth.error) return auth.error;
  const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    const save = body.kind === 'ctc' ? saveCtcForm : saveCandidateApprovalForm;
    return NextResponse.json({ fields: await save(auth.admin, auth.orgId, body.fields) });
  } catch (error) { return errorResponse(error, 'Could not save the form fields.'); }
}
