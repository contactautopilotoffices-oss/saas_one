import { distinctCandidateIds } from "./distinct";
import { MatchFilters, matchArgs, matchingCounts, matchingPage } from "./match-query";
/**
 * The filter panel's server side (owner 2026-11-06): filtering, the typing dropdown and reading a job description.
 * Runs on the candidate_records view with no AI and no embedding, so a click answers at once.
 *
 * The resume filters (owner 2026-11-07) read the candidate_filter_records view of migration 20261107000001: the
 * same rows as candidate_records plus the resume columns. Until it is applied, the search runs on candidate_records
 * without them, so it never breaks.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  allKeywordTerms, conflictChoices, DEFENCE_OPTIONS, EDUCATION_LEVELS, EDUCATION_TYPES, EMPTY_FILTERS, filtersFromSpec, hasBlankableFilter, keywordTerms as termsOf, MAX_SEARCH_KEYWORDS, MAX_SEARCH_TERM_LENGTH,
  NO_QUALIFICATION, NOTICE_BUCKETS, RESUME_FIELD_COLUMNS, RESUME_FIELDS, salaryRupees, SORTS, SOURCED_MONTHS, sourcedSince, withoutResumeFields,
  type FieldAvailability, type FilterResponse, type KeywordToken, type OptionField, type OptionItem, type PreferredItem, type ResumeField, type SearchFilters,
} from "./filters";
import { specChips, type Preferences, type SearchSpec } from "./query-spec";
import { loadBlacklist, markBlacklisted } from "./actions";
import { attachInferred, CandidateActionError, getRecord, markResumes, readRecordColumns, RECORD_COLUMNS, RESUME_COLUMNS, toRecord, type RecordRow } from "./records";
import { resumeSnippet } from "./snippet";
import { RECORD_STATUSES, type CandidateRecord } from "./types";

const word = z.string().trim().min(1).max(MAX_SEARCH_TERM_LENGTH);
const name = z.string().trim().max(80);
const number = z.number().min(0).max(1000).nullable();
const year = z.number().int().min(1950).max(2100).nullable();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v=>!Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0,10)===v).nullable();
const educationLevel = z.object({ mode: z.enum(["any", "specific", "none"]), picks: z.array(word).max(20) });

const FiltersSchema = z.object({
  resumeSourcedRole: z.string().trim().max(200).optional(),
  roles: z.array(word).max(20).optional(), designations: z.array(word).max(20).optional(), sources: z.array(word).max(20).optional(),
  statuses: z.array(z.enum(RECORD_STATUSES)).max(RECORD_STATUSES.length).optional(),
  contactedAfter: isoDate.optional(), contactedBefore: isoDate.optional(), appliedPositionId: z.string().uuid().nullable().optional(),
  includeIncomplete: z.boolean().optional(), salaryType: z.enum(["inhand", "ctc"]).optional(),
  keywords: z.array(z.object({ text: word, required: z.boolean(), alts: z.array(word).max(10).optional(), source: z.literal("tool").optional() })).max(MAX_SEARCH_KEYWORDS),
  excludes: z.array(word).max(20),
  locations: z.array(word).max(20),
  relocate: z.boolean(),
  preferredLocations: z.array(word).max(20),
  expBasis: z.enum(["total", "relevant"]),
  expMin: number,
  expMax: number,
  notice: z.array(z.enum(NOTICE_BUCKETS.map((b) => b.id) as [string, ...string[]])).max(NOTICE_BUCKETS.length),
  servingNotice: z.boolean(),
  includeUnknownNotice: z.boolean(),
  salaryBasis: z.enum(["current", "expected"]),
  salaryUnit: z.enum(["year", "month"]),
  salaryMin: number,
  salaryMax: number,
  includeNoSalary: z.boolean(),
  role: name,
  company: name,
  designation: name,
  industry: name,
  status: z.enum(["", ...RECORD_STATUSES]),
  excludeStatuses: z.array(z.enum(RECORD_STATUSES)).max(RECORD_STATUSES.length),
  sourcedMonths: z.union([...SOURCED_MONTHS.map((m) => z.literal(m)), z.null()] as unknown as [z.ZodLiteral<3>, z.ZodLiteral<6>, z.ZodLiteral<12>, z.ZodNull]),
  sourcedAfter: isoDate,
  sourcedBefore: isoDate,
  education: z.object({ ug: educationLevel, pg: educationLevel, ppg: educationLevel }),
  institute: name,
  educationTypes: z.array(z.enum(EDUCATION_TYPES.map((t) => t.id) as [string, ...string[]])).max(EDUCATION_TYPES.length),
  degreeYearFrom: year,
  degreeYearTo: year,
  careerBreak: z.boolean(),
  defence: z.enum(["", "any", ...DEFENCE_OPTIONS.map((d) => d.id)]),
  hasResume: z.enum(["", "yes", "no"]),
  includeBlank: z.boolean(),
  showBlacklisted: z.boolean(),
  notContactedDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(180), z.null()]).optional(),
  sort: z.enum(SORTS),
});

export function parseFilters(value: unknown): SearchFilters {
  const given = (value ?? {}) as Partial<SearchFilters>;
  const parsed = FiltersSchema.safeParse({
    ...EMPTY_FILTERS,
    ...given,
    education: { ...EMPTY_FILTERS.education, ...(given.education ?? {}) },
  });
  if (!parsed.success) throw new CandidateActionError(400, "Those filters are not valid. Please check them and try again.");
  if(parsed.data.contactedAfter && parsed.data.contactedBefore && parsed.data.contactedAfter>parsed.data.contactedBefore) throw new CandidateActionError(400,'The contact start date must be before the end date.');
  return parsed.data as SearchFilters;
}

/** LIKE pattern for "contains", with the user's % and _ taken literally. */
function contains(text: string): string {
  return `%${text.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** A value inside an or() filter: quoted, so commas and brackets in what HR typed cannot change the filter. */
function quoted(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const ilike = (column: string, text: string) => `${column}.ilike.${quoted(contains(text))}`;

function between(column: string, min: number | null, max: number | null): string {
  if (min !== null && max !== null) return `and(${column}.gte.${min},${column}.lte.${max})`;
  return min !== null ? `${column}.gte.${min}` : `${column}.lte.${max}`;
}

/** The subset of a supabase-js filter builder used here. */
interface Filterable<T> {
  or(filters: string): T;
  ilike(column: string, pattern: string): T;
  eq(column: string, value: string): T;
  not(column: string, operator: string, value: string): T;
  contains(column: string, value: string[]): T;
}

/**
 * Every filter, ANDed. With `allowBlank`, a record with no value for a filtered column passes that filter (a sheet row
 * is often incomplete; HR chooses to see those through "more have blank details"). Call with `withoutResumeFields(f)`
 * before migration 20261107000001.
 */
export function applyFilters<T extends Filterable<T>>(query: T, f: SearchFilters, allowBlank: boolean, today: string, resumeText = false, legacy = false, uploadRoles = false): T {
  let q = query;
  const roleColumn = resumeText && uploadRoles ? "search_sourced_roles" : "role";
  const either = (column: string, terms: string[], blankOk = allowBlank) => {
    q = q.or((blankOk ? [`${column}.is.null`, ...terms] : terms).join(","));
  };

  // shortcut: legacy views expose contact fields, not validity keys; upgrade the profile migration for strict completeness.
  if (!f.includeIncomplete) q = legacy ? q.or("email.not.is.null,phone.not.is.null") : q.eq("incomplete", "false");
  if (f.resumeSourcedRole) q = q.ilike("resume_sourced_roles", contains(f.resumeSourcedRole));
  if (f.roles?.length) q = q.or(f.roles.map(value => ilike(roleColumn, value)).join(","));
  if (f.designations?.length) q = q.or(f.designations.map(value => ilike("current_designation", value)).join(","));
  if (f.sources?.length) q = q.or(f.sources.map(value => ilike("candidate_source", value)).join(","));
  if (f.statuses?.length) q = q.or(f.statuses.map(value => `status.eq.${value}`).join(","));
  if (f.contactedAfter) q = q.or(`last_contacted_at.gte.${quoted(f.contactedAfter + 'T00:00:00+05:30')}`);
  if (f.contactedBefore) q = q.or(`last_contacted_at.lte.${quoted(f.contactedBefore + 'T23:59:59.999+05:30')}`);
  if (f.notContactedDays) q = q.or(`last_contacted_at.is.null,last_contacted_at.lt.${quoted(new Date(Date.now()-f.notContactedDays*86400000).toISOString())}`);
  if (f.appliedPositionId) q = q.contains("applied_position_ids", [f.appliedPositionId]);

  // Keywords are checked on the text HR can see on a record, so a match is always explainable; with phase 4's view
  // (resumeText) a word that is only in the resume's text counts too. Owner 2026-11-15: in the resume a keyword of
  // several words is matched as a PHRASE (phfts: the words together, in order), not as the words anywhere in the
  // file: "technical executive" no longer finds every executive whose CV says "technical" somewhere. A chip with
  // alternatives ("MEP / HVAC") passes when the record has any one of them.
  // recruitment_keyword_counts (migration 20261214000006) counts by the same rule: change both together.
  const keywordTerms = (k: string) => (resumeText ? [ilike("lookup_text", k), `resume_fts.phfts.${quoted(k)}`] : [ilike("lookup_text", k)]);
  const chipTerms = (k: KeywordToken) => termsOf(k).flatMap(keywordTerms);
  for (const k of f.keywords.filter((k) => k.required)) q = q.or(chipTerms(k).join(","));
  const optional = f.keywords.filter((k) => !k.required);
  if (optional.length) q = q.or(optional.flatMap(chipTerms).join(","));
  for (const word of f.excludes) {
    q = q.not("lookup_text", "ilike", contains(word));
    if (resumeText) q = q.not("resume_fts", "phfts", word);
  }

  // Location: where they are, or (ticked) where they would move to. "Change preferred location" names other places.
  const moveTo = f.preferredLocations.length ? f.preferredLocations : f.locations;
  const moving = f.relocate ? moveTo.map((l) => ilike("preferred_text", l)) : [];
  if (f.locations.length) either("location", [...f.locations.flatMap(l => [ilike("location", l), ...(!legacy ? [ilike("state", l)] : [])]), ...moving, ...(f.relocate && !legacy ? ["willing_to_relocate.is.true"] : [])]);
  else if (moving.length) q = q.or(moving.join(","));

  if (f.expMin !== null || f.expMax !== null) {
    const toMonths = (v: number | null) => (v === null ? null : Math.round(v * 12));
    const column = f.expBasis === "total" ? "total_exp_months" : "relevant_exp_months";
    either(column, [between(column, toMonths(f.expMin), toMonths(f.expMax))]);
  }
  if (f.notice.length || f.servingNotice) {
    const terms = NOTICE_BUCKETS.filter((b) => f.notice.includes(b.id)).map((b) => between("notice_period_days", b.min, b.max));
    if (f.servingNotice) terms.push("serving_notice.is.true");
    either("notice_period_days", terms, f.notice.length > 0 && f.includeUnknownNotice !== false);
  }
  if (f.includeUnknownNotice === false) q = q.not("notice_period_days", "is", "null");
  const salary = salaryRupees(f);
  if (salary) either(salary.column, [between(salary.column, salary.min, salary.max)], allowBlank || f.includeNoSalary);
  if (f.role.trim()) either(roleColumn, [ilike(roleColumn, f.role.trim())]);
  if (f.company.trim()) either("current_organization", [ilike("current_organization", f.company.trim())]);
  if (f.designation.trim()) either("current_designation", [ilike("current_designation", f.designation.trim())]);
  if (f.industry.trim()) either("industry", [ilike("industry", f.industry.trim())]);

  if (f.status) q = q.eq("status", f.status);
  if (f.excludeStatuses.length) q = q.not("status", "in", `(${f.excludeStatuses.join(",")})`);

  const dates: string[] = [];
  const after = [f.sourcedMonths ? sourcedSince(f.sourcedMonths, today) : null, f.sourcedAfter].filter((d): d is string => !!d).sort().pop();
  if (after) dates.push(`sourcing_date.gte.${after}`);
  if (f.sourcedBefore) dates.push(`sourcing_date.lte.${f.sourcedBefore}`);
  if (dates.length) either("sourcing_date", [dates.length > 1 ? `and(${dates.join(",")})` : dates[0]]);

  for (const level of EDUCATION_LEVELS) {
    const e = f.education[level.id];
    if (e.mode === "none") either(level.column, [`${level.column}.ilike.${quoted(NO_QUALIFICATION)}`]);
    else if (e.mode === "specific" && e.picks.length) either(level.column, e.picks.map((p) => ilike(level.column, p)));
  }
  if (f.institute.trim()) either("institute", [ilike("institute", f.institute.trim())]);
  if (f.educationTypes.length) either("education_type", [`education_type.in.(${f.educationTypes.join(",")})`]);
  if (f.degreeYearFrom !== null || f.degreeYearTo !== null) either("degree_year", [between("degree_year", f.degreeYearFrom, f.degreeYearTo)]);
  // Not knowing about a career break or a defence background is not the same as a blank: these never let blanks through.
  if (f.careerBreak) q = q.or("career_break.is.true");
  if (f.defence === "any") q = q.or("defence_background.not.is.null");
  else if (f.defence) q = q.eq("defence_background", f.defence);
  // Phase 2: has_resume is never blank (true or false for every record).
  if (f.hasResume) q = q.eq("has_resume", f.hasResume === "yes" ? "true" : "false");
  return q;
}

const SORT_COLUMNS: Record<SearchFilters["sort"], { column: string; ascending: boolean }> = {
  recent: { column: "sourcing_date", ascending: false },
  added: { column: "created_at", ascending: false },
  updated: { column: "updated_at", ascending: false },
  name: { column: "full_name", ascending: true },
  experience: { column: "total_exp_months", ascending: false },
  relevant: { column: "relevant_exp_months", ascending: false },
  notice: { column: "notice_period_days", ascending: true },
  salary: { column: "expected_inhand", ascending: true },
};

const searchSort = (f: SearchFilters) => f.sort === "salary" && f.salaryType === "ctc"
  ? { column: f.salaryBasis === "current" ? "current_ctc" : "expected_ctc", ascending: true }
  : SORT_COLUMNS[f.sort];

export function searchMatchArgs(orgId: string, f: SearchFilters, allowBlank = f.includeBlank, today = new Date().toISOString().slice(0, 10)) {
  const query = new MatchFilters().eq("sheet_live", true).is("deleted_at", null);
  if (!f.showBlacklisted) query.eq("blacklisted", false);
  return matchArgs(orgId, applyFilters(query, f, allowBlank, today, true).terms, searchSort(f));
}

/** candidate_records plus the resume columns (migration 20261107000001). */
const FILTER_VIEW = "candidate_filter_records";

/**
 * Owner 2026-11-15 (migration 20261115000002): a blacklisted person is left out of every search unless HR ticks "Show
 * blacklisted". The filter view says `blacklisted`; before that migration the column is missing, which a query
 * reports once and is then remembered for a few minutes, like the resume columns.
 */
let blacklistColumnMissingAt = 0;
const blacklistKnownMissing = (now: number) => now - blacklistColumnMissingAt < RECHECK_MS;
/** True (and remembered) when this error says the view has no `blacklisted` column yet. */
export function noteBlacklistMissing(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error || !/blacklisted/.test(error.message ?? "")) return false;
  blacklistColumnMissingAt = Date.now();
  return true;
}
/** Tests only. */
export function resetBlacklistColumnCheck(): void {
  blacklistColumnMissingAt = 0;
}

function visible(
  client: SupabaseClient,
  orgId: string,
  columns: string,
  options?: { count: "exact"; head?: boolean },
  view = "candidate_records",
  showBlacklisted = false,
) {
  let q = client.from(view).select(columns, options).eq("organization_id", orgId).eq("sheet_live", true).is("deleted_at", null);
  if (view === FILTER_VIEW && !showBlacklisted && !blacklistKnownMissing(Date.now())) q = q.eq("blacklisted", false);
  return q;
}

function failed(error: { message?: string; code?: string }): never {
  console.error("[candidates] filter failed", error);
  if (error.code === "57014") throw new CandidateActionError(503, "The search took too long. Retry or narrow the filters.");
  throw new CandidateActionError(500, "Couldn't load candidates. Please try again.");
}

/** The resume view or its columns are not there yet (migration 20261107000001 not applied). */
export function isMissingResumeView(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  return ["42P01", "42703", "PGRST205", "PGRST204"].includes(error.code ?? "") ||
    /does not exist|schema cache/i.test(error.message ?? "");
}

/** Remembered for a few minutes, so a database without the migration is not asked twice per click. */
const RECHECK_MS = 5 * 60 * 1000;
let resumeColumnsMissingAt = 0;
const resumeColumnsKnownMissing = (now: number) => now - resumeColumnsMissingAt < RECHECK_MS;

/** Tests only. */
export function resetResumeColumnsCheck(): void {
  resumeColumnsMissingAt = 0;
}

async function withLegacyFilters<T extends {error:{message?:string;code?:string}|null}>(run:(legacy:boolean, uploadRoles:boolean)=>PromiseLike<T>):Promise<T>{
  let result = await run(false, true);
  if (result.error?.code === '42703' && result.error.message?.includes('search_sourced_roles')) result = await run(false, false);
  return result.error?.code==='42703' && /incomplete|willing_to_relocate|\bstate\b/.test(result.error.message??'') ? run(true, false) : result;
}
async function countMatching(client: SupabaseClient, orgId: string, f: SearchFilters, allowBlank: boolean, today: string, view: string, distinct = false): Promise<number> {
  if (distinct) {
    const page = view === FILTER_VIEW ? await matchingPage(client, searchMatchArgs(orgId, f, allowBlank, today), 0, 0) : null;
    return page?.total ?? (await distinctCandidateIds((a,b)=>withLegacyFilters((legacy, uploadRoles)=>applyFilters(visible(client,orgId,"id,candidate_id",undefined,view,f.showBlacklisted),f,allowBlank,today,view===FILTER_VIEW,legacy,uploadRoles).order("id").range(a,b)))).length;
  }
  const run = () => withLegacyFilters((legacy, uploadRoles)=>applyFilters(visible(client, orgId, "id", { count: "exact", head: true }, view, f.showBlacklisted), f, allowBlank, today, view === FILTER_VIEW,legacy,uploadRoles));
  let { count, error } = await run();
  if (noteBlacklistMissing(error)) ({ count, error } = await run());
  if (error) failed(error);
  return count ?? 0;
}

export async function countSearchMatches(client: SupabaseClient, orgId: string, filters: SearchFilters): Promise<number> {
  const fast = await matchingPage(client, searchMatchArgs(orgId, filters), 0, 0);
  return fast?.total ?? (await filterRecords(client, orgId, filters, 1, 1, undefined, true)).total;
}

export async function filterRecords(
  client: SupabaseClient,
  orgId: string,
  given: SearchFilters,
  page: number,
  pageSize: number,
  today = new Date().toISOString().slice(0, 10),
  distinct = false,
): Promise<FilterResponse> {
  const size = Math.min(100, Math.max(1, Math.floor(pageSize) || 20));
  // "Show more" walks a page at a time, so this is far past real use; it stops a very deep, slow offset.
  const current = Math.min(1000, Math.max(1, Math.floor(page) || 1));
  const from = (current - 1) * size;
  const sort = searchSort(given);

  const run = (f: SearchFilters, columns: string, view: string) =>
    readRecordColumns(recordColumns=>withLegacyFilters(async (legacy, uploadRoles)=>{
      const query=(fields:string)=>applyFilters(visible(client,orgId,fields,distinct ? undefined : {count:'exact'},view,f.showBlacklisted),f,f.includeBlank,today,view===FILTER_VIEW,legacy,uploadRoles)
        .order(sort.column,{ascending:sort.ascending,nullsFirst:false}).order('id');
      if(!distinct)return query(columns.replace(RECORD_COLUMNS,recordColumns)).range(from,from+size-1);
      try{
        const fast = view === FILTER_VIEW && !legacy ? await matchingPage(client, searchMatchArgs(orgId, f, f.includeBlank, today), from, size) : null;
        if (fast) {
          if (!fast.ids.length) return { data: [], error: null, count: fast.total };
          const result = await visible(client, orgId, columns.replace(RECORD_COLUMNS,recordColumns), undefined, view, f.showBlacklisted)
            .in("id", fast.ids).order(sort.column,{ascending:sort.ascending,nullsFirst:false}).order("id");
          return { ...result, count: fast.total };
        }
        const ids = await distinctCandidateIds((a,b)=>query('id,candidate_id').range(a,b));
        const selected = ids.slice(from,from+size);
        if (!selected.length) return { data: [], error: null, count: ids.length };
        const result = await query(columns.replace(RECORD_COLUMNS,recordColumns)).in('id',selected);
        return { ...result, count: ids.length };
      }catch(error){return {data:null,error:error as {code:string;message:string},count:null};}
    }));

  let resumeFields = !resumeColumnsKnownMissing(Date.now());
  let f = resumeFields ? given : withoutResumeFields(given);
  let { data, error, count } = resumeFields
    ? await run(f, `${RECORD_COLUMNS}, ${RESUME_COLUMNS}`, FILTER_VIEW)
    : await run(f, RECORD_COLUMNS, "candidate_records");
  // The view is there but has no `blacklisted` yet (migration 20261115000002 not applied): once more without it.
  if (resumeFields && noteBlacklistMissing(error)) ({ data, error, count } = await run(f, `${RECORD_COLUMNS}, ${RESUME_COLUMNS}`, FILTER_VIEW));
  if (resumeFields && isMissingResumeView(error)) {
    resumeColumnsMissingAt = Date.now();
    resumeFields = false;
    f = withoutResumeFields(given);
    ({ data, error, count } = await run(f, RECORD_COLUMNS, "candidate_records"));
  }
  if (error) failed(error);

  const total = count ?? 0;
  const blankable = hasBlankableFilter(f);
  const other = blankable ? await countMatching(client, orgId, f, !f.includeBlank, today, resumeFields ? FILTER_VIEW : "candidate_records",distinct).catch(error => {
    console.error("[candidates] could not count matches with blank details", error);
    return total;
  }) : 0;
  const records = ((data ?? []) as unknown as RecordRow[]).map(toRecord);
  if (resumeFields && f.keywords.length) await attachSnippets(client, orgId, records, f.keywords);
  if (resumeFields) await attachInferred(client, orgId, records);
  // With "Show blacklisted" on, the list says who is blacklisted (the column is on the view; absent before the migration).
  if (resumeFields && f.showBlacklisted && !blacklistKnownMissing(Date.now())) await markBlacklisted(client, orgId, records);
  return {
    records,
    total,
    blankCount: blankable ? Math.abs(other - total) : 0,
    page: current,
    pageSize: size,
    resumeFields,
  };
}

const KEYWORD_COUNTS_AT_ONCE = 2;

/**
 * How many visible records carry each of these keywords, each counted on its own exactly as the list would match it
 * (keyword-suggest.ts shows the number beside a suggested term). A keyword that could not be counted gets null; this
 * never throws.
 */
export async function keywordCounts(client: SupabaseClient, orgId: string, terms: string[], today = new Date().toISOString().slice(0, 10)): Promise<{ text: string; count: number | null }[]> {
  if (!terms.length) return [];
  const resumeFields = !resumeColumnsKnownMissing(Date.now());
  if (resumeFields) {
    try {
      const counts = await matchingCounts(client, orgId, searchMatchArgs(orgId, EMPTY_FILTERS, true, today).p_filters, terms);
      if (counts) return terms.map((text, i) => ({ text, count: counts[i] ?? null }));
    } catch (error) {
      // The database is busy or failing: counting the keywords one by one would only add to that.
      console.error("[candidates] could not count the keywords", error);
      return terms.map((text) => ({ text, count: null }));
    }
  }
  // Before migration 20261214000006 each count reads every record, so only a few run at once: all of them together
  // made the search itself time out.
  const view = resumeFields ? FILTER_VIEW : "candidate_records";
  const counted: { text: string; count: number | null }[] = terms.map((text) => ({ text, count: null }));
  const waiting = [...counted];
  const worker = async () => {
    for (let item = waiting.shift(); item; item = waiting.shift()) {
      const f: SearchFilters = { ...EMPTY_FILTERS, keywords: [{ text: item.text, required: true }] };
      try {
        item.count = await countMatching(client, orgId, resumeFields ? f : withoutResumeFields(f), true, today, view, true);
      } catch (error) {
        if (resumeFields && isMissingResumeView(error as { code?: string; message?: string })) resumeColumnsMissingAt = Date.now();
      }
    }
  };
  await Promise.all(Array.from({ length: KEYWORD_COUNTS_AT_ONCE }, worker));
  return counted;
}

/**
 * Owner 2026-11-11: each result shows the lines of its resume around the keywords. One read of the page's resume
 * texts; a candidate with no resume, or whose resume does not hold the words (they matched on the sheet), gets none.
 * Never fails a search: before migration 20261111000002 there is no text to read and the cards go without.
 *
 * Owner 2026-11-15: the same read says WHERE each keyword chip matched (the record's own fields, the resume, or
 * both), so a card can show it and HR sees why someone is in the list without opening the file.
 */
export async function attachSnippets(client: SupabaseClient, orgId: string, records: CandidateRecord[], keywords: KeywordToken[]): Promise<void> {
  const terms = allKeywordTerms(keywords);
  // Every candidate on the page (at most 100): the text is what the search matched on, whether or not a file is linked.
  const ids = [...new Set(records.map((r) => r.candidateId))];
  const texts = new Map<string, string | null>();
  if (ids.length) {
    const { data, error } = await client.from("candidates").select("id, resume_text").eq("organization_id", orgId).in("id", ids);
    if (!error) for (const row of data ?? []) texts.set(row.id as string, row.resume_text as string | null);
  }
  for (const record of records) {
    const resume = texts.get(record.candidateId) ?? null;
    const snippet = resumeSnippet(resume, terms);
    if (snippet) record.resumeSnippet = snippet;
    record.keywordHits = keywordHits(record, resume, keywords);
  }
}

/** The record's own text, as the view's lookup_text builds it (every field HR can see on the record). */
function profileText(r: CandidateRecord): string {
  const x = r.extras;
  return [
    r.fullName, r.email, r.phone, r.currentOrganization, r.currentDesignation, r.location, r.role, r.candidateSource, r.remark,
    x?.industry, x?.ugQualification, x?.pgQualification, x?.ppgQualification, x?.institute, (x?.skills ?? []).join(" "), x?.resumeSummary,
  ].filter(Boolean).join(" ").toLowerCase();
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A keyword as the resume search sees it: a whole word, or several words together in order, any white space between. */
function inResume(text: string, term: string): boolean {
  const words = term.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escapeRegex).join("\\s+")}(?![\\p{L}\\p{N}])`, "iu");
  return pattern.test(text);
}

