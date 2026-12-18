/**
 * Records (one per Excel row or hand-added entry): list, read, add, edit, soft-delete, restore.
 * Every function takes the organisation id and scopes every query to it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { CandidateActionError } from './errors';
import {semanticAdditionalFields} from './ingestion-fields';
import { distinctCandidateIds } from "./distinct";
import { MatchFilters, matchArgs, matchingPage } from "./match-query";
import { saveCandidateIdentity } from './identity';
export { CandidateActionError } from './errors';

import { INFERABLE_FIELDS, type InferableField } from "./infer";
import { parseEmail, parsePhone } from "./normalize";
import { buildSearchText } from "./profile";
import { RECORD_STATUSES, RESUME_SOURCE, type CandidateExtras, type CandidateListResponse, type CandidateRecord, type PastCompany } from "./types";


/** A row of the candidate_records view. */
export interface RecordRow {
  alternate_phone?: string | null; state?: string | null; willing_to_relocate?: boolean | null;
  certifications?: string[]; date_of_birth?: string | null; last_working_day?: string | null;
  current_ctc?: number | null; expected_ctc?: number | null; legacy_notes?: string | null;
  updated_by_name?: string;
  last_contacted_at?: string | null; incomplete?: boolean;
  id: string;
  organization_id: string;
  candidate_id: string;
  sheet_id: string | null;
  sheet_name: string | null;
  source_row: number | null;
  full_name: string;
  email: string | null;
  phone: string | null;
  current_organization: string | null;
  current_designation: string | null;
  location: string | null;
  total_exp_months: number | null;
  role: string | null;
  candidate_source: string | null;
  has_job_application?: boolean;
  sourcing_date: string | null;
  relevant_exp_months: number | null;
  notice_period_days: number | null;
  current_inhand: number | null;
  expected_inhand: number | null;
  remark: string | null;
  status: CandidateRecord["status"];
  indexed: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  sheet_live: boolean;
  // Migration 20261107000001; present only when RESUME_COLUMNS were selected.
  industry?: string | null;
  preferred_locations?: string[] | null;
  ug_qualification?: string | null;
  pg_qualification?: string | null;
  ppg_qualification?: string | null;
  institute?: string | null;
  education_type?: CandidateExtras["educationType"];
  degree_year?: number | null;
  career_break?: boolean | null;
  defence_background?: CandidateExtras["defenceBackground"];
  serving_notice?: boolean | null;
  // Migration 20261110000001; with RESUME_COLUMNS.
  has_resume?: boolean;
  // Migration 20261111000002 (phase 4); with RESUME_COLUMNS.
  skills?: string[] | null;
  past_companies?: PastCompany[] | null;
  resume_summary?: string | null;
}

const BASE_RECORD_COLUMNS =
  "id, organization_id, candidate_id, sheet_id, sheet_name, source_row, full_name, email, phone, current_organization, " +
  "current_designation, location, total_exp_months, role, candidate_source, sourcing_date, relevant_exp_months, " +
  "notice_period_days, current_inhand, expected_inhand, remark, status, indexed, created_at, updated_at, deleted_at, sheet_live, " +
  "alternate_phone, state, willing_to_relocate, certifications, date_of_birth, last_working_day, current_ctc, expected_ctc, legacy_notes, last_contacted_at, incomplete, updated_by_name";
export const RECORD_COLUMNS = `${BASE_RECORD_COLUMNS}, has_job_application`;
const LEGACY_RECORD_COLUMNS=BASE_RECORD_COLUMNS.split(", alternate_phone")[0];
/** Older views lack the additional profile fields; keep their existing read contract. */
export async function readRecordColumns<T extends {error:{message?:string;code?:string}|null}>(run:(columns:string)=>PromiseLike<T>):Promise<T>{
  let result=await run(RECORD_COLUMNS);
  if (['42703', 'PGRST204'].includes(result.error?.code ?? '') && /has_job_application/.test(result.error?.message ?? '')) result=await run(BASE_RECORD_COLUMNS);
  return result.error?.code==='42703' && /alternate_phone|willing_to_relocate|certifications|date_of_birth|last_working_day|current_ctc|expected_ctc|legacy_notes|last_contacted_at|incomplete|updated_by_name|\bstate\b/.test(result.error.message??'') ? run(LEGACY_RECORD_COLUMNS) : result;
}

/**
 * The fields resumes will fill (migration 20261107000001) and has_resume (20261110000001). Selected only by the filter
 * panel, which copes without them (both migrations go together).
 */
