import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { getAbmClient, isMissingTableError } from '@/backend/lib/crm/abmClient';
import { linkedinKey } from '@/backend/lib/crm/abmLinkedinSequence';
import { phoneKey, type CsvLead } from '@/frontend/lib/crm/abmOutreach';

/**
 * One campaign run, in full.
 *
 * GET answers the question the list view cannot: who exactly was scraped or
 * uploaded, with every credential, and what has actually happened to each of
 * them since. The stored contacts are cross-checked against the live ABM
 * database by phone and LinkedIn URL, so "Imported into ABM" is read from
 * reality instead of sitting on "in progress" forever because nothing
 * reports back from Make.
 *
 * The same read reconciles the request's own status: a run stuck on
 * "sourcing" or "running" whose people are visibly in the ABM database is
 * marked completed, with the count in the detail.
 *
 * PATCH { action: 'requeue' } puts a failed run back in the queue so it can
 * be run again without retyping the campaign.
 */

interface LiveLead {
    id: string;
    phone: string | null;
    linkedin_url: string | null;
    first_name: string | null;
    company: string | null;
    stage: string | null;
    score: string | null;
    sequence_start: string | null;
    stopped_at: string | null;
    replied_at: string | null;
    reply_intent: string | null;
    called_at: string | null;
    li_connect_sent_at: string | null;
    wa_intro_sent_at: string | null;
    wa_followup_sent_at: string | null;
    wa_final_sent_at: string | null;
}

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;

    const access = await resolveCrmAccess(request, readOrgId(request));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'ABM is restricted to CRM admins' }, { status: 403 });
    }

    const { data: req, error } = await supabaseAdmin
        .from('abm_campaign_requests')
        .select('*')
        .eq('id', id)
        .eq('organization_id', access.organizationId)
        .maybeSingle();

    if (error) {
        if (isMissingTableError(error)) {
            return NextResponse.json({ error: 'ABM campaign requests are not set up yet' }, { status: 503 });
        }
        console.error('[crm/abm/campaign] read failed:', error.message);
        return NextResponse.json({ error: 'Could not read that run' }, { status: 502 });
    }
    if (!req) return NextResponse.json({ error: 'No such run' }, { status: 404 });

    // Who launched it.
    let ownerName: string | null = null;
    if (req.created_by) {
        const { data: u } = await supabaseAdmin.from('users').select('full_name').eq('id', req.created_by).maybeSingle();
        ownerName = (u as { full_name: string | null } | null)?.full_name ?? null;
    }

    // The live leads this campaign produced, for the per-contact truth.
    const abm = getAbmClient();
    const byPhone = new Map<string, LiveLead>();
    const byLinkedin = new Map<string, LiveLead>();
    let liveCount = 0;
    if (abm) {
        const { data: live } = await abm
            .from('abm_leads')
            .select('id, phone, linkedin_url, first_name, company, stage, score, sequence_start, stopped_at, replied_at, reply_intent, called_at, li_connect_sent_at, wa_intro_sent_at, wa_followup_sent_at, wa_final_sent_at')
            .eq('campaign', req.campaign_name)
            .limit(1000);
        for (const l of (live || []) as unknown as LiveLead[]) {
            liveCount++;
            const pk = phoneKey(l.phone);
            const lk = linkedinKey(l.linkedin_url);
            if (pk && !byPhone.has(pk)) byPhone.set(pk, l);
            if (lk && !byLinkedin.has(lk)) byLinkedin.set(lk, l);
        }
    }

    const stored: CsvLead[] = Array.isArray(req.csv_leads) ? req.csv_leads : [];
    const contacts = stored.map((c, i) => {
        const match = (phoneKey(c.phone) && byPhone.get(phoneKey(c.phone))) ||
            (linkedinKey(c.linkedin_url) && byLinkedin.get(linkedinKey(c.linkedin_url))) || null;
        return {
            n: i + 1,
            ...c,
            imported: Boolean(match),
            live: match
                ? {
                    id: match.id,
                    stage: match.stage,
                    score: match.score,
                    replied_at: match.replied_at,
                    reply_intent: match.replied_at ? match.reply_intent : null,
                    called_at: match.called_at,
                    stopped_at: match.stopped_at,
                    touches: {
                        li_invited: Boolean(match.li_connect_sent_at),
                        wa_intro: Boolean(match.wa_intro_sent_at),
                        wa_followup: Boolean(match.wa_followup_sent_at),
                        wa_final: Boolean(match.wa_final_sent_at),
                    },
                }
                : null,
        };
    });

    const imported = contacts.filter((c) => c.imported).length;
    const replied = contacts.filter((c) => c.live?.replied_at).length;
    const inSequence = contacts.filter((c) => c.live && !c.live.stopped_at && !c.live.replied_at).length;

    // Reconcile a status nothing ever closes: Make does not report back, so a
    // run whose people are visibly imported is, in fact, done sourcing.
    let status: string = req.status;
    let statusDetail: string | null = req.status_detail;
    if ((req.status === 'running' || req.status === 'sourcing') && imported > 0) {
        status = 'completed';
        statusDetail = `Imported ${imported} of ${contacts.length || imported} into ABM. ${req.status_detail || ''}`.trim().slice(0, 500);
        await supabaseAdmin
            .from('abm_campaign_requests')
            .update({ status, status_detail: statusDetail, completed_at: req.completed_at ?? new Date().toISOString() })
            .eq('id', req.id);
    }

    const rest = { ...(req as Record<string, unknown>) };
    delete rest.csv_leads; // the contacts carry them, shaped; no need to send the blob twice
    return NextResponse.json({
        request: { ...rest, status, status_detail: statusDetail, owner_name: ownerName },
        contacts,
        live: {
            configured: Boolean(abm),
            campaign_leads: liveCount,
            imported,
            in_sequence: inSequence,
            replied,
        },
    });
}

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as { action?: unknown } | null;

    const access = await resolveCrmAccess(request, readOrgId(request, body as Record<string, unknown> | undefined));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'ABM is restricted to CRM admins' }, { status: 403 });
    }
    if (body?.action !== 'requeue') {
        return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }

    // Only a failed run can be requeued: re-running a completed import would
    // spend credits to create duplicates, and a running one is not done.
    const { data: updated, error } = await supabaseAdmin
        .from('abm_campaign_requests')
        .update({ status: 'queued', status_detail: 'Requeued after a failure', started_at: null })
        .eq('id', id)
        .eq('organization_id', access.organizationId)
        .eq('status', 'failed')
        .select('id, status')
        .maybeSingle();

    if (error) {
        console.error('[crm/abm/campaign] requeue failed:', error.message);
        return NextResponse.json({ error: 'Could not requeue the run' }, { status: 502 });
    }
    if (!updated) {
        return NextResponse.json({ error: 'Only a failed run can be requeued' }, { status: 409 });
    }
    return NextResponse.json({ ok: true, status: 'queued' });
}
