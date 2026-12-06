import { NextRequest, NextResponse } from "next/server";

import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import {  guestScorecardContext, scorecardContext, SCORECARD_ENTITY, submitScorecard } from "@/backend/lib/candidates/hiring";
import { interviewFeedback, type InterviewFeedback } from '@/backend/lib/candidates/interview-feedback';
import { directoryInterviewers } from "@/backend/lib/candidates/interviewer-directory";
import { requireAssignedReviewer } from "@/app/api/recruitment/_lib/reviewer";
import { escapeReviewText as esc, reviewPage, reviewNotice } from "@/backend/lib/candidates/review-page";
import { CandidateActionError } from "@/backend/lib/candidates/records";
import { RECOMMENDATION_LABELS, SCORECARD_SKILLS, type Scorecard } from "@/backend/lib/candidates/types";
import { consumeEmailActionToken, peekEmailActionToken, recordTokenResult, revokeTokensForEntity } from "@/backend/lib/emailActions/tokens";

/**
 * The assigned interviewer's one-time scorecard link. Other panel ratings appear after submission.
 */
export const dynamic = "force-dynamic";

const privateHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const html = (body: string, status = 200) => new NextResponse(body, { status, headers: { ...privateHeaders, "Content-Type": "text/html; charset=utf-8" } });
function bullets(items:string[]) {
  return items.length ? '<ul>'+items.map(v=>'<li>'+esc(v)+'</li>').join('')+'</ul>' : '';
}
function meetingNotes(notes:InterviewFeedback['notes']) {
  return '<section class="rf-card"><h2>Call summary and notes</h2>'+(notes ?
    '<p>'+esc(notes.summary)+'</p>'+notes.sections.map((s:{topic:string;points:string[]})=>'<h3>'+esc(s.topic)+'</h3>'+bullets(s.points)).join('')
    +(notes.decisions.length ? '<h3>Decisions</h3>'+bullets(notes.decisions) : '')
    +'<h3>Action points</h3>'+(bullets(notes.actions)||'<p>No action points recorded.</p>') : '<p>Meeting notes are not available yet.</p>')+'</section>';
}
type Context=NonNullable<Awaited<ReturnType<typeof scorecardContext>>>;
async function submittedReport(p:Context) {
  const client=getCandidatesAdmin();
  const feedback=await interviewFeedback(client,p.orgId,p.candidateId,p.interviewId,true).catch(()=>null);
  const ai=feedback?.analysis;
  return '<section class="rf-card"><h2>AI interview analysis</h2>'+(ai ? '<p>'+esc(ai.summary)+'</p><p>Sentiment · '+esc(ai.overallSentiment)+'</p>'
    +bullets((ai.concerns??[]).map(c=>c.note))+'<p>'+esc(ai.suggestedNextStep)+'</p>'+bullets(ai.nextRoundQuestions??[]) : '<p>The analysis is not available yet.</p>')+'</section>';
}
function form(p: NonNullable<Awaited<ReturnType<typeof scorecardContext>>>, error: string | null, values: Record<string, string>, guest: boolean): string {
  const scale = (name: string) => `<div class="stars">${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="${esc(name)}" value="${n}" ${values[name] === String(n) ? "checked" : ""} required><span>${n}</span></label>`).join("")}</div>`;
  return reviewPage(`Scorecard: ${p.candidate}`, `<div class="rf-card rf-hero"><p class="rf-kicker">Interview scorecard</p><h1>${esc(p.candidate)}</h1>
<p class="muted">${esc([p.round, p.role, p.when].filter(Boolean).join(" · "))}${p.panelName ? ` · for ${esc(p.panelName)}` : ""}</p>
</div>
${meetingNotes(p.notes)}
<div class="rf-card"><h2>Competency ratings</h2><p class="muted">Rate each skill from 1 (poor) to 5 (excellent).</p>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
<form method="POST" action="">
${SCORECARD_SKILLS.map((k, i) => `<fieldset class="skill"><legend>${esc(k)}</legend>${scale(`s${i}`)}</fieldset>`).join("")}
<fieldset class="skill"><legend>Overall rating</legend>${scale("overall")}</fieldset>
<fieldset><legend>Recommendation</legend>${(["proceed", "hold", "reject"] as const).map((r) => `<label class="opt"><input type="radio" name="recommendation" value="${r}" ${values.recommendation === r ? "checked" : ""} required>${RECOMMENDATION_LABELS[r]}</label>`).join("")}</fieldset>
<label class="muted" for="comments">Comments (required to reject)</label>
<textarea id="comments" name="comments" maxlength="3000">${esc(values.comments ?? "")}</textarea>
<button class="rf-primary" type="submit">Submit my scorecard</button>
</form><p class="muted">${guest ? 'Anyone with this link can submit this scorecard once.' : "You see the other interviewers’ ratings after you submit yours."}</p></div>`);
}

function others(list: Scorecard[]): string {
  if (!list.length) return `<div class="rf-card"><p class="muted">No other interviewer has submitted yet.</p></div>`;
  return list.map((c) => `<div class="rf-card"><b>${esc(c.panelName ?? "Interviewer")}</b> · overall ${c.overall ?? "—"}/5 · ${esc(c.recommendation ? RECOMMENDATION_LABELS[c.recommendation] : "—")}
