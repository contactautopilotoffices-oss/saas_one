import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readFormSettings } from '@/backend/lib/candidates/request-form-data';
import { settingsSchema } from '@/backend/lib/candidates/request-form';
import { mayConfigureRaisers } from '@/backend/lib/candidates/requisitions';
import { requireOrgMember, readJson, errorResponse, rateLimited } from '../_lib/auth';
import { WRITE_RATE_LIMIT } from '@/backend/lib/candidates/config';

async function authorize(id: unknown) {
  const auth = await requireOrgMember(id);
  if (auth.error) return auth.error;
  return (await mayConfigureRaisers(auth.admin, auth.user.id, auth.orgId))
    ? auth
    : NextResponse.json({ error: 'Tech or organisation administrator access required.' }, { status: 403 });
}
export async function GET(req: Request) {
  const auth = await authorize(new URL(req.url).searchParams.get('orgId'));
  if (auth instanceof NextResponse) return auth;
  try {
    return NextResponse.json(await readFormSettings(auth.admin, auth.orgId), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (e) {
    return errorResponse(e, 'Could not load form settings.');
  }
}
export async function PATCH(req: Request) {
  const body = await readJson(req);
  if (body instanceof NextResponse) return body;
  const parsed = z
    .object({ orgId: z.uuid(), version: z.number().int().nonnegative(), settings: settingsSchema })
    .safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
  const { orgId, version, settings } = parsed.data;
  const auth = await authorize(orgId);
  if (auth instanceof NextResponse) return auth;
  const limited = rateLimited('write', auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  const { data, error } = await auth.admin.rpc('save_requisition_form_settings', {
    p_org: orgId,
    p_version: version,
    p_settings: settings,
  });
  if (error?.code === '40001') return NextResponse.json({ error: error.message }, { status: 409 });
  if (error) return errorResponse(error, 'Could not save form settings.');
  return NextResponse.json({ settings, version: data });
}