/**
 * Where each chip matched. A chip with alternatives names the one that matched. A chip that matched nowhere the
 * page can see (a stemmed form in the resume, say) is left out rather than shown wrong.
 */
export function keywordHits(record: CandidateRecord, resumeText: string | null, keywords: KeywordToken[]): CandidateRecord["keywordHits"] {
  const profile = profileText(record);
  const resume = (resumeText ?? "").replace(/\s+/g, " ");
  const hits: NonNullable<CandidateRecord["keywordHits"]> = [];
  for (const chip of keywords) {
    for (const term of termsOf(chip)) {
      const inProfile = profile.includes(term.toLowerCase());
      const found = resume ? inResume(resume, term) : false;
      if (!inProfile && !found) continue;
      hits.push({ text: term, required: chip.required, where: inProfile && found ? "both" : inProfile ? "profile" : "resume" });
      break;
    }
  }
  return hits;
}

/**
 * One record with everything the candidate's panel shows (the resume fields and "has a resume"), wherever it was
 * opened from: the Candidates table lists records without them. Falls back to the plain record before the migrations.
 */
export async function getFullRecord(client: SupabaseClient, orgId: string, id: string): Promise<CandidateRecord> {
  if (!resumeColumnsKnownMissing(Date.now())) {
    const { data, error } = await readRecordColumns(columns=>client.from(FILTER_VIEW).select(`${columns}, ${RESUME_COLUMNS}`).eq("organization_id", orgId).eq("id", id).maybeSingle());
    if (!error && data) {
      const full = toRecord(data as unknown as RecordRow);
      const [, blacklist, profile] = await Promise.all([
        attachInferred(client, orgId, [full]),
        loadBlacklist(client, orgId, full.candidateId),
        client.from("candidates").select("profile_data").eq("organization_id", orgId).eq("id", full.candidateId).maybeSingle(),
      ]);
      full.blacklist = blacklist;
      if (!profile.error) full.customFields = profile.data?.profile_data ?? {};
      full.blacklisted = full.blacklist !== null && full.blacklist !== undefined;
      return full;
    }
    if (error && !isMissingResumeView(error)) failed(error);
    if (error) resumeColumnsMissingAt = Date.now();
  }
  const record = await getRecord(client, orgId, id);
  await markResumes(client, orgId, [record]);
  return record;
}

