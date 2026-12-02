import { after, NextRequest, NextResponse } from "next/server";

import { getCandidatesAdmin } from "@/backend/lib/candidates/access";
import { FormError, MAX_RESUME_BYTES, publicForm, submitApplication } from "@/backend/lib/candidates/applications";
import { CandidateActionError } from "@/backend/lib/candidates/records";

import { rateLimited } from "../../../candidates/_lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/*
 * The job application form's public side (owner 2026-11-24): /apply/<token>, no sign-in. The token in the link is the
 * only key: GET returns the questions (and the role, and a personal link's first name), POST accepts one application
 * (multipart form: "answers" as JSON, "consent", and the "resume" file). Limited per address so the form cannot be
 * flooded.
 */

const ipOf = (request: NextRequest) => request.headers.get("x-forwarded-for")?.split(",")[0].trim() || request.headers.get("x-real-ip") || "unknown";
const noStore = { "Cache-Control": "no-store" };
const responseCookie = "application-response";

export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const limited = rateLimited("apply-open", ipOf(request), { maxRequests: 60, windowMs: 60_000 });
  if (limited) return limited;
  const { token } = await params;
  try {
    const download = request.nextUrl.searchParams.get("download") === "brief";
    const form = await publicForm(getCandidatesAdmin(), token, download, request.cookies.get(responseCookie)?.value);
    if (!form) return NextResponse.json({ error: "This application link is no longer open." }, { status: 404, headers: noStore });
    if (download) {
      const url = form.assignment?.downloadUrl;
      return url ? NextResponse.redirect(url, { status: 302, headers: { ...noStore, "Referrer-Policy": "no-referrer" } })
        : NextResponse.json({ error: "This assignment has no attachment." }, { status: 404, headers: noStore });
    }
    return NextResponse.json(form, { headers: noStore });
  } catch (error) {
    console.error("[apply] open failed", error);
    return NextResponse.json({ error: error instanceof CandidateActionError ? error.message : "The form could not be opened. Please try again." }, { status: error instanceof CandidateActionError ? error.status : 500, headers: noStore });
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const ip = ipOf(request);
  const limited = rateLimited("apply-submit", ip, { maxRequests: 6, windowMs: 10 * 60_000 });
  if (limited) return limited;
  const { token } = await params;
  let answers: Record<string, unknown> = {};
  let consent = false;
  let revision: string | undefined;
  let resume: { name: string; type: string; bytes: Uint8Array } | null = null;
  // Owner 2026-11-24: the assignment and documents pages send more than one file, as "file_<question id>".
  const files: Record<string, { name: string; type: string; bytes: Uint8Array }> = {};
  try {
    const form = await request.formData();
    answers = JSON.parse(String(form.get("answers") ?? "{}")) as Record<string, unknown>;
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) answers = {};
    consent = form.get("consent") === "true";
    const requestedRevision = form.get("revision");
    if (typeof requestedRevision === "string") revision = requestedRevision.slice(0, 36);
    const file = form.get("resume");
    if (file && typeof file === "object" && "arrayBuffer" in file && (file as File).size > 0) {
      const f = file as File;
      if (f.size > MAX_RESUME_BYTES) return NextResponse.json({ error: "The file is over 4 MB. Attach a smaller one.", field: "resume" }, { status: 400 });
      resume = { name: f.name || "resume", type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) };
    }
    let total = 0;
    for (const [key, value] of form.entries()) {
      if (!/^file_[a-z0-9_]{1,40}$/.test(key) || typeof value !== "object" || !("arrayBuffer" in value) || (value as File).size === 0) continue;
      const f = value as File;
      total += f.size;
      if (f.size > MAX_RESUME_BYTES) return NextResponse.json({ error: "A file is over 4 MB. Attach a smaller one.", field: key.slice(5) }, { status: 400 });
      if (total > 4 * MAX_RESUME_BYTES || Object.keys(files).length >= 12) return NextResponse.json({ error: "Too many files at once. Upload the rest in a second go." }, { status: 400 });
      files[key.slice(5)] = { name: f.name || "file", type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) };
    }
  } catch {
    return NextResponse.json({ error: "The form could not be read. Please try again." }, { status: 400 });
  }
  try {
    const client = getCandidatesAdmin();
    const result = await submitApplication(client, token, { answers, consent, resume, files, ip, userAgent: request.headers.get("user-agent"),
      revision, responseKey: request.cookies.get(responseCookie)?.value });
    if (result.assignmentId && result.organizationId) {
      // The AI score (HR only) after the reply, so the candidate does not wait for it.
      const { assignmentId, organizationId } = result;
      after(async () => {
        const { scoreAssignment } = await import("@/backend/lib/candidates/assignment-score");
        await scoreAssignment(client, organizationId, assignmentId);
      });
    }
    const response = NextResponse.json({ thanks: result.thanks, editResponse: result.editResponse }, { headers: noStore });
    if (result.responseKey) response.cookies.set(responseCookie, result.responseKey, {
      path: `/api/public/apply/${token}`, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 60 * 60 * 24 * 365,
    });
    return response;
  } catch (error) {
    if (error instanceof FormError) return NextResponse.json({ error: error.message, field: error.fieldId }, { status: 400 });
    if (error instanceof CandidateActionError) return NextResponse.json({ error: error.status >= 500 ? "Your application could not be saved. Please try again in a moment." : error.message }, { status: error.status });
    console.error("[apply] submit failed", error);
    return NextResponse.json({ error: "Your application could not be saved. Please try again in a moment." }, { status: 500 });
  }
}
