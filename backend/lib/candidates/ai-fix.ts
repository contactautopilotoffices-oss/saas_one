import {ingestionSalary,ingestionExperience} from './ingestion-fields';
/**
 * AI fix for flagged sheet rows (owner 2026-11-03). A workflow, not an agent: one structured model call per batch of
 * rows suggests corrected values, saved through the same validation as a hand edit (records.updateRecord).
 * Spec block: docs/features/candidate_search.md.
 *
 * Owner 2026-12-16 ("i want ai to handle all this. i dont want to manually keep clicking or marking"): the fixes are
 * now saved without HR's tick (autoFixRows), right after every upload (autoFixSheet) and from "Fix with AI". A row is
 * closed only when the AI answered every issue on it; what it could not fix stays in "Needs review" for HR.
 *
 *   propose : rows' "needs review" issues + the cells as typed + the values saved now -> model (Control Center job
 *             'candidate_fix') -> each suggestion is converted to the record's units and re-validated in code; anything
 *             invalid, unchanged or outside the allowed fields is dropped. Logged in candidate_fix_logs.
 *   apply   : HR's approved changes per row -> updateRecord -> the row's issues are marked resolved
 *             (candidate_resolve_row_issues) and the sheet's flagged count is recounted. The log records what was accepted.
 *
 * The model never sees the candidate's name, and sees email / phone only for rows whose problem is about them.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { AI_FIX_BATCH, AI_FIX_CALL } from "./config";
import { jobCaller, type JsonCaller } from "./models";
import { isFixedNote, parseEmail, parsePhone } from "./normalize";
import { fieldForHeader } from "./parse-sheet";
import { CandidateActionError, deleteRecords, getRecordRows, rpcFail, toRecord, updateRecord, validateInput } from "./records";
import { getSheet } from "./sheets";
import {
  AI_FIX_FIELDS,
  type AiFixApplyResponse,
  type AiFixApproval,
  type AiFixAutoResponse,
  type AiFixDiscardResponse,
  type AiFixChange,
  type AiFixField,
  type AiFixProposal,
  type AiFixResponse,
  type CandidateRecord,
} from "./types";

const NUMERIC_FIELDS = new Set<AiFixField>(["totalExpMonths", "relevantExpMonths", "noticePeriodDays", "currentInhand", "expectedInhand", "currentAnnualCtc", "expectedAnnualCtc"]);
const CONTACT_FIELDS = new Set<AiFixField>(["email", "phone"]);
const MAX_CHANGES_PER_ROW = 6;

export const AI_FIX_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    rows: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          changes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                field: { type: "string", enum: [...AI_FIX_FIELDS] },
                value: { type: "string" },
                reason: { type: "string" },
              },
              required: ["field", "value", "reason"],
              additionalProperties: false,
            },
          },
          cannot_fix: { type: "array", items: { type: "string" } },
        },
        required: ["id", "changes", "cannot_fix"],
        additionalProperties: false,
      },
    },
  },
  required: ["rows"],
  additionalProperties: false,
};

const AiChange = z.object({ field: z.string(), value: z.union([z.string(), z.number()]).transform(String), reason: z.string().max(300).catch("") });
const AiRow = z.object({
  id: z.string(),
  changes: z.array(z.unknown()).catch([]),
  cannot_fix: z.array(z.string().max(300)).max(6).catch([]),
});
const AiReply = z.object({ rows: z.array(z.unknown()) });

export const AI_FIX_SYSTEM = `You fix data-entry problems in rows of a recruitment sourcing sheet from India. Each row was already imported, but some cells could not be read cleanly. The values you give are saved straight away, with no person checking them first, so suggest only what the row's cells clearly show.

Fields and units (use exactly these):
- email, phone, currentOrganization, currentDesignation, location, role, candidateSource: text. phone = one 10-digit Indian mobile number.
- totalExpMonths, relevantExpMonths: whole MONTHS ("4 yrs" = "48", "6 months" = "6").
- noticePeriodDays: whole DAYS ("1 month" = "30", immediate = "0").
- currentInhand, expectedInhand: whole RUPEES PER MONTH in hand ("35K" = "35000"). Only a monthly figure goes here.
- currentAnnualCtc, expectedAnnualCtc: whole RUPEES PER YEAR ("4 LPA" = "400000", "11.5 lakh" = "1150000"). A lakh / LPA / CTC amount typed in an in-hand column goes HERE, never converted to in-hand. "11 LPA (77k inhand)" = currentAnnualCtc "1100000" and currentInhand "77000".
- A word in a money column ("Negotiable", "As per norms", "15 Days" that is clearly a notice period) is not an amount: clear that field with "" and, if it belongs elsewhere, put it there.
- sourcingDate: YYYY-MM-DD.
- To clear a value that is clearly wrong, use "" (empty string).

Follow these steps in order for EVERY row. Do not skip any row or step.
1. Read the row's "Needs review" problems, its cells as typed in the sheet, and the values saved now.
2. For each problem, decide whether the row's own cells show the right value. Typical causes: a value typed in the wrong column (the columns shifted), an ambiguous unit, a typo, total and relevant experience swapped.
3. If the cells clearly show the right value, add a change: the field, the corrected value in the units above, and a reason of at most 15 words that quotes the cell you used.
4. If they do not, do NOT guess: add the problem to cannot_fix in a few words saying what the recruiter must check (e.g. "Relevant experience says 'yes'; ask the candidate").
5. Never change a field that is not part of a listed problem, except the annual CTC field an in-hand problem points to. Never invent a number, company, email or phone that is not in the cells. Never change the candidate's name.
Use the row ids exactly as given.

Reply with JSON only: {"rows": [{"id": "r1", "changes": [{"field": "...", "value": "...", "reason": "..."}], "cannot_fix": []}, ...]} with one entry per row.

Example row:
r1
Needs review: Relevant experience "35 k" could not be read; Current in-hand "4 Yrs" could not be read
Cells: Total Exp(In): 4 Yrs | Relevant Exp: 35 k | Current In Hand: 4 Yrs | Expected Inhand: 38K
Saved now: totalExpMonths: 48 | relevantExpMonths: (empty) | currentInhand: (empty) | expectedInhand: 38000
Example entry: {"id": "r1", "changes": [{"field": "relevantExpMonths", "value": "48", "reason": "\\"4 Yrs\\" sits under Current In Hand; the columns shifted"}, {"field": "currentInhand", "value": "35000", "reason": "\\"35 k\\" under Relevant Exp is the in-hand salary"}], "cannot_fix": []}`;

interface FixRow {
  rowNumber: number;
  applicationId: string;
  issues: string[];
  raw: Record<string, string>;
  record: CandidateRecord;
}

function shown(value: string | number | null): string {
  return value === null || value === "" ? "(empty)" : String(value);
}

/** One row as the model sees it: no name; email / phone only when a problem is about them. */
export function fixRowPrompt(id: string, row: FixRow): string {
  const contactIssue = row.issues.some((issue) => /^(email|phone)/i.test(issue));
  const cells = Object.entries(row.raw)
    .filter(([header]) => {
      const field = fieldForHeader(header);
      if (field === "fullName") return false;
      if ((field === "email" || field === "phone") && !contactIssue) return false;
      return !/^(srno|sno|slno|serialno)$/.test(header.toLowerCase().replace(/[^a-z0-9]/g, ""));
    })
    .map(([header, value]) => `${header}: ${value}`);
  const saved = AI_FIX_FIELDS.filter((field) => contactIssue || !CONTACT_FIELDS.has(field)).map(
    (field) => `${field}: ${shown(row.record[field] as string | number | null)}`,
  );
  return `${id}\nNeeds review: ${row.issues.join("; ")}\nCells: ${cells.join(" | ")}\nSaved now: ${saved.join(" | ")}`;
}

