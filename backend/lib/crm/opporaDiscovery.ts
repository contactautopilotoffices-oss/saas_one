import { callOpporaTool } from './opporaClient';
import type { CsvLead } from '@/frontend/lib/crm/abmOutreach';
import { icpToDiscoverArgs, type AbmIcp } from '@/frontend/lib/crm/abmIcp';

/**
 * Find decision makers with Oppora, and shape them into the leads abm_intake
 * expects.
 *
 * This is the step that was missing from the Oppora path: the form recorded
 * an intent to find people and nothing ever went looking. The README's
 * original diagram had a human in this seat ("Claude + Oppora → find and
 * score 50 decision makers"); this puts it in the app instead.
 *
 * discover_people costs 5 credits per page that returns results, and Oppora
 * saves every row into the account, so this is a spending action and belongs
 * behind an explicit button, never on page load.
 */

/** Oppora's documented discover_people row shape. It returns JSON, not TOON. */
interface OpporaPerson {
    first_name?: string;
    last_name?: string;
    full_name?: string;
    title?: string;
    company_name?: string;
    company_domain?: string;
    location?: string;
    linkedin_url?: string;
    management_level?: string;
}

interface DiscoverResponse {
    count?: number;
    has_more?: boolean;
    credit_charged?: number;
    credits_remaining?: number;
    results?: OpporaPerson[];
}

export interface DiscoveryOutcome {
    ok: boolean;
    leads?: CsvLead[];
    found?: number;
    creditsCharged?: number;
    creditsRemaining?: number;
    error?: string;
    detail?: string;
}

/**
 * Seniority we care about for an office-space pitch: the people who sign for
 * premises. These are exact strings from Oppora's
 * get_available_management_levels; anything else is not a valid filter value.
 */
const DECISION_MAKER_LEVELS = ['C-Level', 'Vice President', 'Director', 'Owner / Partner'];

/**
 * Oppora files people by city, not by neighbourhood. A search for "Marol" or
 * "Andheri East" returns nobody, while "Mumbai, India" returns hundreds of
 * thousands. So when the area as typed finds nobody (a miss is free), the
 * search is retried once at city level. Override with ABM_DISCOVERY_CITY for a
 * campaign outside Mumbai.
 */
function fallbackCity(): string {
    return process.env.ABM_DISCOVERY_CITY || 'Mumbai, India';
}

function toLead(p: OpporaPerson, fallbackArea: string | null): CsvLead | null {
    const first = (p.first_name || p.full_name || '').trim();
    const company = (p.company_name || '').trim();
    // abm_intake needs a name and a company, and the lead needs some way to be
    // reached. Discovery returns LinkedIn but not phone or email, so LinkedIn
    // is what makes a row usable at this stage.
    if (!first || !company || !p.linkedin_url) return null;

    return {
        first_name: first,
        last_name: (p.last_name || '').trim() || undefined,
        company,
        designation: (p.title || '').trim() || undefined,
        linkedin_url: p.linkedin_url,
        company_domain: (p.company_domain || '').trim() || undefined,
        target_area: (p.location || '').trim() || fallbackArea || undefined,
    };
}

/**
 * Fill in phone numbers for leads that have a LinkedIn URL.
 *
 * Why phones and not emails: the 8-day sequence sends on WhatsApp, LinkedIn
 * and the phone. It never sends email, so an email would be bought and never
 * used. A lead without a phone can still be worked on LinkedIn, which is why
 * a miss here is not fatal and never blocks the import.
 *
 * COST: Oppora charges per phone revealed, on success only, and on a paid
 * plan that is 25 phone credits once the included reveals run out. A number
 * Oppora already holds is free. This is the most expensive thing the ABM
 * feature can do, so it is opt-in per run and capped.
 *
 * Lookups that go asynchronous are left alone rather than polled: Oppora's
 * own guidance is never to re-call for the same input after a 'pending',
 * because that starts a second job and can charge twice.
 */
export async function enrichPhones(
    leads: CsvLead[],
    cap = 25
): Promise<{ leads: CsvLead[]; found: number; pending: number; failed: number }> {
    let found = 0;
    let pending = 0;
    let failed = 0;

    const out = [...leads];
    const targets = out
        .map((l, i) => ({ l, i }))
        .filter(({ l }) => !l.phone && l.linkedin_url)
        .slice(0, cap);

    for (const { l, i } of targets) {
        const res = await callOpporaTool('phone_search', { linkedin_url: l.linkedin_url }, 45_000);
        if (!res.ok) { failed++; continue; }

        // phone_search answers in TOON, not JSON, so read the number out of
        // the text rather than parsing a document.
        const content = (res.data as { content?: { type: string; text?: string }[] })?.content;
        const text = Array.isArray(content)
            ? content.filter((c) => c.type === 'text' && c.text).map((c) => c.text).join('\n')
            : '';

        if (/status:\s*pending/i.test(text) || /job_id/i.test(text)) { pending++; continue; }

        const match = text.match(/phone:\s*"?(\+?[0-9][0-9 \-()]{7,})"?/i);
        const digits = match?.[1]?.replace(/[^0-9]/g, '');
        if (digits && digits.length >= 10) {
            out[i] = { ...out[i], phone: digits };
            found++;
        } else {
            failed++;
        }
    }

    return { leads: out, found, pending, failed };
}

