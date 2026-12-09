import type { SupabaseClient } from '@supabase/supabase-js';
import type { openApprovalLink } from './candidate-approval';
import { APPROVAL_FIELDS, APPROVAL_MONEY_FIELDS, APPROVAL_PERCENT_FIELDS, salaryHike, type ApprovalDetails } from './candidate-approval-types';
import { CTC_ROWS, ctcSnapshot } from './ctc-calculator';
import { breakupGroups, istText } from './hiring';
import { loadRecruitmentConfig } from './requisitions';
import { escapeReviewText as esc, reviewPage } from './review-page';

/** The HOD review page and the candidate salary page (moved from app/api/recruitment/_lib/candidate-approval-page.ts so the preview can use it). */
type Link = NonNullable<Awaited<ReturnType<typeof openApprovalLink>>>;
const inr = (amount: number) => `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const table = (values: [string, unknown][]) => `<table>${values.map(([label, value]) => `<tr><th scope="row">${esc(label)}</th><td>${esc(value)}</td></tr>`).join('')}</table>`;

/** Owner 2026-12-09: the HOD review page as HR's preview shows it, with the response form shown but switched off. */
export async function approvalReviewPreview(client: SupabaseClient, organizationId: string, details: Link['row']['details']) {
  const link = { row: { organization_id: organizationId, details, state: 'pending', breakup: null, meeting_url: null, salary_meeting_at: null, salary_response: null },
    member: { stage: 'pending_approval' } } as unknown as Link;
  const { title, body, portal } = await approvalPageParts(client, link, 'review', undefined, true);
  return reviewPage(title, `<section class="rf-card" role="note"><p><strong>Preview.</strong> This is what the HOD will see. The buttons work only in the HOD's own link.</p></section>${body}`, portal, false);
}

export async function approvalPageParts(client: SupabaseClient, link: Link, kind: 'review' | 'salary', error?: string, preview = false) {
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
  const form = `<section class="rf-card"><form method="POST" action=""><fieldset${preview ? ' disabled' : ''}><legend>Your response</legend>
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
  const note = review && d.hodNote?.trim() ? `<section class="rf-card"><h2>Note from HR</h2>${d.hodNote.trim().split(/\r?\n\s*\r?\n/).map(p => `<p>${esc(p).replace(/\r?\n/g, '<br>')}</p>`).join('')}</section>` : '';
  return { title, portal: review ? 'Reviewer portal' : 'Candidate portal', body: `<section class="rf-card rf-hero"><p class="rf-kicker">${title}</p><h1>${esc(heading)}</h1>
    ${error ? `<p role="alert" class="err">${esc(error)}</p>` : ''}${!open ? `<p role="status">${esc(response)}</p>` : ''}</section>${note}
    <section class="rf-card"><h2>${review ? 'Details for review' : 'Proposed salary'}</h2>${table(values)}</section>${salary}${open ? form : ''}` };
}

