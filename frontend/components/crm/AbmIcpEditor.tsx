'use client';

import React from 'react';
import { X, Plus, CircleAlert, AlertTriangle, CheckCircle2, Search } from 'lucide-react';
import {
    EMPLOYEE_BUCKETS, MANAGEMENT_LEVELS, DEPARTMENTS, YEARS_EXPERIENCE, OPPORA_INDUSTRIES,
    OFFICE_HEAVY_INDUSTRIES, OFFICE_DECISION_TITLES, bucketsForSeats, checkIcp, describeIcp,
    type AbmIcp,
} from '@/frontend/lib/crm/abmIcp';

/**
 * The ICP, as filters a person can read and correct.
 *
 * Every chip here is a value Oppora's people search accepts exactly, which is
 * why sizes, seniority, departments and industries are picked rather than
 * typed: a typed "IT companies" would silently find nobody. Free text is
 * kept to the fields Oppora matches loosely (titles, places, names).
 *
 * readOnly shows the same ICP as labelled lines, for the reviewer.
 */

const chip = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors';
const chipOn = 'border-violet-400 bg-violet-50 text-violet-800 dark:bg-violet-950/40 dark:text-violet-200';
const chipOff = 'border-border bg-surface text-text-primary hover:border-text-tertiary';
const label = 'block text-[11px] font-black uppercase tracking-wider text-text-primary';
const hint = 'text-xs text-text-secondary mt-0.5';
const input = 'w-full px-3 py-2 text-sm rounded-xl bg-surface-elevated border border-border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/30';