/**
 * Fill in email addresses, for the runs that opted in.
 *
 * OFF unless the launch form's "also look up email addresses" box was
 * ticked: Oppora charges per address found, and the 8-day sequence sends on
 * WhatsApp and LinkedIn only, so for most runs an email is credits spent on
 * a column nobody acts on. Same shape as enrichPhones: a miss is free and
 * never blocks the import, and a lookup that goes asynchronous is left
 * alone rather than re-called, which would start a second charged job.
 */
export async function enrichEmails(
    leads: CsvLead[],
    cap = 25
): Promise<{ leads: CsvLead[]; found: number; pending: number; failed: number }> {
    let found = 0;
    let pending = 0;
    let failed = 0;

    const out = [...leads];
    const targets = out
        .map((l, i) => ({ l, i }))
        .filter(({ l }) => !l.email && l.linkedin_url)
        .slice(0, cap);

    for (const { l, i } of targets) {
        const res = await callOpporaTool('email_search', { linkedin_url: l.linkedin_url }, 45_000);
        if (!res.ok) { failed++; continue; }

        const content = (res.data as { content?: { type: string; text?: string }[] })?.content;
        const text = Array.isArray(content)
            ? content.filter((c) => c.type === 'text' && c.text).map((c) => c.text).join('\n')
            : '';

        if (/status:\s*pending/i.test(text) || /job_id/i.test(text)) { pending++; continue; }

        const match = text.match(/email:\s*"?([^\s",]+@[^\s",]+?)"?(?:,|\s|$)/i);
        if (match?.[1]) {
            out[i] = { ...out[i], email: match[1] };
            found++;
        } else {
            failed++;
        }
    }

    return { leads: out, found, pending, failed };
}

/**
 * Run one page of discovery.
 *
 * Deliberately one page: each page is charged, so a single call with a known
 * `limit` keeps the cost to what the credit warning promised. Paging would
 * multiply the charge without the user having agreed to it.
 */
export async function discoverLeads(opts: {
    limit: number;
    area?: string | null;
    titles?: string[];
    industries?: string[];
    /**
     * The approved ICP. When given it decides every filter, including where
     * to look, and nothing is widened behind the reviewer's back: a search
     * that finds nobody says so, rather than quietly dropping the filters
     * someone signed off.
     */
    icp?: AbmIcp | null;
}): Promise<DiscoveryOutcome> {
    const limit = Math.max(1, Math.min(100, Math.floor(opts.limit)));

    const icpArgs = opts.icp ? icpToDiscoverArgs(opts.icp) : null;
    const { location: icpLocation, ...icpFilters } = icpArgs || {};

    const base: Record<string, unknown> = icpArgs
        ? { limit, ...icpFilters }
        : { limit, management_levels: DECISION_MAKER_LEVELS };
    if (!icpArgs && opts.titles?.length) base.title = opts.titles;
    if (!icpArgs && opts.industries?.length) base.company_industries = opts.industries;

    // The area as typed first, then the city. A search that returns nobody is
    // not charged, so the first attempt costs nothing when it misses.
    const city = fallbackCity();
    const attempts: string[][] = [];
    if (Array.isArray(icpLocation) && icpLocation.length) {
        attempts.push(icpLocation as string[]);
    } else {
        if (opts.area && !city.toLowerCase().startsWith(opts.area.trim().toLowerCase())) {
            attempts.push([`${opts.area}, India`, opts.area]);
        }
        attempts.push([city]);
    }

    let body: DiscoverResponse = {};
    for (const location of attempts) {
        const res = await callOpporaTool('discover_people', { ...base, location }, 120_000);
        if (!res.ok) return { ok: false, error: res.error, detail: res.detail };

        // discover_people answers in JSON, unlike most Oppora tools which use TOON.
        const content = (res.data as { content?: { type: string; text?: string }[] })?.content;
        const text = Array.isArray(content)
            ? content.filter((c) => c.type === 'text' && c.text).map((c) => c.text).join('')
            : '';

        try {
            body = JSON.parse(text);
        } catch {
            return { ok: false, error: 'Could not read Oppora\'s reply', detail: text.slice(0, 500) };
        }
        if ((body.results || []).length > 0) break;
    }

    const people = body.results || [];
    const leads = people
        .map((p) => toLead(p, opts.area ?? null))
        .filter((l): l is CsvLead => l !== null)
        .slice(0, limit);

    if (leads.length === 0) {
        return {
            ok: false,
            error: 'Oppora found nobody usable for those filters',
            detail: opts.icp
                ? `${people.length} returned for the approved ICP, none with a name, company and LinkedIn URL. The ICP is probably too narrow: widen the company size, industries or titles, and send it for review again.`
                : `${people.length} returned, none with a name, company and LinkedIn URL. Try a wider area or different titles.`,
            found: people.length,
            creditsCharged: body.credit_charged,
            creditsRemaining: body.credits_remaining,
        };
    }

    return {
        ok: true,
        leads,
        found: people.length,
        creditsCharged: body.credit_charged,
        creditsRemaining: body.credits_remaining,
    };
}
