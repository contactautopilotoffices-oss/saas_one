'use client';

import React, { useEffect, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import PanelToggle, { PANEL_TOGGLE_LOOK, PanelToggleIcon, type PanelToggleVariant } from '@/frontend/components/ui/PanelToggle';
import { STATUS_LABELS, RECORD_STATUSES } from '@/backend/lib/candidates/types';
import {
    DEFENCE_OPTIONS, EDUCATION_LEVELS, EDUCATION_TYPES, filterChips, NOTICE_BUCKETS, SOURCED_MONTHS,
    type EducationLevel, type EducationMode, type FieldAvailability, type NoticeBucket, type ResumeField, type SearchFilters, type SourcedMonths,
} from '@/backend/lib/candidates/filters';
import { api, qs } from './api';
import { NumberInput, OptionInput, TokenField } from './FieldPickers';
import { INPUT, Dropdown, Reveal, type DropdownOption } from './ui';

/*
 * Revamp (owner 2026-11-30, after the reference reels): the same filters, in a quieter panel. Small uppercase group
 * labels, chips that take a light teal tint and a tick when chosen (no solid fills), one hairline between groups, and
 * the collapsible sections as rounded rows. Every control and rule is unchanged.
 */
const FIELD_LABEL = 'text-[11px] font-semibold uppercase tracking-[.05em] text-text-secondary';
/** Workspace skin (owner 2026-11-25): a visible teal focus ring on every control in the panel. */
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
/** A small teal text button ("Change preferred location", "+ Add PPG/Doctorate"). */
const LINK = `rounded text-xs font-semibold text-primary hover:underline ${FOCUS}`;
/** A checkbox row: the box and its sentence on one line, the same everywhere in the panel. */
const CHECK_ROW = 'flex cursor-pointer items-start gap-x-2.5 text-[13px] leading-snug text-text-secondary';
const CHECK_BOX = `mt-px h-4 w-4 shrink-0 cursor-pointer rounded accent-primary ${FOCUS}`;
/** Owner 2026-11-07: shown greyed out until records hold this data (migration 20261107000001, then resumes). */
const RESUME_NOTE = 'Available once resumes are added';
/** Owner 2026-11-07: gender, age and disability stay greyed out, with no data stored, until HR and legal sign off. */
const APPROVAL_NOTE = 'Needs HR and legal approval';

const UNIT_OPTIONS: DropdownOption<SearchFilters['salaryUnit']>[] = [{ value: 'year', label: 'Lacs/yr' }, { value: 'month', label: '₹K/mo' }];
const DEFENCE_FILTER_OPTIONS: DropdownOption<SearchFilters['defence']>[] = [
    { value: '', label: 'All candidates' },
    { value: 'any', label: 'Any defence background' },
    ...DEFENCE_OPTIONS.map(d => ({ value: d.id, label: d.label })),
];
const DISABILITY_OPTIONS: DropdownOption<''>[] = [{ value: '', label: 'All candidates' }];

/** A choice chip: light teal with a tick when on. */
function Pill({ on, onClick, children, disabled }: { on: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
    return (
        <button type="button" aria-pressed={on} onClick={onClick} disabled={disabled}
            className={`inline-flex h-8 items-center gap-x-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors duration-200 disabled:cursor-not-allowed ${FOCUS} ${on ? 'border-primary/40 bg-primary/10 text-primary-dark dark:text-primary' : 'border-border bg-surface text-text-secondary enabled:hover:border-text-tertiary enabled:hover:text-text-primary'}`}>
            {on && <Check className="recruitment-pop h-3 w-3 shrink-0" strokeWidth={3} aria-hidden />}
            {children}
        </button>
    );
}

function Segment<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (value: T) => void }) {
    return (
        <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-lg bg-muted p-0.5">
            {options.map(([id, text]) => (
                <button key={id} type="button" aria-pressed={value === id} onClick={() => onChange(id)}
                    className={`h-6 rounded-md px-2 text-xs font-semibold transition-colors ${FOCUS} ${value === id ? 'bg-surface text-text-primary shadow-[0_1px_3px_rgba(16,24,40,.1)]' : 'text-text-secondary hover:text-text-primary'}`}>
                    {text}
                </button>
            ))}
        </div>
    );
}

