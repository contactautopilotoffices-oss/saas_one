import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { getAbmClient, isMissingColumnError } from '@/backend/lib/crm/abmClient';
import { loadOrgCampaignNames } from '@/backend/lib/crm/abmCallNotify';
import { callOpporaTool, isOpporaConfigured, toolText } from '@/backend/lib/crm/opporaClient';
import { HOLD_PREFIX, leadHold, pausedDays, shiftDate } from '@/frontend/lib/crm/abmCadence';

/**
 * POST /api/crm/abm/leads/[id]/hold: pause, resume or stop one prospect.
 *
 * Body: { action: 'pause' | 'resume' | 'stop', reason?: string, also_linkedin?: boolean }
 *
 * The cadence already obeys abm_leads.stopped_at: every WhatsApp queue reads
 * abm_is_live(), which is false once it is set, and the call alerts skip a
 * held lead. So:
 *
 *   pause   sets stopped_at and stopped_reason "paused: <why> (by <name>)".
 *   resume  only from a pause: clears both and moves sequence_start forward
 *           by the days it sat paused, so it carries on from the same day
 *           instead of firing every missed touch at once.
 *   stop    sets stopped_reason "stopped: <why> (by <name>)". A reason is
 *           required. With also_linkedin, the person is added to Oppora's
 *           do-not-contact list, which is the only per-person LinkedIn
 *           stop Oppora offers (it can only be undone in the Oppora app).
 *
 * Pausing does not touch LinkedIn: Oppora has no per-person pause, only a
 * whole-campaign one. Oppora ends a person's LinkedIn steps itself when they
 * reply on LinkedIn.
 */

interface HoldLead {
    id: string;
    stage: string | null;
    sequence_start: string | null;
    stopped_at: string | null;
    stopped_reason: string | null;
    replied_at: string | null;
    linkedin_url: string | null;
    campaign?: string | null;
}

const COLUMNS = 'id, stage, sequence_start, stopped_at, stopped_reason, replied_at, linkedin_url';

export async function POST(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;

    const access = await resolveCrmAccess(request, readOrgId(request));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'ABM is restricted to CRM admins' }, { status: 403 });
    }

    const body = (await request.json().catch(() => null)) as { action?: unknown; reason?: unknown; also_linkedin?: unknown } | null;
    const action = body?.action;
    if (action !== 'pause' && action !== 'resume' && action !== 'stop') {
        return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    }
    const reason = typeof body?.reason === 'string' ? body.reason.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
    if (action === 'stop' && !reason) {
        return NextResponse.json({ error: 'Say why you are stopping this prospect' }, { status: 400 });
    }

    const abm = getAbmClient();
    if (!abm) {
        return NextResponse.json({ error: 'ABM is not connected on this deployment' }, { status: 503 });
    }

    // Confirm the lead is one this organization may touch, the same way the
    // "called" route does: by organization_id, or by campaign where the ABM
    // database predates that column.
    let found = await abm.from('abm_leads').select(COLUMNS).eq('id', id).eq('organization_id', access.organizationId).maybeSingle();
    if (found.error && isMissingColumnError(found.error)) {
        const mine = (await loadOrgCampaignNames(access.organizationId)).map((n) => n.toLowerCase());
        const byId = await abm.from('abm_leads').select(`${COLUMNS}, campaign`).eq('id', id).maybeSingle();
        const campaign = ((byId.data as { campaign?: string | null } | null)?.campaign || '').trim().toLowerCase();
        if (!byId.error && byId.data && !mine.includes(campaign)) {
            return NextResponse.json({ error: 'No such lead' }, { status: 404 });
        }
        found = byId;
    }
    if (found.error) {
        console.error('[crm/abm/hold] read failed:', found.error.message);
        return NextResponse.json({ error: 'Could not read that lead' }, { status: 502 });
    }
    if (!found.data) return NextResponse.json({ error: 'No such lead' }, { status: 404 });
    const lead = found.data as unknown as HoldLead;
    const hold = leadHold(lead);

    const refuse = (msg: string) => NextResponse.json({ error: msg }, { status: 409 });
    if (action === 'pause') {
        if (!lead.sequence_start) return refuse('This prospect has not started the sequence yet');
        if (hold === 'paused') return refuse('Already paused');
        if (hold) return refuse('The sequence has already ended for this prospect');
        if (['dnc', 'closed_won', 'closed_lost'].includes(lead.stage || '')) return refuse('This prospect is closed');
    }
    if (action === 'resume' && hold !== 'paused') return refuse('Only a paused prospect can be resumed');
    if (action === 'stop' && hold === 'stopped') return refuse('Already stopped');

    const { data: me } = await supabaseAdmin.from('users').select('full_name').eq('id', access.user.id).maybeSingle();
    const by = (me as { full_name?: string | null } | null)?.full_name || 'a team member';
    const now = new Date();

    let patch: Record<string, unknown>;
    if (action === 'resume') {
        const days = lead.stopped_at ? pausedDays(lead.stopped_at, now) : 0;
        patch = {
            stopped_at: null,
            stopped_reason: null,
            ...(lead.sequence_start && days > 0 ? { sequence_start: shiftDate(lead.sequence_start, days) } : {}),
        };
    } else {
        const prefix = action === 'pause' ? HOLD_PREFIX.paused : HOLD_PREFIX.stopped;
        patch = {
            // A stop on top of a pause keeps the original pause time.
            stopped_at: lead.stopped_at || now.toISOString(),
            stopped_reason: `${prefix}${reason || 'no reason given'} (by ${by})`.slice(0, 500),
        };
    }

    const { error } = await abm.from('abm_leads').update(patch).eq('id', id);
    if (error) {
        console.error('[crm/abm/hold] update failed:', error.message);
        return NextResponse.json({ error: 'Could not update the prospect' }, { status: 502 });
    }

    // LinkedIn, only on a stop the user asked to carry over. Reported as it
    // happened: the WhatsApp and call stop above stands either way.
    let linkedin: { done: boolean; note: string } | null = null;
    if (action === 'stop' && body?.also_linkedin === true) {
        if (!lead.linkedin_url) linkedin = { done: false, note: 'No LinkedIn profile on file' };
        else if (!isOpporaConfigured()) linkedin = { done: false, note: 'Oppora is not connected on this deployment' };
        else {
            const res = await callOpporaTool('add_dnc', { linkedin_url: lead.linkedin_url }, 20_000);
            linkedin = res.ok
                ? { done: true, note: toolText(res.data).slice(0, 200) || 'Added to Oppora\'s do-not-contact list' }
                : { done: false, note: res.error || 'Oppora did not accept it' };
            if (!res.ok) console.error('[crm/abm/hold] add_dnc failed:', res.error, res.detail || '');
        }
    }

    return NextResponse.json({ ok: true, id, action, patch, linkedin });
}
