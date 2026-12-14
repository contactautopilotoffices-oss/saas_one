import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { isMissingTableError } from '@/backend/lib/crm/abmClient';
import {
    resolveBand,
    estimateCredits,
    CREDIT_ASSUMPTIONS,
    OUTREACH_BANDS,
    MAX_CSV_ROWS,
    CUSTOM_MAX,
    normaliseCsvRows,
    type CsvLead,
} from '@/frontend/lib/crm/abmOutreach';
import { sanitizeIcp, defaultIcp } from '@/frontend/lib/crm/abmIcp';

/**
 * ABM campaign requests — what the "Launch ABM campaign" form reads and writes.
 *
 * GET  serves everything the form needs in one call: the property dropdown, the
 *      outreach bands, and this org's recent requests.
 * POST saves a request as a DRAFT with its ICP. It does NOT source leads and
 *      does NOT start messaging anyone, and it cannot be run until a second
 *      CRM admin approves it; see the note on POST.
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
            // Explicit columns, NOT select('*'): csv_leads holds up to 500
            // parsed rows per request, so '*' dragged megabytes of JSON into
            // every page load of the ABM tracker.
            .select(
                'id, campaign_name, target_property_name, target_area, outreach_band, ' +
                'outreach_min, outreach_max, estimated_credits, status, status_detail, ' +
                'requested_at, started_at, completed_at, result, lead_source, ' +
                'csv_filename, csv_row_count, intent, review_status, review_note'
            )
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
        if (isMissingTableError(reqRes.error)) {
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
 * WHAT THIS DOES: writes one row with status 'queued' and review_status
 * 'draft', holding the ICP. The draft then goes through review (see
 * campaigns/[id]) and only an approved one can be run.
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

    const leadSource = body.lead_source === 'csv' ? 'csv' : 'oppora';

    // Outreach band sizes an Oppora search. A CSV already has a fixed number of
    // rows, so the band is irrelevant there and is recorded from the row count.
    const band = resolveBand(String(body.outreach_band || ''), body.outreach_custom);
    if (leadSource === 'oppora' && !band) {
        const allowed = [...OUTREACH_BANDS.map((b) => b.value), 'custom'].join(', ');
        return NextResponse.json(
            {
                error: `outreach_band must be one of: ${allowed}`,
                detail: `For "custom", send outreach_custom as a whole number from 1 to ${CUSTOM_MAX}.`,
            },
            { status: 400 }
        );
    }

    // CSV path: validate the rows server-side with the same rules the browser
    // used, so a hand-crafted request cannot store junk.
    let csvLeads: CsvLead[] | null = null;
    let csvSkipped: { row: number; reason: string }[] = [];
    if (leadSource === 'csv') {
        const rows = Array.isArray(body.csv_rows) ? body.csv_rows : null;
        if (!rows || rows.length === 0) {
            return NextResponse.json(
                { error: 'Upload a CSV with at least one usable row' },
                { status: 400 }
            );
        }
        if (rows.length > MAX_CSV_ROWS) {
            return NextResponse.json(
                { error: `That file has ${rows.length} rows. The limit is ${MAX_CSV_ROWS}.` },
                { status: 400 }
            );
        }
        const parsed = normaliseCsvRows(rows as Record<string, unknown>[]);
        if (parsed.leads.length === 0) {
            return NextResponse.json(
                {
                    error: 'No usable rows in that CSV',
                    detail: 'Each row needs a name, a company, and at least one of phone, email or LinkedIn URL.',
                },
                { status: 400 }
            );
        }
        csvLeads = parsed.leads;
        csvSkipped = parsed.skipped;
    }

    // Size: the chosen band for Oppora, the usable row count for a CSV.
    const sizing = csvLeads
        ? { value: 'csv', min: csvLeads.length, max: csvLeads.length }
        : { value: band!.value, min: band!.min, max: band!.max };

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

    // A CSV costs no Oppora credits: nothing is discovered or enriched.
    // Emails are opt-in: they cost credits and the sequence never sends one.
    const fetchEmails = body.fetch_emails === true;
    const estimate = csvLeads ? null : estimateCredits(sizing.value, sizing.max, { emails: fetchEmails });

    const { data, error } = await supabaseAdmin
        .from('abm_campaign_requests')
        .insert({
            organization_id: access.organizationId,
            created_by: access.user.id,
            intent,
            lead_source: leadSource,
            csv_filename: csvLeads ? String(body.csv_filename || '').slice(0, 255) || null : null,
            csv_row_count: csvLeads ? csvLeads.length : null,
            csv_leads: csvLeads,
            campaign_name: campaignName,
            target_property_id: propertyId,
            target_property_name: propertyName,
            target_area: targetArea,
            outreach_band: sizing.value,
            outreach_min: sizing.min,
            outreach_max: sizing.max,
            estimated_credits: estimate?.credits ?? (csvLeads ? 0 : null),
            estimate_basis: csvLeads ? null : { ...CREDIT_ASSUMPTIONS, options: { fetch_emails: fetchEmails } },
            status: 'queued',
            // Every new campaign is a draft: it runs only after someone other
            // than its author has read the ICP and approved it.
            review_status: 'draft',
            icp: sanitizeIcp(body.icp ?? (csvLeads ? null : defaultIcp())),
        })
        // Same reason as the GET: never echo the csv_leads blob back.
        .select(
            'id, campaign_name, target_property_name, target_area, outreach_band, ' +
            'outreach_min, outreach_max, estimated_credits, status, requested_at, ' +
            'lead_source, csv_filename, csv_row_count, review_status'
        )
        .single();

    if (error) {
        if (isMissingTableError(error)) {
            return NextResponse.json(
                {
                    error: 'ABM campaign requests are not set up yet',
                    detail: 'Apply supabase/migrations/20261130000001_abm_campaign_requests.sql.',
                },
                { status: 503 }
            );
        }
        if (/review_status|icp/.test(error.message)) {
            return NextResponse.json(
                {
                    error: 'Campaign drafts are not set up yet',
                    detail: 'Apply supabase/migrations/20261209000003_abm_campaign_review.sql, then save the draft again.',
                },
                { status: 503 }
            );
        }
        console.error('[crm/abm/campaigns] insert failed:', error.message);
        return NextResponse.json({ error: 'Could not queue the campaign', detail: error.message }, { status: 502 });
    }

    return NextResponse.json(
        { request: data, draft: true, skipped_rows: csvSkipped },
        { status: 201 }
    );
}
