import {dispatchAlerts} from '@/backend/lib/candidates/leadership';
import { NextResponse } from 'next/server';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { rankMatchBatch } from '@/backend/lib/candidates/request-matches';
import { deliverInterviewReports } from '@/backend/lib/candidates/interview-feedback';
import { defaultFlowDeps } from '@/backend/lib/candidates/hiring';
import { sendRecruitmentInbox } from '@/backend/lib/candidates/requisition-notify';
export const maxDuration = 120;
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== 'Bearer ' + process.env.CRON_SECRET)
    return new NextResponse(null, { status: 401 });
  const client = getCandidatesAdmin(),
    deadline = Date.now() + 50_000;
  const match = async () => {
    let batches = 0;
    while (Date.now() < deadline && (await rankMatchBatch(client))) batches++;
    return batches;
  };
  const [ranking, reminders, reports,alerts] = await Promise.allSettled([
    match(),
    dispatchAlerts(client,org=>defaultFlowDeps(org,new URL(request.url).origin),deadline),
    client.rpc('recruitment_notify_unanswered_applications').then(result => {
      if (result.error) throw result.error;
      return result.data;
    }),
    deliverInterviewReports(client, org => ({
      ...defaultFlowDeps(org,new URL(request.url).origin),
      notifyInApp: (users, note) => sendRecruitmentInbox(org, users, {
        title: note.title, message: note.message, deepLink: note.deepLink ?? '/'+org+'/hiring-requests',
      }, 'recruitment_update'),
    }), deadline),
  ]);
  const failed = [ranking, reminders, reports,alerts].filter(result => result.status === 'rejected');
  if (failed.length) console.error('[recruitment] scheduled jobs', failed);
  return NextResponse.json({
    batches: ranking.status === 'fulfilled' ? ranking.value : null,
    reminders: reminders.status === 'fulfilled' ? reminders.value : null,
  }, { status: failed.length ? 500 : 200 });
}