/** Which resume filters have data yet, so the panel greys out the rest. */
export async function resumeFieldAvailability(client: SupabaseClient, orgId: string): Promise<FieldAvailability> {
  const empty = Object.fromEntries(RESUME_FIELDS.map((field) => [field, 0])) as Record<ResumeField, number>;
  const fast = await client.rpc("recruitment_filter_field_counts", { p_org: orgId });
  if (!fast.error) return { applied: true, counts: { ...empty, ...fast.data } };
  if (!["42883", "PGRST202", "42703", "42P01"].includes(fast.error.code)) failed(fast.error);
  const counted = await Promise.all(RESUME_FIELDS.map(async (field) => {
    const column = RESUME_FIELD_COLUMNS[field];
    const run = () => {
      const base = visible(client, orgId, "id", { count: "exact", head: true }, FILTER_VIEW);
      // hasResume counts the records that have one (the column itself is never null).
      return field === "preferredLocations" ? base.neq(column, "") : field === "hasResume" ? base.eq(column, true) : base.not(column, "is", null);
    };
    let { count, error } = await run();
    if (noteBlacklistMissing(error)) ({ count, error } = await run());
    return { field, count: count ?? 0, error };
  }));
  const problem = counted.find((c) => c.error)?.error ?? null;
  if (isMissingResumeView(problem)) {
    resumeColumnsMissingAt = Date.now();
    return { applied: false, counts: empty };
  }
  if (problem) failed(problem);
  resumeColumnsMissingAt = 0;
  return { applied: true, counts: { ...empty, ...Object.fromEntries(counted.map((c) => [c.field, c.count])) } };
}

