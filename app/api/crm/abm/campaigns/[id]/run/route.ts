import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { isMissingTableError, getAbmClient } from '@/backend/lib/crm/abmClient';
import { discoverLeads, enrichPhones, enrichEmails } from '@/backend/lib/crm/opporaDiscovery';
import { sanitizeIcp, isReviewStatus, REVIEW_LABELS } from '@/frontend/lib/crm/abmIcp';
import { isOpporaConfigured } from '@/backend/lib/crm/opporaClient';
import { enrolInLinkedinSequence, type LinkedinEnrolment } from '@/backend/lib/crm/opporaLinkedin';
import type { CsvLead } from '@/frontend/lib/crm/abmOutreach';
import { loadAbmMessageSettings } from '@/backend/lib/crm/abmMessageSettings';
import { icebreakerFor } from '@/frontend/lib/crm/abmMessages';

/**
 * POST /api/crm/abm/campaigns/[id]/run — find or take the leads, import
 * them into ABM, and start the LinkedIn sequence.
 *
 * Intake calls abm_intake() on the ABM database directly. It used to POST
 * to a Make webhook, and that is how 25 paid-for leads vanished: on 1
 * December one bad payload errored the Make scenario, Make stopped working
 * its queue, and every later run was "accepted" by the webhook and then sat
 * there unprocessed while this route reported "Imported through Make". A
 * direct call either imports and says how many, or fails and says why.
 *
 * abm_intake de-duplicates by phone and LinkedIn and blocks anyone on the
 * Do Not Contact list, so running it twice over the same people is safe.
 * That is what lets a run stuck behind the old Make handoff be rescued: its
 * leads were stored before the handoff, so they are imported from storage,
 * nothing is scraped or charged again, and a LinkedIn sequence that was
 * already launched for them is not launched a second time.
 */

