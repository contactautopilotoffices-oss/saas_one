import { OPPORA_INDUSTRIES } from './opporaIndustries';

/**
 * The ideal customer profile (ICP) for one ABM campaign.
 *
 * Until now the prompt on the launch form was a sentence nobody read: the
 * Oppora search only ever used "decision makers in Mumbai", so whoever typed
 * "SaaS teams of 20 to 80 moving out of coworking" got founders of jewellery
 * shops and Accenture MDs. This turns the prompt into explicit filters that
 * a senior person can read, correct and approve before a credit is spent.
 *
 * Every list value here must be a string Oppora's discover_people accepts
 * exactly. A misspelt value does not error, it silently finds nobody, so
 * sanitizeIcp() drops anything that is not on Oppora's own lists.
 */

/** Company headcount buckets, exactly as Oppora spells them. */
export const EMPLOYEE_BUCKETS = ['2-10', '11-50', '51-200', '201-500', '501-1000', '1001-5000', '5001-10000', '10001+'] as const;

/** Seniority, from get_available_management_levels. */
export const MANAGEMENT_LEVELS = [
    'C-Level', 'Owner / Partner', 'Vice President', 'Director', 'Experienced Manager',
    'Entry Level Manager', 'Senior', 'Strategic', 'Entry', 'In Training',
] as const;

/** Departments, from get_available_departments. */
export const DEPARTMENTS = [
    'Operations', 'Finance', 'Human Resources', 'Engineering', 'Sales', 'Marketing',
    'Product Management', 'Consulting', 'Customer Success and Support', 'Legal', 'Research', 'Arts and Design',
] as const;

/** Years in the workforce, the labels discover_people takes. */
export const YEARS_EXPERIENCE = ['Less than 1 year', '1 to 2 years', '3 to 5 years', '6 to 10 years', 'More than 10 years'] as const;

export { OPPORA_INDUSTRIES };

export interface AbmIcp {
    /** One plain sentence: who, how big, where, why now. */
    summary: string;
    /** Desks the target company would need. Read by people, not by Oppora. */
    seats_min: number | null;
    seats_max: number | null;
    employee_count: string[];
    management_levels: string[];
    departments: string[];
    /** Job titles to look for (fuzzy match). */
    titles: string[];
    exclude_titles: string[];
    industries: string[];
    exclude_industries: string[];
    /** Where the person sits, e.g. "Mumbai, India". */
    locations: string[];
    /** Where the company is headquartered, when that matters. */
    company_hq_locations: string[];
    exclude_companies: string[];
    exclude_keywords: string[];
    years_experience: string[];
    /** Only people who changed jobs recently: new leaders often relook at premises. */
    recently_changed_jobs: boolean;
    /**
     * Why-now signals the campaign is betting on (hiring, funding, lease
     * ending, outgrowing coworking). Oppora cannot filter on these; they are
     * for the reviewer and for choosing the icebreaker.
     */
    triggers: string[];
    /** Anything else the reviewer should know. */
    notes: string;
}

const LIMITS = { list: 25, text: 60, summary: 300, notes: 600 };

/** Coworking and managed-office operators: competitors, never customers. */
export const COMPETITOR_COMPANIES = [
    'WeWork', 'Awfis', 'Smartworks', 'IndiQube', '91springboard', 'Regus', 'IWG', 'BHIVE Workspace',
    'Table Space', 'CoWrks', 'Innov8', 'Simpliwork', 'The Executive Centre', 'Spaces', 'Qdesq',
];

/**
 * Sectors that do not rent a private office in Andheri: government, courts,
 * schools, places of worship, hospitals, and the landlords and brokers we
 * compete with.
 */
export const DEFAULT_EXCLUDED_INDUSTRIES = [
    'Government Administration', 'Armed Forces', 'Legislative Offices', 'Administration of Justice',
    'Law Enforcement', 'Courts of Law', 'Correctional Institutions', 'Public Safety',
    'Primary and Secondary Education', 'Higher Education', 'Religious Institutions',
    'Hospitals', 'Hospitals and Health Care',
    'Leasing Non-residential Real Estate', 'Real Estate Agents and Brokers',
];

/** Titles that look senior in a search but never sign for an office. */
export const DEFAULT_EXCLUDED_TITLES = [
    'Intern', 'Student', 'Trainee', 'Freelancer', 'Freelance', 'Volunteer', 'Retired',
    'Advisor', 'Independent Consultant', 'Board Member', 'Angel Investor', 'Mentor', 'Professor', 'Teacher',
];

/**
 * Knowledge-work sectors whose teams sit at desks: the companies a managed
 * private office suits best. A starting point for the reviewer, not a rule.
 */
