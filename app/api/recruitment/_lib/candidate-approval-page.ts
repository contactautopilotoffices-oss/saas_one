import {createClient} from '@/frontend/utils/supabase/server';
import { NextRequest, NextResponse } from 'next/server';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { openApprovalLink, respondToApprovalLink } from '@/backend/lib/candidates/candidate-approval';
import { approvalPageParts } from '@/backend/lib/candidates/candidate-approval-review-page';
import { defaultFlowDeps } from '@/backend/lib/candidates/hiring';
import { CandidateActionError } from '@/backend/lib/candidates/records';
import { escapeReviewText as esc, reviewPage } from '@/backend/lib/candidates/review-page';
import { rateLimited } from '../../candidates/_lib/auth';
import { requireAssignedReviewer } from './reviewer';

type Link = NonNullable<Awaited<ReturnType<typeof openApprovalLink>>>;
const html = (title: string, body: string, status = 200, portal?: string) => new NextResponse(reviewPage(title, body, portal), { status,
  headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } });
async function page(client: ReturnType<typeof getCandidatesAdmin>, link: Link, kind: 'review' | 'salary', error?: string, status = 200) {
  const { title, body, portal } = await approvalPageParts(client, link, kind, error);
  return html(title, body, status, portal);
}

export async function candidateApprovalPage(request: NextRequest, token: string, kind: 'review' | 'salary') {
  const notice = (title: string, message: string, status = 200) => html(title, `<section class="rf-card rf-hero"><h1>${esc(title)}</h1><p>${esc(message)}</p></section>`, status, kind === 'salary' ? 'Candidate portal' : 'Reviewer portal');
  const posting = request.method === 'POST';
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const limited = rateLimited(`candidate-approval-${posting ? 'write' : 'read'}`, ip, { maxRequests: posting ? 12 : 60, windowMs: 60_000 });
  if (limited) return limited;
  if (posting && request.headers.get('sec-fetch-site') === 'cross-site') return notice('Request unavailable', 'Open the original link to respond.', 403);
  try {
    const client = getCandidatesAdmin();
    const link = await openApprovalLink(client, token, kind);
    if (!link) return notice('This link is closed', 'Ask HR for the current status or a new link.', 410);
    const { row } = link;
    if (kind === 'review') {
      if(!link.test && row.details._reviewers?.length && row.state==='pending'){
        const {data:{user}}=await (await createClient()).auth.getUser();
        if(user && row.details._reviewers.includes(user.id)){
          const {data,error}=await client.from('users').select('full_name').eq('id',user.id).is('deleted_at',null).single();
          if(error)throw error;
          row.reviewer_id=user.id;
          row.reviewer_name=data.full_name||user.email||'Approver';
        }
      }
      if (!row.reviewer_id) return notice('This link is closed', 'Ask HR to assign a new reviewer.', 410);
      const blocked = await requireAssignedReviewer(request, { userId: row.reviewer_id, organizationId: row.organization_id }, 'hod');
      if (blocked) return blocked;
    }
    if (!posting) return await page(client, link, kind);
    const form = await request.formData();
    try {
      const message = await respondToApprovalLink(client, link, token, kind, kind === 'review' ? { id: row.reviewer_id!, name: row.reviewer_name } : null,
        { decision: form.get('decision'), reason: form.get('reason') ?? '' }, defaultFlowDeps(row.organization_id));
      return notice('Response saved', message);
    } catch (error) {
      if (error instanceof CandidateActionError && error.status < 500) return await page(client, link, kind, error.message, error.status);
      throw error;
    }
  } catch (error) {
    if (error instanceof CandidateActionError && error.status === 404) return notice('This link is closed', 'Ask HR for the current status.', 410);
    console.error('[candidate-approval] Could not open the recruitment form', error instanceof Error ? error.message : 'database error');
    return notice('The request could not be opened', 'Please try again or contact HR.', 500);
  }
}
