import type { NextRequest } from 'next/server';
import { candidateApprovalPage } from '../../_lib/candidate-approval-page';

export const dynamic = 'force-dynamic';
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  return candidateApprovalPage(request, (await params).token, 'salary');
}
export const POST = GET;