export const OFFICE_HEAVY_INDUSTRIES = [
    'Software Development', 'Technology, Information and Internet', 'IT Services and IT Consulting',
    'Financial Services', 'Business Consulting and Services', 'Marketing Services', 'Advertising Services',
    'Accounting', 'Legal Services', 'Design Services', 'E-Learning Providers', 'Internet Marketplace Platforms',
    'Human Resources Services', 'Media Production', 'Investment Management',
];

/** Who usually decides on premises at a 10 to 200 person company. */
export const OFFICE_DECISION_TITLES = [
    'Founder', 'Co-Founder', 'CEO', 'COO', 'CFO', 'Managing Director', 'Director',
    'Head of Operations', 'Head of Administration', 'Head of HR', 'Country Manager',
];

export function emptyIcp(): AbmIcp {
    return {
        summary: '', seats_min: null, seats_max: null,
        employee_count: [], management_levels: [], departments: [], titles: [], exclude_titles: [],
        industries: [], exclude_industries: [], locations: [], company_hq_locations: [],
        exclude_companies: [], exclude_keywords: [], years_experience: [], recently_changed_jobs: false,
        triggers: [], notes: '',
    };
}

/**
 * The house ICP for a managed private office in Andheri: teams of roughly
 * 10 to 150 desks, the people who sign for premises, office-heavy sectors,
 * in Mumbai, minus competitors and sectors that never rent.
 */
export function defaultIcp(): AbmIcp {
    return {
        ...emptyIcp(),
        summary: 'Founders and operations heads of 11 to 200 person knowledge-work companies in Mumbai who need 10 to 150 desks.',
        seats_min: 10,
        seats_max: 150,
        employee_count: ['11-50', '51-200'],
        management_levels: ['C-Level', 'Owner / Partner', 'Vice President', 'Director'],
        industries: [...OFFICE_HEAVY_INDUSTRIES],
        exclude_industries: [...DEFAULT_EXCLUDED_INDUSTRIES],
        exclude_titles: [...DEFAULT_EXCLUDED_TITLES],
        exclude_companies: [...COMPETITOR_COMPANIES],
        locations: ['Mumbai, India'],
        triggers: ['Hiring in Mumbai', 'Outgrowing a coworking space'],
    };
}

function text(v: unknown, max: number): string {
    // No braces: these strings can end up near message templates, where
    // {company} is a variable.
    return String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[{}<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function freeList(v: unknown): string[] {
    const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;\n]/) : [];
    const out: string[] = [];
    for (const item of raw) {
        const t = text(item, LIMITS.text);
        if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
        if (out.length >= LIMITS.list) break;
    }
    return out;
}

/** Keep only values on an allowed list, matched case-insensitively, in the list's own spelling. */
function allowedList(v: unknown, allowed: readonly string[]): string[] {
    const byLower = new Map(allowed.map((a) => [a.toLowerCase(), a]));
    const out: string[] = [];
    for (const item of freeList(v)) {
        const hit = byLower.get(item.toLowerCase());
        if (hit && !out.includes(hit)) out.push(hit);
    }
    return out;
}

function seat(v: unknown): number | null {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) && n > 0 && n <= 5000 ? n : null;
}

/**
 * Coerce anything (a saved row, a form, a model's JSON) into a valid ICP.
 * Values Oppora would not recognise are dropped, not guessed at.
 */
export function sanitizeIcp(raw: unknown): AbmIcp {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    let seatsMin = seat(r.seats_min);
    let seatsMax = seat(r.seats_max);
    if (seatsMin && seatsMax && seatsMin > seatsMax) [seatsMin, seatsMax] = [seatsMax, seatsMin];
    return {
        summary: text(r.summary, LIMITS.summary),
        seats_min: seatsMin,
        seats_max: seatsMax,
        employee_count: allowedList(r.employee_count, EMPLOYEE_BUCKETS),
        management_levels: allowedList(r.management_levels, MANAGEMENT_LEVELS),
        departments: allowedList(r.departments, DEPARTMENTS),
        titles: freeList(r.titles),
        exclude_titles: freeList(r.exclude_titles),
        industries: allowedList(r.industries, OPPORA_INDUSTRIES),
        exclude_industries: allowedList(r.exclude_industries, OPPORA_INDUSTRIES),
        locations: freeList(r.locations),
        company_hq_locations: freeList(r.company_hq_locations),
        exclude_companies: freeList(r.exclude_companies),
        exclude_keywords: freeList(r.exclude_keywords),
        years_experience: allowedList(r.years_experience, YEARS_EXPERIENCE),
        recently_changed_jobs: r.recently_changed_jobs === true,
        triggers: freeList(r.triggers).slice(0, 8),
        notes: String(r.notes ?? '').replace(/[{}<>]/g, '').trim().slice(0, LIMITS.notes),
    };
}