export const RESUME_COLUMNS =
  "industry, preferred_locations, ug_qualification, pg_qualification, ppg_qualification, institute, education_type, " +
  "degree_year, career_break, defence_background, serving_notice, has_resume, skills, past_companies, resume_summary";

export function toRecord(row: RecordRow): CandidateRecord {
  return {
    id: row.id,
    candidateId: row.candidate_id,
    updatedByName: row.updated_by_name,
    sheetId: row.sheet_id,
    sheetName: row.sheet_name,
    sourceRow: row.source_row,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    ...(row.alternate_phone === undefined ? {} : { alternatePhone: row.alternate_phone, state: row.state, willingToRelocate: row.willing_to_relocate,
      certifications: row.certifications ?? [], dateOfBirth: row.date_of_birth ? new Date(row.date_of_birth).toISOString().slice(0,10) : null, lastWorkingDay: row.last_working_day ? new Date(row.last_working_day).toISOString().slice(0,10) : null,
      currentAnnualCtc: row.current_ctc === null || row.current_ctc === undefined ? null : Number(row.current_ctc),
      expectedAnnualCtc: row.expected_ctc === null || row.expected_ctc === undefined ? null : Number(row.expected_ctc),
      legacyNotes: row.legacy_notes, lastContactedAt: row.last_contacted_at, incomplete: row.incomplete }),
    currentOrganization: row.current_organization,
    currentDesignation: row.current_designation,
    location: row.location,
    totalExpMonths: row.total_exp_months,
    role: row.role,
    candidateSource: row.candidate_source,
    hasJobApplication: row.has_job_application,
    sourcingDate: row.sourcing_date,
    relevantExpMonths: row.relevant_exp_months,
    noticePeriodDays: row.notice_period_days,
    currentInhand: row.current_inhand,
    expectedInhand: row.expected_inhand,
    remark: row.remark,
    status: row.status,
    indexed: row.indexed,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    ...(row.industry === undefined ? {} : {
      extras: {
        industry: row.industry ?? null,
        preferredLocations: row.preferred_locations ?? [],
        ugQualification: row.ug_qualification ?? null,
        pgQualification: row.pg_qualification ?? null,
        ppgQualification: row.ppg_qualification ?? null,
        institute: row.institute ?? null,
        educationType: row.education_type ?? null,
        degreeYear: row.degree_year ?? null,
        careerBreak: row.career_break ?? null,
        defenceBackground: row.defence_background ?? null,
        servingNotice: row.serving_notice ?? null,
        skills: row.skills ?? [],
        pastCompanies: row.past_companies ?? [],
        resumeSummary: row.resume_summary ?? null,
      },
    }),
    ...(row.has_resume === undefined ? {} : { hasResume: Boolean(row.has_resume) }),
  };
}

// ---------------------------------------------------------------------------
// Input validation (POST / PATCH bodies)
// ---------------------------------------------------------------------------
const text = (max: number) =>
  z
    .string()
    .max(max, `Must be ${max} characters or fewer`)
    .transform((value) => value.replace(/\s+/g, " ").trim() || null)
    .nullable()
    .optional();
