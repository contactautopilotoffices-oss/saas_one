import {evidenceProfileFields} from './ingestion-fields';
import { CandidateIdentityReview, saveCandidateIdentity } from "./identity";
import { resumeReadingStopped } from "./resumes";
/**
 * Reading details from resumes (owner 2026-11-11, phase 4). Spec block: docs/features/candidate_search.md.
 *
 * One structured model call per stored resume (Control Center job 'candidate_extract', default Claude Haiku 5.5): the
 * text, with emails and phones masked, goes in; a fixed JSON shape comes out (name, employer, designation, location,
 * experience, industry, skills, education, past employers, preferred locations, career break, defence background, a
 * two-sentence summary). Code then:
 *   linked file   -> fills only the candidate's EMPTY fields; what HR typed stays. Skills are merged.
 *   unlinked file -> a new candidate (source "Resume") from the name on the resume and the contacts found earlier,
 *                    through createRecord (so a person who turns up twice is still one candidate).
 * Either way the candidate gets the summary, skills and the resume's text (keyword search), and the profile text is
 * rebuilt so meaning search re-embeds it. The model's answer, model name and token counts stay on the file's row.
 *
 * The worker runs like the text reader: claimed batches, a few calls at a time, one try per file per run, a busy model
 * (429 / overloaded) pauses the run rather than counting as a failure. Needs migration 20261111000002.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  CANDIDATE_RESUME_TEXT_CHARS, EXTRACT_CALL, RESUME_EXTRACT_BATCH, RESUME_EXTRACT_BUDGET_MS, RESUME_EXTRACT_MAX_ATTEMPTS,
  RESUME_EXTRACT_MAX_CHARS, RESUME_EXTRACT_PARALLEL, RESUME_TEXT_STALE_MINUTES,
} from "./config";
import { inferFromEmployers, type InferableField } from "./infer";
import { jobCaller, type JsonCaller } from "./models";
import { CandidateActionError, createRecord, markInferred, refreshSearchText } from "./records";
import { RESUME_SOURCE, type PastCompany } from "./types";

const TABLE = "candidate_resume_files";
const SAFETY_MS = 3_000;

// The reply --------------------------------------------------------------------------------------------------------------

// Lenient on length (a long answer is trimmed, not thrown away: 3 of 46 replies on the owner's sample were over a
// limit), strict on shape and ranges.
const Str = z.string().nullable().transform((v) => (v ?? "").trim().slice(0, 200) || null);
const Words = (max: number, each: number) => z.array(z.string()).transform((list) => list.map((s) => s.trim().slice(0, each)).filter(Boolean).slice(0, max));
const Reply = z.object({
  additionalFields:z.array(z.object({field:z.string().max(200),value:z.string().max(1000),evidence:z.string().max(1500)})).max(30).optional(),
  fullName: Str,
  currentCompany: Str,
  currentDesignation: Str,
  location: Str,
  totalExperienceMonths: z.number().int().min(0).max(720).nullable().catch(null),
  industry: Str,
  skills: Words(25, 60),
  education: z.object({
    ug: Str,
    pg: Str,
    ppg: Str,
    institute: Str,
    educationType: z.enum(["full_time", "part_time", "correspondence"]).nullable().catch(null),
    degreeYear: z.number().int().min(1950).max(2100).nullable().catch(null),
  }),
  pastCompanies: z
    .array(z.object({ company: z.string(), designation: Str, from: Str, to: Str }))
    .transform((list) => list.map((c) => ({ ...c, company: c.company.trim().slice(0, 200) })).filter((c) => c.company).slice(0, 20)),
  preferredLocations: Words(10, 80),
  careerBreak: z.boolean().nullable().catch(null),
  defenceBackground: z.enum(["army", "navy", "air_force", "paramilitary"]).nullable().catch(null),
  summary: z.string().nullable().transform((v) => (v ?? "").trim().slice(0, 600) || null),
});
export type ExtractedResume = z.infer<typeof Reply>;

/**
 * The API allows at most 16 nullable (union-typed) fields per schema, so text fields are plain strings where "" means
 * unknown (Reply turns "" into null); only numbers, booleans and enums are nullable. A nullable enum must be written as
 * anyOf: the API rejects an enum under a ["string", "null"] type.
 */
