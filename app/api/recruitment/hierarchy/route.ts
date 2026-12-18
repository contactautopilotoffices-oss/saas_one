import { NextResponse } from "next/server";

import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { loadRecruitmentConfig, mayConfigureRaisers, resolveApprovalRoute, saveHierarchy } from "@/backend/lib/candidates/requisitions";

import { actorFor, errorResponse, rateLimited, readJson, requireOrgMember, UUID } from "../_lib/auth";
import { employeeDepartment, employeeMasterHierarchy, formHierarchy } from "../_lib/people";

export const runtime = "nodejs";

/*
 * The company hierarchy for the hiring request form (owner 2026-11-24, from the 23 Nov HR meeting: "role title and
 * department will be dropdowns following the company hierarchy; new designations go through Others"). Kept in the Tech
 * dashboard's HR Configs tab by the Tech team and admins (the same people who set the department heads). Empty, the form
 * uses the employee master: the departments and designations of the active employee profiles.
 */

/** Query: orgId. { departments, canConfigure, employeeMaster, formDepartments }: the saved list, the employee master to start
 * from, and the department names every form offers (the saved list, else the employee master), for the position form. */
export async function GET(request: Request) {
  const auth = await requireOrgMember(new URL(request.url).searchParams.get("orgId"));
  if (auth.error) return auth.error;
  try {
    const [config, canConfigure] = await Promise.all([loadRecruitmentConfig(auth.admin, auth.orgId), mayConfigureRaisers(auth.admin, auth.user.id, auth.orgId)]);
    const employee = new URL(request.url).searchParams.get("employee");
    if (employee) {
      if (!canConfigure && !auth.access.seesAll) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      if (!UUID.test(employee)) return NextResponse.json({ error: "Choose a linked employee account." }, { status: 400 });
      const member = await auth.admin.from("organization_memberships").select("user_id").eq("organization_id", auth.orgId).eq("user_id", employee).eq("is_active", true).limit(1);
      if (member.error) throw member.error;
      if (!member.data?.length) return NextResponse.json({ error: "This employee needs an active organization account." }, { status: 404 });
      const department = await employeeDepartment(auth.admin, auth.orgId, employee);
      if (!department) return NextResponse.json({ error: "Set the employee’s department to preview their route." }, { status: 409 });
      return NextResponse.json(await resolveApprovalRoute(auth.admin, auth.orgId, employee, department, config));
    }
    const employeeMaster = canConfigure ? await employeeMasterHierarchy(auth.admin, auth.orgId).catch((error) => { console.error("[recruitment] employee master hierarchy failed", error); return []; }) : [];
    const formDepartments = (await formHierarchy(auth.admin, auth.orgId, config)).departments.map((d) => d.department);
    return NextResponse.json({ departments: config.hierarchy, canConfigure, employeeMaster, formDepartments });
  } catch (error) {
    return errorResponse(error, "Couldn't load the departments and designations");
  }
}

/** Set it: { orgId, departments: [{ department, designations: string[] }] }. An empty list goes back to the employee master. */
export async function PATCH(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireOrgMember(body.orgId);
  if (auth.error) return auth.error;
  if (!(await mayConfigureRaisers(auth.admin, auth.user.id, auth.orgId))) {
    return NextResponse.json({ error: "Only the Tech team or an admin can change the departments and designations." }, { status: 403 });
  }
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    return NextResponse.json({ departments: await saveHierarchy(auth.admin, auth.orgId, { departments: body.departments }, await actorFor(auth.admin, auth.user)) });
  } catch (error) {
    return errorResponse(error, "Couldn't save the departments and designations");
  }
}
