import { positionDesignation } from "./position-designation";
/**
 * The job application form (owner 2026-11-24, from the 23 Nov HR meeting: "outreach should carry the job application
 * form link so more candidate data is captured"; "the form should be the same as the template shared, for active and
 * passive outreach"; migration 20261124000002).
 *
 *   - The questions are HR's (Recruitment → Outreach → Application form; outreach-settings.ts).
 *   - A link is "personal" (one per candidate and position; it goes in that candidate's WhatsApp or email) or "open"
 *     (one per position, for job postings). The link is the only key: it opens the form and accepts an application,
 *     and can reopen their last response when the organization enables edits. Shared links use a browser cookie
 *     to identify the response that browser submitted.
 *   - A personal response updates the linked candidate. Each submission keeps its own answers and activity entry.
 *
 * Nobody is shortlisted or rejected by a form: HR reads it like any other record.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { recordAction, type Actor } from "./actions";
import { BriefAttachmentSchema } from "./outreach-settings";
import { briefDownloadUrl } from "./assignment-brief-storage";
import { RESUME_BUCKET } from "./config";
import { parseEmail, parsePhone } from "./normalize";
import { DEFAULT_OUTREACH, REQUIRED_TARGETS, type ApplicationField, type ApplicationFormConfig, type ApplicationTarget, type OutreachSettings } from "./outreach-settings";
import { CandidateActionError, personColumns, recordColumns, refreshSearchText, validateInput } from "./records";
import { canonicalCandidateId, CandidateIdentityReview } from "./identity";
import { loadRecruitmentConfig } from "./requisitions";
import { positionScreening, questionsFor } from "./screening-questions";
import { canUseCandidate, candidateConsent } from "./candidate-consent";

const LINKS = "recruitment_application_links";
const APPLICATIONS = "recruitment_applications";
const SCREENINGS = "recruitment_screenings";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
export const APPLY_MIGRATION_MESSAGE = "The application form needs a database update first: run 20261124000002_recruitment_outreach.sql in Supabase.";
/** The resume upload's limit (Vercel refuses request bodies over 4.5 MB). */
export const MAX_RESUME_BYTES = 4 * 1024 * 1024;
const RESUME_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};
/** The record's source for applications, so they can be found in Search and Candidates. */
export const APPLICATION_SOURCE = "Job application form";

const APP_URL = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "").replace(/\/$/, "");
export const applicationUrl = (token: string, base = APP_URL) => `${base}/apply/${token}`;

const missing = (error: { code?: string; message?: string } | null | undefined) =>
  Boolean(error) && (["42P01", "42703", "PGRST205", "PGRST204"].includes(error?.code ?? "") || /recruitment_application|does not exist|schema cache/i.test(error?.message ?? ""));
function fail(what: string, error: { code?: string; message?: string }): never {
  if (missing(error)) throw new CandidateActionError(503, APPLY_MIGRATION_MESSAGE);
  console.error(`[candidates] applications: ${what}`, error);
  throw new CandidateActionError(500, `Couldn't ${what}. Please try again.`);
}

/** Someone acting for the system (an applicant, or automatic outreach): no user id in the history. */
export const systemActor = (name: string, id: string | null = null): Actor => ({ id: id as string, name });

// Links ---------------------------------------------------------------------------------------------------------------

export interface ApplicationLink { id: string; token: string; kind: "personal" | "open"; positionId: string | null; url: string }
const newToken = () => randomBytes(24).toString("base64url");
const toLink = (row: { id: string; token: string; kind: "personal" | "open"; position_id: string | null }): ApplicationLink =>
  ({ id: row.id, token: row.token, kind: row.kind, positionId: row.position_id ?? null, url: applicationUrl(row.token) });

/** The candidate's own link for this position (made once, then reused). */
export async function personalLink(client: SupabaseClient, orgId: string, a: { candidateId: string; applicationId: string | null; positionId: string | null; createdBy: string | null }): Promise<ApplicationLink> {
  const find = async () => {
    let q = client.from(LINKS).select("id, token, kind, position_id").eq("organization_id", orgId).eq("kind", "personal").eq("candidate_id", a.candidateId);
    q = a.positionId ? q.eq("position_id", a.positionId) : q.is("position_id", null);
    const { data, error } = await q.limit(1);
    if (error) fail("make the application link", error);
    return ((data ?? []) as { id: string; token: string; kind: "personal"; position_id: string | null }[])[0] ?? null;
  };
  const found = await find();
  if (found) return toLink(found);
  const { data, error } = await client.from(LINKS).insert({
    organization_id: orgId, token: newToken(), kind: "personal", candidate_id: a.candidateId, application_id: a.applicationId, position_id: a.positionId, created_by: a.createdBy,
  }).select("id, token, kind, position_id").single();
  if (error) {
    // Made by another send at the same moment: use that one.
    if ((error as { code?: string }).code === "23505") { const again = await find(); if (again) return toLink(again); }
    fail("make the application link", error);
  }
  return toLink(data as { id: string; token: string; kind: "personal"; position_id: string | null });
}

