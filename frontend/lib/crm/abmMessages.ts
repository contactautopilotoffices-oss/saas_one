/**
 * Every message the ABM cadence sends, on both channels, as data.
 *
 * One file read by the Messages section on the tracker (what people see and
 * edit), by the API that saves edits (validation), and by the code that
 * builds the LinkedIn sequence and fills the WhatsApp variables at send time.
 * The preview on screen and the message a prospect receives are rendered by
 * the same function, so they cannot drift apart.
 *
 * The two channels work differently, and the UI has to be honest about it:
 *
 *   LinkedIn  The wording is ours. It is written into an Oppora sequence each
 *             time a campaign is run, so it can be edited freely here.
 *
 *   WhatsApp  The wording is a template Meta has approved in AiSensy. It
 *             cannot be changed from this app; changing it means submitting a
 *             new template for approval. Only the numbered variables are
 *             ours, and the third one is the icebreaker.
 *
 * Pure data and string handling, no imports.
 */

/* ------------------------------------------------------------------ *
 * Variables
 * ------------------------------------------------------------------ */

export interface MessageVariable {
    token: string;
    label: string;
    /** Where the value comes from. */
    source: string;
    sample: string;
}

export const MESSAGE_VARIABLES: MessageVariable[] = [
    { token: '{first_name}', label: 'First name', source: 'The lead', sample: 'Asha' },
    { token: '{company}', label: 'Company', source: 'The lead', sample: 'Orgful Technologies' },
    { token: '{area}', label: 'Area', source: 'The campaign: its property, or its target area', sample: 'Andheri East' },
    { token: '{icebreaker}', label: 'Icebreaker', source: 'The icebreaker chosen above', sample: 'hiring across several roles right now' },
];

const KNOWN_TOKENS = MESSAGE_VARIABLES.map((v) => v.token.slice(1, -1));

export interface SampleLead {
    first_name: string;
    company: string;
}

export const SAMPLE_LEAD: SampleLead = { first_name: 'Asha', company: 'Orgful Technologies' };
export const DEFAULT_AREA = 'Andheri East';

/* ------------------------------------------------------------------ *
 * Icebreakers
 *
 * An icebreaker completes the sentence "{company} is ...". That shape is
 * fixed by the approved WhatsApp template ("I am reaching out because {{2}}
 * is {{3}}."), so it is the same clause on both channels: lower case, no
 * full stop, reading naturally after "is".
 * ------------------------------------------------------------------ */

export const DEFAULT_ICEBREAKER = 'the kind of team we usually host';
export const ICEBREAKER_MAX = 90;

export const ICEBREAKER_PRESETS: { group: string; lines: string[] }[] = [
    {
        group: 'Founders and CXOs',
        lines: [
            'hiring across several roles right now',
            'growing quickly after a recent raise',
            'still working out of a coworking space',
        ],
    },
    {
        group: 'Admin and operations',
        lines: [
            'managing its office upkeep in house at the moment',
            'running several vendor contracts for one floor',
        ],
    },
    {
        group: 'HR',
        lines: [
            'hiring in Andheri and competing on commute',
            'bringing people back to office more days a week',
        ],
    },
    {
        group: 'Finance',
        lines: [
            'carrying a large security deposit on its current space',
            'paying for more square feet than it uses',
        ],
    },
    {
        group: 'Safe for anyone',
        lines: [DEFAULT_ICEBREAKER, 'at the size where a private office starts to make sense'],
    },
];

/**
 * Tidy an icebreaker into the shape the sentence needs, or reject it.
 * Returns the cleaned clause, or null with the reason in `problem`.
 */
