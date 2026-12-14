import { NextResponse } from 'next/server';
import { requireOrgMember, errorResponse, UUID } from '../_lib/auth';
import { resolveCandidateAccess } from '@/backend/lib/candidates/access';
import { interviewFeedback } from '@/backend/lib/candidates/interview-feedback';

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const auth = await requireOrgMember(query.get('orgId'));
  if (auth.error) return auth.error;
  const card = query.get('card'), interview = query.get('interview'),
    page = Number(query.get('page') || 0);
  if ((card && !UUID.test(card)) || (interview && !UUID.test(interview)) || !Number.isSafeInteger(page) || page < 0)
    return NextResponse.json({ error: 'Invalid interview.' }, { status: 400 });
  try {
    let records = auth.admin
      .rpc('recruitment_hiring_interviews', {
        p_org: auth.orgId,
        p_user: auth.user.id,
        p_hr: resolveCandidateAccess(auth.roles, 'candidate_data') || auth.roles.orgRoles.includes('director'),
        p_card: card,
      });
    if (interview) records = records.eq('interview_id', interview);
    const list = await records.range(page * 100, page * 100 + 99);
    if (list.error) throw list.error;
    if ((card || interview) && !list.data?.length) return NextResponse.json({ error: 'Interview unavailable.' }, { status: 404 });
    const r = list.data?.[0];
    const panel = card && r.status === 'done' && r.submitted_at ? await auth.admin.rpc('recruitment_hiring_interviews', {
      p_org: auth.orgId, p_user: auth.user.id, p_hr: resolveCandidateAccess(auth.roles, 'candidate_data') || auth.roles.orgRoles.includes('director'),
      p_card: null,
    }).eq('interview_id', r.interview_id) : { data: [], error: null };
    if (panel.error) throw panel.error;
    const job = card && r.position_id ? await auth.admin.from('candidate_positions').select('jd_text,summary').eq('organization_id', auth.orgId).eq('id', r.position_id).maybeSingle() : { data: null, error: null };
    if (job.error) throw job.error;
    const data = card
      ? { ...await interviewFeedback(auth.admin, auth.orgId, r.candidate_id, r.interview_id, !!r.submitted_at), panel: panel.data, jd: job.data?.jd_text || job.data?.summary || null }
      : { interviews: list.data ?? [] };
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (e) {
    return errorResponse(e, 'Could not load interview history');
  }
}