/** The position's open link, for job postings (made once, then reused). */
export async function openLink(client: SupabaseClient, orgId: string, positionId: string | null, createdBy: string | null, postingSource?: string, referrerId?: string): Promise<ApplicationLink> {
  if (positionId !== null && !UUID.test(positionId)) throw new CandidateActionError(400, "Choose a position.");
  const find = async () => {
    let q = client.from(LINKS).select("id, token, kind, position_id").eq("organization_id", orgId).eq("kind", "open").is("disabled_at", null);
    q = positionId ? q.eq("position_id", positionId) : q.is("position_id", null);
    if (referrerId) q = q.eq("referrer_id", referrerId);
    let { data, error } = await (postingSource ? q.eq("posting_source", postingSource) : q.is("posting_source", null)).limit(1);
    if (!postingSource && error && /posting_source/.test(error.message)) {
      let legacy = client.from(LINKS).select("id, token, kind, position_id").eq("organization_id", orgId).eq("kind", "open").is("disabled_at", null);
      legacy = positionId ? legacy.eq("position_id", positionId) : legacy.is("position_id", null);
      ({ data, error } = await legacy.limit(1));
    }
    if (error) fail("make the application link", error);
    return ((data ?? []) as { id: string; token: string; kind: "open"; position_id: string | null }[])[0] ?? null;
  };
  const found = await find();
  if (found) return toLink(found);
  if (positionId) {
    const { data, error } = await client.from("candidate_positions").select("id").eq("organization_id", orgId).eq("id", positionId).is("deleted_at", null).maybeSingle();
    if (error) fail("check the position", error);
    if (!data) throw new CandidateActionError(404, "That position no longer exists.");
  }
  const { data, error } = await client.from(LINKS).insert({ organization_id: orgId, token: newToken(), kind: "open", position_id: positionId, created_by: createdBy,
    ...(postingSource ? { posting_source: postingSource } : {}), ...(referrerId ? { referrer_id: referrerId } : {}),
  }).select("id, token, kind, position_id").single();
  if (error) {
    if ((error as { code?: string }).code === "23505") { const again = await find(); if (again) return toLink(again); }
    fail("make the application link", error);
  }
  return toLink(data as { id: string; token: string; kind: "open"; position_id: string | null });
}

/** Owner 2026-11-24 (migration 20261124000003): the candidate's own link to the screening questions (one per screening). */
export async function screeningLink(client: SupabaseClient, orgId: string, a: { candidateId: string; applicationId: string | null; positionId: string; createdBy: string | null }): Promise<ApplicationLink> {
  const { data, error } = await client.from(LINKS).insert({
    organization_id: orgId, token: newToken(), kind: "screening", candidate_id: a.candidateId, application_id: a.applicationId, position_id: a.positionId, created_by: a.createdBy,
  }).select("id, token, kind, position_id").single();
  if (error) fail("make the screening link", error);
  const row = data as { id: string; token: string; position_id: string | null };
  return { id: row.id, token: row.token, kind: "personal", positionId: row.position_id, url: applicationUrl(row.token) };
}

interface LinkRow {
  id: string; organization_id: string; token: string; kind: "personal" | "open" | "screening" | "assignment" | "documents"; candidate_id: string | null; application_id: string | null;
  position_id: string | null; created_by: string | null; disabled_at: string | null; posting_source?: string | null;
}
export type ApplicationAnswer = string | number | string[] | null;
type Answers = Record<string, ApplicationAnswer>;
type SavedResponse = {
  id: string; candidate_id: string | null; answers: Answers; resume_path: string | null; resume_name: string | null;
};

async function previousResponse(client: SupabaseClient, link: LinkRow, responseKey?: string): Promise<SavedResponse | null> {
  const query = client.from(APPLICATIONS).select("id, candidate_id, answers, resume_path, resume_name")
    .eq("organization_id", link.organization_id).eq("link_id", link.id);
  if (link.kind === "personal" && link.candidate_id) {
    query.eq("candidate_id", await canonicalCandidateId(client, link.organization_id, link.candidate_id));
  } else if (link.kind === "open" && responseKey && UUID.test(responseKey)) {
    query.eq("response_key", responseKey);
  } else return null;
  const { data, error } = await query.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
  if (error) fail("load the previous response", error);
  return data as SavedResponse | null;
}

async function linkByToken(client: SupabaseClient, token: string): Promise<LinkRow | null> {
  if (!TOKEN.test(token)) return null;
  const { data, error } = await client.from(LINKS).select("*").eq("token", token).maybeSingle();
  if (error) fail("open the form", error);
  const row = data as LinkRow | null;
  if (!row || row.disabled_at || row.kind === "documents" || (row.kind === "personal" && !row.candidate_id)) return null;
  if (row.posting_source && row.position_id) {
    const position = await client.from("candidate_positions").select("id").eq("organization_id", row.organization_id)
      .eq("id", row.position_id).eq("status", "open").is("deleted_at", null).maybeSingle();
    if (position.error) fail("open the form", position.error);
    if (!position.data) return null;
  }
  if (row.candidate_id) {
    if (!canUseCandidate(await candidateConsent(client, row.organization_id, row.candidate_id))) return null;
  }
  return row;
}

