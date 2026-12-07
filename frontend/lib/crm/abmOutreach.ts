/**
 * Shared definitions for the "Launch ABM campaign" form and its API route.
 *
 * Pure data and arithmetic, no imports, so both the client component and the
 * server route can use it and they can never disagree about a band's numbers
 * or a credit estimate.
 */

export const OUTREACH_BANDS = [
    { value: '1-35', label: '1 – 35 people', min: 1, max: 35 },
    { value: '35-50', label: '35 – 50 people', min: 35, max: 50 },
    { value: '50-100', label: '50 – 100 people', min: 50, max: 100 },
] as const;

export type OutreachBand = (typeof OUTREACH_BANDS)[number]['value'] | 'custom';

/** Hard ceiling on a custom figure, matching the CSV row cap. */
export const CUSTOM_MAX = 500;

export interface ResolvedBand {
    value: string;
    label: string;
    min: number;
    max: number;
}

export function findBand(value: string): ResolvedBand | null {
    return OUTREACH_BANDS.find((b) => b.value === value) ?? null;
}

/**
 * Resolve the chosen size, whether it came from a preset band or a typed
 * custom figure. A custom number is both the floor and the ceiling: the user
 * asked for exactly that many, so the credit warning is priced on it rather
 * than on the top of some wider range.
 *
 * Returns null for anything it cannot make sense of, so callers fail closed.
 */
export function resolveBand(value: string, custom?: number | null): ResolvedBand | null {
    if (value === 'custom') {
        if (custom === null || custom === undefined) return null;
        const n = Math.floor(Number(custom));
        if (!Number.isFinite(n) || n < 1 || n > CUSTOM_MAX) return null;
        return { value: 'custom', label: `${n} people`, min: n, max: n };
    }
    return findBand(value);
}

/**
 * Credit cost assumptions.
 *
 * CONFIRMED from Oppora's own documentation:
 *   - discover_people / discover_companies cost 5 credits per page that
 *     returns results.
 *   - email, phone and enrichment lookups charge on success only; a miss is
 *     free.
 *
 * NOT CONFIRMED, and the reason the figure below is an estimate rather than a
 * quote. Correct these three if Oppora's billing page says otherwise, and the
 * form and API both follow automatically:
 *   - how many people one discovery page returns
 *   - the per-lead cost of an email lookup
 *   - the per-lead cost of a phone lookup
 *
 * Every request stores the constants it was estimated with, in
 * abm_campaign_requests.estimate_basis, so a stale estimate stays auditable.
 */
export const CREDIT_ASSUMPTIONS = {
    discoveryCreditsPerPage: 5,
    discoveryPageSize: 25,
    emailLookupCreditsPerLead: 1,
    phoneLookupCreditsPerLead: 1,
    confirmed: ['discoveryCreditsPerPage'] as const,
};

export interface CreditEstimate {
    /** Worst case for the band, which is what the warning shows. */
    credits: number;
    discoveryPages: number;
    breakdown: { label: string; credits: number; confirmed: boolean }[];
}

export interface EstimateOptions {
    /**
     * Also look up email addresses, charged per address found. OFF by
     * default, and off is honest twice over: the run never fetched emails in
     * the first place (the old estimate charged for a step that did not
     * exist), and the 8-day sequence sends on WhatsApp and LinkedIn, never
     * email, so a found address is credits spent on a column nobody uses.
     */
    emails?: boolean;
}

/** Upper-bound estimate for a band. Always estimates against the band's max. */
export function estimateCredits(
    band: OutreachBand | string,
    custom?: number | null,
    options?: EstimateOptions
): CreditEstimate | null {
    const b = resolveBand(band, custom);
    if (!b) return null;

    const a = CREDIT_ASSUMPTIONS;
    const discoveryPages = Math.max(1, Math.ceil(b.max / a.discoveryPageSize));
    const discovery = discoveryPages * a.discoveryCreditsPerPage;
    const email = options?.emails ? b.max * a.emailLookupCreditsPerLead : 0;
    const phone = b.max * a.phoneLookupCreditsPerLead;

    return {
        credits: discovery + email + phone,
        discoveryPages,
        breakdown: [
            {
                label: `Discovery, ${discoveryPages} page${discoveryPages === 1 ? '' : 's'} at ${a.discoveryCreditsPerPage}`,
                credits: discovery,
                confirmed: true,
            },
            ...(options?.emails
                ? [{ label: `Email lookup, up to ${b.max} leads`, credits: email, confirmed: false }]
                : []),
            { label: `Phone lookup, up to ${b.max} leads`, credits: phone, confirmed: false },
        ],
    };
}

