import { z } from 'zod';
import {
  actorFor,
  errorResponse,
  readJson,
  requireCandidateAccess,
  requirePositionOwner,
  UUID,
} from '../../../_lib/auth';
import { CandidateActionError } from '@/backend/lib/candidates/records';
type Params = { params: Promise<{ id: string }> };
const change = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('share'),
    agency: z.string().trim().min(1).max(120),
    email: z.email().max(250),
    jd: z.string().trim().min(1).max(20000),
  }),
  z.object({ action: z.literal('revoke'), grantId: z.uuid() }),
]);
export async function GET(request: Request, { params }: Params) {
  const auth = await requireCandidateAccess(new URL(request.url).searchParams.get('orgId'), 'hr');
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return Response.json({ error: 'Invalid position.' }, { status: 400 });
  const result = await auth.admin
    .from('recruitment_vendor_jobs')
    .select('id,email,agency,shared_jd,active')
    .eq('organization_id', auth.orgId)
    .eq('position_id', id)
    .order('agency');
  return result.error
    ? errorResponse(result.error, 'Could not load vendors.')
    : Response.json(result.data, { headers: { 'Cache-Control': 'private, no-store' } });
}
export async function POST(request: Request, { params }: Params) {
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const auth = await requireCandidateAccess(body.orgId, 'hr');
  if (auth.error) return auth.error;
  const { id } = await params;
  const input = change.safeParse(body);
  if (!UUID.test(id) || !input.success)
    return Response.json({ error: 'Check the agency, email and shared job description.' }, { status: 400 });
  try {
    await requirePositionOwner(auth, id);
    const actor = await actorFor(auth.admin, auth.user);
    const values = { updated_by: actor.id, updated_at: new Date().toISOString() };
    const v = input.data;
    if (v.action === 'revoke') {
      const result = await auth.admin
        .from('recruitment_vendor_jobs')
        .update({ ...values, active: false })
        .eq('id', v.grantId)
        .eq('organization_id', auth.orgId)
        .eq('position_id', id)
        .select('id')
        .single();
      if (result.error) throw result.error;
    } else {
      if (
        /\b(?:ctc|salary|compensation|budget(?: band)?)\b\s*[:=₹$]|\b\d+(?:\.\d+)?\s*(?:lpa|lakhs? per annum)\b|₹\s*\d/i.test(
          v.jd,
        )
      )
        throw new CandidateActionError(
          400,
          'Remove salary and budget figures from the vendor-facing JD before sharing.',
        );
      const pos = await auth.admin
        .from('candidate_positions')
        .select('status,database_searched_at')
        .eq('organization_id', auth.orgId)
        .eq('id', id)
        .is('deleted_at', null)
        .maybeSingle();
      if (pos.error) throw pos.error;
      if (pos.data?.status !== 'open' || !pos.data.database_searched_at)
        throw new CandidateActionError(
          409,
          'Open the role and search the candidate database before sharing it.',
        );
      const result = await auth.admin
        .from('recruitment_vendor_jobs')
        .upsert(
          {
            ...values,
            organization_id: auth.orgId,
            position_id: id,
            email: v.email.toLowerCase(),
            agency: v.agency,
            shared_jd: v.jd,
            active: true,
          },
          { onConflict: 'organization_id,position_id,email' },
        );
      if (result.error) throw result.error;
    }
    return Response.json({ ok: true });
  } catch (error) {
    return errorResponse(error, 'Could not update vendor access.');
  }
}
