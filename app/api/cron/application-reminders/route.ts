import { NextResponse } from 'next/server';
import { getCandidatesAdmin } from '@/backend/lib/candidates/access';
import { defaultFlowDeps } from '@/backend/lib/candidates/hiring';
import { loadRecruitmentConfig } from '@/backend/lib/candidates/requisitions';
import { APPLICATION_REMINDER_EMAIL, fillTemplate } from '@/backend/lib/candidates/outreach-settings';
import { escapeReviewText } from '@/backend/lib/candidates/review-page';

export const maxDuration = 60;

export async function GET(request: Request) {
    if (!process.env.CRON_SECRET || request.headers.get('authorization') !== 'Bearer ' + process.env.CRON_SECRET)
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const client = getCandidatesAdmin();
    const deadline = Date.now() + 50_000;
    const templates = new Map<string, typeof APPLICATION_REMINDER_EMAIL>();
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
                    let template = templates.get(job.organization_id);
                    if (!template) {
                        const { outreach } = await loadRecruitmentConfig(client, job.organization_id);
                        template = outreach.templates.find(t => t.id === APPLICATION_REMINDER_EMAIL.id) ?? APPLICATION_REMINDER_EMAIL;
                        templates.set(job.organization_id, template);
                    }
                    const values = { full_name: job.full_name, candidate_name: job.full_name, first_name: job.full_name.split(' ')[0], role: job.position || 'General application' };
                    const subject = fillTemplate(template.subject ?? APPLICATION_REMINDER_EMAIL.subject!, values);
                    const body = fillTemplate(template.body, values);
                    if (subject.gaps.length || body.gaps.length) throw new Error('Missing placeholder in the HR application reminder template');
                    await deps.sendEmail(job.email, subject.text, '<p style="white-space:pre-wrap">' + escapeReviewText(body.text) +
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