/** A suggested value in the record's units, or undefined when it is not usable. */
export function convertValue(field: AiFixField, value: string): string | number | null | undefined {
  const text = value.trim();
  if (!text || /^(null|none|n\/a)$/i.test(text)) return null;
  if (NUMERIC_FIELDS.has(field)) {
    const n = Number(text.replace(/[₹,\s]/g, ""));
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
  }
  if (field === "sourcingDate") return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : undefined;
  if (field === "email") return parseEmail(text).key ? text : undefined;
  if (field === "phone") return parsePhone(text).key && !parsePhone(text).extra ? text : undefined;
  return text;
}

/** Validate one suggested change the way a hand edit is validated. Returns the change, or null to drop it. */
export function checkChange(raw: unknown, record: CandidateRecord): AiFixChange | null {
  const parsed = AiChange.safeParse(raw);
  if (!parsed.success) return null;
  const field = parsed.data.field as AiFixField;
  if (!(AI_FIX_FIELDS as readonly string[]).includes(field)) return null;
  const proposed = convertValue(field, parsed.data.value);
  if (proposed === undefined) return null;
  try {
    validateInput({ [field]: proposed }, true);
  } catch {
    return null;
  }
  const current = (record[field] as string | number | null) ?? null;
  if (String(current ?? "") === String(proposed ?? "")) return null;
  return { field, current, proposed, reason: parsed.data.reason.trim() || "Suggested from the row's cells" };
}