/** A filter that cannot be used yet: shown, greyed out and disabled, with the reason under it. */
function Gate({ open, note, children }: { open: boolean; note: string; children: React.ReactNode }) {
    if (open) return <>{children}</>;
    return (
        <fieldset disabled className="min-w-0 space-y-1.5">
            <div className="pointer-events-none space-y-1.5 opacity-55">{children}</div>
            <p className="text-xs text-text-tertiary">{note}</p>
        </fieldset>
    );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
    return (
        <div className="space-y-1.5">
            {htmlFor ? <label htmlFor={htmlFor} className={FIELD_LABEL}>{label}</label> : <span className={FIELD_LABEL}>{label}</span>}
            {children}
        </div>
    );
}

function Section({ title, count, open, onToggle, children }: { title: string; count: number; open: boolean; onToggle: () => void; children: React.ReactNode }) {
    return (
        <div>
            <button type="button" onClick={onToggle} aria-expanded={open} className={`-mx-2 flex h-10 w-[calc(100%+1rem)] items-center justify-between rounded-xl px-2 text-[13px] font-semibold text-text-primary transition-colors hover:bg-muted ${FOCUS}`}>
                <span className="flex items-center gap-2">
                    {title}
                    {count > 0 && <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/10 px-1.5 text-[11px] font-bold text-primary-dark dark:text-primary">{count}</span>}
                </span>
                <ChevronDown className={`h-4 w-4 text-text-tertiary transition-transform duration-300 ${open ? 'rotate-180' : ''}`} aria-hidden />
            </button>
            <Reveal open={open}>
                <div className="space-y-4 px-0.5 pb-3 pt-2">{children}</div>
            </Reveal>
        </div>
    );
}

const BadRange = () => <span role="alert" className="text-xs font-semibold text-error">The minimum is above the maximum.</span>;
const inverted = (min: number | null, max: number | null) => min !== null && max !== null && min > max;
const toggleIn = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter(x => x !== item) : [...list, item]);
const noop = () => {};

type SectionId = 'employment' | 'education' | 'diversity';

