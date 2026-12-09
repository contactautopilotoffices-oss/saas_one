import { NextRequest, NextResponse } from 'next/server';
import { resolveCrmAccess, isCrmAccessError, readOrgId } from '@/backend/lib/crm/access';
import { getAbmClient, isMissingTableError, isMissingColumnError } from '@/backend/lib/crm/abmClient';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { callStatus, sequenceDay } from '@/frontend/lib/crm/abmCadence';
import { loadCampaignOwners, loadOrgCampaignNames, ownerFor } from '@/backend/lib/crm/abmCallNotify';
import { loadAbmCalls } from '@/backend/lib/crm/abmCallLog';

/**
 * GET /api/crm/abm — account-based outbound, read from the ABM project.
 *
 * Read-only. The ABM system owns its own database (see docs/abm/) and Make
 * writes to it; nothing here mutates it.
 *
 * Access follows the same gate as every other CRM route: resolveCrmAccess.
 * Territory scoping deliberately does NOT apply — ABM leads carry no city and
 * no assignee, so there is nothing to scope by. The route is therefore limited
 * to CRM admins (bd_admin / bd_super_admin / org_admin / org_super_admin), who
 * already have whole-org visibility.
 */

const LEAD_COLUMNS = [
    'id',
    'first_name',
    'last_name',
    'designation',
    'phone',
    'email',
    'linkedin_url',
    'company',
    'company_domain',
    'target_area',
    'industry',
    'employees',
    'persona',
    'score',
    'stage',
    'campaign',
    'sequence_start',
    'stopped_at',
    'stopped_reason',
    'replied_at',
    'reply_intent',
    'li_connect_sent_at',
    'li_connected_at',
    'li_message_sent_at',
    'li_followup_sent_at',
    'li_final_sent_at',
    'wa_intro_sent_at',
    'wa_followup_sent_at',
    'wa_final_sent_at',
    'called_at',
].join(',');

const MAX_LEADS = 2000;

// Furthest-along stage wins when a company has several contacts.
const STAGE_ORDER = [
    'dnc',
    'closed_lost',
    'new',
    'contacted',
    'replied',
    'called',
    'visit_booked',
    'proposal',
    'closed_won',
];

const SCORE_ORDER = ['COLD', 'WARM', 'HOT'];

interface AbmLead {
    id: string;
    first_name: string | null;
    last_name: string | null;
    designation: string | null;
    phone: string | null;
    email: string | null;
    linkedin_url: string | null;
    company: string | null;
    company_domain: string | null;
    target_area: string | null;
    industry: string | null;
    employees: number | null;
    persona: string | null;
    score: string | null;
    stage: string | null;
    campaign: string | null;
    sequence_start: string | null;
    stopped_at: string | null;
    stopped_reason: string | null;
    replied_at: string | null;
    reply_intent: string | null;
    li_connect_sent_at: string | null;
    li_connected_at: string | null;
    li_message_sent_at: string | null;
    li_followup_sent_at: string | null;
    li_final_sent_at: string | null;
    wa_intro_sent_at: string | null;
    wa_followup_sent_at: string | null;
    wa_final_sent_at: string | null;
    called_at: string | null;
}

interface AbmAccount {
    company: string;
    domain: string | null;
    target_area: string | null;
    industry: string | null;
    employees: number | null;
    campaign: string | null;
    people: number;
    stage: string;
    score: string;
    day: number | null;
    personas: string[];
    touches: { li_invited: number; li_accepted: number; wa_sent: number; called: number };
    replied: number;
    reply_intent: string | null;
    live: number;
}

/** Day N of the 8-day sequence. Day 1 is the day it started. Mirrors abm_day(). */
function rank(list: string[], value: unknown): number {
    const i = list.indexOf(String(value ?? ''));
    return i === -1 ? -1 : i;
}

