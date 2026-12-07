import { NextResponse } from 'next/server';
import { generateRequisitionJd } from '@/backend/lib/candidates/requisition-jd';
import { SEARCH_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { errorResponse, rateLimited, readJson, requireOrgMember } from '../../_lib/auth';

export const runtime = 'nodejs';
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireOrgMember(body.orgId);
  if (auth.error) return auth.error;
  if (!auth.access.canRaise) return NextResponse.json({ error: 'You cannot raise hiring requests.' }, { status: 403 });
  const limited = rateLimited('requisition-jd', auth.user.id, SEARCH_RATE_LIMIT);
  if (limited) return limited;
  try { return NextResponse.json(await generateRequisitionJd(body)); }
  catch (error) { return errorResponse(error, 'Could not generate the job description.'); }
}
