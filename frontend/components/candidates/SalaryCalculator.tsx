'use client';

import { useId, type ReactNode } from 'react';
import { Briefcase, Calculator, ChartColumnIncreasing, ChevronDown, MapPin } from 'lucide-react';
import type { ApprovalDetails, ApprovalPacket } from '@/backend/lib/candidates/candidate-approval-types';
import {
    calculateCompensation, CTC_BONUSES, CTC_MODES, CTC_REVIEW_ROWS, CTC_ROWS, CTC_SKILLS, CTC_STATES, CTC_WAGES,
    ctcRound, ctcStateFor, ctcTargetMonthly, ctcTotals, ctcWageSource, DEFAULT_CTC_FORM,
    type CtcBreakup, type CtcField, type CtcInputs, type CtcScenario, type CtcSkill, type CtcState,
} from '@/backend/lib/candidates/ctc-calculator';
import { INPUT } from './ui';

type DeductionKey = 'employeePfOverride' | 'employeeEsiOverride' | 'ptOverride' | 'otherDeductions';
type BonusKey = keyof typeof CTC_BONUSES;
type SalaryDraft = Omit<CtcInputs, 'state' | 'basicFloor' | 'vda' | DeductionKey | BonusKey> & Partial<Record<DeductionKey, string>> & Record<BonusKey, string> & {
    state: CtcState | ''; skill: CtcSkill | ''; basicFloor: string; vda: string; scenario: CtcScenario;
    otherDeductions: string;
};

