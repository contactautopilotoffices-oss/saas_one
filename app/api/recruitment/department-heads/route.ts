import { NextResponse } from 'next/server';

import { z } from 'zod';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { mayConfigureRaisers } from '@/backend/lib/candidates/requisitions';

import { errorResponse, rateLimited, readJson, requireOrgMember } from '../_lib/auth';
import { eligibleEmployees, orgDirectory, saveOrgDirectory } from '../_lib/org-directory';
import { formHierarchy } from '../_lib/people';

export const runtime = 'nodejs';

/*
 * The department heads (owner 2026-11-21, "go ahead with all"; the spec's "Department head: see own department's
 * requisitions and status; endorse requisitions"). Set in the Tech dashboard's HR Configs tab, by the Tech team and
 * admins (the same people who pick who may raise requests). A head gets "Hiring requests" in their sidebar, sees the
 * requests raised for their department, and may endorse them; endorsing approves nothing.
 */

/** Query: orgId. { heads, canConfigure, people, departments }: the Task Manager's people and departments, for those who may set it. */
export async function GET(request: Request) {
  const auth = await requireOrgMember(new URL(request.url).searchParams.get('orgId'));
  if (auth.error) return auth.error;
  try {
    const canConfigure = await mayConfigureRaisers(auth.admin, auth.user.id, auth.orgId);
    if (!canConfigure)
      return NextResponse.json({
        heads: auth.access.config.departmentHeads,
        canConfigure,
        people: [],
        departments: [],
      });
    const [people, hierarchy] = await Promise.all([
      orgDirectory(auth.admin, auth.orgId).then(eligibleEmployees),
      // The same department list as the hiring request form (HR Configs hierarchy, else the employee master), so the
      // department chosen for a head always matches the department on requisitions and positions.
      formHierarchy(auth.admin, auth.orgId, auth.access.config),
    ]);
    const departments = hierarchy.departments.map((d) => d.department);
    return NextResponse.json({ heads: auth.access.config.departmentHeads, canConfigure, people, departments });
  } catch (error) {
    return errorResponse(error, "Couldn't load the department heads");
  }
}

/** Set them: { orgId, heads: [{ department, userId }] }. */
export async function PATCH(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireOrgMember(body.orgId);
  if (auth.error) return auth.error;
  if (!(await mayConfigureRaisers(auth.admin, auth.user.id, auth.orgId))) {
    return NextResponse.json(
      { error: 'Only the Tech team or an admin can change the department heads.' },
      { status: 403 },
    );
  }
  const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    const input = z
      .array(z.object({ department: z.string().trim().min(1).max(80), userId: z.uuid() }))
      .max(500)
      .refine(
        (rows) => new Set(rows.map((p) => p.department.toLowerCase())).size === rows.length,
        'Choose one head per department.',
      )
      .safeParse(body.heads);
    if (!input.success) return NextResponse.json({ error: input.error.issues[0].message }, { status: 400 });
    const snapshot = await orgDirectory(auth.admin, auth.orgId);
    const result = await saveOrgDirectory(auth.admin, auth.orgId, auth.user.id, snapshot.revision, {
      heads: input.data,
    });
    return NextResponse.json({ heads: result.heads });
  } catch (error) {
    return errorResponse(error, "Couldn't save the department heads");
  }
}
