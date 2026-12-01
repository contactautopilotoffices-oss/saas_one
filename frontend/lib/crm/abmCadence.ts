/**
 * The 8-day ABM cadence, as data.
 *
 * One definition shared by the tracker UI, the tracker API and the call-alert
 * cron, so the playbook people read, the "call now" flag on a row and the
 * notification a BD person receives can never disagree about when a call is
 * due. The day rules mirror the v_abm_due_* and v_abm_call_list views in
 * supabase/migrations/20261126000001_abm_outbound_system.sql.
 *
 * Pure data and arithmetic, no imports.
 */

export type CadenceChannel = 'linkedin' | 'whatsapp' | 'call' | 'system';

export interface CadenceStep {
    /** Day label as shown, e.g. "4–5". */
    day: string;
    /** First day this step can happen, for placing "today" on the timeline. */
    from: number;
    to: number;
    channel: CadenceChannel;
    title: string;
    detail: string;
    /** Who does it. "you" is the step a BD person is accountable for. */
    owner: 'automatic' | 'you';
    ownerNote: string;
}

export const CALL_WINDOW = { from: 4, to: 5 } as const;

export const CADENCE_STEPS: CadenceStep[] = [
    {
        day: '1', from: 1, to: 1, channel: 'linkedin',
        title: 'LinkedIn connection request',
        detail: 'A short, no-pitch invite so the name is familiar before any message lands.',
        owner: 'automatic', ownerNote: 'Sent by Oppora from the connected LinkedIn account',
    },
    {
        day: '2', from: 2, to: 2, channel: 'whatsapp',
        title: 'WhatsApp introduction',
        detail: 'First message. Goes only to HOT and WARM leads with a valid Indian mobile number.',
        owner: 'automatic', ownerNote: 'Sent by the system through AiSensy, checked hourly',
    },
    {
        day: '3+', from: 3, to: 3, channel: 'linkedin',
        title: 'LinkedIn message',
        detail: 'Only once the connection request has been accepted. Never sent to someone who has not accepted.',
        owner: 'automatic', ownerNote: 'Sent by Oppora once the invite is accepted',
    },
    {
        day: '4–5', from: 4, to: 5, channel: 'call',
        title: 'Phone call',
        detail: 'Every HOT lead gets a call inside this two-day window. This is the only step done by a person; everything else sends itself.',
        owner: 'you', ownerNote: 'The BD person who launched the campaign',
    },
    {
        day: '6', from: 6, to: 6, channel: 'whatsapp',
        title: 'Follow-up',
        detail: 'A second WhatsApp, and a LinkedIn follow-up for accepted connections. Sent only if the intro went out.',
        owner: 'automatic', ownerNote: 'WhatsApp by the system, LinkedIn by Oppora',
    },
    {
        day: '8', from: 8, to: 8, channel: 'whatsapp',
        title: 'Final message',
        detail: 'The last touch on both channels. Sent only if the follow-up went out.',
        owner: 'automatic', ownerNote: 'WhatsApp by the system, LinkedIn by Oppora',
    },
    {
        day: '9', from: 9, to: 9, channel: 'system',
        title: 'Park for 60 days',
        detail: 'No reply by day 9 closes the sequence. The lead is rested for 60 days before anyone may contact them again.',
        owner: 'automatic', ownerNote: 'Done by the system',
    },
];

export interface CadenceRule {
    title: string;
    body: string;
    /** "must" rules are obligations; "never" rules are prohibitions. */
    kind: 'must' | 'never' | 'system';
}

export const CADENCE_RULES: CadenceRule[] = [
    {
        kind: 'must',
        title: 'Call every reply the same working day',
        body: 'A reply is the warmest a lead will ever be. Interested or asking a question, they get a call within hours, not tomorrow.',
    },
    {
        kind: 'must',
        title: 'Call HOT leads on day 4 or 5',
        body: 'The call window is two days. After day 5 the moment has passed and the row is marked missed against the campaign owner.',
    },
    {
        kind: 'must',
        title: 'Log every call the moment it ends',
        body: 'Press "Log call" and pick the outcome. An unlogged call looks like a call that never happened, and the alert stays open.',
    },
    {
        kind: 'must',
        title: 'Score leads honestly before import',
        body: 'HOT means a call is owed. WARM gets WhatsApp only. COLD gets no WhatsApp at all. Do not mark everyone HOT.',
    },
    {
        kind: 'never',
        title: 'Never message someone who has replied',
        body: 'The system stops every channel the instant a reply arrives. Do not restart it by hand; pick up the phone instead.',
    },
    {
        kind: 'never',
        title: 'Never contact anyone on the Do Not Contact list',
        body: 'A refusal adds the person automatically. That is permanent and applies to every campaign and every channel.',
    },
    {
        kind: 'never',
        title: 'Never re-import a parked lead early',
        body: 'Day 9 parks a lead for 60 days. Importing them again under a new campaign name to get around it is not allowed.',
    },
    {
        kind: 'never',
        title: 'Never upload numbers you have no right to message',
        body: 'Only business contacts sourced for this purpose. Personal numbers passed along informally do not go in a CSV.',
    },
];

