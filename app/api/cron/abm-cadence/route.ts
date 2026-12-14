import { NextRequest, NextResponse } from 'next/server';
import { getAbmClient, isMissingTableError, isMissingColumnError } from '@/backend/lib/crm/abmClient';
import { sendWhatsapp, isAisensyConfigured } from '@/backend/lib/crm/aisensy';
import { notifyAbmCallsDue, type CallForNotify } from '@/backend/lib/crm/abmCallNotify';
import { callStatus, sequenceDay } from '@/frontend/lib/crm/abmCadence';
import { icebreakerFor } from '@/frontend/lib/crm/abmMessages';

/**
 * GET /api/cron/abm-cadence — the 8-day WhatsApp cadence, hourly.
 *
 * This is Make scenario 7121711 reimplemented in the app. That scenario is
 * marked invalid by Make and cannot be switched on, because the account's
 * plan allows two scenarios and three are needed. Rather than make the whole
 * feature wait on a billing decision, the same work runs here, on the cron
 * infrastructure this app already uses for eight other jobs.
 *
 * The order is deliberate and matches the original: housekeeping first, so a
 * lead that should have been stopped is stopped before any branch can message
 * them.
 *
 * Running hourly is safe even though the touches are daily. The database
 * decides who is due, and abm_mark_sent stamps the lead, which drops it out
 * of that queue. It cannot double-send even if it runs sixty times a day.
 */

export const dynamic = 'force-dynamic';

interface DueLead {
    id: string;
    first_name: string | null;
    company: string | null;
    phone: string | null;
    campaign: string | null;
    why_now: string | null;
}

/**
 * The three WhatsApp touches, with the template each uses and the variables
 * that template expects, in order. Taken from the Make blueprint so the
 * messages are identical to what was approved in AiSensy.
 */
const TOUCHES = [
    {
        view: 'v_abm_due_wa_intro',
        touch: 'wa_intro',
        campaign: 'abm_intro_v1',
        // The third variable completes "{company} is ...". It must never be
        // empty: an empty one sends a sentence that ends "is ." to a real person.
        params: (l: DueLead) => [l.first_name || 'there', l.company || 'your company', icebreakerFor(l.why_now, null)],
    },
    {
        view: 'v_abm_due_wa_followup',
        touch: 'wa_followup',
        campaign: 'abm_followup_v1',
        params: (l: DueLead) => [l.first_name || 'there', l.company || 'your company'],
    },
    {
        view: 'v_abm_due_wa_final',
        touch: 'wa_final',
        campaign: 'abm_final_v1',
        params: (l: DueLead) => [l.first_name || 'there', l.company || 'your company'],
    },
] as const;

/** Never message more than this in one run, whatever the queues say. */
const MAX_PER_RUN = 50;

/**
 * Notify the campaign owner about every call that is owed right now: anyone
 * who replied, and HOT leads on day 4 or 5. Uses the same callStatus() the
 * tracker page uses, so the alert and the "Call now" flag cannot disagree.
 */
async function alertCallsDue(abm: NonNullable<ReturnType<typeof getAbmClient>>) {
    const { data, error } = await abm
        .from('abm_leads')
        .select('id, first_name, last_name, company, designation, phone, campaign, score, stage, sequence_start, replied_at, called_at, stopped_reason')
        .is('called_at', null)
        .not('phone', 'is', null)
        .or('replied_at.not.is.null,score.eq.HOT')
        .limit(500);
    if (error) return { due: 0, notified: 0, error: error.message };

    type Row = {
        id: string; first_name: string | null; last_name: string | null; company: string | null;
        designation: string | null; phone: string | null; campaign: string | null; score: string | null;
        stage: string | null; sequence_start: string | null; replied_at: string | null; called_at: string | null;
        stopped_reason: string | null;
    };

    const due: CallForNotify[] = [];
    for (const l of (data || []) as unknown as Row[]) {
        // Schema-test rows are not real prospects; nobody should be paged for them.
        if (/^(selftest|test)[_-]?/i.test(l.campaign || '')) continue;
        const status = callStatus({
            score: l.score, stage: l.stage, day: sequenceDay(l.sequence_start),
            has_phone: Boolean(l.phone), replied_at: l.replied_at, called_at: l.called_at,
            stopped_reason: l.stopped_reason,
        });
        if (status?.state !== 'due') continue;
        due.push({
            id: l.id, first_name: l.first_name, last_name: l.last_name, company: l.company,
            designation: l.designation, phone: l.phone, campaign: l.campaign,
            reason: status.reason, daysLeft: status.daysLeft,
        });
    }

    const out = await notifyAbmCallsDue(due);
    if (out.error) console.error('[cron/abm-cadence] call alerts failed:', out.error);
    return { due: due.length, ...out };
}

