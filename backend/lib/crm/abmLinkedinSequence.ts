/**
 * The LinkedIn half of the 8-day cadence, as an Oppora sequence.
 *
 * Pure data and parsing, no network, so the copy limits and the day spacing
 * can be tested. The sending itself is Oppora's: it keeps its own timers and
 * sends from the LinkedIn account connected there, because Oppora offers no
 * "send this one message now" call (see docs/abm/CADENCE.md).
 *
 * Day 1 is the import day, so the delays between steps are:
 *   day 1  connection request   wait 0
 *   day 3  first message        wait 2 days  (LinkedIn only delivers it once the invite is accepted)
 *   day 6  follow-up            wait 3 days
 *   day 8  final                wait 2 days
 *
 * The copy is the approved text from docs/abm/templates, with the area made a
 * parameter. {first_name} and {company} are Oppora variables and must never
 * carry a fallback value.
 */

import {
    linkedinTemplates, render, icebreakerFor, type LinkedinKey, type LinkedinOverrides,
} from '../../../frontend/lib/crm/abmMessages';

export const LINKEDIN_INVITE_MAX = 300;

export interface SequenceNode {
    id: string;
    action_type: 'send_connection' | 'send_message' | 'send_follow_up' | 'condition';
    label: string;
    order: number;
    delay_value: number;
    delay_unit: 'days';
    content: string;
    next_id: string | null;
    /** The No side of a condition; null ends the flow for that person. */
    fallback_id?: string | null;
    meta?: Record<string, unknown>;
}

/**
 * How long a connection request may sit unanswered before that person
 * leaves the LinkedIn sequence. Messages are only ever sent to people who
 * accepted: LinkedIn will not deliver a message to anyone else, and trying
 * is exactly what makes outreach look automated.
 */
export const ACCEPT_WAIT_DAYS = 4;

/** Keep an area usable inside a sentence: no line breaks, no braces, sane length. */
export function cleanArea(area: string | null | undefined): string {
    const a = (area || '').replace(/[{}\r\n]/g, ' ').replace(/\s+/g, ' ').trim();
    return a && a.length <= 60 ? a : 'Andheri East';
}

const NODE_SHAPE: { key: LinkedinKey; id: string; action_type: SequenceNode['action_type']; delay: number; next: string | null }[] = [
    { key: 'li_connect', id: 'n1', action_type: 'send_connection', delay: 0, next: 'c1' },
    // c1, the accepted check, sits here: see buildLinkedinNodes.
    { key: 'li_message', id: 'n2', action_type: 'send_message', delay: 1, next: 'n3' },
    { key: 'li_followup', id: 'n3', action_type: 'send_follow_up', delay: 3, next: 'n4' },
    { key: 'li_final', id: 'n4', action_type: 'send_follow_up', delay: 2, next: null },
];

/**
 * The four steps, with the campaign-level values filled in.
 *
 * {area} and {icebreaker} are ours and are filled here. {first_name} and
 * {company} are left as they are: Oppora fills those for each person.
 * `overrides` are the edits saved from the Messages section; anything not
 * edited uses the default wording.
 */
export function buildLinkedinNodes(
    area: string | null | undefined,
    overrides?: LinkedinOverrides | null,
    icebreaker?: string | null
): SequenceNode[] {
    const where = cleanArea(area);
    const line = icebreakerFor(null, icebreaker);
    const templates = linkedinTemplates(overrides);

    const steps: SequenceNode[] = NODE_SHAPE.map((shape, i) => {
        const t = templates.find((x) => x.key === shape.key)!;
        let content = render(t.body, { area: where, icebreaker: line });
        // A saved edit was validated when it was saved, but the area differs
        // per campaign. If this one pushes the invite past LinkedIn's limit,
        // fall back to the default wording rather than fail the whole launch.
        if (shape.key === 'li_connect' && content.length > LINKEDIN_INVITE_MAX - 40) {
            content = `Hi {first_name}, I run managed private offices in ${where}. Thought it worth connecting with {company}.`;
        }
        return {
            id: shape.id, action_type: shape.action_type, label: `Day ${t.day}: ${t.label.toLowerCase()}`, order: i,
            delay_value: shape.delay, delay_unit: 'days' as const, content, next_id: shape.next,
        };
    });

    // Invite → wait up to ACCEPT_WAIT_DAYS for acceptance → message the day
    // after they accept. Anyone who never accepts simply leaves the LinkedIn
    // sequence; WhatsApp and the call carry on regardless.
    const accepted: SequenceNode = {
        id: 'c1', action_type: 'condition', label: 'Accepted the invite?', order: 1,
        delay_value: 0, delay_unit: 'days', content: '',
        meta: { kind: 'linkedin_connected', wait_value: ACCEPT_WAIT_DAYS, wait_unit: 'days' },
        next_id: 'n2', fallback_id: null,
    };
    return [steps[0], accepted, ...steps.slice(1)].map((n, i) => ({ ...n, order: i }));
}