export async function GET(request: NextRequest) {
    const access = await resolveCrmAccess(request, readOrgId(request));
    if (isCrmAccessError(access)) return access;

    if (!access.isAdmin) {
        return NextResponse.json(
            { error: 'ABM is restricted to CRM admins' },
            { status: 403 }
        );
    }

    const abm = getAbmClient();
    if (!abm) {
        // Not an error: the integration simply has no credentials yet.
        return NextResponse.json({
            configured: false,
            reason:
                'ABM_SUPABASE_URL_ABM and ABM_SUPABASE_SERVICE_ROLE_KEY_ABM are not set on this deployment.',
            totals: null,
            funnel: [],
            accounts: [],
        });
    }

    const { searchParams } = new URL(request.url);
    const campaign = searchParams.get('campaign');

    // Tenant scoping. abm_leads carries organization_id (see the
    // 20261126000001_abm_outbound_system migration); without this filter a CRM
    // admin of one org would read every org's ABM leads. Rows imported before
    // org wiring have a null organization_id and stay invisible until backfilled.
    const buildLeadQuery = (scoped: boolean, onlyCampaigns?: string[]) => {
        let q = abm.from('abm_leads').select(LEAD_COLUMNS).limit(MAX_LEADS);
        if (scoped) q = q.eq('organization_id', access.organizationId);
        // An empty list must match nothing, not everything.
        if (onlyCampaigns) q = q.in('campaign', onlyCampaigns.length ? onlyCampaigns : ['__no_campaign__']);
        if (campaign) q = q.eq('campaign', campaign);
        return q;
    };

    const tenantScoped = true;
    let scopedBy: 'organization_id' | 'campaign' = 'organization_id';
    let unassigned = 0;
    let leadsRes = await buildLeadQuery(true);

    // The standalone ABM project predates organization_id. Organizations are
    // still kept apart, by campaign instead: a lead is shown only to the
    // organization that launched the campaign it came in on. Campaign requests
    // live in this app's own database, which is tenant-scoped, so nothing in
    // the ABM database has to change for the separation to hold.
    if (leadsRes.error && isMissingColumnError(leadsRes.error)) {
        scopedBy = 'campaign';
        const mine = await loadOrgCampaignNames(access.organizationId);
        leadsRes = await buildLeadQuery(false, mine);
    }

    const orgCount = 1;

    // The trap right after applying the port migration: the column exists, so
    // scoping switches on, but every existing lead still has organization_id
    // null and the page goes blank. Count those rather than let it look like
    // the data vanished. They are NOT returned: showing another org's rows is
    // exactly what the scoping is for.
    if (scopedBy === 'organization_id' && !leadsRes.error && (leadsRes.data?.length ?? 0) === 0) {
        const { count } = await abm
            .from('abm_leads')
            .select('id', { count: 'exact', head: true })
            .is('organization_id', null);
        unassigned = count ?? 0;
    }

    const funnelRes = await abm
        .from('v_abm_funnel')
        .select('*')
        .eq('organization_id', access.organizationId);
    // The funnel view cannot be filtered by campaign, so in campaign-scoped
    // mode it is left empty rather than leak another organization's counts.
    // The page computes its own totals from the scoped leads.
    const funnelUnscopable = Boolean(funnelRes.error && isMissingColumnError(funnelRes.error));

    if (leadsRes.error) {
        // The ABM tables not existing yet is a setup state, not a failure.
        // Report it the same way as missing credentials so the page can explain
        // itself instead of showing a red error.
        if (isMissingTableError(leadsRes.error)) {
            return NextResponse.json({
                configured: false,
                reason: 'The ABM tables do not exist in this database yet. Apply supabase/migrations/20261126000001_abm_outbound_system.sql.',
                totals: null,
                funnel: [],
                accounts: [],
            });
        }
        console.error('[crm/abm] lead read failed:', leadsRes.error.message);
        return NextResponse.json(
            { error: 'Could not read ABM leads', detail: leadsRes.error.message },
            { status: 502 }
        );
    }
    if (funnelRes.error && !funnelUnscopable) {
        console.error('[crm/abm] funnel read failed:', funnelRes.error.message);
    }

    const leads = (leadsRes.data || []) as unknown as AbmLead[];

    // Roll contacts up into the accounts the page lists.
    const byCompany = new Map<string, AbmAccount>();
    for (const l of leads) {
        const name = (l.company || '').trim() || 'Unknown company';
        const key = name.toLowerCase();
        let acc = byCompany.get(key);
        if (!acc) {
            acc = {
                company: name,
                domain: l.company_domain || null,
                target_area: l.target_area || null,
                industry: l.industry || null,
                employees: l.employees ?? null,
                campaign: l.campaign || null,
                people: 0,
                stage: l.stage || 'new',
                score: l.score || 'COLD',
                day: null,
                personas: [],
                touches: { li_invited: 0, li_accepted: 0, wa_sent: 0, called: 0 },
                replied: 0,
                reply_intent: null,
                live: 0,
            };
            byCompany.set(key, acc);
        }

        acc.people += 1;
        if (l.persona && !acc.personas.includes(l.persona)) acc.personas.push(l.persona);
        if (rank(STAGE_ORDER, l.stage) > rank(STAGE_ORDER, acc.stage)) acc.stage = l.stage ?? acc.stage;
        if (rank(SCORE_ORDER, l.score) > rank(SCORE_ORDER, acc.score)) acc.score = l.score ?? acc.score;
        if (!acc.target_area && l.target_area) acc.target_area = l.target_area;

        if (l.li_connect_sent_at) acc.touches.li_invited += 1;
        if (l.li_connected_at) acc.touches.li_accepted += 1;
        if (l.wa_intro_sent_at || l.wa_followup_sent_at || l.wa_final_sent_at) acc.touches.wa_sent += 1;
        if (l.called_at) acc.touches.called += 1;

        if (l.replied_at) {
            acc.replied += 1;
            // Keep the most decisive intent we have seen for the account.
            if (!acc.reply_intent || acc.reply_intent === 'unknown') acc.reply_intent = l.reply_intent;
            else if (l.reply_intent === 'interested') acc.reply_intent = 'interested';
        }

        if (l.sequence_start && !l.stopped_at && !l.replied_at) acc.live += 1;

        const day = sequenceDay(l.sequence_start);
        if (day !== null && (acc.day === null || day > acc.day)) acc.day = day;
    }

    const accounts = Array.from(byCompany.values()).sort((a, b) => {
        const s = rank(STAGE_ORDER, b.stage) - rank(STAGE_ORDER, a.stage);
        if (s !== 0) return s;
        if (b.people !== a.people) return b.people - a.people;
        return a.company.localeCompare(b.company);
    });

    const totals = {
        leads: leads.length,
        companies: accounts.length,
        in_sequence: leads.filter((l) => l.sequence_start && !l.stopped_at && !l.replied_at).length,
        replied: leads.filter((l) => l.replied_at).length,
        interested: leads.filter((l) => l.reply_intent === 'interested').length,
        visits_booked: leads.filter((l) => l.stage === 'visit_booked').length,
        truncated: leads.length === MAX_LEADS,
    };

    // Per-person rows. The accounts table answers "which companies", this
    // answers "who exactly, and how far along are they", which is what the
    // 8-day cadence is actually tracked on.
    // Who owns each lead: the person who launched its campaign. That is who
    // a due call is assigned to, here and in the notification.
    const owners = await loadCampaignOwners(access.organizationId);
    const ownerIds = Array.from(new Set(Array.from(owners.values()).map((o) => o.user_id)));
    const ownerNames = new Map<string, string>();
    if (ownerIds.length > 0) {
        const { data: users } = await supabaseAdmin.from('users').select('id, full_name').in('id', ownerIds);
        for (const u of (users || []) as { id: string; full_name: string | null }[]) {
            if (u.full_name) ownerNames.set(u.id, u.full_name);
        }
    }

    // Who made each call, for the tick on the row.
    const callLog = await loadAbmCalls(access.organizationId, leads.filter((l) => l.called_at).map((l) => l.id));

    // What each replier actually said. abm_record_reply keeps the message
    // body on the reply_in event, so the team reads the words, not just an
    // intent label. Newest first; the first row seen per lead wins.
    const replyText = new Map<string, string>();
    const repliedIds = leads.filter((l) => l.replied_at).map((l) => l.id);
    if (repliedIds.length > 0) {
        const { data: events } = await abm
            .from('abm_events')
            .select('lead_id, payload, created_at')
            .eq('event', 'reply_in')
            .in('lead_id', repliedIds.slice(0, 500))
            .order('created_at', { ascending: false })
            .limit(1000);
        for (const e of (events || []) as { lead_id: string; payload: { body?: string } | null }[]) {
            const body = (e.payload?.body || '').trim();
            if (body && !replyText.has(e.lead_id)) replyText.set(e.lead_id, body.slice(0, 500));
        }
    }

    const people = leads
        .map((l) => {
            const name = [l.first_name, l.last_name].filter(Boolean).join(' ').trim();
            const day = sequenceDay(l.sequence_start);
            const owner = ownerFor(owners, l.campaign);
            return {
                // The number itself, not just a flag: whoever owes the call
                // needs it on screen. This route is already CRM-admin only.
                phone: l.phone,
                called_at: l.called_at,
                called_by_name: callLog.get(l.id)?.called_by_name ?? null,
                call_outcome: callLog.get(l.id)?.outcome ?? null,
                call: callStatus({
                    score: l.score,
                    stage: l.stage,
                    day,
                    has_phone: Boolean(l.phone),
                    replied_at: l.replied_at,
                    called_at: l.called_at,
                    stopped_reason: l.stopped_reason,
                }),
                owner_name: owner ? ownerNames.get(owner.user_id) ?? null : null,
                owned_by_me: owner ? owner.user_id === access.user.id : false,
                id: l.id,
                name: name || '(no name)',
                designation: l.designation,
                company: l.company,
                target_area: l.target_area,
                score: l.score,
                stage: l.stage,
                campaign: l.campaign,
                day,
                has_phone: Boolean(l.phone),
                has_email: Boolean(l.email),
                has_linkedin: Boolean(l.linkedin_url),
                // The credentials themselves: whoever takes a reply up needs
                // them on screen, not a boolean saying they exist. This route
                // is already restricted to CRM admins.
                email: l.email,
                linkedin_url: l.linkedin_url,
                reply_text: replyText.get(l.id) ?? null,
                touches: {
                    li_invited: Boolean(l.li_connect_sent_at),
                    li_accepted: Boolean(l.li_connected_at),
                    li_message: Boolean(l.li_message_sent_at),
                    wa_intro: Boolean(l.wa_intro_sent_at),
                    wa_followup: Boolean(l.wa_followup_sent_at),
                    wa_final: Boolean(l.wa_final_sent_at),
                    called: Boolean(l.called_at),
                },
                touch_count: [
                    l.li_connect_sent_at, l.li_message_sent_at, l.li_followup_sent_at,
                    l.li_final_sent_at, l.wa_intro_sent_at, l.wa_followup_sent_at,
                    l.wa_final_sent_at, l.called_at,
                ].filter(Boolean).length,
                replied_at: l.replied_at,
                reply_intent: l.replied_at ? l.reply_intent : null,
                stopped: Boolean(l.stopped_at),
            };
        })
        .sort((a, b) => {
            // Replies first, then furthest along, then most contacted.
            if (Boolean(b.replied_at) !== Boolean(a.replied_at)) return b.replied_at ? 1 : -1;
            const s = rank(STAGE_ORDER, b.stage) - rank(STAGE_ORDER, a.stage);
            if (s !== 0) return s;
            return b.touch_count - a.touch_count;
        });

    return NextResponse.json({
        configured: true,
        tenant_scoped: tenantScoped,
        scoped_by: scopedBy,
        organization_count: orgCount,
        unassigned_leads: unassigned,
        organization_id: access.organizationId,
        totals,
        funnel: funnelRes.error ? [] : funnelRes.data || [],
        accounts,
        people,
    });
}