// The public form ------------------------------------------------------------------------------------------------------

export interface PublicForm {
  form: ApplicationFormConfig;
  companyName: string;
  role: string | null;
  location: string | null;
  /** A personal link greets the person by first name; nothing else about them is shown. */
  firstName: string | null;
  kind?: "application" | "screening" | "assignment";
  submitted?: true;
  editResponse?: { revision: string; answers: Answers; resumeName: string | null };
  /** Owner 2026-11-24: the company profile link HR set, when any. */
  referralUrl?: string;
  companyProfileUrl?: string | null;
  /** Owner 2026-11-24: the assignment's brief (kind "assignment"). */
  assignment?: { title: string; brief: string; guidelines: string | null; driveLink: string | null; attachmentName?: string; downloadUrl?: string; due: string | null; submitted: boolean } | null;
}

/** Owner 2026-11-24: an assignment link for a known person. */
export async function kindLink(client: SupabaseClient, orgId: string, kind: "assignment", a: { candidateId: string; applicationId: string | null; positionId: string | null; createdBy: string | null }): Promise<ApplicationLink> {
  const { data, error } = await client.from(LINKS).insert({
    organization_id: orgId, token: newToken(), kind, candidate_id: a.candidateId, application_id: a.applicationId, position_id: a.positionId, created_by: a.createdBy,
  }).select("id, token, kind, position_id").single();
  if (error) fail(`make the ${kind} link`, error);
  const row = data as { id: string; token: string; position_id: string | null };
  return { id: row.id, token: row.token, kind: "personal", positionId: row.position_id, url: applicationUrl(row.token) };
}

/** The assignment page's form: a link to the work, notes, and a file (at least one of them). */
export const ASSIGNMENT_FORM_FIELDS: ApplicationField[] = [
  { id: "submission_link", label: "Link to your work (Drive, Behance, GitHub…)", type: "text", required: false, target: null },
  { id: "notes", label: "Notes for the reviewer", type: "textarea", required: false, target: null },
  { id: "work_file", label: "Your file", type: "file", required: false, help: "PDF, Word, PowerPoint, Excel, image or ZIP, up to 4 MB", target: null },
];
/**
 * The screening questions as a form (the same page and checks as the application form). Owner 2026-11-25: with the
 * position's own questions (drafted from its JD and saved by HR) after the standard ones, when it has any.
 */
export const screeningForm = (s: OutreachSettings, own: ApplicationField[] | null = null): ApplicationFormConfig => ({
  title: "Screening questions",
  intro: s.screening.intro,
  fields: questionsFor(s, own),
  consentText: s.applicationForm.consentText,
  thanks: "Thank you. Your answers have reached our recruitment team; we will call you shortly.",
});