/** Read `key: 123` out of a TOON reply. */
export function toonNumber(text: string, key: string): number | null {
    const m = text.match(new RegExp(`^\\s*${key}:\\s*(\\d+)\\s*$`, 'm'));
    return m ? Number(m[1]) : null;
}

/** Read `key[N]: [a, b, c]` out of a TOON reply. */
export function toonList(text: string, key: string): string[] {
    const m = text.match(new RegExp(`^\\s*${key}\\[\\d+\\]:\\s*\\[([^\\]]*)\\]`, 'm'));
    if (!m) return [];
    return m[1].split(',').map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
}

/**
 * The ids of LinkedIn accounts Oppora says can send in a sequence.
 *
 * list_linkedin_accounts answers with a header naming the columns and one
 * comma-separated row per account. The columns are read by name from that
 * header rather than by position, so a column added upstream does not
 * silently turn a paused account into a usable one.
 */
export function usableLinkedinAccountIds(text: string): number[] {
    const header = text.match(/^accounts\[\d+\]\{([^}]*)\}:/m);
    if (!header) return [];
    const cols = header[1].split(',').map((c) => c.trim());
    const idAt = cols.indexOf('id');
    const usableAt = cols.indexOf('usable_in_sequences');
    if (idAt === -1 || usableAt === -1) return [];

    const ids: number[] = [];
    for (const line of text.split('\n')) {
        if (!/^\s+\d/.test(line)) continue;
        // Split on commas that are not inside quotes.
        const cells = line.trim().match(/("([^"]|"")*"|[^,]*)(,|$)/g)?.map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '')) || [];
        if (cells[usableAt] === 'true' && /^\d+$/.test(cells[idAt] || '')) ids.push(Number(cells[idAt]));
    }
    return ids;
}

/** Split one TOON table row on commas that are not inside double quotes. */
export function toonCells(line: string): string[] {
    const out: string[] = [];
    let cur = '';
    let quoted = false;
    const t = line.trim();
    for (let i = 0; i < t.length; i++) {
        const ch = t[i];
        if (quoted) {
            if (ch === '"' && t[i + 1] === '"') { cur += '"'; i++; }
            else if (ch === '"') quoted = false;
            else if (ch === '\\' && t[i + 1] === '"') { cur += '"'; i++; }
            else cur += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { out.push(cur); cur = ''; }
        else cur += ch;
    }
    out.push(cur);
    return out.map((c) => c.trim());
}

/** One person's LinkedIn record in an Oppora sequence, from get_sequence_recipients. */
export interface SequenceRecipient {
    linkedin_url: string;
    status: string | null;
    stopped_reason: string | null;
    current_step: string | null;
    next_action_at: string | null;
    actions: string[];
    connection: string | null;
    has_replied: boolean;
    reply_status: string | null;
}

/**
 * Read the recipients table out of a get_sequence_recipients reply. Columns
 * are found by name in the header, so a column added upstream does not shift
 * the others. linkedin_actions is a bracketed list such as
 * "[send_connection,send_message]"; "null" cells become null.
 */
export function parseSequenceRecipients(text: string): SequenceRecipient[] {
    const lines = text.split('\n');
    const at = lines.findIndex((l) => /^recipients\[\d+\]\{[^}]*\}:\s*$/.test(l));
    if (at === -1) return [];
    const cols = lines[at].slice(lines[at].indexOf('{') + 1, lines[at].indexOf('}')).split(',').map((c) => c.trim());
    const col = (cells: string[], name: string): string | null => {
        const i = cols.indexOf(name);
        if (i === -1) return null;
        const v = cells[i];
        return v === undefined || v === '' || v === 'null' ? null : v;
    };
    const out: SequenceRecipient[] = [];
    for (const line of lines.slice(at + 1)) {
        if (!/^\s+\S/.test(line)) break; // the table ends at the first unindented line
        const cells = toonCells(line);
        const url = col(cells, 'linkedin_url');
        if (!url) continue;
        const acts = (col(cells, 'linkedin_actions') || '').replace(/^\[|\]$/g, '');
        out.push({
            linkedin_url: url,
            status: col(cells, 'status'),
            stopped_reason: col(cells, 'stopped_reason'),
            current_step: col(cells, 'current_step'),
            next_action_at: col(cells, 'next_action_at'),
            actions: acts.split(',').map((a) => a.trim()).filter(Boolean),
            connection: col(cells, 'connection_status'),
            has_replied: col(cells, 'has_replied') === 'true',
            reply_status: col(cells, 'reply_status'),
        });
    }
    return out;
}

/** Normalise a LinkedIn profile URL for matching: lower-case, no query, no trailing slash. */
export function linkedinKey(url: string | null | undefined): string {
    return (url || '').trim().toLowerCase().replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/^https?:\/\/(www\.)?/, '');
}