// Discovery, phone lookups and building a sequence are a dozen calls to a
// third party; the default time limit is too short for a large campaign.
export const maxDuration = 300;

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

    const abm = getAbmClient();
    if (!abm) {
        return NextResponse.json(
            {
                error: 'The ABM database is not connected',
                detail: 'Set ABM_SUPABASE_URL_ABM and ABM_SUPABASE_SERVICE_ROLE_KEY_ABM on this deployment.',
            },
            { status: 503 }
        );
    }

    // Read the request, scoped to this org so one org cannot run another's.
    const { data: req, error: readErr } = await supabaseAdmin
        .from('abm_campaign_requests')
        // '*' so this still reads before the review migration is applied;
        // csv_leads is the only large column and it is needed here anyway.
        .select('*')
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

    // The review gate. Running spends Oppora credits and contacts real
    // people, so a campaign runs only once someone other than its author has
    // approved its ICP. Requests from before the review migration have no
    // review_status column and default to approved there.
    if ('review_status' in req && req.review_status !== 'approved') {
        const rs: unknown = req.review_status;
        const label = isReviewStatus(rs) ? REVIEW_LABELS[rs] : String(rs);
        return NextResponse.json(
            {
                error: 'This campaign has not been approved yet',
                detail: `It is "${label}". Send the draft for review; a CRM admin other than its author has to approve it before it can run.`,
            },
            { status: 409 }
        );
    }

    // A run that went out through the old Make handoff can be stuck on
    // running or sourcing with nobody actually imported. It may be run again
    // ONLY from the leads it already stored, so a rescue never scrapes or
    // charges a second time.
    const storedLeads = Array.isArray(req.csv_leads) ? (req.csv_leads as CsvLead[]) : [];
    const stuck = (req.status === 'running' || req.status === 'sourcing') && storedLeads.length > 0;
    if (stuck) {
        const { count } = await abm
            .from('abm_leads')
            .select('id', { count: 'exact', head: true })
            .eq('campaign', req.campaign_name);
        if ((count ?? 0) > 0) {
            return NextResponse.json(
                { error: `That run is already ${req.status}`, detail: `${count} of its people are already in ABM.` },
                { status: 409 }
            );
        }
    } else if (req.status !== 'queued' && req.status !== 'failed') {
        return NextResponse.json(
            { error: `That request is already ${req.status}`, detail: 'Only a queued or failed request can be run.' },
            { status: 409 }
        );
    }

    // Where the leads come from. A CSV already carries them; an Oppora
    // request has to go and find them, which spends credits, so it happens
    // here on an explicit press rather than anywhere automatic.
    let leads: CsvLead[];
    let discovery: {
        found?: number;
        phones_found?: number;
        phones_pending?: number;
        emails_found?: number;
        creditsCharged?: number;
        creditsRemaining?: number;
    } | null = null;

    if (req.lead_source === 'csv') {
        leads = Array.isArray(req.csv_leads) ? (req.csv_leads as CsvLead[]) : [];
        if (leads.length === 0) {
            return NextResponse.json({ error: 'That request has no leads attached' }, { status: 409 });
        }
    } else if (Array.isArray(req.csv_leads) && (req.csv_leads as CsvLead[]).length > 0) {
        // A requeued run whose first attempt already paid for discovery: the
        // leads were stored at that moment precisely so a retry would not
        // charge Oppora a second time for the same people. Reuse them.
        leads = req.csv_leads as CsvLead[];
        await supabaseAdmin
            .from('abm_campaign_requests')
            .update({ status: 'sourcing', started_at: new Date().toISOString(), status_detail: `Reusing ${leads.length} leads already found and paid for` })
            .eq('id', req.id);
    } else {
        if (!isOpporaConfigured()) {
            return NextResponse.json(
                {
                    error: 'Oppora is not connected',
                    detail: 'OPPORA_API_KEY is not set on this deployment, so leads cannot be found. Generate a key at app.oppora.ai under Integrations, Oppora API.',
                },
                { status: 503 }
            );
        }

        await supabaseAdmin
            .from('abm_campaign_requests')
            .update({ status: 'sourcing', started_at: new Date().toISOString(), status_detail: 'Finding leads with Oppora' })
            .eq('id', req.id);

        const found = await discoverLeads({
            limit: req.outreach_max || 25,
            area: req.target_area,
            // The approved ICP decides the search. Older requests have none
            // and keep the old decision-makers-in-Mumbai search.
            icp: req.icp ? sanitizeIcp(req.icp) : null,
        });

        if (!found.ok || !found.leads) {
            await supabaseAdmin
                .from('abm_campaign_requests')
                .update({
                    status: 'failed',
                    status_detail: [found.error, found.detail].filter(Boolean).join(' — ').slice(0, 500),
                })
                .eq('id', req.id);
            return NextResponse.json({ error: found.error, detail: found.detail }, { status: 502 });
        }

        // Phones are what WhatsApp needs, and discovery does not return them.
        // Charged per reveal, so it is capped at what was asked for.
        const enriched = await enrichPhones(found.leads, found.leads.length);
        leads = enriched.leads;

        // Emails only when the launch form asked for them: charged per
        // address found, and the sequence never sends one.
        const basis = req.estimate_basis as { options?: { fetch_emails?: boolean } } | null;
        let emailsFound: number | undefined;
        if (basis?.options?.fetch_emails) {
            const withEmails = await enrichEmails(leads, leads.length);
            leads = withEmails.leads;
            emailsFound = withEmails.found;
        }

        discovery = {
            ...(emailsFound !== undefined ? { emails_found: emailsFound } : {}),
            phones_found: enriched.found,
            phones_pending: enriched.pending,
            found: found.found,
            creditsCharged: found.creditsCharged,
            creditsRemaining: found.creditsRemaining,
        };

        // Keep what was found, so a later Make failure does not lose paid-for
        // leads and force the search to be run, and charged, again.
        await supabaseAdmin
            .from('abm_campaign_requests')
            .update({ csv_leads: leads, csv_row_count: leads.length })
            .eq('id', req.id);
    }

    // Mark it in flight first. If intake succeeds and this process then dies,
    // the row still shows that something was started, which is safer than a
    // queued row that has in fact already been imported.
    await supabaseAdmin
        .from('abm_campaign_requests')
        .update({ status: 'sourcing', started_at: new Date().toISOString(), status_detail: 'Importing into ABM' })
        .eq('id', req.id);

    // The scenario reads campaign, target_office and leads_json. leads_json is
    // consumed as raw JSON by the HTTP module, so the array is sent serialised.
    // Default missing scores to WARM at the last moment before intake.
    // abm_intake coalesces a missing score to COLD, and every WhatsApp queue
    // view filters to HOT and WARM, so an unscored import would sit in the
    // database forever receiving nothing while the cadence reported success.
    // These people were deliberately uploaded or searched for, which is what
    // WARM means; a CSV can still say HOT or COLD per row.
    //
    // why_now is the icebreaker. It completes "{company} is ..." in the
    // WhatsApp introduction, so a lead without one would receive a sentence
    // ending "is ." A lead keeps its own if the CSV gave it one; otherwise it
    // gets the icebreaker this organization chose in the Messages section,
    // or the safe default.
    const messages = await loadAbmMessageSettings(access.organizationId);
    const scored = leads.map((l) => ({
        ...l,
        score: l.score || 'WARM',
        why_now: icebreakerFor(l.why_now, messages.icebreaker),
    }));

    const { data: intakeData, error: intakeErr } = await abm.rpc('abm_intake', {
        p_campaign: req.campaign_name,
        p_target_office: req.target_property_name || req.target_area || 'Andheri East',
        p_leads: scored,
    });

    if (intakeErr) {
        const detail = intakeErr.message.slice(0, 400);
        await supabaseAdmin
            .from('abm_campaign_requests')
            .update({ status: 'failed', status_detail: `Import into ABM failed: ${detail}`.slice(0, 500) })
            .eq('id', req.id);
        console.error('[crm/abm/run] abm_intake failed:', detail);
        return NextResponse.json({ error: 'Import into ABM failed', detail }, { status: 502 });
    }

    const intake = (intakeData || {}) as { inserted?: number; duplicates?: number; dnc_blocked?: number };
    const inserted = intake.inserted ?? 0;
    const intakeNote = `Imported ${inserted} of ${scored.length} into ABM` +
        (intake.duplicates ? `, ${intake.duplicates} already there` : '') +
        (intake.dnc_blocked ? `, ${intake.dnc_blocked} on Do Not Contact` : '');

    // The LinkedIn half of the cadence. Oppora runs it on its own timers, so
    // the leads are enrolled in a sequence there and it is launched now: the
    // connection request on day 1, a message once accepted, then the day 6
    // and day 8 follow-ups. This sends real invites from the LinkedIn account
    // connected in Oppora, which is why it sits behind this button.
    //
    // A failure here is reported, not fatal: intake has already succeeded and
    // WhatsApp will run regardless.
    let linkedin: LinkedinEnrolment | null = null;
    const previous = (req.result as { linkedin?: LinkedinEnrolment } | null)?.linkedin;
    if (isOpporaConfigured()) {
        // A run that already built its sequence resumes THAT sequence rather
        // than building a second one: a duplicate would send every person a
        // second connection request. Its old "ok" is not trusted either: one
        // run reported "launched for 25 people" while Oppora still had the
        // sequence in draft with nobody enrolled, so the state is read from
        // Oppora each time.
        linkedin = await enrolInLinkedinSequence({
            existing: previous?.sequence_id && previous?.list_id
                ? { sequence_id: previous.sequence_id, list_id: previous.list_id }
                : null,
            campaignName: req.campaign_name,
            area: req.target_property_name || req.target_area || null,
            leads: scored,
            overrides: messages.linkedin,
            icebreaker: messages.icebreaker,
        });
        if (!linkedin.ok) {
            console.error('[crm/abm/run] LinkedIn enrolment failed at', linkedin.step, linkedin.error, linkedin.detail || '');
        }
    } else {
        linkedin = { ok: false, step: 'connect', error: 'OPPORA_API_KEY is not set, so LinkedIn outreach was not started' };
    }

    const linkedinNote = linkedin.ok
        ? `LinkedIn sequence launched for ${linkedin.enrolled} ${linkedin.enrolled === 1 ? 'person' : 'people'}`
        : `LinkedIn not started: ${linkedin.error}`;

    const { data: updated } = await supabaseAdmin
        .from('abm_campaign_requests')
        .update({
            status: 'completed',
            completed_at: new Date().toISOString(),
            status_detail: `${intakeNote}. ${linkedinNote}`.slice(0, 500),
            result: {
                ...((req.result as Record<string, unknown> | null) ?? {}),
                intake,
                leads_sent: leads.length,
                ...(discovery ? { oppora: discovery } : {}),
                linkedin,
            },
        })
        .eq('id', req.id)
        .select('id, status, status_detail')
        .single();

    return NextResponse.json({
        ok: true,
        leads_sent: leads.length,
        imported: inserted,
        intake,
        discovery,
        linkedin,
        request: updated ?? null,
    });
}
