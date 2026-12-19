'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { api, qs } from './api';
import { BTN_GHOST, BTN_PRIMARY, BTN_SECONDARY, INPUT, Tag } from './ui';
import { K_FORM_LABEL } from './page-kit';
import {
    clockText, formatLength, formatTime, fromLocal, indiaInstant, indiaParts, startForDay, lengthFromEnd, MAX_LENGTH, MIN_LENGTH,
    monthCells, parseLength, parseTime, SLOT_TIMES, toLocal, whenSummary,
} from './interview-time';

/*
 * Owner 2026-12-17 (approved preview): "When (India time)" is a button showing the booking ("Fri, 18 Dec · 11:00 AM –
 * 12:00 PM (1 h)", with a Clash tag). It opens a panel inside "When and how": a month calendar (‹ › up to 6 months
 * ahead, Today; past days off; an amber edge on busy days), the day's times with who is busy,
 * and linked Start / End (planned) / Length, each typed or stepped. A clash names who is busy and when, offers free
 * times, and can be overridden with Book anyway (noted in the history). The end is only the plan.
 */

type Busy = { start: string; end: string; who: string[]; what: string };
const MONTHS_AHEAD = 6;
const QUICK = [15, 30, 45, 60, 90];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface WhenClash { text: string; anyway: boolean }

