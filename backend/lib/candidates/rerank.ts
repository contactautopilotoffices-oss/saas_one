/**
 * Step 3 of a search: score the compared records against the request and pick the top N.
 *
 *   AI (evidence only)  : role fit, domain / background, and experience when no minimum was given
 *   code (deterministic): location, notice, salary, and experience when a minimum was given
 *
 * The overall match is the weighted mean of the criteria that apply (config.CRITERION_WEIGHTS), so a search that
 * never mentions salary is not scored on salary. The model sees no name, email or phone: only work facts, under
 * short ids (c1, c2, ...) that are mapped back here, so it cannot invent a record. From 2026-11-17 (owner) the work
 * facts include what the resume says (skills, past roles, education, industry, the summary with the name and contacts
 * taken out) and the search keywords found, so "not stated" means on neither the record nor the resume.
 */
import { z } from "zod";

import { CHECKLIST_CALL, COMPARE_CALL, COMPARE_RESUME_CHARS, CRITERION_LABELS, CRITERION_WEIGHTS, MAX_REQUIREMENTS, RANK_JD_CHARS, RANK_RESUME_CHARS, RERANK_CALL } from "./config";
import { jobCaller, type JsonCaller } from "./models";
import { formatMonths } from "./normalize";
import { placeScore } from "./places";
import type { SearchSpec } from "./query-spec";
import { formatRupees, formatYears } from "./query-spec";
import { maskContacts } from "./resume-extract";
import { STATUS_LABELS, type CandidateRecord, type CriterionKey, type CriterionScore, type JdFit, type JobChecklist, type SearchResult } from "./types";

const AiItem = z.object({
  id: z.string(),
  role: z.coerce.number().min(0).max(100).catch(0),
  experience: z.coerce.number().min(0).max(100).catch(0),
  domain: z.coerce.number().min(0).max(100).catch(0),
  reasons: z.array(z.string().max(200)).max(4).catch([]),
  missing: z.array(z.string().max(200)).max(4).catch([]),
  summary: z.string().max(300).catch(""),
});
const AiReply = z.object({ ranking: z.array(z.unknown()) });
type AiScore = z.infer<typeof AiItem>;

/** The reply shape for Claude's structured output (0-100 ranges are still enforced by AiItem). */
export const RERANK_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    ranking: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          role: { type: "integer" },
          experience: { type: "integer" },
          domain: { type: "integer" },
          reasons: { type: "array", items: { type: "string" } },
          missing: { type: "array", items: { type: "string" } },
          summary: { type: "string" },
        },
        required: ["id", "role", "experience", "domain", "reasons", "missing", "summary"],
        additionalProperties: false,
      },
    },
  },
  required: ["ranking"],
  additionalProperties: false,
};

/** One record as the model sees it. */
/** Caps on what one record adds to the ranking prompt (owner 2026-11-17: the resume's facts go in too). */
const LINE_SKILLS = 20;
const LINE_PAST_ROLES = 3;
const LINE_SUMMARY_CHARS = 300;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The resume summary as the model may see it: the person's name, emails and phone numbers taken out (the summary was
 * written from the resume, and a resume starts with the name). Whole words only, so "Rao" does not touch "Raopur".
 */
export function scrubPersonal(text: string, fullName: string): string {
  return scrubName(text
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]")
    .replace(/\+?\d[\d\s-]{8,}\d/g, "[phone]"), fullName);
}

/**
 * A whole resume as the ranker may see it (owner 2026-12-16): emails and Indian phone numbers masked the way the
 * resume reader masks them (the summary's looser phone pattern would also eat date ranges like "2019 - 2021"), and the
 * person's name taken out.
 */
export function scrubResume(text: string, fullName: string, chars = RANK_RESUME_CHARS): string {
  return scrubName(maskContacts(text), fullName).slice(0, chars);
}