const str = { type: "string" };
const nullable = (type: string) => ({ type: [type, "null"] });
const nullableEnum = (values: string[]) => ({ anyOf: [{ type: "string", enum: values }, { type: "null" }] });
export const EXTRACT_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    fullName: str,
    currentCompany: str,
    currentDesignation: str,
    location: str,
    totalExperienceMonths: nullable("integer"),
    industry: str,
    skills: { type: "array", items: { type: "string" } },
    education: {
      type: "object",
      properties: {
        ug: str,
        pg: str,
        ppg: str,
        institute: str,
        educationType: nullableEnum(["full_time", "part_time", "correspondence"]),
        degreeYear: nullable("integer"),
      },
      required: ["ug", "pg", "ppg", "institute", "educationType", "degreeYear"],
      additionalProperties: false,
    },
    pastCompanies: {
      type: "array",
      items: {
        type: "object",
        properties: { company: str, designation: str, from: str, to: str },
        required: ["company", "designation", "from", "to"],
        additionalProperties: false,
      },
    },
    preferredLocations: { type: "array", items: { type: "string" } },
    careerBreak: nullable("boolean"),
    defenceBackground: nullableEnum(["army", "navy", "air_force", "paramilitary"]),
    additionalFields:{type:"array",items:{type:"object",properties:{field:str,value:str,evidence:str},required:["field","value","evidence"],additionalProperties:false}},
    summary: str,
  },
  required: [
    "additionalFields", "fullName", "currentCompany", "currentDesignation", "location", "totalExperienceMonths", "industry", "skills", "education",
    "pastCompanies", "preferredLocations", "careerBreak", "defenceBackground", "summary",
  ],
  additionalProperties: false,
};

export const EXTRACT_SYSTEM = `You read one resume for a recruiter at an Indian coworking and facility-management company and fill a JSON form. You only fill the JSON; you never answer in words. Email addresses and phone numbers were replaced with <email> and <phone> before you saw the text; do not try to recover them.

Follow these steps in order. Do not skip any step.
1. Find the person's full name as written at the top of the resume.
2. Find the current (or most recent) employer and designation, and the city the person lives or works in.
3. Add up total work experience in months from the dates given; when the resume states a total ("6+ years"), use that. Null when it cannot be told.
4. List every employer with its designation and dates (YYYY-MM when known, else YYYY), most recent first.
5. Education: the undergraduate degree (ug, e.g. "B.Com", "B.E. Civil"), postgraduate (pg, e.g. "MBA"), and post-postgraduate (ppg, e.g. "PhD"); the institute of the highest degree; full_time, part_time or correspondence only when stated; the year of the highest degree. Null for anything the resume does not give.
6. Industry: the sector of the current employer in two or three words ("Real estate", "Coworking", "Facility management", "IT services").
7. Skills: up to 25 short skills, tools, systems and certifications as written on the resume. No sentences.
8. Preferred locations: only cities the resume names as preferred or willing to relocate to.
9. Career break: true only when the resume says so (a gap explained as a break). Defence background only when the resume says the person served (army, navy, air_force, paramilitary). Otherwise null.
10. Summary: two sentences a recruiter would read first: what the person does, for how many years, where, and the standout strength. No name, no contact details.
11. Never invent. Anything the resume does not say is an empty string "" for text, null for numbers and yes/no fields, or an empty list. Do not guess a company from an email domain or a file name.
12. additionalFields: preserve any other explicitly stated candidate information (salary with its original basis, notice, work preferences, certifications, links, reasons for leaving and notes). Each entry has field, value copied from the text, and evidence copied exactly from one original line. Do not infer take-home salary from CTC or annual salary.
13. Reply with the JSON object only.

Example resume (shortened): "ROHAN MEHTA · Mumbai · <email> · <phone> · Facility Executive, Northgate Workspaces (Jan 2022 - present) · Technician, Sigma Services (2019 - 2021) · B.E. Mechanical, Mumbai University, 2019 · Skills: BMS, HVAC, Fire systems, MS Excel · Open to relocating to Pune"
Example reply: {"fullName":"Rohan Mehta","currentCompany":"Northgate Workspaces","currentDesignation":"Facility Executive","location":"Mumbai","totalExperienceMonths":82,"industry":"Coworking","skills":["BMS","HVAC","Fire systems","MS Excel"],"education":{"ug":"B.E. Mechanical","pg":"","ppg":"","institute":"Mumbai University","educationType":null,"degreeYear":2019},"pastCompanies":[{"company":"Northgate Workspaces","designation":"Facility Executive","from":"2022-01","to":""},{"company":"Sigma Services","designation":"Technician","from":"2019","to":"2021"}],"preferredLocations":["Pune"],"careerBreak":null,"defenceBackground":null,"summary":"Facility executive with about seven years across coworking and building services, based in Mumbai. Strong on BMS, HVAC and fire systems."}`;

