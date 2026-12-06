import { NextResponse } from 'next/server';

import { z } from 'zod';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { mayConfigureRaisers } from '@/backend/lib/candidates/requisitions';

import { errorResponse, rateLimited, readJson, requireOrgMember } from '../_lib/auth';
import { eligibleEmployees, orgDirectory, saveOrgDirectory } from '../_lib/org-directory';

export const runtime = 'nodejs';

/*
 * Who may raise a hiring request (owner 2026-11-20: "make it configurable somewhere in the tech login on who can have
 * that option in their sidebars"). Set in the Tech dashboard's HR Configs tab, by the Tech team and admins (requisitions.ts, mayConfigureRaisers). Those picked get "Hiring requests" in their sidebar.
 */

/** Query: orgId. { raisers, canConfigure, roles, people }: the roles and people to pick from, for those who may set it. */
export async function GET(request: Request) {
  const auth = await requireOrgMember(new URL(request.url).searchParams.get('orgId'));
  if (auth.error) return auth.error;
  try {
    const canConfigure = await mayConfigureRaisers(auth.admin, auth.user.id, auth.orgId);
    if (!canConfigure)
      return NextResponse.json({
        raisers: { roles: [], userIds: auth.access.config.raisers.userIds },
        canConfigure,
        roles: [],
        people: [],
      });
    const roles: string[] = [],
      people = eligibleEmployees(await orgDirectory(auth.admin, auth.orgId));
    return NextResponse.json({
      raisers: { roles: [], userIds: auth.access.config.raisers.userIds },
      canConfigure,
      roles,
      people,
    });
  } catch (error) {
    return errorResponse(error, "Couldn't load who can raise hiring requests");
  }
}

/** Set it: { orgId, roles: string[], userIds: string[] }. */
export async function PATCH(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireOrgMember(body.orgId);
  if (auth.error) return auth.error;
  if (!(await mayConfigureRaisers(auth.admin, auth.user.id, auth.orgId))) {
    return NextResponse.json(
      { error: 'Only the Tech team or an admin can change who raises hiring requests.' },
      { status: 403 },
    );
  }
  const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    const input = z
      .object({
        roles: z.array(z.string()).length(0, 'Grant Hiring Requests to individual employees.'),
        userIds: z.array(z.uuid()).max(5000),
      })
      .safeParse(body);
    if (!input.success) return NextResponse.json({ error: input.error.issues[0].message }, { status: 400 });
    const snapshot = await orgDirectory(auth.admin, auth.orgId);
    const people = eligibleEmployees(snapshot),
      eligible = new Set(people.map((p) => p.id));
    const previous = new Set(snapshot.grants),
      wanted = new Set(input.data.userIds);
    if (input.data.userIds.some((id) => !previous.has(id) && !eligible.has(id)))
      return NextResponse.json({ error: 'Select an active employee in this organisation.' }, { status: 400 });
    const edits = snapshot.people.flatMap((p) =>
      p.user_id && previous.has(p.user_id) !== wanted.has(p.user_id)
        ? [{ id: p.id, canRaise: wanted.has(p.user_id) }]
        : [],
    );
    const result = await saveOrgDirectory(auth.admin, auth.orgId, auth.user.id, snapshot.revision, {
      people: edits,
    });
    return NextResponse.json({ raisers: { roles: [], userIds: result.grants } });
  } catch (error) {
    return errorResponse(error, "Couldn't save who can raise hiring requests");
  }
}