function scrubName(text: string, fullName: string): string {
  let out = text;
  const name = fullName.trim();
  const words = name ? [name, ...name.split(/\s+/).map((w) => w.replace(/[^\p{L}'-]/gu, "")).filter((w) => w.length >= 3)] : [];
  for (const word of words) out = out.replace(new RegExp(`(?<![\\p{L}])${escapeRe(word)}(?![\\p{L}])`, "giu"), "the candidate");
  return out
    .replace(/\s+/g, " ")
    // "Dattaram Muknak" -> one "the candidate", not two; capital at the start of a sentence.
    .replace(/the candidate(?:\s+the candidate)+/gi, "the candidate")
    .replace(/(^|[.!?]\s+)the candidate/g, (_, lead: string) => `${lead}The candidate`)
    .trim();
}

const WHERE_LABEL = { profile: "record", resume: "resume", both: "record + resume" } as const;

export function recordLine(id: string, r: CandidateRecord, resume?: string | null): string {
  const x = r.extras;
  const education = x ? [x.ugQualification, x.pgQualification, x.ppgQualification].filter((q) => q && q.toLowerCase() !== "none").join(", ") : "";
  const pastRoles = x?.pastCompanies?.slice(0, LINE_PAST_ROLES).map((c) => (c.designation ? `${c.designation} at ${c.company}` : c.company)).join("; ") ?? "";
  const summary = x?.resumeSummary ? scrubPersonal(x.resumeSummary, r.fullName).slice(0, LINE_SUMMARY_CHARS) : "";
  const found = (r.keywordHits ?? []).map((h) => `${h.text} (${WHERE_LABEL[h.where]})`).join(", ");
  const parts: [string, string | null][] = [
    ["role sourced for", r.role],
    ["current designation", r.currentDesignation],
    ["current organisation", r.currentOrganization],
    ["location", r.location],
    ["total experience", formatMonths(r.totalExpMonths)],
    ["relevant experience", formatMonths(r.relevantExpMonths)],
    ["notice", r.noticePeriodDays === null ? null : `${r.noticePeriodDays} days`],
    ["expected in-hand", r.expectedInhand === null ? null : `${formatRupees(r.expectedInhand)}/month`],
    ["status", STATUS_LABELS[r.status]],
    ["remark", r.remark],
    // Owner 2026-11-17: what the resume says, so a skill on the CV is not reported as "not stated".
    ["skills", x?.skills?.length ? x.skills.slice(0, LINE_SKILLS).join(", ") : null],
    ["past roles", pastRoles || null],
    ["education", [education, x?.institute].filter(Boolean).join(" · ") || null],
    ["industry", x?.industry ?? null],
    ["resume summary", summary || null],
    ["search keywords found", found || null],
    // Owner 2026-12-16: the whole resume (already scrubbed by scrubResume), so nothing the summary left out is "not shown".
    ["resume", resume?.trim() || null],
  ];
  return `${id} | ${parts.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(" | ")}`;
}

export const RERANK_SYSTEM = `You are a careful recruitment screener. You score candidate records against a recruiter's request, using ONLY what each record says.

A record is everything on its line: the role sourced for, designation, organisation, experience, notice, pay, status and remark, and, when the candidate has a resume, the skills, past roles, education, industry and resume summary read from it, and the search keywords found in the record or the resume.

Follow these steps in order for EVERY record. Do not skip any record or step.
1. role (0-100): how well the role sourced for, current designation, past roles and skills fit the requested job. Same job = 85-100; closely related job (e.g. MEP engineer for a BMS operator post) = 50-80; unrelated = 0-30.
2. experience (0-100): how well the relevant (and total) experience fits the level the request implies. Unknown experience = 40.
3. domain (0-100): how well the background (organisation type, industry, past roles, education, resume summary, remark) fits the request's industry or domain. Unknown = 40.
4. reasons: up to 2 short facts FROM THE RECORD that support the match (e.g. "5 years as BMS operator at BuildMyInfra", "Python and OpenCV in the resume").
5. missing: up to 2 things the recruiter must check because NOTHING on the record says them (e.g. "HVAC experience not stated"). A skill listed under skills or search keywords found IS stated: never list it here. Mention a past rejection or "not responding" remark here.
6. summary: one sentence, at most 20 words, on the fit.
Never invent skills, certifications, companies or numbers that are not in the record. Never use names, gender, age or religion (they are not given). Use the record ids exactly as given.

Reply with JSON only: {"ranking": [{"id": "c1", "role": 0, "experience": 0, "domain": 0, "reasons": [], "missing": [], "summary": ""}, ...]} with one entry per record.

Example record: c1 | role sourced for: BMS Operator | current designation: BMS Operator | current organisation: BuildMyInfra | location: Noida | total experience: 5 years | relevant experience: 5 years | notice: 30 days | status: Not responding | remark: Not responding | skills: BMS, Honeywell EBI, HVAC, Chillers | search keywords found: BMS (record + resume), Honeywell (resume)
Example entry for a request "BMS operator, 3+ years, Honeywell": {"id": "c1", "role": 95, "experience": 90, "domain": 70, "reasons": ["Current BMS operator at BuildMyInfra", "Honeywell EBI in the resume"], "missing": ["Was not responding to earlier calls"], "summary": "Strong direct fit with ample BMS and Honeywell experience; recheck availability."}`;

export function rerankUserPrompt(query: string, spec: SearchSpec, lines: string[]): string {
  return `Recruiter's request: ${query.slice(0, 2500)}
Understood as: ${spec.summary || "(see request)"}

Records (${lines.length}):
${lines.join("\n")}`;
}

export function parseRerankReply(text: string, ids: Set<string>): Map<string, AiScore> {
  const out = new Map<string, AiScore>();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return out;
  try {
    const reply = AiReply.safeParse(JSON.parse(text.slice(start, end + 1)));
    if (!reply.success) return out;
    for (const raw of reply.data.ranking) {
      const item = AiItem.safeParse(raw);
      if (item.success && ids.has(item.data.id) && !out.has(item.data.id)) out.set(item.data.id, item.data);
    }
  } catch {
    /* empty map = AI unavailable */
  }
  return out;
}

// ---------------------------------------------------------------------------
// Deterministic criteria
// ---------------------------------------------------------------------------
const UNKNOWN = 50;

/** Location / notice / salary / experience scores that do not need judgement, or undefined when not asked about. */
export function deterministicScores(r: CandidateRecord, spec: SearchSpec): Partial<Record<CriterionKey, number>> {
  const scores: Partial<Record<CriterionKey, number>> = {};
  const locations = [...(spec.must.locations ?? []), ...(spec.prefer.locations ?? [])];
  // Owner 2026-12-16: an area of the wanted city counts in full, another city of its metro area at 75 (places.ts).
  if (locations.length) scores.location = r.location ? placeScore(r.location, locations) : UNKNOWN;

  const maxNotice = spec.must.max_notice_days ?? spec.prefer.max_notice_days;
  if (maxNotice !== undefined) {
    const n = r.noticePeriodDays;
    scores.notice = n === null ? UNKNOWN : n <= maxNotice ? 100 : Math.round(100 * Math.max(0, 1 - (n - maxNotice) / Math.max(maxNotice, 15)));
  }

  const budget = spec.must.max_expected_inhand ?? spec.prefer.max_expected_inhand;
  if (budget !== undefined) {
    const e = r.expectedInhand;
    scores.salary = e === null ? UNKNOWN : e <= budget ? 100 : Math.round(100 * Math.max(0, 1 - (e - budget) / (0.3 * budget)));
  }

  const minExp = spec.must.min_relevant_exp_months ?? spec.prefer.min_relevant_exp_months;
  if (minExp !== undefined) {
    const x = r.relevantExpMonths;
    scores.experience = x === null ? 40 : x >= minExp ? 100 : Math.round((100 * x) / Math.max(minExp, 1));
  }
  return scores;
}

export function combine(scores: Partial<Record<CriterionKey, number>>): { overall: number; criteria: CriterionScore[] } {
  const keys = (Object.keys(CRITERION_WEIGHTS) as CriterionKey[]).filter((k) => scores[k] !== undefined);
  const totalWeight = keys.reduce((sum, k) => sum + CRITERION_WEIGHTS[k], 0);
  if (!totalWeight) return { overall: 0, criteria: [] };
  const criteria = keys.map((k) => ({
    key: k,
    label: CRITERION_LABELS[k],
    score: Math.round(scores[k]!),
    weight: Math.round((100 * CRITERION_WEIGHTS[k]) / totalWeight),
  }));
  const overall = keys.reduce((sum, k) => sum + scores[k]! * CRITERION_WEIGHTS[k], 0) / totalWeight;
  return { overall: Math.round(overall), criteria };
}

// ---------------------------------------------------------------------------
// Ranking against a JD (owner 2026-12-16): a checklist read once, each requirement checked with evidence, the score
// computed here, and a last comparison of the best candidates with each other.
// ---------------------------------------------------------------------------

const ChecklistReply = z.object({
  requirements: z.array(z.object({ text: z.string().trim().min(1).max(200), must: z.coerce.boolean().catch(true) })).min(1),
  min_years: z.coerce.number().min(0).max(50).nullable().catch(null),
  max_years: z.coerce.number().min(0).max(50).nullable().catch(null),
  experience_in: z.string().max(120).catch(""),
});

/** A checklist sent back by the page with a later group: the same shape, checked again. */
export const ChecklistSchema = z.object({
  requirements: z.array(z.object({ id: z.string().regex(/^r\d{1,2}$/), text: z.string().trim().min(1).max(200), must: z.boolean() })).min(1).max(MAX_REQUIREMENTS),
  minYears: z.number().min(0).max(50).nullable(),
  maxYears: z.number().min(0).max(50).nullable(),
  experienceIn: z.string().max(120),
});

export const CHECKLIST_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    requirements: {
      type: "array",
      items: { type: "object", properties: { text: { type: "string" }, must: { type: "boolean" } }, required: ["text", "must"], additionalProperties: false },
    },
    min_years: { type: ["number", "null"] },
    max_years: { type: ["number", "null"] },
    experience_in: { type: "string" },
  },
  required: ["requirements", "min_years", "max_years", "experience_in"],
  additionalProperties: false,
};

export const CHECKLIST_SYSTEM = `You turn a job description into a short checklist that a screener will tick off against each candidate's resume. You only fill the JSON.

Follow these steps in order. Do not skip any step.
1. List what the job needs the candidate to have done or to know, at most ${MAX_REQUIREMENTS} items, the core of the role first. Write each item as one short line a resume can show or fail to show ("Drafting lease and leave-and-licence agreements", "Property title due diligence"). Merge items that say the same thing.
2. must: true for what the JD calls required or mandatory and for the core duties of the role; false for what it calls preferred, nice to have, a plus or a bonus.
3. Leave out years of experience, location, salary, notice, timings and working days: they are scored separately. Put a degree in only when the JD requires it ("LL.B. degree").
4. min_years and max_years: the experience range the JD asks for, in years; null when it does not say. experience_in: the kind of work that experience must be in, in a few words ("legal work", "facility operations").
5. Reply with the JSON object only.

Example JD (shortened): "Legal Executive, Lower Parel. 1-4 years. LL.B. Draft and vet leave and licence agreements and leases; title due diligence; maintain the contract tracker. Knowledge of RERA a plus."
Example reply: {"requirements": [{"text": "Drafting and vetting leave and licence agreements and leases", "must": true}, {"text": "Property title due diligence", "must": true}, {"text": "Maintaining a contract tracker or contract records", "must": true}, {"text": "LL.B. degree", "must": true}, {"text": "Knowledge of RERA", "must": false}], "min_years": 1, "max_years": 4, "experience_in": "legal work"}`;

/** The JD read into a checklist, or null when no model could read it (the ranking then scores role and domain). */
export async function extractChecklist(jobText: string, caller: JsonCaller = jobCaller("candidate_rank")): Promise<JobChecklist | null> {
  const read = (text: string): JobChecklist | null => {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      const reply = ChecklistReply.safeParse(JSON.parse(text.slice(start, end + 1)));
      if (!reply.success) return null;
      const { min_years: min, max_years: max } = reply.data;
      return {
        requirements: reply.data.requirements.slice(0, MAX_REQUIREMENTS).map((r, i) => ({ id: `r${i + 1}`, text: r.text, must: r.must })),
        minYears: min,
        maxYears: max !== null && min !== null && max < min ? null : max,
        experienceIn: reply.data.experience_in.trim() || "the kind of work this job is",
      };
    } catch {
      return null;
    }
  };
  try {
    const reply = await caller({
      label: "candidate-search:checklist",
      system: CHECKLIST_SYSTEM,
      user: `Job description:\n${jobText.slice(0, RANK_JD_CHARS)}`,
      schema: CHECKLIST_JSON_SCHEMA,
      ...CHECKLIST_CALL,
      accept: (text) => read(text) !== null,
    });
    return read(reply.text);
  } catch (error) {
    console.warn("[candidates] checklist failed", error instanceof Error ? error.message : error);
    return null;
  }
}

const Met = z.enum(["yes", "partly", "no"]);
const CheckItem = z.object({
  id: z.string(),
  checks: z.array(z.object({ req: z.string(), met: Met.catch("no"), evidence: z.string().max(300).catch("") })).catch([]),
  relevant_years: z.coerce.number().min(0).max(60).nullable().catch(null),
  summary: z.string().max(400).catch(""),
});
type CheckScore = z.infer<typeof CheckItem>;

export const CHECK_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    ranking: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          checks: {
            type: "array",
            items: {
              type: "object",
              properties: { req: { type: "string" }, met: { type: "string", enum: ["yes", "partly", "no"] }, evidence: { type: "string" } },
              required: ["req", "met", "evidence"],
              additionalProperties: false,
            },
          },
          relevant_years: { type: ["number", "null"] },
          summary: { type: "string" },
        },
        required: ["id", "checks", "relevant_years", "summary"],
        additionalProperties: false,
      },
    },
  },
  required: ["ranking"],
  additionalProperties: false,
};