function toggle(list: string[], v: string): string[] {
    return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function Chips({ options, value, onChange, disabled }: {
    options: readonly string[]; value: string[]; onChange: (v: string[]) => void; disabled?: boolean;
}) {
    return (
        <div className="flex flex-wrap gap-1.5 mt-1.5">
            {options.map((o) => (
                <button key={o} type="button" disabled={disabled} aria-pressed={value.includes(o)}
                    onClick={() => onChange(toggle(value, o))}
                    className={`${chip} ${value.includes(o) ? chipOn : chipOff}`}>
                    {o}
                </button>
            ))}
        </div>
    );
}

/** Free-text tags: type and press Enter or comma. */
function Tags({ value, onChange, placeholder, suggestions, tone = 'on' }: {
    value: string[]; onChange: (v: string[]) => void; placeholder: string; suggestions?: readonly string[]; tone?: 'on' | 'off';
}) {
    const [draft, setDraft] = React.useState('');
    const add = (raw: string) => {
        const t = raw.replace(/[{}<>]/g, '').trim();
        if (t && !value.some((v) => v.toLowerCase() === t.toLowerCase()) && value.length < 25) onChange([...value, t.slice(0, 60)]);
        setDraft('');
    };
    const unused = (suggestions || []).filter((s) => !value.includes(s));
    return (
        <div className="mt-1.5">
            <div className="flex flex-wrap gap-1.5">
                {value.map((v) => (
                    <span key={v} className={`${chip} ${tone === 'off' ? 'border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-950/30 dark:text-rose-200' : chipOn}`}>
                        {v}
                        <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}>
                            <X className="w-3 h-3" />
                        </button>
                    </span>
                ))}
                <input
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(draft); }
                        if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1));
                    }}
                    onBlur={() => draft && add(draft)}
                    placeholder={placeholder}
                    className="min-w-[160px] flex-1 px-2.5 py-1 text-xs rounded-lg bg-surface-elevated border border-border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
            </div>
            {unused.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1.5">
                    {unused.slice(0, 12).map((s) => (
                        <button key={s} type="button" onClick={() => onChange([...value, s])}
                            className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[11px] font-semibold text-text-secondary border border-dashed border-border hover:text-text-primary hover:border-text-tertiary">
                            <Plus className="w-3 h-3" />{s}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

/** Industries: search Oppora's exact list, so a name can never be misspelt. */
function IndustryPicker({ value, onChange, tone = 'on', suggestions }: {
    value: string[]; onChange: (v: string[]) => void; tone?: 'on' | 'off'; suggestions?: readonly string[];
}) {
    const [q, setQ] = React.useState('');
    const matches = q.trim().length >= 2
        ? OPPORA_INDUSTRIES.filter((i) => i.toLowerCase().includes(q.trim().toLowerCase()) && !value.includes(i)).slice(0, 10)
        : [];
    const unused = (suggestions || []).filter((s) => !value.includes(s));
    return (
        <div className="mt-1.5">
            <div className="flex flex-wrap gap-1.5">
                {value.map((v) => (
                    <span key={v} className={`${chip} ${tone === 'off' ? 'border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-950/30 dark:text-rose-200' : chipOn}`}>
                        {v}
                        <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}>
                            <X className="w-3 h-3" />
                        </button>
                    </span>
                ))}
            </div>
            <div className="relative mt-1.5 max-w-md">
                <Search className="w-3.5 h-3.5 text-text-secondary absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Oppora's 433 industries"
                    className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg bg-surface-elevated border border-border text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-primary/30" />
            </div>
            {matches.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1.5">
                    {matches.map((m) => (
                        <button key={m} type="button" onClick={() => { onChange([...value, m]); setQ(''); }}
                            className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[11px] font-semibold text-text-primary border border-border hover:border-violet-400">
                            <Plus className="w-3 h-3" />{m}
                        </button>
                    ))}
                </div>
            )}
            {!q && unused.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1.5">
                    {unused.map((s) => (
                        <button key={s} type="button" onClick={() => onChange([...value, s])}
                            className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md text-[11px] font-semibold text-text-secondary border border-dashed border-border hover:text-text-primary hover:border-text-tertiary">
                            <Plus className="w-3 h-3" />{s}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

export function IcpChecks({ icp }: { icp: AbmIcp }) {
    const checks = checkIcp(icp);
    if (checks.length === 0) {
        return (
            <p className="flex gap-2 text-xs font-bold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" /> No problems found with this ICP.
            </p>
        );
    }
    return (
        <ul className="space-y-1.5">
            {checks.map((c) => (
                <li key={c.message} className="flex gap-2 text-xs text-text-primary">
                    {c.level === 'block'
                        ? <CircleAlert className="w-4 h-4 text-rose-500 shrink-0" />
                        : <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />}
                    <span><span className="font-bold">{c.level === 'block' ? 'Must fix: ' : 'Check: '}</span>{c.message}</span>
                </li>
            ))}
        </ul>
    );
}

export function IcpSummary({ icp }: { icp: AbmIcp }) {
    return (
        <div>
            {icp.summary && <p className="text-sm font-bold text-text-primary leading-relaxed">{icp.summary}</p>}
            <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-[180px_1fr] text-xs">
                {describeIcp(icp).map((row) => (
                    <React.Fragment key={row.label}>
                        <dt className="font-black uppercase tracking-wider text-[11px] text-text-secondary">{row.label}</dt>
                        <dd className={`text-text-primary ${row.label.startsWith('Excluded') ? 'text-rose-700 dark:text-rose-300' : ''}`}>{row.value}</dd>
                    </React.Fragment>
                ))}
            </dl>
        </div>
    );
}

export default function AbmIcpEditor({ value, onChange }: { value: AbmIcp; onChange: (icp: AbmIcp) => void }) {
    const set = <K extends keyof AbmIcp>(k: K, v: AbmIcp[K]) => onChange({ ...value, [k]: v });
    const fit = bucketsForSeats(value.seats_min, value.seats_max);
    const num = (s: string) => { const n = Math.floor(Number(s)); return s.trim() && n > 0 ? Math.min(n, 5000) : null; };

    return (
        <div className="space-y-5">
            <div>
                <label htmlFor="icp-summary" className={label}>The ICP in one line</label>
                <textarea id="icp-summary" rows={2} value={value.summary} maxLength={300}
                    onChange={(e) => set('summary', e.target.value)}
                    placeholder="e.g. Founders of 20 to 80 person SaaS and fintech teams in Mumbai who are outgrowing coworking"
                    className={`${input} mt-1.5 resize-y`} />
                <p className={hint}>Who, how big, where, and why now. This is what the reviewer reads first.</p>
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
                <div>
                    <span className={label}>Desks they need</span>
                    <div className="flex items-center gap-2 mt-1.5">
                        <input type="number" min={1} inputMode="numeric" aria-label="Fewest desks" value={value.seats_min ?? ''}
                            onChange={(e) => set('seats_min', num(e.target.value))} className={`${input} w-24`} placeholder="10" />
                        <span className="text-xs text-text-secondary">to</span>
                        <input type="number" min={1} inputMode="numeric" aria-label="Most desks" value={value.seats_max ?? ''}
                            onChange={(e) => set('seats_max', num(e.target.value))} className={`${input} w-24`} placeholder="150" />
                    </div>
                    <p className={hint}>
                        {fit.length ? <>Company sizes that fit: <strong>{fit.join(', ')}</strong>. </> : null}
                        Not a search filter, it keeps the company size honest.
                    </p>
                </div>
                <div>
                    <span className={label}>Company size (employees)</span>
                    <Chips options={EMPLOYEE_BUCKETS} value={value.employee_count} onChange={(v) => set('employee_count', v)} />
                    <p className={hint}>A managed private office suits about 11 to 200 people.</p>
                </div>
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
                <div>
                    <span className={label}>Seniority</span>
                    <Chips options={MANAGEMENT_LEVELS} value={value.management_levels} onChange={(v) => set('management_levels', v)} />
                    <p className={hint}>The people who sign for premises. A person must match one of these.</p>
                </div>
                <div>
                    <span className={label}>Job titles (optional)</span>
                    <Tags value={value.titles} onChange={(v) => set('titles', v)} placeholder="Type a title, press Enter"
                        suggestions={OFFICE_DECISION_TITLES} />
                    <p className={hint}>A person must match a title AND a seniority, so leave this empty unless you need specific roles.</p>
                </div>
            </div>

            <div>
                <span className={label}>Industries</span>
                <IndustryPicker value={value.industries} onChange={(v) => set('industries', v)} suggestions={OFFICE_HEAVY_INDUSTRIES} />
                <p className={hint}>Desk-based sectors. Exact Oppora names only, so pick from the search.</p>
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
                <div>
                    <span className={label}>Where the people are</span>
                    <Tags value={value.locations} onChange={(v) => set('locations', v)} placeholder="e.g. Mumbai, India"
                        suggestions={['Mumbai, India', 'Thane, India', 'Navi Mumbai, India', 'Pune, India']} />
                    <p className={hint}>Oppora files people by city, not neighbourhood, so &ldquo;Andheri&rdquo; finds nobody. The area on the campaign is used in the messages.</p>
                </div>
                <div>
                    <span className={label}>Company HQ (optional)</span>
                    <Tags value={value.company_hq_locations} onChange={(v) => set('company_hq_locations', v)} placeholder="e.g. Mumbai" />
                    <p className={hint}>Only companies headquartered here. Leave empty to include branches of out-of-town companies.</p>
                </div>
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
                <div>
                    <span className={label}>Departments (optional)</span>
                    <Chips options={DEPARTMENTS} value={value.departments} onChange={(v) => set('departments', v)} />
                    <p className={hint}>Founders often have no department on LinkedIn, so this can hide them.</p>
                </div>
                <div>
                    <span className={label}>Experience (optional)</span>
                    <Chips options={YEARS_EXPERIENCE} value={value.years_experience} onChange={(v) => set('years_experience', v)} />
                    <label className="mt-3 flex items-start gap-2 text-xs text-text-primary cursor-pointer">
                        <input type="checkbox" checked={value.recently_changed_jobs}
                            onChange={(e) => set('recently_changed_jobs', e.target.checked)} className="mt-0.5" />
                        <span><strong>Only people who changed jobs recently.</strong> New leaders often relook at the office. Narrows the list a lot.</span>
                    </label>
                </div>
            </div>

            <div>
                <span className={label}>Why now</span>
                <Tags value={value.triggers} onChange={(v) => set('triggers', v)} placeholder="Type a signal, press Enter"
                    suggestions={['Hiring in Mumbai', 'Recently raised funding', 'Outgrowing a coworking space', 'Lease ending soon', 'Opening a Mumbai office', 'Team returning to office']} />
                <p className={hint}>Oppora cannot filter on these. They tell the reviewer what we are betting on and steer the icebreaker.</p>
            </div>

            <div className="rounded-xl border border-rose-200 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/10 p-4 space-y-4">
                <p className="text-xs font-black text-rose-800 dark:text-rose-200 uppercase tracking-wider">Leave out</p>
                <div>
                    <span className={label}>Industries</span>
                    <IndustryPicker value={value.exclude_industries} onChange={(v) => set('exclude_industries', v)} tone="off" />
                </div>
                <div className="grid gap-4 lg:grid-cols-2">
                    <div>
                        <span className={label}>Titles</span>
                        <Tags value={value.exclude_titles} onChange={(v) => set('exclude_titles', v)} tone="off" placeholder="e.g. Intern" />
                    </div>
                    <div>
                        <span className={label}>Companies</span>
                        <Tags value={value.exclude_companies} onChange={(v) => set('exclude_companies', v)} tone="off" placeholder="e.g. a current client" />
                        <p className={hint}>Coworking operators are here so their staff never show up as leads. Add current clients too.</p>
                    </div>
                </div>
                <div>
                    <span className={label}>Title keywords</span>
                    <Tags value={value.exclude_keywords} onChange={(v) => set('exclude_keywords', v)} tone="off" placeholder="e.g. assistant" />
                </div>
            </div>

            <div>
                <label htmlFor="icp-notes" className={label}>Notes for the reviewer</label>
                <textarea id="icp-notes" rows={2} value={value.notes} maxLength={600}
                    onChange={(e) => set('notes', e.target.value)} className={`${input} mt-1.5 resize-y`}
                    placeholder="Assumptions, anything you are unsure about" />
            </div>

            <div className="rounded-xl border border-border bg-surface-elevated p-4">
                <p className="text-[11px] font-black uppercase tracking-wider text-text-secondary mb-2">ICP check</p>
                <IcpChecks icp={value} />
            </div>
        </div>
    );
}
