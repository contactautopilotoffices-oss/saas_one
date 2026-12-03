import { NextResponse } from "next/server";

import { UPLOAD_RATE_LIMIT } from "@/backend/lib/candidates/config";
import {trackerFetch} from '@/backend/lib/candidates/source-resumes';
import {mapIngestionColumns} from '@/backend/lib/candidates/ingestion-ai';
import { previewTracker } from "@/backend/lib/candidates/trackers";

import { errorResponse, rateLimited, readJson, requireCandidateAccess } from "../../_lib/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Read a share link before connecting it: { orgId, url, tab?, headerRow? } -> its tabs, and the chosen tab's columns
 * with the app's guess for each, a few rows, and each column's values (to match statuses to stages). Saves nothing.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  // It downloads a file from Google or Microsoft: limited like an upload.
  const limited = rateLimited("upload", auth.user.id, UPLOAD_RATE_LIMIT);
  if (limited) return limited;
  try {
    const preview=await previewTracker({url:body.url,tab:body.tab,headerRow:body.headerRow},await trackerFetch(auth.admin,auth.orgId));
    try{const ai=await mapIngestionColumns(preview.headers.filter(h=>!preview.guess[h]),preview.examples);Object.assign(preview.guess,ai);}catch{/* Existing matching and original custom fields stay available. */}
    return NextResponse.json({preview});
  } catch (error) {
    return errorResponse(error, "Couldn't read the sheet");
  }
}
