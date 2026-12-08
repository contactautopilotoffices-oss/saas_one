import { NextRequest, NextResponse } from 'next/server';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { openApprovalLink, respondToApprovalLink } from '@/backend/lib/candidates/candidate-approval';
import { APPROVAL_FIELDS, APPROVAL_MONEY_FIELDS, APPROVAL_PERCENT_FIELDS, salaryHike, type ApprovalDetails } from '@/backend/lib/candidates/candidate-approval-types';
import { CTC_ROWS, ctcSnapshot } from '@/backend/lib/candidates/ctc-calculator';
import { breakupGroups, defaultFlowDeps, istText } from '@/backend/lib/candidates/hiring';
import { CandidateActionError } from '@/backend/lib/candidates/records';
import { loadRecruitmentConfig } from '@/backend/lib/candidates/requisitions';
import { escapeReviewText as esc, reviewPage } from '@/backend/lib/candidates/review-page';
import { rateLimited } from '../../candidates/_lib/auth';
import { requireAssignedReviewer } from './reviewer';

type Link = NonNullable<Awaited<ReturnType<typeof openApprovalLink>>>;
const html = (title: string, body: string, status = 200, portal?: string) => new NextResponse(reviewPage(title, body, portal), { status,
  headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' } });
const inr = (amount: number) => `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const table = (values: [string, unknown][]) => `<table>${values.map(([label, value]) => `<tr><th scope="row">${esc(label)}</th><td>${esc(value)}</td></tr>`).join('')}</table>`;

async function page(client: ReturnType<typeof getCandidatesAdmin>, link: Link, kind: 'review' | 'salary', error?: string, status = 200) {
  const { row, member } = link;
  const review = kind === 'review';
  const title = review ? 'Candidate approval' : 'Salary discussion';
  // Owner 2026-12-08: the HOD reviews after the candidate accepted the LOI, so the review shows that salary annexure too.
  const lines = review ? row.details._salaryDraft?.lines ?? null : row.breakup;
  const calculated = ctcSnapshot(lines);
  const g = lines
    ? breakupGroups(lines, calculated ? CTC_ROWS : (await loadRecruitmentConfig(client, row.organization_id)).outreach.offer) : null;
  const d = g && !review ? { ...row.details, proposedCtc: String(g.annualCtc), proposedSalary: String(g.net) } : row.details;
  const hike = salaryHike(d.previousCtc, d.proposedCtc);
  const fields = review ? Object.keys(APPROVAL_FIELDS) : ['profile', 'previousSalary', ...(!calculated ? ['proposedSalary'] : []), 'previousCtc', 'proposedCtc', 'joiningDate'];
  const configured = review ? d._form?.filter(field => field.visible) : undefined;
  const formatValue = (key: keyof ApprovalDetails) => {
    const value = d[key];
    return !value ? '—' : APPROVAL_MONEY_FIELDS.includes(key) ? inr(Number(value)) : APPROVAL_PERCENT_FIELDS.includes(key) ? `${value}%` : value;
  };
  const values: [string, unknown][] = configured ? configured.map(({ key, label }) => [label, formatValue(key)])
    : (fields as (keyof typeof APPROVAL_FIELDS)[]).filter(key => d[key]).map(key => [APPROVAL_FIELDS[key], formatValue(key)]);
  if (review && (d.performanceBonus || d.joiningBonus)) {
    values.push(['Performance bonus (per year)', formatValue('performanceBonus')], ['Joining bonus (one-time)', formatValue('joiningBonus')]);
    if (configured) values.push(['First-year CTC', formatValue('proposedCtc')]);
  }
  if (!configured && hike !== null) values.push(['CTC hike', `${hike.toFixed(1)}%`]);
  const open = review ? row.state === 'pending' && member.stage === 'pending_approval' : row.state === 'approved' && !row.salary_response && member.stage === 'approval_granted';
  const choices = review ? [['approved', 'Approve'], ['rejected', 'Reject'], ['changes', 'Send back for changes']] : [['agreed', 'I agree to the proposed salary'], ['changes', 'I’d like to discuss changes']];
  const form = `<section class="rf-card"><form method="POST" action=""><fieldset><legend>Your response</legend>
    ${choices.map(([value, label]) => `<label class="opt"><input type="radio" name="decision" value="${value}" required><span>${esc(label)}</span></label>`).join('')}
    </fieldset><label for="reason">Reason or notes</label><textarea id="reason" name="reason" maxlength="2000" placeholder="${review ? 'Required to reject or send back' : 'Tell HR what you’d like to discuss'}"></textarea>
    <button type="submit" class="rf-primary">Submit response</button></form></section>`;
  let salary = '';
  if (g) {
    const group = (label: string, rows: [string, number][]) => rows.length ? `<h3>${label}</h3>${table(rows.map(([k, v]) => [k, inr(v)]))}` : '';
    const when = row.salary_meeting_at ? `<p>${esc(istText(new Date(row.salary_meeting_at)))}</p>` : '';
    const meeting = row.meeting_url && row.meeting_url.startsWith('https://') ? `${when}<p><a class="rf-secondary" href="${esc(row.meeting_url)}" rel="noreferrer">Join salary discussion meeting</a></p>` : '';
    salary = `<section class="rf-card"><h2>Salary annexure</h2>${group('Monthly earnings', g.earnings)}${group('Monthly deductions', g.deductions)}${group('Annual benefits', g.benefits)}${group('Annual bonuses', g.bonuses)}
      ${table([['Monthly gross', inr(g.gross)], [g.netLabel, inr(g.net)], ['Annual CTC', inr(g.annualCtc)]])}${meeting}</section>`;
  }
  const response = review ? row.state === 'pending' ? 'This request is closed.' : `Response recorded · ${row.state === 'changes' ? 'Sent back for changes' : row.state}`
    : row.salary_response === 'agreed' ? 'You agreed to the proposed salary.' : row.salary_response === 'changes' ? 'HR received your request to discuss changes.' : 'This discussion is closed.';
  const heading = review ? !configured || configured.some(field => field.key === 'candidateName') ? d.candidateName : title : d.profile;
  return html(title, `<section class="rf-card rf-hero"><p class="rf-kicker">${title}</p><h1>${esc(heading)}</h1>
    ${error ? `<p role="alert" class="err">${esc(error)}</p>` : ''}${!open ? `<p role="status">${esc(response)}</p>` : ''}</section>
    <section class="rf-card"><h2>${review ? 'Details for review' : 'Proposed salary'}</h2>${table(values)}</section>${salary}${open ? form : ''}`, status, review ? 'Reviewer portal' : 'Candidate portal');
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