/** What the public page shows for a link, or null when the link is unknown or switched off. Marks the link opened. */
export async function publicForm(client: SupabaseClient, token: string, downloadBrief = false, responseKey?: string): Promise<PublicForm | null> {
  const link = await linkByToken(client, token);
  if (!link) return null;
  const [config, position, person] = await Promise.all([
    loadRecruitmentConfig(client, link.organization_id),
    link.position_id ? client.from("candidate_positions").select("title, designation, department, location, deleted_at, status").eq("organization_id", link.organization_id).eq("id", link.position_id).maybeSingle() : Promise.resolve({ data: null }),
    link.candidate_id ? client.from("candidates").select("full_name").eq("organization_id", link.organization_id).eq("id", link.candidate_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const p = position.data as { title?: string; location?: string | null; deleted_at?: string | null; status?: string } | null;
  if (p?.deleted_at) return null;
  await client.from(LINKS).update({ opened_at: new Date().toISOString() }).eq("id", link.id).is("opened_at", null);
  const name = (person.data as { full_name?: string | null } | null)?.full_name ?? "";
  if (link.kind === "assignment") return assignmentForm(client, link, config.outreach, downloadBrief, { role: positionDesignation(p), location: p?.location ?? null, firstName: name.trim().split(/\s+/)[0] || null });
  const screening = link.kind === "screening";
  let form = config.outreach.applicationForm ?? DEFAULT_OUTREACH.applicationForm;
  if (screening) {
    const { data: screeningRow, error } = await client.from(SCREENINGS).select("status, member_id, question_snapshot").eq("organization_id",link.organization_id).eq("link_id",link.id).maybeSingle();
    if (error) fail("load screening questions",error);
    if (!screeningRow || screeningRow.status === "answered") return null;
    let membership = client.from("candidate_position_members").select("id").eq("organization_id",link.organization_id)
      .eq("position_id",link.position_id).eq("candidate_id",link.candidate_id).in("stage",["screening_pending","screening"])
      .is("deleted_at",null).is("screening_completed_at",null);
    if (screeningRow.member_id) membership = membership.eq("id",screeningRow.member_id);
    const active = await membership.limit(1).maybeSingle();
    if (active.error) fail("load screening stage",active.error);
    if (!active.data) return null;
    form = {...screeningForm(config.outreach),fields:screeningRow.question_snapshot ?? (await positionScreening(client,link.organization_id,link.position_id)).fields};
  }
  const previous = !screening ? await previousResponse(client, link, responseKey) : null;
  if (previous && (!previous.candidate_id || !canUseCandidate(await candidateConsent(client, link.organization_id, previous.candidate_id)))) return null;
  return {
    form: { ...form, intro: `${form.intro}\n\nWe collect contact details, work history and answers to assess your application. To ask us to remove your data, contact the recruitment team using the contact from your job posting or invitation.` },
    ...(link.kind==='personal' && link.position_id && p?.status==='open' && 'posting_source' in link ? {referralUrl:(await openLink(client,link.organization_id,link.position_id,null,'Candidate referral',link.candidate_id!)).url} : {}),
    companyName: config.outreach.companyName,
    role: positionDesignation(p),
    location: p?.location ?? null,
    firstName: name.trim().split(/\s+/)[0] || null,
    kind: screening ? "screening" : "application",
    ...(previous ? { submitted: true as const } : {}),
    ...(previous && form.allowEdits ? {
      editResponse: { revision: previous.id, answers: previous.answers, resumeName: previous.resume_path ? previous.resume_name || "Resume" : null },
    } : {}),
    companyProfileUrl: config.outreach.companyProfileUrl || null,
  };
}

export class FormError extends Error {
  constructor(readonly fieldId: string | null, message: string) { super(message); }
}

/** One answer, checked against its question. Returns the cleaned value ("" / null when left blank). */
function answerOf(field: ApplicationField, raw: unknown): ApplicationAnswer {
  if (field.type === "checkbox") {
    if (raw != null && (!Array.isArray(raw) || raw.length > 50 || raw.some(value => typeof value !== "string" || !field.options?.includes(value)))) {
      throw new FormError(field.id, `Choose from the options for "${field.label}".`);
    }
    const selected = Array.isArray(raw) ? [...new Set<string>(raw)] : [];
    if (field.required && !selected.length) throw new FormError(field.id, `Please answer "${field.label}".`);
    return selected.length ? selected : null;
  }
  const s = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
  if (!s) {
    if (field.required && field.type !== "file") throw new FormError(field.id, `Please answer "${field.label}".`);
    return null;
  }
  switch (field.type) {
    case "email":
      if (!parseEmail(s).key) throw new FormError(field.id, "Enter a valid email address.");
      return s.toLowerCase().slice(0, 200);
    case "phone":
      if (!parsePhone(s).key) throw new FormError(field.id, "Enter a valid 10-digit mobile number.");
      return s.slice(0, 40);
    case "number": {
      const n = Number(s.replace(/[, ]/g, ""));
      if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw new FormError(field.id, `"${field.label}" must be a number.`);
      return n;
    }
    case "date":
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new FormError(field.id, `"${field.label}" must be a date.`);
      return s;
    case "radio":
    case "select":
      if (!(field.options ?? []).includes(s)) throw new FormError(field.id, `Choose one of the options for "${field.label}".`);
      return s;
    case "textarea":
      return s.slice(0, 3000);
    default:
      return s.slice(0, 500);
  }
}

const list = (v: unknown) => String(v ?? "").split(/[,\n;]/).map((x) => x.trim()).filter(Boolean);
const whole = (v: unknown, max: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : null; };

/** The record's fields from the answers (only the questions that fill one). */
export function recordFieldsFrom(form: ApplicationFormConfig, answers: Answers, previous?: Answers): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of form.fields) {
    const v = answers[field.id];
    if (!field.target || field.target === "resume") continue;
    const t = field.target as Exclude<ApplicationTarget, "resume">;
    if (v === null || v === undefined || v === "") {
      if (previous?.[field.id] != null) {
        const key = t === "totalExpYears" ? "totalExpMonths" : t === "relevantExpYears" ? "relevantExpMonths" : t;
        out[key] = t === "skills" || t === "preferredLocations" ? [] : null;
      }
      continue;
    }
    switch (t) {
      case "totalExpYears": out.totalExpMonths = whole(Number(v) * 12, 720); break;
      case "relevantExpYears": out.relevantExpMonths = whole(Number(v) * 12, 720); break;
      case "noticePeriodDays": out.noticePeriodDays = whole(v, 365); break;
      case "currentInhand": out.currentInhand = whole(v, 10_000_000); break;
      case "expectedInhand": out.expectedInhand = whole(v, 10_000_000); break;
      case "skills": out.skills = list(v).slice(0, 40).map((x) => x.slice(0, 60)); break;
      case "preferredLocations": out.preferredLocations = list(v).slice(0, 10).map((x) => x.slice(0, 80)); break;
      default: out[t] = String(v).slice(0, t === "fullName" ? 120 : 200);
    }
  }
  return out;
}

export interface ResumeUpload { name: string; type: string; bytes: Uint8Array }
/** The slice of storage this module uses; the tests pass a fake. */
export interface ApplicationStorage {
  upload(path: string, bytes: Uint8Array, contentType: string): Promise<{ error: { message: string } | null }>;
  remove?(path: string): Promise<unknown>;
}
const defaultStorage = (client: SupabaseClient): ApplicationStorage => ({
  upload: async (path, bytes, contentType) => client.storage.from(RESUME_BUCKET).upload(path, bytes, { contentType, upsert: false }),
  async remove(path) {
    const { error } = await client.storage.from(RESUME_BUCKET).remove([path]);
    if (error) console.error("[candidates] couldn't remove replaced document", error);
  },
});

/**
 * Accepts a submitted form. Checks every answer against HR's questions (FormError names the question), keeps the
 * answers and the resume, adds or updates the person's record, links their response to the position for HR review, and writes the history. Returns the thank-you text.
 */
export async function submitApplication(
  client: SupabaseClient,
  token: string,
  input: { answers: Record<string, unknown>; consent: boolean; resume: ResumeUpload | null; ip: string | null; userAgent: string | null; files?: Record<string, ResumeUpload>; responseKey?: string; revision?: string },
  storage?: ApplicationStorage,
): Promise<{ thanks: string; applicationId: string; assignmentId?: string; organizationId?: string; responseKey?: string; editResponse?: PublicForm["editResponse"] }> {
  const link = await linkByToken(client, token);
  if (!link) throw new CandidateActionError(404, "This application link is no longer open.");
  const orgId = link.organization_id;
  const config = await loadRecruitmentConfig(client, orgId);
  if (!input.consent) throw new FormError("consent", "Please agree to the consent statement to apply.");
  if (link.kind === "screening") return submitScreening(client, link, config.outreach, input.answers);
  if (link.kind === "assignment") return submitAssignment(client, link, input.answers, input.files ?? {}, storage ?? defaultStorage(client));
  const form = config.outreach.applicationForm;
  const previous = await previousResponse(client, link, input.responseKey);
  if (previous && (!form.allowEdits || input.revision !== previous.id)) {
    throw new CandidateActionError(409, "This response has already been submitted. Reopen the form to see the latest response.");
  }
  if (input.revision && !previous) throw new CandidateActionError(409, "Reopen the form before editing your response.");

  const answers: Answers = {};
  for (const field of form.fields) answers[field.id] = answerOf(field, input.answers[field.id]);
  const fileField = form.fields.find((f) => f.type === "file") ?? null;
  if (fileField?.required && !input.resume && !previous?.resume_path) throw new FormError(fileField.id, `Please attach your ${fileField.label.toLowerCase()}.`);
  if (input.resume) {
    if (!fileField) throw new FormError(null, "This form does not take a file.");
    if (!RESUME_TYPES[input.resume.type]) throw new FormError(fileField.id, "Attach a PDF or Word file.");
    if (input.resume.bytes.byteLength > MAX_RESUME_BYTES) throw new FormError(fileField.id, "The file is over 4 MB. Attach a smaller one.");
    if (!input.resume.bytes.byteLength) throw new FormError(fileField.id, "The file is empty.");
  }
  const fields = recordFieldsFrom(form, answers, previous?.answers);
  for (const target of REQUIRED_TARGETS) if (!fields[target]) throw new FormError(form.fields.find((f) => f.target === target)?.id ?? null, `Please answer "${form.fields.find((f) => f.target === target)?.label ?? target}".`);

  const validated = validateInput(fields, false);
  const applicationRowId = randomUUID();
  const store = storage ?? defaultStorage(client);
  let path: string | null = null;
  if (input.resume) {
    const ext = RESUME_TYPES[input.resume.type];
    path = `applications/${orgId}/${applicationRowId}.${ext}`;
    const up = await store.upload(path, input.resume.bytes, input.resume.type);
    if (up.error) fail("save the resume", up.error);
  }
  const resumeName = input.resume?.name.slice(0, 200) || previous?.resume_name || (previous?.resume_path ? "Resume" : null);
  const { data: saved, error } = await client.rpc("recruitment_save_application_with_resume", {
    p_link: link.id, p_id: applicationRowId, p_previous: previous?.id ?? null,
    p_response_key: link.kind === "open" && input.responseKey && UUID.test(input.responseKey) ? input.responseKey : null,
    p_allow_edits: form.allowEdits ?? false, p_profile: personColumns(validated), p_facts: recordColumns(validated),
    p_resume_sha: input.resume ? createHash("sha256").update(input.resume.bytes).digest("hex") : null,
    p_resume_size: input.resume?.bytes.byteLength ?? null,
    p_submission: { answers, question_labels: Object.fromEntries(form.fields.map(field => [field.id, field.label])),
      resume_path: path, resume_name: resumeName, ip: input.ip?.slice(0, 80) ?? null, user_agent: input.userAgent?.slice(0, 300) ?? null },
  });
  const result = saved as { candidateId: string; applicationId: string; responseKey: string; reviewId?: string } | null;
  if ((error?.code || result?.reviewId) && path) await store.remove?.(path);
  if (error?.code === "P0002") throw new CandidateActionError(404, error.message);
  if (error?.code === "P4210" || error?.code === "23505") throw new CandidateActionError(409, error.message);
  if (error?.code === "PGRST202" || error?.code === "42883") throw new CandidateActionError(503, "Apply the application résumé database migration to save responses.");
  if (error) fail("save the application", error);
  if (result?.reviewId) throw new CandidateIdentityReview(result.reviewId);
  if (!result) fail("save the application", { message: "No response saved" });

  try {
    await refreshSearchText(client, orgId, [result.candidateId]);
  } catch (e) {
    console.error("[candidates] application: could not refresh search", e);
  }
  return {
    thanks: form.thanks, applicationId: applicationRowId, responseKey: link.kind === "open" ? result.responseKey : undefined,
    editResponse: form.allowEdits ? { revision: applicationRowId, answers, resumeName } : undefined,
  };
}

// Assignments ----------------------------------------------------------------------------------------------------------

const ASSIGNMENTS = "recruitment_assignments";
const WORK_TYPES: Record<string, string> = {
  ...RESUME_TYPES,
  "application/vnd.ms-powerpoint": "ppt", "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.ms-excel": "xls", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "image/png": "png", "image/jpeg": "jpg", "application/zip": "zip", "application/x-zip-compressed": "zip",
};
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Mon, 1 Dec 2026 at 6:00 pm (IST)". */
export function istDue(at: Date): string {
  const d = new Date(at.getTime() + 330 * 60_000);
  const h = d.getUTCHours();
  return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} at ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"} (IST)`;
}