/** The cell names this amount itself: "77k", "77,000" or "77000" for 77000. */
export function statesAmount(text: string, amount: number): boolean {
  if (!Number.isFinite(amount) || amount <= 0) return false;
  for (const m of text.replace(/,/g, "").matchAll(/(\d+(?:\.\d+)?)\s*(k\b)?/gi)) {
    if (Math.round(Number(m[1]) * (m[2] ? 1000 : 1)) === amount) return true;
  }
  return false;
}

export function parseFixReply(text: string, ids: Map<string, FixRow>): Map<string, { changes: AiFixChange[]; cannotFix: string[] }> {
  const out = new Map<string, { changes: AiFixChange[]; cannotFix: string[] }>();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return out;
  try {
    const reply = AiReply.safeParse(JSON.parse(text.slice(start, end + 1)));
    if (!reply.success) return out;
    for (const rawRow of reply.data.rows) {
      const item = AiRow.safeParse(rawRow);
      if (!item.success) continue;
      const row = ids.get(item.data.id);
      if (!row || out.has(item.data.id)) continue;
      const changes: AiFixChange[] = [];
      for (const rawChange of item.data.changes) {
        const change = checkChange(rawChange, row.record);
        if(change){
          const target=change.field==='totalExpMonths'?'totalExp':change.field==='relevantExpMonths'?'relevantExp':change.field;
          const original=Object.entries(row.raw).filter(([header])=>fieldForHeader(header)===target).map(([,value])=>value);
          // An annual / unclear cell is not turned into a number by guesswork. The change stays when the value is
          // stated outright: in that cell ("11 LPA (77k inhand)" -> 77000), or as a clean reading of another cell of
          // the row (the columns shifted: "35 k" typed under Relevant Exp is the in-hand pay). Owner 2026-12-16.
          const others=Object.entries(row.raw).filter(([header])=>fieldForHeader(header)!==target).map(([,value])=>value);
          const salary=change.field==='currentInhand'||change.field==='expectedInhand';
          const experience=change.field==='totalExpMonths'||change.field==='relevantExpMonths';
          const read=(value:string)=>salary?ingestionSalary(value,'Salary'):ingestionExperience(value,'Experience');
          const backed=others.some(value=>{const r=read(value);return !r.issue&&r.value===change.proposed;});
          if(salary&&!backed&&original.some(value=>ingestionSalary(value,'Salary').issue&&!statesAmount(value,Number(change.proposed))))continue;
          if(experience&&!backed&&original.some(value=>ingestionExperience(value,'Experience').issue))continue;
        }
        if (change && !changes.some((c) => c.field === change.field)) changes.push(change);
        if (changes.length >= MAX_CHANGES_PER_ROW) break;
      }
      out.set(item.data.id, { changes, cannotFix: item.data.cannot_fix.map((s) => s.trim()).filter(Boolean) });
    }
  } catch {
    /* empty map = AI unavailable */
  }
  return out;
}

