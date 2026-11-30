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

export type OutreachBand = (typeof OUTREACH_BANDS)[number]['value'];

export function findBand(value: string) {
    return OUTREACH_BANDS.find((b) => b.value === value) ?? null;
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

/** Upper-bound estimate for a band. Always estimates against the band's max. */
export function estimateCredits(band: OutreachBand | string): CreditEstimate | null {
    const b = findBand(band);
    if (!b) return null;

    const a = CREDIT_ASSUMPTIONS;
    const discoveryPages = Math.max(1, Math.ceil(b.max / a.discoveryPageSize));
    const discovery = discoveryPages * a.discoveryCreditsPerPage;
    const email = b.max * a.emailLookupCreditsPerLead;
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
            { label: `Email lookup, up to ${b.max} leads`, credits: email, confirmed: false },
            { label: `Phone lookup, up to ${b.max} leads`, credits: phone, confirmed: false },
        ],
    };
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
