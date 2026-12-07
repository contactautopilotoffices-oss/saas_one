import { after, NextResponse } from 'next/server';
import { actorFor, errorResponse, readJson, requireCandidateAccess, UUID } from '@/app/api/candidates/_lib/auth';
import { matchOverview, rankMatchBatch, restartRequestMatches, sendRequestMatches } from '@/backend/lib/candidates/request-matches';
import { defaultCampaignSenders, processCampaign } from '@/backend/lib/candidates/outreach-campaigns';
type Params = { params: Promise<{ id: string }> };
export const maxDuration = 120;
const validChannel = (value: unknown) => value === 'whatsapp' || value === 'email' || value === 'both';
async function handle(request: Request, { params }: Params) {
  const query = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(query.get('orgId'), 'hr');
  if (auth.error) return auth.error;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'Invalid shortlist.' }, { status: 400 });
  try {
    if (request.method === 'POST') {
      // Earlier clients post an empty body to send only to new matches.
      const body = request.body ? await readJson(request) : { action: 'send' };
      if (body instanceof NextResponse) return body;
      const { action, candidateId, revision, channel = 'whatsapp' } = body;
      if ((action !== 'send' && action !== 'resend' && action !== 'rerun') ||
          (candidateId !== undefined && (typeof candidateId !== 'string' || !UUID.test(candidateId))) ||
          (revision != null && (typeof revision !== 'string' || !UUID.test(revision))) ||
          !validChannel(channel) || (action === 'resend' && !revision) || (action === 'rerun' && candidateId !== undefined))
        return NextResponse.json({ error: 'Invalid shortlist action.' }, { status: 400 });
      if (action === 'rerun') {
        await restartRequestMatches(auth.admin, auth.orgId, id, revision ?? null);
        after(async () => { await rankMatchBatch(auth.admin, id); });
        return NextResponse.json({ queued: true });
      }
      const campaign = await sendRequestMatches(auth.admin, auth.orgId, id, await actorFor(auth.admin, auth.user),
        { resend: action === 'resend', candidateId, revision, channel });
      after(async () => {
        await processCampaign(auth.admin, auth.orgId, campaign, defaultCampaignSenders(auth.admin, auth.orgId));
      });
      return NextResponse.json({ campaign });
    }
    const page = Number(query.get('page') || 0);
    if (!Number.isSafeInteger(page) || page < 0 || page > 1000000)
      return NextResponse.json({ error: 'Invalid page.' }, { status: 400 });
    const channel = query.get('channel') ?? 'whatsapp';
    if (!validChannel(channel)) return NextResponse.json({ error: 'Choose a delivery channel.' }, { status: 400 });
    const overview = await matchOverview(auth.admin, auth.orgId, id, page, channel);
    if (overview.open && overview.due) after(async () => { await rankMatchBatch(auth.admin,id); });
    return NextResponse.json(overview, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (e) {
    return errorResponse(e, 'Could not load candidate matches');
  }
}
export const GET = handle,
  POST = handle;