/** The sheet's latest-upload rows asked for, with their record; rows that cannot be fixed here are returned apart. */
async function loadFixRows(
  client: SupabaseClient,
  orgId: string,
  sheetId: string,
  rowNumbers: number[],
): Promise<{ rows: FixRow[]; notFixable: number[]; uploadNo: number }> {
  const sheet = await getSheet(client, orgId, sheetId);
  if (sheet.deleted_at) throw new CandidateActionError(409, "This sheet is deleted. Restore it first.");
  const { data, error } = await client
    .from("candidate_sheet_rows")
    .select("row_number, issues, raw, skipped, application_id")
    .eq("sheet_id", sheet.id)
    .eq("upload_no", sheet.upload_count)
    .in("row_number", rowNumbers);
  if (error) {
    console.error("[candidates] ai-fix: load rows", error);
    throw new CandidateActionError(500, "Couldn't load the rows. Please try again.");
  }
  const sheetRows = (data ?? []) as { row_number: number; issues: string[]; raw: Record<string, string>; skipped: boolean; application_id: string | null }[];
  const records = new Map(
    (await getRecordRows(client, orgId, sheetRows.map((r) => r.application_id).filter((id): id is string => Boolean(id))))
      .filter((r) => !r.deleted_at && r.sheet_live)
      .map((r) => [r.id, toRecord(r)]),
  );

  const rows: FixRow[] = [];
  const found = new Set<number>();
  for (const r of sheetRows) {
    found.add(r.row_number);
    const issues = r.issues.filter((issue) => !isFixedNote(issue));
    const record = r.application_id ? records.get(r.application_id) : undefined;
    if (r.skipped || !record || !issues.length) continue;
    rows.push({ rowNumber: r.row_number, applicationId: record.id, issues, raw: r.raw, record });
  }
  const fixable = new Set(rows.map((r) => r.rowNumber));
  const notFixable = rowNumbers.filter((n) => !fixable.has(n) || !found.has(n));
  return { rows: rows.sort((a, b) => a.rowNumber - b.rowNumber), notFixable, uploadNo: sheet.upload_count };
}