export function parseExtractReply(text: string): ExtractedResume | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = Reply.safeParse(JSON.parse(text.slice(start, end + 1)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Emails and phone numbers never reach the model (the code already has them from the text reader). */
export function maskContacts(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi, "<email>")
    .replace(/(?<!\d)(?:\+?91[\s.-]*)?(?:\(?0\)?[\s.-]*)?[6-9](?:[\s.-]?\d){9}(?!\d)/g, "<phone>");
}

export interface ExtractReply {
  data: ExtractedResume;
  model: string;
  usage: { input: number; output: number } | null;
}

/** One model call. Throws when no model answered (the caller decides whether to retry or pause). */
export async function extractResume(text: string, caller: JsonCaller = jobCaller("candidate_extract")): Promise<ExtractReply> {
  const reply = await caller({
    label: "candidate-search:extract",
    system: EXTRACT_SYSTEM,
    user: `Resume text:\n"""\n${maskContacts(text).slice(0, RESUME_EXTRACT_MAX_CHARS)}\n"""`,
    schema: EXTRACT_JSON_SCHEMA,
    ...EXTRACT_CALL,
    accept: (t) => parseExtractReply(t) !== null,
  });
  const data = parseExtractReply(reply.text);
  if (!data) throw new Error("the reply did not have the expected shape");
  return { data, model: reply.model, usage: reply.usage ?? null };
}

// Applying the answer ------------------------------------------------------------------------------------------------------

/** A name from a file like "Varad_Jadhav_Resume - Varad Jadhav.pdf"; null for portal names like "1779111418095.pdf". */
export function nameFromFileName(fileName: string): string | null {
  const stem = fileName.replace(/\.[a-z0-9]+$/i, "");
  const cleaned = stem
    .split(/\s+-\s+/)[0]
    .replace(/\[.*?\]|\(.*?\)/g, " ")
    .replace(/[_\-.]+/g, " ")
    .replace(/\b(resume|cv|curriculum|vitae|naukri|updated|final|new|copy|profile|biodata)\b/gi, " ")
    .replace(/\d+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length < 3) return null;
  return cleaned.split(" ").slice(0, 4).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

interface FileRow {
  id: string;
  file_name: string;
  candidate_id: string | null;
  downloaded_at: string | Date | null;
  resume_text: string | null;
  emails: string[] | null;
  phones: string[] | null;
  uploaded_by: string | null;
  extract_attempts: number | string;
  duplicate_state?: string | null;
  mail_review_required?: boolean;
  source_candidate_id?:string|null;
}

const CANDIDATE_COLUMNS =
  "id, identity_locked_fields, current_organization, current_designation, location, total_exp_months, industry, ug_qualification, pg_qualification, " +
  "ppg_qualification, institute, education_type, degree_year, preferred_locations, career_break, defence_background, skills, past_companies, resume_summary";

const unique = (values: string[]) => [...new Map(values.map((v) => [v.toLowerCase(), v])).values()];
const isoDay = (value: string | Date | null) => {
  const t = value instanceof Date ? value.getTime() : value ? new Date(value).getTime() : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
};

/**
 * Writes the answer to the candidate. Empty fields only; skills merged; the summary and the resume's text always.
 * Returns the candidate, whether one was created, and which fields were filled.
 */
export async function applyExtraction(
  client: SupabaseClient,
  orgId: string,
  file: FileRow,
  data: ExtractedResume,
  opts: { overwrite?: boolean; reviewedCandidateId?: string } = {},
): Promise<{ candidateId: string; created: boolean; filled: string[] }> {
  let candidateId = file.candidate_id;
  let created = false;
  if (!candidateId) {
    const fullName = data.fullName ?? nameFromFileName(file.file_name) ?? "Unknown (resume)";
    const { record } = await createRecord(client, orgId, file.uploaded_by, {
      fullName,
      email: file.emails?.[0] ?? null,
      phone: file.phones?.[0] ?? null,
      currentOrganization: data.currentCompany,
      currentDesignation: data.currentDesignation,
      location: data.location,
      totalExpMonths: data.totalExperienceMonths,
      candidateSource: RESUME_SOURCE,
      sourcingDate: isoDay(file.downloaded_at),
    }, {kind:'resume',reference:file.id,contacts:{emails:file.emails??[],phones:file.phones??[]}});
    candidateId = record.candidateId;
    created = true;
    const at = new Date().toISOString();
    const { error } = await client.from(TABLE).update({ candidate_id: candidateId, match_reason: "resume", matched_at: at, updated_at: at }).eq("id", file.id).eq("organization_id", orgId);
    if (error) throw error;
  }

  // Re-matching a confirmed merge would reopen the same name conflict.
  if (candidateId !== opts.reviewedCandidateId) {
    await saveCandidateIdentity(client,orgId,{...(data.fullName?{full_name:data.fullName}:{}),_emails:file.emails??[],_phones:file.phones??[],_fileId:file.id},
      {actor:file.uploaded_by,source:'resume',reference:file.id,candidateId});
  }
  const { data: row, error } = await client.from("candidates").select(CANDIDATE_COLUMNS).eq("organization_id", orgId).eq("id", candidateId).is("removed_at", null).is("merged_into", null).maybeSingle();
  if (error) throw error;
  if (!row) throw new Error("the candidate no longer exists");
  const current = row as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  const filled: string[] = [];
  const fill = (column: string, value: unknown) => {
    const existing = current[column];
    const empty = existing === null || existing === undefined || existing === "" || (Array.isArray(existing) && existing.length === 0);
    // Owner 2026-12-17: a CV uploaded with "Update resume" replaces what the profile says (opts.overwrite).
    if ((current.identity_locked_fields as string[]|undefined)?.includes(column) || (!empty && !opts.overwrite) || value === null || value === undefined || (Array.isArray(value) && value.length === 0)) return;
    patch[column] = value;
    filled.push(column);
  };
  fill("current_organization", data.currentCompany);
  fill("current_designation", data.currentDesignation);
  fill("location", data.location);
  fill("total_exp_months", data.totalExperienceMonths);
  fill("industry", data.industry);
  fill("ug_qualification", data.education.ug);
  fill("pg_qualification", data.education.pg);
  fill("ppg_qualification", data.education.ppg);
  fill("institute", data.education.institute);
  fill("education_type", data.education.educationType);
  fill("degree_year", data.education.degreeYear);
  fill("preferred_locations", data.preferredLocations);
  fill("career_break", data.careerBreak);
  fill("defence_background", data.defenceBackground);
  fill("past_companies", data.pastCompanies as PastCompany[]);
  const skills = unique([...((current.skills as string[] | null) ?? []), ...data.skills]).slice(0, 40);
  if (!(current.identity_locked_fields as string[]|undefined)?.includes("skills") && skills.length !== ((current.skills as string[] | null) ?? []).length) {
    patch.skills = skills;
    filled.push("skills");
  }
  if (data.summary && (!opts.reviewedCandidateId || !current.resume_summary)) patch.resume_summary = data.summary;
  if (file.resume_text) patch.resume_text = file.resume_text.slice(0, CANDIDATE_RESUME_TEXT_CHARS);
  // Owner 2026-11-11: what the reader left empty is worked out from the employers listed, and marked as such.
  const worked = workedOut({ ...current, ...patch });
  Object.assign(patch, worked.patch);
  filled.push(...Object.keys(worked.patch));
  if (Object.keys(patch).length) {
    const { error: upErr } = await client.from("candidates").update({ ...patch, updated_by:file.uploaded_by, updated_at: new Date().toISOString() }).eq("id", candidateId).eq("organization_id", orgId);
    if (upErr) throw upErr;
  }
  if (worked.fields.length) await markInferred(client, orgId, candidateId, worked.fields);
  const extra=evidenceProfileFields(data.additionalFields??[],maskContacts(file.resume_text??''));
  const profileData=Object.fromEntries(Object.entries(extra.customFields).map(([key,value])=>[`Resume: ${key}`,value]));
  const extraValues={...(extra.currentInhand===undefined?{}:{current_inhand:extra.currentInhand}),...(extra.expectedInhand===undefined?{}:{expected_inhand:extra.expectedInhand}),...(extra.noticePeriodDays===undefined?{}:{notice_period_days:extra.noticePeriodDays})};
  const enrich=await client.rpc('candidate_enrich',{p_org:orgId,p_candidate:candidateId,p_values:{current_organization:data.currentCompany,current_designation:data.currentDesignation,location:data.location,total_exp_months:data.totalExperienceMonths,skills:data.skills,preferred_locations:data.preferredLocations,industry:data.industry,profile_data:profileData,...extraValues},p_source:'resume',p_ref:file.id,p_actor:file.uploaded_by,p_edit:false});
  if(enrich.error&&enrich.error.code!=='42883'&&enrich.error.code!=='PGRST202')throw enrich.error;
  await refreshSearchText(client, orgId, [candidateId]);
  return { candidateId, created, filled };
}

/** The empty ones of designation, company and total experience that the person's listed employers can fill. */
function workedOut(person: Record<string, unknown>, now: Date = new Date()): { patch: Record<string, unknown>; fields: InferableField[] } {
  const empty = (key: string) => !(person.identity_locked_fields as string[] | undefined)?.includes(key) &&
    (person[key] === null || person[key] === undefined || person[key] === "");
  const from = inferFromEmployers(person.past_companies as PastCompany[] | null, now);
  const patch: Record<string, unknown> = {};
  const fields: InferableField[] = [];
  if (empty("current_designation") && from.designation) { patch.current_designation = from.designation; fields.push("currentDesignation"); }
  if (empty("current_organization") && from.company) { patch.current_organization = from.company; fields.push("currentOrganization"); }
  if (empty("total_exp_months") && from.totalMonths !== null) { patch.total_exp_months = from.totalMonths; fields.push("totalExpMonths"); }
  return { patch, fields };
}

/** People looked at per run of inferMissingDetails. */
const INFER_BATCH = 200;

/**
 * The same working-out for people whose resume was read before it existed (or whose details were cleared since):
 * everyone with resume data and an empty designation, company or total experience. Only empty fields are filled.
 * Cheap when there is nothing to do (one query); never throws. Returns how many people got a value.
 */
export async function inferMissingDetails(client: SupabaseClient, orgId?: string, now: Date = new Date()): Promise<number> {
  let query = client
    .from("candidates")
    .select("id, organization_id, current_designation, current_organization, total_exp_months, past_companies, identity_locked_fields")
    .not("resume_summary", "is", null)
    .or("current_designation.is.null,current_organization.is.null,total_exp_months.is.null")
    .order("id")
    .limit(INFER_BATCH);
  if (orgId) query = query.eq("organization_id", orgId) as unknown as typeof query;
  const { data, error } = await query;
  if (error) {
    if (!extractMigrationMissing(error)) console.error("[candidates] working out details: listing failed", message(error));
    return 0;
  }
  const touched = new Map<string, string[]>();
  let people = 0;
  for (const row of (data ?? []) as unknown as (Record<string, unknown> & { id: string; organization_id: string })[]) {
    const worked = workedOut(row, now);
    if (!worked.fields.length) continue;
    const { error: upErr } = await client.from("candidates").update({ ...worked.patch, updated_at: now.toISOString() }).eq("id", row.id).eq("organization_id", row.organization_id);
    if (upErr) {
      console.error("[candidates] working out details: save failed", message(upErr));
      continue;
    }
    await markInferred(client, row.organization_id, row.id, worked.fields);
    touched.set(row.organization_id, [...(touched.get(row.organization_id) ?? []), row.id]);
    people += 1;
  }
  for (const [org, ids] of touched) await refreshSearchText(client, org, ids);
  if (people) console.info(`[candidates] working out details: ${people} ${people === 1 ? "person" : "people"} got a designation, a company or their total experience from the employers on the resume`);
  return people;
}

/** One organisation at most once in a while: the summary route asks on every page load. True when it is this call's turn. */
const lastInferAt = new Map<string, number>();
export async function inferMissingDetailsSometimes(client: SupabaseClient, orgId: string, everyMs = 5 * 60 * 1000): Promise<boolean> {
  const last = lastInferAt.get(orgId) ?? 0;
  if (Date.now() - last < everyMs) return false;
  lastInferAt.set(orgId, Date.now());
  await inferMissingDetails(client, orgId);
  return true;
}

// The worker ------------------------------------------------------------------------------------------------------------

export interface ResumeExtractOptions {
  budgetMs?: number;
  caller?: JsonCaller;
  now?: () => number;
}

export interface ResumeExtractResult {
  done: number;
  created: number;
  failed: number;
  /** The model was busy (429 / overloaded): the run stopped early and the files wait for the next one. */
  paused: boolean;
  remaining: number;
}

/** A model that is rate-limited or overloaded: wait, do not count a failure. Shared with the scan reader. */
export const modelBusy = (message: string) => /\b(429|529|503|rate.?limit|overloaded|too many requests)\b/i.test(message);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function extractMigrationMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return ["42703", "42P01", "PGRST204", "PGRST205"].includes(error.code ?? "") || /does not exist|schema cache/i.test(error.message ?? "");
}

let warnedMissing = false;
function warnMissing(error: unknown) {
  if (warnedMissing) return;
  warnedMissing = true;
  console.error("[candidates] reading resume details needs migration 20261111000002_candidate_resume_extraction.sql", message(error));
}

/** One organisation, within the time budget. Never throws. */
export async function processResumeExtraction(client: SupabaseClient, orgId: string, options: ResumeExtractOptions = {}): Promise<ResumeExtractResult> {
  const now = options.now ?? Date.now;
  const caller = options.caller ?? jobCaller("candidate_extract");
  const deadline = now() + (options.budgetMs ?? RESUME_EXTRACT_BUDGET_MS.afterUpload);
  const result: ResumeExtractResult = { done: 0, created: 0, failed: 0, paused: false, remaining: -1 };

  const stale = new Date(now() - RESUME_TEXT_STALE_MINUTES * 60_000).toISOString();
  const reset = await client.from(TABLE).update({ extract_status: "pending" }).eq("organization_id", orgId).eq("extract_status", "working").lt("updated_at", stale);
  if (reset.error) {
    if (extractMigrationMissing(reset.error)) warnMissing(reset.error);
    else console.error("[candidates] resume details: reset failed", message(reset.error));
    return result;
  }

  const attempted = new Set<string>();
  while (now() < deadline - SAFETY_MS && !result.paused) {
    let list = client
      .from(TABLE)
      .select("id")
      .eq("organization_id", orgId)
      .eq("status", "ready")
      .eq("text_status", "ready")
      .eq("extract_status", "pending")
      .not("resume_text", "is", null)
      .order("created_at")
      .limit(RESUME_EXTRACT_BATCH);
    if (attempted.size) list = list.not("id", "in", `(${[...attempted].join(",")})`) as unknown as typeof list;
    const waiting = await list;
    if (waiting.error) {
      console.error("[candidates] resume details: listing failed", message(waiting.error));
      break;
    }
    const ids = (waiting.data ?? []).map((r) => r.id as string);
    if (!ids.length) break;
    const claimed = await client
      .from(TABLE)
      .update({ extract_status: "working", updated_at: new Date(now()).toISOString() })
      .eq("organization_id", orgId)
      .eq("extract_status", "pending")
      .in("id", ids)
      .select("id, file_name, candidate_id, downloaded_at, resume_text, emails, phones, uploaded_by, extract_attempts, duplicate_state, mail_review_required, source_candidate_id");
    if (claimed.error) {
      console.error("[candidates] resume details: claim failed", message(claimed.error));
      break;
    }
    const rows = (claimed.data ?? []) as unknown as FileRow[];
    if (!rows.length) break;

    let next = 0;
    const lane = async () => {
      while (next < rows.length) {
        const row = rows[next];
        next += 1;
        attempted.add(row.id);
        if (result.paused || now() >= deadline - SAFETY_MS) {
          await client.from(TABLE).update({ extract_status: "pending" }).eq("id", row.id).eq("extract_status", "working");
          continue;
        }
        await extractOne(client, orgId, row, caller, now, result);
      }
    };
    await Promise.all(Array.from({ length: Math.min(RESUME_EXTRACT_PARALLEL, rows.length) }, lane));
  }

  const remaining = await client
    .from(TABLE)
    .select("id", { count: "exact", head: true })
    .eq("organization_id", orgId)
    .eq("status", "ready")
    .eq("text_status", "ready")
    .or("extract_status.eq.pending,extract_status.eq.working");
  result.remaining = remaining.error ? -1 : remaining.count ?? 0;
  return result;
}

async function extractOne(client: SupabaseClient, orgId: string, row: FileRow, caller: JsonCaller, now: () => number, result: ResumeExtractResult): Promise<void> {
  const at = () => new Date(now()).toISOString();
  const update = (values: Record<string, unknown>) => client.from(TABLE).update({ ...values, updated_at: at() }).eq("id", row.id).eq("organization_id", orgId).eq("extract_status", "working");
  if (!row.resume_text) {
    await update({ extract_status: "skipped", extract_error: "No text" });
    return;
  }
  let reply: ExtractReply;
  try {
    reply = await extractResume(row.resume_text, caller);
  } catch (error) {
    const why = message(error);
    if (modelBusy(why)) {
      // The model is busy: hand the file back untouched and stop this run; the next one tries again.
      result.paused = true;
      await update({ extract_status: "pending", extract_error: `Model busy: ${why.slice(0, 200)}` });
      return;
    }
    const attempts = (Number(row.extract_attempts) || 0) + 1;
    const givenUp = attempts >= RESUME_EXTRACT_MAX_ATTEMPTS;
    console.error(`[candidates] resume details: ${row.file_name} attempt ${attempts} failed`, why);
    await update({ extract_status: givenUp ? "failed" : "pending", extract_attempts: attempts, extract_error: why.slice(0, 500) });
    if (givenUp) result.failed += 1;
    return;
  }
  try {
    if (await resumeReadingStopped(client, orgId, row.id)) return;
    // A merge may have finished while the model was reading the file.
    const link = await client.from(TABLE).select("candidate_id, match_reason, refresh_profile")
      .eq("organization_id", orgId).eq("id", row.id).maybeSingle();
    if (link.error && !["42703", "PGRST204"].includes(link.error.code)) throw link.error;
    if (link.data) row.candidate_id = link.data.candidate_id;
    let reviewedCandidateId: string | undefined;
    if (row.candidate_id && link.data?.match_reason === "manual") {
      const resolved = await client.from("candidate_identity_reviews").select("resolution")
        .eq("organization_id", orgId).eq("source", "resume").eq("source_ref", row.id)
        .eq("status", "resolved").order("resolved_at", {ascending:false}).limit(1).maybeSingle();
      if (resolved.error) throw resolved.error;
      if (resolved.data?.resolution?.mergedInto === row.candidate_id) reviewedCandidateId = row.candidate_id;
    }
    if(row.source_candidate_id && !reviewedCandidateId){
      const identity=await saveCandidateIdentity(client,orgId,{...(reply.data.fullName?{full_name:reply.data.fullName}:{}),_emails:row.emails??[],_phones:row.phones??[],_fileId:row.id},
        {actor:row.uploaded_by,source:'resume',reference:row.id,candidateId:row.source_candidate_id});
      const linked=await client.from(TABLE).update({candidate_id:identity.candidateId,source_candidate_id:null,match_reason:'manual',matched_at:at()}).eq('organization_id',orgId).eq('id',row.id);if(linked.error)throw linked.error;
      row.candidate_id=identity.candidateId;
    }
    const applied = (row.duplicate_state === "pending" || row.mail_review_required) ? { created: false, filled: [] }
      : await applyExtraction(client, orgId, row, reply.data, { overwrite: !reviewedCandidateId && link.data?.refresh_profile === true, reviewedCandidateId });
    // Keep the extraction retryable until the email draft is saved.
    if(row.mail_review_required) {
      const {saveResumeProfileDraft}=await import('./email-work');
      await saveResumeProfileDraft(client,orgId,row.id,reply.data,reply.model);
    }
    const saved = await update({
      extract_status: "done", extract_error: null, extracted: reply.data, extract_model: reply.model, extracted_at: at(),
      extraction_confirmed_at: (row.duplicate_state === "pending" || row.mail_review_required) ? null : at(),
      tokens_in: reply.usage?.input ?? null, tokens_out: reply.usage?.output ?? null,
    });
    if (saved.error) throw saved.error;
    result.done += 1;
    if (applied.created) result.created += 1;
    console.info(`[candidates] resume details: ${row.file_name} -> ${applied.created ? "new candidate" : "filled"} ${applied.filled.join(", ") || "nothing new"} (${reply.model}, ${reply.usage?.input ?? "?"} in / ${reply.usage?.output ?? "?"} out)`);
  } catch (error) {
    if(error instanceof CandidateIdentityReview) {
      await update({candidate_id:null,extract_status:'done',extracted:reply.data,extract_error:error.message,extracted_at:at()});
      result.done+=1;
      return;
    }
    const attempts = (Number(row.extract_attempts) || 0) + 1;
    const givenUp = attempts >= RESUME_EXTRACT_MAX_ATTEMPTS;
    console.error(`[candidates] resume details: saving ${row.file_name} failed`, message(error));
    await update({ extract_status: givenUp ? "failed" : "pending", extract_attempts: attempts, extract_error: message(error).slice(0, 500) });
    if (givenUp) result.failed += 1;
  }
}

/** Every organisation with resumes waiting, until the budget is used. Never throws. */
export async function processResumeExtractionAll(client: SupabaseClient, options: ResumeExtractOptions = {}): Promise<{ organisations: number; done: number; created: number }> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? RESUME_EXTRACT_BUDGET_MS.cron);
  const { data, error } = await client.from(TABLE).select("organization_id").eq("status", "ready").eq("text_status", "ready").in("extract_status", ["pending", "working"]).limit(500);
  if (error) {
    if (extractMigrationMissing(error)) warnMissing(error);
    else console.error("[candidates] resume details: listing organisations failed", message(error));
    return { organisations: 0, done: 0, created: 0 };
  }
  const orgs = [...new Set((data ?? []).map((r) => r.organization_id as string))];
  let organisations = 0;
  let done = 0;
  let created = 0;
  for (const orgId of orgs) {
    const left = deadline - now();
    if (left <= SAFETY_MS * 2) break;
    const result = await processResumeExtraction(client, orgId, { ...options, budgetMs: left });
    organisations += 1;
    done += result.done;
    created += result.created;
    if (result.paused) break;
  }
  return { organisations, done, created };
}