export function InterviewWhenPicker({ orgId, applicationId, positionId, panel, holidays, at, onAt, length, onLength, anyway, onAnyway, onClash }: {
    orgId: string; applicationId: string; positionId: string; panel: string[]; holidays: readonly string[];
    /** "2026-12-18T11:00", India time. */
    at: string; onAt: (at: string) => void;
    /** Minutes. */
    length: number; onLength: (minutes: number) => void;
    anyway: boolean; onAnyway: (on: boolean) => void;
    /** The clash at the chosen time, named; null when free. */
    onClash: (clash: string | null) => void;
}) {
    const [now, setNow] = useState(Date.now);
    const { day: today, minutes: currentMinute } = indiaParts(now);
    const parsed = fromLocal(at) ?? { day: today, minutes: 660 };
    const { day, minutes: start } = parsed;
    const end = start + length;
    const [open, setOpen] = useState(false);
    const [view, setView] = useState(() => ({ y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)) - 1 }));
    const [drafts, setDrafts] = useState<{ start: string | null; end: string | null; length: string | null }>({ start: null, end: null, length: null });
    const [last, setLast] = useState<'start' | 'end' | 'length'>('start');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState<Busy[]>([]);

    const firstMonth = { y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) - 1 };
    const monthIndex = (view.y - firstMonth.y) * 12 + (view.m - firstMonth.m);
    const panelKey = panel.join(',');

    useEffect(() => {
        if (!open) return;
        const timer = setTimeout(() => setNow(Date.now()), 60_000 - now % 60_000);
        return () => clearTimeout(timer);
    }, [open, now]);

    // Who is busy, for the month shown and the month of the chosen day.
    useEffect(() => {
        const ctrl = new AbortController();
        const months = [{ y: view.y, m: view.m }, { y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)) - 1 }];
        const from = Math.max(Date.now(), Math.min(...months.map(x => Date.parse(`${x.y}-${String(x.m + 1).padStart(2, '0')}-01T00:00:00+05:30`))));
        const to = Math.max(...months.map(x => Date.UTC(x.y, x.m + 1, 1) - 5.5 * 3_600_000));
        if (to <= from) { setBusy([]); return; }
        void api<{ slots: string[]; busy?: Busy[] }>(`/api/candidates/interviews${qs({
            orgId, slots: 1, panel: panelKey, positionId, applicationId, from: new Date(from).toISOString(), to: new Date(Math.min(to, from + 42 * 86_400_000)).toISOString(), length,
        })}`, { signal: ctrl.signal }).then(res => { if (!ctrl.signal.aborted && res.ok) setBusy(res.data.busy ?? []); });
        return () => ctrl.abort();
    }, [orgId, applicationId, positionId, panelKey, view.y, view.m, day, length]);

    const byDay = useMemo(() => {
        const map = new Map<string, { s: number; e: number; who: string[]; what: string }[]>();
        for (const b of busy) {
            const s = indiaParts(Date.parse(b.start));
            const e = indiaParts(Date.parse(b.end));
            const list = map.get(s.day) ?? [];
            list.push({ s: s.minutes, e: e.day === s.day ? e.minutes : 1440, who: b.who, what: b.what });
            map.set(s.day, list);
        }
        return map;
    }, [busy]);
    const clashesAt = (d: string, s: number, len: number) => (byDay.get(d) ?? []).filter(b => b.s < s + len && b.e > s);
    const clash = clashesAt(day, start, length);
    const clashText = clash.length ? clash.map(c => c.what).join('; ') : null;
    useEffect(() => { onClash(clashText); }, [clashText, onClash]);

    const set = (d: string, s: number, len = length) => {
        if (indiaInstant(d, s) <= Date.now()) { setError('Choose a future start time.'); return; }
        onAt(toLocal(d, s));
        if (len !== length) onLength(len);
        onAnyway(false);
        setError('');
    };
    const pickDay = (d: string) => {
        const next = startForDay(d, start, Date.now());
        if (next === null) { setError('No time remains on this date. Choose a later day.'); return; }
        set(d, next);
        setView({ y: Number(d.slice(0, 4)), m: Number(d.slice(5, 7)) - 1 });
    };
    const setStart = (s: number) => { set(day, Math.max(0, Math.min(1439, s))); setLast('start'); setDrafts(x => ({ ...x, start: null })); };
    const setEnd = (e: number) => {
        const next = lengthFromEnd(start, e);
        setDrafts(x => ({ ...x, end: null }));
        if ('error' in next) { setError(next.error); return; }
        set(day, start, next.length); setLast('end');
    };
    const setLength = (len: number) => {
        setDrafts(x => ({ ...x, length: null }));
        if (len < MIN_LENGTH || len > MAX_LENGTH) { setError('The length must be between 5 minutes and 8 hours.'); return; }
        set(day, start, len); setLast('length');
    };
    const commit = (field: 'start' | 'end' | 'length') => {
        const text = drafts[field];
        if (text === null) return;
        if (field === 'length') {
            const v = parseLength(text);
            if (v === null) { setDrafts(x => ({ ...x, length: null })); setError(`Couldn’t read “${text}” as a length. Try 50, 1h 20m or 1:20.`); return; }
            setLength(v);
            return;
        }
        const v = parseTime(text, (field === 'start' ? start : end % 1440) >= 720);
        if (v === null) { setDrafts(x => ({ ...x, [field]: null })); setError(`Couldn’t read “${text}” as a time. Try 11:20 or 2pm.`); return; }
        if (field === 'start') setStart(v); else setEnd(v);
    };

    // Free times that suit everyone: the rest of the chosen day, then the following days.
    const suggestions = useMemo(() => {
        if (!clash.length) return [];
        const out: { day: string; start: number }[] = [];
        const cursor = new Date(`${day}T00:00:00Z`);
        for (let i = 0; i < 30 && out.length < 3; i += 1) {
            const d = cursor.toISOString().slice(0, 10);
            cursor.setUTCDate(cursor.getUTCDate() + 1);
            if (d < today) continue;
            const nowMinutes = d === today ? currentMinute : -1;
            for (const m of SLOT_TIMES) {
                if (out.length >= 3) break;
                if (m <= nowMinutes || m + length > 1140 || (d === day && m <= start) || clashesAt(d, m, length).length) continue;
                out.push({ day: d, start: m });
            }
        }
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [clash.length, day, start, length, byDay, currentMinute, today]);

    const field = (name: 'start' | 'end' | 'length', label: string, value: string, step: (n: number) => void, pm?: { on: boolean; flip: (pm: boolean) => void }) => (
        <div className="min-w-0">
            <span className={K_FORM_LABEL}>{label}</span>
            <div className="mt-1 flex flex-wrap items-center gap-1">
                <button type="button" onClick={() => step(-15)} aria-label={`${label} 15 minutes earlier`} className={`${BTN_SECONDARY} h-9 w-9 shrink-0 !px-0`}><ChevronLeft className="h-4 w-4 shrink-0" /></button>
                <input value={drafts[name] ?? value} aria-label={label} inputMode="text"
                    onChange={e => setDrafts(x => ({ ...x, [name]: e.target.value }))}
                    onBlur={() => commit(name)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(name); } if (e.key === 'Escape') setDrafts(x => ({ ...x, [name]: null })); }}
                    className={`${INPUT} h-9 min-w-[54px] flex-1 !px-0 text-center font-semibold`} />
                <button type="button" onClick={() => step(15)} aria-label={`${label} 15 minutes later`} className={`${BTN_SECONDARY} h-9 w-9 shrink-0 !px-0`}><ChevronRight className="h-4 w-4 shrink-0" /></button>
                {pm && (
                    <span role="group" aria-label={`${label}: AM or PM`} className="inline-flex shrink-0 overflow-hidden rounded-lg ring-1 ring-inset ring-border">
                        {(['AM', 'PM'] as const).map(h => (
                            <button key={h} type="button" aria-pressed={pm.on === (h === 'PM')} onClick={() => pm.flip(h === 'PM')}
                                className={`h-9 px-1.5 text-[11px] font-semibold ${pm.on === (h === 'PM') ? 'bg-primary text-white' : 'bg-surface text-text-secondary'}`}>{h}</button>
                        ))}
                    </span>
                )}
            </div>
        </div>
    );

    const endPm = end % 1440 >= 720;
    return (
        <div className="block">
            <span className={K_FORM_LABEL}>When (India time)</span>
            <button type="button" onClick={() => { setNow(Date.now()); setOpen(o => !o); }} aria-expanded={open}
                className={`${INPUT} mt-1 flex h-auto min-h-10 items-center gap-x-2 py-2 text-left ${clash.length && !anyway ? 'ring-1 ring-inset ring-amber-400' : ''}`}>
                <CalendarDays className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden />
                <span className="min-w-0 flex-1 text-sm font-semibold text-text-primary">{whenSummary(day, start, length)}</span>
                {clash.length > 0 && <Tag tone="warn">{anyway ? 'Booked anyway' : 'Clash'}</Tag>}
            </button>

            {holidays.includes(day) && <p role="status" className="mt-1 text-xs text-amber-800">This date is a holiday. Confirm availability with the candidate and panel.</p>}
            {open && (
                <div className="@container mt-2 space-y-3 rounded-xl bg-surface-elevated px-3 py-3 ring-1 ring-inset ring-border-subtle">
                    <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                        <div>
                            <div className="flex items-center gap-x-1">
                                <button type="button" disabled={monthIndex <= 0} onClick={() => setView(v => { const d = new Date(Date.UTC(v.y, v.m - 1, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; })} aria-label="Previous month" className={`${BTN_SECONDARY} h-8 w-8 !px-0`}><ChevronLeft className="h-4 w-4 shrink-0" /></button>
                                <p className="flex-1 text-center text-sm font-semibold text-text-primary">{new Date(Date.UTC(view.y, view.m, 1)).toLocaleDateString('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' })}</p>
                                <button type="button" disabled={monthIndex >= MONTHS_AHEAD} onClick={() => setView(v => { const d = new Date(Date.UTC(v.y, v.m + 1, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; })} aria-label="Next month" className={`${BTN_SECONDARY} h-8 w-8 !px-0`}><ChevronRight className="h-4 w-4 shrink-0" /></button>
                                <button type="button" onClick={() => pickDay(today)} className={`${BTN_GHOST} h-8 px-2 text-xs`}>Today</button>
                            </div>
                            <div className="mt-2 grid grid-cols-7 gap-1 text-center" role="grid" aria-label="Pick a day">
                                {WEEKDAYS.map(w => <span key={w} className="text-[11px] font-semibold text-text-tertiary">{w}</span>)}
                                {monthCells(view.y, view.m).map(c => {
                                    const ok = c.inMonth && c.day >= today;
                                    const busyDay = ok && (byDay.get(c.day)?.length ?? 0) > 0;
                                    const selected = c.day === day && c.inMonth;
                                    const holiday = holidays.includes(c.day);
                                    return (
                                        <button key={c.day} type="button" disabled={!ok} onClick={() => pickDay(c.day)} aria-pressed={selected}
                                            aria-label={`${Number(c.day.slice(8))}${holiday ? ', holiday' : ''}${c.day === today ? ', today' : ''}${busyDay ? ', someone is busy' : ''}`}
                                            className={`h-8 !min-w-0 !px-0 rounded-lg text-[13px] ${selected ? 'bg-primary font-semibold text-white'
                                                : ok ? `bg-surface text-text-primary ring-1 ring-inset hover:bg-muted ${busyDay || holiday ? 'ring-amber-400' : c.day === today ? 'ring-border' : 'ring-transparent'}`
                                                : `text-text-tertiary opacity-50 ${holiday ? 'line-through' : ''}`}`}>
                                            {Number(c.day.slice(8))}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                        <div>
                            <p className={K_FORM_LABEL}>Times on {whenSummary(day, start, length).split(' · ')[0]}</p>
                            <ul key={day} className="mt-1 max-h-64 space-y-1 overflow-y-auto pr-1">
                                {day === today && currentMinute >= SLOT_TIMES[SLOT_TIMES.length - 1] &&
                                    <li className="text-xs text-text-secondary">Enter a later time in Start or choose another day.</li>}
                                {SLOT_TIMES.map(m => {
                                    if (day < today || (day === today && m <= currentMinute)) return null;
                                    const taken = clashesAt(day, m, length);
                                    const on = m === start;
                                    return (
                                        <li key={m}>
                                            <button type="button" onClick={() => setStart(m)} aria-pressed={on}
                                                className={`flex min-h-9 w-full items-center justify-between gap-x-2 rounded-lg px-3 text-left text-sm ring-1 ring-inset disabled:opacity-40 ${on ? 'bg-primary text-white ring-primary'
                                                    : taken.length ? 'bg-amber-50 text-amber-900 ring-amber-300' : 'bg-surface text-text-primary ring-border-subtle hover:bg-muted'}`}>
                                                <span className="font-medium">{formatTime(m)}</span>
                                                {taken.length > 0 && <span className="truncate text-xs">{[...new Set(taken.flatMap(t => t.who.map(w => w.split(' ')[0])))].join(', ')} busy</span>}
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    </div>

                    <div className="grid gap-2 @min-[690px]:grid-cols-3">
                        {field('start', 'Start', clockText(start), n => setStart(start + n), { on: start >= 720, flip: pm => { if (pm !== start >= 720) setStart(start + (pm ? 720 : -720)); } })}
                        {field('end', 'End (planned)', clockText(end % 1440), n => setEnd(end + n), { on: endPm, flip: pm => { if (pm !== endPm) setEnd(end + (pm ? 720 : -720)); } })}
                        {field('length', 'Length', formatLength(length), n => setLength(Math.max(MIN_LENGTH, length + n)))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        {QUICK.map(q => (
                            <button key={q} type="button" onClick={() => setLength(q)} aria-pressed={length === q}
                                className={`h-7 rounded-full px-3 text-xs font-semibold ring-1 ring-inset ${length === q ? 'bg-primary text-white ring-primary' : 'bg-surface text-text-primary ring-border'}`}>{formatLength(q)}</button>
                        ))}
                        <span className="text-xs text-text-tertiary">
                            {last === 'end' ? 'End changed, so the length changed.' : last === 'length' ? 'Length changed, so the end moved.' : 'The end moves with the start.'} The call does not close at the end.
                        </span>
                    </div>
                    {error && <p role="alert" className="text-xs font-semibold text-error">{error}</p>}
                    <div className="flex justify-end"><button type="button" onClick={() => setOpen(false)} className={BTN_PRIMARY}>Done</button></div>
                </div>
            )}

            {clash.length > 0 && (
                <div role="status" className="mt-2 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900 ring-1 ring-inset ring-amber-300">
                    <p className="flex items-start gap-x-2 font-semibold"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{anyway ? 'Booking anyway over a clash' : 'Clash at this time'}</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-6 text-xs">{clash.map((c, i) => <li key={i}>{c.what}</li>)}</ul>
                    {!anyway && (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                            {suggestions.length > 0 && <span className="text-xs font-semibold">Free for everyone:</span>}
                            {suggestions.map(s => (
                                <button key={`${s.day}${s.start}`} type="button" onClick={() => { set(s.day, s.start); setLast('start'); setView({ y: Number(s.day.slice(0, 4)), m: Number(s.day.slice(5, 7)) - 1 }); }}
                                    className="h-7 rounded-full bg-surface px-3 text-xs font-semibold text-text-primary ring-1 ring-inset ring-border hover:ring-primary">
                                    {s.day === day ? '' : `${whenSummary(s.day, s.start, length).split(' · ')[0]} · `}{formatTime(s.start)}
                                </button>
                            ))}
                            <button type="button" onClick={() => onAnyway(true)} className={`${BTN_GHOST} ml-auto h-7 px-2 text-xs text-amber-900`}>Book anyway</button>
                        </div>
                    )}
                    {anyway && <p className="mt-1 text-xs">The clash is noted in the candidate’s history. <button type="button" onClick={() => onAnyway(false)} className="font-semibold underline">Undo</button></p>}
                </div>
            )}
        </div>
    );
}