/** Ask the model for fixes for these rows (at most AI_FIX_BATCH; the route checks). Nothing is saved here. */
export async function proposeFixes(
  client: SupabaseClient,
  args: { orgId: string; userId: string; sheetId: string; rowNumbers: number[]; today: string },
  caller: JsonCaller = jobCaller("candidate_fix"),
): Promise<AiFixResponse> {
  const { rows, notFixable } = await loadFixRows(client, args.orgId, args.sheetId, args.rowNumbers);
  if (!rows.length) return { proposals: [], logId: null, model: null, notFixable };

  const ids = new Map(rows.map((row, i) => [`r${i + 1}`, row]));
  const enough = Math.ceil(rows.length * 0.8);
  const started = Date.now();
  let answer = new Map<string, { changes: AiFixChange[]; cannotFix: string[] }>();
  let model: string | null = null;
  let failure: string | null = null;
  try {
    const reply = await caller({
      label: "candidate-search:ai-fix",
      system: AI_FIX_SYSTEM,
      user: `Today: ${args.today}\n\nRows (${rows.length}):\n\n${[...ids].map(([id, row]) => fixRowPrompt(id, row)).join("\n\n")}`,
      schema: AI_FIX_JSON_SCHEMA,
      ...AI_FIX_CALL,
      accept: (text) => parseFixReply(text, ids).size >= enough,
    });
    answer = parseFixReply(reply.text, ids);
    model = reply.model;
  } catch (error) {
    failure = error instanceof Error ? error.message.slice(0, 500) : String(error);
    console.warn("[candidates] ai-fix failed", failure);
  }

  const proposals: AiFixProposal[] = [...ids].map(([id, row]) => {
    const got = answer.get(id);
    return {
      rowNumber: row.rowNumber,
      applicationId: row.applicationId,
      fullName: row.record.fullName,
      issues: row.issues,
      changes: got?.changes ?? [],
      cannotFix: got ? got.cannotFix : ["The AI did not answer for this row"],
    };
  });

  const { data: log, error: logError } = await client
    .from("candidate_fix_logs")
    .insert({
      organization_id: args.orgId,
      sheet_id: args.sheetId,
      user_id: args.userId,
      row_numbers: rows.map((r) => r.rowNumber),
      model,
      proposed_count: proposals.reduce((n, p) => n + p.changes.length, 0),
      cannot_fix_count: proposals.reduce((n, p) => n + p.cannotFix.length, 0),
      answered_rows: answer.size,
      proposals: { rows: proposals },
      fix_ms: Date.now() - started,
      error: failure,
    })
    .select("id")
    .single();
  if (logError) rpcFail("save the AI fix log", logError);

  if (failure) throw new CandidateActionError(503, "The AI fix could not answer right now. Please try again in a minute.");
  return { proposals, logId: (log?.id as string | undefined) ?? null, model, notFixable };
}

/**
 * Save HR's approved changes. A row with changes is saved like a hand edit and its issues are marked
 * "AI fix approved by HR"; a row with no changes is marked "reviewed by HR". Rows that fail validation are reported.
 */
export async function applyFixes(
  client: SupabaseClient,
  args: { orgId: string; userId: string; sheetId: string; logId: string | null; approvals: AiFixApproval[] },
): Promise<AiFixApplyResponse> {
  const { rows } = await loadFixRows(client, args.orgId, args.sheetId, args.approvals.map((a) => a.rowNumber));
  const byRow = new Map(rows.map((r) => [r.rowNumber, r]));
  const fixedRows: number[] = [];
  const reviewedRows: number[] = [];
  const failed: AiFixApplyResponse["failed"] = [];
  let accepted = 0;

  for (const approval of args.approvals) {
    const row = byRow.get(approval.rowNumber);
    if (!row) {
      failed.push({ rowNumber: approval.rowNumber, error: "This row has no open issues or its record was deleted." });
      continue;
    }
    const keys = Object.keys(approval.changes ?? {});
    if (keys.some((k) => !(AI_FIX_FIELDS as readonly string[]).includes(k))) {
      failed.push({ rowNumber: approval.rowNumber, error: "Only the suggested fields can be changed here." });
      continue;
    }
    try {
      if (keys.length) {
        await updateRecord(client, args.orgId, args.userId, row.applicationId, approval.changes);
        accepted += keys.length;
        fixedRows.push(row.rowNumber);
      } else reviewedRows.push(row.rowNumber);
    } catch (error) {
      failed.push({ rowNumber: row.rowNumber, error: error instanceof CandidateActionError ? error.message : "Couldn't save this row." });
    }
  }

  let flaggedCount: number | null = null;
  for (const [list, note] of [
    [fixedRows, "AI fix approved by HR"],
    [reviewedRows, "reviewed by HR"],
  ] as const) {
    if (!list.length) continue;
    const { data, error } = await client.rpc("candidate_resolve_row_issues", { p_sheet_id: args.sheetId, p_row_numbers: list, p_note: note });
    if (error) rpcFail("mark the rows as fixed", error);
    flaggedCount = Number(data);
  }
  if (flaggedCount === null) flaggedCount = (await getSheet(client, args.orgId, args.sheetId)).flagged_count;

  if (args.logId) {
    const { data: log } = await client
      .from("candidate_fix_logs")
      .select("proposed_count")
      .eq("id", args.logId)
      .eq("organization_id", args.orgId)
      .maybeSingle();
    if (log) {
      const { error } = await client
        .from("candidate_fix_logs")
        .update({ accepted_count: accepted, rejected_count: Math.max(0, Number(log.proposed_count) - accepted), applied_at: new Date().toISOString() })
        .eq("id", args.logId)
        .eq("organization_id", args.orgId);
      if (error) console.warn("[candidates] ai-fix: could not update the log", error);
    }
  }

  return { applied: fixedRows.length + reviewedRows.length, failed, flaggedCount };
}