/** Apply only the stored parsed result after an authenticated HR confirmation. */
/**
 * Owner 2026-12-17: "Update resume" with a file whose details were already read (the same CV was in the library):
 * apply them to the candidate now, overwriting, instead of waiting for a reader run that will not come. A file still
 * waiting to be read is left alone: the reader applies it (overwriting) when it gets there.
 */
export async function refreshProfileFromResume(client: SupabaseClient, orgId: string, id: string, userId: string): Promise<boolean> {
  const { data, error } = await client.from(TABLE).select("*").eq("organization_id", orgId).eq("id", id).maybeSingle();
  if (error) throw error;
  if (!data?.candidate_id || data.extract_status !== "done" || !data.extracted || data.duplicate_state === "pending" || data.mail_review_required) return false;
  const parsed = Reply.safeParse(data.extracted);
  if (!parsed.success) return false;
  await applyExtraction(client, orgId, { ...data, uploaded_by: userId } as FileRow, parsed.data, { overwrite: true });
  return true;
}

export async function confirmExtraction(client:SupabaseClient,orgId:string,id:string,userId:string,reviewedCandidateId?:string){
  const {data,error}=await client.from(TABLE).select('*').eq('organization_id',orgId).eq('id',id).eq('extract_status','done').maybeSingle();
  if(error || !data?.extracted) throw new Error('Parsed resume details are not available yet.');
  if(data.extraction_confirmed_at) return;
  if(data.mail_review_required)throw new CandidateActionError(409,'Review this email profile in Recruitment → Email before adding it to Candidates.');
  if(data.duplicate_state==='pending') throw new CandidateActionError(409,'Resolve the duplicate review before confirming these details.');
  const parsed=Reply.safeParse(data.extracted);if(!parsed.success)throw new CandidateActionError(400,'Stored parsed details are invalid. Read the resume again.');
  const at=new Date().toISOString();
  let query=client.from(TABLE).update({extraction_confirmed_at:at}).eq('organization_id',orgId).eq('id',id).is('extraction_confirmed_at',null);
  if (reviewedCandidateId) {
    if (data.candidate_id !== reviewedCandidateId) throw new CandidateActionError(409,'The resume link changed during review.');
    query=query.eq('candidate_id',reviewedCandidateId).eq('status','ready');
  }
  const claim=await query.select('id').maybeSingle();
  if(claim.error)throw claim.error;if(!claim.data)throw new CandidateActionError(409,'These details are already being confirmed.');
  try{
    await applyExtraction(client,orgId,{...data,uploaded_by:userId} as FileRow,parsed.data,{overwrite:!reviewedCandidateId && data.refresh_profile===true,reviewedCandidateId});
    if(reviewedCandidateId && data.extract_error){
      const cleared=await client.from(TABLE).update({extract_error:null}).eq('organization_id',orgId).eq('id',id).eq('extraction_confirmed_at',at);
      if(cleared.error)throw cleared.error;
    }
  }
  catch(error){await client.from(TABLE).update({extraction_confirmed_at:null}).eq('organization_id',orgId).eq('id',id).eq('extraction_confirmed_at',at);throw error;}
}
