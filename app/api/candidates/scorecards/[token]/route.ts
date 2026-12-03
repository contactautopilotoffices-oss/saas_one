import { NextRequest, NextResponse } from "next/server";

import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { scorecardContext, SCORECARD_ENTITY, submitScorecard } from "@/backend/lib/candidates/hiring";
import { requireAssignedReviewer } from "@/app/api/recruitment/_lib/reviewer";
import { requireAudit } from "@/backend/lib/candidates/audit";
import { resumeLink, resumeStorage } from "@/backend/lib/candidates/resumes";
import { escapeReviewText as esc, reviewPage } from "@/backend/lib/candidates/review-page";
import { CandidateActionError } from "@/backend/lib/candidates/records";
import { RECOMMENDATION_LABELS, SCORECARD_SKILLS, type Scorecard } from "@/backend/lib/candidates/types";
import { actionPage } from "@/backend/lib/emailActions/page";
import { consumeEmailActionToken, peekEmailActionToken, recordTokenResult, revokeTokensForEntity } from "@/backend/lib/emailActions/tokens";

/**
 * An interviewer's scorecard from their one-time link (owner 2026-11-21; spec screen 10: "resume and JD on screen,
 * competency ratings, recommendation, comments; mandatory comment on reject; no sight of others' ratings until
 * submitted"). GET shows the form and never changes anything; POST claims the link once and saves the card, then shows
 * the other interviewers' submitted cards, which this interviewer may now see.
 */
export const dynamic = "force-dynamic";

const privateHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const html = (body: string, status = 200) => new NextResponse(body, { status, headers: { ...privateHeaders, "Content-Type": "text/html; charset=utf-8" } });
function form(p: NonNullable<Awaited<ReturnType<typeof scorecardContext>>>, error: string | null, values: Record<string, string>): string {
  const scale = (name: string) => `<div class="stars">${[1, 2, 3, 4, 5].map((n) => `<label><input type="radio" name="${esc(name)}" value="${n}" ${values[name] === String(n) ? "checked" : ""} required><span>${n}</span></label>`).join("")}</div>`;
  return reviewPage(`Scorecard: ${p.candidate}`, `<div class="rf-card rf-hero"><p class="rf-kicker">Interview scorecard</p><h1>${esc(p.candidate)}</h1>
<p class="muted">${esc([p.round, p.role, p.when].filter(Boolean).join(" · "))}${p.panelName ? ` · for ${esc(p.panelName)}` : ""}</p>
</div>
<section class="rf-card"><h2>Job description</h2>${p.jd ? `<p style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(p.jd)}</p>` : '<p class="muted">No job description is available.</p>'}</section>
<section class="rf-card"><h2>Résumé</h2>${p.resume.id ? `<p><a href="?resume=1" target="_blank" rel="noopener noreferrer">Download ${esc(p.resume.name ?? "résumé")}</a></p>` : ""}
${p.resume.text ? `<details><summary>Read résumé text</summary><p style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(p.resume.text)}</p></details>` : `<p class="muted">${p.resume.id ? "Use the download to read the original résumé." : "No résumé is linked to this candidate."}</p>`}</section>
<div class="rf-card"><h2>Competency ratings</h2><p class="muted">Rate each skill from 1 (poor) to 5 (excellent).</p>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
<form method="POST" action="">
${SCORECARD_SKILLS.map((k, i) => `<fieldset class="skill"><legend>${esc(k)}</legend>${scale(`s${i}`)}</fieldset>`).join("")}
<fieldset class="skill"><legend>Overall rating</legend>${scale("overall")}</fieldset>
<fieldset><legend>Recommendation</legend>${(["proceed", "hold", "reject"] as const).map((r) => `<label class="opt"><input type="radio" name="recommendation" value="${r}" ${values.recommendation === r ? "checked" : ""} required>${RECOMMENDATION_LABELS[r]}</label>`).join("")}</fieldset>
<label class="muted" for="comments">Comments (required to reject)</label>
<textarea id="comments" name="comments" maxlength="3000">${esc(values.comments ?? "")}</textarea>
<button class="rf-primary" type="submit">Submit my scorecard</button>
</form><p class="muted">Your link only, and it works once. You see the other interviewers' ratings after you submit yours.</p></div>`);
}

