/**
 * Import a parsed sheet: de-duplicate people, write candidates + records + the raw rows, then make the sheet live.
 *
 *   new     : a new sheet.
 *   replace : a new sheet; when it is complete the old sheet with the same name is soft-deleted in the same
 *             transaction (candidate_finish_sheet), so a failed import never loses the old one.
 *   merge   : rows go into the existing sheet. A row whose person (same email / phone) already has a record for the
 *             same role in that sheet updates it; anything else is added. Nothing in the sheet is deleted.
 *
 * Valid contacts resolve one organisation profile. Missing facts are filled; conflicting identities and facts stay for HR review.
 */
import { createHash, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { firstSourcing, flagKnownPeople, KNOWN_NOTE, knownNote, sourceColumns, sourceColumnsMissing } from "./known";
import { FIXED_PREFIX, sheetNameKey } from "./normalize";
import { allRows } from "./paged-rows";
import { queueIdentityReview } from "./identity";
import { needsReview, type CleanRow, type ParsedSheet } from "./parse-sheet";
import { buildSearchText } from "./profile";
import { CandidateActionError, refreshSearchText } from "./records";
import type { ImportSummary, SourceKind, UploadMode, UploadSource } from "./types";

const BATCH = 500;
/** People matched per database call (see the identity step in importSheet). */
const RESOLVE_BATCH = 25;
const HELD_NOTE = 'Sent to Duplicate review: these details may belong to a candidate already saved. Confirm or separate them in Candidates → Duplicate review.';
const IN_CHUNK = 200;

export interface SheetRowDb {
  id: string;
  organization_id: string;
  name: string;
  name_key: string;
  status: "importing" | "ready" | "failed";
  error: string | null;
  row_count: number;
  flagged_count: number;
  skipped_count: number;
  upload_count: number;
  uploaded_by_email: string | null;
  /** Migration 20261116000004 (owner 2026-11-16): where the sheet came from; absent before it. */
  source_kind?: SourceKind | null;
  source_name?: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

interface PersonRow extends Record<string,unknown> {
  id: string;
  organization_id: string;
  full_name: string;
  email: string | null;
  email_key: string | null;
  phone: string | null;
  phone_key: string | null;
  current_organization: string | null;
  current_designation: string | null;
  location: string | null;
  total_exp_months: number | null;
  created_by: string | null;
  date_of_birth?: string | null; updated_at?: string;
  contact_keys?: {kind:string;value:string}[];
}

const PERSON_SELECT =
  "id, organization_id, full_name, email, email_key, phone, phone_key, current_organization, current_designation, location, total_exp_months, created_by, updated_at, alternate_phone, state, willing_to_relocate, certifications, date_of_birth, last_working_day, current_ctc, expected_ctc";

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * A database refusal that is about one person's details, not about the database itself: the identity guard (P4210),
 * a raised check (P0001), a value it cannot store (class 22), a constraint (class 23) or a time-out (57014).
 */
export function personError(error: { code?: string | null }): boolean {
  const code = error.code ?? "";
  return code === "P4210" || code === "P0001" || code === "57014" || code.startsWith("22") || code.startsWith("23");
}

/** The issue written on the rows of a person the database refused. */
export function rejectedNote(error: { code?: string | null; message?: string | null }): string {
  if (error.code === "P4210" && error.message) return `Not saved: ${error.message} Check this person in Candidates, then upload the row again.`;
  if (error.code === "57014") return "Not saved: matching this person to saved candidates took too long. Upload the row again later.";
  return `Not saved: the database refused this person's details (${(error.message ?? "unknown reason").slice(0, 160)}). Correct the row and upload it again.`;
}

function fail(context: string, error: unknown): never {
  console.error(`[candidates] import: ${context}`, error);
  throw new Error(`Couldn't ${context}.`);
}

/** The live sheet with this file name, if any (the "same sheet" test). */
export async function findLiveSheetByName(client: SupabaseClient, orgId: string, fileName: string): Promise<SheetRowDb | null> {
  const { data, error } = await client
    .from("candidate_sheets")
    .select("*")
    .eq("organization_id", orgId)
    .eq("name_key", sheetNameKey(fileName))
    .eq("status", "ready")
    .is("deleted_at", null)
    .maybeSingle();
  if (error) fail("check for a sheet with the same name", error);
  return (data as SheetRowDb | null) ?? null;
}

/** Group rows that are the same person inside the file (same valid email or same valid phone). */
export function groupPeople(rows: { clean: CleanRow }[]): number[] {
  const byEmail = new Map<string, number>();
  const byPhone = new Map<string, number>();
  let next = 0;
  return rows.map(({ clean }) => {
    const group =
      (clean.phoneKey ? byPhone.get(clean.phoneKey) : undefined) ??
      (clean.emailKey ? byEmail.get(clean.emailKey) : undefined) ??
      next++;
    const phoneGroup=clean.phoneKey?byPhone.get(clean.phoneKey):undefined;
    const emailGroup=clean.emailKey?byEmail.get(clean.emailKey):undefined;
    if (phoneGroup!==undefined && emailGroup!==undefined && phoneGroup!==emailGroup) throw new CandidateActionError(422, `Conflicting phone/email identities for ${clean.fullName}; correct the file before approving.`);
    if (clean.emailKey && !byEmail.has(clean.emailKey)) byEmail.set(clean.emailKey, group);
    if (clean.phoneKey && !byPhone.has(clean.phoneKey)) byPhone.set(clean.phoneKey, group);
    return group;
  });
}

/** Same person + same role (case-insensitive) = the same record when merging. */
export function recordKey(candidateId: string, role: string | null): string {
  return `${candidateId}|${(role ?? "").trim().toLowerCase()}`;
}

export async function loadPeopleByContact(client: SupabaseClient, orgId: string, emails: string[], phones: string[], birthdays: {fullName:string;dateOfBirth?:string|null}[] = []): Promise<PersonRow[]> {
  const found = new Map<string, PersonRow>();
  for (const [column, values] of [
    ["email_key", emails],
    ["phone_key", phones],
  ] as const) {
    for (const part of chunks([...new Set(values)], IN_CHUNK)) {
      const { data, error } = await client.from("candidates").select(PERSON_SELECT).eq("organization_id", orgId).in(column, part);
      if (error) fail("check for existing candidates", error);
      for (const row of (data ?? []) as PersonRow[]) found.set(row.id, row);
    }
  }
  const aliases:{data:{candidate_id:string;kind:string;value:string}[]}={data:[]};
  for(const part of chunks([...new Set([...emails,...phones])],IN_CHUNK)) {
    const rows=await client.from('candidate_contact_keys').select('candidate_id,kind,value').eq('organization_id',orgId).in('value',part);
    if(rows.error && !['42P01','PGRST205'].includes(rows.error.code))fail('read candidate contacts',rows.error);
    aliases.data.push(...(rows.data??[]));
  }
  const aliasIds=[...new Set((aliases.data??[]).map(r=>r.candidate_id as string))].filter(id=>!found.has(id));
  for(const part of chunks(aliasIds,IN_CHUNK)) {
    const rows=await client.from('candidates').select(PERSON_SELECT).eq('organization_id',orgId).in('id',part);
    if(rows.error)fail('read candidate contacts',rows.error);
    for(const row of (rows.data??[]) as PersonRow[])found.set(row.id,row);
  }
  for(const key of aliases.data??[]) {const owner=found.get(key.candidate_id);if(owner)(owner.contact_keys??=[]).push({kind:key.kind,value:key.value});}
  const dates=[...new Set(birthdays.flatMap(row=>row.dateOfBirth?[row.dateOfBirth]:[]))];
  for (const part of chunks(dates,IN_CHUNK)) for (const row of await allRows<PersonRow>((from,to)=>client.from('candidates').select(PERSON_SELECT).eq('organization_id',orgId).in('date_of_birth',part).order('id').range(from,to))) found.set(row.id,row);
  return [...found.values()];
}

function birthKey(name:string,date:unknown):string { return `${name.trim().toLowerCase()}|${date instanceof Date?date.toISOString().slice(0,10):String(date).slice(0,10)}`; }

export async function previewImport(client:SupabaseClient,orgId:string,parsed:ParsedSheet) {
  const valid=parsed.rows.filter((row):row is typeof row & {clean:CleanRow}=>row.clean!==null);
  const people=await loadPeopleByContact(client,orgId,valid.flatMap(r=>r.clean.emailKey?[r.clean.emailKey]:[]),valid.flatMap(r=>r.clean.phoneKey?[r.clean.phoneKey]:[]),valid.map(r=>r.clean));
  const matches=new Map<number,PersonRow>();
  for (const row of parsed.rows) {
    const c=row.clean; if (!c) continue;
    const phone=c.phoneKey?people.filter(p=>p.phone_key===c.phoneKey || p.contact_keys?.some(k=>k.kind==='phone' && k.value===c.phoneKey)):[];
    const email=c.emailKey?people.filter(p=>p.email_key===c.emailKey || p.contact_keys?.some(k=>k.kind==='email' && k.value===c.emailKey)):[];
    const born=c.dateOfBirth?people.filter(p=>p.date_of_birth && birthKey(p.full_name,p.date_of_birth)===birthKey(c.fullName,c.dateOfBirth)):[];
    const candidates=[...new Map([...phone,...email].map(p=>[p.id,p])).values()];
    if (candidates.length>1 || phone.length && email.some(p=>p.id!==phone[0].id)) {
      await queueIdentityReview(client,orgId,'spreadsheet',createHash('sha256').update(JSON.stringify(c)).digest('hex'),{...personValues(c),_input:c,_raw:row.raw},candidates.map(p=>p.id),'Contacts match different candidate profiles');
      row.clean=null; row.issues.push('Saved for HR identity review in Candidates → Duplicate review.');
    } else if (candidates[0]) matches.set(row.rowNumber,candidates[0]);
    else if (!c.emailKey && !c.phoneKey && born.length) {
      await queueIdentityReview(client,orgId,'spreadsheet',createHash('sha256').update(JSON.stringify(c)).digest('hex'),{...personValues(c),_input:c,_raw:row.raw},born.map(p=>p.id),'No reliable contact details; HR must review this profile');
      row.clean=null;row.issues.push('Saved for HR identity review; a name/date-of-birth match needs reliable contact details.');
    }
  }
  const approved=parsed.rows.filter((r):r is typeof r & {clean:CleanRow}=>r.clean!==null);
  const groups=groupPeople(approved);
  const groupMatches=new Map<number,string>();
  approved.forEach((row,i)=>{const match=matches.get(row.rowNumber);if(match){const prior=groupMatches.get(groups[i]);if(prior && prior!==match.id)throw new CandidateActionError(422,'Rows for one identity match different people; correct the file.');groupMatches.set(groups[i],match.id);}});
  const merged=approved.filter((r,i)=>matches.has(r.rowNumber)||groups.indexOf(groups[i])!==i).length;
  const report={rows:parsed.rows.length,imported:approved.length-merged,merged,rejected:parsed.rows.length-approved.length,flagged:parsed.rows.filter(r=>needsReview(r.issues)).length};
  const planHash=createHash('sha256').update(JSON.stringify(parsed.rows.map(r=>[r.rowNumber,r.clean,matches.get(r.rowNumber)?.id,matches.get(r.rowNumber)?.updated_at,r.issues]))).digest('hex');
  return {matches,report,planHash};
}

/** Shared by tracker review and import: empty profile cells keep the app's value. */
export function personValues(c: CleanRow) {
  return {
    full_name: c.fullName,
    ...(typeof c.customFields?.preferredLocations==='string'?{preferred_locations:c.customFields.preferredLocations.split(/[,;|]/).map(v=>v.trim()).filter(Boolean)}:{}),
    ...(c.customFields?{profile_data:c.customFields}:{}),
    ...(c.alternatePhone ? {alternate_phone:c.alternatePhone}:{}), ...(c.state ? {state:c.state}:{}),
    ...(c.willingToRelocate==null?{}:{willing_to_relocate:c.willingToRelocate}), ...(c.certifications?.length?{certifications:c.certifications}:{}),
    ...(c.dateOfBirth?{date_of_birth:c.dateOfBirth}:{}), ...(c.lastWorkingDay?{last_working_day:c.lastWorkingDay}:{}),
    ...(c.currentAnnualCtc==null?{}:{current_ctc:c.currentAnnualCtc}), ...(c.expectedAnnualCtc==null?{}:{expected_ctc:c.expectedAnnualCtc}),
    ...(c.email ? { email: c.email, email_key: c.emailKey } : {}),
    ...(c.phone ? { phone: c.phone, phone_key: c.phoneKey } : {}),
    ...(c.currentOrganization ? { current_organization: c.currentOrganization } : {}),
    ...(c.currentDesignation ? { current_designation: c.currentDesignation } : {}),
    ...(c.location ? { location: c.location } : {}),
    ...(c.totalExpMonths !== null ? { total_exp_months: c.totalExpMonths } : {}),
  };
}

export async function loadSheetRecords(client: SupabaseClient, orgId: string, sheetId: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await client.from("candidate_applications")
      .select("id, candidate_id, role, search_text, candidate_source, sourcing_date, relevant_exp_months, notice_period_days, current_inhand, expected_inhand, remark, status, legacy_notes")
      .eq("organization_id", orgId).eq("sheet_id", sheetId).is("deleted_at", null).order("created_at").order("id").range(offset, offset + 999);
    if (error) fail("read the existing sheet", error);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

async function upsertBatches(client: SupabaseClient, table: string, rows: Record<string, unknown>[], context: string) {
  for (const part of chunks(rows, BATCH)) {
    const { error } = await client.from(table).upsert(part, { onConflict: "id" });
    if (error) fail(context, error);
  }
}

async function insertBatches(client: SupabaseClient, table: string, rows: Record<string, unknown>[], context: string) {
  for (const part of chunks(rows, BATCH)) {
    const { error } = await client.from(table).insert(part);
    if (error) fail(context, error);
  }
}

export interface ImportArgs {
  orgId: string;
  userId: string;
  userEmail: string | null;
  /** The uploader's name, for the history (owner 2026-11-16); the email's first part when unknown. */
  userName?: string | null;
  fileName: string;
  parsed: ParsedSheet;
  mode: UploadMode;
  /** The live sheet with the same name (required for replace / merge). */
  existing: SheetRowDb | null;
  /** Where the sheet came from (owner 2026-11-16): a vendor, a job portal, the team's own search. Optional. */
  expectedPlanHash?: string;
  source?: UploadSource | null;
}

/** The route adds `sheet` and, after matching resumes, `candidatesWithResume`. */
export interface ImportResult extends Omit<ImportSummary, "sheet" | "candidatesWithResume"> {
  sheetId: string;
}

export async function importSheet(client: SupabaseClient, args: ImportArgs): Promise<ImportResult> {
  const { orgId, userId, parsed } = args;
  const mode: UploadMode = args.existing ? args.mode : "new";
  if (args.existing && mode === "new") throw new CandidateActionError(409, "A sheet with this name already exists.");
  const now = new Date().toISOString();

  const plan = await previewImport(client,orgId,parsed);
  if (args.expectedPlanHash && args.expectedPlanHash!==plan.planHash) throw new CandidateActionError(409,"Candidate data changed since the preview. Review the import again.");
  const valid = parsed.rows.filter((row): row is typeof row & { clean: CleanRow } => row.clean !== null);
  if (!valid.length) throw new CandidateActionError(422,"No valid candidate rows to import.");
  const skippedCount = parsed.rows.length - valid.length;
  const counts = {
    row_count: parsed.rows.length,
    flagged_count: parsed.rows.filter((row) => row.clean && needsReview(row.issues)).length,
    skipped_count: skippedCount,
  };

  // 1. The sheet row.
  let sheetId: string;
  let uploadNo = 1;
  if (mode === "merge" && args.existing) {
    sheetId = args.existing.id;
    uploadNo = args.existing.upload_count + 1;
  } else {
    sheetId = randomUUID();
    const sheetRow = {
      id: sheetId,
      organization_id: orgId,
      name: args.fileName,
      name_key: sheetNameKey(args.fileName),
      status: "importing",
      ...counts,
      uploaded_by: userId,
      uploaded_by_email: args.userEmail,
      replaces_sheet_id: mode === "replace" ? args.existing?.id ?? null : null,
    };
    // Owner 2026-11-16: where the sheet came from; before migration 20261116000004 the columns are missing and the row goes in without them.
    let { error } = await client.from("candidate_sheets").insert({ ...sheetRow, ...sourceColumns(args.source) });
    if (error && sourceColumnsMissing(error)) ({ error } = await client.from("candidate_sheets").insert(sheetRow));
    if (error) fail("start the import", error);
  }

  try {
    // 2. People: inside the file, then against the organisation.
    const groups = groupPeople(valid);
    const people = new Map<number, PersonRow & { isNew: boolean }>();
    const matchedGroups=new Map<number,PersonRow>();
    valid.forEach((row,i)=>{const match=plan.matches.get(row.rowNumber);if(match)matchedGroups.set(groups[i],match);});
    valid.forEach((row, i) => {
      const group = groups[i];
      const c = row.clean;
      let person = people.get(group);
      if (!person) {
        const match = matchedGroups.get(group) ?? null;
        person = match
          ? { ...match, isNew: false }
          : {
              id: randomUUID(),
              organization_id: orgId,
              full_name: c.fullName,
              email: null,
              email_key: null,
              phone: null,
              phone_key: null,
              current_organization: null,
              current_designation: null,
              location: null,
              total_exp_months: null,
              alternate_phone:null,state:null,willing_to_relocate:null,certifications:[],date_of_birth:null,last_working_day:null,current_ctc:null,expected_ctc:null,
              created_by: userId,
              isNew: true,
            };
        people.set(group, person);
      }
      // Latest non-empty value wins.
      Object.assign(person, personValues(c));
    });

    // Owner 2026-11-16: a row is "already in the database" only when its person was already in ANOTHER sheet or was
    // entered by hand. Records of this sheet (a replace or a merge of it) do not count, nor does a record the system
    // made from the person's CV: a row meeting its CV is the normal pairing. Kept, and noted on the row and in history.
    const firstKnown = await firstSourcing(client, orgId, [...people.values()].filter((p) => !p.isNew).map((p) => p.id), {
      excludeSheetIds: [sheetId, args.existing?.id],
      skipResumeRecords: true,
    });
    const isKnown = (p: { id: string; isNew: boolean }) => !p.isNew && firstKnown.has(p.id);
    let knownPeople = [...people.values()].filter(isKnown);

    const personRows = [...people.values()].map((person) => {
      const row: Record<string, unknown> = { ...person, updated_by: userId, updated_at: now };
      delete row.isNew;
      return row;
    });
    // Owner 2026-12-15: matching people to existing candidates is slow per person, and one call for a whole sheet ran
    // past the database's statement time limit (code 57014). Calls are small, and a call that still runs out of time
    // is retried in halves: a cancelled call saved nothing, so trying again never doubles anyone.
    type Resolved = {inputId:string;candidateId?:string;reviewId?:string;matchedExisting?:boolean;rejected?:string};
    // Owner 2026-12-16 ("why did this one fail?"): a person the database refuses (removed earlier, contact owned by
    // another candidate, a value it cannot store, or still too slow alone) used to fail the whole sheet. The call is
    // split until the refused person is alone; that person's rows get the reason as an issue and the rest is imported.
    // Errors that are not about one person (connection, permissions) still fail the import.
    const resolve = async (part: Record<string, unknown>[]): Promise<Resolved[]> => {
      const result = await client.rpc('candidate_resolve_profiles', {p_org:orgId,p_profiles:part,p_actor:userId,p_source:'sheet',p_prefix:sheetId});
      if (result.error && personError(result.error)) {
        if (part.length > 1) {
          const half = Math.ceil(part.length / 2);
          return [...await resolve(part.slice(0, half)), ...await resolve(part.slice(half))];
        }
        console.warn('[candidates] import: one person not saved', result.error);
        return [{ inputId: String(part[0].id), rejected: rejectedNote(result.error) }];
      }
      if(result.error) fail('resolve candidate identities',result.error);
      return result.data as Resolved[];
    };
    // Owner 2026-12-15: a person whose details need HR's identity check goes to Duplicate review (the database has
    // already saved the incoming details there) and the rest of the sheet is imported; one unsure match never fails
    // the whole sheet. Their rows carry a note, so they show among the sheet's issues.
    const heldGroups = new Map<number, string>();
    for (const part of chunks(personRows, RESOLVE_BATCH)) {
      for(const resolved of await resolve(part)) {
        if(resolved.reviewId||resolved.rejected){for(const [group,person] of people)if(person.id===resolved.inputId)heldGroups.set(group,resolved.rejected??HELD_NOTE);continue;}
        if(!resolved.candidateId)throw new Error('Candidate identity was not saved');
        for(const person of people.values())if(person.id===resolved.inputId){person.id=resolved.candidateId;person.isNew=!resolved.matchedExisting;}
      }
    }
    const heldRows = new Map<number, string>();
    for (let i = valid.length - 1; i >= 0; i--) if (heldGroups.has(groups[i])) { heldRows.set(valid[i].rowNumber, heldGroups.get(groups[i])!); valid.splice(i, 1); groups.splice(i, 1); }
    for (const group of heldGroups.keys()) people.delete(group);
    knownPeople = knownPeople.filter((p) => [...people.values()].includes(p));

    // 3. Records.
    const existingRecords = new Map<string, Record<string,unknown> & { id: string; search_text: string }>();
    if (mode === "merge") {
      for (const app of await loadSheetRecords(client, orgId, sheetId)) {
        const key = recordKey(app.candidate_id as string, app.role as string | null);
        if (!existingRecords.has(key)) existingRecords.set(key, app as Record<string,unknown> & { id: string; search_text: string });
      }
    }

    const records = new Map<string, Record<string, unknown>>();
    const rowApplication = new Map<number, string>();
    const rowIssues = new Map<number, string[]>();
    let recordsUpdated = 0;
    const firstRowForKey = new Map<string, number>();

    valid.forEach((row, i) => {
      const c = row.clean;
      const person = people.get(groups[i])!;
      const key = recordKey(person.id, c.role);
      const searchText = buildSearchText({
        role: c.role,
        currentDesignation: person.current_designation,
        currentOrganization: person.current_organization,
        location: person.location,
        totalExpMonths: person.total_exp_months,
        relevantExpMonths: c.relevantExpMonths,
        noticePeriodDays: c.noticePeriodDays,
        candidateSource: c.candidateSource,
        remark: c.remark,
      });

      const previousRow = firstRowForKey.get(key);
      if (previousRow !== undefined) {
        rowIssues.set(row.rowNumber, [`${FIXED_PREFIX}Same candidate and role as row ${previousRow}; this row's values were used`]);
      } else firstRowForKey.set(key, row.rowNumber);
      if (isKnown(person)) rowIssues.set(row.rowNumber, [...(rowIssues.get(row.rowNumber) ?? []), `${FIXED_PREFIX}${knownNote(firstKnown.get(person.id))}`]);

      const existing = existingRecords.get(key);
      const prior = records.get(key);
      const id = (prior?.id as string | undefined) ?? existing?.id ?? randomUUID();
      if (existing && !prior) recordsUpdated += 1;
      records.set(key, {
        id,
        organization_id: orgId,
        candidate_id: person.id,
        sheet_id: sheetId,
        source_row: row.rowNumber,
        role: c.role,
        candidate_source: c.candidateSource ?? prior?.candidate_source ?? existing?.candidate_source ?? null,
        sourcing_date: c.sourcingDate ?? prior?.sourcing_date ?? existing?.sourcing_date ?? null,
        relevant_exp_months: c.relevantExpMonths ?? prior?.relevant_exp_months ?? existing?.relevant_exp_months ?? null,
        notice_period_days: c.noticePeriodDays ?? prior?.notice_period_days ?? existing?.notice_period_days ?? null,
        current_inhand: c.currentInhand ?? prior?.current_inhand ?? existing?.current_inhand ?? null,
        expected_inhand: c.expectedInhand ?? prior?.expected_inhand ?? existing?.expected_inhand ?? null,
        remark: c.remark ?? prior?.remark ?? existing?.remark ?? null,
        status: c.remark ? c.status : prior?.status ?? existing?.status ?? c.status,
        legacy_notes: [...new Set([prior?.legacy_notes ?? existing?.legacy_notes,c.legacyNotes].filter(Boolean))].join('\n') || null,
        search_text: searchText,
        updated_by: userId,
        updated_at: now,
        // set below: keep the embedding only when an existing record's text did not change
        embedding: null,
        embedding_model: null,
        created_by: userId,
      });
      rowApplication.set(row.rowNumber, id);
    });

    const recordRows = [...records.values()];
    const existingText = new Map([...existingRecords.values()].map((e) => [e.id, e.search_text]));
    // Three batches, each with identical keys per object (supabase-js sends a missing key as NULL):
    //   updated records whose text is unchanged keep their embedding; updated records with new text lose it;
    //   new records are inserted whole.
    const sameText: Record<string, unknown>[] = [];
    const newText: Record<string, unknown>[] = [];
    const added: Record<string, unknown>[] = [];
    for (const row of recordRows) {
      const { embedding, embedding_model, created_by, ...rest } = row;
      const previous = existingText.get(row.id as string);
      if (previous === undefined) added.push(row);
      else if (previous === row.search_text) sameText.push(rest);
      else newText.push({ ...rest, embedding, embedding_model });
      void created_by;
    }
    await upsertBatches(client, "candidate_applications", sameText, "save the records");
    await upsertBatches(client, "candidate_applications", newText, "save the records");
    await insertBatches(client, "candidate_applications", added, "save the records");

    const enrichments=valid.map((r,i)=>({candidateId:people.get(groups[i])!.id,row:r.rowNumber,values:{...personValues(r.clean),_remark:r.clean.customFields?.['Imported source remarks']??r.clean.remark,_sheetId:sheetId,_row:r.rowNumber,_role:r.clean.role}}));
    for(const rows of chunks(enrichments,500)){
      const enriched=await client.rpc('candidate_enrich_rows',{p_org:orgId,p_rows:rows,p_actor:userId,p_source:'sheet',p_prefix:sheetId});
      if(enriched.error)fail('preserve candidate source fields',enriched.error);
    }
    // Matched people may also have records in other sheets: their profile text changes with the new details.
    const matchedIds = [...people.values()].filter((p) => !p.isNew).map((p) => p.id);
    await refreshSearchText(client, orgId, matchedIds);

    // 4. The raw rows, for audit and the issues report.
    await insertBatches(
      client,
      "candidate_sheet_rows",
      parsed.rows.map((row) => ({
        sheet_id: sheetId,
        upload_no: uploadNo,
        row_number: row.rowNumber,
        raw: row.raw,
        issues: [...row.issues, ...(rowIssues.get(row.rowNumber) ?? []), ...(heldRows.has(row.rowNumber) ? [heldRows.get(row.rowNumber)!] : [])],
        skipped: row.clean === null,
        application_id: rowApplication.get(row.rowNumber) ?? null,
      })),
      "save the uploaded rows",
    );

    // 5. Make it live.
    if (mode === "merge") {
      const patch = { ...counts, name: args.fileName, upload_count: uploadNo, uploaded_by: userId, uploaded_by_email: args.userEmail, error: null, updated_at: now };
      let { error } = await client.from("candidate_sheets").update({ ...patch, ...sourceColumns(args.source) }).eq("id", sheetId);
      if (error && sourceColumnsMissing(error)) ({ error } = await client.from("candidate_sheets").update(patch).eq("id", sheetId));
      if (error) fail("finish the import", error);
    } else {
      const { error } = await client.rpc("candidate_finish_sheet", {
        p_sheet_id: sheetId,
        p_replace_sheet_id: mode === "replace" ? args.existing?.id ?? null : null,
        p_user_id: userId,
      });
      if (error) {
        if (error.code === "23505") throw new CandidateActionError(409, "Another sheet with this name was uploaded at the same time. Refresh and try again.");
        fail("finish the import", error);
      }
    }

    // 6. The history (owner 2026-11-16): one "already in the database" entry per known person, saying how the person
    //    was first sourced. Never fails the import.
    const rowsByPerson = new Map<string, number[]>();
    valid.forEach((row, i) => {
      const p = people.get(groups[i])!;
      if (isKnown(p)) rowsByPerson.set(p.id, [...(rowsByPerson.get(p.id) ?? []), row.rowNumber]);
    });
    await flagKnownPeople(client, orgId, knownPeople.map((p) => ({
      candidateId: p.id,
      by: { id: userId, name: args.userName ?? args.userEmail?.split("@")[0] ?? null },
      meta: {
        source: "sheet",
        sheetId,
        sheetName: args.fileName,
        uploadNo,
        rows: (rowsByPerson.get(p.id) ?? []).slice(0, 20),
        first: firstKnown.get(p.id) ?? null,
      },
    })));

    return {
      sheetId,
      mode,
      rowsRead: parsed.rows.length,
      recordsAdded: recordRows.length - recordsUpdated,
      recordsUpdated,
      rowsSkipped: skippedCount,
      rowsFlagged: counts.flagged_count,
      // Imported rows whose only notes are automatic fixes (including "same candidate as row N" added above); the
      // "already in the database" note is information, not a fix, and is counted on its own.
      rowsAutoFixed: parsed.rows.filter((row) => {
        const all = [...row.issues, ...(rowIssues.get(row.rowNumber) ?? [])].filter((issue) => !issue.includes(KNOWN_NOTE));
        return row.clean && all.length > 0 && !needsReview(all);
      }).length,
      newCandidates: [...people.values()].filter((p) => p.isNew).length,
      matchedCandidates: matchedIds.length,
      alreadyKnownRows: valid.filter((row, i) => isKnown(people.get(groups[i])!)).length,
      heldForReview: [...heldRows.values()].filter((note) => note === HELD_NOTE).length,
      notSaved: [...heldRows.values()].filter((note) => note !== HELD_NOTE).length,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Import failed";
    const now2 = new Date().toISOString();
    // A failed new / replace sheet never goes live. A failed merge keeps the sheet live (part of the rows may already
    // be saved; re-uploading with Merge is safe) and shows the error on the sheet.
    const patch = mode === "merge" ? { error: `Last merge failed: ${message}`, updated_at: now2 } : { status: "failed", error: message, updated_at: now2 };
    await client.from("candidate_sheets").update(patch).eq("id", sheetId);
    throw error;
  }
}