export async function GET(request: NextRequest) {
    const authHeader = request.headers.get('authorization');
    if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const abm = getAbmClient();
    if (!abm) return NextResponse.json({ ok: true, skipped: 'ABM is not configured on this deployment' });

    // Call alerts first, and independent of WhatsApp: a call is owed whether
    // or not AiSensy is configured, and it is the one step only a person can do.
    const calls = await alertCallsDue(abm);

    if (!isAisensyConfigured()) {
        return NextResponse.json({ ok: true, calls, skipped: 'AISENSY_API_KEY is not set, so nothing can be sent' });
    }

    const summary = {
        expired: 0,
        sent: 0,
        /** What AiSensy answered on the first accepted send of this run. */
        aisensy_said: null as string | null,
        failed: 0,
        skipped_no_phone: 0,
        by_touch: {} as Record<string, number>,
        errors: [] as string[],
    };

    // 1. Housekeeping first: close day 9+ and park them for 60 days.
    const expire = await abm.rpc('abm_expire_sequences');
    if (expire.error) {
        if (isMissingTableError(expire.error) || isMissingColumnError(expire.error)) {
            return NextResponse.json({ ok: true, skipped: 'ABM tables are not present yet' });
        }
        summary.errors.push(`expire: ${expire.error.message}`);
    } else {
        summary.expired = (expire.data as { expired?: number } | null)?.expired ?? 0;
    }

    let budget = MAX_PER_RUN;

    for (const t of TOUCHES) {
        if (budget <= 0) break;

        const { data, error } = await abm
            .from(t.view)
            .select('id, first_name, company, phone, campaign, why_now')
            .limit(budget);

        if (error) {
            summary.errors.push(`${t.view}: ${error.message}`);
            continue;
        }

        const due = (data || []) as unknown as DueLead[];
        summary.by_touch[t.touch] = 0;

        for (const lead of due) {
            if (budget <= 0) break;

            // The view already filters to sendable numbers, but a lead with no
            // phone must never be counted as messaged.
            if (!lead.phone) { summary.skipped_no_phone++; continue; }

            const sent = await sendWhatsapp({
                campaignName: t.campaign,
                destination: lead.phone,
                userName: lead.first_name || 'there',
                source: lead.campaign || 'abm',
                templateParams: t.params(lead).map((p) => String(p ?? '')),
            });

            if (!sent.ok) {
                summary.failed++;
                // One message per failing touch, not one per lead: a bad
                // template fails for everybody and would flood the response.
                const note = `${t.touch}: ${sent.error}${sent.detail ? ` — ${sent.detail}` : ''}`;
                if (!summary.errors.includes(note)) summary.errors.push(note);
                continue;
            }

            // Stamp it only after a successful send. Stamping first would
            // silently skip anyone whose message never went out.
            const mark = await abm.rpc('abm_mark_sent', { p_lead: lead.id, p_touch: t.touch });
            if (mark.error) {
                summary.errors.push(`mark_sent ${lead.id}: ${mark.error.message}`);
            }

            summary.sent++;
            summary.aisensy_said ??= sent.response ?? null;
            summary.by_touch[t.touch]++;
            budget--;
        }
    }

    return NextResponse.json({ ok: true, calls, ...summary });
}
