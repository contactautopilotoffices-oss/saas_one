'use client';

import { BarChart3, BriefcaseBusiness, Calculator, ShieldCheck } from 'lucide-react';
import type { ApprovalCompensation } from '@/backend/lib/candidates/candidate-approval-types';
import {
    balancePersonalAllowance, calculateCompensation, calculateCtc, CTC_MODES, CTC_REVIEW_ROWS, CTC_ROWS, CTC_SKILLS, CTC_STATES, CTC_WAGES,
    ctcReviewIssue, ctcSnapshot, ctcStateFor, ctcTotals, type CtcBreakup, type CtcInputs, type CtcScenario, type CtcSkill, type CtcState,
} from '@/backend/lib/candidates/ctc-calculator';
import { BTN_GHOST, INPUT, LABEL } from './ui';

export type SalaryDraft = Omit<CtcInputs, 'state' | 'basicFloor' | 'vda'> & {
    state: CtcState | ''; skill: CtcSkill | ''; basicFloor: string; vda: string; reviewed: boolean; lines: CtcBreakup | null;
};

export function salaryDraft(location: string, prior?: CtcBreakup | null, saved?: ApprovalCompensation | null, joiningDate = ''): SalaryDraft {
    const [, state, skill, basic, vda] = CTC_REVIEW_ROWS;
    const payrollMonth = Number(joiningDate.slice(5, 7)) || Number(new Intl.DateTimeFormat('en', { month: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date()));
    return {
        pf: true, esi: 'auto', maharashtraExemption: false, statutoryBonus: false, mediclaim: 408, otherDeductions: 0, payrollMonth,
        ...saved?.inputs, state: CTC_STATES[prior?.[state] ?? -1] ?? saved?.inputs.state ?? ctcStateFor(location),
        skill: CTC_SKILLS[prior?.[skill] ?? -1] ?? saved?.skill ?? '',
        basicFloor: String(prior?.[basic] ?? saved?.inputs.basicFloor ?? ''), vda: String(prior?.[vda] ?? saved?.inputs.vda ?? ''),
        reviewed: false, lines: prior && ctcSnapshot(prior) ? prior : saved?.lines ?? null,
    };
}

export function draftRates(draft: SalaryDraft) {
    const { skill, state, basicFloor, vda, pf, esi, maharashtraExemption, statutoryBonus, mediclaim, payrollMonth, ptOverride, otherDeductions, monthlyBonus } = draft;
    if (!state || !skill || !(Number(basicFloor) > 0) || vda === '') return null;
    return { skill, inputs: { state, basicFloor: Number(basicFloor), vda: Number(vda),
        pf, esi, maharashtraExemption, statutoryBonus, mediclaim, payrollMonth, ptOverride, otherDeductions, monthlyBonus } };
}

export function draftLines(draft: SalaryDraft, annual: number) {
    const rates = draftRates(draft);
    return draft.lines ?? (rates ? calculateCtc(annual, rates.inputs) : null);
}

const money = (amount: number) => `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const numeric = (value: string) => Math.max(0, Number(value) || 0);

function summaryRows(lines: CtcBreakup) {
    const totals = ctcTotals(lines);
    return [['Annual CTC', totals.annual], ['Monthly CTC', totals.annual / 12], ['Monthly gross', totals.gross],
        [lines['TDS (estimated)'] ? 'Estimated take-home' : 'Take-home before TDS', totals.net]] as const;
}

export function SalaryTotals({ lines }: { lines: CtcBreakup }) {
    return <dl aria-live="polite" className="grid grid-cols-2 gap-2 rounded-xl bg-indigo-50/60 p-3 text-sm sm:grid-cols-4 dark:bg-indigo-500/10">
        {summaryRows(lines).map(([label, value]) => <div key={label}><dt className={LABEL}>{label}</dt><dd className="font-semibold">{money(value)}</dd></div>)}
    </dl>;
}

const months = Array.from({ length: 12 }, (_, index) => new Date(Date.UTC(2020, index, 1)).toLocaleString('en', { month: 'long', timeZone: 'UTC' }));
const block = 'rounded-2xl border border-indigo-200/70 bg-surface p-4 dark:border-indigo-400/25';
const icon = 'grid size-9 shrink-0 place-items-center rounded-xl bg-indigo-100 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-200';

export function SalaryCalculator({ draft, onChange, annual, location, scenario, onScenarioChange, onLocationChange }: {
    draft: SalaryDraft; onChange: (draft: SalaryDraft) => void; annual: number; location: string;
    scenario?: CtcScenario; onScenarioChange?: (scenario: CtcScenario) => void; onLocationChange?: (location: string) => void;
}) {
    const { state, skill, basicFloor, vda } = draft;
    const rates = draftRates(draft);
    const calculation = scenario && rates ? calculateCompensation(scenario, rates.inputs) : null;
    const lines = scenario ? calculation?.lines : draftLines(draft, annual);
    const totals = lines && ctcTotals(lines);
    const issue = scenario ? calculation?.issue : lines && ctcReviewIssue(lines, annual, numeric(basicFloor), numeric(vda));
    const balanced = lines && !scenario && balancePersonalAllowance(lines, annual);
    function assumptions(patch: Partial<SalaryDraft>) { onChange({ ...draft, lines: null, reviewed: false, ...patch }); }
    function select(state: SalaryDraft['state'], skill: SalaryDraft['skill']) {
        const wage = state && skill ? CTC_WAGES[state][skill] : undefined;
        assumptions({ state, skill, basicFloor: String(wage?.[0] ?? ''), vda: String(wage?.[1] ?? '') });
    }

    return <section aria-label="CTC calculator" className="space-y-3">
        <div className={`${block} grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(13rem,17rem)]`}>
            <div className="min-w-0 space-y-3">
                <h3 className="flex items-center gap-2 font-semibold"><span className={icon}><BriefcaseBusiness size={19} aria-hidden /></span>Work Location &amp; Compensation</h3>
                {scenario && <div className="grid gap-3 sm:grid-cols-2">
                    <label className="text-sm"><span className={LABEL}>Calculate from</span><select className={INPUT} value={scenario.mode}
                        onChange={e => onScenarioChange?.({ ...scenario, mode: e.target.value as CtcScenario['mode'], target: e.target.value === 'annualCtc' ? annual || NaN : NaN })}>
                        {Object.entries(CTC_MODES).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}</select></label>
                    <label className="text-sm"><span className={LABEL}>Target {scenario.mode === 'grossHike' || scenario.mode === 'ctcHike' ? '(%)' : '(₹)'}</span>
                        <input className={INPUT} type="number" step="0.01" value={Number.isFinite(scenario.target) ? scenario.target : ''}
                            onChange={e => onScenarioChange?.({ ...scenario, target: e.target.valueAsNumber })} /></label>
                    {scenario.mode === 'grossHike' && <label className="text-sm"><span className={LABEL}>Previous monthly gross (₹)</span><input className={INPUT}
                        type="number" min={0} step="0.01" value={scenario.previousGross ?? ''} onChange={e => onScenarioChange?.({ ...scenario, previousGross: numeric(e.target.value) })} /></label>}
                    {(scenario.mode === 'ctcHike' || scenario.mode === 'ctcIncrease') && <label className="text-sm"><span className={LABEL}>Previous annual CTC (₹)</span><input className={INPUT}
                        type="number" min={0} step="0.01" value={scenario.previousAnnual ?? ''} onChange={e => onScenarioChange?.({ ...scenario, previousAnnual: numeric(e.target.value) })} /></label>}
                </div>}
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {onLocationChange ? <label className="text-sm"><span className={LABEL}>Work location</span><input className={INPUT} value={location}
                        onChange={e => onLocationChange(e.target.value)} /></label> : location && <div className="text-sm"><span className={LABEL}>Work location</span>{location}</div>}
                    <label className="text-sm"><span className={LABEL}>Work state</span><select className={INPUT} value={state} onChange={e => select(e.target.value as SalaryDraft['state'], skill)}>
                        <option value="">Select work state</option>{CTC_STATES.map(value => <option key={value}>{value}</option>)}</select></label>
                    <label className="text-sm"><span className={LABEL}>Wage category</span><select className={INPUT} value={skill} onChange={e => select(state, e.target.value as SalaryDraft['skill'])}>
                        <option value="">Select wage category</option>{CTC_SKILLS.map(value => <option key={value}>{value}</option>)}</select></label>
                    <label className="text-sm"><span className={LABEL}>Monthly basic wage floor (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={basicFloor} onChange={e => assumptions({ basicFloor: e.target.value })} /></label>
                    <label className="text-sm"><span className={LABEL}>Monthly VDA floor (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={vda} onChange={e => assumptions({ vda: e.target.value })} /></label>
                    <label className="text-sm"><span className={LABEL}>Payroll month</span><select className={INPUT} value={draft.payrollMonth} onChange={e => assumptions({ payrollMonth: Number(e.target.value) })}>
                        {months.map((month, i) => <option key={month} value={i + 1}>{month}</option>)}</select></label>
                </div>
                {state && skill && !CTC_WAGES[state][skill] && <p className="text-sm text-text-secondary">Enter the applicable basic and VDA floors for this category.</p>}
                <div className="border-t border-border-subtle pt-3">
                    <h4 className="flex items-center gap-2 text-sm font-semibold"><ShieldCheck className="size-4 text-indigo-600" aria-hidden />Calculation settings</h4>
                    <div className="mt-2 grid items-end gap-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
                        <label><span className={LABEL}>ESI coverage</span><select className={INPUT} value={draft.esi} onChange={e => assumptions({ esi: e.target.value as CtcInputs['esi'] })}>
                            <option value="auto">Auto-calculate ESI</option><option value="off">Full exemption</option></select></label>
                        <label><span className={LABEL}>Monthly medical insurance (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={draft.mediclaim} onChange={e => assumptions({ mediclaim: numeric(e.target.value) })} /></label>
                        <label><span className={LABEL}>Monthly bonus (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={draft.monthlyBonus ?? ''} placeholder="Automatic or zero"
                            onChange={e => assumptions({ monthlyBonus: e.target.value === '' ? undefined : numeric(e.target.value) })} /></label>
                        <label><span className={LABEL}>Professional tax override (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={draft.ptOverride ?? ''} placeholder="Automatic"
                            onChange={e => assumptions({ ptOverride: e.target.value === '' ? undefined : numeric(e.target.value) })} /></label>
                        <label><span className={LABEL}>Other monthly deductions (₹)</span><input className={INPUT} type="number" min={0} step="0.01" value={draft.otherDeductions}
                            onChange={e => assumptions({ otherDeductions: numeric(e.target.value) })} /></label>
                        <div className="space-y-2">
                            <label className="block"><input type="checkbox" checked={draft.pf} onChange={e => assumptions({ pf: e.target.checked })} /> Include PF and EDLI</label>
                            <label className="block"><input type="checkbox" checked={draft.statutoryBonus} disabled={draft.monthlyBonus !== undefined}
                                onChange={e => assumptions({ statutoryBonus: e.target.checked })} /> Auto-calculate statutory bonus</label>
                        </div>
                        {state === 'Maharashtra' && <label className="sm:col-span-2"><input type="checkbox" checked={draft.maharashtraExemption} onChange={e => assumptions({ maharashtraExemption: e.target.checked })} /> Apply Maharashtra professional tax exemption up to ₹25,000</label>}
                    </div>
                </div>
            </div>
            <aside className="rounded-2xl bg-indigo-50 p-4 dark:bg-indigo-400/10" aria-label="CTC summary">
                <h4 className="mb-3 flex items-center gap-2 font-semibold"><Calculator className="size-4 text-indigo-600 dark:text-indigo-300" aria-hidden />CTC Summary</h4>
                {lines ? <dl aria-live="polite" className="divide-y divide-indigo-200/60 text-sm dark:divide-indigo-300/20">{summaryRows(lines).map(([label, value]) =>
                    <div className="flex justify-between gap-2 py-2" key={label}><dt>{label}</dt><dd className="font-semibold tabular-nums">{money(value)}</dd></div>)}</dl>
                    : <p className="text-sm text-text-secondary">Enter a pay target, wage category and wage floors to calculate compensation.</p>}
            </aside>
        </div>
        {issue && <p role="status" className="text-sm text-error">{issue}</p>}
        {lines && totals && <div className={`${block} space-y-3`}>
            <h3 className="flex items-center gap-2 font-semibold"><span className={icon}><BarChart3 size={18} aria-hidden /></span>{scenario ? 'Review the breakdown' : 'Review and edit the breakdown'}</h3>
            <div className="grid gap-2 lg:grid-cols-3">
                {([['Monthly earnings', CTC_ROWS.earnings, totals.gross], ['Monthly deductions', CTC_ROWS.deductions, totals.deductions], ['Annual employer costs', CTC_ROWS.benefits, totals.benefits]] as const)
                    .map(([label, rows, total]) => <fieldset key={label} className="min-w-0 rounded-xl border border-border-subtle bg-surface-elevated/70 px-3 pb-2">
                        <legend className="px-1 text-sm font-semibold">{label}</legend>
                        {rows.filter(key => scenario || key === 'Professional tax (monthly average)' ? lines[key] !== undefined
                            : key !== 'Professional tax' || lines['Professional tax (monthly average)'] === undefined).map(key => <label key={key} className="flex min-h-8 items-center justify-between gap-2 border-b border-border-subtle text-xs">
                            <span>{key}</span>{scenario ? <span className="font-medium tabular-nums">{money(lines[key])}</span>
                                : <input aria-label={`${key} (₹)`} className={`${INPUT} my-1 max-w-24 text-right`} type="number" min={0} step="0.01" value={lines[key] ?? 0} readOnly={key === 'Annual CTC rounding adjustment'}
                                    onChange={e => onChange({ ...draft, reviewed: false, lines: { ...lines, [key]: numeric(e.target.value) } })} />}
                        </label>)}
                        <div className="flex justify-between gap-2 pt-2 text-sm font-semibold"><span>Total</span>{money(total)}</div>
                    </fieldset>)}
            </div>
            {!scenario && <>
                <div className="flex flex-wrap gap-2">
                    {draft.lines && <button type="button" className={BTN_GHOST} onClick={() => assumptions({})}>Reset calculation</button>}
                    {Math.abs(annual - totals.annual) > 0.05 && <button type="button" className={BTN_GHOST} disabled={!balanced}
                        onClick={() => { if (balanced) onChange({ ...draft, reviewed: false, lines: balanced }); }}>Balance to approved CTC</button>}
                </div>
                <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={draft.reviewed}
                    disabled={!!issue || !rates} onChange={e => onChange({ ...draft, reviewed: e.target.checked })} />
                    I checked the work site, wage category and payroll deductions for this breakdown.</label>
            </>}
        </div>}
    </section>;
}