async function assignmentForm(client: SupabaseClient, link: LinkRow, s: OutreachSettings, downloadBrief: boolean, ctx: { role: string | null; location: string | null; firstName: string | null }): Promise<PublicForm | null> {
  const base = { companyName: s.companyName, role: ctx.role, location: ctx.location, firstName: ctx.firstName, companyProfileUrl: s.companyProfileUrl || null };
  const { data } = await client.from(ASSIGNMENTS).select("*").eq("organization_id", link.organization_id).eq("link_id", link.id).maybeSingle();
  const a = data as { title: string; brief: string; guidelines: string | null; drive_link: string | null; brief_attachment?: unknown; due_at: string | null; status: string } | null;
  if (!a || a.status === "cancelled") return null;
  const attachment = BriefAttachmentSchema.safeParse(a.brief_attachment);
  return {
    ...base, kind: "assignment",
    form: { title: "Assignment", intro: "Read the brief, do the work, then submit it here: a link, a file, or both.", fields: ASSIGNMENT_FORM_FIELDS, consentText: s.applicationForm.consentText, thanks: "Thank you. Your assignment has reached our recruitment team; we will be in touch." },
    assignment: { title: a.title, brief: a.brief, guidelines: a.guidelines, driveLink: a.drive_link,
      ...(attachment.success ? { attachmentName: attachment.data.name } : {}),
      ...(downloadBrief && attachment.success ? { downloadUrl: await briefDownloadUrl(client, link.organization_id, attachment.data) } : {}),
      due: a.due_at ? istDue(new Date(a.due_at)) : null, submitted: a.status === "submitted" },
  };
}