export const CHECK_SYSTEM = `You are a careful recruitment screener. For each candidate you check every requirement of one job against what the candidate's record and resume say. You do not give overall scores: the portal computes them from your checks.

A candidate is everything on its line: the record's fields and, when there is one, the full resume text after "resume:".

Follow these steps in order for EVERY candidate. Do not skip any candidate, requirement or step.
1. For each requirement (r1, r2, ...): met = "yes" when the record or resume clearly shows the candidate has done or has it; "partly" when it shows something close, a smaller part of it, or only study or an internship; "no" when nothing shows it. Read the whole resume before deciding "no".
2. evidence: for "yes" or "partly", a short quote or close paraphrase from the record or resume, at most 15 words, that shows it; "" for "no".
3. relevant_years: the years of work in the kind of work named below, counting only jobs that were that kind of work (leave out studies and unrelated jobs; count internships and traineeships at half). Use the dates in the resume. null when no dates are given.
4. summary: one sentence, at most 25 words, on how well the candidate fits THIS job.
Judge only by what is written. Never invent skills, duties, companies or dates. Never use names, gender, age or religion (they are not given). Use the candidate ids and requirement ids exactly as given.

Reply with JSON only: {"ranking": [{"id": "c1", "checks": [{"req": "r1", "met": "yes", "evidence": ""}, ...], "relevant_years": 0, "summary": ""}, ...]} with one entry per candidate and one check per requirement.

Example requirements: r1 Drafting leave and licence agreements (must) | r2 Property title due diligence (must) | r3 Knowledge of RERA (preferred). Kind of work: legal work.
Example candidate: c1 | current designation: Legal Associate | location: Mumbai | resume: Legal Associate, ABC Realty (Jun 2022 - Dec 2024): drafted leave and licence agreements and lease deeds for commercial units; coordinated stamping and registration. Legal Intern, XYZ Advocates (Jan 2022 - May 2022): court filings.
Example entry: {"id": "c1", "checks": [{"req": "r1", "met": "yes", "evidence": "drafted leave and licence agreements and lease deeds for commercial units"}, {"req": "r2", "met": "no", "evidence": ""}, {"req": "r3", "met": "no", "evidence": ""}], "relevant_years": 2.7, "summary": "Direct leave and licence drafting at a realty firm; title due diligence and RERA not shown."}`;