/** The panel's contents. `onCollapse` is the small icon that closes it (the strip beside the list, or the slide-over). */
export default function FilterRail({ orgId, filters, update, availability, canClear, onClear, onCollapse, collapseLabel, collapseStyle = 'panel' }: {
    /** Which console's collapse button to show: the host's sidebar look ("panel" for Tech, "chevron" for the HR logins). */
    collapseStyle?: PanelToggleVariant;
    orgId: string;
    filters: SearchFilters;
    update: (patch: Partial<SearchFilters>) => void;
    /** Which resume filters have data; null while loading (they stay greyed out). */
    availability: FieldAvailability | null;
    canClear: boolean;
    onClear: () => void;
    onCollapse: () => void;
    collapseLabel: string;
}) {
    const [section, setSection] = useState<SectionId | null>(null);
    const [pastRoles,setPastRoles] = useState<{id:string;title:string}[]>([]);
    useEffect(() => {
        if (section !== 'employment') return;
        const ctrl = new AbortController();
        void api<{ positions: { id: string; title: string }[] }>(`/api/candidates/positions${qs({ orgId, status: 'all', view: 'picker' })}`, { signal: ctrl.signal })
            .then(res => { if (!ctrl.signal.aborted && res.ok) setPastRoles(res.data.positions); });
        return () => ctrl.abort();
    }, [orgId, section]);

    const [preferredOpen, setPreferredOpen] = useState(false);
    const [showPpg, setShowPpg] = useState(false);
    const f = filters;
    const has = (field: ResumeField) => !!availability?.applied && availability.counts[field] > 0;
    const toggle = (id: SectionId) => setSection(s => (s === id ? null : id));
    const toggleNotice = (id: NoticeBucket) => update({ notice: toggleIn(f.notice, id) });
    const setEducation = (level: EducationLevel, patch: Partial<{ mode: EducationMode; picks: string[] }>) =>
        update({ education: { ...f.education, [level]: { ...f.education[level], ...patch } } });

    const employmentCount = [f.role.trim(), f.company.trim(), f.designation.trim(), f.industry.trim(), f.status, f.sourcedMonths].filter(Boolean).length + (f.roles?.length ?? 0) + (f.designations?.length ?? 0) + (f.sources?.length ?? 0) + (f.statuses?.length ?? 0);
    const educationCount = EDUCATION_LEVELS.filter(l => f.education[l.id].mode === 'none' || (f.education[l.id].mode === 'specific' && f.education[l.id].picks.length > 0)).length
        + [f.institute.trim(), f.educationTypes.length, f.degreeYearFrom !== null || f.degreeYearTo !== null].filter(Boolean).length;
    const diversityCount = [f.careerBreak, f.defence].filter(Boolean).length;
    const levels = EDUCATION_LEVELS.filter(l => l.id !== 'ppg' || showPpg || f.education.ppg.mode !== 'any');

    /** The filters in force, as the search's own chip list counts them (the keyword bar's chips are not the panel's). */
    const activeCount = filterChips(f).length;

    return (
        <div>
            <div className="-mx-4 -mt-4 flex items-center justify-between gap-x-2 gap-y-2 border-b border-border-subtle px-4 py-3">
                <h2 className="flex items-center gap-x-2 text-[15px] font-bold text-text-primary">
                    Filters
                    {activeCount > 0 && <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/10 px-1.5 text-[11px] font-bold text-primary-dark dark:text-primary" aria-label={`${activeCount} in use`}>{activeCount}</span>}
                </h2>
                <div className="flex items-center gap-x-1 gap-y-1">
                    <button type="button" onClick={onClear} disabled={!canClear} className={`h-8 rounded-lg px-2 text-[13px] font-semibold text-primary transition-colors hover:bg-primary/[.08] disabled:cursor-not-allowed disabled:text-text-tertiary disabled:hover:bg-transparent ${FOCUS}`}>Clear all</button>
                    {/* The same collapse button as the sidebar of the console this is shown in (owner 2026-11-09) */}
                    <PanelToggle variant={collapseStyle} collapsed={false} onToggle={onCollapse} label={collapseLabel} />
                </div>
            </div>

            <div className="divide-y divide-border-subtle [&>*]:py-4 [&>*:last-child]:pb-0">
                <div className="space-y-2">
                    <label htmlFor="cand-location" className={FIELD_LABEL}>Location</label>
                    <TokenField
                        id="cand-location"
                        orgId={orgId}
                        field="location"
                        compact
                        tokens={f.locations.map(text => ({ text }))}
                        onAdd={texts => update({ locations: [...f.locations, ...texts] })}
                        onRemove={text => update({ locations: f.locations.filter(l => l !== text) })}
                        placeholder="Add a city or area"
                    />
                    <Gate open={has('preferredLocations')} note={RESUME_NOTE}>
                        <label className={CHECK_ROW}>
                            <input type="checkbox" checked={f.relocate} onChange={e => update({ relocate: e.target.checked })} className={CHECK_BOX} />
                            Include candidates who prefer to relocate to above locations
                        </label>
                        <button type="button" onClick={() => setPreferredOpen(o => !o)} aria-expanded={preferredOpen} className={`ml-6 ${LINK}`}>
                            {preferredOpen ? 'Close preferred location' : f.preferredLocations.length ? `Change preferred location (${f.preferredLocations.length})` : 'Change preferred location'}
                        </button>
                        <Reveal open={preferredOpen}>
                            <div className="space-y-1 pt-1">
                                <label htmlFor="cand-preferred" className="text-xs font-medium text-text-secondary">Places they would move to (used instead of the locations above)</label>
                                <TokenField
                                    id="cand-preferred"
                                    orgId={orgId}
                                    field="location"
                                    compact
                                    tokens={f.preferredLocations.map(text => ({ text }))}
                                    onAdd={texts => update({ preferredLocations: [...f.preferredLocations, ...texts] })}
                                    onRemove={text => update({ preferredLocations: f.preferredLocations.filter(l => l !== text) })}
                                    placeholder="e.g. Mumbai"
                                />
                            </div>
                        </Reveal>
                    </Gate>
                </div>

                <div className="space-y-2">
                    <div className="flex items-center justify-between gap-x-2 gap-y-2">
                        <span className={FIELD_LABEL}>Experience</span>
                        <Segment label="Which experience" value={f.expBasis} options={[['total', 'Total'], ['relevant', 'Relevant']]} onChange={expBasis => update({ expBasis })} />
                    </div>
                    <div className="flex items-center gap-x-2 gap-y-2">
                        <NumberInput label="Minimum years of experience" placeholder="Min" value={f.expMin} onChange={expMin => update({ expMin })} />
                        <span className="text-sm text-text-secondary">to</span>
                        <NumberInput label="Maximum years of experience" placeholder="Max" value={f.expMax} onChange={expMax => update({ expMax })} />
                        <span className="text-sm text-text-secondary">yrs</span>
                    </div>
                    {inverted(f.expMin, f.expMax) && <BadRange />}
                </div>

                <div className="space-y-2">
                    <span className={FIELD_LABEL}>Notice period</span>
                    <div role="group" aria-label="Notice period. Choose one or more." className="flex flex-wrap gap-1.5">
                        <Pill on={f.notice.length === 0 && !f.servingNotice && f.includeUnknownNotice !== false} onClick={() => update({ notice: [], servingNotice: false, includeUnknownNotice: true })}>Any</Pill>
                        {NOTICE_BUCKETS.map(b => <Pill key={b.id} on={f.notice.includes(b.id)} onClick={() => toggleNotice(b.id)}>{b.label}</Pill>)}
                        <span className={has('servingNotice') ? '' : 'opacity-55'} title={has('servingNotice') ? undefined : RESUME_NOTE}>
                            <Pill on={f.servingNotice} disabled={!has('servingNotice')} onClick={() => update({ servingNotice: !f.servingNotice })}>Currently serving notice</Pill>
                        </span>
                    </div>
                    {!has('servingNotice') && <p className="text-xs text-text-tertiary">Currently serving notice: {RESUME_NOTE.toLowerCase()}</p>}
                    <label className={CHECK_ROW}>
                        <input type="checkbox" checked={f.includeUnknownNotice !== false} onChange={e => update({ includeUnknownNotice: e.target.checked })} className={CHECK_BOX} />
                        Include unknown notice periods
                    </label>
                </div>

                <div className="space-y-2">
                    <div className="flex items-center justify-between gap-x-2 gap-y-2">
                        <span className={FIELD_LABEL}>Salary</span>
                        <Segment label="Which salary" value={f.salaryBasis} options={[['current', 'Current'], ['expected', 'Expected']]} onChange={salaryBasis => update({ salaryBasis })} />
                    </div>
                    {/* Revamp fix: the salary type was squeezed between the label and the segment; it has its own row now. */}
                    <select className={INPUT} aria-label="Salary type" value={f.salaryType ?? 'inhand'} onChange={e=>update({salaryType:e.target.value as 'ctc'|'inhand',salaryMin:null,salaryMax:null})}><option value="inhand">In-hand pay</option><option value="ctc">CTC (total package)</option></select>
                    <div className="flex items-center gap-1.5">
                        <NumberInput label="Minimum salary" placeholder="Min" value={f.salaryMin} onChange={salaryMin => update({ salaryMin })} />
                        <span className="text-sm text-text-secondary">to</span>
                        <NumberInput label="Maximum salary" placeholder="Max" value={f.salaryMax} onChange={salaryMax => update({ salaryMax })} />
                        <Dropdown variant="tight" align="right" label="Salary unit" value={f.salaryUnit} options={UNIT_OPTIONS} onChange={salaryUnit => update({ salaryUnit, salaryMin: null, salaryMax: null })} />
                    </div>
                    {inverted(f.salaryMin, f.salaryMax) && <BadRange />}
                    <label className={CHECK_ROW}>
                        <input type="checkbox" checked={f.includeNoSalary} onChange={e => update({ includeNoSalary: e.target.checked })} className={CHECK_BOX} />
                        Include candidates who did not mention their salary
                    </label>
                </div>

                {/* Phase 2 (owner 2026-11-10): a stored resume linked to the candidate. Greyed out until the resume update is applied. */}
                <div className="space-y-4">
                <Gate open={!!availability?.applied} note="Available once the resume update is applied">
                    <div className="space-y-2">
                        <span className={FIELD_LABEL}>Resume on file</span>
                        <div role="group" aria-label="Resume on file" className="flex flex-wrap gap-1.5">
                            <Pill on={f.hasResume === ''} onClick={() => update({ hasResume: '' })}>Any</Pill>
                            <Pill on={f.hasResume === 'yes'} onClick={() => update({ hasResume: 'yes' })}>Has resume</Pill>
                            <Pill on={f.hasResume === 'no'} onClick={() => update({ hasResume: 'no' })}>No resume</Pill>
                        </div>
                    </div>
                    {/* Owner 2026-11-24: leave out people messaged recently, so nobody is contacted twice in a short time. */}
                    <div className="space-y-2">
                        <span className={FIELD_LABEL}>Last contacted</span>
                        <div role="group" aria-label="Last contacted" className="flex flex-wrap gap-1.5">
                            <Pill on={!f.notContactedDays} onClick={() => update({ notContactedDays: null })}>Any</Pill>
                            {([7, 30, 90, 180] as const).map(d => <Pill key={d} on={f.notContactedDays === d} onClick={() => update({ notContactedDays: d })}>{d===180?'Not in 6 months':`Not in ${d} days`}</Pill>)}
                        </div>
                        <div className="grid gap-2 sm:grid-cols-2">
                            <label className="space-y-1.5"><span className="block text-xs font-medium text-text-secondary">Contacted from</span><input className={INPUT} aria-label="Contacted from" type="date" value={f.contactedAfter ?? ''} onChange={e=>update({contactedAfter:e.target.value||null})}/></label>
                            <label className="space-y-1.5"><span className="block text-xs font-medium text-text-secondary">Contacted to</span><input className={INPUT} aria-label="Contacted to" type="date" value={f.contactedBefore ?? ''} onChange={e=>update({contactedBefore:e.target.value||null})}/></label>
                        </div>
                    </div>
                    <label className="block space-y-2"><span className={FIELD_LABEL}>Applied for role</span><select className={INPUT} aria-label="Applied for role" value={f.appliedPositionId ?? ''} onChange={e=>update({appliedPositionId:e.target.value||null})}><option value="">Any past hiring request</option>{pastRoles.map(role=><option key={role.id} value={role.id}>{role.title}</option>)}</select></label>
                    <label className={CHECK_ROW}><input type="checkbox" checked={!!f.includeIncomplete} onChange={e=>update({includeIncomplete:e.target.checked})} className={CHECK_BOX} />Include incomplete profiles (no phone or email)</label>
                    {/* Owner 2026-11-15: blacklisted people are left out of every search unless asked for. */}
                    <label className={CHECK_ROW}>
                        <input type="checkbox" checked={f.showBlacklisted} onChange={e => update({ showBlacklisted: e.target.checked })} className={CHECK_BOX} />
                        Show blacklisted
                    </label>
                </Gate>
                </div>

                <div className="divide-y divide-border-subtle">
                    <Section title="Employment details" count={employmentCount} open={section === 'employment'} onToggle={() => toggle('employment')}>
                        <Field label="Role sourced for" htmlFor="cand-role">
                            <TokenField id="cand-role" orgId={orgId} field="role" tokens={(f.roles ?? (f.role?[f.role]:[])).map(text=>({text}))} onAdd={values=>update({role:'',roles:[...(f.roles ?? (f.role?[f.role]:[])),...values]})} onRemove={text=>update({role:'',roles:(f.roles ?? (f.role?[f.role]:[])).filter(x=>x!==text)})} placeholder="Add roles"/>
                        </Field>
                        <Field label="Current company" htmlFor="cand-company">
                            <OptionInput id="cand-company" orgId={orgId} field="company" value={f.company} onChange={company => update({ company })} placeholder="Company name" />
                        </Field>
                        <Field label="Current designation" htmlFor="cand-designation">
                            <TokenField id="cand-designation" orgId={orgId} field="designation" tokens={(f.designations ?? (f.designation?[f.designation]:[])).map(text=>({text}))} onAdd={values=>update({designation:'',designations:[...(f.designations ?? (f.designation?[f.designation]:[])),...values]})} onRemove={text=>update({designation:'',designations:(f.designations ?? (f.designation?[f.designation]:[])).filter(x=>x!==text)})} placeholder="Add designations"/>
                        </Field>
                        <Gate open={has('industry')} note={RESUME_NOTE}>
                            <Field label="Industry" htmlFor="cand-industry">
                                <OptionInput id="cand-industry" orgId={orgId} field="industry" value={f.industry} onChange={industry => update({ industry })} placeholder="e.g. Real estate" />
                            </Field>
                        </Gate>
                        <Field label="Sources" htmlFor="cand-sources"><TokenField id="cand-sources" orgId={orgId} field="source" tokens={(f.sources??[]).map(text=>({text}))} onAdd={values=>update({sources:[...(f.sources??[]),...values]})} onRemove={text=>update({sources:(f.sources??[]).filter(x=>x!==text)})} placeholder="Add sources"/></Field>
                        {/* Revamp: the status boxes as chips, like every other many-of choice in the panel (the same checked set). */}
                        <Field label="Statuses"><div role="group" aria-label="Statuses. Choose one or more." className="flex flex-wrap gap-1.5">{RECORD_STATUSES.map(status=>{const selected=f.statuses ?? (f.status?[f.status]:[]);const on=selected.includes(status);return <Pill key={status} on={on} onClick={()=>update({status:'',statuses:on?selected.filter(s=>s!==status):[...selected,status]})}>{STATUS_LABELS[status]}</Pill>;})}</div></Field>
                        <Field label="Sourced in">
                            <div role="group" aria-label="Sourced in" className="flex flex-wrap gap-1.5">
                                <Pill on={f.sourcedMonths === null} onClick={() => update({ sourcedMonths: null })}>Any time</Pill>
                                {SOURCED_MONTHS.map((m: SourcedMonths) => <Pill key={m} on={f.sourcedMonths === m} onClick={() => update({ sourcedMonths: m })}>{m === 12 ? '1 year' : `${m} months`}</Pill>)}
                            </div>
                        </Field>
                    </Section>

                    <Section title="Education details" count={educationCount} open={section === 'education'} onToggle={() => toggle('education')}>
                        {levels.map(level => {
                            const e = f.education[level.id];
                            return (
                                <Gate key={level.id} open={has(level.id)} note={RESUME_NOTE}>
                                    <Field label={`${level.label} qualification`}>
                                        <div role="group" aria-label={`${level.label} qualification`} className="flex flex-wrap gap-1.5">
                                            {([['any', 'Any'], ['specific', 'Specific'], ['none', 'None']] as [EducationMode, string][]).map(([mode, text]) => (
                                                <Pill key={mode} on={e.mode === mode} onClick={() => setEducation(level.id, { mode })}>{text}</Pill>
                                            ))}
                                        </div>
                                        <Reveal open={e.mode === 'specific'}>
                                            <div role="group" aria-label={`Choose ${level.label} qualifications`} className="mt-1.5 flex flex-wrap gap-1.5 rounded-xl bg-surface-elevated px-2 py-2">
                                                {level.options.map(option => (
                                                    <Pill key={option} on={e.picks.includes(option)} onClick={() => setEducation(level.id, { picks: toggleIn(e.picks, option) })}>{option}</Pill>
                                                ))}
                                            </div>
                                        </Reveal>
                                    </Field>
                                </Gate>
                            );
                        })}
                        {!showPpg && f.education.ppg.mode === 'any' && (
                            <button type="button" onClick={() => setShowPpg(true)} className={LINK}>+ Add PPG/Doctorate</button>
                        )}
                        <Gate open={has('institute')} note={RESUME_NOTE}>
                            <Field label="Institute" htmlFor="cand-institute">
                                <OptionInput id="cand-institute" orgId={orgId} field="institute" value={f.institute} onChange={institute => update({ institute })} placeholder="Institute name" />
                            </Field>
                        </Gate>
                        <Gate open={has('educationType')} note={RESUME_NOTE}>
                            <Field label="Education type">
                                <div role="group" aria-label="Education type. Choose one or more." className="flex flex-wrap gap-1.5">
                                    {EDUCATION_TYPES.map(t => (
                                        <Pill key={t.id} on={f.educationTypes.includes(t.id)} onClick={() => update({ educationTypes: toggleIn(f.educationTypes, t.id) })}>
                                            {t.label}
                                        </Pill>
                                    ))}
                                </div>
                            </Field>
                        </Gate>
                        <Gate open={has('degreeYear')} note={RESUME_NOTE}>
                            <Field label="Year of degree completion">
                                <div className="flex items-center gap-x-2 gap-y-2">
                                    <NumberInput label="Degree completed from year" placeholder="From" value={f.degreeYearFrom} onChange={degreeYearFrom => update({ degreeYearFrom })} />
                                    <span className="text-sm text-text-secondary">to</span>
                                    <NumberInput label="Degree completed to year" placeholder="To" value={f.degreeYearTo} onChange={degreeYearTo => update({ degreeYearTo })} />
                                </div>
                                {inverted(f.degreeYearFrom, f.degreeYearTo) && <BadRange />}
                            </Field>
                        </Gate>
                    </Section>

                    <Section title="Diversity hiring" count={diversityCount} open={section === 'diversity'} onToggle={() => toggle('diversity')}>
                        <Gate open={false} note={APPROVAL_NOTE}>
                            <Field label="Gender">
                                <div className="flex flex-wrap gap-1.5">
                                    <Pill on onClick={noop}>All candidates</Pill>
                                    <Pill on={false} onClick={noop}>Male</Pill>
                                    <Pill on={false} onClick={noop}>Female</Pill>
                                </div>
                            </Field>
                        </Gate>
                        <Gate open={false} note={APPROVAL_NOTE}>
                            <Field label="Age">
                                <div className="flex items-center gap-x-2 gap-y-2">
                                    <NumberInput label="Minimum age" placeholder="Min" value={null} onChange={noop} />
                                    <span className="text-sm text-text-secondary">to</span>
                                    <NumberInput label="Maximum age" placeholder="Max" value={null} onChange={noop} />
                                    <span className="text-sm text-text-secondary">yrs</span>
                                </div>
                            </Field>
                        </Gate>
                        <Gate open={has('careerBreak')} note={RESUME_NOTE}>
                            <Field label="Candidates with career break">
                                <div><Pill on={f.careerBreak} onClick={() => update({ careerBreak: !f.careerBreak })}>Returning after a career break</Pill></div>
                            </Field>
                        </Gate>
                        <Gate open={false} note={APPROVAL_NOTE}>
                            <Field label="Differently-abled">
                                <div><Dropdown label="Differently-abled" value="" options={DISABILITY_OPTIONS} onChange={noop} /></div>
                            </Field>
                        </Gate>
                        <Gate open={has('defence')} note={RESUME_NOTE}>
                            <Field label="Defence background">
                                <div><Dropdown label="Defence background" value={f.defence} options={DEFENCE_FILTER_OPTIONS} onChange={defence => update({ defence })} /></div>
                            </Field>
                        </Gate>
                    </Section>
                </div>
            </div>
        </div>
    );
}

/** The slim strip the panel collapses to. Filters stay applied, so the strip says how many are in use. */
export function FilterStrip({ activeCount, onExpand, collapseStyle = 'panel' }: { activeCount: number; onExpand: () => void; collapseStyle?: PanelToggleVariant }) {
    return (
        <button type="button" onClick={onExpand} aria-label={activeCount ? `Show filters. ${activeCount} in use.` : 'Show filters'} title="Show filters"
            className={`flex w-full flex-col items-center gap-3 rounded-xl py-2.5 text-[13px] font-semibold text-text-secondary transition-colors hover:bg-muted hover:text-text-primary ${FOCUS}`}>
            {/* Looks like PanelToggle (the strip itself is the button, so it cannot hold another one) */}
            <span className={`flex ${PANEL_TOGGLE_LOOK[collapseStyle]}`}><PanelToggleIcon variant={collapseStyle} collapsed /></span>
            {activeCount > 0 && <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/10 px-1.5 text-xs font-bold text-primary-dark dark:text-primary">{activeCount}</span>}
            <span className="rotate-180 tracking-[.02em] [writing-mode:vertical-rl]">{activeCount > 0 ? 'Filters on' : 'Filters'}</span>
        </button>
    );
}