/** A short list of words (skills, cities): trimmed, no blanks, no repeats (whatever the letter case). */
const words = (max: number, each: number) =>
  z
    .array(z.string().max(each, `Each must be ${each} characters or fewer`))
    .max(max, `At most ${max}`)
    .transform((list) => {
      const seen = new Set<string>();
      return list.map((value) => value.replace(/\s+/g, " ").trim()).filter((value) => {
        const key = value.toLowerCase();
        if (!value || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    })
    .optional();
const months = z.number().int().min(0).max(720).nullable().optional();
const rupees = z.number().int().min(0).max(10_000_000).nullable().optional();
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => {
  const date = new Date(`${s}T00:00:00Z`); return Number.isFinite(+date) && date.toISOString().slice(0, 10) === s;
}, "Give a real calendar date.").nullable().optional();

const InputSchema = z.object({
  customFields:z.record(z.string().min(1).max(350),z.union([z.string().max(20000),z.number().finite(),z.boolean(),z.array(z.string().max(2000)).max(100),z.null()])).refine(v=>Object.keys(v).length<=350,"Too many additional fields").optional(),
  fullName: z.string().max(120).transform((value) => value.replace(/\s+/g, " ").trim()),
  email: text(200),
  phone: text(40),
  alternatePhone: text(40), state: text(120), willingToRelocate: z.boolean().nullable().optional(),
  certifications: words(40, 120), dateOfBirth: calendarDate, lastWorkingDay: calendarDate,
  currentAnnualCtc: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  expectedAnnualCtc: z.number().int().min(0).max(1_000_000_000).nullable().optional(), legacyNotes: text(20000),
  currentOrganization: text(200),
  currentDesignation: text(200),
  location: text(120),
  totalExpMonths: months,
  role: text(200),
  candidateSource: text(200),
  sourcingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date format YYYY-MM-DD")
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
  relevantExpMonths: months,
  noticePeriodDays: z.number().int().min(0).max(365).nullable().optional(),
  currentInhand: rupees,
  expectedInhand: rupees,
  remark: text(1000),
  status: z.enum(RECORD_STATUSES).optional(),
  // What a resume fills; HR corrects them in the same form (owner 2026-11-11). Need migration 20261107000001 (+ skills: 20261111000002).
  industry: text(120),
  ugQualification: text(120),
  pgQualification: text(120),
  ppgQualification: text(120),
  institute: text(200),
  educationType: z.enum(["full_time", "part_time", "correspondence"]).nullable().optional(),
  degreeYear: z.number().int().min(1950).max(2100).nullable().optional(),
  skills: words(40, 60),
  preferredLocations: words(10, 80),
});

export type ValidInput = z.infer<typeof InputSchema>;

/** Validate a body; `partial` for PATCH. Throws CandidateActionError(400) with the first problem. */
export function validateInput(body: unknown, partial: boolean): Partial<ValidInput> {
  const schema = partial ? InputSchema.partial() : InputSchema;
  const result = schema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new CandidateActionError(400, `${issue.path.join(".") || "Input"}: ${issue.message}`);
  }
  const input = result.data as Partial<ValidInput>;
  if (!partial || input.fullName !== undefined) {
    if (!input.fullName) throw new CandidateActionError(400, "Full name is required");
  }
  return input;
}

export function personColumns(input: Partial<ValidInput>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if(input.customFields!==undefined)out.profile_data=input.customFields;
  if (input.fullName !== undefined) out.full_name = input.fullName;
  if (input.alternatePhone !== undefined) out.alternate_phone = parsePhone(input.alternatePhone).value;
  if (input.state !== undefined) out.state = input.state;
  if (input.willingToRelocate !== undefined) out.willing_to_relocate = input.willingToRelocate;
  if (input.certifications !== undefined) out.certifications = input.certifications;
  if (input.dateOfBirth !== undefined) out.date_of_birth = input.dateOfBirth;
  if (input.lastWorkingDay !== undefined) out.last_working_day = input.lastWorkingDay;
  if (input.currentAnnualCtc !== undefined) out.current_ctc = input.currentAnnualCtc;
  if (input.expectedAnnualCtc !== undefined) out.expected_ctc = input.expectedAnnualCtc;
  if (input.email !== undefined) {
    const email = parseEmail(input.email);
    out.email = email.value;
    out.email_key = email.key;
  }
  if (input.phone !== undefined) {
    const phone = parsePhone(input.phone);
    out.phone = phone.value;
    out.phone_key = phone.key;
  }
  if (input.currentOrganization !== undefined) out.current_organization = input.currentOrganization;
  if (input.currentDesignation !== undefined) out.current_designation = input.currentDesignation;
  if (input.location !== undefined) out.location = input.location;
  if (input.totalExpMonths !== undefined) out.total_exp_months = input.totalExpMonths;
  if (input.industry !== undefined) out.industry = input.industry;
  if (input.ugQualification !== undefined) out.ug_qualification = input.ugQualification;
  if (input.pgQualification !== undefined) out.pg_qualification = input.pgQualification;
  if (input.ppgQualification !== undefined) out.ppg_qualification = input.ppgQualification;
  if (input.institute !== undefined) out.institute = input.institute;
  if (input.educationType !== undefined) out.education_type = input.educationType;
  if (input.degreeYear !== undefined) out.degree_year = input.degreeYear;
  if (input.skills !== undefined) out.skills = input.skills;
  if (input.preferredLocations !== undefined) out.preferred_locations = input.preferredLocations;
  return out;
}

export function recordColumns(input: Partial<ValidInput>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input.legacyNotes !== undefined) out.legacy_notes = input.legacyNotes;
  if (input.role !== undefined) out.role = input.role;
  if (input.candidateSource !== undefined) out.candidate_source = input.candidateSource;
  if (input.sourcingDate !== undefined) out.sourcing_date = input.sourcingDate;
  if (input.relevantExpMonths !== undefined) out.relevant_exp_months = input.relevantExpMonths;
  if (input.noticePeriodDays !== undefined) out.notice_period_days = input.noticePeriodDays;
  if (input.currentInhand !== undefined) out.current_inhand = input.currentInhand;
  if (input.expectedInhand !== undefined) out.expected_inhand = input.expectedInhand;
  if (input.remark !== undefined) out.remark = input.remark;
  if (input.status !== undefined) out.status = input.status;
  return out;
}