/* ------------------------------------------------------------------ *
 * CSV import
 *
 * The alternative to Oppora discovery: the user brings their own leads, so
 * nothing is scraped and no credits are spent.
 * ------------------------------------------------------------------ */

export const MAX_CSV_ROWS = 500;

/** Accepted column headings, lowercased. First match wins. */
export const CSV_COLUMNS: Record<string, string[]> = {
    first_name: ['first_name', 'first name', 'firstname', 'name', 'full_name', 'full name'],
    last_name: ['last_name', 'last name', 'lastname', 'surname'],
    company: ['company', 'company_name', 'company name', 'organisation', 'organization'],
    designation: ['designation', 'title', 'job_title', 'job title', 'role'],
    phone: ['phone', 'mobile', 'phone_number', 'phone number', 'contact', 'contact_number'],
    email: ['email', 'email_address', 'email address', 'e-mail'],
    linkedin_url: ['linkedin_url', 'linkedin', 'linkedin url', 'profile', 'profile_url'],
    company_domain: ['company_domain', 'domain', 'website'],
    target_area: ['target_area', 'area', 'location', 'city'],
    industry: ['industry', 'sector'],
    score: ['score', 'lead_score', 'priority'],
    why_now: ['why_now', 'icebreaker', 'ice_breaker', 'why now'],
};

/**
 * What each column is for, and whether a row survives without it.
 *
 * Rendered directly by the CSV guide in the UI, so the on-screen instructions
 * and the validator can never drift apart: both read CSV_COLUMNS for the
 * accepted header spellings and this for the rules.
 */
export const CSV_FIELD_GUIDE: {
    field: keyof CsvLead;
    need: 'required' | 'one-of' | 'optional';
    note: string;
}[] = [
    { field: 'first_name', need: 'required', note: 'Used to address the message. A full name in one column is fine.' },
    { field: 'company', need: 'required', note: 'Named in the opening line of the outreach copy.' },
    { field: 'phone', need: 'one-of', note: 'Indian mobiles only for WhatsApp. 10 digits, or with 91 or 0 in front; anything else is kept but never messaged.' },
    { field: 'email', need: 'one-of', note: 'Stored for reference. The 8-day sequence does not send email.' },
    { field: 'linkedin_url', need: 'one-of', note: 'The full profile URL. Drives the LinkedIn invite and messages.' },
    { field: 'last_name', need: 'optional', note: 'Only used alongside the first name.' },
    { field: 'designation', need: 'optional', note: 'Job title. Helps you judge seniority in the tracker.' },
    { field: 'company_domain', need: 'optional', note: 'Used by the Do Not Contact check to block a whole company.' },
    { field: 'target_area', need: 'optional', note: 'Andheri East, MIDC, Marol. Shown as a column in the tracker.' },
    { field: 'industry', need: 'optional', note: 'Shown under the company name.' },
    { field: 'why_now', need: 'optional', note: 'A personal icebreaker for this one person: the words that follow "{company} is", such as "hiring across several roles right now". Leave blank to use the icebreaker chosen in the Messages section.' },
    { field: 'score', need: 'optional', note: 'HOT, WARM or COLD. Missing or invalid becomes WARM: COLD leads are excluded from every WhatsApp queue, so a silent COLD default would mean nobody gets messaged.' },
];

/** A ready-to-fill template, so nobody has to guess the header spelling. */
export function csvTemplate(): string {
    const headers = [
        'first_name', 'last_name', 'company', 'designation',
        'phone', 'email', 'linkedin_url', 'company_domain', 'target_area', 'industry', 'score', 'why_now',
    ];
    const example = [
        'Asha', 'Mehta', 'Orgful Technologies', 'Founder',
        '9812345670', 'asha@orgful.com', 'https://www.linkedin.com/in/ashamehta',
        'orgful.com', 'Andheri East', 'SaaS', 'HOT', 'hiring across several roles right now',
    ];
    return `${headers.join(',')}\n${example.join(',')}\n`;
}