export function checkUserPrompt(jobText: string, checklist: JobChecklist, lines: string[]): string {
  const range = checklist.minYears === null && checklist.maxYears === null ? "not stated"
    : `${checklist.minYears ?? 0}${checklist.maxYears === null ? "+" : `-${checklist.maxYears}`} years`;
  return `Job description:
${jobText.slice(0, RANK_JD_CHARS)}

Requirements:
${checklist.requirements.map((r) => `${r.id} ${r.text} (${r.must ? "must" : "preferred"})`).join("\n")}
Kind of work for relevant_years: ${checklist.experienceIn} (the JD asks for ${range})

Candidates (${lines.length}):
${lines.join("\n")}`;
}

export function parseCheckReply(text: string, ids: Set<string>): Map<string, CheckScore> {
  const out = new Map<string, CheckScore>();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return out;
  try {
    const reply = AiReply.safeParse(JSON.parse(text.slice(start, end + 1)));
    if (!reply.success) return out;
    for (const raw of reply.data.ranking) {
      const item = CheckItem.safeParse(raw);
      if (item.success && ids.has(item.data.id) && item.data.checks.length && !out.has(item.data.id)) out.set(item.data.id, item.data);
    }
  } catch {
    /* empty map = AI unavailable */
  }
  return out;
}