// The typing dropdown --------------------------------------------------------------------------------------------------
const OPTION_COLUMNS: Record<Exclude<OptionField, "keyword" | "resumeSourcedRole">, { column: string; kind: string; view?: string }> = {
  source: { column: "candidate_source", kind: "Source" },
  role: { column: "role", kind: "Role" },
  designation: { column: "current_designation", kind: "Designation" },
  company: { column: "current_organization", kind: "Company" },
  location: { column: "location", kind: "Location" },
  industry: { column: "industry", kind: "Industry", view: FILTER_VIEW },
  institute: { column: "institute", kind: "Institute", view: FILTER_VIEW },
};
/** What the keyword box offers: the columns every database has. */
const KEYWORD_SOURCES = ["role", "designation", "company", "location"] as const;
/** Rows read per column for one keystroke: enough to rank the common spellings, bounded however large the org gets. */
const OPTION_SCAN = 1000;
const OPTION_LIMIT = 7;

export function isOptionField(value: unknown): value is OptionField {
  return value === "resumeSourcedRole" || value === "keyword" || (typeof value === "string" && Object.hasOwn(OPTION_COLUMNS, value));
}

async function resumeRoleOptions(client: SupabaseClient, orgId: string, query: string, limit: number): Promise<OptionItem[]> {
  const { data, error } = await client.rpc("recruitment_resume_role_options", { p_org: orgId, p_query: query, p_limit: limit });
  if (error) failed(error);
  return data ?? [];
}