export interface CsvLead {
    first_name: string;
    last_name?: string;
    company: string;
    designation?: string;
    phone?: string;
    email?: string;
    linkedin_url?: string;
    company_domain?: string;
    target_area?: string;
    industry?: string;
    /** HOT | WARM | COLD. The WhatsApp queues only serve HOT and WARM. */
    score?: string;
    /** This person's own icebreaker: the words after "{company} is". */
    why_now?: string;
}

export interface CsvParseResult {
    leads: CsvLead[];
    skipped: { row: number; reason: string }[];
    /** Headings we recognised, so the UI can show what was actually mapped. */
    mapped: string[];
    unmapped: string[];
}

function pick(row: Record<string, unknown>, field: string): string {
    const aliases = CSV_COLUMNS[field] || [];
    for (const key of Object.keys(row)) {
        if (aliases.includes(key.trim().toLowerCase())) {
            const v = row[key];
            if (v === null || v === undefined) return '';
            return String(v).trim();
        }
    }
    return '';
}

/**
 * Turn raw parsed CSV rows into leads.
 *
 * A row needs at minimum a name and a company; without those the outreach copy
 * has nothing to address. It also needs at least one way to reach the person,
 * a phone, an email or a LinkedIn URL, otherwise it can never enter any queue.
 * Everything rejected is reported with its row number rather than dropped
 * silently.
 *
 * Shared by the upload form and the API, so the browser preview and what the
 * server stores can never disagree.
 */
export function normaliseCsvRows(rows: Record<string, unknown>[]): CsvParseResult {
    const leads: CsvLead[] = [];
    const skipped: { row: number; reason: string }[] = [];

    const headings = rows.length ? Object.keys(rows[0]).map((h) => h.trim().toLowerCase()) : [];
    const known = new Set(Object.values(CSV_COLUMNS).flat());
    const mapped = headings.filter((h) => known.has(h));
    const unmapped = headings.filter((h) => !known.has(h) && h.length > 0);

    rows.forEach((row, i) => {
        const rowNo = i + 2; // +1 for zero-index, +1 for the header line
        const firstName = pick(row, 'first_name');
        const company = pick(row, 'company');
        const phone = pick(row, 'phone');
        const email = pick(row, 'email');
        const linkedin = pick(row, 'linkedin_url');

        if (!firstName && !company && !phone && !email && !linkedin) return; // blank line
        if (!firstName) { skipped.push({ row: rowNo, reason: 'no name' }); return; }
        if (!company) { skipped.push({ row: rowNo, reason: 'no company' }); return; }
        if (!phone && !email && !linkedin) {
            skipped.push({ row: rowNo, reason: 'no phone, email or LinkedIn URL' });
            return;
        }

        leads.push({
            first_name: firstName,
            last_name: pick(row, 'last_name') || undefined,
            company,
            designation: pick(row, 'designation') || undefined,
            phone: phone || undefined,
            email: email || undefined,
            linkedin_url: linkedin || undefined,
            company_domain: pick(row, 'company_domain') || undefined,
            target_area: pick(row, 'target_area') || undefined,
            industry: pick(row, 'industry') || undefined,
            why_now: pick(row, 'why_now').replace(/[.!]+$/, '').slice(0, 90) || undefined,
            score: (() => {
                const v = pick(row, 'score').toUpperCase();
                return v === 'HOT' || v === 'WARM' || v === 'COLD' ? v : undefined;
            })(),
        });
    });

    return { leads, skipped, mapped, unmapped };
}

/**
 * What a launch consumes beyond Oppora credits. These are quotas and sending
 * limits rather than credits, so they are listed, not totalled.
 */
export const NON_CREDIT_WARNINGS = [
    'LinkedIn invites count against the sending account\'s weekly invite limit.',
    'WhatsApp sends bill through AiSensy per message, on its own plan.',
    'Everyone sourced enters an 8-day sequence that messages them automatically once the Make scenarios are on.',
];

/**
 * A phone reduced to the form the ABM database stores: digits only, country
 * code 91 added to a bare 10-digit Indian mobile. Used to match a scraped or
 * uploaded contact to the live lead it became, however either side spelled
 * the number. Empty string when it cannot be a match key.
 */
export function phoneKey(phone: string | null | undefined): string {
    let d = String(phone ?? '').replace(/[^0-9]/g, '').replace(/^0+/, '');
    if (d.length === 10) d = `91${d}`;
    return d.length >= 11 && d.length <= 15 ? d : '';
}