const MET_VALUE = { yes: 1, partly: 0.5, no: 0 } as const;
/** A required item counts this many times a preferred one. */
const MUST_WEIGHT = 3;

/** 0-100 from the checks: each requirement's yes / partly / no, a must counting three times; an unchecked one is "no". */
export function requirementScore(checklist: JobChecklist, checks: CheckScore["checks"]): number {
  const met = new Map(checks.map((c) => [c.req, c.met]));
  let got = 0;
  let total = 0;
  for (const r of checklist.requirements) {
    const weight = r.must ? MUST_WEIGHT : 1;
    total += weight;
    got += weight * MET_VALUE[met.get(r.id) ?? "no"];
  }
  return total ? Math.round((100 * got) / total) : 0;
}

/**
 * 0-100 for the relevant years the resume shows against the JD's range (owner 2026-12-16: total years count an earlier
 * career in another field, so they are not used): inside the range 100; under the minimum in proportion; over the
 * maximum 15 points less per year, never under 40. Unknown years: 40. Undefined when the JD gives no range.
 */
export function experienceScore(years: number | null, min: number | null, max: number | null): number | undefined {
  if (min === null && max === null) return undefined;
  if (years === null) return 40;
  if (min !== null && years < min) return Math.round((100 * years) / Math.max(min, 0.5));
  if (max !== null && years > max) return Math.max(40, Math.round(100 - 15 * (years - max)));
  return 100;
}