export const HOW_TO_STEPS: { title: string; body: string }[] = [
    {
        title: 'Launch a campaign',
        body: 'Fill in the form below: name it, pick the property, then either let Oppora find decision makers or upload your own CSV.',
    },
    {
        title: 'Check the messages',
        body: 'Open Messages to read exactly what goes out on LinkedIn and WhatsApp, pick an icebreaker, and see how each one looks on the other person\'s screen.',
    },
    {
        title: 'Press Find & run',
        body: 'This imports the leads, starts day 1 for each of them, and launches their LinkedIn sequence in Oppora. Duplicates and Do Not Contact matches are dropped automatically.',
    },
    {
        title: 'Let the sequence work',
        body: 'LinkedIn and WhatsApp both send themselves: the connection request on day 1, messages on days 2, 3, 6 and 8. Nobody has to press anything.',
    },
    {
        title: 'Act on "Calls to make"',
        body: 'When a lead replies, or a HOT lead reaches day 4, they appear at the top of this page and you get a notification. Call them.',
    },
    {
        title: 'Log the call',
        body: 'Pick the outcome on the row. That clears the alert and moves the lead forward in the pipeline.',
    },
];

/** Outcomes offered when logging a call. Stored as abm_leads.call_outcome. */
export const CALL_OUTCOMES = [
    { value: 'connected_interested', label: 'Spoke, interested' },
    { value: 'connected_callback', label: 'Spoke, call back later' },
    { value: 'connected_not_interested', label: 'Spoke, not interested' },
    { value: 'no_answer', label: 'No answer' },
    { value: 'wrong_number', label: 'Wrong number' },
] as const;

export type CallOutcome = (typeof CALL_OUTCOMES)[number]['value'];

export function isCallOutcome(v: unknown): v is CallOutcome {
    return CALL_OUTCOMES.some((o) => o.value === v);
}

export type CallStatus =
    /** A call is owed right now. */
    | { state: 'due'; reason: 'replied' | 'hot_window'; daysLeft: number | null }
    /** HOT lead, window not open yet. */
    | { state: 'upcoming'; opensInDays: number }
    /** HOT lead whose day 4–5 window closed without a call. */
    | { state: 'missed' }
    | { state: 'done' }
    | null;

const CLOSED_STAGES = ['dnc', 'closed_won', 'closed_lost'];

/**
 * Whether a call is owed on this lead, and why.
 *
 * Mirrors v_abm_call_list: anyone who replied is callable whatever the day,
 * and a HOT lead is callable on days 4 and 5. A lead with no phone, or one
 * that is closed or on the Do Not Contact list, is never a call.
 */
export function callStatus(lead: {
    score: string | null;
    stage: string | null;
    day: number | null;
    has_phone: boolean;
    replied_at: string | null;
    called_at: string | null;
}): CallStatus {
    if (CLOSED_STAGES.includes(lead.stage || '')) return null;
    if (lead.called_at) return { state: 'done' };
    if (!lead.has_phone) return null;

    if (lead.replied_at) return { state: 'due', reason: 'replied', daysLeft: null };

    if (lead.score !== 'HOT' || lead.day === null) return null;
    if (lead.day < CALL_WINDOW.from) return { state: 'upcoming', opensInDays: CALL_WINDOW.from - lead.day };
    if (lead.day <= CALL_WINDOW.to) {
        return { state: 'due', reason: 'hot_window', daysLeft: CALL_WINDOW.to - lead.day };
    }
    return { state: 'missed' };
}

/**
 * Which day of the sequence a lead is on. Day 1 is the day they were imported.
 * Matches abm_day() in the database, which counts whole calendar days.
 */
export function sequenceDay(sequenceStart: string | null, now: Date = new Date()): number | null {
    if (!sequenceStart) return null;
    const start = new Date(`${sequenceStart.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(start.getTime())) return null;
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return Math.floor((todayUtc - start.getTime()) / 86_400_000) + 1;
}