async function upload(storage: ApplicationStorage, path: string, file: ResumeUpload): Promise<boolean> {
  const up = await storage.upload(path, file.bytes, file.type);
  if (up.error) console.error("[candidates] upload failed", up.error);
  return !up.error;
}

/** The candidate's assignment: a link, notes and / or a file (at least one); once, until HR asks again. */
async function submitAssignment(client: SupabaseClient, link: LinkRow, raw: Record<string, unknown>, files: Record<string, ResumeUpload>, storage: ApplicationStorage): Promise<{ thanks: string; applicationId: string; assignmentId: string; organizationId: string }> {
  const orgId = link.organization_id;
  const { data, error } = await client.from(ASSIGNMENTS).select("id, status, candidate_id, application_id, position_id").eq("link_id", link.id).maybeSingle();
  if (error) fail("find the assignment", error);
  const a = data as { id: string; status: string; candidate_id: string; application_id: string | null; position_id: string } | null;
  if (!a || a.status === "cancelled") throw new CandidateActionError(404, "This assignment link is no longer open.");
  if (a.status === "submitted") throw new CandidateActionError(409, "This assignment was already submitted. Thank you.");
  const linkText = typeof raw.submission_link === "string" ? raw.submission_link.trim().slice(0, 500) : "";
  if (linkText && !/^https?:\/\/\S+$/i.test(linkText)) throw new FormError("submission_link", "The link must start with https://.");
  const notes = typeof raw.notes === "string" ? raw.notes.trim().slice(0, 5000) : "";
  const file = files.work_file ?? null;
  if (file) {
    if (!WORK_TYPES[file.type]) throw new FormError("work_file", "Attach a PDF, Word, PowerPoint, Excel, image or ZIP file.");
    if (file.bytes.byteLength > MAX_RESUME_BYTES) throw new FormError("work_file", "The file is over 4 MB. Share a link instead.");
  }
  if (!linkText && !notes && !file) throw new FormError("submission_link", "Add a link to your work, a file, or both.");
  const now = new Date().toISOString();
  const { data: claimed, error: claimError } = await client.from(ASSIGNMENTS).update({ status: "submitted", submitted_at: now, submission_link: linkText || null, submission_note: notes || null, ai_status: "pending" }).eq("id", a.id).eq("status", "sent").select("id");
  if (claimError) fail("save the assignment", claimError);
  if (!(claimed ?? []).length) throw new CandidateActionError(409, "This assignment was already submitted. Thank you.");
  if (file) {
    const path = `assignments/${orgId}/${a.id}.${WORK_TYPES[file.type]}`;
    if (await upload(storage, path, file)) await client.from(ASSIGNMENTS).update({ file_path: path, file_name: file.name.slice(0, 200) }).eq("id", a.id);
  }
  await client.from(LINKS).update({ submitted_at: now, submissions: 1 }).eq("id", link.id);
  await recordAction(client, orgId, systemActor("Assignment page"), {
    candidateId: a.candidate_id, applicationId: a.application_id, positionId: a.position_id, action: "remark", toValue: "Submitted the assignment", meta: { kind: "assignment_submitted", assignmentId: a.id },
  });
  return { thanks: "Thank you. Your assignment has reached our recruitment team; we will be in touch.", applicationId: a.id, assignmentId: a.id, organizationId: orgId };
}