/**
 * What the checks found, for the result card (owner 2026-12-16: "the exact reason why it was ranked so", in the places
 * the card has today): EVERY requirement met or partly met with its resume quote, musts first, and every one not
 * shown under Check, musts first. Each is marked Must, Partly or Preferred, as it counts in the score.
 */
export function checkFindings(checklist: JobChecklist, checks: CheckScore["checks"]): { reasons: string[]; missing: string[] } {
  const met = new Map(checks.map((c) => [c.req, c]));
  const order = [...checklist.requirements].sort((a, b) => Number(b.must) - Number(a.must));
  const reasons: string[] = [];
  const missing: string[] = [];
  for (const r of order) {
    const c = met.get(r.id);
    if (!c || c.met === "no") { missing.push(`${r.must ? "Must" : "Preferred"} · ${r.text}: not shown in the resume`.slice(0, 260)); continue; }
    const quote = c.evidence.trim() ? `: “${c.evidence.trim()}”` : "";
    reasons.push(`${c.met === "partly" ? "Partly" : r.must ? "Must" : "Preferred"} · ${r.text}${quote}`.slice(0, 260));
  }
  return { reasons, missing };
}

/**
 * The checks as the card and the quick view show them (owner 2026-12-17): every requirement in the checklist's order
 * with yes / partly / no and its resume quote, the relevant years, and the AI's own sentence. An unchecked one is "no".
 */
export function jdFit(checklist: JobChecklist, checks: CheckScore["checks"], relevantYears: number | null, summary: string): JdFit {
  const met = new Map(checks.map((c) => [c.req, c]));
  return {
    checks: checklist.requirements.map((r) => {
      const c = met.get(r.id);
      const value = c?.met ?? "no";
      return { id: r.id, text: r.text, must: r.must, met: value, evidence: value === "no" ? "" : c?.evidence.trim() ?? "" };
    }),
    relevantYears: relevantYears === null ? null : Math.round(relevantYears * 10) / 10,
    minYears: checklist.minYears,
    maxYears: checklist.maxYears,
    experienceIn: checklist.experienceIn,
    verdict: summary.trim(),
  };
}

/** The JD's experience range in words: "1-4", "at least 2", "up to 5", or "" when it gives none. */
function rangeWords(min: number | null, max: number | null): string {
  if (min !== null && max !== null) return `${min}–${max}`;
  if (min !== null) return `at least ${min}`;
  if (max !== null) return `up to ${max}`;
  return "";
}

/**
 * The card's "Why it fits" line when ranked against a JD (owner 2026-12-16): how the score was reached, written here
 * from the same numbers that made it, so it can never disagree with the score. Each criterion, its weight and what it
 * was scored on.
 */
export function scoreLine(
  checklist: JobChecklist,
  checks: CheckScore["checks"],
  relevantYears: number | null,
  record: CandidateRecord,
  overall: number,
  criteria: CriterionScore[],
): string {
  const met = new Map(checks.map((c) => [c.req, c.met]));
  const count = (must: boolean, value: "yes" | "partly") => checklist.requirements.filter((r) => r.must === must && met.get(r.id) === value).length;
  const musts = checklist.requirements.filter((r) => r.must).length;
  const preferred = checklist.requirements.length - musts;
  const range = rangeWords(checklist.minYears, checklist.maxYears);
  const detail = (key: CriterionKey): string => {
    if (key === "requirements") {
      const bits = [];
      if (musts) bits.push(`${count(true, "yes")} of ${musts} must-haves met${count(true, "partly") ? `, ${count(true, "partly")} partly` : ""}`);
      if (preferred) bits.push(`${count(false, "yes")} of ${preferred} preferred met${count(false, "partly") ? `, ${count(false, "partly")} partly` : ""}`);
      return bits.join("; ");
    }
    if (key === "experience") {
      const years = relevantYears === null ? "relevant years not clear from the resume" : `about ${Math.round(relevantYears * 10) / 10} years of ${checklist.experienceIn}`;
      return range ? `${years}; the JD asks ${range}` : years;
    }
    if (key === "location") return record.location || "location not given";
    if (key === "notice") return record.noticePeriodDays === null ? "notice not given" : `${record.noticePeriodDays} days notice`;
    if (key === "salary") return record.expectedInhand === null ? "expected salary not given" : `expects ₹${record.expectedInhand.toLocaleString("en-IN")} a month`;
    return "";
  };
  const parts = criteria.map((c) => {
    const d = detail(c.key);
    return `${c.label} ${c.score} at ${c.weight}% weight${d ? ` (${d})` : ""}`;
  });
  return `${overall}% from ${parts.join(", ")}.`;
}