/** Rows read for a dropdown with nothing typed: every record of an organisation of today's size, bounded. */
const TOP_SCAN = 6000;

async function sourcedRoleOptions(client: SupabaseClient, orgId: string, text: string, limit: number): Promise<OptionItem[] | null> {
  const { data, error } = await client.rpc("recruitment_sourced_role_options", { p_org: orgId, p_text: text, p_limit: limit });
  if (error && ["42883", "PGRST202"].includes(error.code)) return null;
  if (error) failed(error);
  return (data as { text: string; count: number }[]).map(row => ({ ...row, kind: "Role" }));
}

/**
 * The most common values of one column, with how many records have each, for a dropdown that opens with nothing
 * typed (owner 2026-11-16: "Search for a role" lists the roles people were sourced for).
 */
export async function topOptions(client: SupabaseClient, orgId: string, field: Exclude<OptionField, "keyword">, limit = 40): Promise<OptionItem[]> {
  if (field === "resumeSourcedRole") return resumeRoleOptions(client, orgId, "", limit);
  if (field === "role") {
    const options = await sourcedRoleOptions(client, orgId, "", limit);
    if (options) return options;
  }
  const { column, kind, view } = OPTION_COLUMNS[field];
  const run = () => visible(client, orgId, column, undefined, view).not(column, "is", null).limit(TOP_SCAN);
  let { data, error } = await run();
  if (noteBlacklistMissing(error)) ({ data, error } = await run());
  if (view && isMissingResumeView(error)) return [];
  if (error) failed(error);
  const tally = new Map<string, OptionItem>();
  for (const row of (data ?? []) as unknown as Record<string, string | null>[]) {
    const value = row[column]?.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    const seen = tally.get(key);
    if (seen) seen.count += 1;
    else tally.set(key, { text: value, kind, count: 1 });
  }
  return [...tally.values()].sort((a, b) => b.count - a.count || a.text.localeCompare(b.text)).slice(0, Math.max(1, Math.min(200, limit)));
}