export function salaryDraft(details: Partial<ApprovalDetails>, packet?: ApprovalPacket | null): SalaryDraft {
    const saved = packet?.salaryDraft ?? packet?.compensation;
    const prior = packet?.breakup;
    const [, stateRow, skillRow, basicRow, vdaRow] = CTC_REVIEW_ROWS;
    const state = saved?.inputs.state ?? CTC_STATES[prior?.[stateRow] ?? -1] ?? ctcStateFor(details.location ?? '');
    const skill = saved?.skill ?? CTC_SKILLS[prior?.[skillRow] ?? -1] ?? '';
    const wage = state && skill ? CTC_WAGES[state][skill] : undefined;
    const old = saved?.scenario;
    const bonuses = saved?.inputs ?? details;
    return {
        pf: true, esi: 'auto', maharashtraExemption: false, statutoryBonus: false, mediclaim: 408,
        payrollMonth: Number(details.joiningDate?.slice(5, 7)) || Number(new Intl.DateTimeFormat('en', { month: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date())),
        ...saved?.inputs,
        gender: saved?.inputs.gender ?? (saved?.inputs.maharashtraExemption ? 'Female' : 'Other'),
        employeePfOverride: String(saved?.inputs.employeePfOverride ?? ''),
        employeeEsiOverride: String(saved?.inputs.employeeEsiOverride ?? ''),
        ptOverride: saved?.inputs.ptOverride === undefined ? undefined : String(saved.inputs.ptOverride),
        otherDeductions: String(saved?.inputs.otherDeductions || ''),
        performanceBonus: String(bonuses.performanceBonus || ''), joiningBonus: String(bonuses.joiningBonus || ''),
        state, skill, basicFloor: String(saved?.inputs.basicFloor ?? prior?.[basicRow] ?? wage?.[0] ?? ''),
        vda: String(saved?.inputs.vda ?? prior?.[vdaRow] ?? wage?.[1] ?? ''),
        scenario: old ? {
            ...old, hikePercent: old.hikePercent ?? (old.mode.endsWith('Hike') ? old.target : undefined),
            ctcIncrease: old.ctcIncrease ?? (old.mode === 'ctcIncrease' ? old.target : undefined),
        } : { mode: 'annualCtc', target: Number(details.proposedCtc) || NaN, previousAnnual: Number(details.previousCtc) || undefined },
    };
}

export function salaryCalculation(draft: SalaryDraft) {
    const { skill, scenario, state, basicFloor, vda, employeePfOverride, employeeEsiOverride, ptOverride, otherDeductions, performanceBonus, joiningBonus, ...options } = draft;
    if (!state || !skill || !(Number(basicFloor) > 0) || vda === '') return null;
    if ((scenario.mode === 'grossHike' || scenario.mode === 'ctcHike') && scenario.hikePercent === undefined ||
        scenario.mode === 'ctcIncrease' && scenario.ctcIncrease === undefined) return null;
    const inputs = { ...options, state, basicFloor: Number(basicFloor), vda: Number(vda), otherDeductions: Number(otherDeductions),
        performanceBonus: Number(performanceBonus), joiningBonus: Number(joiningBonus),
        employeePfOverride: employeePfOverride ? Number(employeePfOverride) : undefined,
        employeeEsiOverride: employeeEsiOverride ? Number(employeeEsiOverride) : undefined,
        ptOverride: ptOverride ? Number(ptOverride) : undefined };
    const calculation = calculateCompensation(scenario, inputs);
    return calculation ? { ...calculation, compensation: { inputs, skill, scenario: { ...scenario, target: Number.isFinite(scenario.target) ? scenario.target : 0 } } } : null;
}

export const salaryMoney = (amount: number) => `₹${ctcRound(amount).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export function SalaryTotals({ lines }: { lines: CtcBreakup }) {
    const t = ctcTotals(lines);
    const hasBonuses = Object.values(CTC_BONUSES).some(label => lines[label] > 0);
    return <dl aria-live="polite" className="grid grid-cols-2 gap-2 rounded-xl bg-indigo-50/60 p-3 text-sm sm:grid-cols-4 dark:bg-indigo-500/10">
        {([[lines[CTC_BONUSES.joiningBonus] > 0 ? 'First-year annual CTC' : 'Annual CTC', t.annual],
            [hasBonuses ? 'Monthly CTC (average)' : 'Monthly CTC', t.annual / 12], ['Monthly gross', t.gross], ['Monthly in-hand', t.net]] as const)
            .map(([label, value]) => <div key={label}><dt className="text-text-secondary">{label}</dt><dd className="font-semibold">{salaryMoney(value)}</dd></div>)}
    </dl>;
}

const earnings = [
    ['Basic', CTC_ROWS.earnings[0], 'Greater of statutory/basic floor or (50% gross − VDA)'],
    ['VDA', CTC_ROWS.earnings[1], 'From state-wise October payroll or historical source'],
    ['HRA', CTC_ROWS.earnings[2], 'Up to 50% of Basic subject to gross balance'],
    ['LTA', CTC_ROWS.earnings[3], '10% Basic if gross ≥ ₹50,000 and residual permits'],
    ['Conveyance / Personal Allowance', CTC_ROWS.earnings[5], 'Balancing amount'],
    ['Statutory Bonus', CTC_ROWS.earnings[4], 'Optional 8.33% statutory basic at gross ≤ ₹21,000; review eligibility'],
] as const;
const deductions = [
    ['Provident Fund', CTC_ROWS.deductions[0], 'Auto: 12% of PF wages up to ₹25,000 ceiling; company setting', 'employeePfOverride'],
    ['ESIC', CTC_ROWS.deductions[1], 'Auto: 0.75% of eligible gross; review continuity exceptions', 'employeeEsiOverride'],
    ['Professional Tax', CTC_ROWS.deductions[6], 'State slab; can manually override', 'ptOverride'],
    ['LWF / other fixed deduction', CTC_ROWS.deductions[5], 'User input; also use this for other deductions', 'otherDeductions'],
] as const;
const employer = [
    ['Employer Provident Fund', CTC_ROWS.benefits[0], '12% PF wages up to ₹25,000 ceiling'],
    ['PF Admin + EDLI', CTC_ROWS.benefits[2], '1% PF wages, based on recent annexure'],
    ['ESIC Employer', CTC_ROWS.benefits[1], '3.25% gross if eligible'],
    ['Medical Insurance', CTC_ROWS.benefits[3], 'Monthly company cost'],
] as const;
const rowClass = '[&>*]:px-2.5 [&>*]:py-0.5!';
const headerClass = 'bg-indigo-50/70 text-text-primary dark:bg-indigo-400/10';
const editClass = `${INPUT} sm:h-8 sm:px-2.5 sm:text-[13px]`;
const iconClass = 'grid size-8 shrink-0 place-items-center rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-200';

export function SalaryCalculator({ draft, onChange, approved, fields = DEFAULT_CTC_FORM }: {
    draft: SalaryDraft; onChange: (draft: SalaryDraft) => void; approved: Partial<ApprovalDetails>; fields?: CtcField[];
}) {
    const { state, skill, scenario } = draft;
    const inputId = useId();
    const calculation = salaryCalculation(draft);
    const lines = calculation?.lines;
    const totals = lines && ctcTotals(lines);
    const hasBonuses = Number(draft.performanceBonus) > 0 || Number(draft.joiningBonus) > 0;
    const issue = calculation?.issue;
    const paySource = state && skill ? ctcWageSource(state, skill) : 'Choose state and wage skill category';
    const warnings = totals ? ([['Annual CTC', totals.annual, approved.proposedCtc], ['Monthly gross', totals.gross, approved.joiningGrossMonthly],
        ['Monthly in-hand', totals.net, approved.proposedSalary]] as const).flatMap(([label, actual, baseline]) => {
            const diff = ctcRound(actual - Number(baseline));
            return Number(baseline) > 0 && Math.abs(diff) > 0.05 ? [`${label} is ${salaryMoney(Math.abs(diff))} ${diff > 0 ? 'above' : 'below'} the approved amount.`] : [];
        }) : [];
    const change = (patch: Partial<SalaryDraft>) => onChange({ ...draft, ...patch });
    const updateScenario = (patch: Partial<CtcScenario>) => change({ scenario: { ...scenario, ...patch } });
    const selectWage = (nextState: SalaryDraft['state'], nextSkill: SalaryDraft['skill']) => {
        const wage = nextState && nextSkill ? CTC_WAGES[nextState][nextSkill] : undefined;
        change({ state: nextState, skill: nextSkill, basicFloor: String(wage?.[0] ?? ''), vda: String(wage?.[1] ?? '') });
    };
    const deductionInput = (key: DeductionKey, placeholder: string, { id, label, required }: { id?: string; label?: string; required?: boolean }) =>
        <input id={id} aria-label={label} className={label ? `${INPUT} min-w-20 text-right tabular-nums sm:h-6 sm:px-2 sm:text-xs` : editClass}
            type="number" step="0.01" min={0} max={1_000_000} required={required} placeholder={placeholder} value={draft[key] ?? ''}
            onChange={e => {
                const value = e.target.value.replace(/^0+(?=\d)/, '');
                change(key === 'ptOverride' ? { ptOverride: value || undefined } : { [key]: value });
            }} />;
    function input(field: CtcField) {
        const { key, required } = field;
        const id = `${inputId}-${key}`;
        const number = (value: number | string | undefined, set: (value: string) => void, options: { min?: number; required?: boolean } = {}) =>
            <input id={id} className={editClass} type="number" step="0.01" min={options.min} required={options.required ?? required}
                value={typeof value === 'number' && !Number.isFinite(value) ? '' : value ?? ''} onChange={e => set(e.target.value)} />;
        const choice = (value: string, options: readonly string[], set: (value: string) => void, empty?: string) =>
            <select id={id} className={editClass} value={value} required={required} onChange={e => set(e.target.value)}>
                {empty && <option value="">{empty}</option>}{options.map(option => <option key={option}>{option}</option>)}
            </select>;
        const yesNo = (value: boolean, set: (value: boolean) => void) => choice(value ? 'Yes' : 'No', ['Yes', 'No'], next => set(next === 'Yes'));
        const scenarioNumber = (key: 'previousGross' | 'previousAnnual' | 'hikePercent' | 'ctcIncrease', active: boolean, min?: number) =>
            number(scenario[key], value => updateScenario({ [key]: value === '' ? undefined : Number(value) }), { min, required: active });
        switch (key) {
            case 'mode': return <select id={id} className={editClass} value={scenario.mode} onChange={e => updateScenario({ mode: e.target.value as CtcScenario['mode'] })}>
                {Object.entries(CTC_MODES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select>;
            case 'target': return number(scenario.target, value => updateScenario({ target: value === '' ? NaN : Number(value) }),
                { min: 0, required: ['annualCtc', 'monthlyCtc', 'gross', 'net'].includes(scenario.mode) });
            case 'previousGross': return scenarioNumber(key, scenario.mode === 'grossHike', 0);
            case 'previousAnnual': return scenarioNumber(key, scenario.mode === 'ctcHike' || scenario.mode === 'ctcIncrease', 0);
            case 'hikePercent': return scenarioNumber(key, scenario.mode === 'grossHike' || scenario.mode === 'ctcHike', -100);
            case 'ctcIncrease': return scenarioNumber(key, scenario.mode === 'ctcIncrease');
            case 'state': return choice(state, CTC_STATES, next => selectWage(next as SalaryDraft['state'], skill), 'Select state');
            case 'skill': return <select id={id} className={editClass} required value={skill} onChange={e => selectWage(state, e.target.value as SalaryDraft['skill'])}>
                <option value="">Select wage skill category</option>{CTC_SKILLS.map(value => <option key={value} value={value}>
                    {value === 'Semi-skilled' ? 'Semiskilled' : value === 'Highly skilled' ? 'Highly Skilled' : value}
                </option>)}</select>;
            case 'gender': return choice(draft.gender ?? 'Other', ['Male', 'Female', 'Other'], value => change({ gender: value as CtcInputs['gender'] }));
            case 'pf': return yesNo(draft.pf, pf => change({ pf }));
            case 'esi': return yesNo(draft.esi === 'auto', covered => change({ esi: covered ? 'auto' : 'off' }));
            case 'statutoryBonus': return yesNo(draft.statutoryBonus, statutoryBonus => change({ statutoryBonus }));
            case 'payrollMonth': return choice(String(draft.payrollMonth), Array.from({ length: 12 }, (_, i) => String(i + 1)), value => change({ payrollMonth: Number(value) }));
            case 'ptSetting': return choice(draft.ptOverride === undefined ? 'Auto' : 'Override', ['Auto', 'Override'], value => change({ ptOverride: value === 'Override' ? '' : undefined }));
            case 'ptOverride': return deductionInput(key, '0', { id, required: required && draft.ptOverride !== undefined });
            case 'otherDeductions': return deductionInput(key, '0', { id, required });
            case 'mediclaim': return number(draft.mediclaim, value => change({ mediclaim: Number(value) }), { min: 0 });
            case 'basicFloor': case 'vda': return number(draft[key], value => change({ [key]: value }), { min: 0 });
        }
    }
    const tableRow = (label: string, amount: number | undefined, annualOnly: boolean, total = false, monthlyInput?: ReactNode, hideMonthly = false) =>
        <tr key={label} className={`${monthlyInput ? '[&>*]:px-2.5 [&>*]:py-0.5!' : rowClass} ${total ? `${headerClass} font-semibold` : ''}`}>
            <th scope="row" className={`text-left ${total ? 'font-semibold' : 'font-medium'}`}>{label}</th>
            <td className="whitespace-nowrap text-right tabular-nums">{monthlyInput ?? (hideMonthly || amount === undefined ? '—' : salaryMoney(annualOnly ? amount / 12 : amount))}</td>
            <td className="whitespace-nowrap text-right tabular-nums">{amount === undefined ? '—' : salaryMoney(annualOnly ? amount : amount * 12)}</td>
        </tr>;
    const breakdown = (title: string, rows: ReadonlyArray<readonly [string, string, string, DeductionKey?]>, summaryRows: [string, number | undefined][], annual = false) =>
        <div className="min-w-0 overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-xs">
                <caption className={`${headerClass} px-3 py-2 text-left text-sm font-semibold`}>{title}</caption>
                <thead><tr className={`${rowClass} text-xs text-text-secondary`}>
                    <th scope="col" className="text-left font-medium">Component</th>
                    <th scope="col" className="text-right font-medium">Monthly</th>
                    <th scope="col" className="text-right font-medium">Annual</th>
                </tr></thead>
                <tbody className="divide-y divide-border-subtle border-y border-border-subtle">
                    {rows.map(([label, key, , edit]) => tableRow(label, lines?.[key], annual, false, edit &&
                        deductionInput(edit, String(lines?.[key] ?? '—'), { label: `${label} / month` })))}
                </tbody>
                <tfoot className="divide-y divide-border-subtle">
                    {summaryRows.map(([label, value]) => tableRow(label, value, annual, true))}
                    {rows === earnings && Object.values(CTC_BONUSES).map(label => tableRow(label, lines?.[label], true, false, undefined, true))}
                </tfoot>
            </table>
        </div>;
    const summary = [
        [Number(draft.joiningBonus) > 0 ? 'First-year annual CTC' : 'Annual CTC', totals?.annual],
        [hasBonuses ? 'Monthly CTC (average)' : 'Monthly CTC', totals && totals.annual / 12],
        ['Monthly gross', totals?.gross],
        ['Monthly in-hand', totals?.net],
    ] as const;
    const checks: [string, ReactNode][] = [
        ['Target monthly metric', totals && salaryMoney(ctcTargetMonthly(scenario))],
        ['Calculated monthly gross', calculation && salaryMoney(calculation.targetGross)],
        ['Effective gross hike %', calculation && `${(scenario.previousGross ? (calculation.targetGross / scenario.previousGross - 1) * 100 : 0).toFixed(1)}%`],
        ['Effective annual CTC hike %', totals && `${(scenario.previousAnnual ? (totals.annual / scenario.previousAnnual - 1) * 100 : 0).toFixed(1)}%`],
        ['Wage compliance check', issue || (totals ? 'CHECK SOURCE STATUS' : '—')],
        ['State wage source', paySource],
        ['PF ceiling and formula', '₹25,000 PF wage cap / 12% employee + 12% employer'],
        ['Important', '₹0 gross or missing wage reference = do not issue offer'],
        ['Offer readiness', issue || !totals ? 'STOP / REVIEW' : 'PRELIMINARY ONLY'],
    ];
    return <section aria-label="CTC negotiation calculator" className="space-y-2.5">
        <div className="grid items-start gap-[12px] rounded-2xl border border-border bg-surface p-[12px] lg:grid-cols-[minmax(0,1fr)_minmax(14rem,21%)]">
            <div className="min-w-0">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h4 className="flex items-center gap-2 text-base font-semibold">
                        <span className={iconClass}><Briefcase className="size-4" aria-hidden /></span>
                        Work location &amp; compensation
                    </h4>
                    {approved.location && <p className="flex items-center gap-1 text-xs text-text-secondary"><MapPin className="size-3.5" aria-hidden />{approved.location}</p>}
                </div>
                <div className="grid grid-cols-2 gap-x-[12px] gap-y-[7px] sm:grid-cols-3 xl:grid-cols-6">
                    {fields.filter(field => field.visible).map(field => <div key={field.key} className="flex min-w-0 flex-col justify-end gap-1">
                        <label className="text-xs font-medium leading-tight text-text-secondary" htmlFor={`${inputId}-${field.key}`}>{field.label}</label>
                        {input(field)}
                    </div>)}
                    {(Object.keys(CTC_BONUSES) as BonusKey[]).map(key => <label key={key} className="flex min-w-0 flex-col justify-end gap-1 text-xs font-medium text-text-secondary">
                        {CTC_BONUSES[key]} {key === 'performanceBonus' ? '(₹/year)' : '(₹)'}
                        <input className={editClass} type="number" step="0.01" min={0} max={1_000_000_000} placeholder="0" value={draft[key]}
                            onChange={e => change({ [key]: e.target.value })} />
                    </label>)}
                </div>
            </div>
            <aside aria-label="CTC summary" className="min-w-0 rounded-xl border border-indigo-100 bg-indigo-50/75 p-[12px] dark:border-indigo-400/20 dark:bg-indigo-400/10">
                <h4 className="flex items-center gap-2 text-sm font-semibold">
                    <span className={iconClass}><Calculator className="size-4" aria-hidden /></span>CTC summary
                </h4>
                <dl aria-live="polite" className="mt-1.5 text-sm">
                    {summary.map(([label, value], index) => <div key={label}
                        className={`flex flex-wrap items-baseline justify-between gap-x-2 py-0.5 ${index === 3 ? 'mt-1 border-t border-indigo-200/70 pt-1.5 dark:border-indigo-400/25' : ''}`}>
                        <dt className="text-xs text-text-secondary">{label}</dt>
                        <dd className={`font-semibold tabular-nums ${index === 0 || index === 3 ? 'text-base' : ''}`}>{value === undefined ? '—' : salaryMoney(value)}</dd>
                    </div>)}
                </dl>
                {!!approved.proposedCtc && <p className="mt-1.5 border-t border-indigo-200/70 pt-1.5 text-xs text-text-secondary dark:border-indigo-400/25">
                    Approved annual CTC <strong className="text-text-primary">{salaryMoney(Number(approved.proposedCtc))}</strong>
                    {Number(approved.joiningGrossMonthly) > 0 && <span className="mt-1 block">Monthly gross {salaryMoney(Number(approved.joiningGrossMonthly))}</span>}
                    {Number(approved.proposedSalary) > 0 && <span className="mt-1 block">Monthly in-hand {salaryMoney(Number(approved.proposedSalary))}</span>}
                </p>}
                {issue ? <p role="alert" className="mt-2 text-xs font-medium text-error">{issue}</p>
                    : !totals && <p className="mt-2 text-xs text-text-secondary">Enter the pay target, work state, and wage category to calculate compensation.</p>}
                {warnings.length > 0 && <ul role="status" className="mt-1.5 space-y-0.5 rounded-lg bg-amber-100/70 px-2.5 py-1.5 text-xs text-amber-950 dark:bg-amber-400/15 dark:text-amber-200">
                    {warnings.map(warning => <li key={warning}>{warning}</li>)}
                </ul>}
            </aside>
        </div>
        <section aria-label="Salary breakdown" className="rounded-2xl border border-border bg-surface p-[12px]">
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
                <h4 className="flex items-center gap-2 text-base font-semibold">
                    <span className={iconClass}><ChartColumnIncreasing className="size-4" aria-hidden /></span>Salary breakdown
                </h4>
                <p className="text-xs text-text-secondary">Edit monthly deductions below. Clear PF, ESIC or professional tax to restore the calculated amount. Enter 0 to set a deduction to zero.</p>
            </div>
            <div className="grid items-start gap-[12px] lg:grid-cols-3">
                {breakdown('Earnings', earnings, [['GROSS TOTAL (A)', totals?.gross]])}
                {breakdown('Employee deductions', deductions, [['TOTAL DEDUCTION (B)', totals?.deductions], ['SALARY IN-HAND (A-B)', totals?.net]])}
                {breakdown('Employer contributions', employer, [['Total employer contribution', totals?.benefits], ['TOTAL CTC', totals?.annual]], true)}
            </div>
        </section>
        <details className="group rounded-xl border border-border bg-surface px-3.5 py-[6px] text-xs">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 py-0.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
                Calculation notes and wage checks
                <ChevronDown className="size-4 text-text-secondary group-open:rotate-180" aria-hidden />
            </summary>
            <dl className="mt-2 grid gap-2 border-t border-border-subtle pt-2 sm:grid-cols-2 lg:grid-cols-3">
                {checks.map(([label, value]) => <div key={label}><dt className="font-medium">{label}</dt><dd className="text-text-secondary">{value ?? '—'}</dd></div>)}
            </dl>
            <ul className="mt-3 grid gap-x-4 gap-y-1 text-text-secondary sm:grid-cols-2">
                {[...earnings, ...deductions, ...employer, ['Gross total', '', 'Gross amount is controllable or back-solved.'],
                    ['Annual CTC', '', 'CTC targets include performance bonus and the first-year joining bonus. Monthly gross and take-home exclude both.']].map(([label, , rule]) =>
                    <li key={label}><strong className="text-text-primary">{label}</strong> · {rule}</li>)}
            </ul>
            <p className="mt-3 text-text-secondary">For negotiation use only. Check the latest state and zone wage rates, PF and ESIC coverage, professional tax, bonus eligibility, appointment terms, TDS, gratuity and site rules before issuing an official annexure.</p>
        </details>
    </section>;
}