<table>${Object.entries(c.ratings).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}/5</td></tr>`).join("")}</table>${c.comments ? `<p class="muted">“${esc(c.comments)}”</p>` : ""}</div>`).join("");
}

const gone = () => html(reviewNotice({ kind: "error", title: "This link is not valid or has been used", message: "It may have expired, or the scorecard was already submitted. Ask HR for a new link if you still need to fill it." }), 410);

async function openScorecard(request: NextRequest, token: string) {
  const admin = getCandidatesAdmin();
  if (token.startsWith("guest.")) {
    const guest = await guestScorecardContext(admin, token);
    return guest ? { ...guest, guest: true } : gone();
  }
  const peek = await peekEmailActionToken(token);
  if (!peek || peek.entityType !== SCORECARD_ENTITY || peek.action !== "submit") return gone();
  const denied = await requireAssignedReviewer(request, peek);
  if (denied) {
    if (denied.status !== 403) return denied;
    // The assigned login may belong to a directory employee without an organization membership.
    const [employee] = await directoryInterviewers(admin, peek.organizationId, [peek.userId]);
    if (!employee || employee.guest || employee.role) return denied;
  }
  const context = await scorecardContext(admin, peek).catch(() => null);
  return context ? { context, cardId: peek.entityId, guest: false } : gone();
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const result = await openScorecard(request, (await params).token);
  return result instanceof NextResponse ? result : html(form(result.context, null, {}, result.guest));
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const result = await openScorecard(request, token);
  if (result instanceof NextResponse) return result;
  const { context: p, guest } = result;
  const admin = getCandidatesAdmin();
  const values: Record<string, string> = {};
  try {
    const f = await request.formData();
    for (const [k, v] of f.entries()) values[k] = String(v).slice(0, 3000);
  } catch { /* empty form */ }
  const validRating = (n: number) => Number.isInteger(n) && n >= 1 && n <= 5;
  const ratings = Object.fromEntries(SCORECARD_SKILLS.map((k, i) => [k, Number(values[`s${i}`])] as const).filter(([, v]) => validRating(v)));
  const body = { ratings, overall: Number(values.overall), recommendation: values.recommendation, comments: values.comments?.trim() || undefined };
  // Check before the link is used up: a missing rating or comment costs a re-render, not the link.
  if (Object.keys(ratings).length < SCORECARD_SKILLS.length || !validRating(body.overall)) return html(form(p, "Rate every skill and the overall.", values, guest), 400);
  if (!["proceed", "hold", "reject"].includes(values.recommendation ?? "")) return html(form(p, "Pick proceed, hold or reject.", values, guest), 400);
  if (values.recommendation === "reject" && !values.comments?.trim()) return html(form(p, "Comments are required to reject.", values, guest), 400);

  if (guest) {
    try {
      await submitScorecard(admin, result.cardId, body, new Date(), token);
      return html(reviewPage("Scorecard submitted", '<div class="rf-card"><h1>Thank you. Your scorecard is in.</h1></div>'+await submittedReport(p)));
    } catch (error) {
      if (error instanceof CandidateActionError && error.status === 409) return gone();
      return html(reviewNotice({ kind: "error", title: "Could not save your scorecard", message: "Please try again." }), 503);
    }
  }

  const claim = await consumeEmailActionToken(token);
  if (!claim.ok) return gone();
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || null;
  try {
    const { others: rest } = await submitScorecard(admin, claim.token.entity_id, body);
    await revokeTokensForEntity(SCORECARD_ENTITY, claim.token.entity_id, claim.token.id);
    await recordTokenResult(claim.token.id, "ok", ip);
    return html(reviewPage("Scorecard submitted", `<div class="rf-card"><h1>Thank you. Your scorecard is in.</h1><p class="muted">The other interviewers' ratings for ${esc(p.candidate)}:</p></div>${await submittedReport(p)}${others(rest)}`));
  } catch (error) {
    const message = error instanceof CandidateActionError ? error.message : "Something went wrong.";
    await recordTokenResult(claim.token.id, message, ip);
    return html(reviewNotice({ kind: "error", title: "The scorecard was not saved", message: `${message} Ask HR for a new link.` }), 500);
  }
}