/** Rough desks-to-headcount fit: which buckets can hold a team needing these seats. */
export function bucketsForSeats(min: number | null, max: number | null): string[] {
    if (!min && !max) return [];
    const lo = min ?? 1;
    const hi = max ?? lo;
    // A company needs desks for most, not all, of its people; allow up to
    // about twice the desks in headcount (hybrid teams, field staff).
    const ranges: [string, number, number][] = [
        ['2-10', 2, 10], ['11-50', 11, 50], ['51-200', 51, 200], ['201-500', 201, 500],
        ['501-1000', 501, 1000], ['1001-5000', 1001, 5000],
    ];
    return ranges.filter(([, a, b]) => b >= lo && a <= hi * 2).map(([k]) => k);
}

export interface IcpCheck {
    level: 'block' | 'warn';
    message: string;
}

/**
 * Quality checks a reviewer sees next to the ICP. 'block' means the search
 * cannot run as written; 'warn' means it will run but probably badly.
 */
export function checkIcp(icp: AbmIcp): IcpCheck[] {
    const out: IcpCheck[] = [];
    const block = (message: string) => out.push({ level: 'block', message });
    const warn = (message: string) => out.push({ level: 'warn', message });

    if (!icp.summary.trim()) block('Write the one-line ICP so the reviewer knows what this campaign is for.');
    if (icp.locations.length === 0) block('Pick at least one location. Without one Oppora searches the whole world.');
    if (icp.management_levels.length === 0 && icp.titles.length === 0) {
        block('Pick a seniority or some job titles, or the search returns everyone from interns up.');
    }
    if (icp.employee_count.length === 0) {
        warn('No company size chosen. A managed office suits teams of about 10 to 200; leave this empty and you will get solo founders and large corporates too.');
    }
    if (icp.employee_count.some((b) => ['1001-5000', '5001-10000', '10001+'].includes(b))) {
        warn('Companies above 1,000 people usually lease whole floors through brokers and a central real estate team. Expect low reply rates.');
    }
    if (icp.employee_count.includes('2-10')) {
        warn('Teams under 10 usually want a few coworking seats, not a private office.');
    }
    const fit = bucketsForSeats(icp.seats_min, icp.seats_max);
    if (fit.length && icp.employee_count.length && !icp.employee_count.some((b) => fit.includes(b))) {
        warn(`The company sizes chosen do not match the desks needed (${icp.seats_min ?? '?'} to ${icp.seats_max ?? '?'}). Sizes that fit: ${fit.join(', ')}.`);
    }
    if (icp.industries.length === 0) warn('No industries chosen. The search will include factories, shops and clinics that do not need desks.');
    if (icp.industries.length > 15) warn('More than 15 industries is close to no filter at all. Pick the ones this property actually suits.');
    if (icp.titles.length && icp.management_levels.length) {
        warn('Titles and seniority are both set, and a person must match both. If results come back thin, clear one of them.');
    }
    if (icp.departments.length && icp.management_levels.some((l) => l === 'C-Level' || l === 'Owner / Partner')) {
        warn('Founders and CEOs often have no department on LinkedIn, so a department filter can hide them.');
    }
    const clash = icp.industries.filter((i) => icp.exclude_industries.includes(i));
    if (clash.length) block(`These industries are both included and excluded: ${clash.join(', ')}.`);
    if (!icp.exclude_companies.some((c) => COMPETITOR_COMPANIES.includes(c))) {
        warn('Coworking operators are not excluded. Their staff will show up as leads.');
    }
    if (icp.exclude_titles.length === 0) warn('No titles excluded. Interns, students and advisors with senior-sounding titles will slip in.');
    if (icp.triggers.length === 0) warn('No why-now signal. Say why these companies would move now; it decides the icebreaker.');
    return out;
}

export function icpBlocked(icp: AbmIcp): boolean {
    return checkIcp(icp).some((c) => c.level === 'block');
}

/**
 * The discover_people arguments for this ICP. Empty filters are left out
 * rather than sent as empty lists, which Oppora can read as "match none".
 */
export function icpToDiscoverArgs(icp: AbmIcp): Record<string, unknown> {
    const args: Record<string, unknown> = {};
    const put = (key: string, v: string[]) => { if (v.length) args[key] = v; };
    put('employee_count', icp.employee_count);
    put('management_levels', icp.management_levels);
    put('departments', icp.departments);
    put('title', icp.titles);
    put('exclude_titles', icp.exclude_titles);
    put('company_industries', icp.industries);
    put('exclude_industries', icp.exclude_industries);
    put('location', icp.locations);
    put('company_hq_location', icp.company_hq_locations);
    put('exclude_companies', icp.exclude_companies);
    put('exclude_keywords', icp.exclude_keywords);
    put('years_experience', icp.years_experience);
    if (icp.recently_changed_jobs) args.recently_changed_jobs = true;
    return args;
}

