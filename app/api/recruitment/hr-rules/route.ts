import { NextResponse } from 'next/server';
import { z } from 'zod';
import { mayConfigureRaisers } from '@/backend/lib/candidates/requisitions';
import { CANDIDATE_ACCESS_ROLES, WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { departmentKey, hrEvents, loadHrRules } from '@/backend/lib/candidates/hr-routing';
import { requireOrgMember, readJson, errorResponse, rateLimited } from '../_lib/auth';
import { orgDirectory, eligibleEmployees } from '../_lib/org-directory';

const ids = z
  .array(z.uuid())
  .max(100)
  .refine((v) => new Set(v).size === v.length);
const body = z.object({
  orgId: z.uuid(),
  revision: z.number().int().nonnegative(),
  routes: z.record(z.string().min(1).max(80), z.object({ approvers: ids, overrides: ids })),
  muted: z.record(z.uuid(), z.array(z.string().refine((k) => Object.hasOwn(hrEvents, k))).max(100)),
});
async function handle(request: Request) {
  const input = request.method === 'PATCH' ? await readJson(request) : null;
  if (input instanceof NextResponse) return input;
  const auth = await requireOrgMember(input?.orgId ?? new URL(request.url).searchParams.get('orgId'));
  if (auth.error) return auth.error;
  const { orgId, admin } = auth;
  try {
    if (!(await mayConfigureRaisers(admin, auth.user.id, orgId)))
      return NextResponse.json({ error: 'Tech access required.' }, { status: 403 });
    const [org, roles] = await Promise.all([
      orgDirectory(admin, orgId),
      admin.rpc('recruitment_internal_roles', { p_org: orgId, p_user: null }),
    ]);
    if (roles.error) throw roles.error;
    const staff = new Map<string, string>();
    for (const r of roles.data)
      if ([...CANDIDATE_ACCESS_ROLES, 'hr_executive', 'hr_admin'].includes(r.role)) staff.set(r.user_id, r.role);
    const users = await admin
      .from('users')
      .select('id,full_name')
      .in('id', [...staff.keys()])
      .is('deleted_at', null);
    if (users.error) throw users.error;
    const hr = users.data.map((u) => ({
      id: u.id,
      name: u.full_name,
      role: staff.get(u.id),
      designation: org.people.find((p) => p.user_id === u.id)?.designation,
    }));
    if (input) {
      const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
      if (limited) return limited;
      const result = body.safeParse(input);
      if (!result.success) return NextResponse.json({ error: 'Check the notification choices.' }, { status: 400 });
      const { routes, muted, revision } = result.data;
      const people = eligibleEmployees(org);
      if (
        Object.entries(routes).some(
          ([d, v]) =>
            !people.some((p) => departmentKey(p.department) === d) ||
            [...v.approvers, ...v.overrides].some((id) => !people.some((p) => p.id === id)),
        ) ||
        Object.keys(muted).some((id) => !staff.has(id))
      )
        return NextResponse.json({ error: 'Select active employees and departments.' }, { status: 400 });
      const table = admin.from('recruitment_hr_rules');
      const values = { routes, muted, revision: revision + 1 };
      const saved = await (
        revision
          ? table.update(values).eq('organization_id', orgId).eq('revision', revision)
          : table.insert({ ...values, organization_id: orgId })
      )
        .select('revision')
        .maybeSingle();
      if (saved.error && saved.error.code !== '23505') throw saved.error;
      if (!saved.data) return NextResponse.json({ error: 'Settings changed. Reload before saving.' }, { status: 409 });
    }
    return NextResponse.json(
      { hr, ...(await loadHrRules(admin, orgId)) },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (e) {
    return errorResponse(e, 'Could not load HR notification rules.');
  }
}
export { handle as GET, handle as PATCH };