export function checkIcebreaker(raw: string): { ok: true; value: string } | { ok: false; problem: string } {
    let v = String(raw ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
    // People type it as a sentence; the template supplies the full stop.
    v = v.replace(/[.!]+$/, '').trim();
    v = v.replace(/^(is|are)\s+/i, '');
    if (!v) return { ok: false, problem: 'Write a few words, or pick one from the list.' };
    if (v.length > ICEBREAKER_MAX) return { ok: false, problem: `Keep it under ${ICEBREAKER_MAX} characters. It is one clause, not a sentence.` };
    if (/[{}]/.test(v)) return { ok: false, problem: 'An icebreaker cannot contain a variable. It already follows the company name.' };
    if (/https?:|www\./i.test(v)) return { ok: false, problem: 'No links in an icebreaker.' };
    // The clause follows "{company} is", so it starts in lower case.
    v = v.charAt(0).toLowerCase() + v.slice(1);
    return { ok: true, value: v };
}

/* ------------------------------------------------------------------ *
 * LinkedIn: editable
 * ------------------------------------------------------------------ */

export type LinkedinKey = 'li_connect' | 'li_message' | 'li_followup' | 'li_final';

export interface LinkedinTemplate {
    key: LinkedinKey;
    day: string;
    label: string;
    /** What LinkedIn does with it, in plain words. */
    note: string;
    /** Hard limit on the rendered text. */
    limit: number;
    body: string;
}

export const LINKEDIN_INVITE_LIMIT = 300;
export const LINKEDIN_MESSAGE_LIMIT = 2000;

export const DEFAULT_LINKEDIN: LinkedinTemplate[] = [
    {
        key: 'li_connect', day: '1', label: 'Connection request',
        note: 'The note attached to the invite. LinkedIn cuts it off at 300 characters.',
        limit: LINKEDIN_INVITE_LIMIT,
        body: 'Hi {first_name}, I run managed private offices in {area}. Reaching out because {company} is {icebreaker}. Happy to connect either way.',
    },
    {
        key: 'li_message', day: '3', label: 'First message',
        note: 'Sent only after they accept the connection request.',
        limit: LINKEDIN_MESSAGE_LIMIT,
        body:
            'Thanks for connecting, {first_name}.\n\n' +
            'Quick context on what we do: we run fully managed private offices in {area}. Furnished, with internet, housekeeping and maintenance all handled, on flexible terms.\n\n' +
            'If {company} is thinking about a move, an expansion, or getting out of a coworking space in the next few months, I can share a couple of options with pricing. Worth a look?',
    },
    {
        key: 'li_followup', day: '6', label: 'Follow-up',
        note: 'Sent in the same conversation if there has been no reply.',
        limit: LINKEDIN_MESSAGE_LIMIT,
        body:
            'Hi {first_name}, following up on my note.\n\n' +
            'If office space is not on the table for {company} right now, say so and I will leave it. If it might be in the next few months, I will send a short list with pricing so you have it when you need it.',
    },
    {
        key: 'li_final', day: '8', label: 'Final message',
        note: 'The last LinkedIn touch. Nothing is sent after this.',
        limit: LINKEDIN_MESSAGE_LIMIT,
        body:
            'Hi {first_name}, I will stop here so I am not cluttering your inbox.\n\n' +
            'If {company} looks at space in {area} later on, we are easy to find. Good luck with the rest of the year.',
    },
];

export const LINKEDIN_KEYS = DEFAULT_LINKEDIN.map((t) => t.key);

/** Saved edits: only the bodies that differ from the defaults. */
export type LinkedinOverrides = Partial<Record<LinkedinKey, string>>;

export function linkedinTemplates(overrides?: LinkedinOverrides | null): LinkedinTemplate[] {
    return DEFAULT_LINKEDIN.map((t) => {
        const o = overrides?.[t.key];
        return typeof o === 'string' && o.trim() ? { ...t, body: o } : t;
    });
}

/* ------------------------------------------------------------------ *
 * WhatsApp: locked wording, our variables
 * ------------------------------------------------------------------ */

export interface WhatsappTemplate {
    key: 'wa_intro' | 'wa_followup' | 'wa_final';
    /** The AiSensy campaign the cadence calls. */
    template: string;
    day: string;
    label: string;
    body: string;
    buttons: string[];
    /** What each numbered variable is filled with, in order. */
    variables: { n: number; filledWith: string; token: string }[];
}

export const WHATSAPP_TEMPLATES: WhatsappTemplate[] = [
    {
        key: 'wa_intro', template: 'abm_intro_v1', day: '2', label: 'Introduction',
        body:
            'Hi {{1}}, this is Veer from Autopilot Offices.\n\n' +
            'We run fully managed private offices in Andheri East. Furnished and ready to move into, with internet, housekeeping and maintenance all handled, on flexible terms.\n\n' +
            'I am reaching out because {{2}} is {{3}}.\n\n' +
            'Would it help if I shared two or three options with pricing?',
        buttons: ['Yes, share options', 'Not right now'],
        variables: [
            { n: 1, filledWith: 'First name', token: '{first_name}' },
            { n: 2, filledWith: 'Company', token: '{company}' },
            { n: 3, filledWith: 'Icebreaker', token: '{icebreaker}' },
        ],
    },
    {
        key: 'wa_followup', template: 'abm_followup_v1', day: '6', label: 'Follow-up',
        body:
            'Hi {{1}}, following up on my note about managed offices in Andheri East.\n\n' +
            'If the timing is not right I will leave it there. If it is, I can send a short list of options for {{2}} with pricing and availability.',
        buttons: ['Send me options', 'Not right now'],
        variables: [
            { n: 1, filledWith: 'First name', token: '{first_name}' },
            { n: 2, filledWith: 'Company', token: '{company}' },
        ],
    },
    {
        key: 'wa_final', template: 'abm_final_v1', day: '8', label: 'Final message',
        body:
            'Hi {{1}}, last note from me on this.\n\n' +
            'If {{2}} starts looking at office space later this year, keep us in mind. We are in Andheri East, fully managed, flexible terms. I will stop messaging here.',
        buttons: ['Keep me posted', 'Remove me'],
        variables: [
            { n: 1, filledWith: 'First name', token: '{first_name}' },
            { n: 2, filledWith: 'Company', token: '{company}' },
        ],
    },
];

/* ------------------------------------------------------------------ *
 * Rendering
 * ------------------------------------------------------------------ */

export interface RenderValues {
    first_name?: string;
    company?: string;
    area?: string;
    icebreaker?: string;
}

/**
 * Fill {tokens}. A token with no value supplied is left in place, which is
 * how the campaign-level values ({area}, {icebreaker}) are filled here while
 * the per-lead ones ({first_name}, {company}) are passed through for Oppora
 * to fill for each person.
 */
export function render(body: string, values: RenderValues): string {
    return body.replace(/\{([a-z_]+)\}/g, (whole, name: string) => {
        const v = (values as Record<string, string | undefined>)[name];
        return typeof v === 'string' && v.length > 0 ? v : whole;
    });
}

/** Fill a WhatsApp template's {{n}} variables the way the cadence does. */
export function renderWhatsapp(t: WhatsappTemplate, values: RenderValues): string {
    const byToken: Record<string, string | undefined> = {
        '{first_name}': values.first_name, '{company}': values.company, '{icebreaker}': values.icebreaker,
    };
    return t.body.replace(/\{\{(\d)\}\}/g, (whole, n: string) => {
        const v = t.variables.find((x) => x.n === Number(n));
        return (v && byToken[v.token]) || whole;
    });
}

/** The icebreaker a lead actually gets: its own if it has one, else the campaign's, else the safe default. */
export function icebreakerFor(leadWhyNow: string | null | undefined, campaignIcebreaker: string | null | undefined): string {
    const own = (leadWhyNow || '').trim();
    if (own) return own;
    const chosen = (campaignIcebreaker || '').trim();
    return chosen || DEFAULT_ICEBREAKER;
}

/* ------------------------------------------------------------------ *
 * Validation
 * ------------------------------------------------------------------ */

export interface TemplateProblem {
    key: LinkedinKey;
    problem: string;
}

/** Worst-case lengths used to check a limit before real names are known. */
const LONG_LEAD = { first_name: 'Christopher', company: 'Brandscapes Worldwide Private Limited' };

export function validateLinkedin(overrides: LinkedinOverrides, icebreaker?: string | null): TemplateProblem[] {
    const problems: TemplateProblem[] = [];
    for (const t of linkedinTemplates(overrides)) {
        const body = t.body;
        if (!body.trim()) { problems.push({ key: t.key, problem: 'This message is empty.' }); continue; }

        // Checked first: it is the likelier slip, and the generic message below
        // would only say "{1} is not a variable".
        if (/\{\{|\}\}/.test(body)) {
            problems.push({ key: t.key, problem: 'Use single braces, like {first_name}. Double braces are the WhatsApp style.' });
            continue;
        }

        const unknown = Array.from(new Set(Array.from(body.matchAll(/\{([^{}]*)\}/g)).map((m) => m[1])))
            .filter((name) => !KNOWN_TOKENS.includes(name));
        if (unknown.length > 0) {
            const first = unknown[0];
            problems.push({
                key: t.key,
                problem: /\|/.test(first)
                    ? `"{${first}}" has a fallback value. Names and companies must never have one: a wrong guess reaches a real person.`
                    : `"{${first}}" is not a variable. Use one of ${MESSAGE_VARIABLES.map((v) => v.token).join(', ')}.`,
            });
            continue;
        }
        if (!body.includes('{first_name}')) {
            problems.push({ key: t.key, problem: 'Address the person: include {first_name}.' });
            continue;
        }

        const worst = render(body, { ...LONG_LEAD, area: 'Andheri East, Mumbai', icebreaker: icebreakerFor(null, icebreaker) });
        if (worst.length > t.limit) {
            problems.push({
                key: t.key,
                problem: `Too long: about ${worst.length} characters once a long name and company are filled in. The limit is ${t.limit}.`,
            });
        }
    }
    return problems;
}
