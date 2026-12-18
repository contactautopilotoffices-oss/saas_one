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
    /** stopped_reason, when the caller has it: a lead a person paused or stopped is never a call. */
    stopped_reason?: string | null;
}): CallStatus {
    if (CLOSED_STAGES.includes(lead.stage || '')) return null;
    const r = (lead.stopped_reason || '').toLowerCase();
    if (r.startsWith('paused: ') || r.startsWith('stopped: ')) return null;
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

/*
 * ---------------------------------------------------------------------------
 * Pausing and stopping one prospect.
 *
 * The cadence already has one off switch: abm_leads.stopped_at. Every
 * WhatsApp queue reads abm_is_live(), which is false once stopped_at is set,
 * so a lead with stopped_at never gets another message. A reply sets it too,
 * with a stopped_reason beginning "replied:".
 *
 * A person pausing or stopping a lead uses the same switch, told apart by the
 * start of stopped_reason. That needs no change to the ABM database, and it
 * means the hourly sender cannot miss a hold, because it already obeys this
 * column.
 * ---------------------------------------------------------------------------
 */

export const HOLD_PREFIX = { paused: 'paused: ', stopped: 'stopped: ' } as const;
export type LeadHold = 'paused' | 'stopped' | 'replied' | 'ended' | null;

/** Why a lead is not being messaged, read from stopped_reason. */
export function leadHold(lead: { stopped_at: string | null; stopped_reason: string | null }): LeadHold {
    if (!lead.stopped_at) return null;
    const r = (lead.stopped_reason || '').toLowerCase();
    if (r.startsWith(HOLD_PREFIX.paused)) return 'paused';
    if (r.startsWith(HOLD_PREFIX.stopped)) return 'stopped';
    if (r.startsWith('replied')) return 'replied';
    return 'ended';
}

/** The reason a person typed, without the prefix. */
export function holdNote(stoppedReason: string | null): string {
    const r = stoppedReason || '';
    for (const p of Object.values(HOLD_PREFIX)) if (r.toLowerCase().startsWith(p)) return r.slice(p.length);
    return r;
}

/** Reasons offered when stopping a prospect. "other" asks for words. */
export const STOP_REASONS = [
    { value: 'replied_interested', label: 'They replied and are interested' },
    { value: 'replied_not_interested', label: 'They replied, not interested' },
    { value: 'asked_no_contact', label: 'They asked not to be contacted' },
    { value: 'wrong_person', label: 'Wrong person or wrong company' },
    { value: 'existing_client', label: 'Already a client or in talks' },
    { value: 'handled_offline', label: 'Being handled directly by the team' },
    { value: 'other', label: 'Something else' },
] as const;

/**
 * Days to push sequence_start forward when a paused lead is resumed, so the
 * cadence carries on from where it stopped instead of firing every missed
 * touch at once. Whole calendar days, like abm_day().
 */
export function pausedDays(pausedAt: string, now: Date = new Date()): number {
    const p = new Date(pausedAt);
    if (Number.isNaN(p.getTime())) return 0;
    const a = Date.UTC(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate());
    const b = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return Math.max(0, Math.floor((b - a) / 86_400_000));
}

export function shiftDate(isoDate: string, days: number): string {
    const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/*
 * ---------------------------------------------------------------------------
 * One prospect's plan: every touch, done or still to come.
 * ---------------------------------------------------------------------------
 */

export type StepState =
    | 'done'      // it happened
    | 'due'       // it should happen today (or is waiting on its turn)
    | 'upcoming'  // a later day
    | 'held'      // would happen, but the lead is paused or stopped
    | 'skipped'   // will never happen for this person, with the reason
    | 'missed';   // its window passed without it

export interface PlanStep {
    key: string;
    day: string;
    channel: CadenceChannel;
    title: string;
    state: StepState;
    /** When it happened, or plain words on why not. */
    note: string;
    at?: string | null;
}

/** What Oppora knows about this person's LinkedIn steps. */
export interface LinkedinProgress {
    actions: string[];
    connection: string | null;  // not_sent, pending, connected, ...
    current_step: string | null;
    next_action_at: string | null;
    status: string | null;      // waiting, completed, stopped, ...
    stopped_reason: string | null;
}

export interface PlanLead {
    score: string | null;
    phone: string | null;
    linkedin_url: string | null;
    stage: string | null;
    sequence_start: string | null;
    stopped_at: string | null;
    stopped_reason: string | null;
    replied_at: string | null;
    reply_channel?: string | null;
    called_at: string | null;
    call_outcome?: string | null;
    wa_intro_sent_at: string | null;
    wa_followup_sent_at: string | null;
    wa_final_sent_at: string | null;
}

export function isSendablePhone(p: string | null): boolean {
    return Boolean(p && /^91[6-9][0-9]{9}$/.test(p));
}

/**
 * Every touch of the 8-day cadence for one prospect, each marked done, due,
 * upcoming, held, skipped or missed, with a short reason. The rules mirror
 * the database views: WhatsApp only for HOT and WARM leads with an Indian
 * mobile, each WhatsApp only after the previous one, the call only for HOT
 * leads (or anyone who replied), LinkedIn messages only after an accepted
 * invite.
 */
export function prospectPlan(lead: PlanLead, linkedin: LinkedinProgress | null, now: Date = new Date()): {
    day: number | null;
    hold: LeadHold;
    steps: PlanStep[];
    done: number;
    left: number;
} {
    const day = sequenceDay(lead.sequence_start, now);
    const hold = leadHold(lead);
    const closed = ['dnc', 'closed_won', 'closed_lost'].includes(lead.stage || '');
    const waOk = ['HOT', 'WARM'].includes(lead.score || '') && isSendablePhone(lead.phone);
    const waWhyNot = !isSendablePhone(lead.phone)
        ? 'No Indian mobile number, so no WhatsApp'
        : 'COLD leads get no WhatsApp';
    const holdWords = hold === 'paused' ? 'Paused' : hold === 'stopped' ? 'Stopped' : hold === 'replied' ? 'They replied, so the sequence stopped'
        : hold === 'ended' ? 'Sequence ended' : closed ? 'Lead is closed' : '';
    const halted = Boolean(hold) || closed;

    const timed = (from: number, sentAt: string | null, eligible: boolean, whyNot: string, prevSent = true): Pick<PlanStep, 'state' | 'note' | 'at'> => {
        if (sentAt) return { state: 'done', note: `Sent ${new Date(sentAt).toLocaleString()}`, at: sentAt };
        if (!eligible) return { state: 'skipped', note: whyNot };
        if (halted) return { state: 'held', note: holdWords };
        if (!prevSent) return { state: 'skipped', note: 'Only goes if the earlier WhatsApp went' };
        if (day === null) return { state: 'upcoming', note: 'Starts when the lead is imported' };
        if (day >= from) return { state: 'due', note: 'Due now, sends on the next hourly run' };
        return { state: 'upcoming', note: `Day ${from}, in ${from - day} day${from - day === 1 ? '' : 's'}` };
    };

    // LinkedIn, from Oppora's own record of this person.
    const acts = linkedin?.actions ?? [];
    const count = (a: string) => acts.filter((x) => x === a).length;
    const connected = linkedin?.connection === 'connected';
    const liStep = (key: string, dayLabel: string, title: string, doneNow: boolean, waitingOn: string): PlanStep => {
        if (!lead.linkedin_url) return { key, day: dayLabel, channel: 'linkedin', title, state: 'skipped', note: 'No LinkedIn profile' };
        if (!linkedin) return { key, day: dayLabel, channel: 'linkedin', title, state: 'upcoming', note: 'LinkedIn status not available from Oppora right now' };
        if (doneNow) return { key, day: dayLabel, channel: 'linkedin', title, state: 'done', note: 'Sent by Oppora' };
        if (linkedin.status === 'completed' || linkedin.status === 'stopped') {
            return { key, day: dayLabel, channel: 'linkedin', title, state: 'skipped', note: linkedin.stopped_reason || 'Oppora ended this person\'s LinkedIn steps' };
        }
        return { key, day: dayLabel, channel: 'linkedin', title, state: 'upcoming', note: waitingOn };
    };

    const invited = count('send_connection') > 0;
    const steps: PlanStep[] = [
        liStep('li_invite', '1', 'LinkedIn connection request', invited,
            linkedin?.next_action_at ? `Queued in Oppora for ${new Date(linkedin.next_action_at).toLocaleString()}` : 'Queued in Oppora'),
        liStep('li_accept', '1-5', 'Invite accepted', connected,
            invited ? 'Waiting for them to accept (up to 4 days)' : 'After the invite goes'),
        { key: 'wa_intro', day: '2', channel: 'whatsapp', title: 'WhatsApp introduction',
            ...timed(2, lead.wa_intro_sent_at, waOk, waWhyNot) },
        liStep('li_message', '3+', 'LinkedIn message', count('send_message') > 0,
            connected ? 'Goes the day after they accepted' : 'Only if they accept the invite'),
        (() => {
            const base = { key: 'call', day: '4-5', channel: 'call' as const, title: 'Phone call' };
            if (lead.called_at) return { ...base, state: 'done' as const, at: lead.called_at, note: `Called ${new Date(lead.called_at).toLocaleString()}${lead.call_outcome ? `: ${lead.call_outcome.replace(/_/g, ' ')}` : ''}` };
            if (!lead.phone) return { ...base, state: 'skipped' as const, note: 'No phone number' };
            if (hold === 'paused' || hold === 'stopped') return { ...base, state: 'held' as const, note: holdWords };
            const cs = callStatus({ score: lead.score, stage: lead.stage, day, has_phone: true, replied_at: lead.replied_at, called_at: null });
            if (!cs) return { ...base, state: 'skipped' as const, note: 'Only HOT leads, or anyone who replies, get a call' };
            if (cs.state === 'due') return { ...base, state: 'due' as const, note: cs.reason === 'replied' ? 'They replied: call them today' : 'Call window is open' };
            if (cs.state === 'upcoming') return { ...base, state: 'upcoming' as const, note: `Window opens in ${cs.opensInDays} day${cs.opensInDays === 1 ? '' : 's'}` };
            if (cs.state === 'missed') return { ...base, state: 'missed' as const, note: 'Day 4 to 5 window passed without a call' };
            return { ...base, state: 'upcoming' as const, note: '' };
        })(),
        { key: 'wa_followup', day: '6', channel: 'whatsapp', title: 'WhatsApp follow-up',
            ...timed(6, lead.wa_followup_sent_at, waOk, waWhyNot, Boolean(lead.wa_intro_sent_at) || (day !== null && day < 6)) },
        liStep('li_followup', '6', 'LinkedIn follow-up', count('send_follow_up') >= 1,
            connected ? 'Three days after the first message' : 'Only if they accept the invite'),
        { key: 'wa_final', day: '8', channel: 'whatsapp', title: 'WhatsApp final message',
            ...timed(8, lead.wa_final_sent_at, waOk, waWhyNot, Boolean(lead.wa_followup_sent_at) || (day !== null && day < 8)) },
        liStep('li_final', '8', 'LinkedIn final message', count('send_follow_up') >= 2,
            connected ? 'Two days after the follow-up' : 'Only if they accept the invite'),
    ];

    const done = steps.filter((s) => s.state === 'done').length;
    const left = steps.filter((s) => s.state === 'due' || s.state === 'upcoming' || s.state === 'held').length;
    return { day, hold, steps, done, left };
}
