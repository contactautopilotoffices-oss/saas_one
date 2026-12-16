import { after, NextResponse } from "next/server";

import { MAX_UPLOAD_BYTES, SUPPORTED_SHEET_EXTENSIONS, UPLOAD_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { autoFixSheet } from "@/backend/lib/candidates/ai-fix";
import { findLiveSheetByName, importSheet } from "@/backend/lib/candidates/import";
import { indexPending } from "@/backend/lib/candidates/indexing";
import { loadRecruitmentConfig } from "@/backend/lib/candidates/requisitions";
import { reviewSheet } from "@/backend/lib/candidates/import-review";
import { linkUnmatched, sheetCandidatesWithResume } from "@/backend/lib/candidates/resume-text";
import { getSheetSummary, listSheets } from "@/backend/lib/candidates/sheets";
import { type ImportSummary, type UploadConflict, type UploadMode, type UploadSource } from "@/backend/lib/candidates/types";

import { actorFor, errorResponse, rateLimited, requireCandidateAccess } from "../_lib/auth";

export const runtime = "nodejs";
// Import runs in the request; the embeddings run afterwards, bounded by the same limit.
// Owner 2026-12-15: approving a big sheet (many rows matched to existing candidates) can run past a minute.
export const maxDuration = 300;

/** Sheets: live ones, or deleted ones with ?deleted=1. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"));
  if (auth.error) return auth.error;
  try {
    return NextResponse.json(await listSheets(auth.admin, auth.orgId, params.get("deleted") === "1"));
  } catch (error) {
    return errorResponse(error, "Couldn't load the sheets");
  }
}

const MODES: readonly UploadMode[] = ["new", "replace", "merge"];

/**
 * Upload a sheet (multipart: orgId, file, optional mode). If a live sheet has the same file name and no mode (or
 * "new") is sent, replies 409 with the clash so the portal can ask "Replace or Merge?" and resend with that mode.
 */
export async function POST(request: Request) {
  // Refuse an oversized body before reading it into memory (the multipart wrapper adds a little over the file size).
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES + 64 * 1024) {
    return NextResponse.json({ error: `File is too large. The limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` }, { status: 413 });
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected a multipart form upload" }, { status: 400 });
  }
  const auth = await requireCandidateAccess(form.get("orgId"));
  if (auth.error) return auth.error;
  const limited = rateLimited("upload", auth.user.id, UPLOAD_RATE_LIMIT);
  if (limited) return limited;

  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: "Choose a non-empty file to upload" }, { status: 400 });
  }
  const lower = file.name.toLowerCase();
  if (!SUPPORTED_SHEET_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return NextResponse.json({ error: `Unsupported file type. Use ${SUPPORTED_SHEET_EXTENSIONS.join(", ")}.` }, { status: 415 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: `File is too large. The limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` }, { status: 413 });
  }
  const modeField = form.get("mode");
  const mode: UploadMode | null = typeof modeField === "string" && modeField ? (modeField as UploadMode) : null;
  if (mode && !MODES.includes(mode)) return NextResponse.json({ error: "mode must be new, replace or merge" }, { status: 400 });

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const existing = await findLiveSheetByName(auth.admin, auth.orgId, file.name);
    if (existing && (!mode || mode === "new")) {
      const summary = await getSheetSummary(auth.admin, auth.orgId, existing.id);
      const body: UploadConflict = {
        conflict: { sheetId: existing.id, name: existing.name, liveRecordCount: summary.liveRecordCount, uploadedAt: existing.updated_at },
      };
      return NextResponse.json(body, { status: 409 });
    }

    // Owner 2026-11-16: where the sheet came from (optional): a vendor, a job portal, the team's own search.
    const sourceKind = form.get("sourceKind");
    const sourceName = form.get("sourceName");
    if (typeof sourceKind === "string" && sourceKind && !Object.hasOwn((await loadRecruitmentConfig(auth.admin, auth.orgId)).outreach.sources, sourceKind)) {
      return NextResponse.json({ error: "Choose a configured source category." }, { status: 400 });
    }
    const source: UploadSource | null = typeof sourceKind === "string" && !!sourceKind
      ? { kind: sourceKind, name: typeof sourceName === "string" && sourceName.trim() ? sourceName.trim().slice(0, 120) : null }
      : null;
    let mapping:unknown={};
    try { mapping=JSON.parse(String(form.get('mapping')??'{}')); } catch { return NextResponse.json({error:'Invalid column mapping.'},{status:400}); }
    let corrections:unknown={};try{corrections=JSON.parse(String(form.get('corrections')??'{}'));}catch{return NextResponse.json({error:'Invalid row corrections.'},{status:400});}
    // Owner 2026-12-15: role names chosen in the preview (per role in the sheet, or one role for every row).
    let roles:unknown={};try{roles=JSON.parse(String(form.get('roles')??'{}'));}catch{return NextResponse.json({error:'Invalid role names.'},{status:400});}
    const roleForAll=typeof form.get('roleForAll')==='string'?String(form.get('roleForAll')):null;
    // Owner 2026-12-15: columns cut in two ("Company / Designation"), as the preview showed them.
    let splits:unknown={};try{splits=JSON.parse(String(form.get('splits')??'{}'));}catch{return NextResponse.json({error:'Invalid column splits.'},{status:400});}
    const review=await reviewSheet(auth.admin,{orgId:auth.orgId,userId:auth.user.id,bytes,fileName:file.name,mapping,corrections,roles,roleForAll,splits,headerRow:form.get('headerRow')??0,options:{mode:mode??'new',source,existingId:existing?.id??null,existingUpdatedAt:existing?.updated_at??null},reviewId:typeof form.get('reviewId')==='string'?String(form.get('reviewId')):null});
    if(review.preview) return NextResponse.json({preview:review.preview});
    const parsed=review.parsed;
    const actor = await actorFor(auth.admin, auth.user);
    let result;
    try { result = await importSheet(auth.admin, {
      orgId: auth.orgId,
      userId: auth.user.id,
      userEmail: auth.user.email ?? null,
      userName: actor.name,
      fileName: file.name,
      parsed,
      mode: mode ?? "new",
      existing,
      source,
      expectedPlanHash:review.planHash,
    }); } catch(error) {
      await auth.admin.from('candidate_import_reviews').update({status:'failed'}).eq('id',review.reviewId).eq('organization_id',auth.orgId);
      throw error;
    }
    const saved=await auth.admin.from('candidate_import_reviews').update({status:'applied'}).eq('id',review.reviewId).eq('organization_id',auth.orgId);
    if(saved.error) console.error('[candidates] import review completion',saved.error);
    const { sheetId, ...counts } = result;
    after(() => indexPending(auth.admin, auth.orgId));
    // Owner 2026-12-16: the AI fixes the flagged rows on its own once the reply is sent; what it cannot fix stays in View issues.
    after(() => autoFixSheet(auth.admin, { orgId: auth.orgId, userId: auth.user.id, sheetId }));
    // Phase 2: stored resumes whose email or phone matches a new row are linked now, so the summary can say how many
    // of the sheet's candidates have one. Quick (database only); never fails the import.
    await linkUnmatched(auth.admin, auth.orgId);
    const candidatesWithResume = await sheetCandidatesWithResume(auth.admin, auth.orgId, sheetId);
    const summary: ImportSummary = { ...counts, candidatesWithResume, sheet: await getSheetSummary(auth.admin, auth.orgId, sheetId) };
    return NextResponse.json({ ...summary, warnings: parsed.warnings }, { status: 201 });
  } catch (error) {
    return errorResponse(error, "Couldn't import the sheet");
  }
}