function fail(context: string, error: unknown): never {
  console.error(`[candidates] ${context}`, error);
  throw new CandidateActionError(500, `Couldn't ${context}. Please try again.`);
}

/**
 * Errors from the functions added by 20261103000001: "busy importing" -> 409, "not found" -> 404, function missing
 * (migration not applied yet) -> 503 with what to do. Anything else -> 500.
 */
export function rpcFail(context: string, error: { code?: string; message?: string } | null): never {
  if (error?.code === "55006") throw new CandidateActionError(409, "A sheet is still importing. Try again in a moment.");
  if (error?.code === "P0002") throw new CandidateActionError(404, "That sheet no longer exists.");
  if (error?.code === "PGRST202" || error?.code === "PGRST205" || error?.code === "42883" || error?.code === "42P01") {
    console.error(`[candidates] ${context}: migration 20261103000001 not applied`, error);
    throw new CandidateActionError(503, "This needs a database update first: run 20261103000001_candidate_search_purge_and_ai_fix.sql in Supabase.");
  }
  fail(context, error);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
export interface ListOptions {
  distinctCandidates?: boolean;
  q?: string | null;
  status?: string | null;
  /** a sheet id, "manual" for records someone typed in, or "resume" for candidates created from an uploaded resume */
  sheetId?: string | null;
  deleted?: boolean;
  /** Owner 2026-11-15: blacklisted people are left out ("hide", the default), shown alone ("only") or with everyone ("all"). */
  blacklisted?: "hide" | "only" | "all";
  page?: number;
  pageSize?: number;
}

/** The subset of a supabase-js filter builder that the table's filters use. */
interface Filterable<T> {
  eq(column: string, value: string | boolean): T;
  is(column: string, value: null): T;
  not(column: string, operator: "is", value: null): T;
  ilike(column: string, pattern: string): T;
  or(filters: string): T;
}

/** The table's filters (visible records only), shared by the list and "Delete all matching". */
function applyFilters<T extends Filterable<T>>(query: T, options: ListOptions): T {
  let q = query.eq("sheet_live", true);
  q = options.deleted ? q.not("deleted_at", "is", null) : q.is("deleted_at", null);
  if (options.status && (RECORD_STATUSES as readonly string[]).includes(options.status)) q = q.eq("status", options.status);
  // Owner 2026-11-11: "added manually" no longer includes the candidates the system created from resumes.
  if (options.sheetId === "manual") q = q.is("sheet_id", null).or(`candidate_source.is.null,candidate_source.neq.${RESUME_SOURCE}`);
  else if (options.sheetId === "resume") q = q.is("sheet_id", null).eq("candidate_source", RESUME_SOURCE);
  else if (options.sheetId) q = q.eq("sheet_id", options.sheetId);
  const text = options.q?.trim().toLowerCase().slice(0, 100);
  if (text) q = q.ilike("lookup_text", `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  return q;
}

/** When a read last showed that the filter view has no `blacklisted` yet (migration 20261115000002 not applied). */
let listBlacklistMissingAt = 0;
const LIST_RECHECK_MS = 5 * 60 * 1000;

export async function listRecords(client: SupabaseClient, orgId: string, options: ListOptions): Promise<CandidateListResponse> {
  const whole = (value: number | undefined, fallback: number) => (Number.isFinite(value) ? Math.floor(value as number) : fallback);
  const page = Math.min(100_000, Math.max(1, whole(options.page, 1)));
  const pageSize = Math.min(100, Math.max(1, whole(options.pageSize, 50)));
  const from = (page - 1) * pageSize;
  const mode = options.blacklisted ?? "hide";

  // Owner 2026-11-15: the blacklist lives on the filter view. Hiding (the default) or showing only the blacklisted
  // reads that view; before the migration, or for "all", the table's own view as before.
  const useFilterView = Date.now() - listBlacklistMissingAt >= LIST_RECHECK_MS;
  const run = (view: string, columns: string, withBlacklist: boolean) => readRecordColumns(async recordColumns=>{
    const query=(fields:string)=>{
      let q=client.from(view).select(fields,options.distinctCandidates ? undefined : {count:'exact'}).eq('organization_id',orgId);
      if(withBlacklist && mode!=='all')q=q.eq('blacklisted',mode==='only');
      return applyFilters(q,options).order('updated_at',{ascending:false}).order('id');
    };
    if(!options.distinctCandidates)return query(columns.replace(RECORD_COLUMNS,recordColumns)).range(from,from+pageSize-1);
    try{
      if (withBlacklist) {
        const matcher = new MatchFilters();
        if (mode !== "all") matcher.eq("blacklisted", mode === "only");
        const fast = await matchingPage(client,
          matchArgs(orgId, applyFilters(matcher, options).terms, { column: "updated_at", ascending: false }), from, pageSize);
        if (fast) {
          if (!fast.ids.length) return { data: [], error: null, count: fast.total };
          const result = await query(columns.replace(RECORD_COLUMNS, recordColumns)).in("id", fast.ids);
          return { ...result, count: fast.total };
        }
      }
      const ids=await distinctCandidateIds((a,b)=>query('id,candidate_id').range(a,b));
      const selected=ids.slice(from,from+pageSize);
      if(!selected.length)return {data:[],error:null,count:ids.length};
      const result=await query(columns.replace(RECORD_COLUMNS,recordColumns)).in('id',selected);
      return {...result,count:ids.length};
    }catch(error){return {data:null,error:error as {code:string;message:string},count:null};}
  });
  let { data, error, count } = useFilterView
    ? await run("candidate_filter_records", `${RECORD_COLUMNS}, blacklisted, has_resume`, true)
    : await run("candidate_records", RECORD_COLUMNS, false);
  if (useFilterView && error && (["42P01", "42703", "PGRST205", "PGRST204"].includes(error.code ?? "") || /does not exist|schema cache/i.test(error.message ?? ""))) {
    listBlacklistMissingAt = Date.now();
    ({ data, error, count } = await run("candidate_records", RECORD_COLUMNS, false));
  }
  // Owner 2026-12-16: a list read stops at the 5 s search limit (migration 20261216000007); say so plainly.
  if (error && (error as { code?: string }).code === "57014") {
    console.error("[candidates] load candidates", error);
    throw new CandidateActionError(503, "The search took too long. Retry or narrow the filters.");
  }
  if (error) fail("load candidates", error);
  const records = ((data ?? []) as unknown as (RecordRow & { blacklisted?: boolean })[]).map((row) => {
    const record = toRecord(row);
    if (row.blacklisted !== undefined) record.blacklisted = Boolean(row.blacklisted);
    return record;
  });
  if (records.length && records[0].hasResume === undefined) await markResumes(client, orgId, records);
  return { records, total: count ?? 0, page, pageSize };
}

/** Tests only. */
export function resetListBlacklistCheck(): void {
  listBlacklistMissingAt = 0;
}

/**
 * Sets `hasResume` on these records (owner 2026-11-11: the Candidates table shows it too). The table's view has no
 * such column, so the stored files are asked once per page. Before the resume migrations the flag stays absent.
 */
export async function markResumes(client: SupabaseClient, orgId: string, records: CandidateRecord[]): Promise<void> {
  const ids = [...new Set(records.map((r) => r.candidateId))];
  if (!ids.length) return;
  const { data, error } = await client.from("candidate_resume_files").select("candidate_id").eq("organization_id", orgId).eq("status", "ready").in("candidate_id", ids);
  if (error) return;
  const withResume = new Set((data ?? []).map((row) => row.candidate_id as string));
  for (const record of records) record.hasResume = withResume.has(record.candidateId);
}

export async function getRecordRows(client: SupabaseClient, orgId: string, ids: string[]): Promise<RecordRow[]> {
  if (!ids.length) return [];
  const { data, error } = await readRecordColumns(columns=>client.from("candidate_records").select(columns).eq("organization_id", orgId).in("id", ids));
  if (error) fail("load candidates", error);
  return (data ?? []) as unknown as RecordRow[];
}

export async function getRecord(client: SupabaseClient, orgId: string, id: string): Promise<CandidateRecord> {
  const [row] = await getRecordRows(client, orgId, [id]);
  if (!row) throw new CandidateActionError(404, "That candidate record no longer exists.");
  const record=toRecord(row);
  const extra=await client.from('candidates').select('profile_data').eq('organization_id',orgId).eq('id',record.candidateId).maybeSingle();
  if(!extra.error)record.customFields=extra.data?.profile_data??{};
  return record;
}

// ---------------------------------------------------------------------------
// Search text upkeep
// ---------------------------------------------------------------------------
/**
 * Rebuild the search text of every record of these candidates; records whose text changed lose their embedding
 * (re-indexed in the background). Returns how many records changed.
 */
export async function refreshSearchText(client: SupabaseClient, orgId: string, candidateIds: string[]): Promise<number> {
  let changed = 0;
  // In chunks: a long id list would not fit in the request URL.
  for (let i = 0; i < candidateIds.length; i += 200) {
    changed += await refreshSearchTextChunk(client, orgId, candidateIds.slice(i, i + 200));
  }
  return changed;
}

/** False once a read showed migration 20261111000002 (resume summary and skills) is not applied; checked again later. */
let resumeProfileMissingAt = 0;
const PERSON_SEARCH_COLUMNS = "id, current_organization, current_designation, location, total_exp_months";
const PERSON_RESUME_COLUMNS = `${PERSON_SEARCH_COLUMNS}, resume_summary, skills`;

type PeopleRows = { data: Record<string, unknown>[] | null; error: { code?: string; message?: string } | null };

async function refreshSearchTextChunk(client: SupabaseClient, orgId: string, candidateIds: string[]): Promise<number> {
  const selectPeople = async (columns: string): Promise<PeopleRows> =>
    (await client.from("candidates").select(columns).eq("organization_id", orgId).in("id", candidateIds)) as unknown as PeopleRows;
  const withResume = Date.now() - resumeProfileMissingAt > 5 * 60 * 1000;
  let people = await selectPeople(withResume ? PERSON_RESUME_COLUMNS : PERSON_SEARCH_COLUMNS);
  if (withResume && people.error && (people.error.code === "42703" || people.error.code === "PGRST204")) {
    // Phase 4's columns are not there yet: the profile text goes on without them.
    resumeProfileMissingAt = Date.now();
    people = await selectPeople(PERSON_SEARCH_COLUMNS);
  }
  if(!people.error){
    const extra=await client.from('candidates').select('id,profile_data').eq('organization_id',orgId).in('id',candidateIds);
    if(!extra.error){const byId=new Map((extra.data??[]).map(p=>[p.id,p.profile_data]));for(const p of people.data??[])p.profile_data=byId.get(p.id);}
    else if(!['42703','PGRST204'].includes(extra.error.code))fail('read additional search details',extra.error);
  }
  const apps = await client
    .from("candidate_applications")
    .select("id, candidate_id, role, candidate_source, relevant_exp_months, notice_period_days, remark, search_text")
    .eq("organization_id", orgId)
    .in("candidate_id", candidateIds);
  if (people.error || apps.error) fail("update the search index", people.error ?? apps.error);
  const byId = new Map((people.data ?? []).map((p) => [p.id as string, p]));
  let changed = 0;
  for (const app of apps.data ?? []) {
    const person = byId.get(app.candidate_id as string);
    if (!person) continue;
    const next = buildSearchText({
      role: app.role,
      currentDesignation: person.current_designation as string | null,
      currentOrganization: person.current_organization as string | null,
      location: person.location as string | null,
      totalExpMonths: person.total_exp_months as number | null,
      relevantExpMonths: app.relevant_exp_months,
      noticePeriodDays: app.notice_period_days,
      candidateSource: app.candidate_source,
      remark: [app.remark,semanticAdditionalFields(person.profile_data as Record<string,unknown>|undefined)].filter(Boolean).join(' '),
      resumeSummary: (person.resume_summary as string | null | undefined) ?? null,
      skills: (person.skills as string[] | null | undefined) ?? null,
    });
    if (next === app.search_text) continue;
    const { error } = await client
      .from("candidate_applications")
      .update({ search_text: next, embedding: null, embedding_model: null })
      .eq("id", app.id)
      .eq("organization_id", orgId);
    if (error) fail("update the search index", error);
    changed += 1;
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------
/**
 * Add a record by hand. If a candidate with the same email or phone exists, the record is added to that person
 * (and the person's details are updated with what was typed); otherwise a new candidate is created.
 */
export async function createRecord(
  client: SupabaseClient,
  orgId: string,
  /** Null when the system adds the record (a candidate created from a resume, phase 4). */
  userId: string | null,
  body: unknown,
  source: { kind: string; reference?: string; contacts?: { emails?: string[]; phones?: string[] } } = { kind: 'manual' },
): Promise<{ record: CandidateRecord; matchedExisting: boolean }> {
  const input = validateInput(body, false);
  if (input.status === "rejected" && !input.remark?.trim()) throw new CandidateActionError(400, "Give a reason for rejecting this candidate.");
  const person = personColumns(input);
  const { candidateId, matchedExisting } = await saveCandidateIdentity(client, orgId, {
    ...person, _input: input, ...(source.kind==='resume'?{_fileId:source.reference}:{}), _emails: source.contacts?.emails ?? [], _phones: source.contacts?.phones ?? [],
  }, { actor: userId, source: source.kind, reference: source.reference });

  const { data: app, error: appError } = await client
    .from("candidate_applications")
    .insert({ ...recordColumns(input), organization_id: orgId, candidate_id: candidateId, created_by: userId, updated_by: userId })
    .select("id")
    .single();
  if (appError || !app) fail("save the candidate", appError);

  await refreshSearchText(client, orgId, [candidateId as string]);
  return { record: await getRecord(client, orgId, app.id as string), matchedExisting };
}

/** Edit a record. Person fields (name, contact, company, designation, location, total experience) apply to every record of that person. */
export async function updateRecord(
  client: SupabaseClient,
  orgId: string,
  userId: string,
  id: string,
  body: unknown,
): Promise<CandidateRecord> {
  const input = validateInput(body, true);
  const current = await getRecord(client, orgId, id);
  const now = new Date().toISOString();

  const person = personColumns(input);
  if (Object.keys(person).length) {
    await saveCandidateIdentity(client, orgId, person, { actor: userId, source: 'edit', reference: current.candidateId, candidateId: current.candidateId, edit: true });
  }
  const record = recordColumns(input);
  const facts=Object.fromEntries(Object.entries(record).filter(([key])=>['current_inhand','expected_inhand','notice_period_days','relevant_exp_months'].includes(key)));
  if(Object.keys(facts).length){const enriched=await client.rpc('candidate_enrich',{p_org:orgId,p_candidate:current.candidateId,p_values:facts,p_source:'edit',p_ref:id,p_actor:userId,p_edit:true});if(enriched.error)fail('save profile details',enriched.error);}
  const { error } = await client
    .from("candidate_applications")
    .update({ ...record, updated_by: userId, updated_at: now })
    .eq("id", id)
    .eq("organization_id", orgId);
  if (error) fail("save the changes", error);

  // A value a person typed is theirs: it is no longer "worked out from the resume".
  const typed = INFERABLE_FIELDS.filter((field) => input[field] !== undefined);
  if (typed.length) await markInferred(client, orgId, current.candidateId, [], typed);

  await refreshSearchText(client, orgId, [current.candidateId]);
  return getRecord(client, orgId, id);
}

// ---------------------------------------------------------------------------
// Values worked out from a resume's employers (infer.ts): which fields of a person are such values
// ---------------------------------------------------------------------------
/** When a read last showed that migration 20261111000004 (candidates.inferred_fields) is not applied; asked again later. */
let inferredColumnMissingAt = 0;
const inferredColumnMissing = (error: { code?: string; message?: string } | null) =>
  Boolean(error) && (error?.code === "42703" || error?.code === "PGRST204" || /inferred_fields/.test(error?.message ?? ""));

/**
 * Adds and removes field names on a person's "worked out" list. Never fails the caller: before the migration there is
 * no list, and the values themselves are saved all the same.
 */
export async function markInferred(client: SupabaseClient, orgId: string, candidateId: string, add: InferableField[], remove: InferableField[] = []): Promise<void> {
  if (Date.now() - inferredColumnMissingAt < 5 * 60 * 1000) return;
  const read = await client.from("candidates").select("inferred_fields").eq("organization_id", orgId).eq("id", candidateId).maybeSingle();
  if (read.error) {
    if (inferredColumnMissing(read.error)) inferredColumnMissingAt = Date.now();
    else console.error("[candidates] worked-out fields: read failed", read.error);
    return;
  }
  const before = ((read.data as { inferred_fields?: string[] | null } | null)?.inferred_fields ?? []) as string[];
  const after = [...new Set([...before.filter((field) => !(remove as string[]).includes(field)), ...add])];
  if (after.length === before.length && after.every((field) => before.includes(field))) return;
  const { error } = await client.from("candidates").update({ inferred_fields: after }).eq("organization_id", orgId).eq("id", candidateId);
  if (error) console.error("[candidates] worked-out fields: save failed", error);
}

/** Sets `inferred` on the records whose person has worked-out values. Absent before the migration; never fails a list. */
export async function attachInferred(client: SupabaseClient, orgId: string, records: CandidateRecord[]): Promise<void> {
  if (Date.now() - inferredColumnMissingAt < 5 * 60 * 1000) return;
  const ids = [...new Set(records.map((r) => r.candidateId))];
  if (!ids.length) return;
  const { data, error } = await client.from("candidates").select("id, inferred_fields").eq("organization_id", orgId).in("id", ids);
  if (error) {
    if (inferredColumnMissing(error)) inferredColumnMissingAt = Date.now();
    return;
  }
  const byId = new Map((data ?? []).map((row) => [row.id as string, ((row.inferred_fields as string[] | null) ?? []).filter((f): f is InferableField => (INFERABLE_FIELDS as readonly string[]).includes(f))]));
  for (const record of records) {
    const fields = byId.get(record.candidateId);
    if (fields?.length) record.inferred = fields;
  }
}

export async function deleteRecord(client: SupabaseClient, orgId: string, userId: string, id: string): Promise<void> {
  const current = await getRecord(client, orgId, id);
  if (current.deletedAt) return;
  const { error } = await client
    .from("candidate_applications")
    .update({ deleted_at: new Date().toISOString(), deleted_by: userId })
    .eq("id", id)
    .eq("organization_id", orgId)
    .is("deleted_at", null);
  if (error) fail("delete the record", error);
}

const ID_CHUNK = 200;

/** Soft-delete these records (restorable). Ids from another organisation or already deleted are ignored. */
export async function deleteRecords(client: SupabaseClient, orgId: string, userId: string, ids: string[]): Promise<number> {
  let deleted = 0;
  const now = new Date().toISOString();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await client
      .from("candidate_applications")
      .update({ deleted_at: now, deleted_by: userId })
      .eq("organization_id", orgId)
      .in("id", ids.slice(i, i + ID_CHUNK))
      .is("deleted_at", null)
      .select("id");
    if (error) fail("delete the records", error);
    deleted += data?.length ?? 0;
  }
  return deleted;
}

/** Ids of every visible record matching the table's filters (for "Delete all matching"), at most `max`. */
export async function matchingRecordIds(client: SupabaseClient, orgId: string, options: ListOptions, max: number): Promise<string[]> {
  const ids: string[] = [];
  const page = 1000; // PostgREST's default row cap
  // Typed as string (like RECORD_COLUMNS) so supabase-js does not parse the column list into a deep type.
  const columns: string = "id";
  for (let from = 0; from < max; from += page) {
    const restrictBlacklist = options.blacklisted === "hide" || options.blacklisted === "only";
    let query = client.from(restrictBlacklist ? "candidate_filter_records" : "candidate_records").select(columns).eq("organization_id", orgId);
    if (restrictBlacklist) query = query.eq("blacklisted", options.blacklisted === "only");
    const { data, error } = await applyFilters(query, { ...options, deleted: false })
      .order("id")
      .range(from, Math.min(from + page, max) - 1);
    if (error) fail("find the matching records", error);
    const rows = (data ?? []) as unknown as { id: string }[];
    ids.push(...rows.map((row) => row.id));
    if (rows.length < page) break;
  }
  return ids;
}

export async function matchingArchivedRecordIds(client: SupabaseClient, orgId: string, options: ListOptions): Promise<string[]> {
  return distinctCandidateIds(async (from, to) => {
    let query = client.from("candidate_filter_records").select("id,candidate_id").eq("organization_id", orgId);
    if (options.blacklisted && options.blacklisted !== "all") query = query.eq("blacklisted", options.blacklisted === "only");
    return applyFilters(query, { ...options, deleted: true }).order("id").range(from, to);
  });
}

/** Old clients receive a refusal; ordinary recruitment records are only archived. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- Preserve the refusal response for old callers.
export async function purgeRecords(_client: SupabaseClient, _orgId: string, _ids: string[]): Promise<{ records: number; people: number }> {
  throw new CandidateActionError(409, "Recruitment records are retained. Restore archived records or use the candidate privacy-removal workflow.");
}

export async function restoreRecord(client: SupabaseClient, orgId: string, userId: string, id: string): Promise<CandidateRecord> {
  const [row] = await getRecordRows(client, orgId, [id]);
  if (!row) throw new CandidateActionError(404, "That candidate record no longer exists.");
  if (!row.sheet_live) {
    throw new CandidateActionError(409, `This record belongs to the deleted sheet "${row.sheet_name}". Restore the sheet instead.`);
  }
  const { error } = await client
    .from("candidate_applications")
    .update({ deleted_at: null, deleted_by: null, updated_by: userId, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("organization_id", orgId);
  if (error?.code === "P4090") throw new CandidateActionError(409, error.message);
  if (error) fail("restore the record", error);
  return getRecord(client, orgId, id);
}

