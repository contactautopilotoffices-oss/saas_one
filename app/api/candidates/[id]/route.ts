import { after, NextResponse } from "next/server";

import { resolveCandidateAccess } from "@/backend/lib/candidates/access";
import { changeRecordWithHistory } from "@/backend/lib/candidates/actions";
import { audit } from "@/backend/lib/candidates/audit";
import { canUseCandidate, candidateConsent } from "@/backend/lib/candidates/candidate-consent";
import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { indexPending } from "@/backend/lib/candidates/indexing";
import { getFullRecord } from "@/backend/lib/candidates/filter-search";
import { deleteRecord, getRecord } from "@/backend/lib/candidates/records";
import { linkUnmatched } from "@/backend/lib/candidates/resume-text";
import { savedTrackerValues } from "@/backend/lib/candidates/trackers";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess, UUID } from "../_lib/auth";

export const runtime = "nodejs";
export const maxDuration = 60;

type Params = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

export async function GET(request: Request, { params }: Params) {
  const query = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(query.get("orgId"));
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  try {
    // With the resume fields and "has a resume" (owner 2026-11-11): the candidate's panel opens from any list.
    let recordId = id;
    if (query.get("by") === "candidate") {
      const { data, error } = await auth.admin.from("candidate_records").select("id").eq("organization_id", auth.orgId)
        .eq("candidate_id", id).is("deleted_at", null).eq("sheet_live", true).order("updated_at", { ascending: false }).order("id").limit(1).maybeSingle();
      if (error) throw error;
      if (!data) return notFound();
      recordId = data.id;
    }
    const record = await getFullRecord(auth.admin, auth.orgId, recordId);
    if (!canUseCandidate(await candidateConsent(auth.admin, auth.orgId, record.candidateId))) {
      record.email = null;
      record.phone = null;
    }
    record.trackerValues = await savedTrackerValues(auth.admin, auth.orgId, record.id, record.sheetId);
    return NextResponse.json({ record, canRemoveData: resolveCandidateAccess(auth.roles, "candidate_data") });
  } catch (error) {
    return errorResponse(error, "Couldn't load the candidate");
  }
}

/**
 * Edit a record. Person fields apply to every record of the same person. Owner 2026-11-15: `actionRemark` is the
 * reason for the change, kept in the candidate's history (required for the "Others" status).
 */
export async function PATCH(request: Request, { params }: Params) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId);
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;

  const fields = { ...body };
  delete fields.orgId;
  try {
    const by = await actorFor(auth.admin, auth.user);
    // Owner 2026-11-24 (product safety): a salary change is kept in the audit log, with what it was.
    const salary = "currentInhand" in fields || "expectedInhand" in fields;
    const before = salary ? await getRecord(auth.admin, auth.orgId, id) : null;
    await changeRecordWithHistory(auth.admin, auth.orgId, by, id, fields);
    // The saved record as the panel shows it (resume fields included), so an edit does not blank them on screen.
    const record = await getFullRecord(auth.admin, auth.orgId, id);
    record.trackerValues = await savedTrackerValues(auth.admin, auth.orgId, record.id, record.sheetId);
    if (before && (before.currentInhand !== record.currentInhand || before.expectedInhand !== record.expectedInhand)) {
      await audit(auth.admin, auth.orgId, by, { action: "ctc_edit", entityType: "record", entityId: id, before: { currentInhand: before.currentInhand, expectedInhand: before.expectedInhand }, after: { currentInhand: record.currentInhand, expectedInhand: record.expectedInhand }, detail: record.fullName });
    }
    after(() => indexPending(auth.admin, auth.orgId));
    // Phase 2: a changed email or phone may now match a stored resume.
    after(() => linkUnmatched(auth.admin, auth.orgId));
    return NextResponse.json({ record });
  } catch (error) {
    return errorResponse(error, "Couldn't save the changes");
  }
}

/** Soft-delete a record (restorable). */
export async function DELETE(request: Request, { params }: Params) {
  const auth = await requireCandidateAccess(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  try {
    await deleteRecord(auth.admin, auth.orgId, auth.user.id, id);
    await audit(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), { action: "delete", entityType: "record", entityId: id, detail: "Record moved to deleted" });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error, "Couldn't delete the record");
  }
}