const CompareReply = z.object({ order: z.array(z.string()).min(1) });

export const COMPARE_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: { order: { type: "array", items: { type: "string" } } },
  required: ["order"],
  additionalProperties: false,
};

export const COMPARE_SYSTEM = `You are a senior recruiter choosing whom to interview first for one job. The finalists below were each checked on their own; you now compare them WITH EACH OTHER and put them in order, best first.

Follow these steps in order. Do not skip any step or candidate.
1. Read the job description and the requirements. The must requirements and the core duties of the role matter most.
2. For each candidate, read the record, the first check and the resume: how directly their past work matches the core duties, how deep and how recent it is, and how well their relevant experience fits the range asked for (too little and far too much both fit worse).
3. Put every candidate in order, best fit first. Use each id exactly once, exactly as given.
Judge only by what is written. Never use names, gender, age or religion (they are not given).

Reply with JSON only: {"order": ["c3", "c1", ...]}`;

/**
 * The last step of a ranking against a JD: the best candidates compared with each other. Returns the record ids best
 * first, or null when no model answered with a usable order. `prior` is each record's first-pass score and findings.
 */
export async function compareFinalists(
  jobText: string,
  checklist: JobChecklist,
  finalists: { record: CandidateRecord; resume: string | null; score: number; reasons: string[]; missing: string[] }[],
  caller: JsonCaller = jobCaller("candidate_rank"),
): Promise<{ order: string[]; model: string } | null> {
  if (finalists.length < 2) return null;
  const ids = finalists.map((_, i) => `c${i + 1}`);
  const read = (text: string): string[] | null => {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      const reply = CompareReply.safeParse(JSON.parse(text.slice(start, end + 1)));
      if (!reply.success) return null;
      const seen = new Set<string>();
      const order = reply.data.order.filter((id) => ids.includes(id) && !seen.has(id) && seen.add(id));
      // Most of the finalists placed, or the order says too little to trust.
      return order.length >= Math.ceil(ids.length * 0.8) ? [...order, ...ids.filter((id) => !seen.has(id))] : null;
    } catch {
      return null;
    }
  };
  const lines = finalists.map((f, i) => [
    recordLine(ids[i], f.record, f.resume?.slice(0, COMPARE_RESUME_CHARS)),
    `   first check: ${f.score}% | shown: ${f.reasons.join("; ") || "nothing"} | not shown: ${f.missing.join("; ") || "nothing"}`,
  ].join("\n"));
  try {
    const reply = await caller({
      label: "candidate-search:compare",
      system: COMPARE_SYSTEM,
      user: `${checkUserPrompt(jobText, checklist, [])}\n\nFinalists (${lines.length}):\n${lines.join("\n")}`.replace("\nCandidates (0):\n", "\n"),
      schema: COMPARE_JSON_SCHEMA,
      ...COMPARE_CALL,
      accept: (text) => read(text) !== null,
    });
    const order = read(reply.text);
    return order ? { order: order.map((id) => finalists[ids.indexOf(id)].record.id), model: reply.model } : null;
  } catch (error) {
    console.warn("[candidates] final comparison failed", error instanceof Error ? error.message : error);
    return null;
  }
}

export interface RerankOutcome {
  results: SearchResult[];
  aiRanked: boolean;
  /** The model that ranked (null when the AI ranking was unavailable). */
  model: string | null;
}

/** Ranking against a JD (owner 2026-12-16): the checklist every record is checked on, and each record's scrubbed resume. */
export interface RerankOptions {
  checklist?: JobChecklist | null;
  /** The job description the checklist came from (the query is then the JD itself). */
  jobText?: string;
  /** Resume text by record id, already scrubbed with scrubResume. */
  resumes?: Map<string, string>;
}

