import { after, NextResponse } from 'next/server';
import { actorFor, errorResponse, requireOrgMember, UUID } from '../../../_lib/auth';
import { resolveCandidateAccess } from '@/backend/lib/candidates/access';
import { matchOverview, sendRequestMatches } from '@/backend/lib/candidates/request-matches';
import { defaultCampaignSenders, processCampaign } from '@/backend/lib/candidates/outreach-campaigns';
type Params = { params: Promise<{ id: string }> };
async function handle(request: Request, { params }: Params) {
  const query = new URL(request.url).searchParams;
  const auth = await requireOrgMember(query.get('orgId'));
  if (auth.error) return auth.error;
  if (!resolveCandidateAccess(auth.roles, 'candidate_data'))
    return NextResponse.json({ error: 'HR access is required.' }, { status: 403 });
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  try {
    if (request.method === 'POST') {
      const campaign = await sendRequestMatches(auth.admin, auth.orgId, id, await actorFor(auth.admin, auth.user));
      after(async () => {
        await processCampaign(auth.admin, auth.orgId, campaign, defaultCampaignSenders(auth.admin, auth.orgId));
      });
      return NextResponse.json({ campaign });
    }
    const page = Number(query.get('page') || 0);
    if (!Number.isSafeInteger(page) || page < 0 || page > 1000000)
      return NextResponse.json({ error: 'Invalid page.' }, { status: 400 });
    return NextResponse.json(await matchOverview(auth.admin, auth.orgId, id, page), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (e) {
    return errorResponse(e, 'Could not load candidate matches');
  }
}
export const GET = handle,
  POST = handle;
