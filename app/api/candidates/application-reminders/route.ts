import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveCandidateAccess } from '@/backend/lib/candidates/access';
import { requireCandidateAccess, readJson, errorResponse, UUID } from '../_lib/auth';

const rule = z.object({
    enabled: z.boolean(), minutes: z.number().int().min(1).max(525600),
    recipients: z.array(z.enum(['recruiter', 'sender', 'team'])).min(1).max(3),
    channels: z.array(z.enum(['app', 'email'])).min(1).max(2),
});
const columns = 'id,full_name,phone,position,due_at,submitted_at';

export async function GET(request: Request) {
    const params = new URL(request.url).searchParams;
    const auth = await requireCandidateAccess(params.get('orgId'), 'hr');
    if (auth.error) return auth.error;
    const query = () => auth.admin.from('application_followups').select(columns).eq('organization_id', auth.orgId);
    try {
        const id = params.get('id');
        if (id) {
            if (!UUID.test(id)) return NextResponse.json({ error: 'Invalid application.' }, { status: 400 });
            const item = await query().eq('id', id).maybeSingle();
            if (item.error) throw item.error;
            return NextResponse.json({ item: item.data });
        }
        const page = Number(params.get('page') || 0);
        if (!Number.isSafeInteger(page) || page < 0 || page > 1000000) return NextResponse.json({ error: 'Invalid page.' }, { status: 400 });
        const [pending, settings, history, totals] = await Promise.all([
            query()
                .is('submitted_at', null).lte('due_at', new Date().toISOString()).order('due_at').order('id').range(page * 5, page * 5 + 4),
            auth.admin.from('application_reminder_rules').select('enabled,minutes,recipients,channels').eq('organization_id', auth.orgId).maybeSingle(),
            auth.admin.from('application_reminder_history').select('id,full_name,position,submitted_at,notified_at').eq('organization_id', auth.orgId)
                .order('notified_at', { ascending: false }).limit(10),
            auth.admin.from('application_followup_totals').select('overdue,waiting,submitted').eq('organization_id', auth.orgId).maybeSingle(),
        ]);
        for (const result of [pending, settings, history, totals]) if (result.error) throw result.error;
        return NextResponse.json({
            items: pending.data, total: totals.data?.overdue ?? 0, waiting: totals.data?.waiting ?? 0, submitted: totals.data?.submitted ?? 0, history: history.data, canConfigure: resolveCandidateAccess(auth.roles, 'configure'),
            rule: settings.data ?? { enabled: true, minutes: 180, recipients: ['recruiter'], channels: ['app'] }
        });
    } catch (error) { return errorResponse(error, 'Could not load application follow-up.'); }
}

export async function PUT(request: Request) {
    const body = await readJson(request);
    if (body instanceof NextResponse) return body;
    const auth = await requireCandidateAccess(body.orgId, 'configure');
    if (auth.error) return auth.error;
    const parsed = rule.safeParse(body.rule);
    if (!parsed.success) return NextResponse.json({ error: 'Choose a valid time limit, recipient and channel.' }, { status: 400 });
    const value = parsed.data;
    const result = await auth.admin.from('application_reminder_rules').upsert({
        organization_id: auth.orgId, ...value,
        recipients: [...new Set(value.recipients)], channels: [...new Set(value.channels)]
    }, { onConflict: 'organization_id' });
    if (result.error) return errorResponse(result.error, 'Could not save reminder settings.');
    return NextResponse.json({ ok: true });
}
