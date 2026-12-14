import { requireCandidateAccess, errorResponse, UUID } from '../../candidates/_lib/auth';
import { directorInbox } from '@/backend/lib/candidates/director';
import { offerForReview } from '@/backend/lib/candidates/hiring';

export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(q.get('orgId'), 'director');
  if (auth.error) return auth.error;
  const json = (value: unknown) =>
    Response.json(value, { headers: { 'Cache-Control': 'private, no-store' } });
  try {
    const days = Number(q.get('days') ?? 90);
    if (![30, 90, 180, 365].includes(days))
      return Response.json({ error: 'Choose a valid period.' }, { status: 400 });
    const pending = directorInbox(auth.admin, auth.orgId, auth.user.id);
    if (q.has('count')) return json({ count: (await pending).inbox.length });
    if (q.has('offer')) {
      const id = q.get('offer') ?? '';
      if (!UUID.test(id) || !(await pending).inbox.some((i) => i.kind === 'Offer' && i.id === id))
        return Response.json({ error: 'This offer is no longer assigned to you.' }, { status: 404 });
      const offer = await offerForReview(auth.admin, auth.orgId, id, auth.user.id);
      if (!offer.canDecide || offer.currentLevel !== 'director')
        return Response.json({ error: 'This approval has changed.' }, { status: 409 });
      return json({ offer: { ...offer, publicUrl: undefined } });
    }
    const [personal, summary] = await Promise.all([
      pending,
      auth.admin.rpc('recruitment_director_overview', { p_org: auth.orgId, p_days: days }),
    ]);
    if (summary.error) throw summary.error;
    return json({ ...summary.data, ...personal });
  } catch (error) {
    return errorResponse(error, 'Could not load the director dashboard.');
  }
}
