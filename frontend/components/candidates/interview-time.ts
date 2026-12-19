/*
 * Owner 2026-12-17: the interview scheduler's date and time, in India time. Times are minutes from midnight, days are
 * "YYYY-MM-DD". Start, end and length are linked: a new start keeps the length (the end moves), a new end changes the
 * length, a new length moves the end. The end is only the plan; nothing closes the call when it is reached.
 */

export const MIN_LENGTH = 5;
export const MAX_LENGTH = 480;
/** The time list: 9:00 AM to 6:00 PM, every 30 minutes. */
export const SLOT_TIMES: number[] = Array.from({ length: 19 }, (_, i) => 540 + i * 30);

const IST = 5.5 * 3_600_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** Today's date in India. */
export function indiaToday(now = new Date()): string {
    return new Date(+now + IST).toISOString().slice(0, 10);
}

/** An instant as India day and minutes. */
export function indiaParts(ms: number): { day: string; minutes: number } {
    const d = new Date(ms + IST);
    return { day: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/** A day and minutes in India as an instant (ms). */
export function indiaInstant(day: string, minutes: number): number {
    return Date.parse(`${day}T00:00:00+05:30`) + minutes * 60_000;
}

/** "2026-12-18T11:00" (what the server takes) from a day and minutes, and back. */
export const toLocal = (day: string, minutes: number) => `${day}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
export function fromLocal(local: string): { day: string; minutes: number } | null {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(local);
    return m ? { day: m[1], minutes: Number(m[2]) * 60 + Number(m[3]) } : null;
}

/** "11:00 AM"; past midnight wraps ("12:30 AM"). */
export function formatTime(minutes: number): string {
    const h = Math.floor(minutes / 60) % 24;
    return `${((h + 11) % 12) + 1}:${pad(minutes % 60)} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "11:00" without the half of the day, for the typed fields. */
export function clockText(minutes: number): string {
    const h = Math.floor(minutes / 60) % 24;
    return `${((h + 11) % 12) + 1}:${pad(minutes % 60)}`;
}

/** "45 min", "1 h", "1 h 20 min". */
export function formatLength(minutes: number): string {
    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
}

/**
 * A typed time: "11:20", "1120", "2pm", "2:30 p", "14:30". Without am/pm, a 1–12 hour keeps the half of the day
 * selected now (`pm`). Null when it cannot be read.
 */
export function parseTime(text: string, pm: boolean): number | null {
    const t = text.trim().toLowerCase().replace(/\s+/g, '').replace('.', ':');
    const m = /^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?$/.exec(t);
    if (!m) return null;
    let h = Number(m[1]);
    const mm = m[2] ? Number(m[2]) : 0;
    if (mm > 59 || h > 23) return null;
    if (h > 12) return m[3] ? null : h * 60 + mm;
    if (h === 0) return m[3] ? null : mm;
    const isPm = m[3] ? m[3][0] === 'p' : pm;
    if (h === 12) h = 0;
    return (h + (isPm ? 12 : 0)) * 60 + mm;
}

/** A typed length: "50", "50 min", "1h", "1.5h", "1h 20m", "1:20", "90 minutes". A bare number is minutes. */
export function parseLength(text: string): number | null {
    const t = text.trim().toLowerCase().replace(/\s+/g, '');
    let m: RegExpExecArray | null;
    if ((m = /^(\d{1,3})(m|min|mins|minute|minutes)?$/.exec(t))) return Number(m[1]);
    if ((m = /^(\d{1,2}):(\d{2})$/.exec(t))) return Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : null;
    if ((m = /^(\d{1,2}(?:\.\d+)?)(h|hr|hrs|hour|hours)(?:(\d{1,2})(m|min|mins|minute|minutes)?)?$/.exec(t))) return Math.round(Number(m[1]) * 60) + (m[3] ? Number(m[3]) : 0);
    return null;
}

/** The new length when the end is set: an error when the end is not after the start. */
export function lengthFromEnd(start: number, end: number): { length: number } | { error: string } {
    if (end <= start) return { error: 'The end must be after the start.' };
    if (end - start > MAX_LENGTH) return { error: 'An interview is at most 8 hours.' };
    return { length: end - start };
}

/** Keep the chosen time if possible, otherwise advance to the next slot in India. */
export function startForDay(day: string, start: number, now: number): number | null {
    const current = indiaParts(now);
    if (day < current.day) return null;
    if (day > current.day || start > current.minutes) return start;
    if (current.minutes === 1439) return null;
    return Math.min(1439, Math.max(SLOT_TIMES[0], (Math.floor(current.minutes / 30) + 1) * 30));
}

/** The month's grid, whole weeks from Sunday; days of the months around are included (shown greyed). */
export function monthCells(year: number, month: number): { day: string; inMonth: boolean }[] {
    const first = new Date(Date.UTC(year, month, 1));
    const offset = first.getUTCDay();
    const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const count = Math.ceil((offset + days) / 7) * 7;
    return Array.from({ length: count }, (_, i) => {
        const d = new Date(Date.UTC(year, month, 1 - offset + i));
        return { day: d.toISOString().slice(0, 10), inMonth: d.getUTCMonth() === month };
    });
}

/** "Fri, 18 Dec · 11:00 AM – 12:00 PM (1 h)". */
export function whenSummary(day: string, start: number, length: number): string {
    const d = new Date(`${day}T00:00:00Z`);
    const label = d.toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
    return `${label} · ${formatTime(start)} – ${formatTime(start + length)} (${formatLength(length)})`;
}