export async function filterOptions(client: SupabaseClient, orgId: string, field: OptionField, text: string, today = new Date().toISOString().slice(0, 10)): Promise<OptionItem[]> {
  if (field === "resumeSourcedRole") return resumeRoleOptions(client, orgId, text.trim().slice(0, 200), OPTION_LIMIT);
  const typed = text.trim().slice(0, 60);
  if (!typed) return [];
  if (field === "role") {
    const options = await sourcedRoleOptions(client, orgId, typed, OPTION_LIMIT);
    if (options) return options;
  }
  const sources = field === "keyword" ? KEYWORD_SOURCES.map((k) => OPTION_COLUMNS[k]) : [OPTION_COLUMNS[field]];
  const lists = await Promise.all(sources.map(async ({ column, kind, view }) => {
    const run = () => visible(client, orgId, column, undefined, view).ilike(column, contains(typed)).limit(OPTION_SCAN);
    let { data, error } = await run();
    if (noteBlacklistMissing(error)) ({ data, error } = await run());
    if (view && isMissingResumeView(error)) return [];
    if (error) failed(error);
    const tally = new Map<string, OptionItem>();
    for (const row of (data ?? []) as unknown as Record<string, string | null>[]) {
      const value = row[column]?.trim();
      if (!value) continue;
      const key = value.toLowerCase();
      const seen = tally.get(key);
      if (seen) seen.count += 1;
      else tally.set(key, { text: value, kind, count: 1 });
    }
    return [...tally.values()];
  }));
  const low = typed.toLowerCase();
  const place = (o: OptionItem) => {
    const t = o.text.toLowerCase();
    return t.startsWith(low) ? 0 : t.includes(` ${low}`) ? 1 : 2;
  };
  const unique = new Map<string, OptionItem>();
  for (const item of lists.flat().sort((a, b) => place(a) - place(b) || b.count - a.count)) {
    if (!unique.has(item.text.toLowerCase())) unique.set(item.text.toLowerCase(), item);
  }
  const options = [...unique.values()].slice(0, OPTION_LIMIT);
  // Owner 2026-11-15: the keyword box's number is the number the search will show once the word is picked (the
  // record's fields OR a phrase in the resume), not how many records have it in that one column: "Technical
  // Executive · 16" used to become 462 results. The column counts above still rank the list.
  if (field === "keyword" && options.length) {
    const counted = await keywordCounts(client, orgId, options.map((o) => o.text), today);
    const byText = new Map(counted.map((c) => [c.text.toLowerCase(), c.count]));
    for (const o of options) {
      const n = byText.get(o.text.toLowerCase());
      if (n !== null && n !== undefined) o.count = n;
    }
  }
  return options;
}

