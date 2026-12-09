import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { getAbmClient, isMissingTableError } from '@/backend/lib/crm/abmClient';
import { linkedinKey, parseSequenceRecipients, type SequenceRecipient } from '@/backend/lib/crm/abmLinkedinSequence';
import { callOpporaTool, isOpporaConfigured, toolText } from '@/backend/lib/crm/opporaClient';
import { prospectPlan, holdNote, type PlanLead } from '@/frontend/lib/crm/abmCadence';
import { phoneKey, type CsvLead } from '@/frontend/lib/crm/abmOutreach';
import {
    sanitizeIcp, icpBlocked, checkIcp, reviewTransition, canEditDraft, isReviewStatus,
    type ReviewAction, type ReviewStatus,
} from '@/frontend/lib/crm/abmIcp';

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
 *
 * PATCH { action: 'save_draft', icp, intent, campaign_name, target_area }
 *       edits a draft (or one sent back with changes).
 * PATCH { action: 'submit' | 'approve' | 'request_changes' | 'reopen', note? }
 *       moves it through review; the rules live in reviewTransition().
 */

interface LiveLead extends PlanLead {
    id: string;
    first_name: string | null;
    company: string | null;
    reply_intent: string | null;
    li_connect_sent_at: string | null;
}

/**
 * Each person's LinkedIn record from Oppora, keyed by profile URL. Best
 * effort: if Oppora is slow or down the page still loads, and the LinkedIn
 * steps say the status is not available rather than guessing.
 */
