import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { isMissingTableError } from '@/backend/lib/crm/abmClient';
import { runScenario, abmIntakeScenarioId, isMakeConfigured } from '@/backend/lib/crm/makeClient';

/**
 * POST /api/crm/abm/campaigns/[id]/run — hand a queued request to Make.
 *
 * This is the step that was missing: the form wrote a row and nothing ever
 * told Make about it, so "queued" stayed queued forever and the scenario's
 * history stayed empty.
 *
 * Runs Make scenario "ABM - Intake leads from Claude", which calls
 * abm_intake() on the ABM database. That de-duplicates, blocks anyone on the
 * DNC list, and starts each lead's 8-day clock.
 *
 * CSV requests only. An Oppora request has no leads attached: discovering
 * them is a separate step this app does not perform, and firing intake with
 * an empty list would mark the request done having imported nobody.
 */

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

    if (!isMakeConfigured()) {
        return NextResponse.json(
            {
                error: 'Make is not connected',
                detail: 'MAKE_API_TOKEN is not set on this deployment, so nothing can be handed to the intake scenario.',
            },
            { status: 503 }
        );
    }

    // Read the request, scoped to this org so one org cannot run another's.
    const { data: req, error: readErr } = await supabaseAdmin
        .from('abm_campaign_requests')
        .select('id, campaign_name, target_property_name, target_area, lead_source, csv_leads, status')
        .eq('id', id)
        .eq('organization_id', access.organizationId)
        .maybeSingle();

    if (readErr) {
        if (isMissingTableError(readErr)) {
            return NextResponse.json(
                { error: 'ABM campaign requests are not set up yet', detail: 'Apply the abm_campaign_requests migration.' },
                { status: 503 }
            );
        }
        console.error('[crm/abm/run] read failed:', readErr.message);
        return NextResponse.json({ error: 'Could not read that request' }, { status: 502 });
    }
    if (!req) return NextResponse.json({ error: 'No such campaign request' }, { status: 404 });

    if (req.status !== 'queued') {
        return NextResponse.json(
            { error: `That request is already ${req.status}`, detail: 'Only a queued request can be run.' },
            { status: 409 }
        );
    }

    if (req.lead_source !== 'csv') {
        return NextResponse.json(
            {
                error: 'Only CSV requests can be run from here',
                detail:
                    'An Oppora request has no leads attached yet. Finding them is a separate step, so there is nothing for the intake scenario to import.',
            },
            { status: 409 }
        );
    }

    const leads = Array.isArray(req.csv_leads) ? req.csv_leads : [];
    if (leads.length === 0) {
        return NextResponse.json(
            { error: 'That request has no leads attached' },
            { status: 409 }
        );
    }

    // Mark it in flight first. If Make accepts the run and this process then
    // dies, the row still shows that something was started, which is safer
    // than a queued row that has in fact already been imported.
    await supabaseAdmin
        .from('abm_campaign_requests')
        .update({ status: 'sourcing', started_at: new Date().toISOString(), status_detail: 'Handed to Make' })
        .eq('id', req.id);

    // The scenario's input interface: campaign, target_office, leads_json.
    // leads_json is declared as text, so the array is sent serialised.
    const result = await runScenario(abmIntakeScenarioId(), {
        campaign: req.campaign_name,
        target_office: req.target_property_name || req.target_area || 'Andheri East',
        leads_json: JSON.stringify(leads),
    });

    if (!result.ok) {
        await supabaseAdmin
            .from('abm_campaign_requests')
            .update({
                status: 'failed',
                status_detail: [result.error, result.detail].filter(Boolean).join(' — ').slice(0, 500),
            })
            .eq('id', req.id);
        return NextResponse.json(
            { error: result.error, detail: result.detail },
            { status: result.status && result.status >= 400 && result.status < 500 ? 400 : 502 }
        );
    }

    const { data: updated } = await supabaseAdmin
        .from('abm_campaign_requests')
        .update({
            status: 'running',
            status_detail: result.executionId ? `Make execution ${result.executionId}` : 'Queued in Make',
            result: { make_execution_id: result.executionId ?? null, leads_sent: leads.length },
        })
        .eq('id', req.id)
        .select('id, status, status_detail')
        .single();

    return NextResponse.json({
        ok: true,
        leads_sent: leads.length,
        execution_id: result.executionId ?? null,
        request: updated ?? null,
    });
}
