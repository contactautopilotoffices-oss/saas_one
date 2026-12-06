import { departmentMayEdit, rolesOf } from '@/backend/lib/candidates/requisitions';
import { loadFormContext } from '@/backend/lib/candidates/request-form-data';
import { after, NextResponse } from "next/server";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { defaultNotifyDeps, requisitionNotifier } from "@/backend/lib/candidates/requisition-notify";
import {
  canDecide, canEndorse, confirmStillNeeded, endorseRequisition, getRequisition, hasEndorsed, maySee, requisitionJdPdf, submitRequisition, updateRequisition, withdrawRequisition,
} from "@/backend/lib/candidates/requisitions";
import type { RequisitionResponse } from "@/backend/lib/candidates/types";

import { actorFor, errorResponse, rateLimited, requireOrgMember, UUID } from "../../_lib/auth";
import { employeeDepartment, formHierarchy } from "../../_lib/people";
import { readRequisitionForm, readRequisitionJd } from "../_lib/form";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/** One request with its history and what the caller may do with it. Query: orgId. */
export async function GET(request: Request, { params }: Params) {
  const query = new URL(request.url).searchParams;
  const auth = await requireOrgMember(query.get("orgId"));
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  try {
    const { requisition, approvals } = await getRequisition(auth.admin, auth.orgId, id);
    const { config: _config, member: _member, ...access } = auth.access;
    void _config; void _member;
    const mine = requisition.raisedBy === auth.user.id;
    if (!maySee(requisition, { userId: auth.user.id, seesAll: access.seesAll, headOf: access.headOf }) && !canDecide(requisition, auth.user.id, access)) return notFound();
    if (query.get("jd") === "1") {
      const pdf = await requisitionJdPdf(auth.admin, auth.orgId, id);
      if (!pdf) return notFound();
      return new Response(Uint8Array.from(pdf).buffer, { headers: {
        "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="job-description.pdf"',
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      } });
    }
    const endorsed = access.headOf?.length ? await hasEndorsed(auth.admin, auth.orgId, requisition.id, auth.user.id) : false;
    const assigned = requisition.currentApproverId === auth.user.id && ['manager','hod'].includes(requisition.currentLevel ?? '');
    const departmentEditor = assigned && requisition.raisedBy && departmentMayEdit(requisition, auth.user.id, await rolesOf(auth.admin,auth.user.id,auth.orgId))
      ? {context:await loadFormContext(auth.admin,auth.orgId,requisition.raisedBy,requisition.department),hierarchy:await formHierarchy(auth.admin,auth.orgId,_config)} : undefined;
    const body: RequisitionResponse = {
      requisition, approvals, access, departmentEditor,
      canDecide: canDecide(requisition, auth.user.id, access),
      canEdit: access.canRaise === true && mine && (requisition.status === "draft" || (requisition.status === "sent_back" && !requisition.currentLevel)),
      canWithdraw: mine && ["draft", "submitted", "sent_back", "on_hold"].includes(requisition.status),
      // Owner 2026-11-21: the department head endorses; the raiser confirms a request on hold is still needed (spec A24).
      canEndorse: canEndorse(requisition, auth.user.id, access, endorsed),
      canConfirmNeeded: mine && requisition.status === "on_hold",
    };
    return NextResponse.json(body);
  } catch (error) {
    return errorResponse(error, "Couldn't load the hiring request");
  }
}

/**
 * Edit a draft or a request sent back ({ orgId, ...fields, submit?: true }), submit it ({ orgId, action: "submit" }),
 * or withdraw it ({ orgId, action: "withdraw", reason? }). The person who raised it only.
 * Owner 2026-11-21: { orgId, action: "still_needed", note? } (the raiser, while on hold) and { orgId, action: "endorse",
 * note? } (the head of the request's department). Each function checks who may.
 */
export async function PATCH(request: Request, { params }: Params) {
  const input = await readRequisitionForm(request);
  if (input instanceof NextResponse) return input;
  const body = input.fields;
  const auth = await requireOrgMember(body.orgId);
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return notFound();
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  const fields = { ...body };
  delete fields.orgId;
  try {
    const by = await actorFor(auth.admin, auth.user);
    // Owner 2026-11-24: a submitted role must come from the form's list (or "Others").
    const submitting = fields.action === "submit" || (fields.action === undefined && fields.submit === true);
    const notify = requisitionNotifier(auth.admin, auth.orgId, { ...defaultNotifyDeps(auth.orgId), deferDelivery: after });
    if (fields.action === "withdraw") return NextResponse.json({ requisition: await withdrawRequisition(auth.admin, auth.orgId, by, id, fields.reason, { notify }) });
    if (fields.action === "still_needed") return NextResponse.json({ requisition: await confirmStillNeeded(auth.admin, auth.orgId, by, id, fields.note, { notify }) });
    if (fields.action === "endorse") return NextResponse.json({ requisition: await endorseRequisition(auth.admin, auth.orgId, by, id, fields.note) });
    if(fields.action === 'department_edit'){
      const {requisition:r}=await getRequisition(auth.admin,auth.orgId,id);
      if(!r.raisedBy || !departmentMayEdit(r,by.id,await rolesOf(auth.admin,by.id,auth.orgId)))return notFound();
      const [formContext,hierarchy,jd]=await Promise.all([loadFormContext(auth.admin,auth.orgId,r.raisedBy,r.department),formHierarchy(auth.admin,auth.orgId,auth.access.config),readRequisitionJd(input.file)]);
      return NextResponse.json({requisition:await updateRequisition(auth.admin,auth.orgId,by,id,fields,{formContext,hierarchy,jd,requesterDepartment:r.department})});
    }
    if (!auth.access.canRaise) return NextResponse.json({ error: "Hiring request permission is required to edit or submit." }, { status: 403 });
    const [hierarchy, requesterDepartment, jd] = await Promise.all([
      submitting ? formHierarchy(auth.admin, auth.orgId, auth.access.config) : undefined,
      employeeDepartment(auth.admin, auth.orgId, auth.user.id),
      readRequisitionJd(input.file),
    ]);
    const formContext = await loadFormContext(auth.admin,auth.orgId,auth.user.id,requesterDepartment);
    const deps = { notify, hierarchy, requesterDepartment, jd, formContext };
    if (fields.action === "submit") return NextResponse.json({ requisition: await submitRequisition(auth.admin, auth.orgId, by, id, deps) });
    delete fields.action;
    return NextResponse.json({ requisition: await updateRequisition(auth.admin, auth.orgId, by, id, fields, deps) });
  } catch (error) {
    return errorResponse(error, "Couldn't save the hiring request");
  }
}