/**
 * Save the answers with their questionnaire for the recruiter to review.
 */
async function submitScreening(client: SupabaseClient, link: LinkRow, settings: OutreachSettings, raw: Record<string, unknown>): Promise<{ thanks: string; applicationId: string }> {
  const orgId = link.organization_id;
  const { data: s, error } = await client.from(SCREENINGS).select("id, status, application_id, candidate_id, position_id, question_snapshot").eq("organization_id", orgId).eq("link_id", link.id).maybeSingle();
  if (error) fail("find the screening", error);
  const row = s as { id: string; status: string; application_id: string | null; candidate_id: string; position_id: string; question_snapshot: ApplicationField[] | null } | null;
  if (!row) throw new CandidateActionError(404, "This link is no longer open.");
  if (row.status === "answered") throw new CandidateActionError(409, "These questions were already answered. Thank you.");
  const form = {...screeningForm(settings),fields:row.question_snapshot ?? (await positionScreening(client,orgId,row.position_id)).fields};
  const answers: Answers = {};
  for (const field of form.fields) answers[field.id] = answerOf(field, raw[field.id]);

  // Claimed once: a second submit at the same moment finds it answered.
  const now = new Date().toISOString();
  const { data: claimed, error: claimError } = await client.from(SCREENINGS).update({ status: "answered", answers, question_snapshot: form.fields, answered_at: now }).eq("id", row.id).neq("status", "answered").select("id");
  if (claimError?.code === "P4201") throw new CandidateActionError(409,"This screening is closed.");
  if (claimError) fail("save the answers", claimError);
  if (!(claimed ?? []).length) throw new CandidateActionError(409, "These questions were already answered. Thank you.");
  await client.from(LINKS).update({ submitted_at: now, submissions: 1 }).eq("id", link.id);

  const applicationId = row.application_id ?? link.application_id;
  await recordAction(client, orgId, systemActor("Screening questions"), {
    candidateId: row.candidate_id, applicationId, positionId: row.position_id, action: "remark",
    toValue: "Answered the screening questions", meta: { kind: "screening_answered", screeningId: row.id },
  });
  return { thanks: form.thanks, applicationId: row.id };
}

// For HR: the applications received ---------------------------------------------------------------------------------------

export interface ApplicationEntry {
  id: string; createdAt: string; candidateId: string | null; applicationId: string | null; positionId: string | null; positionTitle: string | null;
  name: string; email: string | null; phone: string | null; answers: Answers; hasResume: boolean; resumeName: string | null; via: "personal" | "open" | null;
  read: boolean; source: string | null; referrer: string | null;
  questionLabels: Record<string, string>;
}

