import { NextResponse } from 'next/server';
import { z } from 'zod';
import { orgDirectory, saveOrgDirectory } from '../_lib/org-directory';
import { mayConfigureRaisers } from '@/backend/lib/candidates/requisitions';
import { ruleSchema } from '@/backend/lib/candidates/org-workflow';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';
import { requireOrgMember, readJson, errorResponse, rateLimited } from '../_lib/auth';

const changes = z
  .object({
    people: z
      .array(
        z
          .object({ id: z.uuid(), managerId: z.uuid().nullable().optional(), canRaise: z.boolean().optional() })
          .strict(),
      )
      .max(5000)
      .optional(),
    heads: z
      .array(z.object({ department: z.string().trim().min(1).max(80), userId: z.uuid() }))
      .max(500)
      .refine(
        (rows) => new Set(rows.map((r) => r.department.toLowerCase())).size === rows.length,
        'Choose one head per department.',
      )
      .optional(),
    rules: ruleSchema.optional(),
    hrReviewerIds: z
      .array(z.uuid())
      .max(5000)
      .refine((ids) => new Set(ids).size === ids.length, 'Choose each reviewer once.')
      .optional(),
  })
  .strict();
const payload = z.object({ orgId: z.uuid(), revision: z.string().regex(/^[a-f0-9]{32}$/), changes });

async function authorize(id: unknown) {
  const auth = await requireOrgMember(id);
  if (auth.error) return auth.error;
  if (!(await mayConfigureRaisers(auth.admin, auth.user.id, auth.orgId)))
    return NextResponse.json({ error: 'Tech or organisation administrator access required.' }, { status: 403 });
  return auth;
}

export async function GET(request: Request) {
  const auth = await authorize(new URL(request.url).searchParams.get('orgId'));
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json(await orgDirectory(auth.admin, auth.orgId), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return errorResponse(
      error,
      'Could not load the organisation. Check that the recruitment org migration is installed.',
    );
  }
}

export async function PATCH(request: Request) {
  const input = await readJson(request);
  if (input instanceof NextResponse) return input;
  const parsed = payload.safeParse(input);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const auth = await authorize(parsed.data.orgId);
  if (auth instanceof NextResponse) return auth;
  const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  try {
    return NextResponse.json(
      await saveOrgDirectory(auth.admin, auth.orgId, auth.user.id, parsed.data.revision, parsed.data.changes),
    );
  } catch (error) {
    return errorResponse(error, 'Could not save these changes.');
  }
}