/** The ICP as short labelled lines, for the review panel and the run page. */
export function describeIcp(icp: AbmIcp): { label: string; value: string }[] {
    const join = (v: string[]) => v.join(', ');
    const rows: { label: string; value: string }[] = [];
    const add = (label: string, value: string) => { if (value) rows.push({ label, value }); };
    add('Desks needed', icp.seats_min || icp.seats_max ? `${icp.seats_min ?? '?'} to ${icp.seats_max ?? '?'}` : '');
    add('Company size', icp.employee_count.length ? `${join(icp.employee_count)} employees` : 'Any');
    add('Seniority', join(icp.management_levels) || 'Any');
    add('Job titles', join(icp.titles));
    add('Departments', join(icp.departments));
    add('Industries', join(icp.industries) || 'Any');
    add('Location', join(icp.locations));
    add('Company HQ', join(icp.company_hq_locations));
    add('Experience', join(icp.years_experience));
    add('Signal', icp.recently_changed_jobs ? 'Only people who changed jobs recently' : '');
    add('Why now', join(icp.triggers));
    add('Excluded industries', join(icp.exclude_industries));
    add('Excluded titles', join(icp.exclude_titles));
    add('Excluded companies', join(icp.exclude_companies));
    add('Excluded keywords', join(icp.exclude_keywords));
    add('Notes', icp.notes);
    return rows;
}

/** Review states for a campaign request. Only 'approved' can run. */
export type ReviewStatus = 'draft' | 'in_review' | 'changes_requested' | 'approved';

export const REVIEW_LABELS: Record<ReviewStatus, string> = {
    draft: 'Draft',
    in_review: 'Waiting for review',
    changes_requested: 'Changes requested',
    approved: 'Approved',
};

export function isReviewStatus(v: unknown): v is ReviewStatus {
    return v === 'draft' || v === 'in_review' || v === 'changes_requested' || v === 'approved';
}

/** A draft can be edited by its team until it is sent for review. */
export function canEditDraft(status: ReviewStatus): boolean {
    return status === 'draft' || status === 'changes_requested';
}

export type ReviewAction = 'submit' | 'approve' | 'request_changes' | 'reopen';

/**
 * The review rules in one place, so the API and the tests agree.
 *
 *   draft / changes_requested --submit--> in_review           (anyone on the team)
 *   in_review --approve--> approved                           (a CRM admin who did not write it)
 *   in_review --request_changes--> changes_requested          (the same reviewer, with a note)
 *   in_review / approved --reopen--> draft                    (to edit; an approved draft must be reviewed again)
 *
 * The author can never approve their own draft: the point of the review is
 * a second pair of eyes before credits are spent and people are contacted.
 */
export function reviewTransition(
    current: ReviewStatus,
    action: ReviewAction,
    who: { isAuthor: boolean; isAdmin: boolean; hasRun: boolean; note?: string | null }
): { ok: true; next: ReviewStatus } | { ok: false; error: string } {
    switch (action) {
        case 'submit':
            if (!canEditDraft(current)) return { ok: false, error: `It is already ${REVIEW_LABELS[current].toLowerCase()}.` };
            return { ok: true, next: 'in_review' };
        case 'approve':
            if (current !== 'in_review') return { ok: false, error: 'Only a draft waiting for review can be approved.' };
            if (!who.isAdmin) return { ok: false, error: 'Only a CRM admin can approve a campaign.' };
            if (who.isAuthor) return { ok: false, error: 'You wrote this draft, so someone else has to approve it.' };
            return { ok: true, next: 'approved' };
        case 'request_changes':
            if (current !== 'in_review') return { ok: false, error: 'Only a draft waiting for review can be sent back.' };
            if (!who.isAdmin) return { ok: false, error: 'Only a CRM admin can review a campaign.' };
            if (who.isAuthor) return { ok: false, error: 'You wrote this draft, so someone else has to review it.' };
            if (!who.note?.trim()) return { ok: false, error: 'Say what needs to change.' };
            return { ok: true, next: 'changes_requested' };
        case 'reopen':
            if (who.hasRun) return { ok: false, error: 'This campaign has already run, so it can no longer be edited.' };
            if (current !== 'in_review' && current !== 'approved') return { ok: false, error: 'It is already editable.' };
            return { ok: true, next: 'draft' };
    }
}
