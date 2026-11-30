import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import {
    findBand,
    estimateCredits,
    CREDIT_ASSUMPTIONS,
    OUTREACH_BANDS,
} from '@/frontend/lib/crm/abmOutreach';

/**
 * ABM campaign requests — what the "Launch ABM campaign" form reads and writes.
 *
 * GET  serves everything the form needs in one call: the property dropdown, the
 *      outreach bands, and this org's recent requests.
 * POST records a request as 'queued'. It does NOT source leads and does NOT
 *      start messaging anyone; see the note on POST.
 *
 * Admin-only, matching /api/crm/abm: launching outbound spends credits and
 * contacts people on the company's behalf.
 */

const MAX_NAME = 120;
const MAX_INTENT = 500;

export async function GET(request: NextRequest) {
    const access = await resolveCrmAccess(request, readOrgId(request));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'ABM is restricted to CRM admins' }, { status: 403 });
    }

    const [propsRes, reqRes] = await Promise.all([
        // Same filter the CRM settings page uses for its property pickers.
        supabaseAdmin
            .from('properties')
            .select('id, name, code')
            .eq('organization_id', access.organizationId)
            .eq('is_active', true)
            .neq('status', 'crm_interest')
            .order('name'),
        supabaseAdmin
            .from('abm_campaign_requests')
            .select('*')
            .eq('organization_id', access.organizationId)
            .order('requested_at', { ascending: false })
            .limit(20),
    ]);

    if (propsRes.error) {
        console.error('[crm/abm/campaigns] property read failed:', propsRes.error.message);
    }

    // A missing table means the migration has not been applied yet. Say so
    // plainly instead of 500ing, so the form can explain itself.
    if (reqRes.error) {
        const missing = /relation .*abm_campaign_requests.* does not exist/i.test(reqRes.error.message);
        if (missing) {
            return NextResponse.json({
                ready: false,
                reason: 'The abm_campaign_requests table does not exist yet. Apply supabase/migrations/20261130000001_abm_campaign_requests.sql.',
                properties: propsRes.data || [],
                bands: OUTREACH_BANDS,
                requests: [],
            });
        }
        console.error('[crm/abm/campaigns] request read failed:', reqRes.error.message);
        return NextResponse.json(
            { error: 'Could not read campaign requests', detail: reqRes.error.message },
            { status: 502 }
        );
    }

    return NextResponse.json({
        ready: true,
        properties: propsRes.data || [],
        bands: OUTREACH_BANDS,
        requests: reqRes.data || [],
    });
}

/**
 * POST /api/crm/abm/campaigns
 *
 * Body: { intent?, campaign_name, target_property_id?, target_area?, outreach_band }
 *
 * WHAT THIS DOES: writes one row with status 'queued'.
 * WHAT IT DOES NOT DO: it does not call Oppora, does not spend credits, does
 * not run abm_intake(), and does not message anybody. Sourcing is a separate
 * step. A queued row is a request for that step, which is why the form says
 * "queue" rather than "send".
 */
export async function POST(request: NextRequest) {
    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });

    const access = await resolveCrmAccess(request, readOrgId(request, body));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'ABM is restricted to CRM admins' }, { status: 403 });
    }

    const campaignName = String(body.campaign_name || '').trim();
    if (!campaignName) {
        return NextResponse.json({ error: 'campaign_name is required' }, { status: 400 });
    }
    if (campaignName.length > MAX_NAME) {
        return NextResponse.json({ error: `campaign_name must be ${MAX_NAME} characters or fewer` }, { status: 400 });
    }

    const band = findBand(String(body.outreach_band || ''));
    if (!band) {
        return NextResponse.json(
            { error: `outreach_band must be one of: ${OUTREACH_BANDS.map((b) => b.value).join(', ')}` },
            { status: 400 }
        );
    }

    const intent = String(body.intent || '').trim().slice(0, MAX_INTENT) || null;
    const targetArea = String(body.target_area || '').trim() || null;

    // Resolve the property inside this org, so a foreign id cannot be attached,
    // and snapshot its name.
    let propertyId: string | null = null;
    let propertyName: string | null = null;
    if (body.target_property_id) {
        const { data: prop, error } = await supabaseAdmin
            .from('properties')
            .select('id, name')
            .eq('id', String(body.target_property_id))
            .eq('organization_id', access.organizationId)
            .maybeSingle();
        if (error) {
            console.error('[crm/abm/campaigns] property lookup failed:', error.message);
            return NextResponse.json({ error: 'Could not verify the property' }, { status: 502 });
        }
        if (!prop) {
            return NextResponse.json({ error: 'That property is not in your organization' }, { status: 400 });
        }
        propertyId = prop.id;
        propertyName = prop.name;
    }

    const estimate = estimateCredits(band.value);

    const { data, error } = await supabaseAdmin
        .from('abm_campaign_requests')
        .insert({
            organization_id: access.organizationId,
            created_by: access.user.id,
            intent,
            campaign_name: campaignName,
            target_property_id: propertyId,
            target_property_name: propertyName,
            target_area: targetArea,
            outreach_band: band.value,
            outreach_min: band.min,
            outreach_max: band.max,
            estimated_credits: estimate?.credits ?? null,
            estimate_basis: CREDIT_ASSUMPTIONS,
            status: 'queued',
        })
        .select()
        .single();

    if (error) {
        const missing = /relation .*abm_campaign_requests.* does not exist/i.test(error.message);
        if (missing) {
            return NextResponse.json(
                {
                    error: 'ABM campaign requests are not set up yet',
                    detail: 'Apply supabase/migrations/20261130000001_abm_campaign_requests.sql.',
                },
                { status: 503 }
            );
        }
        console.error('[crm/abm/campaigns] insert failed:', error.message);
        return NextResponse.json({ error: 'Could not queue the campaign', detail: error.message }, { status: 502 });
    }

    return NextResponse.json({ request: data, queued: true }, { status: 201 });
}