function others(list: Scorecard[]): string {
  if (!list.length) return `<div class="rf-card"><p class="muted">No other interviewer has submitted yet.</p></div>`;
  return list.map((c) => `<div class="rf-card"><b>${esc(c.panelName ?? "Interviewer")}</b> · overall ${c.overall ?? "—"}/5 · ${esc(c.recommendation ? RECOMMENDATION_LABELS[c.recommendation] : "—")}
<table>${Object.entries(c.ratings).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}/5</td></tr>`).join("")}</table>${c.comments ? `<p class="muted">“${esc(c.comments)}”</p>` : ""}</div>`).join("");
}

const gone = () => html(actionPage({ kind: "error", title: "This link is not valid or has been used", message: "It may have expired, or the scorecard was already submitted. Ask HR for a new link if you still need to fill it." }), 410);

export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const peek = await peekEmailActionToken(token);
  if (!peek || peek.entityType !== SCORECARD_ENTITY || peek.action !== "submit") return gone();
  const denied = await requireAssignedReviewer(request, peek);
  if (denied) return denied;
  const admin = getCandidatesAdmin();
  const context = await scorecardContext(admin, peek).catch(() => null);
  if (!context) return gone();
  if (request.nextUrl.searchParams.get("resume") === "1") {
    if (!context.resume.id) return gone();
    const file = await resumeLink(admin, resumeStorage(admin), peek.organizationId, context.resume.id, context.candidateId).catch(() => null);
    if (file) await requireAudit(admin, peek.organizationId, { id: peek.userId, name: context.panelName }, { action: "resume_download", entityType: "resume", entityId: context.resume.id, after: { count: 1 } });
    return file ? NextResponse.redirect(file.url, { headers: privateHeaders }) : gone();
  }
  return html(form(context, null, {}));
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const peek = await peekEmailActionToken(token);
  if (!peek || peek.entityType !== SCORECARD_ENTITY || peek.action !== "submit") return gone();
  const denied = await requireAssignedReviewer(request, peek);
  if (denied) return denied;
  const admin = getCandidatesAdmin();
  const p = await scorecardContext(admin, peek).catch(() => null);
  if (!p) return gone();
  const values: Record<string, string> = {};
  try {
    const f = await request.formData();
    for (const [k, v] of f.entries()) values[k] = String(v).slice(0, 3000);
  } catch { /* empty form */ }
  const validRating = (n: number) => Number.isInteger(n) && n >= 1 && n <= 5;
  const ratings = Object.fromEntries(SCORECARD_SKILLS.map((k, i) => [k, Number(values[`s${i}`])] as const).filter(([, v]) => validRating(v)));
  const body = { ratings, overall: Number(values.overall), recommendation: values.recommendation, comments: values.comments?.trim() || undefined };
  // Check before the link is used up: a missing rating or comment costs a re-render, not the link.
  if (Object.keys(ratings).length < SCORECARD_SKILLS.length || !validRating(body.overall)) return html(form(p, "Rate every skill and the overall.", values), 400);
  if (!["proceed", "hold", "reject"].includes(values.recommendation ?? "")) return html(form(p, "Pick proceed, hold or reject.", values), 400);
  if (values.recommendation === "reject" && !values.comments?.trim()) return html(form(p, "Comments are required to reject.", values), 400);

  const claim = await consumeEmailActionToken(token);
  if (!claim.ok) return gone();
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || null;
  try {
    const { others: rest } = await submitScorecard(admin, claim.token.entity_id, body);
    await revokeTokensForEntity(SCORECARD_ENTITY, claim.token.entity_id, claim.token.id);
    await recordTokenResult(claim.token.id, "ok", ip);
    return html(reviewPage("Scorecard submitted", `<div class="rf-card"><h1>Thank you. Your scorecard is in.</h1><p class="muted">The other interviewers' ratings for ${esc(p.candidate)}:</p></div>${others(rest)}`));
  } catch (error) {
    const message = error instanceof CandidateActionError ? error.message : "Something went wrong.";
    await recordTokenResult(claim.token.id, message, ip);
    return html(actionPage({ kind: "error", title: "The scorecard was not saved", message: `${message} Ask HR for a new link.` }), 500);
  }
}