async function linkedinRecords(sequenceId: number | null): Promise<{ map: Map<string, SequenceRecipient>; error: string | null }> {
    const map = new Map<string, SequenceRecipient>();
    if (!sequenceId) return { map, error: null };
    if (!isOpporaConfigured()) return { map, error: 'Oppora is not connected on this deployment' };
    const res = await callOpporaTool('get_sequence_recipients', { campaign_id: sequenceId, limit: 100 }, 20_000);
    if (!res.ok) return { map, error: res.error || 'Could not read LinkedIn progress from Oppora' };
    for (const r of parseSequenceRecipients(toolText(res.data))) {
        const k = linkedinKey(r.linkedin_url);
        if (k && !map.has(k)) map.set(k, r);
    }
    return { map, error: null };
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

    // Who launched it, sent it for review and reviewed it.
    const people = [req.created_by, req.submitted_by, req.reviewed_by].filter(Boolean) as string[];
    const names = new Map<string, string | null>();
    if (people.length) {
        const { data: us } = await supabaseAdmin.from('users').select('id, full_name').in('id', [...new Set(people)]);
        for (const u of (us || []) as { id: string; full_name: string | null }[]) names.set(u.id, u.full_name);
    }
    const ownerName = req.created_by ? names.get(req.created_by) ?? null : null;
    const reviewStatus: ReviewStatus = isReviewStatus(req.review_status) ? req.review_status : 'approved';
    const review = {
        status: reviewStatus,
        submitted_by_name: req.submitted_by ? names.get(req.submitted_by) ?? null : null,
        reviewed_by_name: req.reviewed_by ? names.get(req.reviewed_by) ?? null : null,
        is_author: req.created_by === access.user.id,
        // Whether the person looking can approve it: an admin who did not write it.
        can_review: reviewStatus === 'in_review' && access.isAdmin && req.created_by !== access.user.id,
        checks: req.icp ? checkIcp(sanitizeIcp(req.icp)) : [],
    };

    // The live leads this campaign produced, for the per-contact truth.
    const abm = getAbmClient();
    const byPhone = new Map<string, LiveLead>();
    const byLinkedin = new Map<string, LiveLead>();
    let liveCount = 0;
    if (abm) {
        const { data: live } = await abm
            .from('abm_leads')
            .select('id, phone, linkedin_url, first_name, company, stage, score, sequence_start, stopped_at, stopped_reason, replied_at, reply_channel, reply_intent, called_at, call_outcome, li_connect_sent_at, wa_intro_sent_at, wa_followup_sent_at, wa_final_sent_at')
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

    const sequenceId = Number((req.result as { linkedin?: { sequence_id?: number } } | null)?.linkedin?.sequence_id) || null;
    const li = await linkedinRecords(sequenceId);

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
                    plan: (() => {
                        const rec = li.map.get(linkedinKey(match.linkedin_url || c.linkedin_url)) || null;
                        return prospectPlan(match, rec
                            ? { actions: rec.actions, connection: rec.connection, current_step: rec.current_step, next_action_at: rec.next_action_at, status: rec.status, stopped_reason: rec.stopped_reason }
                            : null);
                    })(),
                    hold_note: match.stopped_at ? holdNote(match.stopped_reason) : null,
                    linkedin_replied: li.map.get(linkedinKey(match.linkedin_url || c.linkedin_url))?.has_replied ?? false,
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
        request: { ...rest, status, status_detail: statusDetail, owner_name: ownerName, review_status: reviewStatus },
        review,
        contacts,
        live: {
            configured: Boolean(abm),
            campaign_leads: liveCount,
            imported,
            in_sequence: inSequence,
            replied,
            linkedin_sequence_id: sequenceId,
            linkedin_error: li.error,
        },
    });
}

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

    const access = await resolveCrmAccess(request, readOrgId(request, body ?? undefined));
    if (isCrmAccessError(access)) return access;
    if (!access.isAdmin) {
        return NextResponse.json({ error: 'ABM is restricted to CRM admins' }, { status: 403 });
    }
    const action = body?.action;
    if (action === 'save_draft') return saveDraft(id, access.organizationId, body!);
    if (action === 'submit' || action === 'approve' || action === 'request_changes' || action === 'reopen') {
        return review(id, access.organizationId, access.user.id, access.isAdmin, action, body!);
    }
    if (action !== 'requeue') {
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

async function readForReview(id: string, orgId: string) {
    return supabaseAdmin
        .from('abm_campaign_requests')
        .select('id, created_by, review_status, status, started_at, icp')
        .eq('id', id)
        .eq('organization_id', orgId)
        .maybeSingle();
}

/** Edit a draft's ICP and brief. Locked while it is with a reviewer or approved. */
async function saveDraft(id: string, orgId: string, body: Record<string, unknown>) {
    const { data: row, error } = await readForReview(id, orgId);
    if (error) return NextResponse.json({ error: 'Could not read that draft', detail: error.message }, { status: 502 });
    if (!row) return NextResponse.json({ error: 'No such campaign' }, { status: 404 });
    const current = isReviewStatus(row.review_status) ? row.review_status : 'approved';
    if (!canEditDraft(current)) {
        return NextResponse.json(
            { error: 'This draft is locked', detail: 'It is with a reviewer or already approved. Take it back to draft first.' },
            { status: 409 }
        );
    }

    const patch: Record<string, unknown> = {};
    if (body.icp !== undefined) patch.icp = sanitizeIcp(body.icp);
    if (typeof body.intent === 'string') patch.intent = body.intent.trim().slice(0, 500) || null;
    if (typeof body.campaign_name === 'string' && body.campaign_name.trim()) {
        patch.campaign_name = body.campaign_name.trim().slice(0, 120);
    }
    if (typeof body.target_area === 'string') patch.target_area = body.target_area.trim() || null;

    const { error: upErr } = await supabaseAdmin
        .from('abm_campaign_requests').update(patch).eq('id', id).eq('organization_id', orgId);
    if (upErr) return NextResponse.json({ error: 'Could not save the draft', detail: upErr.message }, { status: 502 });
    return NextResponse.json({ ok: true, review_status: current });
}

async function review(
    id: string, orgId: string, userId: string, isAdmin: boolean,
    action: ReviewAction, body: Record<string, unknown>
) {
    const { data: row, error } = await readForReview(id, orgId);
    if (error) return NextResponse.json({ error: 'Could not read that draft', detail: error.message }, { status: 502 });
    if (!row) return NextResponse.json({ error: 'No such campaign' }, { status: 404 });

    const current = isReviewStatus(row.review_status) ? row.review_status : 'approved';
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) : '';
    const step = reviewTransition(current, action, {
        isAuthor: row.created_by === userId,
        isAdmin,
        hasRun: Boolean(row.started_at) || row.status !== 'queued',
        note,
    });
    if (!step.ok) return NextResponse.json({ error: step.error }, { status: 409 });

    // A draft cannot go to a reviewer, or be approved, with an ICP the
    // search cannot run (no location, no seniority, a contradiction).
    if ((action === 'submit' || action === 'approve') && row.icp && icpBlocked(sanitizeIcp(row.icp))) {
        return NextResponse.json(
            { error: 'The ICP has problems that stop the search running', detail: checkIcp(sanitizeIcp(row.icp)).filter((c) => c.level === 'block').map((c) => c.message).join(' ') },
            { status: 409 }
        );
    }

    const now = new Date().toISOString();
    const patch: Record<string, unknown> = { review_status: step.next };
    if (action === 'submit') Object.assign(patch, { submitted_by: userId, submitted_at: now, review_note: null });
    if (action === 'approve') Object.assign(patch, { reviewed_by: userId, reviewed_at: now, review_note: note || null });
    if (action === 'request_changes') Object.assign(patch, { reviewed_by: userId, reviewed_at: now, review_note: note });
    if (action === 'reopen') Object.assign(patch, { reviewed_by: null, reviewed_at: null });

    // Guard on the status we read, so two reviewers clicking at once cannot both win.
    const { data: updated, error: upErr } = await supabaseAdmin
        .from('abm_campaign_requests')
        .update(patch)
        .eq('id', id)
        .eq('organization_id', orgId)
        .eq('review_status', current)
        .select('id, review_status')
        .maybeSingle();
    if (upErr) return NextResponse.json({ error: 'Could not update the review', detail: upErr.message }, { status: 502 });
    if (!updated) return NextResponse.json({ error: 'Someone else changed this draft just now. Reload and try again.' }, { status: 409 });
    return NextResponse.json({ ok: true, review_status: step.next });
}