// Reading a job description --------------------------------------------------------------------------------------------
/** The preferences as removable items. A preference never filters; the ranking reads it. */
export function preferredItems(prefer: Preferences): PreferredItem[] {
  const out: PreferredItem[] = [];
  for (const key of Object.keys(prefer) as (keyof Preferences)[]) {
    if (prefer[key] === undefined) continue;
    const chips = specChips({ summary: "", must: {}, prefer: { [key]: prefer[key] }, keywords: [] });
    if (chips[0]) out.push({ key, label: chips[0].label });
  }
  return out;
}

export function understoodFilters(spec: SearchSpec) {
  return { filters: filtersFromSpec(spec), prefer: spec.prefer, preferred: preferredItems(spec.prefer), conflicts: conflictChoices(spec) };
}

/**
 * Resume text by candidate id, for the ranker (owner 2026-12-16: it reads the whole resume). Never fails a ranking: a
 * candidate with no text, or a failed read, is ranked on the record alone.
 */
export async function resumeTexts(client: SupabaseClient, orgId: string, candidateIds: string[]): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  const ids = [...new Set(candidateIds)];
  if (!ids.length) return texts;
  const { data, error } = await client.from("candidates").select("id, resume_text").eq("organization_id", orgId).in("id", ids);
  if (error) console.error("[candidates] could not read resume texts for ranking", error);
  for (const row of data ?? []) if (typeof row.resume_text === "string" && row.resume_text.trim()) texts.set(row.id as string, row.resume_text);
  return texts;
}

/** Records by id with the resume fields, for the last comparison of a ranking (only records HR can see in the list). */
export async function recordsByIds(client: SupabaseClient, orgId: string, ids: string[]): Promise<CandidateRecord[]> {
  if (!ids.length) return [];
  let { data, error } = await readRecordColumns((columns) => visible(client, orgId, `${columns}, ${RESUME_COLUMNS}`, undefined, FILTER_VIEW).in("id", ids));
  if (isMissingResumeView(error)) ({ data, error } = await readRecordColumns((columns) => visible(client, orgId, columns).in("id", ids)));
  if (error) failed(error);
  return ((data ?? []) as unknown as RecordRow[]).map(toRecord);
}