/** What a row's closed issues say when the AI fixed them on its own (owner 2026-12-16). */
export const AUTO_FIX_NOTE = "fixed automatically by AI";

/**
 * Owner 2026-12-16: ask the AI about these rows (at most AI_FIX_BATCH) and save every change that passed the checks,
 * with no approval step. A row is closed when the AI answered it and listed nothing it could not fix; a row with
 * something left stays in "Needs review" (its safe changes are saved anyway). Logged like a proposal, with what was saved.
 */
export async function autoFixRows(
  client: SupabaseClient,
  args: { orgId: string; userId: string; sheetId: string; rowNumbers: number[]; today: string },
  caller: JsonCaller = jobCaller("candidate_fix"),
): Promise<AiFixAutoResponse> {
  const proposed = await proposeFixes(client, args, caller);
  const fixedRows: number[] = [];
  const leftOpen: AiFixProposal[] = [];
  let changesSaved = 0;
  for (const proposal of proposed.proposals) {
    const cannotFix = [...proposal.cannotFix];
    if (proposal.changes.length) {
      try {
        await updateRecord(client, args.orgId, args.userId, proposal.applicationId, Object.fromEntries(proposal.changes.map((c) => [c.field, c.proposed])));
        changesSaved += proposal.changes.length;
      } catch (error) {
        cannotFix.push(error instanceof CandidateActionError ? `The AI's fix could not be saved: ${error.message}` : "The AI's fix could not be saved.");
      }
    }
    if (cannotFix.length) leftOpen.push({ ...proposal, changes: [], cannotFix });
    else fixedRows.push(proposal.rowNumber);
  }

  let flaggedCount: number | null = null;
  if (fixedRows.length) {
    const { data, error } = await client.rpc("candidate_resolve_row_issues", { p_sheet_id: args.sheetId, p_row_numbers: fixedRows, p_note: AUTO_FIX_NOTE });
    if (error) rpcFail("mark the rows as fixed", error);
    flaggedCount = Number(data);
  }
  if (proposed.logId) {
    const { error } = await client
      .from("candidate_fix_logs")
      .update({ accepted_count: changesSaved, rejected_count: 0, applied_at: new Date().toISOString() })
      .eq("id", proposed.logId)
      .eq("organization_id", args.orgId);
    if (error) console.warn("[candidates] ai-fix: could not update the log", error);
  }
  return { fixedRows, changesSaved, leftOpen, notFixable: proposed.notFixable, flaggedCount };
}

/** Batches of the sheet's open rows asked at the same time, and when to stop starting new ones. */
const AUTO_FIX_PARALLEL = 3;
const AUTO_FIX_DEADLINE_MS = 200_000;

/**
 * Owner 2026-12-16: run the AI fix over every open row of the sheet's latest upload, right after it is imported
 * (the upload route calls this once the reply is sent). A batch the AI cannot answer is left for "Fix with AI";
 * nothing here ever fails the upload. Returns how many rows were closed.
 */