/**
 * Score `records` (already in search order) and return the top N. If the model is unavailable, the records keep
 * their search order with the deterministic criteria only and no match percent.
 *
 * With a checklist the model checks each requirement with evidence and counts the relevant years, and the score is
 * computed here from those (requirements, experience against the JD's range, then location / notice / salary). Without
 * one it scores role, experience and domain as before.
 */
export async function rerank(
  query: string,
  spec: SearchSpec,
  records: CandidateRecord[],
  topN: number,
  caller: JsonCaller = jobCaller("candidate_rank"),
  options: RerankOptions = {},
): Promise<RerankOutcome> {
  if (!records.length) return { results: [], aiRanked: false, model: null };
  const ids = records.map((_, i) => `c${i + 1}`);
  const idSet = new Set(ids);
  const checklist = options.checklist ?? null;
  const lines = records.map((r, i) => recordLine(ids[i], r, options.resumes?.get(r.id)));
  // The ranking counts as AI-made only if the model scored most of the records; a reply that doesn't goes to the backup.
  const enough = Math.ceil(records.length * 0.8);
  const parse = (text: string) => (checklist ? parseCheckReply(text, idSet) : parseRerankReply(text, idSet));
  let ai = new Map<string, AiScore | CheckScore>();
  let model: string | null = null;
  try {
    const reply = await caller({
      label: "candidate-search:rerank",
      system: checklist ? CHECK_SYSTEM : RERANK_SYSTEM,
      user: checklist ? checkUserPrompt(options.jobText || query, checklist, lines) : rerankUserPrompt(query, spec, lines),
      schema: checklist ? CHECK_JSON_SCHEMA : RERANK_JSON_SCHEMA,
      ...RERANK_CALL,
      accept: (text) => parse(text).size >= enough,
    });
    ai = parse(reply.text);
    model = reply.model;
  } catch (error) {
    console.warn("[candidates] rerank failed", error instanceof Error ? error.message : error);
  }
  const aiRanked = ai.size >= enough;

  const scored = records.map((record, i) => {
    const fixed = deterministicScores(record, spec);
    const fromAi = aiRanked ? ai.get(ids[i]) : undefined;
    const scores: Partial<Record<CriterionKey, number>> = { ...fixed };
    let reasons: string[] = [];
    let missing: string[] = [];
    let fit: JdFit | undefined;
    if (fromAi && checklist && "checks" in fromAi) {
      fit = jdFit(checklist, fromAi.checks, fromAi.relevant_years, fromAi.summary);
      scores.requirements = requirementScore(checklist, fromAi.checks);
      const exp = experienceScore(fromAi.relevant_years, checklist.minYears, checklist.maxYears);
      if (exp !== undefined) scores.experience = exp;
      ({ reasons, missing } = checkFindings(checklist, fromAi.checks));
      if (fromAi.relevant_years !== null) {
        const range = rangeWords(checklist.minYears, checklist.maxYears);
        reasons.push(`About ${Math.round(fromAi.relevant_years * 10) / 10} years of ${checklist.experienceIn}${range ? ` (the JD asks ${range})` : ""}`);
      }
    } else if (fromAi && "role" in fromAi) {
      scores.role = fromAi.role;
      scores.domain = fromAi.domain;
      if (scores.experience === undefined) scores.experience = fromAi.experience;
      ({ reasons, missing } = fromAi);
    }
    const { overall, criteria } = combine(scores);
    // Against a JD the line says how the score was reached; otherwise the AI's sentence, as before.
    const summary = fromAi && checklist && "checks" in fromAi
      ? scoreLine(checklist, fromAi.checks, fromAi.relevant_years, record, overall, criteria)
      : fromAi?.summary || (aiRanked ? "The AI did not score this record." : fallbackSummary(record));
    return {
      order: i,
      unscored: aiRanked && !fromAi,
      overall,
      result: {
        rank: 0,
        record,
        matchPercent: aiRanked && fromAi ? overall : null,
        criteria,
        reasons,
        missing,
        summary,
        ...(fit ? { fit } : {}),
      } satisfies SearchResult,
    };
  });

  if (aiRanked) scored.sort((a, b) => Number(a.unscored) - Number(b.unscored) || b.overall - a.overall || a.order - b.order);
  return {
    aiRanked,
    model: aiRanked ? model : null,
    results: scored.slice(0, topN).map((s, i) => ({ ...s.result, rank: i + 1 })),
  };
}

function fallbackSummary(r: CandidateRecord): string {
  const bits = [r.currentDesignation || r.role, r.relevantExpMonths !== null ? `${formatYears(r.relevantExpMonths)} relevant` : null, r.location];
  return bits.filter(Boolean).join(" · ") || "Matched the search.";
}
