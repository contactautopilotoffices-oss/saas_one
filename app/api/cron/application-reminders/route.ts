import { NextResponse } from 'next/server';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { defaultFlowDeps } from '@/backend/lib/candidates/hiring';
import { escapeReviewText } from '@/backend/lib/candidates/review-page';

export const maxDuration = 60;

export async function GET(request: Request) {
    if (!process.env.CRON_SECRET || request.headers.get('authorization') !== 'Bearer ' + process.env.CRON_SECRET)
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const client = getCandidatesAdmin();
    const deadline = Date.now() + 50_000;
    let sent = 0, failed = 0;
    while (Date.now() < deadline) {
        const jobs = await client.from('application_reminder_jobs').select('*').order('due_at').order('id').order('user_id').order('channel').limit(50);
        if (jobs.error) throw jobs.error;
        if (!jobs.data.length) break;
        for (const job of jobs.data) {
            if (Date.now() >= deadline) break;
            try {
                const claim = await client.rpc('claim_application_reminder', { p_link: job.id, p_user: job.user_id, p_channel: job.channel });
                if (claim.error) throw claim.error;
                if (!claim.data) continue;
                if (job.channel === 'email') {
                    const deps = defaultFlowDeps(job.organization_id);
                    const url = new URL('/' + job.organization_id + '/recruitment', deps.appUrl || request.url);
                    url.searchParams.set('applicationReminder', job.id);
                    await deps.sendEmail(job.email, 'Application overdue', '<p>' + escapeReviewText([job.full_name, job.position].filter(Boolean).join(' · ')) +
                        '</p><p><a href="' + escapeReviewText(url) + '">Open application follow-up</a></p>');
                    const done = await client.from('recruitment_followup_notices').update({ sent_at: new Date().toISOString() })
                        .eq('organization_id', job.organization_id).eq('notice_key', job.notice_key).eq('recipient_id', job.user_id).eq('claimed_at', claim.data);
                    if (done.error) throw done.error;
                }
                sent++;
            } catch (error) { failed++; console.error('Application reminder failed', error); }
        }
        if (failed || jobs.data.length < 50) break;
    }
    return NextResponse.json({ sent, failed }, { status: failed ? 500 : 200 });
}