/** The applications received, newest first (Recruitment → Outreach → Applications). */
export async function listApplications(client: SupabaseClient, orgId: string, opts: { positionId?: string | null; candidateId?: string | null; page?: number } = {}): Promise<{ applications: ApplicationEntry[]; total: number; form: ApplicationFormConfig }> {
  const page = Math.max(1, Math.min(1000, Math.floor(opts.page ?? 1)));
  const q = client.from(APPLICATIONS).select("id, created_at, candidate_id, application_id, position_id, answers, resume_path, resume_name, read_at, link_id, question_labels", { count: "exact" }).eq("organization_id", orgId);
  if (opts.positionId && UUID.test(opts.positionId)) q.eq("position_id", opts.positionId);
  if (opts.candidateId !== null && opts.candidateId !== undefined) {
    if (!UUID.test(opts.candidateId)) throw new CandidateActionError(400, "Choose a valid candidate.");
    q.eq("candidate_id", opts.candidateId);
  }
  const { data, error, count } = await q.order("created_at", { ascending: false }).order("id", { ascending: false }).range((page - 1) * 30, page * 30 - 1);
  if (error) fail("load the applications", error);
  const rows = (data ?? []) as { id: string; created_at: string; candidate_id: string | null; application_id: string | null; position_id: string | null; answers: Answers; resume_path: string | null; resume_name: string | null; link_id: string | null; read_at: string | null; question_labels: Record<string, string> | null }[];
  const config = await loadRecruitmentConfig(client, orgId);
  const form = config.outreach.applicationForm;
  const currentLabels = Object.fromEntries(form.fields.map(field => [field.id, field.label]));
  const positionIds = [...new Set(rows.map((r) => r.position_id).filter((x): x is string => Boolean(x)))];
  const linkIds = [...new Set(rows.map((r) => r.link_id).filter((x): x is string => Boolean(x)))];
  const [titles, links] = await Promise.all([
    positionIds.length ? client.from("candidate_positions").select("id, title").eq("organization_id", orgId).in("id", positionIds) : Promise.resolve({ data: [] }),
    linkIds.length ? client.from(LINKS).select("id, kind, posting_source, referrer_id").eq("organization_id", orgId).in("id", linkIds) : Promise.resolve({ data: [], error: null }),
  ]);
  const titleOf = new Map(((titles.data ?? []) as { id: string; title: string }[]).map((t) => [t.id, t.title]));
  if (links.error) fail("load application sources", links.error);
  const sources = new Map((links.data ?? []).map(l => [l.id, l]));
  const referrers = [...new Set((links.data ?? []).map(l => l.referrer_id).filter(Boolean))];
  const names = referrers.length ? await client.from("candidates").select("id,full_name").eq("organization_id",orgId).in("id",referrers) : {data:[],error:null};
  if(names.error) fail("load referrers",names.error);
  const referredBy = new Map(names.data?.map(c => [c.id,c.full_name]));
  const kindOf = new Map(((links.data ?? []) as { id: string; kind: "personal" | "open" }[]).map((l) => [l.id, l.kind]));
  const by = (target: ApplicationTarget, answers: Answers) => {
    const f = form.fields.find((x) => x.target === target);
    const v = f ? answers[f.id] : null;
    return v === null || v === undefined || v === "" ? null : String(v);
  };
  return {
    form,
    total: count ?? 0,
    applications: rows.map((r) => ({
      id: r.id, createdAt: (r.created_at as unknown) instanceof Date ? (r.created_at as unknown as Date).toISOString() : String(r.created_at), candidateId: r.candidate_id, applicationId: r.application_id,
      positionId: r.position_id, positionTitle: r.position_id ? titleOf.get(r.position_id) ?? null : null,
      name: by("fullName", r.answers) ?? "Applicant", email: by("email", r.answers), phone: by("phone", r.answers), answers: r.answers,
      read: !!r.read_at, source: sources.get(r.link_id)?.posting_source ?? null, referrer: referredBy.get(sources.get(r.link_id)?.referrer_id) ?? null,
      questionLabels: r.question_labels ?? currentLabels,
      hasResume: Boolean(r.resume_path), resumeName: r.resume_name, via: r.link_id ? kindOf.get(r.link_id) ?? null : null,
    })),
  };
}

/** A one-time link (10 minutes) to an application's resume file. */
export async function applicationResumeUrl(client: SupabaseClient, orgId: string, id: unknown): Promise<string> {
  if (typeof id !== "string" || !UUID.test(id)) throw new CandidateActionError(404, "That application no longer exists.");
  const { data, error } = await client.from(APPLICATIONS).select("resume_path, resume_name").eq("organization_id", orgId).eq("id", id).maybeSingle();
  if (error) fail("find the resume", error);
  const path = (data as { resume_path?: string | null } | null)?.resume_path;
  if (!path || !path.startsWith(`applications/${orgId}/`)) throw new CandidateActionError(404, "This application has no resume file.");
  const signed = await client.storage.from(RESUME_BUCKET).createSignedUrl(path, 600, { download: (data as { resume_name?: string | null }).resume_name ?? true });
  if (signed.error || !signed.data?.signedUrl) throw new CandidateActionError(502, "Couldn't open the resume. Please try again.");
  return signed.data.signedUrl;
}