export async function autoFixSheet(
  client: SupabaseClient,
  args: { orgId: string; userId: string; sheetId: string },
  caller: JsonCaller = jobCaller("candidate_fix"),
): Promise<number> {
  const started = Date.now();
  try {
    const sheet = await getSheet(client, args.orgId, args.sheetId);
    if (sheet.deleted_at || sheet.status !== "ready" || !sheet.flagged_count) return 0;
    const { data, error } = await client
      .from("candidate_sheet_rows")
      .select("row_number, issues")
      .eq("sheet_id", sheet.id)
      .eq("upload_no", sheet.upload_count)
      .eq("skipped", false)
      .not("application_id", "is", null);
    if (error) throw error;
    const open = ((data ?? []) as { row_number: number; issues: string[] }[])
      .filter((r) => r.issues.some((issue) => !isFixedNote(issue)))
      .map((r) => r.row_number)
      .sort((a, b) => a - b);
    const batches: number[][] = [];
    for (let i = 0; i < open.length; i += AI_FIX_BATCH) batches.push(open.slice(i, i + AI_FIX_BATCH));
    const today = new Date().toISOString().slice(0, 10);
    let closed = 0;
    let next = 0;
    const worker = async () => {
      while (next < batches.length && Date.now() - started < AUTO_FIX_DEADLINE_MS) {
        const rowNumbers = batches[next++];
        try {
          closed += (await autoFixRows(client, { ...args, rowNumbers, today }, caller)).fixedRows.length;
        } catch (error) {
          console.warn("[candidates] auto-fix: a batch was left for HR", error instanceof Error ? error.message : error);
        }
      }
    };
    await Promise.all(Array.from({ length: AUTO_FIX_PARALLEL }, worker));
    return closed;
  } catch (error) {
    console.warn("[candidates] auto-fix: skipped", error instanceof Error ? error.message : error);
    return 0;
  }
}

/** What "View issues" writes on a row it deleted, shown under "Fixed automatically" with the other closed rows. */
export const DISCARD_NOTE = "record deleted by HR";

/**
 * "Delete rows" in View issues (owner 2026-11-12: "mass discard means deleting those rows which the AI could not
 * fix"). The records these rows became are moved to Deleted, exactly like a delete in the Candidates tab (restorable
 * there), and the rows' issues are closed with a note, so they leave "Needs review" and the sheet's flagged count
 * drops. Only rows of this sheet's latest upload that still have an open issue are touched. A row whose record was
 * deleted earlier is closed too, so trying again after a failure finishes the job instead of leaving it stuck.
 */
export async function discardRows(
  client: SupabaseClient,
  args: { orgId: string; userId: string; sheetId: string; rowNumbers: number[] },
): Promise<AiFixDiscardResponse> {
  const sheet = await getSheet(client, args.orgId, args.sheetId);
  if (sheet.deleted_at) throw new CandidateActionError(409, "This sheet is deleted. Restore it first.");
  const { data, error } = await client
    .from("candidate_sheet_rows")
    .select("row_number, issues, skipped, application_id")
    .eq("sheet_id", sheet.id)
    .eq("upload_no", sheet.upload_count)
    .in("row_number", args.rowNumbers);
  if (error) {
    console.error("[candidates] ai-fix: load rows to delete", error);
    throw new CandidateActionError(500, "Couldn't load the rows. Please try again.");
  }
  const open = ((data ?? []) as { row_number: number; issues: string[]; skipped: boolean; application_id: string | null }[]).filter(
    (r) => !r.skipped && r.application_id && r.issues.some((issue) => !isFixedNote(issue)),
  );
  if (!open.length) return { deleted: 0, closed: 0, flaggedCount: sheet.flagged_count };

  const deleted = await deleteRecords(client, args.orgId, args.userId, open.map((r) => r.application_id as string));
  const resolved = await client.rpc("candidate_resolve_row_issues", { p_sheet_id: sheet.id, p_row_numbers: open.map((r) => r.row_number), p_note: DISCARD_NOTE });
  if (resolved.error) rpcFail("close the deleted rows", resolved.error);
  console.info(`[candidates] view issues: ${deleted} records deleted, ${open.length} rows closed, sheet ${sheet.id}, by ${args.userId}`);
  return { deleted, closed: open.length, flaggedCount: Number(resolved.data) };
}
